'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store, MAX_REPORTS } = require('../server/store');

const ID = (n) => ('user' + n).padEnd(20, 'x');
const SECRET = 's'.repeat(24);

// Fills a store with one of everything it keeps.
function fill(store) {
  assert.ok(store.authenticate(ID(1), SECRET));
  assert.ok(store.authenticate(ID(2), SECRET));
  assert.ok(store.authenticate(ID(9), SECRET)); // a visitor with nothing worth keeping
  const token = store.createPair(ID(1), ID(2));
  store.block(ID(1), ID(3));
  const report = store.addReport({ reason: 'spam', reporterId: ID(1), reportedId: ID(3), transcript: [{ who: 'reported', text: 'x'.repeat(900), at: 1 }] });
  store.setBan('u:' + ID(3), { until: Date.now() + 60000, reason: 'Spam', level: 1, at: 5 });
  const appeal = store.addAppeal({ userId: ID(3), banKey: 'u:' + ID(3), text: 'please' });
  return { token, report, appeal };
}

function check(store, { token, report, appeal }) {
  assert.strictEqual(store.pairOther(token, ID(1)), ID(2));
  assert.deepStrictEqual(store.blockedBy(ID(1)), [ID(3)]);
  assert.strictEqual(store.data.reports[0].id, report.id);
  assert.strictEqual(store.data.reports[0].transcript[0].text.length, 500);
  assert.ok(store.getActiveBan(['u:' + ID(3)]));
  assert.strictEqual(store.data.appeals[0].id, appeal.id);
  // The saved secret still protects the identity.
  assert.ok(store.authenticate(ID(1), SECRET));
  assert.ok(!store.authenticate(ID(1), 't'.repeat(24)));
}

test('memory store works without saving anything', async () => {
  const s = new Store();
  check(s, fill(s));
  await s.flush();
});

test('file store keeps everything across a restart', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'golpo-')), 'store.json');
  const a = new Store({ file, saveDelayMs: 10 });
  await a.load();
  const ids = fill(a);
  await a.flush();
  const b = new Store({ file });
  await b.load();
  check(b, ids);
});

test('nothing is written before the saved data has been read', async () => {
  const writes = [];
  const s = new Store({ file: '/nonexistent/never.json' });
  s.backend.write = async () => writes.push(1);
  s.createPair(ID(1), ID(2));
  await s.flush();
  assert.strictEqual(writes.length, 0);
});

test('old reports are dropped past the limit', () => {
  const s = new Store();
  for (let i = 0; i < MAX_REPORTS + 5; i++) s.addReport({ reason: 'spam', reporterId: ID(1), reportedId: ID(2) });
  assert.strictEqual(s.data.reports.length, MAX_REPORTS);
});

const url = process.env.TEST_DATABASE_URL;
test('Postgres store keeps records across a restart', { skip: !url && 'set TEST_DATABASE_URL to run' }, async () => {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: url });
  await pool.query('DROP TABLE IF EXISTS golpo_kv');
  await pool.end();

  const a = new Store({ databaseUrl: url, saveDelayMs: 10 });
  await a.load();
  const ids = fill(a);
  await a.flush();
  // Remove the pair and change a report, to check updates and deletes.
  const extra = a.createPair(ID(1), ID(4));
  await a.flush();
  a.removePair(extra, ID(1));
  a.setReportStatus(ids.report.id, 'dismissed');
  await a.flush();
  await a.close();

  const b = new Store({ databaseUrl: url });
  await b.load();
  check(b, ids);
  assert.strictEqual(b.pairOther(extra, ID(1)), null);
  assert.strictEqual(b.data.reports[0].status, 'dismissed');
  // Visitors with nothing worth keeping aren't written to the database.
  assert.ok(b.data.users[ID(1)]);
  assert.strictEqual(b.data.users[ID(9)], undefined);
  await b.close();
});
