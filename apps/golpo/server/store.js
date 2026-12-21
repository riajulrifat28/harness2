'use strict';
// What the server keeps across restarts: friend pair tokens, blocks, reports
// (with the reported chat's last messages), bans, appeals, and the anonymous
// identities (hashed secrets) of people who have any of those. Normal chats
// are never written anywhere.
//
// Where it is kept:
//   - nowhere (memory only): used by the tests
//   - a JSON file: handy on your own computer (DATA_FILE)
//   - Postgres: one row per record in table golpo_kv (DATABASE_URL). Use this
//     on hosts whose disk is wiped on restart, such as Render's free plan.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const EMPTY = () => ({ users: {}, pairs: {}, blocks: {}, reports: [], bans: {}, appeals: [] });
const MAX_REPORTS = 1000;
const TRANSCRIPT_MESSAGES = 20;
const TRANSCRIPT_CHARS = 500;

// ---- backends ---------------------------------------------------------------

class FileBackend {
  constructor(file) {
    this.file = file;
    this.label = 'file ' + file;
  }

  async load() {
    if (!fs.existsSync(this.file)) return EMPTY();
    return Object.assign(EMPTY(), JSON.parse(fs.readFileSync(this.file, 'utf8')));
  }

  // The file always holds everything, so the changed keys don't matter.
  async write(data) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, this.file);
  }

  async close() {}
}

class PgBackend {
  constructor(url, pg) {
    const { Pool } = pg || require('pg');
    this.pool = new Pool({ connectionString: url, max: 3, idleTimeoutMillis: 30000, connectionTimeoutMillis: 20000 });
    // Hosted databases close idle connections (Neon sleeps after 5 minutes). Without
    // this handler, that error would crash the server.
    this.pool.on('error', (err) => console.error('[store] idle database connection closed:', err.message));
    this.label = 'Postgres';
  }

  async load() {
    await this.pool.query(
      'CREATE TABLE IF NOT EXISTS golpo_kv (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())'
    );
    const { rows } = await this.pool.query('SELECT key, value FROM golpo_kv');
    const data = EMPTY();
    for (const { key, value } of rows) {
      const i = key.indexOf(':');
      const kind = key.slice(0, i);
      const id = key.slice(i + 1);
      if (kind === 'user') data.users[id] = value;
      else if (kind === 'pair') data.pairs[id] = value;
      else if (kind === 'blocks') data.blocks[id] = value;
      else if (kind === 'ban') data.bans[id] = value;
      else if (kind === 'report') data.reports.push(value);
      else if (kind === 'appeal') data.appeals.push(value);
    }
    data.reports.sort((a, b) => a.at - b.at);
    data.appeals.sort((a, b) => a.at - b.at);
    return data;
  }

  // Writes only the records that changed, in one transaction.
  async write(data, changes) {
    if (!changes.size) return;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const key of changes) {
        const value = valueFor(data, key);
        if (value === undefined) {
          await client.query('DELETE FROM golpo_kv WHERE key = $1', [key]);
        } else {
          await client.query(
            'INSERT INTO golpo_kv (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()',
            [key, JSON.stringify(value)]
          );
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async close() {
    await this.pool.end();
  }
}

// The current value of one record, or undefined if it no longer exists.
function valueFor(data, key) {
  const i = key.indexOf(':');
  const kind = key.slice(0, i);
  const id = key.slice(i + 1);
  if (kind === 'user') return data.users[id];
  if (kind === 'pair') return data.pairs[id];
  if (kind === 'blocks') return data.blocks[id];
  if (kind === 'ban') return data.bans[id];
  if (kind === 'report') return data.reports.find((r) => r.id === id);
  if (kind === 'appeal') return data.appeals.find((a) => a.id === id);
  return undefined;
}

// ---- store ------------------------------------------------------------------

class Store {
  // new Store()                      memory only
  // new Store('/path/store.json')    JSON file
  // new Store({ file, databaseUrl }) Postgres when databaseUrl is set, else the file
  constructor(opts) {
    if (opts == null || typeof opts === 'string') opts = { file: opts || null };
    if (opts.databaseUrl) this.backend = new PgBackend(opts.databaseUrl, opts.pg);
    else if (opts.file) this.backend = new FileBackend(opts.file);
    else this.backend = null;
    this.saveDelayMs = opts.saveDelayMs != null ? opts.saveDelayMs : this.backend instanceof PgBackend ? 1000 : 250;
    this.data = EMPTY();
    this.loaded = !this.backend; // never write before the saved data has been read
    this.changes = new Set();
    this._timer = null;
    this._writing = null;
  }

  get label() {
    return this.backend ? this.backend.label : 'memory only';
  }

  // Reads the saved data. Retries, because a sleeping database can take a while to wake.
  async load({ tries = 6, waitMs = 2000 } = {}) {
    if (!this.backend) return;
    for (let attempt = 1; ; attempt++) {
      try {
        this.data = await this.backend.load();
        this.loaded = true;
        return;
      } catch (err) {
        if (attempt >= tries) throw err;
        console.error(`[store] could not read saved data (try ${attempt} of ${tries}): ${err.message}`);
        await new Promise((r) => setTimeout(r, waitMs * attempt));
      }
    }
  }

  // Marks records as changed and schedules a write.
  touch(...keys) {
    if (!this.backend) return;
    for (const k of keys) this.changes.add(k);
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this.flush().catch(() => {});
    }, this.saveDelayMs);
  }

  async flush() {
    if (!this.backend || !this.loaded) return;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    while (this._writing) await this._writing.catch(() => {});
    if (!this.changes.size) return;
    const changes = this.changes;
    this.changes = new Set();
    this._writing = this.backend.write(this.data, changes);
    try {
      await this._writing;
    } catch (err) {
      console.error('[store] save failed, trying again soon:', err.message);
      for (const k of changes) this.changes.add(k);
      setTimeout(() => this.touch(), 5000).unref();
      throw err;
    } finally {
      this._writing = null;
    }
  }

  async close() {
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
    if (this.backend) await this.backend.close();
  }

  // ---- identities -------------------------------------------------------
  static hash(s) {
    return crypto.createHash('sha256').update(String(s)).digest('hex');
  }

  // Trust-on-first-use: the first secret seen for an id owns it. A new identity
  // is only saved once it matters (a friend, a block, a report or a ban).
  authenticate(userId, secret) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(userId || '') || typeof secret !== 'string' || secret.length < 16) {
      return false;
    }
    if (userId in Object.prototype) return false; // e.g. 'propertyIsEnumerable' would look like an existing user
    const h = Store.hash(secret);
    const u = this.data.users[userId];
    if (!u) {
      this.data.users[userId] = { secretHash: h, createdAt: Date.now(), banCount: 0 };
      if (this.backend instanceof FileBackend) this.touch('user:' + userId);
      return true;
    }
    return crypto.timingSafeEqual(Buffer.from(u.secretHash), Buffer.from(h));
  }

  keepUser(userId) {
    if (this.data.users[userId]) this.touch('user:' + userId);
  }

  setBanCount(userId, n) {
    const u = this.data.users[userId];
    if (!u) return;
    u.banCount = n;
    this.touch('user:' + userId);
  }

  // ---- friends ----------------------------------------------------------
  createPair(a, b) {
    const token = crypto.randomBytes(18).toString('base64url');
    this.data.pairs[token] = { a, b, createdAt: Date.now() };
    this.keepUser(a);
    this.keepUser(b);
    this.touch('pair:' + token);
    return token;
  }

  pairOther(token, userId) {
    if (!Object.prototype.hasOwnProperty.call(this.data.pairs, token)) return null;
    const p = this.data.pairs[token];
    if (p.a === userId) return p.b;
    if (p.b === userId) return p.a;
    return null;
  }

  removePair(token, userId) {
    if (this.pairOther(token, userId)) {
      delete this.data.pairs[token];
      this.touch('pair:' + token);
      return true;
    }
    return false;
  }

  // ---- blocks -----------------------------------------------------------
  block(userId, otherId) {
    const list = this.data.blocks[userId] || (this.data.blocks[userId] = []);
    if (!list.includes(otherId)) list.push(otherId);
    this.keepUser(userId);
    this.touch('blocks:' + userId);
  }

  blockedBy(userId) {
    return this.data.blocks[userId] || [];
  }

  // ---- moderation -------------------------------------------------------
  addReport(report) {
    const r = Object.assign({ id: crypto.randomBytes(8).toString('hex'), at: Date.now(), status: 'open' }, report);
    r.transcript = (r.transcript || []).slice(-TRANSCRIPT_MESSAGES).map((m) => Object.assign({}, m, { text: String(m.text).slice(0, TRANSCRIPT_CHARS) }));
    this.data.reports.push(r);
    this.touch('report:' + r.id);
    while (this.data.reports.length > MAX_REPORTS) this.touch('report:' + this.data.reports.shift().id);
    return r;
  }

  setReportStatus(id, status) {
    const r = this.data.reports.find((x) => x.id === id);
    if (!r) return null;
    r.status = status;
    this.touch('report:' + id);
    return r;
  }

  recentReportsAgainst(userId, sinceMs) {
    return this.data.reports.filter((r) => r.reportedId === userId && r.at >= sinceMs && r.status !== 'dismissed');
  }

  setBan(key, ban) {
    this.data.bans[key] = ban;
    if (key.startsWith('u:')) this.keepUser(key.slice(2));
    this.touch('ban:' + key);
  }

  getActiveBan(keys, now = Date.now()) {
    for (const k of keys) {
      const b = k && Object.prototype.hasOwnProperty.call(this.data.bans, k) ? this.data.bans[k] : null;
      if (b && b.until > now) return Object.assign({ key: k }, b);
    }
    return null;
  }

  clearBan(key) {
    if (!Object.prototype.hasOwnProperty.call(this.data.bans, key)) return;
    delete this.data.bans[key];
    this.touch('ban:' + key);
  }

  addAppeal(appeal) {
    const a = Object.assign({ id: crypto.randomBytes(8).toString('hex'), at: Date.now(), status: 'open' }, appeal);
    this.data.appeals.push(a);
    this.touch('appeal:' + a.id);
    return a;
  }

  setAppealStatus(id, status) {
    const a = this.data.appeals.find((x) => x.id === id);
    if (!a) return null;
    a.status = status;
    this.touch('appeal:' + id);
    return a;
  }
}

module.exports = { Store, MAX_REPORTS };
