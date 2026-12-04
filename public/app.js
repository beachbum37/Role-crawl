const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const api = async (path, body) => {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Relay': '1' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
};
const flash = (el, msg) => { el.textContent = msg; };

let T = null; // last /api/today
let colors = {};
let filter = 'All';
let sessions = [];
let groupsList = [];
const col = (p) => colors[p] ?? '#6b7280';
const shortDate = (iso) => { const d = new Date(String(iso).length === 10 ? iso + 'T12:00:00' : iso); return isNaN(d) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
const projOptions = (sel, skip = []) => T.projects.filter((p) => !skip.includes(p.name)).map((p) => `<option${p.name === sel ? ' selected' : ''}>${esc(p.name)}</option>`).join('');

// ---------- today ----------
async function loadToday() {
  T = await api('/api/today');
  colors = Object.fromEntries(T.projects.map((p) => [p.name, p.color]));
  $('dayline').textContent = T.label;
  $('headline').textContent = T.headline;
  const cur = Math.floor(T.day.today);
  $('bdbar').innerHTML = T.day.bds.map((d, i) => `<span class="${i + 1 < cur || (i + 1 === cur && !T.day.isBD) ? 'past' : i + 1 === cur ? 'now' : ''}" title="Day ${i + 1} · ${d}"></span>`).join('');
  $('hol').textContent = T.day.monthHolidays.length ? 'Holidays skipped: ' + T.day.monthHolidays.map((h) => `${h.name} (${shortDate(h.date)})`).join(', ') : '';
  const ab = $('apbadge');
  ab.hidden = !T.pendingApprovals;
  ab.textContent = `${T.pendingApprovals} waiting for your OK`;
  $('next').innerHTML = T.open.slice(0, 3).map((x) => `<div class="nx"><span class="n" style="color:${col(x.project)}">${x.rank}</span><span class="t">${esc(x.title)}</span><span class="w"><span class="chip" style="background:${col(x.project)};color:#fff">${esc(x.project)}</span> ${esc(x.st.l)}</span></div>`).join('') || '<div class="nx"><span class="t">All clear.</span></div>';
  renderPriorities();
  renderTasks();
  renderReview();
  const sel = $('newp');
  if (!sel.options.length) sel.innerHTML = projOptions(null, ['Monthly cycle']);
  const ty = $('newty');
  if (ty.options.length === 1) ty.innerHTML += T.types.map((x) => `<option>${esc(x)}</option>`).join('');
}

function renderTasks() {
  const all = [...T.open, ...T.done];
  const openC = T.open.filter((x) => x.kind === 'commitment').map((x) => x.id);
  $('types').innerHTML = T.types.map((ty) => {
    const items = all.filter((x) => x.type === ty);
    if (!items.length) return '';
    return `<div class="ty"><h3>${esc(ty)}<span>${items.filter((x) => x.st.k !== 'done').length} open</span></h3>` + items.map((x) => {
      const done = x.st.k === 'done';
      const isC = x.kind === 'commitment';
      const sub = [x.project, x.person ? 'with ' + x.person : null, x.note, x.runs_as ? 'runs as ' + x.runs_as : null, x.custom ? 'added in Relay' : null].filter(Boolean).map(esc).join(' · ');
      const status = done ? '' : x.st.k === 'mine' ? (x.st.pri !== undefined ? `<span class="st pr">${esc(x.st.l)}</span>` : '') : `<span class="st ${x.st.k}">${esc(x.st.l)}</span>`;
      return `<label class="task${done ? ' done' : ''}"><input type="checkbox" data-kind="${x.kind}" data-id="${esc(x.id)}" data-period="${esc(x.period ?? '')}"${done ? ' checked' : ''}>`
        + `<span class="rk" style="background:${done ? 'var(--gray)' : col(x.project)}">${x.rank ?? '✓'}</span>`
        + `<span class="b">${esc(x.title)}<span class="w">${sub}</span>${status}</span>`
        + (isC && !done ? `<span class="ord"><button type="button" data-move="-1" data-id="${esc(x.id)}" aria-label="Move up" title="Move up in your order"${openC[0] === x.id ? ' disabled' : ''}>▲</button><button type="button" data-move="1" data-id="${esc(x.id)}" aria-label="Move down" title="Move down in your order">▼</button></span>` : '')
        + (isC || x.custom ? `<button type="button" class="x" data-del="${esc(x.id)}" data-kind="${x.kind}" aria-label="Delete ${esc(x.title)}" title="Delete">×</button>` : '')
        + '</label>';
    }).join('') + '</div>';
  }).join('');
}

$('types').addEventListener('change', async (ev) => {
  const el = ev.target;
  if (!el.dataset.id) return;
  await api('/api/done', { kind: el.dataset.kind, id: el.dataset.id, period: el.dataset.period, done: el.checked });
  loadToday();
});
$('types').addEventListener('click', async (ev) => {
  const mv = ev.target.closest('[data-move]');
  if (mv) { ev.preventDefault(); await api('/api/commitments/move', { id: mv.dataset.id, dir: Number(mv.dataset.move) }); return loadToday(); }
  const b = ev.target.closest('[data-del]');
  if (!b) return;
  ev.preventDefault();
  if (!confirm(b.dataset.kind === 'routine' ? 'Delete this routine?' : 'Delete this task?')) return;
  await api(b.dataset.kind === 'routine' ? '/api/routines/delete' : '/api/commitments/delete', { id: b.dataset.del });
  loadToday();
});
$('addf').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const title = $('newt').value.trim();
  if (!title) return;
  await api('/api/commitments', { title, project: $('newp').value, type: $('newty').value });
  $('newt').value = '';
  loadToday(); loadPeople();
});

// ---------- routines in plain words ----------
let routSpec = null;
$('routf').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const text = $('routt').value.trim();
  if (!text) return;
  const box = $('routprev');
  box.hidden = false; box.textContent = 'Reading your routine…'; $('routb').disabled = true;
  try {
    const { spec } = await api('/api/routines/parse', { text });
    routSpec = spec;
    const when = spec.cadence === 'weekly' ? `Every ${spec.weekday}` : `${spec.cadence === 'quarterly' ? 'Quarter close (Jan, Apr, Jul, Oct)' : 'Monthly'}, business day ${spec.start_day}${spec.end_day && spec.end_day !== spec.start_day ? '–' + spec.end_day : ''}`;
    box.innerHTML = `<dl><dt>Routine</dt><dd><b>${esc(spec.title)}</b></dd><dt>When</dt><dd>${esc(when)}</dd><dt>Surfaces</dt><dd>${esc(spec.lead ?? 2)} business days early</dd><dt>Project</dt><dd>${esc(spec.project)} · ${esc(spec.type)}</dd>${spec.note ? `<dt>Note</dt><dd>${esc(spec.note)}</dd>` : ''}</dl>`
      + '<div class="crow"><button class="btn" type="button" id="routok">Add routine</button><button class="btn ghost" type="button" id="routno">Discard</button></div>';
  } catch (e) { box.textContent = 'Could not read that: ' + e.message; }
  $('routb').disabled = false;
});
$('routprev').addEventListener('click', async (ev) => {
  if (ev.target.id === 'routno') { $('routprev').hidden = true; routSpec = null; }
  if (ev.target.id === 'routok' && routSpec) {
    try {
      await api('/api/routines', { spec: routSpec, text: $('routt').value });
      $('routt').value = ''; $('routprev').hidden = true; routSpec = null; loadToday();
    } catch (e) { $('routprev').insertAdjacentHTML('beforeend', `<p class="muted">${esc(e.message)}</p>`); }
  }
});

// ---------- weekly priorities ----------
let editingPri = false;
function renderPriorities() {
  const p = T.priorities;
  const show = T.askPriorities || editingPri;
  $('pri').hidden = !show;
  $('prichips').innerHTML = p.confirmed && !editingPri
    ? '<span>This week:</span>' + p.items.map((x, i) => `<span class="pc">${i + 1}. ${esc(x.text)}</span>`).join('') + '<button type="button" id="predit">Change</button>'
    : '';
  if (!show) return;
  $('prsub').textContent = p.items.length && !p.confirmed ? "Last week's list is filled in. Keep, change or reorder, then confirm." : 'Name up to five. Tasks under a priority rank first, in this order.';
  $('prcancel').hidden = !p.confirmed;
  const rows = [...p.items, ...Array(5).fill({})].slice(0, 5);
  $('prrows').innerHTML = rows.map((x, i) => `<div class="prow"><span class="n">${i + 1}</span><input name="t${i}" value="${esc(x.text ?? '')}" placeholder="${i === 0 ? 'e.g. Land the PD $15k severity results with Isaac' : 'Priority ' + (i + 1)}" aria-label="Priority ${i + 1}"><select name="p${i}" aria-label="Project for priority ${i + 1}"><option value="">Any project</option>${projOptions(x.project)}</select></div>`).join('');
}
$('prichips').addEventListener('click', (ev) => { if (ev.target.id === 'predit') { editingPri = true; renderPriorities(); $('pri').scrollIntoView({ behavior: 'smooth' }); } });
$('prcancel').addEventListener('click', () => { editingPri = false; renderPriorities(); });
$('prf').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  const items = [0, 1, 2, 3, 4].map((i) => ({ text: f.get('t' + i), project: f.get('p' + i) })).filter((x) => String(x.text).trim());
  try { await api('/api/priorities', { items }); editingPri = false; loadToday(); } catch (e) { alert(e.message); }
});

// ---------- projects at review (from routines config) ----------
function renderReview() {
  $('review').innerHTML = T.review.map((r) => r.manual_only
    ? `<div class="pipe"><span class="chip pnk">Never automated</span><span class="t">${esc(r.title)}</span><span class="muted">Stays your manual pick. It appears in Tasks, not here.</span></div>`
    : `<div class="pipe"><span class="chip" style="background:${col(r.project)};color:#fff;align-self:flex-start">${esc(r.project)}</span><span class="t">${esc(r.title)}</span><span class="muted">Runs as the ${esc(r.runs_as)}. Next step: route its output here for sign-off.</span></div>`).join('');
}

// ---------- sessions ----------
function renderSessions() {
  const names = ['All', ...T.projects.map((p) => p.name)];
  $('filt').innerHTML = names.map((n) => `<button type="button" data-f="${esc(n)}" aria-pressed="${filter === n}">${n === 'All' ? '' : `<span class="sw" style="background:${col(n)}"></span>`}${esc(n)}</button>`).join('');
  const list = sessions.filter((s) => filter === 'All' || s.project === filter);
  $('sessions').innerHTML = list.map((s) => `<div class="s" style="border-color:${col(s.project)}">`
    + `<div class="m"><b style="color:${s.project === 'Monthly cycle' ? '#eef4f1' : col(s.project)}">${esc(s.project)}</b><span>${s.source === 'claude.ai' ? 'claude.ai' : s.source === 'relay' ? 'Relay' : ''}</span><span style="margin-left:auto">${esc(shortDate(s.lastMoved))}</span></div>`
    + `<div class="t">${esc(s.title)}</div><div class="l">${esc(s.line)}</div>`
    + `<button type="button" class="go" data-sid="${esc(s.id)}">${s.resumable ? 'Continue this thread' : 'Ask about this'}</button></div>`).join('')
    || '<div class="l">No sessions for this project yet.</div>';
}
async function loadSessions() { sessions = await api('/api/sessions'); renderSessions(); }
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
    + (x.response === 'yes' ? `<span class="saw">${x.creates === 'routine' ? 'Added as a routine' : x.creates === 'commitment' ? 'Added to your list' : 'Added to your automation backlog'}</span>` : `<button class="btn" data-i="${esc(x.id)}" data-v="yes">Automate</button><button class="btn ghost" data-i="${esc(x.id)}" data-v="no">Not now</button>`)
    + '</div></div>').join('') || '<p class="muted" style="margin:0">That’s today’s batch. New ideas tomorrow.</p>';
}
$('ideas').addEventListener('click', async (ev) => {
  const b = ev.target.closest('button[data-i]');
  if (!b) return;
  await api('/api/ideas', { id: b.dataset.i, response: b.dataset.v });
  loadIdeas(); loadToday();
});

// ---------- journal ----------
async function loadJournal() {
  const j = await api('/api/journal');
  $('journal').innerHTML = j.map((e) => `<div class="je"><div class="d">${esc(shortDate(e.day))}${e.auto ? '<span class="ag">Auto-generated</span>' : ''}<button type="button" class="x" data-jdel="${e.id}" aria-label="Delete entry" title="Delete" style="margin-left:auto;border:0;background:transparent;color:var(--mute)">×</button></div><p>${esc(e.text)}</p></div>`).join('') || '<p class="muted" style="margin:0">No entries yet. Write one, or draft them from your recent sessions.</p>';
}
$('journal').addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-jdel]');
  if (!b || !confirm('Delete this entry?')) return;
  await api('/api/journal/delete', { id: Number(b.dataset.jdel) });
  loadJournal();
});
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
  flash($('jmsg'), 'Drafting entries from your recent sessions…');
  try {
    const r = await api('/api/journal/draft', {});
    flash($('jmsg'), r.added ? `Added ${r.added} auto-generated ${r.added === 1 ? 'entry' : 'entries'}. Delete any that miss.` : r.note || 'Nothing new to draft.');
    loadJournal();
  } catch (e) { flash($('jmsg'), 'Could not draft: ' + e.message); }
  b.disabled = false;
});

// ---------- approvals + action log ----------
let editing = null;
async function loadApprovals() {
  const list = await api('/api/approvals');
  $('approvals').innerHTML = list.map((a) => {
    const tag = a.status === 'pending' ? 'Waiting for your OK' : a.status === 'draft_only' ? 'Draft only' : 'Approved · send it yourself';
    const head = `<div class="m"><span class="tag ${a.status}">${tag}</span><span>${esc(a.kind)} to <b>${esc(a.person)}</b> via ${esc(a.channel)}</span><span>· ${esc(a.created_by)}</span>${a.edited ? '<span>· edited</span>' : ''}<span style="margin-left:auto" title="Permission applied">${esc(a.permission)}</span></div>`;
    if (editing === a.id) {
      return `<div class="ac">${head}<input data-f="subject" value="${esc(a.subject ?? '')}" placeholder="Subject"><textarea data-f="body">${esc(a.body)}</textarea><div class="acts"><button class="btn" data-a="save" data-id="${a.id}">Save edit</button><button class="btn ghost" data-a="cancel">Cancel</button></div></div>`;
    }
    const mail = `mailto:?subject=${encodeURIComponent(a.subject ?? '')}&body=${encodeURIComponent(a.body)}`;
    const acts = a.status === 'pending'
      ? `<button class="btn" data-a="approve" data-id="${a.id}">Approve</button><button class="btn ghost" data-a="edit" data-id="${a.id}">Edit</button><button class="btn ghost" data-a="reject" data-id="${a.id}">Reject</button>`
      : a.status === 'draft_only'
        ? `<button class="btn ghost" data-a="copied" data-id="${a.id}">Copy draft</button><button class="btn ghost" data-a="edit" data-id="${a.id}">Edit</button><button class="btn ghost" data-a="reject" data-id="${a.id}">Discard</button>`
        : `<button class="btn ghost" data-a="copied" data-id="${a.id}">Copy</button><a class="btn ghost" href="${esc(mail)}" data-a="mail" data-id="${a.id}">Open in mail app</a><button class="btn ghost" data-a="sent" data-id="${a.id}">I sent it</button>`;
    return `<div class="ac">${head}${a.subject ? `<div class="sub">${esc(a.subject)}</div>` : ''}<div class="body">${esc(a.body)}</div><div class="acts">${acts}</div></div>`;
  }).join('') || '<p class="muted" style="margin:0">No drafts waiting. Ask Relay to draft something, and it lands here for your OK.</p>';
  if (!$('log').hidden) loadLog();
}
async function loadLog() {
  const l = await api('/api/log');
  $('log').innerHTML = l.map((e) => `<div><span class="p">${esc(new Date(e.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</span><span><b>${esc(e.event)}</b> · ${esc(e.actor)}${e.subject ? ' · ' + esc(e.subject) : ''}${e.detail ? ' · ' + esc(e.detail) : ''}${e.permission ? ` <span class="p">[${esc(e.permission)}]</span>` : ''}</span></div>`).join('') || '<p class="muted">Log is empty.</p>';
}
$('showlog').addEventListener('click', () => { $('log').hidden = !$('log').hidden; if (!$('log').hidden) loadLog(); });
$('approvals').addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-a]');
  if (!b) return;
  const id = Number(b.dataset.id), a = b.dataset.a;
  if (a === 'edit') { editing = id; return loadApprovals(); }
  if (a === 'cancel') { editing = null; return loadApprovals(); }
  if (a === 'mail') return; // let the link open; nothing is logged as sent until you say so
  ev.preventDefault();
  try {
    if (a === 'save') {
      const box = b.closest('.ac');
      await api('/api/approvals/decide', { id, decision: 'edit', subject: box.querySelector('[data-f=subject]').value, body: box.querySelector('[data-f=body]').value });
      editing = null;
    } else if (a === 'copied') {
      const card = b.closest('.ac');
      const text = [card.querySelector('.sub')?.textContent, card.querySelector('.body')?.textContent].filter(Boolean).join('\n\n');
      await navigator.clipboard?.writeText(text).catch(() => {});
      await api('/api/approvals/decide', { id, decision: 'copied' });
      b.textContent = 'Copied';
      return;
    } else {
      await api('/api/approvals/decide', { id, decision: a });
    }
  } catch (e) { alert(e.message); }
  loadApprovals(); loadToday();
});

// ---------- people + setup game ----------
let people = [];
let gameEdit = false;
let org = null;
let orgEdit = false;
async function loadPeople() {
  const r = await api('/api/people');
  people = r.people; groupsList = r.groups; org = r.org;
  const gopts = (sel) => groupsList.map((g) => `<option value="${esc(g.id)}"${g.id === sel ? ' selected' : ''}>${esc(g.label)}</option>`).join('');
  if (!$('pgroup').options.length) $('pgroup').innerHTML = gopts('unknown');
  const todo = people.filter((p) => !p.verdict);
  const judged = people.filter((p) => p.verdict && p.guess);
  const score = judged.length ? Math.round(100 * judged.reduce((s, p) => s + (p.verdict === 'nailed' ? 1 : p.verdict === 'close' ? 0.5 : 0), 0) / judged.length) : null;
  const g = todo[0];
  $('game').innerHTML = g ? `<div class="game"><span class="q">How well does Relay know your people? Card ${judged.length + 1} of ${judged.length + todo.length}${score !== null ? ` · <span class="score">${score}% so far</span>` : ''}</span>
      <span class="who">${esc(g.name)}</span>
      <span>${esc(g.role ?? 'Role?')}${g.relationship ? ' · ' + esc(g.relationship) : ''}</span>
      <span>Trust group: <b>${esc(g.group_label)}</b>${g.style ? ' · ' + esc(g.style) : ''}</span>
      ${g.evidence ? `<span class="ev">“${esc(g.evidence)}”</span>` : ''}
      ${gameEdit ? `<form data-pid="${g.id}" data-verdict="${gameEdit}"><input name="role" value="${esc(g.role ?? '')}" placeholder="Role"><input name="relationship" value="${esc(g.relationship ?? '')}" placeholder="Relationship to you"><select name="trust_group">${gopts(g.trust_group)}</select><input name="style" value="${esc(g.style ?? '')}" placeholder="Communication style"><div class="acts"><button class="btn" type="submit">Save card</button></div></form>`
        : `<div class="acts"><button class="btn" data-v="nailed" data-pid="${g.id}">Nailed it</button><button class="btn ghost" data-v="close" data-pid="${g.id}">Close</button><button class="btn ghost" data-v="not" data-pid="${g.id}">Not quite</button></div>`}
    </div>` : score !== null && judged.length ? `<p class="muted" style="margin:0">Setup done: Relay knew your people <span class="score">${score}%</span>. Trust groups now set what it may draft for each.</p>` : '';
  $('people').innerHTML = people.filter((p) => p.verdict).map((p) => `<div class="pc2"><div class="nm">${p.trusted ? '★ ' : ''}${esc(p.name)}<span class="tag g">${esc(p.group_label)}</span></div>
    <span class="w">${esc([p.role, p.relationship].filter(Boolean).join(' · ') || 'Role not set')}</span>
    ${p.style ? `<span class="w">Style: ${esc(p.style)}</span>` : ''}
    ${p.open.length ? `<span>Open: ${p.open.map(esc).join(' · ')}</span>` : ''}
    ${p.drafts ? `<span class="w">${p.drafts} draft${p.drafts > 1 ? 's' : ''} in Approvals</span>` : ''}
    <div class="lk"><select data-tg="${p.id}" aria-label="Trust group for ${esc(p.name)}">${gopts(p.trust_group)}</select><button type="button" data-trust="${p.id}" data-on="${p.trusted ? 0 : 1}">${p.trusted ? 'Unflag trusted' : 'Flag as trusted'}</button><button type="button" data-ask="${esc(p.name)}">Ask about ${esc(p.name.split(' ')[0])}</button><button type="button" data-pdel="${p.id}">Remove</button></div></div>`).join('')
    || (g ? '' : '<p class="muted" style="margin:0">No people yet. Let Relay guess them from your sessions, then confirm each card in about two minutes.</p>');
  renderOrg(!g);
}

// ---------- org chart: follows the card game, for confirmation ----------
function renderOrg(gameDone) {
  const cards = people.filter((p) => p.verdict);
  const sec = $('org');
  sec.hidden = !gameDone || !cards.length;
  if (sec.hidden) return;
  const company = T?.company || 'the company';
  const editing = orgEdit || !org.confirmed;
  $('oh').textContent = org.confirmed ? 'Org chart' : 'Confirm your org chart';
  $('osub').textContent = org.confirmed ? `Confirmed ${shortDate(org.confirmed)}` : 'Relay guessed these reporting lines. Fix any that are wrong, then confirm.';
  $('oacts').innerHTML = editing ? '<button class="btn sm" type="button" id="oconfirm">Looks right, confirm</button>' : '<button class="btn ghost sm" type="button" id="oedit">Edit</button>';
  const me = { ...org.me, isMe: true };
  const nodes = [me, ...cards];
  const kids = new Map();
  for (const p of nodes) if (p.reports_to && !p.external) kids.set(p.reports_to, [...(kids.get(p.reports_to) ?? []), p]);
  const ids = new Set(nodes.map((p) => p.id));
  const placed = (p) => p.isMe || (p.reports_to && ids.has(p.reports_to)) || kids.has(p.id);
  const roots = nodes.filter((p) => !p.external && placed(p) && !(p.reports_to && ids.has(p.reports_to)));
  const opts = (p) => {
    const others = nodes.filter((x) => x.id !== p.id);
    return `<option value="">${p.isMe ? 'My manager: not set' : 'Reports to: not set'}</option>`
      + (p.isMe ? '' : `<option value="external"${p.external ? ' selected' : ''}>Outside ${esc(company)}</option>`)
      + others.map((x) => `<option value="${x.id}"${p.reports_to === x.id && !p.external ? ' selected' : ''}>${p.isMe ? 'I report to ' : 'Reports to '}${esc(x.isMe ? x.name + ' (me)' : x.name)}</option>`).join('');
  };
  const node = (p) => `<span class="on${p.isMe ? ' me' : ''}"><span class="nm">${esc(p.isMe ? p.name + ' (me)' : p.name)}</span>`
    + (p.isMe ? '' : `<span class="rl">${esc(p.role ?? '')}</span><span class="tag">${esc(p.group_label)}</span>`)
    + (editing && p.suggested_group ? `<button type="button" class="sg" data-sg="${p.id}" data-g="${esc(p.suggested_group)}">Set trust group to ${esc(p.suggested_label)}?</button>` : '')
    + (editing ? `<select data-line="${p.id}" aria-label="Reporting line for ${esc(p.name)}">${opts(p)}</select>` : '')
    + '</span>';
  const tree = (p, seen = new Set()) => {
    if (seen.has(p.id)) return '';
    seen.add(p.id);
    const k = kids.get(p.id) ?? [];
    return `<li>${node(p)}${k.length ? '<ul>' + k.map((c) => tree(c, seen)).join('') + '</ul>' : ''}</li>`;
  };
  const loose = nodes.filter((p) => !p.external && !placed(p));
  const ext = nodes.filter((p) => p.external);
  $('orgtree').innerHTML = `<ul class="otree">${roots.map((r) => tree(r)).join('')}</ul>`
    + (loose.length ? `<div class="ogroup"><h3>Not placed yet</h3><div class="row">${loose.map(node).join('')}</div></div>` : '')
    + (ext.length ? `<div class="ogroup"><h3>Outside ${esc(company)}</h3><div class="row">${ext.map(node).join('')}</div></div>` : '')
    + '<div class="omsg" id="omsg" role="status"></div>';
}
$('org').addEventListener('change', async (ev) => {
  const s = ev.target.closest('[data-line]');
  if (!s) return;
  try { await api('/api/org/line', { id: Number(s.dataset.line), reports_to: s.value || null }); orgEdit = true; loadPeople(); }
  catch (e) { await loadPeople(); $('omsg').textContent = e.message; }
});
$('org').addEventListener('click', async (ev) => {
  if (ev.target.id === 'oedit') { orgEdit = true; return loadPeople(); }
  if (ev.target.id === 'oconfirm') { await api('/api/org/confirm', {}); orgEdit = false; return loadPeople(); }
  const sg = ev.target.closest('[data-sg]');
  if (sg) { await api('/api/people', { id: Number(sg.dataset.sg), trust_group: sg.dataset.g }); orgEdit = true; loadPeople(); }
});
$('game').addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-v]');
  if (!b) return;
  if (b.dataset.v === 'nailed') { await api('/api/people', { id: Number(b.dataset.pid), verdict: 'nailed' }); gameEdit = false; return loadPeople(); }
  gameEdit = b.dataset.v; loadPeople();
});
$('game').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  await api('/api/people', { id: Number(ev.target.dataset.pid), verdict: ev.target.dataset.verdict, role: f.get('role'), relationship: f.get('relationship'), trust_group: f.get('trust_group'), style: f.get('style') });
  gameEdit = false; loadPeople();
});
$('people').addEventListener('change', async (ev) => {
  const s = ev.target.closest('[data-tg]');
  if (!s) return;
  await api('/api/people', { id: Number(s.dataset.tg), trust_group: s.value });
  loadPeople();
});
$('people').addEventListener('click', async (ev) => {
  const t = ev.target.closest('[data-trust]');
  if (t) { await api('/api/people', { id: Number(t.dataset.trust), trusted: t.dataset.on === '1' }); return loadPeople(); }
  const d = ev.target.closest('[data-pdel]');
  if (d && confirm('Remove this card?')) { await api('/api/people/delete', { id: Number(d.dataset.pdel) }); return loadPeople(); }
  const a = ev.target.closest('[data-ask]');
  if (a) { setThread(null); $('cp').value = `About ${a.dataset.ask}: `; $('console').scrollIntoView({ behavior: 'smooth' }); $('cp').focus(); }
});
$('addperson').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const name = $('pname').value.trim();
  if (!name) return;
  try { await api('/api/people', { name, trust_group: $('pgroup').value }); $('pname').value = ''; loadPeople(); } catch (e) { flash($('pmsg'), e.message); }
});
$('seedp').addEventListener('click', async () => {
  const b = $('seedp');
  b.disabled = true; flash($('pmsg'), 'Reading your sessions for the people in them…');
  try {
    const r = await api('/api/people/seed', {});
    flash($('pmsg'), r.added ? `${r.added} new ${r.added === 1 ? 'card' : 'cards'} to confirm.` : 'No new people found.');
    loadPeople();
  } catch (e) { flash($('pmsg'), 'Could not read sessions: ' + e.message); }
  b.disabled = false;
});

// ---------- console ----------
let threadId = null;
let ctrl = null;
function setThread(id, title) {
  threadId = id;
  $('thread').textContent = id ? `Continuing: ${title ?? id}` : 'New thread · knows all your actuarial sessions';
  if (!id) $('clog').innerHTML = '';
}
const addMsg = (cls, text) => { const d = document.createElement('div'); d.className = 'msg ' + cls; d.textContent = text; $('clog').append(d); $('clog').scrollTop = 1e9; return d; };

async function send() {
  const prompt = $('cp').value.trim();
  if (!prompt || ctrl) return;
  $('cp').value = '';
  addMsg('you', prompt);
  let cur = null, queued = false;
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
        else if (e.type === 'text') { cur ??= addMsg('ai', ''); cur.textContent += e.text; $('clog').scrollTop = 1e9; }
        else if (e.type === 'tools') { e.tools.forEach((t) => { if (/queue_draft|add_commitment/.test(t.name) || /^Relay: (queue|add)/.test(t.name)) queued = true; addMsg('tool', `${t.name}${t.target ? ' · ' + t.target : ''}`); }); cur = null; }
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
  if (queued) { loadApprovals(); loadToday(); loadPeople(); }
}
$('cf').addEventListener('submit', (ev) => { ev.preventDefault(); send(); });
$('cp').addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); send(); } });
$('stop').addEventListener('click', () => ctrl?.abort());
$('newthread').addEventListener('click', () => setThread(null));

// ---------- boot + keep current without a manual refresh ----------
async function refreshAll() {
  await loadToday();
  await Promise.all([loadSessions(), loadIdeas(), loadJournal(), loadApprovals(), loadPeople()]);
}
refreshAll().catch((e) => { $('headline').textContent = 'Relay server not reachable.'; console.error(e); });
let lastDay = new Date().toDateString();
setInterval(() => {
  const d = new Date().toDateString();
  if (d !== lastDay) { lastDay = d; refreshAll(); } else { loadToday(); loadApprovals(); }
}, 5 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAll(); });
