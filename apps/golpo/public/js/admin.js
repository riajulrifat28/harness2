(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  let token = sessionStorage.getItem('golpo.admin') || '';

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'text') el.textContent = v;
      else if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
    kids.flat().forEach((k) => k != null && el.append(k instanceof Node ? k : document.createTextNode(String(k))));
    return el;
  }

  async function api(path, body) {
    const res = await fetch('/api/admin/' + path, {
      method: body ? 'POST' : 'GET',
      headers: Object.assign({ Authorization: 'Bearer ' + token }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) { sessionStorage.removeItem('golpo.admin'); $('panel').hidden = true; $('login').hidden = false; throw new Error('unauthorized'); }
    return res.json();
  }

  const when = (t) => new Date(t).toLocaleString();
  const short = (id) => String(id || '').slice(0, 8);

  async function load() {
    const d = await api('overview');
    $('login').hidden = true;
    $('panel').hidden = false;
    $('appeals').replaceChildren(...(d.appeals.length ? d.appeals.map((a) => h('div', { class: 'card' },
      h('strong', { text: 'User ' + short(a.userId) + ' · ' + when(a.at) }),
      h('p', { text: a.text, style: 'white-space:pre-wrap' }),
      h('div', { class: 'row' },
        h('button', { class: 'btn small primary', text: 'Accept and unban', onclick: () => api('appeal/' + a.id, { accept: true }).then(load) }),
        h('button', { class: 'btn small ghost', text: 'Reject', onclick: () => api('appeal/' + a.id, { accept: false }).then(load) }))
    )) : [h('p', { class: 'hint', text: 'No open appeals.' })]));
    $('reports').replaceChildren(...(d.reports.length ? d.reports.map((r) => h('div', { class: 'card' },
      h('strong', { text: r.reason + ' · reported ' + short(r.reportedId) + ' by ' + short(r.reporterId) + ' · ' + when(r.at) }),
      r.note ? h('p', { text: 'Note: ' + r.note }) : null,
      h('div', { class: 'messages', style: 'padding:8px 0;max-height:260px' }, r.transcript.map((m) => h('div', { class: 'msg ' + (m.who === 'reporter' ? 'me' : 'them'), text: m.text }))),
      h('button', { class: 'btn small ghost', text: 'Dismiss (no action)', onclick: () => api('report/' + r.id + '/dismiss', {}).then(load) })
    )) : [h('p', { class: 'hint', text: 'No open reports.' })]));
    $('bans').replaceChildren(...(d.bans.length ? d.bans.map((b) => h('div', { class: 'item' },
      h('div', { class: 'grow' }, h('strong', { text: b.key.slice(0, 14) + '…' }), h('small', { text: b.reason + ' · level ' + b.level + ' · until ' + when(b.until) })),
      h('button', { class: 'btn small ghost', text: 'Unban', onclick: () => api('unban', { key: b.key }).then(load) })
    )) : [h('p', { class: 'hint', text: 'No active bans.' })]));
  }

  $('login').addEventListener('submit', (e) => {
    e.preventDefault();
    token = $('token').value;
    sessionStorage.setItem('golpo.admin', token);
    load().catch(() => { $('token').value = ''; $('token').placeholder = 'Wrong token'; });
  });
  if (token) load().catch(() => {});
})();
