'use strict';
// Pure matchmaking logic: no sockets, so it can be unit tested.
//
// A waiting entry looks like:
// { id, userId, country, region: 'world'|'bd', mode: 'random'|'interests',
//   interests: string[], university: string, joinedAt, blocks: Set<userId>,
//   lastPartner: userId|null }

const INTEREST_WAIT_MS = 8000; // after this, an interests user is matched with anyone

function normInterest(s) {
  return String(s || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 30);
}

function normUniversity(s) {
  return String(s || '').trim().toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').slice(0, 80);
}

function sharedInterests(a, b) {
  if (!a.interests || !b.interests) return [];
  const set = new Set(a.interests);
  return b.interests.filter((i) => set.has(i));
}

// Can these two be put together at all?
function compatible(a, b) {
  if (a.id === b.id || a.userId === b.userId) return false;
  if (a.blocks && a.blocks.has(b.userId)) return false;
  if (b.blocks && b.blocks.has(a.userId)) return false;
  // "Only Bangladesh" needs the other person to be in Bangladesh too.
  if (a.region === 'bd' && b.country !== 'BD') return false;
  if (b.region === 'bd' && a.country !== 'BD') return false;
  return true;
}

// Is `a` (still) insisting on a shared interest?
function strict(a, now) {
  return a.mode === 'interests' && now - a.joinedAt < INTEREST_WAIT_MS;
}

function sameUniversity(a, b) {
  return !!a.university && a.university === b.university;
}

// Score a pair (higher is better), or return null if the pair is not acceptable right now.
function score(a, b, now) {
  if (!compatible(a, b)) return null;
  const shared = sharedInterests(a, b).length;
  const uni = sameUniversity(a, b);
  for (const x of [a, b]) {
    if (!strict(x, now)) continue;
    const y = x === a ? b : a;
    if (shared === 0) return null;
    // While strict, a university-holder waits for someone from the same university.
    if (x.university && x.university !== y.university) return null;
  }
  let s = shared * 10 + (uni ? 25 : 0);
  // Avoid re-pairing the people who just left each other, but don't forbid it.
  if (a.lastPartner === b.userId || b.lastPartner === a.userId) s -= 100;
  // Prefer whoever has waited longest.
  s += Math.min(5, (now - b.joinedAt) / 1000);
  return s;
}

class Matcher {
  constructor() {
    this.queue = new Map(); // id -> entry
  }

  add(entry) {
    this.queue.set(entry.id, entry);
  }

  remove(id) {
    return this.queue.delete(id);
  }

  has(id) {
    return this.queue.has(id);
  }

  get size() {
    return this.queue.size;
  }

  // Best partner for `a` among the queue, or null.
  bestFor(a, now = Date.now()) {
    let best = null;
    let bestScore = -Infinity;
    for (const b of this.queue.values()) {
      if (b.id === a.id) continue;
      const s = score(a, b, now);
      if (s === null) continue;
      if (s > bestScore) {
        bestScore = s;
        best = b;
      }
    }
    return best;
  }

  // Pair everyone who can be paired. Oldest waiters first. Returns [[a,b],...].
  run(now = Date.now()) {
    const pairs = [];
    const order = [...this.queue.values()].sort((x, y) => x.joinedAt - y.joinedAt);
    for (const a of order) {
      if (!this.queue.has(a.id)) continue;
      const b = this.bestFor(a, now);
      if (b) {
        this.queue.delete(a.id);
        this.queue.delete(b.id);
        pairs.push([a, b]);
      }
    }
    return pairs;
  }
}

module.exports = {
  Matcher,
  compatible,
  score,
  sharedInterests,
  normInterest,
  normUniversity,
  INTEREST_WAIT_MS,
};
