// Relay on the phone: this week's top three as sequences (Projects), or every open task by
// work type (Work Type), with Ask Relay and the Journal one tap away.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
class NeedsPairing extends Error {}
const api = async (path, body) => {
  let r;
  try {
    r = await fetch(path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Relay': '1' }, body: JSON.stringify(body) });
  } catch {
    throw new Error("Can't reach Relay. Is your PC on with Relay running, and is this phone on the same Wi-Fi?");
  }
  if (r.status === 401) throw new NeedsPairing();
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `${r.status} ${r.statusText}`);
  return j;
};
let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 8000);
}
window.addEventListener('unhandledrejection', (ev) => { if (!(ev.reason instanceof NeedsPairing)) toast(ev.reason?.message ?? String(ev.reason)); });

const ICON = {
  'Communication': 'M4 5h16v11H8l-4 4z',
  'Analysis': 'M5 20V11M12 20V5M19 20v-6M3 20h18',
  'Data refresh': 'M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5',
  'Review & selection': 'M4 6h10M4 12h10M4 18h6M15 17l2 2 4-4',
  'Decision': 'M12 21v-7M12 14 6 8M12 14l6-6M6 8V3M18 8V3',
  'Projects at Review': 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
};
const svg = (d, size = 18, w = 2) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const icon = (type, size) => svg(ICON[type] ?? 'M4 6h16M4 12h16M4 18h10', size);
const sw = (c, z = 10) => `<span class="sw" style="background:${esc(c)};width:${z}px;height:${z}px"></span>`;
const tint = (c) => `color-mix(in srgb, ${c} 13%, #fff)`;

let M = null; // last /api/phone/view
let view = localStorage.getItem('relay.view') === 'type' ? 'type' : 'projects';
let openType = null;
let checkin = null; // { items } while the check-in is on screen
let ask = { sessionId: null, title: null, busy: false };

async function load() {
  try {
    M = await api('/api/phone/view');
  } catch (e) {
    if (e instanceof NeedsPairing) return renderPair();
    $('app').innerHTML = `<div class="full"><div class="hero"><h1>Relay</h1><p>${esc(e.message)}</p></div><div class="form"><button class="big" type="button" id="retry">Try again</button></div></div>`;
    $('retry').onclick = load;
    return;
  }
  if (M.askPriorities && !checkin) startCheckin();
  render();
}

function render() {
  if (checkin) return renderCheckin();
  const tab = (id, label) => `<button type="button" data-view="${id}" aria-pressed="${view === id}">${label}</button>`;
  $('app').innerHTML = `
    <header class="top">
      <div class="brand"><b>Relay</b><span>${esc(M.label ?? '')}</span><button type="button" id="chg">${M.askPriorities ? 'Set priorities' : 'Change'}</button></div>
      <div class="tabs" role="group" aria-label="View">${tab('projects', 'Projects')}${tab('type', 'Work Type')}</div>
      <div class="pris">${M.priorities.length ? M.priorities.map((p) => `
        <div class="pri"><div class="r"><span class="n">${p.n}</span>${sw(p.color)}<span class="l">${leftOf(p)} left</span></div><span class="t">${esc(p.project ?? p.text)}</span></div>`).join('') : '<div class="pri" style="grid-column:1/-1"><span class="t">No priorities yet this week.</span></div>'}</div>
    </header>
    <main id="main">${view === 'projects' ? projectsView() : typeView()}</main>
    <nav class="dock" aria-label="Relay">
      <button type="button" class="ask" id="askb">${svg('M4 5h16v11H8l-4 4z', 18, 2.2)}Ask Relay</button>
      <button type="button" class="jr" id="jrb">${svg('M4 20h4L20 8l-4-4L4 16z', 18, 2.2)}Journal</button>
    </nav>`;
}
const leftOf = (p) => M.sequences.find((s) => s.n === p.n)?.left ?? 0;
// "Your list" and "Priority 2" say nothing the screen doesn't already show.
const statusOf = (t) => (t.status && t.status !== 'Your list' && !/^Priority \d/.test(t.status) ? t.status : '');
const tickAttrs = (t) => `data-kind="${esc(t.kind)}" data-id="${esc(t.id)}" data-period="${esc(t.period ?? '')}"`;

function projectsView() {
  if (!M.sequences.length) return '<div class="empty">Set this week\'s priorities to see their steps here. Everything open is under Work Type.</div>';
  return M.sequences.map((s) => {
    const p = s.primary;
    const sessions = p?.sessions ?? [];
    const card = p ? `
      <article class="card" style="background:${tint(s.color)}">
        <div class="row1"><span class="chip">${icon(p.type, 14)}${esc(p.type)}</span><span class="when${p.late ? ' late' : ''}">${esc(statusOf(p) || 'Now')}</span>
          <label class="tick"><input type="checkbox" ${tickAttrs(p)} aria-label="Mark done: ${esc(p.title)}"></label></div>
        <h3>${esc(p.title)}</h3>
        <div class="res"><span class="cap">AI sessions</span>${sessions.length ? sessions.map(sessionLink).join('') : `<span class="none">No sessions filed under ${esc(s.project)} yet.</span>`}</div>
      </article>` : `<div class="empty">${s.project ? 'Every step for this priority is done.' : 'This priority has no project. Pick one under Change.'}</div>`;
    return `<section class="sec">
      <div class="hd">${sw(s.color, 12)}<h2>Priority ${s.n} · ${esc(s.project ?? s.text)}</h2><span class="l">${s.left} left</span></div>
      ${card}
      ${s.steps.length ? `<ol class="steps">${s.steps.map((t, i) => `<li><span class="k">${i + 2}</span><span class="t">${esc(t.title)}</span><span class="ty">${esc(t.type)}</span></li>`).join('')}</ol>` : ''}
    </section>`;
  }).join('');
}
function sessionLink(x) {
  const when = x.when ? ' · ' + new Date(x.when).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
  const arrow = svg('M7 17 17 7M9 7h8v8');
  if (x.url) return `<a class="sess" href="${esc(x.url)}" target="_blank" rel="noopener"><span><b>${esc(x.title)}</b><small>${esc(x.source)}${when} · opens in Claude</small></span>${arrow}</a>`;
  if (x.resumable) return `<button type="button" class="sess" data-resume="${esc(x.id)}" data-title="${esc(x.title)}"><span><b>${esc(x.title)}</b><small>${esc(x.source)}${when} · continue in Ask Relay</small></span>${arrow}</button>`;
  return `<div class="sess"><span><b>${esc(x.title)}</b><small>${esc(x.source)}${when}</small></span></div>`;
}

function typeView() {
  return `<div class="types">${M.workTypes.map((w) => {
    const isOpen = openType === w.name;
    return `<section class="type${isOpen ? ' open' : ''}">
      <button type="button" data-type="${esc(w.name)}" aria-expanded="${isOpen}">
        <span class="ico">${icon(w.name)}</span>
        <span class="nm"><b>${esc(w.name)}</b><span class="dots">${w.colors.map((c) => sw(c)).join('')}<em>${w.open} open</em></span></span>
        <svg class="chev" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#4d5753" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      </button>
      ${isOpen ? `<ul class="items">${w.items.length ? w.items.map((t) => `<li class="item${t.done ? ' done' : ''}"><label>
        <input type="checkbox" ${tickAttrs(t)}${t.done ? ' checked' : ''}>
        <span class="tx"><span class="tt">${esc(t.title)}</span><span class="pj">${sw(t.color)}${esc(t.project)}${t.runs_as ? ' · ' + esc(t.runs_as) : statusOf(t) ? ' · ' + esc(statusOf(t)) : ''}</span></span>
      </label></li>`).join('') : '<li class="item"><p class="none" style="padding:11px 0;margin:0">Nothing here right now.</p></li>'}</ul>` : ''}
    </section>`;
  }).join('')}</div><p class="foot">Coloured by this week's priorities. Grey is outside the top three.</p>`;
}

// ---------- clicks ----------
document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('button, a');
  if (!b) return;
  if (b.dataset.view) { view = b.dataset.view; localStorage.setItem('relay.view', view); render(); return; }
  if (b.dataset.type) { openType = openType === b.dataset.type ? null : b.dataset.type; const top = $('main').scrollTop; render(); $('main').scrollTop = top; return; }
  if (b.id === 'chg') { startCheckin(); render(); return; }
  if (b.id === 'askb') return openAsk();
  if (b.id === 'jrb') return openJournal();
  if (b.dataset.resume) return openAsk(b.dataset.resume, b.dataset.title);
  if (b.hasAttribute('data-close')) return closeSheet();
});
document.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (el.type !== 'checkbox' || !el.dataset.id) return;
  el.disabled = true;
  try {
    await api('/api/done', { kind: el.dataset.kind, id: el.dataset.id, period: el.dataset.period || undefined, done: el.checked });
    const top = $('main')?.scrollTop ?? 0;
    M = await api('/api/phone/view');
    render();
    if ($('main')) $('main').scrollTop = top;
  } catch (e) { el.checked = !el.checked; el.disabled = false; toast(e.message); }
});

// ---------- Monday check-in ----------
function startCheckin() {
  const items = M.checkin.items.length ? M.checkin.items.map((x) => ({ ...x })) : [];
  const used = new Set(items.map((x) => x.project));
  for (const p of M.checkin.projects) {
    if (items.length >= 3) break;
    if (!used.has(p.name)) items.push({ project: p.name, text: p.name, color: M.checkin.colors[items.length] ?? p.color });
  }
  checkin = { items };
}
function renderCheckin() {
  const c = checkin;
  const opts = (sel) => M.checkin.projects.map((p) => `<option${p.name === sel ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
  const first = M.askPriorities;
  $('app').innerHTML = `<div class="full">
    <header class="hero"><span class="d">${esc(M.label ?? '')}${first ? ' · first sign-in this week' : ''}</span>
      <h1>${first ? 'New week. What are your top three?' : "Change this week's top three"}</h1>
      <p>${first ? 'Pre-filled from last week. Relay asks once a week, on whichever device you open first.' : 'The colours are for this week only.'}</p></header>
    <form class="form" id="cif">
      ${c.items.map((x, i) => `<section class="prow">
        <div class="r"><span class="n">${i + 1}</span>
          <label>Project<select data-i="${i}">${opts(x.project)}</select></label>
          <div class="mv"><button type="button" data-mv="${i}:-1" aria-label="Move ${i + 1} up">${svg('m6 15 6-6 6 6', 14, 2.4)}</button><button type="button" data-mv="${i}:1" aria-label="Move ${i + 1} down">${svg('m6 9 6 6 6-6', 14, 2.4)}</button></div></div>
        <div class="cols"><span>This week's colour</span>${M.checkin.colors.map((col) => `<button type="button" data-col="${i}:${col}" aria-label="Colour ${col}" aria-pressed="${x.color === col}" style="background:${col}"></button>`).join('')}</div>
      </section>`).join('')}
      <p class="note">Only these three show under Projects. Everything else is still under Work Type, in grey.</p>
    </form>
    <div class="bar"><span class="err" id="cimsg" role="status"></span><button type="submit" form="cif" class="big">Start the week</button>
      ${first ? '' : '<button type="button" class="ghost" id="cicancel">Cancel</button>'}</div>
  </div>`;
  $('cif').onchange = (ev) => { const i = Number(ev.target.dataset.i); if (!Number.isNaN(i)) { c.items[i].project = ev.target.value; c.items[i].text = ev.target.value; } };
  $('cif').onclick = (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    if (b.dataset.col) { const [i, col] = b.dataset.col.split(':'); c.items[Number(i)].color = col; renderCheckin(); }
    if (b.dataset.mv) { const [i, d] = b.dataset.mv.split(':').map(Number); const j = i + d; if (j >= 0 && j < c.items.length) { [c.items[i], c.items[j]] = [c.items[j], c.items[i]]; renderCheckin(); } }
  };
  if ($('cicancel')) $('cicancel').onclick = () => { checkin = null; render(); };
  $('cif').onsubmit = async (ev) => {
    ev.preventDefault();
    const names = c.items.map((x) => x.project);
    if (new Set(names).size !== names.length) { $('cimsg').textContent = 'Pick three different projects.'; return; }
    try {
      await api('/api/priorities', { items: c.items.map((x) => ({ text: x.text || x.project, project: x.project, color: x.color })) });
      checkin = null;
      await load();
    } catch (e) { $('cimsg').textContent = e.message; }
  };
}

// ---------- sheets ----------
function openSheet(title, html) {
  $('sheet-title').textContent = title;
  $('sheet-body').innerHTML = html;
  $('sheet').hidden = false;
}
function closeSheet() { $('sheet').hidden = true; $('sheet-body').innerHTML = ''; }
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !$('sheet').hidden) closeSheet(); });

function openAsk(sessionId = null, title = null) {
  ask = { sessionId, title, busy: false };
  const top = M.priorities[0]?.project;
  const sugg = [
    top && `What's left on ${top} before Friday?`,
    'Which tasks can I batch right now?',
    'What should I do next, and why?',
  ].filter(Boolean);
  openSheet('Ask Relay', `
    <p class="note">${title ? `Continuing <b>${esc(title)}</b>.` : 'Knows your week, your priorities and your job-relevant sessions.'} It drafts; it never sends.</p>
    <div class="conv" id="conv">${sugg.map((q) => `<button type="button" class="sugg" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
    <form class="askrow" id="askf"><label class="sr" for="askin">Ask Relay</label><input id="askin" type="text" placeholder="Ask about your week…" autocomplete="off" enterkeyhint="send"><button class="dark" type="submit" id="asksend">Ask</button></form>`);
  $('conv').onclick = (ev) => { const q = ev.target.closest('[data-q]')?.dataset.q; if (q) sendAsk(q); };
  $('askf').onsubmit = (ev) => { ev.preventDefault(); sendAsk($('askin').value); };
}
async function sendAsk(text) {
  const prompt = String(text ?? '').trim();
  if (!prompt || ask.busy) return;
  ask.busy = true;
  const conv = $('conv');
  conv.querySelectorAll('.sugg').forEach((x) => x.remove());
  $('askin').value = '';
  $('asksend').disabled = true;
  conv.insertAdjacentHTML('beforeend', `<div class="msg me">${esc(prompt)}</div>`);
  const out = document.createElement('div');
  out.className = 'msg relay';
  out.textContent = '…';
  conv.append(out);
  let got = '';
  try {
    const r = await fetch('/api/console', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Relay': '1' }, body: JSON.stringify({ prompt, sessionId: ask.sessionId || undefined }) });
    if (r.status === 401) throw new NeedsPairing();
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `${r.status} ${r.statusText}`);
    const rd = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await rd.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const e = JSON.parse(line);
        if (e.type === 'init' && e.session_id) ask.sessionId = e.session_id;
        if (e.type === 'turn' && got) got += '\n\n';
        if (e.type === 'text') { got += e.text; out.textContent = got; }
        if (e.type === 'tools') out.insertAdjacentHTML('beforebegin', `<div class="msg tools">${e.tools.map((t) => esc(t.name + (t.target ? ' · ' + t.target : ''))).join('<br>')}</div>`);
        if (e.type === 'done') { if (e.session_id) ask.sessionId = e.session_id; if (!got && e.result) out.textContent = e.result; if (e.error) throw new Error(e.error); }
        if (e.type === 'error') throw new Error(e.error);
      }
    }
    if (!got && out.textContent === '…') out.textContent = '(No answer.)';
  } catch (e) {
    out.className = 'msg err';
    out.textContent = e instanceof NeedsPairing ? 'This phone was signed out. Close and pair again.' : e.message;
  } finally {
    ask.busy = false;
    if ($('asksend')) $('asksend').disabled = false;
  }
}

function openJournal() {
  const done = M.checkedOff ?? [];
  openSheet('Journal', `
    <form id="jrf" style="display:flex;flex-direction:column;gap:12px">
      <label class="note" for="jrin">What did you decide or learn today?</label>
      <textarea id="jrin" rows="3"></textarea>
      <div class="since"><span class="cap">Checked off since your last entry</span>${done.length ? done.map((d) => `<span>${esc(d)}</span>`).join('') : '<span class="none">Nothing yet. Tick tasks and they are added here.</span>'}</div>
      <span class="msgline" id="jrmsg" role="status"></span>
      <div class="row"><button class="dark" type="submit">Save entry</button></div>
    </form>`);
  $('jrf').onsubmit = async (ev) => {
    ev.preventDefault();
    const text = $('jrin').value.trim();
    if (!text) { $('jrmsg').textContent = 'Write something first.'; return; }
    try {
      await api('/api/journal', { text });
      M = await api('/api/phone/view');
      closeSheet();
      toastOk('Saved to your journal.');
    } catch (e) { $('jrmsg').textContent = e.message; }
  };
}
function toastOk(msg) { toast(msg); $('toast').style.background = '#04140d'; setTimeout(() => { $('toast').style.background = ''; }, 8000); }

// ---------- pairing ----------
function renderPair(msg = '') {
  closeSheet();
  $('app').innerHTML = `<div class="full">
    <header class="hero"><span class="d">Relay on your phone</span><h1>Pair this phone</h1>
      <p>On your PC, open Relay, click <b>Phone</b> at the top right, then <b>New code</b>. Type the six digits here. Pairing lasts until you sign phones out on the PC.</p></header>
    <form class="form" id="pairf">
      <label class="note" for="pcode">Pairing code</label>
      <input class="code" id="pcode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]*" required>
      <span class="err" id="pmsg" role="status">${esc(msg)}</span>
      <button class="big" type="submit">Pair</button>
    </form></div>`;
  $('pairf').onsubmit = async (ev) => {
    ev.preventDefault();
    try { await api('/api/phone/pair', { code: $('pcode').value }); await load(); }
    catch (e) { $('pmsg').textContent = e instanceof NeedsPairing ? 'Pairing failed.' : e.message; }
  };
}

// The list moves with the business day; refresh when the phone comes back to Relay.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && M && !checkin && $('sheet').hidden) load(); });
setInterval(() => { if (document.visibilityState === 'visible' && M && !checkin && $('sheet').hidden) load(); }, 5 * 60e3);
load();
