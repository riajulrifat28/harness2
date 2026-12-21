'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { io: connect } = require('socket.io-client');
const { createApp } = require('../server/app');

const rid = () => crypto.randomBytes(18).toString('base64url');

async function setup(t, config, opts) {
  const app = createApp(Object.assign({ config: Object.assign({ matchTickMs: 50 }, config), adminToken: 'secret-admin-token' }, opts));
  await new Promise((r) => app.server.listen(0, r));
  const url = 'http://localhost:' + app.server.address().port;
  const clients = [];
  t.after(async () => { clients.forEach((c) => c.close()); await app.close(); });
  async function client(opts = {}) {
    const id = opts.id || { userId: rid(), secret: rid() };
    const c = connect(url, { transports: ['websocket'], forceNew: true, extraHeaders: opts.country ? { 'cf-ipcountry': opts.country } : {} });
    clients.push(c);
    c.id_ = id;
    c.hello = await new Promise((res) => c.on('connect', () => c.emit('hello', Object.assign({ tz: 'Asia/Dhaka' }, id), res)));
    return c;
  }
  return { app, url, client };
}

const once = (c, ev, ms = 3000) => new Promise((res, rej) => {
  const timer = setTimeout(() => rej(new Error('timeout waiting for ' + ev)), ms);
  c.once(ev, (p) => { clearTimeout(timer); res(p); });
});
const ack = (c, ev, payload) => new Promise((res) => c.emit(ev, payload, res));

test('two strangers match, chat, see typing, and Next ends it for the other', async (t) => {
  const { client } = await setup(t);
  const a = await client();
  const b = await client();
  assert.strictEqual(a.hello.country, 'BD');
  const ma = once(a, 'matched');
  const mb = once(b, 'matched');
  a.emit('find', { region: 'world' });
  b.emit('find', { region: 'world' });
  assert.strictEqual((await ma).kind, 'stranger');
  await mb;

  const typing = once(b, 'typing');
  a.emit('typing', true);
  assert.strictEqual(await typing, true);

  const got = once(b, 'msg');
  const sent = once(a, 'msg:sent');
  a.emit('msg', { text: '  hi <b>there</b>  ', cid: 'x1' });
  assert.strictEqual((await got).text, 'hi <b>there</b>');
  assert.strictEqual((await sent).cid, 'x1');

  const left = once(b, 'partner_left');
  a.emit('leave');
  await left;
});

test('interest matching shares the common interests', async (t) => {
  const { client } = await setup(t);
  const a = await client();
  const b = await client();
  const ma = once(a, 'matched');
  a.emit('find', { mode: 'interests', interests: ['Cricket', 'music', 'anime'] });
  b.emit('find', { mode: 'interests', interests: ['cricket', 'books', 'anime'] });
  assert.deepStrictEqual((await ma).shared.sort(), ['anime', 'cricket']);
});

test('interest mode needs 3 interests and Only Bangladesh needs Bangladesh', async (t) => {
  const { client } = await setup(t);
  const a = await client({ country: 'US' });
  let err = once(a, 'error_msg');
  a.emit('find', { mode: 'interests', interests: ['a', 'b'] });
  assert.match((await err).message, /3 interests/);
  err = once(a, 'error_msg');
  a.emit('find', { region: 'bd' });
  assert.match((await err).message, /Bangladesh/);
});

test('mutual Stay in touch makes friends who can talk again later', async (t) => {
  const { client } = await setup(t);
  const a = await client();
  const b = await client();
  const m = once(b, 'matched');
  a.emit('find', {});
  b.emit('find', {});
  await m;
  const asked = once(b, 'stay:asked');
  a.emit('stay');
  await asked;
  const ma = once(a, 'stay:mutual');
  const mb = once(b, 'stay:mutual');
  b.emit('stay');
  const { pairToken } = await ma;
  assert.strictEqual((await mb).pairToken, pairToken);

  const ended = once(b, 'partner_left');
  a.emit('leave');
  await ended;

  const presence = await ack(a, 'friend:presence', [pairToken, 'nope']);
  assert.deepStrictEqual(presence, { [pairToken]: 'online', nope: 'gone' });

  const invite = once(b, 'friend:invite');
  const first = await ack(a, 'friend:talk', { pairToken });
  assert.strictEqual(first.connected, false);
  assert.strictEqual((await invite).pairToken, pairToken);
  const fa = once(a, 'matched');
  const second = await ack(b, 'friend:talk', { pairToken });
  assert.strictEqual(second.connected, true);
  assert.strictEqual((await fa).kind, 'friend');

  // A stranger can't use someone else's token.
  const c = await client();
  assert.strictEqual((await ack(c, 'friend:talk', { pairToken })).ok, false);
});

test('a blocked stranger is never matched again', async (t) => {
  const { client } = await setup(t);
  const a = await client();
  const b = await client();
  const m = once(a, 'matched');
  a.emit('find', {});
  b.emit('find', {});
  await m;
  await ack(a, 'block', {});
  a.emit('find', {});
  b.emit('find', {});
  await assert.rejects(once(a, 'matched', 400));
});

test('a stolen identity is rejected', async (t) => {
  const { client } = await setup(t);
  const a = await client();
  const c = connect(a.io.uri, { transports: ['websocket'], forceNew: true });
  t.after(() => c.close());
  await once(c, 'connect');
  const err = once(c, 'error_msg');
  c.emit('hello', { userId: a.id_.userId, secret: rid() });
  assert.strictEqual((await err).code, 'bad_identity');
});

test('reports from enough different people ban the user, who can appeal', async (t) => {
  const { client, url } = await setup(t, { reportThreshold: 2 });
  const bad = await client();
  let banned = null;
  for (let i = 0; i < 2; i++) {
    const r = await client();
    const m = once(r, 'matched');
    bad.emit('find', {});
    r.emit('find', {});
    await m;
    const got = once(r, 'msg');
    bad.emit('msg', { text: 'buy followers cheap' });
    await got;
    if (i === 1) banned = once(bad, 'banned');
    assert.deepStrictEqual(await ack(r, 'report', { reason: 'spam' }), { ok: true });
  }
  const ban = await banned;
  assert.strictEqual(ban.reason, 'Spam, ads or selling');
  assert.ok(ban.until > Date.now() + 23 * 3600 * 1000);

  // Banned users can't search.
  const again = once(bad, 'banned');
  bad.emit('find', {});
  await again;

  assert.strictEqual((await ack(bad, 'appeal', { text: 'short' })).ok, false);
  assert.strictEqual((await ack(bad, 'appeal', { text: 'I was only joking, sorry, it will not happen again.' })).ok, true);

  const res = await fetch(url + '/api/admin/overview', { headers: { Authorization: 'Bearer secret-admin-token' } });
  const d = await res.json();
  assert.strictEqual(d.reports.length, 2);
  assert.strictEqual(d.reports[0].transcript[0].text, 'buy followers cheap');
  assert.strictEqual(d.appeals.length, 1);
  assert.strictEqual((await fetch(url + '/api/admin/overview')).status, 401);

  await fetch(url + '/api/admin/appeal/' + d.appeals[0].id, { method: 'POST', headers: { Authorization: 'Bearer secret-admin-token', 'Content-Type': 'application/json' }, body: JSON.stringify({ accept: true }) });
  const w = once(bad, 'waiting');
  bad.emit('find', {});
  await w;
});

test('messages are rate limited', async (t) => {
  const { client } = await setup(t, { messagesPerWindow: 3 });
  const a = await client();
  const b = await client();
  const m = once(a, 'matched');
  a.emit('find', {});
  b.emit('find', {});
  await m;
  const err = once(a, 'error_msg');
  for (let i = 0; i < 4; i++) a.emit('msg', { text: 'm' + i });
  assert.strictEqual((await err).code, 'rate');
});

test('DEV_COUNTRY puts every visitor in that country for local testing', async (t) => {
  const app = createApp({ config: { matchTickMs: 50 }, devCountry: 'bd' });
  await new Promise((r) => app.server.listen(0, r));
  const c = connect('http://localhost:' + app.server.address().port, { transports: ['websocket'], forceNew: true });
  t.after(async () => { c.close(); await app.close(); });
  await once(c, 'connect');
  const hello = await new Promise((res) => c.emit('hello', { userId: rid(), secret: rid(), tz: 'Asia/Riyadh' }, res));
  assert.strictEqual(hello.country, 'BD');
});

// The test runner swallows errors thrown inside socket handlers, but in production they
// stop the process. Collect them so a test can assert there were none.
function watchCrashes(t) {
  const crashes = [];
  const onCrash = (e) => crashes.push(e.message);
  process.on('uncaughtException', onCrash);
  t.after(() => process.off('uncaughtException', onCrash));
  return crashes;
}

test('an empty hello does not take the server down', async (t) => {
  const crashes = watchCrashes(t);
  const { client, url } = await setup(t);
  const c = connect(url, { transports: ['websocket'], forceNew: true });
  t.after(() => c.close());
  await once(c, 'connect');
  c.emit('hello', null);
  assert.strictEqual((await client()).hello.online, 1);
  assert.deepStrictEqual(crashes, []);
});

test('an identity named after a built-in object property is rejected', async (t) => {
  const { url } = await setup(t);
  const c = connect(url, { transports: ['websocket'], forceNew: true });
  t.after(() => c.close());
  await once(c, 'connect');
  const err = once(c, 'error_msg');
  c.emit('hello', { userId: 'propertyIsEnumerable', secret: rid() });
  assert.strictEqual((await err).code, 'bad_identity');
});

test('malformed events do not take the server down', async (t) => {
  const crashes = watchCrashes(t);
  const { client } = await setup(t);
  const a = await client();
  const b = await client();
  const m = once(a, 'matched');
  a.emit('find', {});
  b.emit('find', {});
  await m;
  const x = { toString: null, valueOf: null }; // can't be turned into a string
  const hostile = { text: x, note: x, reason: x, pairToken: x, mode: 'interests', interests: [x] };
  for (const ev of ['msg', 'report', 'friend:talk', 'friend:cancel', 'friend:remove', 'appeal', 'find']) {
    a.emit(ev, null);
    a.emit(ev, hostile);
  }
  a.emit('friend:presence', [x], () => {});
  // Events on one socket are handled in order, so this reply means all of the above were processed.
  assert.deepStrictEqual(await ack(a, 'friend:presence', ['nope']), { nope: 'gone' });
  assert.deepStrictEqual(crashes, []);
});

async function reportOnce(t, opts) {
  const { client, app } = await setup(t, {}, opts);
  const a = await client();
  const b = await client();
  const m = once(a, 'matched');
  a.emit('find', {});
  b.emit('find', {});
  await m;
  await ack(a, 'report', { reason: 'spam' });
  return app.store.data.reports[0];
}

test('a report stores no IP hash when IP bans are off', async (t) => {
  assert.strictEqual((await reportOnce(t, { ipBans: false })).reportedIpHash, null);
});

test('a report stores an IP hash when IP bans are on', async (t) => {
  assert.match((await reportOnce(t, { ipBans: true })).reportedIpHash, /^[0-9a-f]{64}$/);
});
