'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Matcher, score, INTEREST_WAIT_MS } = require('../server/matcher');

let n = 0;
function entry(over = {}) {
  n++;
  return Object.assign({ id: 's' + n, userId: 'u' + n, country: 'BD', region: 'world', mode: 'random', interests: [], university: '', joinedAt: 0, blocks: new Set(), lastPartner: null }, over);
}

test('two random users are matched', () => {
  const m = new Matcher();
  m.add(entry());
  m.add(entry());
  assert.strictEqual(m.run(0).length, 1);
  assert.strictEqual(m.size, 0);
});

test('only-Bangladesh users never meet people outside Bangladesh', () => {
  const m = new Matcher();
  m.add(entry({ region: 'bd' }));
  m.add(entry({ country: 'US' }));
  assert.strictEqual(m.run(0).length, 0);
  m.add(entry({ country: 'BD' }));
  assert.strictEqual(m.run(0).length, 1);
});

test('blocked users are never matched, either way round', () => {
  const a = entry();
  const b = entry();
  a.blocks.add(b.userId);
  assert.strictEqual(score(a, b, 0), null);
  assert.strictEqual(score(b, a, 0), null);
});

test('interest users wait for a shared interest, then widen', () => {
  const a = entry({ mode: 'interests', interests: ['cricket', 'music', 'anime'] });
  const b = entry({ mode: 'random' });
  assert.strictEqual(score(a, b, 1000), null);
  assert.notStrictEqual(score(a, b, INTEREST_WAIT_MS + 1), null);
});

test('shared interests and university are preferred', () => {
  const m = new Matcher();
  const a = entry({ mode: 'interests', interests: ['cricket', 'music', 'anime'], university: 'du', joinedAt: 0 });
  const other = entry({ mode: 'interests', interests: ['cricket', 'books', 'art'], university: 'buet', joinedAt: 1 });
  const same = entry({ mode: 'interests', interests: ['cricket', 'books', 'art'], university: 'du', joinedAt: 2 });
  m.add(a); m.add(other); m.add(same);
  const pairs = m.run(10);
  assert.strictEqual(pairs.length, 1);
  assert.deepStrictEqual(pairs[0].map((e) => e.id).sort(), [a.id, same.id].sort());
});

test('a recent partner is avoided when someone else is waiting', () => {
  const m = new Matcher();
  const a = entry({ joinedAt: 0 });
  const prev = entry({ joinedAt: 1 });
  const fresh = entry({ joinedAt: 1 });
  a.lastPartner = prev.userId;
  m.add(a); m.add(prev); m.add(fresh);
  const [pair] = m.run(5);
  assert.ok(pair.some((e) => e.id === fresh.id));
});

test('a recent partner can still be matched when no one else is there', () => {
  const m = new Matcher();
  const a = entry();
  const prev = entry();
  a.lastPartner = prev.userId;
  m.add(a); m.add(prev);
  assert.strictEqual(m.run(0).length, 1);
});
