const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const api = async (path, body) => {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Relay': '1' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
};

let colors = {};
let projects = [];
let filter = 'All';
let sessions = [];
const col = (p) => colors[p] ?? '#6b7280';
const shortDate = (iso) => { const d = new Date(String(iso).length === 10 ? iso + 'T12:00:00' : iso); return isNaN(d) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };

// ---------- today ----------
async function loadToday() {
  const t = await api('/api/today');
  projects = t.projects;
  colors = Object.fromEntries(t.projects.map((p) => [p.name, p.color]));
  $('dayline').textContent = t.label;
  $('headline').textContent = t.headline;
  const cur = Math.floor(t.day.today);
  $('bdbar').innerHTML = t.day.bds.map((d, i) => `<span class="${i + 1 < cur || (i + 1 === cur && !t.day.isBD) ? 'past' : i + 1 === cur ? 'now' : ''}" title="Day ${i + 1} · ${d}"></span>`).join('');
  $('hol').textContent = t.day.monthHolidays.length ? 'Holidays skipped: ' + t.day.monthHolidays.map((h) => `${h.name} (${shortDate(h.date)})`).join(', ') : '';
  $('next').innerHTML = t.open.slice(0, 3).map((x) => `<div class="nx"><span class="n" style="color:${col(x.project)}">${x.rank}</span><span class="t">${esc(x.title)}</span><span class="w"><span class="chip" style="background:${col(x.project)};color:#fff">${esc(x.project)}</span> ${esc(x.st.l)}</span></div>`).join('') || '<div class="nx"><span class="t">All clear.</span></div>';

  const all = [...t.open, ...t.done];
  $('types').innerHTML = t.types.map((ty) => {
    const items = all.filter((x) => x.type === ty);
    if (!items.length) return '';
    return `<div class="ty"><h3>${esc(ty)}<span>${items.filter((x) => x.st.k !== 'done').length} open</span></h3>` + items.map((x) => {
      const done = x.st.k === 'done';
      return `<label class="task${done ? ' done' : ''}"><input type="checkbox" data-kind="${x.kind}" data-id="${esc(x.id)}"${done ? ' checked' : ''}>`
        + `<span class="rk" style="background:${done ? 'var(--gray)' : col(x.project)}">${x.rank ?? '✓'}</span>`
        + `<span class="b">${esc(x.title)}<span class="w">${esc(x.project)}${x.note ? ' · ' + esc(x.note) : ''}${x.runs_as ? ' · runs as ' + esc(x.runs_as) : ''}</span>`
        + (done || x.st.k === 'mine' ? '' : `<span class="st ${x.st.k}">${esc(x.st.l)}</span>`) + '</span>'
        + (x.kind === 'task' ? `<button type="button" class="x" data-del="${esc(x.id)}" aria-label="Delete ${esc(x.title)}" title="Delete">×</button>` : '')
        + '</label>';
    }).join('') + '</div>';
  }).join('');

  const sel = $('newp');
  if (!sel.options.length) sel.innerHTML = projects.filter((p) => p.name !== 'Monthly cycle').map((p) => `<option>${esc(p.name)}</option>`).join('');
  const ty = $('newty');
  if (ty.options.length === 1) ty.innerHTML += t.types.map((x) => `<option>${esc(x)}</option>`).join('');
}

$('types').addEventListener('change', async (ev) => {
  const el = ev.target;
  if (!el.dataset.id) return;
  await api('/api/done', { kind: el.dataset.kind, id: el.dataset.id, done: el.checked });
  loadToday();
});
$('types').addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-del]');
  if (!b) return;
  ev.preventDefault();
  if (!confirm('Delete this task?')) return;
  await api('/api/tasks/delete', { id: b.dataset.del });
  loadToday();
});
$('addf').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const title = $('newt').value.trim();
  if (!title) return;
  await api('/api/tasks', { title, project: $('newp').value, type: $('newty').value });
  $('newt').value = '';
  loadToday();
});

// ---------- sessions ----------
function renderSessions() {
  const names = ['All', ...projects.map((p) => p.name)];
  $('filt').innerHTML = names.map((n) => `<button type="button" data-f="${esc(n)}" aria-pressed="${filter === n}">${n === 'All' ? '' : `<span class="sw" style="background:${col(n)}"></span>`}${esc(n)}</button>`).join('');
  const list = sessions.filter((s) => filter === 'All' || s.project === filter);
  $('sessions').innerHTML = list.map((s) => `<div class="s" style="border-color:${col(s.project)}">`
    + `<div class="m"><b style="color:${s.project === 'Monthly cycle' ? '#eef4f1' : col(s.project)}">${esc(s.project)}</b><span>${s.source === 'claude.ai' ? 'claude.ai' : s.source === 'relay' ? 'Relay' : ''}</span><span style="margin-left:auto">${esc(shortDate(s.lastMoved))}</span></div>`
    + `<div class="t">${esc(s.title)}</div><div class="l">${esc(s.line)}</div>`
    + `<button type="button" class="go" data-sid="${esc(s.id)}">${s.resumable ? 'Continue this thread' : 'Ask about this'}</button></div>`).join('')
    || '<div class="l">No sessions for this project yet.</div>';
}
async function loadSessions() {
  sessions = await api('/api/sessions');
  renderSessions();
}
$('filt').addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (!b) return; filter = b.dataset.f; renderSessions(); });
$('sessions').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-sid]');
  if (!b) return;
  const s = sessions.find((x) => x.id === b.dataset.sid);
  if (!s) return;
  if (s.resumable) setThread(s.id, s.title);
  else { setThread(null); $('cp').value = `About the "${s.title}" thread: `; }
  $('console').scrollIntoView({ behavior: 'smooth' });
  $('cp').focus();
});

// ---------- ideas ----------
async function loadIdeas() {
  const { ideas } = await api('/api/ideas');
  $('ideas').innerHTML = ideas.filter((x) => x.response !== 'no').map((x) => `<div class="idea"><div class="x"><span class="saw">${esc(x.saw)}</span><span class="t">${esc(x.text)}</span></div><div style="display:flex;gap:8px">`
    + (x.response === 'yes' ? '<span class="saw">Added to your automation backlog</span>' : `<button class="btn" data-i="${esc(x.id)}" data-v="yes">Automate</button><button class="btn ghost" data-i="${esc(x.id)}" data-v="no">Not now</button>`)
    + '</div></div>').join('') || '<p class="muted" style="margin:0">That’s today’s batch. New ideas tomorrow.</p>';
}
$('ideas').addEventListener('click', async (ev) => {
  const b = ev.target.closest('button[data-i]');
  if (!b) return;
  await api('/api/ideas', { id: b.dataset.i, response: b.dataset.v });
  loadIdeas();
});

// ---------- journal ----------
async function loadJournal() {
  const j = await api('/api/journal');
  $('journal').innerHTML = j.map((e) => `<div class="je"><div class="d">${esc(shortDate(e.day))}${e.auto ? '<span class="ag">Auto-generated</span>' : ''}</div><p>${esc(e.text)}</p></div>`).join('') || '<p class="muted" style="margin:0">No entries yet. Write one, or draft them from your recent sessions.</p>';
}
$('jf').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const text = $('jt').value.trim();
  if (!text) return;
  await api('/api/journal', { text });
  $('jt').value = '';
  loadJournal();
});
$('draftj').addEventListener('click', async () => {
  const b = $('draftj');
  b.disabled = true;
  $('jmsg').textContent = 'Drafting entries from your recent sessions…';
  try {
    const r = await api('/api/journal/draft', {});
    $('jmsg').textContent = r.added ? `Added ${r.added} auto-generated ${r.added === 1 ? 'entry' : 'entries'}. Edit or delete any that miss.` : r.note || 'Nothing new to draft.';
    loadJournal();
  } catch (e) { $('jmsg').textContent = 'Could not draft: ' + e.message; }
  b.disabled = false;
});

// ---------- console ----------
let threadId = null;
let ctrl = null;
function setThread(id, title) {
  threadId = id;
  $('thread').textContent = id ? `Continuing: ${title ?? id}` : 'New thread · knows all your actuarial sessions';
  if (!id) $('log').innerHTML = '';
}
const addMsg = (cls, text) => { const d = document.createElement('div'); d.className = 'msg ' + cls; d.textContent = text; $('log').append(d); $('log').scrollTop = 1e9; return d; };

async function send() {
  const prompt = $('cp').value.trim();
  if (!prompt || ctrl) return;
  $('cp').value = '';
  addMsg('you', prompt);
  let cur = null;
  ctrl = new AbortController();
  $('send').disabled = true; $('stop').hidden = false;
  try {
    const r = await fetch('/api/console', { method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json', 'X-Relay': '1' }, body: JSON.stringify({ prompt, sessionId: threadId }) });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || r.statusText); }
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const e = JSON.parse(line);
        if (e.type === 'init' && e.session_id) { if (!threadId) setThread(e.session_id, prompt.slice(0, 60)); }
        else if (e.type === 'turn') cur = null;
        else if (e.type === 'text') { cur ??= addMsg('ai', ''); cur.textContent += e.text; $('log').scrollTop = 1e9; }
        else if (e.type === 'tools') { e.tools.forEach((t) => addMsg('tool', `Reading · ${t.name}${t.target ? ' ' + t.target : ''}`)); cur = null; }
        else if (e.type === 'done' && !e.ok) addMsg('err', 'Stopped: ' + (e.error || 'unknown error'));
        else if (e.type === 'error') addMsg('err', e.error);
      }
    }
  } catch (e) {
    if (e.name !== 'AbortError') addMsg('err', e.message);
  }
  ctrl = null;
  $('send').disabled = false; $('stop').hidden = true;
  loadSessions();
}
$('cf').addEventListener('submit', (ev) => { ev.preventDefault(); send(); });
$('cp').addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); send(); } });
$('stop').addEventListener('click', () => ctrl?.abort());
$('newthread').addEventListener('click', () => setThread(null));

// ---------- boot + keep current without a manual refresh ----------
async function refreshAll() {
  await loadToday();
  await Promise.all([loadSessions(), loadIdeas(), loadJournal()]);
}
refreshAll().catch((e) => { $('headline').textContent = 'Relay server not reachable.'; console.error(e); });
let lastDay = new Date().toDateString();
setInterval(() => {
  const d = new Date().toDateString();
  if (d !== lastDay) { lastDay = d; refreshAll(); } else loadToday();
}, 5 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAll(); });
