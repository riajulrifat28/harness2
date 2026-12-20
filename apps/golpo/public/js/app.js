/* Golpo client. Everything the user types is put on the page with textContent, never as HTML. */
(function () {
  'use strict';

  const S = window.GolpoSafety;
  const $ = (id) => document.getElementById(id);
  const DAY = 24 * 3600 * 1000;
  const SAVE_LIMIT_PER_DAY = 5;
  const CODE_PREFIX = 'GOLPO1-'; // backup codes start with this
  const SUGGESTIONS = ['cricket', 'football', 'movies', 'music', 'anime', 'gaming', 'books', 'coding', 'travel', 'food', 'memes', 'study', 'photography', 'art', 'k-drama', 'fitness', 'poetry', 'tech', 'startups', 'pets'];

  // ---------- tiny DOM helper ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  // ---------- storage ----------
  const store = {
    get(key, fallback) {
      try {
        const v = localStorage.getItem('golpo.' + key);
        return v == null ? fallback : JSON.parse(v);
      } catch (e) {
        return fallback;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem('golpo.' + key, JSON.stringify(value));
      } catch (e) {
        toast('Your browser storage is full or blocked.');
      }
    },
    del(key) {
      try { localStorage.removeItem('golpo.' + key); } catch (e) {}
    },
  };

  function randomId(bytes) {
    const a = new Uint8Array(bytes);
    crypto.getRandomValues(a);
    return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function identity() {
    let id = store.get('id', null);
    if (!id || !id.userId || !id.secret) {
      id = { userId: randomId(18), secret: randomId(24) };
      store.set('id', id);
    }
    return id;
  }

  // ---------- toast ----------
  let toastTimer = null;
  function toast(text, action) {
    const root = $('toastRoot');
    root.replaceChildren();
    const el = h('div', { class: 'toast', role: 'status' }, h('span', { text }));
    if (action) el.append(h('button', { class: 'btn small primary', type: 'button', text: action.label, onclick: () => { root.replaceChildren(); action.run(); } }));
    root.append(el);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => root.replaceChildren(), action ? 12000 : 3500);
  }

  // ---------- modal ----------
  let modalOpen = null;
  function openModal(build, opts = {}) {
    closeModal();
    const root = $('modalRoot');
    const modal = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' });
    const scrim = h('div', { class: 'scrim' }, modal);
    const close = () => closeModal();
    build(modal, close);
    if (!opts.locked) {
      scrim.addEventListener('click', (e) => { if (e.target === scrim) close(); });
    }
    root.append(scrim);
    modalOpen = { scrim, locked: !!opts.locked, onClose: opts.onClose };
    const focusable = modal.querySelector('textarea, input, button');
    if (focusable) setTimeout(() => focusable.focus(), 30);
  }
  function closeModal() {
    if (!modalOpen) return;
    const m = modalOpen;
    modalOpen = null;
    m.scrim.remove();
    if (m.onClose) m.onClose();
  }

  function confirmModal({ title, body, yes, no = 'Cancel', danger }) {
    return new Promise((resolve) => {
      let answered = false;
      openModal((m, close) => {
        m.append(
          h('h2', { text: title }),
          h('p', { text: body }),
          h('div', { class: 'actions' },
            h('button', { class: 'btn ghost', type: 'button', text: no, onclick: () => { answered = true; close(); resolve(false); } }),
            h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), type: 'button', text: yes, onclick: () => { answered = true; close(); resolve(true); } })
          )
        );
      }, { onClose: () => { if (!answered) resolve(false); } });
    });
  }

  // ---------- theme & sound ----------
  function applyTheme(choice) {
    store.set('theme', choice);
    try { localStorage.setItem('golpo.theme', choice); } catch (e) {}
    const dark = choice === 'dark' || (choice === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    document.querySelector('meta[name=theme-color]').setAttribute('content', dark ? '#14131f' : '#fbf7f0');
    document.querySelectorAll('[data-theme-choice]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeChoice === choice)));
  }
  function themeChoice() {
    try { return localStorage.getItem('golpo.theme') || 'system'; } catch (e) { return 'system'; }
  }
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (themeChoice() === 'system') applyTheme('system'); });

  let audioCtx = null;
  function beep(kind) {
    if (!store.get('sound', true)) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.type = 'sine';
      o.frequency.value = kind === 'match' ? 660 : 880;
      g.gain.setValueAtTime(0.0001, audioCtx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.12, audioCtx.currentTime + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + (kind === 'match' ? 0.35 : 0.15));
      o.connect(g).connect(audioCtx.destination);
      o.start();
      o.stop(audioCtx.currentTime + 0.4);
    } catch (e) {}
  }

  // ---------- views ----------
  const VIEWS = ['homeView', 'chatView', 'friendsView', 'savedView', 'readerView'];
  let currentView = 'homeView';
  function show(view) {
    currentView = view;
    VIEWS.forEach((v) => { $(v).hidden = v !== view; });
    if (view === 'friendsView') renderFriends();
    if (view === 'savedView') renderSaved();
    stopPresence();
    if (view === 'friendsView') startPresence();
  }
  document.querySelectorAll('.back').forEach((b) => b.addEventListener('click', () => show('homeView')));
  $('brand').addEventListener('click', () => {
    if (chat.phase === 'chatting' || chat.phase === 'waiting') show('chatView');
    else show('homeView');
  });

  // ---------- preferences (home) ----------
  const prefs = Object.assign({ region: 'world', interestsOn: false, interests: [], university: '' }, store.get('prefs', {}));
  let country = 'XX';
  function savePrefs() { store.set('prefs', prefs); }

  function renderPrefs() {
    document.querySelectorAll('[data-region]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.region === prefs.region)));
    $('interestToggle').checked = prefs.interestsOn;
    $('interestBox').hidden = !prefs.interestsOn;
    $('university').value = prefs.university;
    const mine = $('myInterests');
    mine.replaceChildren(...prefs.interests.map((i) =>
      h('button', { class: 'chip on', type: 'button', 'aria-label': 'Remove ' + i, onclick: () => { prefs.interests = prefs.interests.filter((x) => x !== i); savePrefs(); renderPrefs(); } }, i, h('span', { class: 'x', 'aria-hidden': 'true', text: '✕' }))
    ));
    if (!prefs.interests.length) mine.append(h('span', { class: 'hint', text: 'No interests yet.' }));
    $('suggestions').replaceChildren(...SUGGESTIONS.filter((s) => !prefs.interests.includes(s)).slice(0, 12).map((s) =>
      h('button', { class: 'chip', type: 'button', text: '+ ' + s, onclick: () => addInterest(s) })
    ));
    const hint = $('regionHint');
    if (prefs.region === 'bd' && country !== 'BD') {
      hint.hidden = false;
      hint.textContent = "You don't seem to be in Bangladesh, so you can only use Worldwide.";
    } else hint.hidden = true;
  }

  function addInterest(raw) {
    const v = String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 30);
    if (!v) return;
    if (prefs.interests.includes(v)) return;
    if (prefs.interests.length >= 20) return toast('That\'s plenty of interests (20 max).');
    prefs.interests.push(v);
    savePrefs();
    renderPrefs();
  }

  document.querySelectorAll('[data-region]').forEach((b) => b.addEventListener('click', () => { prefs.region = b.dataset.region; savePrefs(); renderPrefs(); }));
  $('interestToggle').addEventListener('change', (e) => { prefs.interestsOn = e.target.checked; savePrefs(); renderPrefs(); });
  $('interestForm').addEventListener('submit', (e) => {
    e.preventDefault();
    $('interestInput').value.split(',').forEach(addInterest);
    $('interestInput').value = '';
  });
  $('university').addEventListener('input', (e) => { prefs.university = e.target.value.slice(0, 80); savePrefs(); });
  $('agree').checked = !!store.get('agreed', false);
  $('agree').addEventListener('change', (e) => store.set('agreed', e.target.checked));

  // ---------- socket ----------
  const me = identity();
  const socket = io({ transports: ['websocket', 'polling'] });
  let banned = null;
  let ready = false;

  socket.on('connect', () => {
    socket.emit('hello', { userId: me.userId, secret: me.secret, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }, (r) => {
      ready = true;
      country = r.country;
      $('online').textContent = r.online;
      renderPrefs();
      if (r.ban) showBan(r.ban);
      if (chat.phase === 'chatting' || chat.phase === 'waiting') {
        // The connection dropped mid-chat; that chat is gone.
        endLocal('Connection lost. The chat ended.');
      }
    });
  });
  socket.on('disconnect', () => { ready = false; });
  socket.on('online', (p) => { $('online').textContent = p.count; });
  socket.on('error_msg', (p) => {
    if (p.code === 'bad_identity') return identityProblem();
    if (chat.phase === 'waiting') { chat.phase = 'idle'; show('homeView'); }
    toast(p.message);
  });
  socket.on('banned', (b) => {
    if (chat.phase === 'chatting' || chat.phase === 'waiting') endLocal('You were removed from the chat.');
    showBan(b);
  });

  // ---------- chat state ----------
  const chat = {
    phase: 'idle', // idle | waiting | chatting | ended
    kind: 'stranger',
    shared: [],
    messages: [],
    pairToken: null,
    friendName: '',
    staySent: false,
    stayAsked: false,
    partnerHurting: 0, // how many of their messages ago they shared something painful
    supportShown: {},
    contactOk: false,
    saved: false,
    startedAt: 0,
  };

  function resetChat(kind) {
    Object.assign(chat, {
      kind: kind || 'stranger', shared: [], messages: [], pairToken: null, friendName: '', staySent: false, stayAsked: false,
      partnerHurting: 0, supportShown: {}, contactOk: false, saved: false, startedAt: Date.now(),
    });
    $('messages').replaceChildren();
    $('typing').replaceChildren();
    $('msgInput').value = '';
    autoGrow();
  }

  function sysMsg(content, actions) {
    const el = h('div', { class: 'sys' });
    if (typeof content === 'string') el.textContent = content; else el.append(content);
    if (actions && actions.length) el.append(h('div', { class: 'actions' }, actions));
    $('messages').append(el);
    scrollDown();
    return el;
  }

  function bubble(m) {
    const el = h('div', { class: 'msg ' + (m.me ? 'me' : 'them') + (m.pending ? ' pending' : ''), text: m.text });
    el.title = new Date(m.at).toLocaleTimeString();
    return el;
  }

  function scrollDown() {
    const box = $('messages');
    box.scrollTop = box.scrollHeight;
  }

  function setChatUI() {
    const chatting = chat.phase === 'chatting';
    const waiting = chat.phase === 'waiting';
    $('waitingBox').hidden = !waiting;
    $('messages').hidden = waiting;
    $('typing').hidden = waiting;
    $('composer').hidden = waiting;
    $('msgInput').disabled = !chatting;
    $('sendBtn').disabled = !chatting;
    $('stayBtn').hidden = !(chatting && chat.kind === 'stranger');
    $('stayBtn').disabled = chat.staySent;
    $('stayBtn').textContent = chat.staySent ? '⏳ Asked' : chat.stayAsked ? '🤝 Stay in touch too' : '🤝 Stay in touch';
    $('chatMenuBtn').hidden = waiting;
    $('nextBtn').textContent = chatting ? 'Next' : 'New';
    $('nextBtn').classList.remove('confirm');
    if (waiting) {
      $('chatTitle').textContent = chat.kind === 'friend' ? 'Waiting for ' + chat.friendName : 'Finding a stranger';
      $('chatSub').textContent = prefs.region === 'bd' ? 'Only Bangladesh' : 'Worldwide';
    } else if (chat.kind === 'friend') {
      $('chatTitle').textContent = chat.friendName || 'Friend';
      $('chatSub').textContent = chatting ? 'Friend chat' : 'Chat ended';
    } else {
      $('chatTitle').textContent = 'Stranger';
      $('chatSub').textContent = chat.shared.length ? 'You both like: ' + chat.shared.join(', ') : chatting ? 'Say hi 👋' : 'Chat ended';
    }
  }

  // ---------- quick human check ----------
  function quickCheck() {
    if (sessionStorage.getItem('golpo.human')) return Promise.resolve(true);
    const items = [['🌙', 'moon'], ['🌳', 'tree'], ['🐟', 'fish'], ['⚽', 'ball'], ['🍎', 'apple'], ['🚲', 'bicycle'], ['⭐', 'star'], ['☂️', 'umbrella']];
    const pick = items.sort(() => Math.random() - 0.5).slice(0, 4);
    const target = pick[Math.floor(Math.random() * 4)];
    return new Promise((resolve) => {
      let done = false;
      openModal((m, close) => {
        m.append(
          h('h2', { text: 'Quick check' }),
          h('p', { text: 'Tap the ' + target[1] + '. This keeps bots out.' }),
          h('div', { class: 'quick-grid' }, pick.map(([emo, name]) => h('button', {
            type: 'button', 'aria-label': name, text: emo,
            onclick: () => {
              done = true;
              close();
              if (name === target[1]) { sessionStorage.setItem('golpo.human', '1'); resolve(true); }
              else { toast('That wasn\'t it. Try again.'); resolve(false); }
            },
          })))
        );
      }, { onClose: () => { if (!done) resolve(false); } });
    });
  }

  // ---------- find / next ----------
  async function start() {
    if (banned) return showBan(banned);
    if (!$('agree').checked) {
      toast('Please confirm you\'re 18+ and agree to the rules.');
      $('agree').focus();
      return;
    }
    if (prefs.interestsOn && prefs.interests.length < 3) {
      toast('Add at least 3 interests, or turn off Match by interests.');
      $('interestInput').focus();
      return;
    }
    if (prefs.region === 'bd' && country !== 'BD') {
      toast('Only Bangladesh is for people in Bangladesh. Choose Worldwide.');
      return;
    }
    if (!(await quickCheck())) return;
    find();
  }

  function find() {
    if (!ready) return toast('Connecting… try again in a moment.');
    resetChat('stranger');
    chat.phase = 'waiting';
    $('waitingText').textContent = prefs.interestsOn ? 'Looking for someone who shares your interests…' : 'Looking for someone…';
    $('waitingHint').textContent = prefs.interestsOn ? prefs.interests.slice(0, 6).join(' · ') : '';
    show('chatView');
    setChatUI();
    socket.emit('find', {
      region: prefs.region,
      mode: prefs.interestsOn ? 'interests' : 'random',
      interests: prefs.interestsOn ? prefs.interests : [],
      university: prefs.interestsOn ? prefs.university : '',
    });
  }

  socket.on('waiting', (p) => {
    if (p && p.widened) {
      $('waitingText').textContent = 'No one shares your interests right now. Looking for anyone…';
    }
  });

  socket.on('matched', (p) => {
    const kind = p.kind;
    const wasFriendName = chat.friendName;
    resetChat(kind);
    chat.phase = 'chatting';
    chat.shared = p.shared || [];
    chat.pairToken = p.pairToken || null;
    if (kind === 'friend') {
      const f = friends().find((x) => x.token === p.pairToken);
      chat.friendName = (f && f.name) || wasFriendName || 'Friend';
      sysMsg('You\'re chatting with your friend ' + chat.friendName + '.');
    } else {
      sysMsg(chat.shared.length ? 'You\'re now chatting with a stranger. You both like ' + chat.shared.join(', ') + '.' : 'You\'re now chatting with a random stranger. Say hi!');
    }
    closeFriendWait();
    show('chatView');
    setChatUI();
    beep('match');
    if (window.matchMedia('(min-width: 720px)').matches) $('msgInput').focus();
  });

  socket.on('partner_left', () => {
    endLocal(chat.kind === 'friend' ? chat.friendName + ' left the chat.' : 'The stranger left the chat.');
  });

  function endLocal(text) {
    if (chat.phase !== 'chatting' && chat.phase !== 'waiting') return;
    const wasChatting = chat.phase === 'chatting';
    chat.phase = 'ended';
    $('typing').replaceChildren();
    if (!wasChatting) { show('homeView'); chat.phase = 'idle'; if (text) toast(text); return; }
    const actions = [h('button', { class: 'btn small primary', type: 'button', text: 'Find someone new', onclick: () => find() })];
    if (chat.messages.length && !chat.saved) actions.push(h('button', { class: 'btn small ghost', type: 'button', text: 'Save chat', onclick: () => saveChat() }));
    actions.push(h('button', { class: 'btn small ghost', type: 'button', text: 'Home', onclick: () => { chat.phase = 'idle'; show('homeView'); } }));
    sysMsg(h('strong', { text }), actions);
    setChatUI();
  }

  function leaveChat() {
    if (chat.phase === 'chatting') {
      socket.emit('leave');
      endLocal('You left the chat.');
    }
  }

  let nextArmed = null;
  function nextPressed() {
    if (chat.phase === 'waiting') return;
    if (chat.phase !== 'chatting') return find();
    if (nextArmed) {
      clearTimeout(nextArmed);
      nextArmed = null;
      if (chat.kind === 'friend') return leaveChat();
      socket.emit('leave');
      chat.phase = 'ended';
      find();
      return;
    }
    $('nextBtn').textContent = 'Sure?';
    $('nextBtn').classList.add('confirm');
    nextArmed = setTimeout(() => {
      nextArmed = null;
      $('nextBtn').textContent = 'Next';
      $('nextBtn').classList.remove('confirm');
    }, 3000);
  }
  $('nextBtn').addEventListener('click', nextPressed);
  $('cancelBtn').addEventListener('click', () => {
    if (chat.kind === 'friend' && chat.pairToken) socket.emit('friend:cancel', { pairToken: chat.pairToken });
    else socket.emit('cancel');
    closeFriendWait();
    chat.phase = 'idle';
    show('homeView');
  });
  $('startBtn').addEventListener('click', start);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (modalOpen) { if (!modalOpen.locked) closeModal(); return; }
    if (!$('drawer').hidden) return closeDrawer();
    if (!$('chatMenu').hidden) return toggleMenu(false);
    if (currentView === 'chatView' && chat.phase !== 'waiting') { e.preventDefault(); nextPressed(); }
  });

  // ---------- messages ----------
  function autoGrow() {
    const t = $('msgInput');
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight, 140) + 'px';
  }

  let typingOn = false;
  let typingTimer = null;
  $('msgInput').addEventListener('input', () => {
    autoGrow();
    if (chat.phase !== 'chatting') return;
    if (!typingOn) { typingOn = true; socket.emit('typing', true); }
    clearTimeout(typingTimer);
    typingTimer = setTimeout(stopTyping, 2500);
  });
  function stopTyping() {
    clearTimeout(typingTimer);
    if (typingOn) { typingOn = false; socket.emit('typing', false); }
  }
  $('msgInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendCurrent();
    }
  });
  $('composer').addEventListener('submit', (e) => { e.preventDefault(); sendCurrent(); });

  async function sendCurrent() {
    if (chat.phase !== 'chatting') return;
    const input = $('msgInput');
    const text = input.value.trim();
    if (!text) return;
    if (chat.partnerHurting > 0 && S.isLaugh(text)) {
      const go = await confirmModal({
        title: 'Your chat partner shared something painful',
        body: 'Laughing at someone who is hurting is against our rules and can get you banned. Be kind, or leave the chat.',
        yes: 'Send anyway', no: 'Don\'t send', danger: true,
      });
      if (!go) return;
    }
    if (!chat.contactOk && S.hasContactInfo(text)) {
      const go = await confirmModal({
        title: 'Share contact details?',
        body: 'This looks like a phone number, email or social account. Strangers can misuse it. Only share if you really trust this person.',
        yes: 'Send anyway', no: 'Don\'t send',
      });
      if (!go) return;
      chat.contactOk = true;
    }
    if (chat.phase !== 'chatting') return;
    input.value = '';
    autoGrow();
    stopTyping();
    const cid = randomId(6);
    const m = { me: true, text, at: Date.now(), cid, pending: true };
    chat.messages.push(m);
    m.el = bubble(m);
    $('messages').append(m.el);
    scrollDown();
    socket.emit('msg', { text, cid });
    const kind = S.detectDistress(text);
    if (kind && !chat.supportShown[kind]) {
      chat.supportShown[kind] = true;
      showSupport(kind, 'self');
    }
  }

  socket.on('msg:sent', (p) => {
    const m = chat.messages.find((x) => x.cid === p.cid);
    if (m) { m.pending = false; m.el && m.el.classList.remove('pending'); }
  });

  socket.on('msg', (p) => {
    if (chat.phase !== 'chatting') return;
    const m = { me: false, text: p.text, at: p.at };
    chat.messages.push(m);
    $('typing').replaceChildren();
    $('messages').append(bubble(m));
    scrollDown();
    if (document.hidden) beep('msg');
    if (chat.partnerHurting > 0) chat.partnerHurting--;
    const kind = S.detectDistress(p.text);
    if (kind) {
      chat.partnerHurting = 4;
      if (!chat.supportShown['other-' + kind]) {
        chat.supportShown['other-' + kind] = true;
        sysMsg(
          h('span', {}, 'Your chat partner may be going through something hard. Please be kind. '),
          [h('button', { class: 'btn small ghost', type: 'button', text: 'How to help', onclick: () => showSupport(kind, 'other') })]
        );
      }
    }
  });

  socket.on('typing', (on) => {
    const t = $('typing');
    t.replaceChildren();
    if (on && chat.phase === 'chatting') {
      t.append(h('span', { class: 'dots', 'aria-hidden': 'true' }, h('span'), h('span'), h('span')), (chat.kind === 'friend' ? chat.friendName : 'Stranger') + ' is typing…');
    }
  });

  // ---------- support / helplines ----------
  function helplineList() {
    return h('ul', { class: 'helplines' }, S.HELPLINES_BD.map((x) =>
      h('li', {}, h('span', {}, h('strong', { text: x.name }), h('br'), h('small', { text: x.note })), h('a', { href: 'tel:' + x.number.replace(/[^\d+]/g, ''), text: x.number }))
    ));
  }

  function showSupport(kind, who) {
    openModal((m, close) => {
      if (who === 'self') {
        m.append(
          h('h2', { text: kind === 'selfharm' ? 'You don\'t have to carry this alone' : 'Are you safe right now?' }),
          h('p', { text: kind === 'selfharm'
            ? 'It sounds like things are really hard. Talking to someone trained can help. These lines are free or low cost and confidential.'
            : 'If someone is hurting or threatening you, you deserve help. If you are in danger now, call 999.' })
        );
      } else {
        m.append(
          h('h2', { text: 'Helping someone who is struggling' }),
          h('p', { text: 'Listen, be kind and don\'t judge. You can share these numbers with them. If they are in immediate danger, they should call 999.' })
        );
      }
      m.append(
        helplineList(),
        h('p', { class: 'hint', style: 'margin-top:12px' }, 'Outside Bangladesh? Find a free helpline at ', h('a', { href: 'https://findahelpline.com', target: '_blank', rel: 'noopener', text: 'findahelpline.com' }), '.'),
        h('div', { class: 'actions' },
          h('button', { class: 'btn ghost', type: 'button', text: 'End chat', onclick: () => { close(); leaveChat(); } }),
          h('button', { class: 'btn primary', type: 'button', text: 'Keep chatting', onclick: close })
        )
      );
    });
  }

  // ---------- chat menu ----------
  function toggleMenu(open) {
    const list = $('chatMenu');
    list.hidden = !open;
    $('chatMenuBtn').setAttribute('aria-expanded', String(open));
  }
  $('chatMenuBtn').addEventListener('click', (e) => { e.stopPropagation(); toggleMenu($('chatMenu').hidden); });
  document.addEventListener('click', () => toggleMenu(false));
  $('chatMenu').addEventListener('click', (e) => {
    const act = e.target.closest('button') && e.target.closest('button').dataset.act;
    toggleMenu(false);
    if (act === 'save') saveChat();
    if (act === 'block') blockFlow();
    if (act === 'report') reportFlow();
    if (act === 'help') showSupport('selfharm', 'self');
  });

  async function blockFlow() {
    if (chat.phase !== 'chatting') return toast('You can block someone during a chat.');
    const who = chat.kind === 'friend' ? chat.friendName : 'this stranger';
    const ok = await confirmModal({ title: 'Block ' + who + '?', body: 'The chat ends and you will never be matched with them again.' + (chat.kind === 'friend' ? ' They are also removed from your friends.' : ''), yes: 'Block', danger: true });
    if (!ok || chat.phase !== 'chatting') return;
    if (chat.kind === 'friend') removeFriendLocal(chat.pairToken);
    socket.emit('block', {}, () => {});
    endLocal('Blocked. You won\'t meet them again.');
  }

  function reportFlow() {
    if (chat.phase !== 'chatting') return toast('You can report someone during a chat. If a chat already ended, use Block next time.');
    const reasons = [['spam', 'Spam, ads or selling'], ['bot', 'Bot or AI'], ['abuse', 'Abuse or harassment'], ['underage', 'Underage or unsafe']];
    openModal((m, close) => {
      const form = h('form', {});
      form.append(
        h('h2', { text: 'Report' }),
        h('p', { text: 'The chat ends, the recent messages go to our moderators, and we find you someone new. False or revenge reports can get you warned or banned.' }),
        h('div', { class: 'radio-list' }, reasons.map(([v, label]) => h('label', {}, h('input', { type: 'radio', name: 'reason', value: v, required: true }), label))),
        h('label', { class: 'label', for: 'reportNote', style: 'margin-top:14px' }, 'Anything else? (optional)'),
        h('textarea', { class: 'input', id: 'reportNote', maxlength: '300', rows: '2' }),
        h('div', { class: 'actions' },
          h('button', { class: 'btn ghost', type: 'button', text: 'Cancel', onclick: close }),
          h('button', { class: 'btn danger', type: 'submit', text: 'Report' })
        )
      );
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const reason = (form.querySelector('input[name=reason]:checked') || {}).value;
        if (!reason) return;
        if (chat.kind === 'friend') removeFriendLocal(chat.pairToken);
        const wasFriend = chat.kind === 'friend';
        socket.emit('report', { reason, note: form.querySelector('#reportNote').value }, (r) => {
          if (r && r.error) toast(r.error);
        });
        close();
        chat.phase = 'ended';
        toast('Thanks. Our moderators will review it.');
        if (wasFriend) { chat.phase = 'idle'; show('homeView'); } else find();
      });
      m.append(form);
    });
  }

  // ---------- stay in touch / friends ----------
  function friends() { return store.get('friends', []); }
  function setFriends(list) { store.set('friends', list); updateFriendCount(); }
  function updateFriendCount() {
    const n = friends().length;
    $('friendCount').textContent = n ? n + (n === 1 ? ' friend' : ' friends') : 'Strangers you kept';
  }
  function removeFriendLocal(token) { setFriends(friends().filter((f) => f.token !== token)); }

  $('stayBtn').addEventListener('click', () => {
    if (chat.phase !== 'chatting' || chat.kind !== 'stranger' || chat.staySent) return;
    socket.emit('stay');
    chat.staySent = true;
    setChatUI();
  });
  socket.on('stay:waiting', () => sysMsg('You asked to stay in touch. If the stranger agrees, you\'ll become friends.'));
  socket.on('stay:asked', () => {
    chat.stayAsked = true;
    setChatUI();
    sysMsg('The stranger wants to stay in touch.', [h('button', { class: 'btn small primary', type: 'button', text: '🤝 Stay in touch too', onclick: () => $('stayBtn').click() })]);
  });
  socket.on('stay:mutual', (p) => {
    const list = friends();
    if (!list.some((f) => f.token === p.pairToken)) {
      const name = 'Friend ' + (list.length + 1);
      list.push({ token: p.pairToken, name, addedAt: Date.now(), interests: chat.shared });
      setFriends(list);
    }
    chat.pairToken = p.pairToken;
    chat.staySent = true;
    setChatUI();
    $('stayBtn').hidden = true;
    sysMsg(h('span', {}, h('strong', { text: 'You\'re friends now! ' }), 'Find them later under Friends. Save your backup code to keep them on other devices.'),
      [h('button', { class: 'btn small ghost', type: 'button', text: 'Give them a name', onclick: () => renameFriend(p.pairToken) })]);
  });
  socket.on('friend:removed', (p) => removeFriendLocal(p.pairToken));

  function renameFriend(token) {
    const f = friends().find((x) => x.token === token);
    if (!f) return;
    openModal((m, close) => {
      const input = h('input', { class: 'input', maxlength: '30', value: f.name });
      const form = h('form', {}, h('h2', { text: 'Name this friend' }), h('p', { text: 'Only you see this name.' }), input,
        h('div', { class: 'actions' }, h('button', { class: 'btn ghost', type: 'button', text: 'Cancel', onclick: close }), h('button', { class: 'btn primary', type: 'submit', text: 'Save' })));
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const name = input.value.trim().slice(0, 30) || f.name;
        setFriends(friends().map((x) => (x.token === token ? Object.assign(x, { name }) : x)));
        if (chat.pairToken === token) { chat.friendName = name; setChatUI(); }
        close();
        if (currentView === 'friendsView') renderFriends();
      });
      m.append(form);
    });
  }

  let presence = {};
  let presenceTimer = null;
  function pollPresence() {
    const list = friends();
    if (!list.length || !ready) return;
    socket.emit('friend:presence', list.map((f) => f.token), (r) => {
      presence = r || {};
      if (currentView === 'friendsView') renderFriends();
    });
  }
  function startPresence() { pollPresence(); presenceTimer = setInterval(pollPresence, 15000); }
  function stopPresence() { clearInterval(presenceTimer); presenceTimer = null; }

  function renderFriends() {
    const list = friends();
    const box = $('friendList');
    if (!list.length) {
      box.replaceChildren(h('div', { class: 'empty' }, 'No friends yet. During a chat, tap ', h('strong', { text: 'Stay in touch' }), '. If the stranger taps it too, they show up here.'));
      return;
    }
    box.replaceChildren(...list.map((f) => {
      const st = presence[f.token];
      const status = st === 'online' ? 'Online' : st === 'gone' ? 'No longer available' : st === 'offline' ? 'Offline' : '…';
      return h('div', { class: 'item' },
        h('span', { class: 'dot' + (st === 'online' ? '' : ' off'), 'aria-hidden': 'true' }),
        h('div', { class: 'grow' }, h('strong', { text: f.name }), h('small', { text: status + ' · added ' + new Date(f.addedAt).toLocaleDateString() })),
        st !== 'gone' ? h('button', { class: 'btn small primary', type: 'button', text: 'Talk', onclick: () => talkTo(f) }) : null,
        h('button', { class: 'btn small ghost', type: 'button', text: '✎', 'aria-label': 'Rename ' + f.name, onclick: () => renameFriend(f.token) }),
        h('button', { class: 'btn small ghost', type: 'button', text: '✕', 'aria-label': 'Remove ' + f.name, onclick: () => removeFriend(f) })
      );
    }));
  }

  async function removeFriend(f) {
    const ok = await confirmModal({ title: 'Remove ' + f.name + '?', body: 'You won\'t be able to talk to them again unless you meet by chance and both tap Stay in touch.', yes: 'Remove', danger: true });
    if (!ok) return;
    socket.emit('friend:remove', { pairToken: f.token });
    removeFriendLocal(f.token);
    renderFriends();
  }

  let friendWaitTimer = null;
  function closeFriendWait() { clearInterval(friendWaitTimer); friendWaitTimer = null; }

  function talkTo(f) {
    if (banned) return showBan(banned);
    if (chat.phase === 'chatting') return toast('Leave your current chat first.');
    socket.emit('friend:talk', { pairToken: f.token }, (r) => {
      if (!r || !r.ok) return toast((r && r.error) || 'Could not reach your friend.');
      if (r.connected) return; // 'matched' arrives on its own
      resetChat('friend');
      chat.phase = 'waiting';
      chat.pairToken = f.token;
      chat.friendName = f.name;
      show('chatView');
      setChatUI();
      let left = Math.round((r.expiresIn || 60000) / 1000);
      const tick = () => {
        $('waitingText').textContent = 'Waiting for ' + f.name + ' to tap Talk…';
        $('waitingHint').textContent = (r.online ? 'They\'re online and were notified. ' : 'They\'re offline right now. ') + left + 's left';
        if (left-- <= 0) {
          closeFriendWait();
          socket.emit('friend:cancel', { pairToken: f.token });
          chat.phase = 'idle';
          show('friendsView');
          toast(f.name + ' didn\'t answer this time.');
        }
      };
      tick();
      friendWaitTimer = setInterval(tick, 1000);
    });
  }

  socket.on('friend:invite', (p) => {
    const f = friends().find((x) => x.token === p.pairToken);
    if (!f) return;
    beep('match');
    toast(f.name + ' wants to talk.', { label: 'Talk', run: () => talkTo(f) });
  });

  // backup codes
  function b64urlEncode(str) {
    return btoa(unescape(encodeURIComponent(str))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function b64urlDecode(s) {
    s = s.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    return decodeURIComponent(escape(atob(s)));
  }
  function backupCode() {
    return CODE_PREFIX + b64urlEncode(JSON.stringify({ u: me.userId, s: me.secret, f: friends().map((f) => [f.token, f.name, f.addedAt]) }));
  }
  $('showCode').addEventListener('click', () => {
    const box = $('codeBox');
    const showing = !box.hidden;
    box.hidden = showing;
    $('copyCode').hidden = showing;
    $('showCode').textContent = showing ? 'Show my code' : 'Hide code';
    if (!showing) box.textContent = backupCode();
  });
  $('copyCode').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(backupCode()); toast('Copied. Keep it somewhere private.'); } catch (e) { toast('Select the code and copy it.'); }
  });
  $('restoreForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = $('restoreInput').value.trim();
    let data;
    try {
      if (!raw.startsWith(CODE_PREFIX)) throw new Error();
      data = JSON.parse(b64urlDecode(raw.slice(CODE_PREFIX.length)));
      if (!data.u || !data.s || !Array.isArray(data.f)) throw new Error();
    } catch (err) {
      return toast('That code doesn\'t look right.');
    }
    const ok = await confirmModal({ title: 'Restore this code?', body: 'This browser will use that identity and its ' + data.f.length + ' friend(s). Friends you have here now are kept too.', yes: 'Restore' });
    if (!ok) return;
    const merged = friends();
    for (const [token, name, addedAt] of data.f) if (!merged.some((x) => x.token === token)) merged.push({ token, name: String(name || 'Friend').slice(0, 30), addedAt: addedAt || Date.now() });
    store.set('id', { userId: data.u, secret: data.s });
    store.set('friends', merged);
    location.reload();
  });

  function identityProblem() {
    openModal((m, close) => {
      m.append(
        h('h2', { text: 'We couldn\'t sign you in' }),
        h('p', { text: 'The identity saved in this browser was rejected. Restore it from your backup code, or start fresh (your friends here will be lost).' }),
        h('div', { class: 'actions' },
          h('button', { class: 'btn ghost', type: 'button', text: 'Use a backup code', onclick: () => { close(); show('friendsView'); $('restoreInput').focus(); } }),
          h('button', { class: 'btn danger', type: 'button', text: 'Start fresh', onclick: () => { store.del('id'); store.del('friends'); location.reload(); } })
        )
      );
    }, { locked: true });
  }

  // ---------- saved chats ----------
  function purgeSaved() {
    const now = Date.now();
    const list = store.get('saved', []);
    const keep = list.filter((c) => now - c.savedAt < DAY);
    if (keep.length !== list.length) store.set('saved', keep);
    const log = store.get('saveLog', []).filter((t) => now - t < DAY);
    store.set('saveLog', log);
    return keep;
  }
  setInterval(() => { const l = purgeSaved(); if (currentView === 'savedView') renderSaved(l); }, 60 * 1000);

  async function saveChat() {
    if (!chat.messages.length) return toast('Nothing to save yet.');
    if (chat.saved) return toast('Already saved.');
    const log = store.get('saveLog', []).filter((t) => Date.now() - t < DAY);
    if (log.length >= SAVE_LIMIT_PER_DAY) return toast('You can save up to 5 chats a day.');
    const ok = await confirmModal({
      title: 'Save this chat to this device?',
      body: 'It stays in this browser only and deletes itself after 24 hours. Anyone using this browser can read it. Saving does not let you reconnect with the stranger.',
      yes: 'Save',
    });
    if (!ok) return;
    const list = purgeSaved();
    list.unshift({
      id: randomId(6),
      savedAt: Date.now(),
      kind: chat.kind,
      title: chat.kind === 'friend' ? chat.friendName : chat.shared.length ? 'Stranger · ' + chat.shared.join(', ') : 'Stranger',
      messages: chat.messages.map((m) => ({ me: m.me, text: m.text, at: m.at })),
    });
    log.push(Date.now());
    store.set('saved', list);
    store.set('saveLog', log);
    chat.saved = true;
    toast('Saved for 24 hours.');
  }

  function timeLeft(savedAt) {
    const ms = Math.max(0, savedAt + DAY - Date.now());
    const hrs = Math.floor(ms / 3600000);
    const mins = Math.floor((ms % 3600000) / 60000);
    return hrs ? hrs + 'h ' + mins + 'm left' : mins + 'm left';
  }

  function renderSaved(list) {
    list = list || purgeSaved();
    const box = $('savedList');
    if (!list.length) {
      box.replaceChildren(h('div', { class: 'empty', text: 'No saved chats. Use Save chat from the ⋮ menu during or after a chat.' }));
      return;
    }
    box.replaceChildren(...list.map((c) => h('div', { class: 'item' },
      h('div', { class: 'grow' }, h('strong', { text: c.title }), h('small', { text: c.messages.length + ' messages · ' + timeLeft(c.savedAt) })),
      h('button', { class: 'btn small primary', type: 'button', text: 'Open', onclick: () => openSaved(c) }),
      h('button', { class: 'btn small ghost', type: 'button', text: 'Delete', onclick: () => { store.set('saved', purgeSaved().filter((x) => x.id !== c.id)); renderSaved(); } })
    )));
  }

  function openSaved(c) {
    $('readerTitle').textContent = c.title;
    $('readerSub').textContent = 'Saved ' + new Date(c.savedAt).toLocaleString() + ' · ' + timeLeft(c.savedAt);
    $('readerMessages').replaceChildren(...c.messages.map(bubble));
    show('readerView');
  }
  $('readerBack').addEventListener('click', () => show('savedView'));

  // ---------- bans ----------
  function showBan(b) {
    banned = b;
    chat.phase = 'idle';
    show('homeView');
    const until = new Date(b.until);
    openModal((m) => {
      const status = h('p', { class: 'hint' });
      const ta = h('textarea', { class: 'input', rows: '4', maxlength: '1000', placeholder: 'Explain what happened. Be honest: we read every appeal.' });
      const send = h('button', { class: 'btn primary', type: 'button', text: 'Send appeal' });
      send.addEventListener('click', () => {
        send.disabled = true;
        socket.emit('appeal', { text: ta.value }, (r) => {
          if (r && r.ok) {
            status.textContent = 'Appeal sent. A moderator will review it. If it\'s accepted, your ban is lifted.';
            ta.disabled = true;
          } else {
            send.disabled = false;
            status.textContent = (r && r.error) || 'Could not send the appeal. Try again.';
          }
        });
      });
      m.append(
        h('h2', { text: '⛔ You\'re banned for now' }),
        h('p', {}, 'Reason: ', h('strong', { text: b.reason || 'Community rules' }), '.'),
        h('p', { text: 'Your ban ends ' + until.toLocaleString() + '.' + (b.level > 1 ? ' This isn\'t your first ban, so it lasts longer. More bans last longer still.' : ' Repeat bans last longer.') }),
        h('label', { class: 'label', text: 'Think this is a mistake? Appeal' }),
        ta, status,
        h('div', { class: 'actions' },
          h('a', { class: 'btn ghost', href: '/terms', style: 'text-align:center;text-decoration:none' }, 'Read the rules'),
          send
        )
      );
    }, { locked: true });
    const ms = b.until - Date.now();
    if (ms > 0 && ms < 2 ** 31 - 1) setTimeout(() => { banned = null; closeModal(); toast('Your ban has ended. Welcome back. Please follow the rules.'); }, ms);
  }

  // ---------- settings drawer ----------
  function openDrawer() { $('drawer').hidden = false; $('drawerScrim').hidden = false; $('closeSettings').focus(); }
  function closeDrawer() { $('drawer').hidden = true; $('drawerScrim').hidden = true; }
  $('openSettings').addEventListener('click', openDrawer);
  $('closeSettings').addEventListener('click', closeDrawer);
  $('drawerScrim').addEventListener('click', closeDrawer);
  document.querySelectorAll('[data-theme-choice]').forEach((b) => b.addEventListener('click', () => applyTheme(b.dataset.themeChoice)));
  $('soundToggle').checked = store.get('sound', true);
  $('soundToggle').addEventListener('change', (e) => store.set('sound', e.target.checked));
  $('drawerFriends').addEventListener('click', () => { closeDrawer(); show('friendsView'); });
  $('drawerSaved').addEventListener('click', () => { closeDrawer(); show('savedView'); });
  $('goFriends').addEventListener('click', () => show('friendsView'));
  $('goSaved').addEventListener('click', () => show('savedView'));
  $('resetId').addEventListener('click', async () => {
    const ok = await confirmModal({ title: 'Start fresh?', body: 'This removes your identity, friends and saved chats from this browser. Without your backup code, your friends are gone for good.', yes: 'Start fresh', danger: true });
    if (!ok) return;
    ['id', 'friends', 'saved', 'saveLog', 'prefs', 'agreed'].forEach(store.del);
    location.reload();
  });

  // ---------- boot ----------
  applyTheme(themeChoice());
  renderPrefs();
  updateFriendCount();
  purgeSaved();
  setChatUI();
})();
