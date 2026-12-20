// Safety helpers, shared by the page and the tests. Runs in the browser only:
// nothing here sends text anywhere.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OjanaSafety = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Phrases are matched on lower-cased text. Bangla, Banglish and English.
  const SELF_HARM = [
    /\bkill(ing)? my ?self\b/, /\bsuicid(e|al)\b/, /\bwant(ed)? to die\b/, /\bwanna die\b/, /\bend (it all|my life)\b/,
    /\bself[- ]?harm\b/, /\bcut(ting)? my ?self\b/, /\bno reason to live\b/, /\bdon'?t want to live\b/, /\bhurt(ing)? my ?self\b/,
    /আত্মহত্যা/, /আত্মহনন/, /মরে যেতে চাই/, /মরতে চাই/, /বাঁচতে চাই না/, /নিজেকে শেষ/, /নিজেকে মেরে/,
    /\batmohott?a\b/, /\bmore jete chai\b/, /\bmorte chai\b/, /\bbachte chai ?na\b/, /\bnijeke (shesh|sesh|mere)\b/,
  ];
  const DANGER = [
    /\b(he|she|they|someone|my \w+) (hits|beats|hurts|abuses|touches) me\b/, /\bbeing (abused|beaten|blackmailed|stalked)\b/,
    /\b(raped|rape)\b/, /\bsexual(ly)? (abuse|assault|harass)/, /\bblackmail(ing|ed)?\b/, /\bi('?m| am) (not safe|in danger|scared for my life)\b/,
    /ধর্ষণ/, /নির্যাতন/, /ব্ল্যাকমেইল/, /মারধর/, /যৌন হয়রানি/, /নিরাপদ না/,
    /\bdhorshon\b/, /\bnirjaton\b/, /\bblackmail kor/, /\bmar ?dhor\b/,
  ];

  function detectDistress(text) {
    const t = String(text || '').toLowerCase();
    if (SELF_HARM.some((r) => r.test(t))) return 'selfharm';
    if (DANGER.some((r) => r.test(t))) return 'danger';
    return null;
  }

  // A reply that is only laughing: "haha", "lol", "😂😂", "হাহা".
  function isLaugh(text) {
    const t = String(text || '').trim().toLowerCase();
    if (!t || t.length > 40) return false;
    return /^((ha|he|hi|ho){2,}h?|l+o+l+|lmao+|lmfao+|rofl|xd+|হা(হা)+|হে(হে)+|[😂🤣😆😹😅\s!.]+)+$/u.test(t);
  }

  const PHONE = /(\+?880[\s-]?|\b0)1[3-9]\d{2}[\s-]?\d{6}\b|\+\d[\d\s-]{8,}\d/;
  const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
  const SOCIAL = /\b(fb\.com|facebook\.com|instagram\.com|wa\.me|t\.me|snapchat|whatsapp|imo|telegram)\b/i;
  function hasContactInfo(text) {
    const t = String(text || '');
    return PHONE.test(t) || EMAIL.test(t) || SOCIAL.test(t);
  }

  const HELPLINES_BD = [
    { name: 'National emergency (police, fire, ambulance)', number: '999', note: 'Free, 24/7' },
    { name: 'Kaan Pete Roi (emotional support)', number: '09612-119911', note: 'Bangla & English' },
    { name: 'Talk Hope Bangladesh', number: '09638-881888', note: '24/7' },
    { name: 'Child Helpline', number: '1098', note: 'Free, 24/7, for under-18s' },
    { name: 'Violence against women & children', number: '109', note: 'Free, 24/7' },
  ];

  return { detectDistress, isLaugh, hasContactInfo, HELPLINES_BD };
});
