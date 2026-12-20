'use strict';
// A small JSON-file store. Holds only what the server needs to keep across
// restarts: anonymous identities (hashed secrets), friend pair tokens,
// blocks, reports (with the reported chat's recent messages), bans and appeals.
// Normal chats are never written here.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const EMPTY = () => ({ users: {}, pairs: {}, blocks: {}, reports: [], bans: {}, appeals: [] });

class Store {
  constructor(file) {
    this.file = file || null;
    this.data = EMPTY();
    this._timer = null;
    if (this.file && fs.existsSync(this.file)) {
      try {
        this.data = Object.assign(EMPTY(), JSON.parse(fs.readFileSync(this.file, 'utf8')));
      } catch (err) {
        console.error('[store] could not read', this.file, err.message);
      }
    }
  }

  save() {
    if (!this.file || this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this.flush();
    }, 250);
  }

  flush() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }

  // ---- identities -------------------------------------------------------
  static hash(s) {
    return crypto.createHash('sha256').update(String(s)).digest('hex');
  }

  // Trust-on-first-use: the first secret seen for an id owns it.
  authenticate(userId, secret) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(userId || '') || typeof secret !== 'string' || secret.length < 16) {
      return false;
    }
    const h = Store.hash(secret);
    const u = this.data.users[userId];
    if (!u) {
      this.data.users[userId] = { secretHash: h, createdAt: Date.now(), banCount: 0 };
      this.save();
      return true;
    }
    return crypto.timingSafeEqual(Buffer.from(u.secretHash), Buffer.from(h));
  }

  // ---- friends ----------------------------------------------------------
  createPair(a, b) {
    const token = crypto.randomBytes(18).toString('base64url');
    this.data.pairs[token] = { a, b, createdAt: Date.now() };
    this.save();
    return token;
  }

  pairOther(token, userId) {
    const p = this.data.pairs[token];
    if (!p) return null;
    if (p.a === userId) return p.b;
    if (p.b === userId) return p.a;
    return null;
  }

  removePair(token, userId) {
    if (this.pairOther(token, userId)) {
      delete this.data.pairs[token];
      this.save();
      return true;
    }
    return false;
  }

  // ---- blocks -----------------------------------------------------------
  block(userId, otherId) {
    const list = this.data.blocks[userId] || (this.data.blocks[userId] = []);
    if (!list.includes(otherId)) list.push(otherId);
    this.save();
  }

  blockedBy(userId) {
    return this.data.blocks[userId] || [];
  }

  // ---- moderation -------------------------------------------------------
  addReport(report) {
    const r = Object.assign({ id: crypto.randomBytes(8).toString('hex'), at: Date.now(), status: 'open' }, report);
    this.data.reports.push(r);
    if (this.data.reports.length > 5000) this.data.reports.splice(0, this.data.reports.length - 5000);
    this.save();
    return r;
  }

  recentReportsAgainst(userId, sinceMs) {
    return this.data.reports.filter((r) => r.reportedId === userId && r.at >= sinceMs && r.status !== 'dismissed');
  }

  setBan(key, ban) {
    this.data.bans[key] = ban;
    this.save();
  }

  getActiveBan(keys, now = Date.now()) {
    for (const k of keys) {
      const b = k && this.data.bans[k];
      if (b && b.until > now) return Object.assign({ key: k }, b);
    }
    return null;
  }

  clearBan(key) {
    delete this.data.bans[key];
    this.save();
  }

  addAppeal(appeal) {
    const a = Object.assign({ id: crypto.randomBytes(8).toString('hex'), at: Date.now(), status: 'open' }, appeal);
    this.data.appeals.push(a);
    this.save();
    return a;
  }
}

module.exports = { Store };
