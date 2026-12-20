'use strict';
const test = require('node:test');
const assert = require('node:assert');
const S = require('../public/js/safety');

test('detects distress in English, Bangla and Banglish', () => {
  assert.strictEqual(S.detectDistress('I want to die'), 'selfharm');
  assert.strictEqual(S.detectDistress('আমি মরে যেতে চাই'), 'selfharm');
  assert.strictEqual(S.detectDistress('ami more jete chai'), 'selfharm');
  assert.strictEqual(S.detectDistress('someone is blackmailing me'), 'danger');
  assert.strictEqual(S.detectDistress('this movie killed me lol'), null);
  assert.strictEqual(S.detectDistress('hello how are you'), null);
});

test('recognises a reply that is only laughing', () => {
  for (const t of ['haha', 'hahaha', 'LOL', '😂😂', 'হাহা', 'lmao']) assert.ok(S.isLaugh(t), t);
  for (const t of ['haha that is sad, I am sorry', 'hello', '']) assert.ok(!S.isLaugh(t), t);
});

test('spots contact details', () => {
  assert.ok(S.hasContactInfo('call me 01712345678'));
  assert.ok(S.hasContactInfo('+880 1712-345678'));
  assert.ok(S.hasContactInfo('me@example.com'));
  assert.ok(S.hasContactInfo('add me on whatsapp'));
  assert.ok(!S.hasContactInfo('I am 23 and live in Dhaka'));
});
