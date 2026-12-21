'use strict';
// Builds the HTTP + Socket.IO server. index.js starts it; tests start it on a random port.

const http = require('http');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const { Store } = require('./store');
const { Matcher, sharedInterests, normInterest, normUniversity, INTEREST_WAIT_MS } = require('./matcher');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

const DEFAULTS = {
  reportThreshold: 3, // distinct reporters within reportWindowMs lead to a ban
  reportWindowMs: DAY,
  banLadderMs: [DAY, 7 * DAY, 30 * DAY], // repeat offences get longer bans
  maxReportsPerDay: 10,
  maxMessageLength: 1000,
  messagesPerWindow: 8, // flood limit: this many messages ...
  messageWindowMs: 4000, // ... per this window
  friendInviteMs: 60 * 1000, // both must tap Talk within this time
  matchTickMs: 1000,
  recentMessages: 30, // kept in memory per chat, only so a report can include them
};

const REPORT_REASONS = {
  spam: 'Spam, ads or selling',
  bot: 'Bot or AI',
  abuse: 'Abuse or harassment',
  underage: 'Underage or unsafe',
};

function cleanText(s, max) {
  return String(s == null ? '' : s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
    .slice(0, max);
}

function createApp(opts = {}) {
  const cfg = Object.assign({}, DEFAULTS, opts.config || {});
  const store = opts.store || new Store(); // memory only unless a loaded store is passed in
  const salt = opts.ipSalt || process.env.IP_SALT || crypto.randomBytes(16).toString('hex');
  const adminToken = opts.adminToken !== undefined ? opts.adminToken : process.env.ADMIN_TOKEN || '';
  // IP bans are off by default: mobile networks in Bangladesh put many people behind one IP.
  const ipBans = opts.ipBans !== undefined ? opts.ipBans : process.env.IP_BANS === '1';
  const trustProxy = opts.trustProxy !== undefined ? opts.trustProxy : process.env.TRUST_PROXY === '1';

  const app = express();
  app.disable('x-powered-by');
  if (trustProxy) app.set('trust proxy', true);
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Frame-Options', 'DENY');
    res.set(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'"
    );
    next();
  });
  app.use(express.json({ limit: '32kb' }));
  app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));

  const server = http.createServer(app);
  const io = new Server(server, { maxHttpBufferSize: 64 * 1024 });
  const matcher = new Matcher();

  // ---- live state (memory only) -------------------------------------------
  const sockets = new Map(); // socket.id -> session
  const byUser = new Map(); // userId -> Set<socket.id>
  const chats = new Map(); // socket.id -> chat
  const friendWaits = new Map(); // pairToken -> { userId, socketId, at }

  // For local testing only: treat every visitor as being in this country.
  const devCountry = String(opts.devCountry !== undefined ? opts.devCountry : process.env.DEV_COUNTRY || '').toUpperCase();

  function countryOf(socket, tz) {
    if (/^[A-Z]{2}$/.test(devCountry)) return devCountry;
    const h = socket.handshake.headers;
    const c = h['cf-ipcountry'] || h['x-vercel-ip-country'] || h['x-country-code'] || h['cloudfront-viewer-country'];
    if (c && /^[A-Z]{2}$/i.test(c)) return c.toUpperCase();
    if (tz === 'Asia/Dhaka') return 'BD';
    return 'XX';
  }

  function ipOf(socket) {
    const h = socket.handshake.headers;
    if (trustProxy && h['x-forwarded-for']) return String(h['x-forwarded-for']).split(',')[0].trim();
    return socket.handshake.address || '';
  }

  function banKeys(sess) {
    return ipBans ? ['u:' + sess.userId, 'ip:' + sess.ipHash] : ['u:' + sess.userId];
  }

  function activeBan(sess) {
    return sess && sess.userId ? store.getActiveBan(banKeys(sess)) : null;
  }

  function publicBan(b) {
    return { until: b.until, reason: b.reason, level: b.level || 1 };
  }

  function emitOnline() {
    io.emit('online', { count: byUser.size });
  }

  function userOnline(userId) {
    const set = byUser.get(userId);
    return !!(set && set.size);
  }

  function emitToUser(userId, ev, payload) {
    const set = byUser.get(userId);
    if (!set) return;
    for (const id of set) io.to(id).emit(ev, payload);
  }

  // ---- chats ----------------------------------------------------------------
  function startChat(sa, sb, kind, extra = {}) {
    const chat = {
      id: crypto.randomBytes(8).toString('hex'),
      kind, // 'stranger' | 'friend'
      a: sa.id,
      b: sb.id,
      users: { [sa.id]: sa.userId, [sb.id]: sb.userId },
      stay: new Set(),
      recent: [],
      startedAt: Date.now(),
      pairToken: extra.pairToken || null,
    };
    chats.set(sa.id, chat);
    chats.set(sb.id, chat);
    sa.state = sb.state = 'chatting';
    const shared = extra.shared || [];
    io.to(sa.id).emit('matched', { kind, shared, pairToken: chat.pairToken, partnerCountry: kind === 'stranger' ? sb.country : null });
    io.to(sb.id).emit('matched', { kind, shared, pairToken: chat.pairToken, partnerCountry: kind === 'stranger' ? sa.country : null });
  }

  function otherIn(chat, socketId) {
    return chat.a === socketId ? chat.b : chat.a;
  }

  function endChat(socketId, reason) {
    const chat = chats.get(socketId);
    if (!chat) return null;
    const other = otherIn(chat, socketId);
    chats.delete(chat.a);
    chats.delete(chat.b);
    const me = sockets.get(socketId);
    const them = sockets.get(other);
    if (me) {
      me.state = 'idle';
      me.lastPartner = chat.users[other];
    }
    if (them) {
      them.state = 'idle';
      them.lastPartner = chat.users[socketId];
      io.to(other).emit('partner_left', { reason });
    }
    chat.recent.length = 0; // nothing is kept once a chat ends
    return chat;
  }

  // ---- matchmaking ----------------------------------------------------------
  function runMatcher() {
    const pairs = matcher.run();
    for (const [ea, eb] of pairs) {
      const sa = sockets.get(ea.id);
      const sb = sockets.get(eb.id);
      if (!sa || !sb) {
        // One side vanished between queueing and matching: put the other back.
        for (const [e, s] of [[ea, sa], [eb, sb]]) if (s) matcher.add(e);
        continue;
      }
      startChat(sa, sb, 'stranger', { shared: sharedInterests(ea, eb) });
    }
    // Tell interest-mode waiters once they have been widened to "anyone".
    const now = Date.now();
    for (const e of matcher.queue.values()) {
      if (e.mode === 'interests' && !e.widened && now - e.joinedAt >= INTEREST_WAIT_MS) {
        e.widened = true;
        io.to(e.id).emit('waiting', { widened: true });
      }
    }
  }
  const tick = setInterval(runMatcher, cfg.matchTickMs);
  tick.unref();

  function enqueue(sess, prefs) {
    const p = prefs || {};
    const region = p.region === 'bd' ? 'bd' : 'world';
    let interests = Array.isArray(p.interests) ? p.interests.map(normInterest).filter(Boolean) : [];
    interests = [...new Set(interests)].slice(0, 20);
    let mode = p.mode === 'interests' ? 'interests' : 'random';
    if (mode === 'interests' && interests.length < 3) return { error: 'Pick at least 3 interests to match by interests.' };
    if (region === 'bd' && sess.country !== 'BD') {
      return { error: '"Only Bangladesh" is for people in Bangladesh. Choose Worldwide instead.' };
    }
    const entry = {
      id: sess.id,
      userId: sess.userId,
      country: sess.country,
      region,
      mode,
      interests: mode === 'interests' ? interests : [],
      university: mode === 'interests' ? normUniversity(p.university) : '',
      joinedAt: Date.now(),
      blocks: new Set(store.blockedBy(sess.userId)),
      lastPartner: sess.lastPartner || null,
    };
    // Blocks are two-way: also skip anyone who blocked me.
    for (const [uid, list] of Object.entries(store.data.blocks)) if (list.includes(sess.userId)) entry.blocks.add(uid);
    matcher.add(entry);
    sess.state = 'waiting';
    return { ok: true };
  }

  // ---- moderation -----------------------------------------------------------
  function maybeBan(reportedSess, reportedId, reportedIpHash) {
    const since = Date.now() - cfg.reportWindowMs;
    const reports = store.recentReportsAgainst(reportedId, since);
    const reporters = new Set(reports.map((r) => r.reporterId));
    if (reporters.size < cfg.reportThreshold) return null;
    if (store.getActiveBan(['u:' + reportedId])) return null;
    const user = store.data.users[reportedId] || {};
    const level = Math.min((user.banCount || 0) + 1, cfg.banLadderMs.length);
    const reasons = {};
    for (const r of reports) reasons[r.reason] = (reasons[r.reason] || 0) + 1;
    const top = Object.keys(reasons).sort((x, y) => reasons[y] - reasons[x])[0];
    const ban = { until: Date.now() + cfg.banLadderMs[level - 1], reason: REPORT_REASONS[top] || 'Community rules', level, at: Date.now() };
    store.setBan('u:' + reportedId, ban);
    if (ipBans && reportedIpHash) store.setBan('ip:' + reportedIpHash, ban);
    store.setBanCount(reportedId, level);
    // Kick every live socket of that user.
    const set = byUser.get(reportedId);
    if (set) {
      for (const sid of set) {
        matcher.remove(sid);
        endChat(sid, 'left');
        io.to(sid).emit('banned', publicBan(ban));
      }
    }
    return ban;
  }

  // ---- sockets --------------------------------------------------------------
  io.on('connection', (socket) => {
    const sess = {
      id: socket.id,
      userId: null,
      country: 'XX',
      ipHash: Store.hash(salt + ipOf(socket)),
      state: 'idle',
      lastPartner: null,
      msgTimes: [],
      reportsToday: [],
    };
    sockets.set(socket.id, sess);

    // Anyone can send any payload, and an error thrown in a handler would stop the
    // whole process. Drop the bad event instead.
    function on(event, handler) {
      socket.on(event, (...args) => {
        try {
          handler(...args);
        } catch (err) {
          console.error('[socket] dropped a bad event:', event, err.message);
        }
      });
    }

    function needUser() {
      if (!sess.userId) {
        socket.emit('error_msg', { message: 'Not ready yet. Reload the page.' });
        return false;
      }
      return true;
    }

    function guardBan() {
      const b = activeBan(sess);
      if (b) {
        socket.emit('banned', publicBan(b));
        return true;
      }
      return false;
    }

    on('hello', (p = {}, ack) => {
      if (sess.userId) return;
      if (!store.authenticate(p.userId, p.secret)) {
        socket.emit('error_msg', { message: 'Your saved identity was rejected. Restore it from your backup code, or reset it in Settings.', code: 'bad_identity' });
        return;
      }
      sess.userId = p.userId;
      sess.country = countryOf(socket, typeof p.tz === 'string' ? p.tz : '');
      if (!byUser.has(sess.userId)) byUser.set(sess.userId, new Set());
      byUser.get(sess.userId).add(socket.id);
      const ban = activeBan(sess);
      const reply = { country: sess.country, online: byUser.size, ban: ban ? publicBan(ban) : null };
      if (typeof ack === 'function') ack(reply);
      emitOnline();
      // Let friends who are waiting for me know.
      for (const [token, w] of friendWaits) {
        if (store.pairOther(token, w.userId) === sess.userId && Date.now() - w.at < cfg.friendInviteMs) {
          socket.emit('friend:invite', { pairToken: token });
        }
      }
    });

    on('find', (prefs) => {
      if (!needUser() || guardBan()) return;
      if (chats.has(socket.id)) endChat(socket.id, 'next');
      matcher.remove(socket.id);
      const r = enqueue(sess, prefs);
      if (r.error) return socket.emit('error_msg', { message: r.error });
      socket.emit('waiting', { widened: false });
      runMatcher();
    });

    on('cancel', () => {
      matcher.remove(socket.id);
      if (sess.state === 'waiting') sess.state = 'idle';
    });

    on('msg', (p = {}) => {
      const chat = chats.get(socket.id);
      if (!chat) return;
      const text = cleanText(p.text, cfg.maxMessageLength);
      if (!text) return;
      const now = Date.now();
      sess.msgTimes = sess.msgTimes.filter((t) => now - t < cfg.messageWindowMs);
      if (sess.msgTimes.length >= cfg.messagesPerWindow) {
        return socket.emit('error_msg', { message: 'Slow down a little.', code: 'rate' });
      }
      sess.msgTimes.push(now);
      const other = otherIn(chat, socket.id);
      const id = crypto.randomBytes(6).toString('hex');
      chat.recent.push({ from: sess.userId, text, at: now });
      if (chat.recent.length > cfg.recentMessages) chat.recent.shift();
      io.to(other).emit('msg', { id, text, at: now });
      socket.emit('msg:sent', { id, cid: p.cid, at: now });
    });

    on('typing', (on) => {
      const chat = chats.get(socket.id);
      if (chat) io.to(otherIn(chat, socket.id)).emit('typing', !!on);
    });

    on('leave', () => {
      endChat(socket.id, 'left');
    });

    on('stay', () => {
      const chat = chats.get(socket.id);
      if (!chat || chat.kind !== 'stranger') return;
      chat.stay.add(socket.id);
      const other = otherIn(chat, socket.id);
      if (chat.stay.has(other)) {
        const token = store.createPair(chat.users[chat.a], chat.users[chat.b]);
        chat.pairToken = token;
        io.to(chat.a).emit('stay:mutual', { pairToken: token });
        io.to(chat.b).emit('stay:mutual', { pairToken: token });
      } else {
        io.to(other).emit('stay:asked');
        socket.emit('stay:waiting');
      }
    });

    on('block', (_, ack) => {
      const chat = chats.get(socket.id);
      if (!chat) return;
      const otherUser = chat.users[otherIn(chat, socket.id)];
      store.block(sess.userId, otherUser);
      if (chat.pairToken) store.removePair(chat.pairToken, sess.userId);
      endChat(socket.id, 'left');
      if (typeof ack === 'function') ack({ ok: true });
    });

    on('report', (p = {}, ack) => {
      const chat = chats.get(socket.id);
      const reply = (x) => typeof ack === 'function' && ack(x);
      if (!chat) return reply({ ok: false });
      const reason = REPORT_REASONS[p.reason] ? p.reason : null;
      if (!reason) return reply({ ok: false, error: 'Pick a reason.' });
      const now = Date.now();
      sess.reportsToday = sess.reportsToday.filter((t) => now - t < DAY);
      const otherSid = otherIn(chat, socket.id);
      const otherSess = sockets.get(otherSid);
      const reportedId = chat.users[otherSid];
      const transcript = chat.recent.slice();
      endChat(socket.id, 'left');
      store.block(sess.userId, reportedId); // never meet them again
      if (sess.reportsToday.length >= cfg.maxReportsPerDay) return reply({ ok: true }); // quietly ignored
      sess.reportsToday.push(now);
      store.addReport({
        reason,
        note: cleanText(p.note, 300),
        reporterId: sess.userId,
        reportedId,
        reportedIpHash: ipBans && otherSess ? otherSess.ipHash : null, // only needed for IP bans
        transcript: transcript.map((m) => ({ who: m.from === sess.userId ? 'reporter' : 'reported', text: m.text, at: m.at })),
      });
      maybeBan(otherSess, reportedId, otherSess ? otherSess.ipHash : null);
      reply({ ok: true });
    });

    on('appeal', (p = {}, ack) => {
      const reply = (x) => typeof ack === 'function' && ack(x);
      const b = activeBan(sess);
      if (!b) return reply({ ok: false, error: 'You are not banned.' });
      const text = cleanText(p.text, 1000);
      if (text.length < 10) return reply({ ok: false, error: 'Tell us a bit more (at least 10 characters).' });
      const open = store.data.appeals.find((a) => a.userId === sess.userId && a.status === 'open');
      if (open) return reply({ ok: false, error: 'You already have an appeal waiting for review.' });
      store.addAppeal({ userId: sess.userId, banKey: b.key, text });
      reply({ ok: true });
    });

    // ---- friends --------------------------------------------------------
    on('friend:presence', (tokens, ack) => {
      if (!needUser() || typeof ack !== 'function' || !Array.isArray(tokens)) return;
      const out = {};
      for (const t of tokens.slice(0, 200)) {
        const other = store.pairOther(String(t), sess.userId);
        out[t] = other ? (userOnline(other) ? 'online' : 'offline') : 'gone';
      }
      ack(out);
    });

    on('friend:talk', (p = {}, ack) => {
      const reply = (x) => typeof ack === 'function' && ack(x);
      if (!needUser() || guardBan()) return reply({ ok: false });
      const token = String(p.pairToken || '');
      const otherUser = store.pairOther(token, sess.userId);
      if (!otherUser) return reply({ ok: false, error: 'This friend is no longer available.' });
      if (store.blockedBy(otherUser).includes(sess.userId)) return reply({ ok: false, error: 'This friend is no longer available.' });
      const w = friendWaits.get(token);
      const now = Date.now();
      if (w && w.userId === otherUser && now - w.at < cfg.friendInviteMs && sockets.has(w.socketId)) {
        friendWaits.delete(token);
        const otherSess = sockets.get(w.socketId);
        for (const s of [sess, otherSess]) {
          matcher.remove(s.id);
          if (chats.has(s.id)) endChat(s.id, 'next');
        }
        startChat(otherSess, sess, 'friend', { pairToken: token });
        return reply({ ok: true, connected: true });
      }
      friendWaits.set(token, { userId: sess.userId, socketId: socket.id, at: now });
      emitToUser(otherUser, 'friend:invite', { pairToken: token });
      reply({ ok: true, connected: false, online: userOnline(otherUser), expiresIn: cfg.friendInviteMs });
    });

    on('friend:cancel', (p = {}) => {
      const w = friendWaits.get(String(p.pairToken || ''));
      if (w && w.socketId === socket.id) friendWaits.delete(String(p.pairToken));
    });

    on('friend:remove', (p = {}) => {
      if (!needUser()) return;
      const token = String(p.pairToken || '');
      const other = store.pairOther(token, sess.userId);
      if (store.removePair(token, sess.userId) && other) emitToUser(other, 'friend:removed', { pairToken: token });
    });

    on('disconnect', () => {
      matcher.remove(socket.id);
      endChat(socket.id, 'left');
      for (const [t, w] of friendWaits) if (w.socketId === socket.id) friendWaits.delete(t);
      sockets.delete(socket.id);
      if (sess.userId) {
        const set = byUser.get(sess.userId);
        if (set) {
          set.delete(socket.id);
          if (!set.size) byUser.delete(sess.userId);
        }
      }
      emitOnline();
    });
  });

  // ---- admin API (off unless ADMIN_TOKEN is set) ------------------------------
  function adminOnly(req, res, next) {
    const given = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!adminToken || given.length !== adminToken.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(adminToken))) {
      return res.status(401).json({ error: 'unauthorized' });
    }
    next();
  }
  app.get('/api/stats', (req, res) => res.json({ online: byUser.size, waiting: matcher.size }));
  app.get('/api/admin/overview', adminOnly, (req, res) => {
    const now = Date.now();
    res.json({
      reports: store.data.reports.filter((r) => r.status === 'open').slice(-200).reverse(),
      appeals: store.data.appeals.filter((a) => a.status === 'open').reverse(),
      bans: Object.entries(store.data.bans)
        .filter(([, b]) => b.until > now)
        .map(([key, b]) => Object.assign({ key }, b)),
    });
  });
  app.post('/api/admin/report/:id/dismiss', adminOnly, (req, res) => {
    if (!store.setReportStatus(req.params.id, 'dismissed')) return res.status(404).json({ error: 'not found' });
    res.json({ ok: true });
  });
  app.post('/api/admin/appeal/:id', adminOnly, (req, res) => {
    const accept = req.body && req.body.accept === true;
    const a = store.setAppealStatus(req.params.id, accept ? 'accepted' : 'rejected');
    if (!a) return res.status(404).json({ error: 'not found' });
    if (accept) {
      // Lift the ban and the IP ban that came with it (same time stamp).
      const ban = store.data.bans[a.banKey];
      for (const [k, b] of Object.entries(store.data.bans)) if (ban && b.at === ban.at) store.clearBan(k);
      store.clearBan('u:' + a.userId);
    }
    res.json({ ok: true });
  });
  app.post('/api/admin/unban', adminOnly, (req, res) => {
    const key = String((req.body && req.body.key) || '');
    store.clearBan(key);
    res.json({ ok: true });
  });

  return {
    app,
    server,
    io,
    store,
    matcher,
    close: async () => {
      clearInterval(tick);
      io.close();
      await new Promise((resolve) => server.close(() => resolve()));
      await store.flush().catch(() => {});
    },
  };
}

module.exports = { createApp, REPORT_REASONS, DEFAULTS };
