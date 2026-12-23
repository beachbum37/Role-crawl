const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const api = async (path, body) => {
  let r;
  try {
    r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Relay': '1' }, body: JSON.stringify(body) });
  } catch {
    throw new Error('Relay is not running. Start it with Start Relay.cmd, then reload this page.');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `${r.status} ${r.statusText}`);
  return j;
};
// Any failure nobody handled shows here, so nothing fails silently.
let toastTimer = null;
function toast(msg) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.innerHTML = `<b>Something went wrong.</b> ${esc(msg)}<span class="muted"> Details are in the Relay window and data\\relay.log.</span><button type="button" aria-label="Dismiss">×</button>`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 15000);
}
window.addEventListener('unhandledrejection', (ev) => toast(ev.reason?.message ?? String(ev.reason)));
window.addEventListener('error', (ev) => toast(ev.message));
document.addEventListener('click', (ev) => { if (ev.target.closest('#toast button')) document.getElementById('toast').hidden = true; });
const flash = (el, msg) => { el.textContent = msg; };

let T = null; // last /api/today
let colors = {};
let filter = 'All';
let sessions = [];
let groupsList = [];
const col = (p) => colors[p] ?? '#6b7280';
// A colour too dark to see on the dark session panel (Monthly cycle is near-black).
const isDark = (hex) => { const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? ''); if (!m) return false; const n = parseInt(m[1], 16); const l = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * l(n >> 16) + 0.7152 * l((n >> 8) & 255) + 0.0722 * l(n & 255) < 0.04; };
const shortDate = (iso) => { const d = new Date(String(iso).length === 10 ? iso + 'T12:00:00' : iso); return isNaN(d) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
const projOptions = (sel, skip = []) => T.projects.filter((p) => !skip.includes(p.name)).map((p) => `<option${p.name === sel ? ' selected' : ''}>${esc(p.name)}</option>`).join('');

// ---------- today ----------
// The header headline: one short affirmation, a different one each day.
const AFFIRMATIONS = ['You\'ve got this.', 'One decision at a time.', 'Clear head, clean data.', 'Good judgment compounds.', 'Progress beats perfection.', 'Trust your process.', 'Small steps add up.', 'Calm and capable.', 'Ask the better question.', 'Focus wins the day.', 'You know this work.', 'Done is a gift.', 'Curiosity first.', 'Keep it simple.', 'Breathe, then begin.', 'Your judgment matters.', 'Start with the hard part.', 'Patience pays off.', 'Today counts.', 'Finish one thing well.', 'Be kind to yourself.', 'Clarity over speed.', 'You are prepared.', 'Make it make sense.', 'Steady wins.', 'Good work is quiet.', 'Show your reasoning.', 'Rest is part of the work.', 'Lead with curiosity.', 'Well begun, half done.'];
function affirm() { const d = new Date(); const n = Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5); return AFFIRMATIONS[(n * 7) % AFFIRMATIONS.length]; }

async function loadToday() {
  T = await api('/api/today');
  colors = Object.fromEntries(T.projects.map((p) => [p.name, p.color]));
  $('dayline').textContent = T.label;
  $('headline').textContent = affirm();
  const cur = Math.floor(T.day.today);
  $('bdbar').innerHTML = T.day.bds.map((d, i) => `<span class="${i + 1 < cur || (i + 1 === cur && !T.day.isBD) ? 'past' : i + 1 === cur ? 'now' : ''}" title="Day ${i + 1} · ${d}"></span>`).join('');
  $('hol').textContent = T.day.monthHolidays.length ? 'Holidays skipped: ' + T.day.monthHolidays.map((h) => `${h.name} (${shortDate(h.date)})`).join(', ') : '';
  const ab = $('apbadge');
  ab.hidden = !T.pendingApprovals;
  ab.textContent = `${T.pendingApprovals} waiting for your OK`;
  renderPriorities();
  renderProjects();
  renderTasks();
  renderReview();
  const sel = $('newp');
  if (!sel.options.length) sel.innerHTML = projOptions(null, ['Monthly cycle']);
  const ty = $('newty');
  if (ty.options.length === 1) ty.innerHTML += T.types.map((x) => `<option>${esc(x)}</option>`).join('');
}

function renderTasks() {
  const all = [...T.open, ...T.done];
  $('types').innerHTML = T.types.map((ty) => {
    const items = all.filter((x) => x.type === ty);
    if (!items.length) return '';
    // Arrows move a task past the one above or below it in this box, within its priority group.
    const box = T.open.filter((x) => x.kind === 'commitment' && x.type === ty);
    const grp = (x) => x.st.pri ?? -1;
    const canMove = (x, d) => { const nb = box[box.indexOf(x) + d]; return !!nb && grp(nb) === grp(x); };
    const moveTip = (x, d) => (canMove(x, d) ? (d < 0 ? 'Move up in your order' : 'Move down in your order')
      : box[box.indexOf(x) + d] ? "Tasks under this week's priorities stay above the rest" : d < 0 ? 'Already at the top' : 'Already at the bottom');
    return `<div class="ty"><h3>${esc(ty)}<span>${items.filter((x) => x.st.k !== 'done').length} open</span></h3>` + items.map((x) => {
      const done = x.st.k === 'done';
      const isC = x.kind === 'commitment';
      const sub = [x.project, x.last_week ? 'last week, not copied yet' : null, x.person ? 'with ' + x.person : null, x.note, x.runs_as ? 'runs as ' + x.runs_as : null, x.custom ? 'added in Relay' : null].filter(Boolean).map(esc).join(' · ');
      const status = done ? '' : x.st.k === 'mine' ? (x.st.pri !== undefined ? `<span class="st pr">${esc(x.st.l)}</span>` : '') : `<span class="st ${x.st.k}">${esc(x.st.l)}</span>`;
      return `<label class="task${done ? ' done' : ''}"><input type="checkbox" data-kind="${x.kind}" data-id="${esc(x.id)}" data-period="${esc(x.period ?? '')}"${done ? ' checked' : ''}>`
        + `<span class="rk" style="background:${done ? 'var(--gray)' : col(x.project)}">${x.rank ?? '✓'}</span>`
        + `<span class="b">${esc(x.title)}<span class="w">${sub}</span>`
        + (x.source === 'mail' && x.reason ? `<span class="why">✉ ${esc(x.reason)}${x.mail_count > 1 ? ` · ${x.mail_count - 1} more in thread` : ''}${done ? '' : ` <button type="button" class="np" data-np="${esc(x.id)}">Not a priority</button>`}</span>` : '')
        + (x.source === 'prep' && x.ask ? `<span class="why">📅 ${esc(x.reason ?? '')}${done ? '' : ` <button type="button" class="np" data-prep="${esc(x.id)}" title="Opens a new Ask Relay conversation that searches what Relay remembers, using the meeting title as keywords">Ask Relay to prep</button>`}</span>` : '')
        + `${status}</span>`
        + (isC && !done ? `<span class="ord"><button type="button" data-move="-1" data-id="${esc(x.id)}" aria-label="Move up" title="${moveTip(x, -1)}"${canMove(x, -1) ? '' : ' disabled'}>▲</button><button type="button" data-move="1" data-id="${esc(x.id)}" aria-label="Move down" title="${moveTip(x, 1)}"${canMove(x, 1) ? '' : ' disabled'}>▼</button></span>` : '')
        + (isC || x.custom ? `<button type="button" class="x" data-del="${esc(x.id)}" data-kind="${x.kind}" aria-label="Delete ${esc(x.title)}" title="Delete">×</button>` : '')
        + '</label>';
    }).join('') + '</div>';
  }).join('');
  const toCopy = T.done.filter((x) => !x.copied);
  $('dfoot').hidden = !T.done.length;
  $('dcopy').disabled = !toCopy.length;
  $('dcopy').textContent = toCopy.length ? `Copy ${toCopy.length} checked ${toCopy.length === 1 ? 'task' : 'tasks'} for Claude memory` : 'Checked tasks copied';
}
const taskFact = (x) => `- ${x.title}${x.project ? ` (${x.project})` : ''}${x.done_at ? ', done ' + new Date(x.done_at).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }) : ''}.`;
const markTasksCopied = (items) => api('/api/done/copied', { ids: items.filter((x) => x.kind === 'commitment').map((x) => x.id),
  routines: items.filter((x) => x.kind === 'routine').map((x) => ({ id: x.id, period: x.period })) });
// This week's checked tasks as one list of facts for Claude memory. Copied ones leave the list
// once the week is over; ones you haven't copied stay until you do.
$('dcopy').addEventListener('click', async () => {
  const items = T.done.filter((x) => !x.copied);
  if (!items.length) return;
  const n = new Date();
  const monday = new Date(n.getFullYear(), n.getMonth(), n.getDate() - ((n.getDay() + 6) % 7));
  const text = [`Work I finished in Relay, week of ${monday.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}. Add each one to your memory about my work.`, '',
    ...items.map(taskFact)].join('\n');
  try { await navigator.clipboard.writeText(text); }
  catch { flash($('dmsg'), 'Could not copy. Allow clipboard access for this page and try again.'); return; }
  await markTasksCopied(items);
  await loadToday();
  flash($('dmsg'), `Copied ${items.length}. Paste into a Claude chat. This week's stay here until the week ends; earlier ones leave now.`);
});

$('types').addEventListener('change', async (ev) => {
  const el = ev.target;
  if (!el.dataset.id) return;
  await api('/api/done', { kind: el.dataset.kind, id: el.dataset.id, period: el.dataset.period, done: el.checked });
  loadToday();
});
$('types').addEventListener('click', async (ev) => {
  const pr = ev.target.closest('[data-prep]');
  if (pr) {
    ev.preventDefault();
    const t = T.open.find((x) => x.id === pr.dataset.prep);
    if (!t?.ask) return;
    setThread(null); // a blank conversation
    openDrawer();
    $('cp').value = t.ask;
    return send();
  }
  const np = ev.target.closest('[data-np]');
  if (np) { ev.preventDefault(); await api('/api/mail/not-priority', { id: np.dataset.np }); loadMail(); return loadToday(); }
  const mv = ev.target.closest('[data-move]');
  if (mv) {
    ev.preventDefault();
    const r = await api('/api/commitments/move', { id: mv.dataset.id, dir: Number(mv.dataset.move) });
    if (!r.moved && r.reason) toast(r.reason);
    await loadToday();
    // Keep the moved task in view and show where it went.
    const row = document.querySelector(`#types [data-id="${CSS.escape(mv.dataset.id)}"]`)?.closest('.task');
    if (row && r.moved) { row.classList.add('fresh'); setTimeout(() => row.classList.remove('fresh'), 1500); }
    return;
  }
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
  $('addmsg').textContent = 'Adding…';
  let r;
  try { r = await api('/api/commitments', { title, project: $('newp').value, type: $('newty').value }); }
  catch (e) { $('addmsg').textContent = 'Not added: ' + e.message; return; }
  $('newt').value = '';
  await loadToday(); loadPeople();
  const added = T.open.find((x) => x.id === r.id);
  $('addmsg').textContent = added ? `Added under ${added.type}, ranked #${added.rank} today.` : 'Added.';
  const row = document.querySelector(`#types [data-id="${CSS.escape(r.id)}"]`)?.closest('.task');
  if (row) { row.classList.add('fresh'); row.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); setTimeout(() => row.classList.remove('fresh'), 4000); }
  setTimeout(() => { $('addmsg').textContent = ''; }, 8000);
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
  // The header's big boxes: the priorities you set for the week, with how many open tasks fall under each.
  const under = (i) => T.open.filter((x) => x.kind === 'commitment' && x.st.pri === i).length;
  $('prihd').textContent = p.confirmed ? "This week's priorities. Your tasks rank against these." : p.items.length ? "Last week's priorities. Confirm or change them for this week." : 'No priorities set for this week yet.';
  $('predit').textContent = p.confirmed ? 'Change' : p.items.length ? 'Confirm or change' : 'Set priorities';
  $('next').style.gridTemplateColumns = `repeat(${Math.max(3, p.items.length)}, minmax(0, 1fr))`;
  $('next').innerHTML = p.items.length
    ? p.items.map((x, i) => `<div class="nx${p.confirmed ? '' : ' pend'}"><span class="n"${x.project ? ` style="color:${col(x.project)}"` : ''}>${i + 1}</span><span class="t">${esc(x.text)}</span>`
      + `<span class="w">${x.project ? `<span class="chip" style="background:${col(x.project)};color:#fff">${esc(x.project)}</span>` : ''}${p.confirmed ? (under(i) ? `${under(i)} open task${under(i) === 1 ? '' : 's'}` : 'No open tasks under it') : 'Not confirmed yet'}</span></div>`).join('')
    : '<div class="nx empty"><span class="t">Name up to five priorities. Tasks under them rank first all week.</span></div>';
  if (!show) return;
  $('prsub').textContent = p.items.length && !p.confirmed ? "Last week's list is filled in. Keep, change or reorder, then confirm." : 'Name up to five. Tasks under a priority rank first, in this order.';
  $('prcancel').hidden = !p.confirmed;
  const rows = [...p.items, ...Array(5).fill({})].slice(0, 5);
  $('prrows').innerHTML = rows.map((x, i) => `<div class="prow"><span class="n">${i + 1}</span><input name="t${i}" value="${esc(x.text ?? '')}" placeholder="${i === 0 ? 'e.g. Land the PD $15k severity results with Isaac' : 'Priority ' + (i + 1)}" aria-label="Priority ${i + 1}"><select name="p${i}" aria-label="Project for priority ${i + 1}"><option value="">Any project</option>${projOptions(x.project)}</select></div>`).join('');
}
$('predit').addEventListener('click', () => { editingPri = true; renderPriorities(); $('pri').scrollIntoView({ behavior: 'smooth' }); $('pri').querySelector('input')?.focus({ preventScroll: true }); });
$('prcancel').addEventListener('click', () => { editingPri = false; renderPriorities(); });
$('prf').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  const items = [0, 1, 2, 3, 4].map((i) => ({ text: f.get('t' + i), project: f.get('p' + i) })).filter((x) => String(x.text).trim());
  if (!items.length) { $('prmsg').textContent = 'Type at least one priority above, then confirm.'; ev.target.querySelector('input')?.focus(); return; }
  $('prmsg').textContent = 'Saving…';
  try { await api('/api/priorities', { items }); editingPri = false; $('prmsg').textContent = ''; loadToday(); }
  catch (e) { $('prmsg').textContent = 'Not saved: ' + e.message; }
});

// ---------- projects: shown in the header, edited in Relay ----------
let editingProj = null; // the rows being edited, or null
function renderProjects() {
  // Other is always grey and catches the rest, so the header leaves it out; menus still offer it.
  $('projchips').innerHTML = '<span>Projects:</span>' + T.projects.filter((p) => p.name !== 'Other').map((p) => `<span class="pj"><i style="background:${p.color}"></i>${esc(p.name)}</span>`).join('')
    + '<button type="button" class="hbtn" id="pjedit">Edit</button>';
  $('projed').hidden = !editingProj;
  if (!editingProj) return;
  $('pjrows').innerHTML = editingProj.map((p, i) => {
    const other = p.name === 'Other' && p.was === 'Other';
    return `<div class="pjrow" data-i="${i}"><input type="color" value="${esc(p.color)}" aria-label="Colour for ${esc(p.name || 'new project')}" data-k="color">`
      + `<input type="text" value="${esc(p.name)}" placeholder="Project name" aria-label="Project name" data-k="name"${other ? ' readonly title="Other catches everything that fits no project; it stays."' : ''}>`
      + `<input type="text" class="kw" value="${esc(p.keywords.join(', '))}" placeholder="${other ? 'Everything that fits no other project' : 'Keywords, separated by commas'}" aria-label="Keywords for ${esc(p.name || 'new project')}" data-k="keywords"${other ? ' disabled' : ''}>`
      + `<span class="pjo"><button type="button" data-pjmove="-1" aria-label="Move up"${i === 0 ? ' disabled' : ''}>▲</button><button type="button" data-pjmove="1" aria-label="Move down"${i === editingProj.length - 1 ? ' disabled' : ''}>▼</button></span>`
      + (other ? '<span class="fixed">Stays</span>' : `<button type="button" data-pjdel aria-label="Remove ${esc(p.name)}" title="Remove. Its tasks move to Other.">×</button>`)
      + '</div>';
  }).join('');
}
const readProjRows = () => { // keep what was typed before re-rendering
  document.querySelectorAll('#pjrows .pjrow').forEach((row) => {
    const p = editingProj[Number(row.dataset.i)];
    for (const el of row.querySelectorAll('[data-k]')) p[el.dataset.k] = el.dataset.k === 'keywords' ? el.value.split(',').map((x) => x.trim()).filter(Boolean) : el.value;
  });
};
$('projchips').addEventListener('click', (ev) => {
  if (ev.target.id !== 'pjedit') return;
  editingProj = T.projects.map((p) => ({ name: p.name, color: p.color, keywords: [...(p.keywords ?? [])], was: p.name }));
  $('pjmsg').textContent = '';
  renderProjects();
  $('projed').scrollIntoView({ behavior: 'smooth' });
});
$('pjadd').addEventListener('click', () => {
  readProjRows();
  const palette = ['#2f6fdf', '#7b4bd8', '#0e8f8f', '#c2410c', '#be185d', '#4d7c0f', '#a16207'];
  const at = Math.max(0, editingProj.findIndex((p) => p.was === 'Other'));
  editingProj.splice(at === -1 ? editingProj.length : at, 0, { name: '', color: palette[editingProj.length % palette.length], keywords: [], was: null });
  renderProjects();
  $('pjrows').querySelectorAll('.pjrow')[at]?.querySelector('[data-k=name]')?.focus();
});
$('pjrows').addEventListener('click', (ev) => {
  const row = ev.target.closest('.pjrow');
  if (!row) return;
  const i = Number(row.dataset.i);
  if (ev.target.closest('[data-pjdel]')) {
    readProjRows();
    const p = editingProj[i];
    if (p.was && !confirm(`Remove ${p.was}? Its tasks move to Other.`)) return;
    editingProj.splice(i, 1); renderProjects();
  }
  const mv = ev.target.closest('[data-pjmove]');
  if (mv) {
    readProjRows();
    const j = i + Number(mv.dataset.pjmove);
    [editingProj[i], editingProj[j]] = [editingProj[j], editingProj[i]];
    renderProjects();
  }
});
$('pjcancel').addEventListener('click', () => { editingProj = null; renderProjects(); });
$('pjf').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  readProjRows();
  const list = editingProj.filter((p) => p.name.trim());
  $('pjmsg').textContent = 'Saving…';
  try {
    await api('/api/projects', { projects: list });
    editingProj = null; $('pjmsg').textContent = '';
    $('newp').innerHTML = ''; // the Add task menu rebuilds from the new list
    await loadToday(); loadSessions(); loadMail();
  } catch (e) { $('pjmsg').textContent = 'Not saved: ' + e.message; }
});

// ---------- projects at review (from routines config) ----------
function renderReview() {
  $('review').innerHTML = T.review.map((r) => r.manual_only
    ? `<div class="pipe"><span class="chip pnk">Never automated</span><span class="t">${esc(r.title)}</span><span class="muted">Stays your manual pick. It appears in Tasks, not here.</span></div>`
    : `<div class="pipe"><span class="chip" style="background:${col(r.project)};color:#fff;align-self:flex-start">${esc(r.project)}</span><span class="t">${esc(r.title)}</span><span class="muted">Runs as the ${esc(r.runs_as)}. Next step: route its output here for sign-off.</span></div>`).join('');
}

// ---------- sessions (checked = job-relevant = in Ask Relay's memory) ----------
let showUnchecked = false;
const resumeCmd = (s) => `${s.cwd ? `cd "${s.cwd}" && ` : ''}claude --resume ${s.id}`;
const OTHER_APPS = ['ChatGPT', 'Copilot', 'Gemini'];
function sessionCard(s) {
  const open = s.resumable ? 'Continue in Ask Relay' : 'Ask Relay about this';
  const dark = isDark(col(s.project));
  return `<div class="s${s.included ? '' : ' off'}${dark ? ' darkp' : ''}" style="border-color:${col(s.project)}">`
    + `<div class="m shead"><label class="chk" title="Job-relevant: Ask Relay remembers it"><input type="checkbox" data-flag="${esc(s.id)}"${s.included ? ' checked' : ''}>Job-relevant</label>`
    + `<select class="sproj" data-sproj="${esc(s.id)}" aria-label="Project for ${esc(s.title)}" title="${s.picked ? 'You filed it here. Pick Sort by keywords to undo.' : 'Filed by keywords. Pick a project to file it yourself.'}" style="${dark ? `background:${col(s.project)};color:#fff` : `color:${col(s.project)}`}">`
      + T.projects.map((p) => `<option${p.name === s.project ? ' selected' : ''}>${esc(p.name)}</option>`).join('')
      + (s.picked ? '<option value="">Sort by keywords</option>' : '') + `</select><span>${OTHER_APPS.includes(s.source) || s.source === 'claude.ai' ? esc(s.source) : s.source === 'relay' ? 'Relay' : 'Claude Code'}</span><span style="margin-left:auto">${esc(shortDate(s.lastMoved))}</span></div>`
    + `<div class="open-wrap"><button type="button" class="open" data-sid="${esc(s.id)}" title="${open}"><span class="t">${esc(s.title)}</span><span class="l">${esc(s.line)}</span></button></div>`
    + `<div class="btns"><button type="button" class="go" data-sid="${esc(s.id)}">${open}</button>`
    + (s.url ? `<a class="go" href="${esc(s.url)}" target="_blank" rel="noopener">Open in ${OTHER_APPS.includes(s.source) ? esc(s.source) : 'Claude'} ↗</a>` : '')
    + (s.resumable ? `<button type="button" class="go" data-cmd="${esc(s.id)}" title="${esc(resumeCmd(s))}">Copy resume command</button>` : '')
    + `<button type="button" class="go" data-rename="${esc(s.id)}" title="Give this session the name you know it by">Rename</button>`
    + '</div></div>';
}
function renderSessions() {
  const names = ['All', ...T.projects.map((p) => p.name)];
  $('filt').innerHTML = names.map((n) => `<button type="button" data-f="${esc(n)}" aria-pressed="${filter === n}">${n === 'All' ? '' : `<span class="sw" style="background:${col(n)}"></span>`}${esc(n)}</button>`).join('');
  const words = $('sq').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hay = (s) => [s.title, s.auto_title, s.line, s.project, s.source].join(' ').toLowerCase();
  const inProj = (s) => (filter === 'All' || s.project === filter) && words.every((w) => hay(s).includes(w));
  const on = sessions.filter((s) => s.included && inProj(s));
  const off = sessions.filter((s) => !s.included && inProj(s));
  if (words.length && off.length) showUnchecked = true; // a search looks everywhere
  const total = sessions.filter((s) => s.included).length;
  $('scount').textContent = `${total} job-relevant`;
  $('askn').textContent = `${total} sessions in memory`;
  $('sessions').innerHTML = on.map(sessionCard).join('') || '<div class="l">No job-relevant sessions for this project yet.</div>';
  $('showun').hidden = !off.length;
  $('showun').textContent = showUnchecked ? `Hide ${off.length} unchecked sessions` : `Show ${off.length} unchecked sessions (not in memory)`;
  $('unchecked').hidden = !showUnchecked || !off.length;
  $('unchecked').innerHTML = showUnchecked ? off.map(sessionCard).join('') : '';
}
async function loadSessions() { sessions = await api('/api/sessions'); renderSessions(); }
$('filt').addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (!b) return; filter = b.dataset.f; renderSessions(); });
$('sq').addEventListener('input', () => renderSessions());
// File a session under a project from its card.
document.addEventListener('change', async (ev) => {
  const sel = ev.target.closest?.('[data-sproj]');
  if (!sel) return;
  try { await api('/api/sessions/project', { id: sel.dataset.sproj, project: sel.value }); }
  catch (e) { toast('Not filed: ' + e.message); }
  await loadSessions();
});
// claude.ai chats: the data export you download from claude.ai, read here on your PC.
let caiState = {};
async function loadCai() {
  const r = caiState = await api('/api/claude-ai');
  const pasted = [r.pasted && `claude.ai (${r.pasted_chats})`, ...Object.values(r.others ?? {}).filter((o) => o.pasted).map((o) => `${o.name} (${o.pasted_chats})`)].filter(Boolean);
  $('pasteb').textContent = pasted.length ? `Edit pasted AI chat notes: ${pasted.join(', ')}` : 'Paste from an AI chat app';
  const have = [r.imported && `claude.ai ${r.count} (${shortDate(r.imported)})`, ...Object.values(r.others ?? {}).filter((o) => o.imported).map((o) => `${o.name} ${o.count} (${shortDate(o.imported)})`)].filter(Boolean);
  $('caib').textContent = 'Import chats: claude.ai, ChatGPT, Copilot, Gemini';
  $('caimsg').textContent = have.length ? `Chats imported: ${have.join(' · ')}. Re-import now and then to pick up new ones.` : 'Your AI chats live online; import each app\'s data export to see them here.';
}
// Where each app's export comes from (none of them lets Relay read your chats directly).
const EXPORT_HELP = 'Get each export from the app itself: claude.ai: Settings › Privacy › Export data. ChatGPT: Settings › Data controls › Export data (the .zip by email). Copilot: account.microsoft.com › Privacy › Copilot › Export all activity history (a .csv). Gemini: takeout.google.com › My Activity › Gemini Apps, format JSON (a .zip).';
$('caib').addEventListener('click', () => $('caif').click());
$('caif').addEventListener('change', async () => {
  const fs = [...$('caif').files];
  if (!fs.length) return;
  // A plain text file (a memory summary saved from claude.ai) is saved straight away as your pasted notes.
  if (fs.every((f) => /\.(md|txt)$/i.test(f.name))) {
    const text = (await Promise.all(fs.map((f) => f.text()))).join('\n\n');
    $('caif').value = '';
    $('caimsg').textContent = `Reading ${fs.length > 1 ? fs.length + ' files' : fs[0].name}…`;
    try {
      const r = await api('/api/claude-ai/paste', { text });
      await loadSessions(); await loadCai();
      $('sq').value = ''; filter = 'All'; renderSessions();
      $('caimsg').textContent = r.chats
        ? `Saved ${fs.length > 1 ? 'those files' : fs[0].name}: ${r.chats} conversation${r.chats === 1 ? '' : 's'} added to sessions: ${r.titles.slice(0, 8).join('; ')}${r.chats > 8 ? ` and ${r.chats - 8} more` : ''}. It replaces your earlier pasted notes.`
        : `Saved ${fs[0].name} as background for Ask Relay, but found no conversations in it to add as sessions.`;
    } catch (e) { $('caimsg').textContent = 'Not saved: ' + e.message; }
    return;
  }
  $('caimsg').textContent = `Reading ${fs.length > 1 ? fs.length + ' files' : fs[0].name}…`;
  try {
    // All files in one body, each with its name and length (see splitUpload in server.js).
    const enc = new TextEncoder();
    const body = new Blob(['RELAYFILES2', ...fs.flatMap((f) => {
      const name = enc.encode(f.name);
      const h = new DataView(new ArrayBuffer(2 + name.length + 8));
      h.setUint16(0, name.length, true);
      new Uint8Array(h.buffer, 2, name.length).set(name);
      h.setBigUint64(2 + name.length, BigInt(f.size), true);
      return [h.buffer, f];
    })]);
    const r = await fetch('/api/claude-ai/import', { method: 'POST', headers: { 'X-Relay': '1', 'Content-Type': 'application/octet-stream' }, body });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), { links: j.links });
    await loadSessions(); await loadCai();
    $('caimsg').textContent = `Imported ${j.count} ${j.app ?? ''} ${j.count === 1 ? 'chat' : 'chats'}; ${j.included} ${j.included === 1 ? 'looks' : 'look'} job-relevant and ${j.included === 1 ? 'is' : 'are'} checked. Search above to find any of them.`
      + (j.missing?.length ? ` Not included: ${j.missing.join(', ')}. Pick those files too next time to add their chats.` : '');
  } catch (e) {
    $('caimsg').textContent = 'Not imported: ' + e.message + ' ' + EXPORT_HELP;
    // Download links from the export's table of contents, if it has them.
    for (const l of e.links ?? []) {
      const a = document.createElement('a');
      a.href = l.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = 'Download ' + l.name;
      $('caimsg').append(' ', a);
    }
  }
  $('caif').value = '';
});
// The simple route: paste text copied from claude.ai; Relay keeps it as a plain file.
const CAI_PROMPT = "Write out everything you remember about me from memory, as plain Markdown under headings by topic. I'm only interested in work-related sessions. Summarize each conversation and list the title. Put the conversations under a heading called ## Conversations, each as ### followed by its title, then the date (YYYY-MM-DD) if you know it, then its summary.";
// The prompt to paste into claude.ai; its answer goes in the paste box below.
// [list categories] is filled with your projects, so Claude files each conversation under one of them.
const importPrompt = () => `Write out everything you learned about me over the last week, as plain Markdown under headings . I'd also like a summary of all sessions over the last week, categorized by ${T.projects.map((p) => p.name).join(', ')}. summarize each conversation and list the exact title in use in Claude`;
$('promptb').addEventListener('click', async () => {
  const b = $('promptb');
  try { await navigator.clipboard.writeText(importPrompt()); b.textContent = 'Copied. Paste it into a new claude.ai chat'; }
  catch { b.textContent = 'Could not copy. Allow clipboard access and try again'; }
  setTimeout(() => { b.textContent = 'Prompt for importing claude.ai notes'; }, 4000);
});
$('pasteb').addEventListener('click', () => {
  const f = $('pastef'), open = f.hidden;
  f.hidden = !open;
  $('pasteb').setAttribute('aria-expanded', String(open));
  if (open) { fillPaste(); $('pastet').focus(); }
});
const pasteApp = () => $('pasteapp').value; // '' = claude.ai
const appName = () => (pasteApp() ? caiState.others?.[pasteApp()]?.name ?? pasteApp() : 'claude.ai');
function fillPaste() {
  $('pastet').value = (pasteApp() ? caiState.others?.[pasteApp()]?.pasted_text : caiState.pasted_text) ?? '';
  $('pastemsg').textContent = '';
}
$('pasteapp').addEventListener('change', fillPaste);
$('pastecopy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(CAI_PROMPT); $('pastemsg').textContent = `Copied. Paste it into a new ${appName()} chat, then copy its answer back here.`; }
  catch { $('pastet').value ||= CAI_PROMPT; $('pastemsg').textContent = 'Copy the prompt from the box, then replace it with Claude\'s answer.'; }
});
$('pastef').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if ($('pastet').value.trim() === CAI_PROMPT) { $('pastemsg').textContent = 'That is the prompt. Paste Claude\'s answer here instead.'; return; }
  $('pastemsg').textContent = 'Saving…';
  try {
    const r = await api('/api/claude-ai/paste', { text: $('pastet').value, app: pasteApp() });
    await loadSessions(); await loadCai();
    $('pastemsg').textContent = !r.chars ? 'Cleared.' : r.chats
      ? `Saved. ${r.chats} conversation${r.chats === 1 ? '' : 's'} added to sessions: ${r.titles.slice(0, 8).join('; ')}${r.chats > 8 ? ` and ${r.chats - 8} more` : ''}. Ask Relay reads the rest as background.`
      : 'Saved as background for Ask Relay, but no conversations were found to add as sessions. Put them under a heading called "## Conversations", each as "### title" with its summary below, and save again.';
    if (r.chats || !r.chars) { $('pastef').hidden = true; $('pasteb').setAttribute('aria-expanded', 'false'); $('caimsg').textContent = $('pastemsg').textContent; }
    // Show the new sessions: clear any search or project filter that could hide them.
    if (r.chats) { $('sq').value = ''; filter = 'All'; renderSessions(); }
  } catch (e) { $('pastemsg').textContent = 'Not saved: ' + e.message; }
});
$('showun').addEventListener('click', () => { showUnchecked = !showUnchecked; renderSessions(); });
async function onSessionClick(ev) {
  const f = ev.target.closest('[data-flag]');
  if (f) {
    // Move the card right away; put it back if the save fails.
    const s = sessions.find((x) => x.id === f.dataset.flag);
    const was = s.included;
    s.included = f.checked; renderSessions();
    try { await api('/api/sessions/flag', { id: s.id, included: s.included }); }
    catch (e) { s.included = was; renderSessions(); throw e; }
    return loadSessions();
  }
  const rn = ev.target.closest('[data-rename]');
  if (rn) {
    const s = sessions.find((x) => x.id === rn.dataset.rename);
    const box = rn.closest('.s').querySelector('.open .t');
    box.outerHTML = `<form class="rename" data-rid="${esc(s.id)}"><input value="${esc(s.title)}" aria-label="Session name" maxlength="140"><button class="go" type="submit">Save</button><button class="go" type="button" data-rcancel>Cancel</button>${s.auto_title && s.auto_title !== s.title ? `<button class="go" type="button" data-rreset>Use Claude's name</button>` : ''}</form>`;
    const inp = rn.closest('.s').querySelector('.rename input'); inp.focus(); inp.select();
    return;
  }
  if (ev.target.closest('[data-rcancel]')) return renderSessions();
  if (ev.target.closest('[data-rreset]')) { const id = ev.target.closest('.rename').dataset.rid; await api('/api/sessions/title', { id, title: '' }); return loadSessions(); }
  if (ev.target.closest('.rename')) return;
  const c = ev.target.closest('[data-cmd]');
  if (c) {
    const s = sessions.find((x) => x.id === c.dataset.cmd);
    await navigator.clipboard?.writeText(resumeCmd(s)).catch(() => {});
    c.textContent = 'Copied: paste in a terminal';
    return;
  }
  const b = ev.target.closest('[data-sid]');
  if (!b) return;
  const s = sessions.find((x) => x.id === b.dataset.sid);
  if (!s) return;
  if (s.resumable) setThread(s.id, s.title);
  else { setThread(null); $('cp').value = `About the "${s.title}" thread: `; }
  openDrawer();
}
$('sessions').addEventListener('click', onSessionClick);
for (const el of [$('sessions'), $('unchecked')]) el.addEventListener('submit', async (ev) => {
  const f = ev.target.closest('.rename');
  if (!f) return;
  ev.preventDefault();
  await api('/api/sessions/title', { id: f.dataset.rid, title: f.querySelector('input').value });
  loadSessions();
});
$('unchecked').addEventListener('click', onSessionClick);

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
// Entries copy out as facts for Claude's memory. Once copied, an entry leaves this list the next
// morning (the server marks it hidden); Ask Relay's memory keeps it.
let journalAll = [];
const isMeetingEntry = (e) => String(e.source ?? '').startsWith('meeting:');
let showEarlier = false;
const longDate = (day) => new Date(day + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const asFact = (text) => {
  let t = String(text).replace(/^\d{4}-\d{2}-\d{2} · /, '').replace(/^\s*(?:[-•*]|\d+[.)])\s+/gm, '').replace(/\s+/g, ' ').trim();
  t = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(t) ? t : t + '.';
};
function renderJournal() {
  // Meeting summaries are filed in the Journal behind the scenes: not listed here, but they go
  // out with Copy week (and Ask Relay remembers them).
  const own = journalAll.filter((e) => !isMeetingEntry(e));
  const visible = own.filter((e) => showEarlier || !e.hidden);
  const hidden = own.filter((e) => e.hidden).length;
  $('journal').innerHTML = visible.map((e) => `<div class="je${e.hidden ? ' old' : ''}"><div class="d">${esc(shortDate(e.day))}${e.auto ? '<span class="ag">Auto-generated</span>' : ''}`
    + `<button type="button" class="x" data-jdel="${e.id}" aria-label="Delete entry" title="Delete" style="margin-left:auto;border:0;background:transparent;color:var(--mute)">×</button></div><p>${esc(e.text)}</p></div>`).join('')
    || `<p class="muted" style="margin:0">${hidden ? 'Nothing new today. Earlier entries are in your Claude memory.' : 'No entries yet. Write one, or draft them from your recent sessions.'}</p>`;
  $('jearlier').hidden = !hidden;
  $('jearlier').textContent = showEarlier ? 'Hide earlier entries' : `Show ${hidden} earlier ${hidden === 1 ? 'entry' : 'entries'} already in Claude memory`;
}
async function loadJournal() { journalAll = await api('/api/journal'); renderJournal(); }
$('jearlier').addEventListener('click', () => { showEarlier = !showEarlier; renderJournal(); });
async function copyForMemory(text, ids, done) {
  try { await navigator.clipboard.writeText(text); }
  catch { flash($('jmsg'), 'Could not copy. Allow clipboard access for this page and try again.'); return; }
  await api('/api/journal/saved', { ids });
  await loadJournal();
  flash($('jmsg'), done);
  return true;
}
$('journal').addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-jdel]');
  if (!b || !confirm('Delete this entry?')) return;
  await api('/api/journal/delete', { id: Number(b.dataset.jdel) });
  loadJournal();
});
// The week's entries as one batch of facts, for the memory import skill or a single Claude chat.
$('jweek').addEventListener('click', async () => {
  const since = new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10);
  const week = journalAll.filter((e) => e.day >= since).sort((a, b) => a.day.localeCompare(b.day) || a.id - b.id);
  // Checked tasks not copied yet go out too, so last week's leave the Tasks list.
  const tasks = (T?.done ?? []).filter((x) => !x.copied);
  if (!week.length && !tasks.length) { flash($('jmsg'), 'No journal entries, meeting summaries or checked tasks in the last 7 days.'); return; }
  const text = [week.length ? `Facts from my work journal in Relay, ${longDate(week[0].day)} to ${longDate(week.at(-1).day)}. Add each one to your memory about me.` : 'Facts from my work in Relay. Add each one to your memory about me.', '',
    ...week.map((e) => `- ${longDate(e.day)}: ${asFact(e.text)}`),
    ...(tasks.length ? [...(week.length ? [''] : []), 'Tasks I finished:', ...tasks.map(taskFact)] : [])].join('\n');
  const meets = week.filter(isMeetingEntry).length;
  const n = [week.length ? `${week.length} ${week.length === 1 ? 'fact' : 'facts'}${meets ? `, ${meets} of them from meetings` : ''}` : '',
    tasks.length ? `${tasks.length} checked ${tasks.length === 1 ? 'task' : 'tasks'}` : ''].filter(Boolean).join(' and ');
  if (!(await copyForMemory(text, week.map((e) => e.id), `Copied ${n}. Paste into a Claude chat, or bring them in with the memory import skill. Journal entries leave tomorrow; last week's checked tasks leave now.`))) return;
  if (tasks.length) { await markTasksCopied(tasks); await loadToday(); }
});
// The text box grows with what's in it, so a page of drafts is all visible at once.
// It starts as one line; Save shows only once there is something to save.
function growJournal() {
  const t = $('jt');
  t.style.height = 'auto'; t.style.height = Math.max(40, t.scrollHeight + 2) + 'px';
  $('jrow').hidden = !t.value.trim() && !jDrafts;
}
let jDrafts = null; // drafted entries waiting in the box: [{day, text, source}]
$('jt').addEventListener('input', growJournal);
function setDrafts(list) {
  jDrafts = list && list.length ? list : null;
  $('jclear').hidden = !jDrafts;
  $('jsave').textContent = jDrafts ? `Save ${jDrafts.length} ${jDrafts.length === 1 ? 'entry' : 'entries'}` : 'Save entry';
}
$('jclear').addEventListener('click', () => { $('jt').value = ''; setDrafts(null); growJournal(); flash($('jmsg'), ''); });
const checkedNote = (n) => (n ? ` Also noted ${n} checked-off ${n === 1 ? 'task' : 'tasks'} for Claude.` : '');
$('jf').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const text = $('jt').value.trim();
  if (!text) return;
  try {
    if (jDrafts) {
      // One entry per paragraph; each keeps the session it was drafted from, in order.
      const paras = text.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
      const entries = paras.map((t, i) => ({ text: t.replace(/^\d{4}-\d{2}-\d{2} · /, ''), day: jDrafts[i]?.day, source: jDrafts[i]?.source }));
      const r = await api('/api/journal', { entries });
      flash($('jmsg'), `Saved ${r.added} ${r.added === 1 ? 'entry' : 'entries'}.${checkedNote(r.checked)}`);
    } else { const r = await api('/api/journal', { text }); flash($('jmsg'), 'Saved.' + checkedNote(r.checked)); }
  } catch (e) { flash($('jmsg'), 'Not saved: ' + e.message); return; }
  $('jt').value = ''; setDrafts(null); growJournal();
  loadJournal();
});
$('draftj').addEventListener('click', async () => {
  const b = $('draftj');
  b.disabled = true;
  flash($('jmsg'), 'Reading your recent sessions… this can take up to a minute.');
  try {
    const r = await api('/api/journal/draft', {});
    if (r.entries?.length) {
      const mine = $('jt').value.trim();
      $('jt').value = r.entries.map((e) => `${e.day} · ${e.text}`).join('\n\n') + (mine ? '\n\n' + mine : '');
      setDrafts(r.entries);
      growJournal();
      $('jt').focus();
      flash($('jmsg'), `${r.entries.length} draft ${r.entries.length === 1 ? 'entry' : 'entries'}, one per paragraph. Edit or delete any, then save.`);
    } else flash($('jmsg'), r.note || 'Nothing new to draft.');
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
let openPerson = null; // whose details are showing
let gopts = () => '';
const DIRNOTE = { upward: 'Senior to you: messages always need your OK', unknown: 'Place them in the org chart; until then messages need your OK', external: 'Outside the company' };
async function loadPeople() {
  const r = await api('/api/people');
  people = r.people; groupsList = r.groups; org = r.org;
  gopts = (sel) => groupsList.map((g) => `<option value="${esc(g.id)}"${g.id === sel ? ' selected' : ''}>${esc(g.label)}</option>`).join('');
  const todo = people.filter((p) => !p.verdict);
  const judged = people.filter((p) => p.verdict && p.guess);
  const score = judged.length ? Math.round(100 * judged.reduce((s, p) => s + (p.verdict === 'nailed' ? 1 : p.verdict === 'close' ? 0.5 : 0), 0) / judged.length) : null;
  const g = todo[0];
  $('game').innerHTML = g ? `<div class="game"><span class="q">How well does Relay know your people? Card ${judged.length + 1} of ${judged.length + todo.length}${score !== null ? ` · <span class="score">${score}% so far</span>` : ''}</span>
      <span class="who">${esc(g.name)}</span>
      <span>${esc(g.role ?? 'Role?')}${g.relationship ? ' · ' + esc(g.relationship) : ''}</span>
      <span>Trust group: <b>${esc(g.group_label)}</b>${g.style ? ' · ' + esc(g.style) : ''}</span>
      ${g.evidence ? `<span class="ev">“${esc(g.evidence)}”</span>` : ''}
      ${gameEdit ? `<form data-pid="${g.id}" data-verdict="${gameEdit}"><input name="role" value="${esc(g.role ?? '')}" placeholder="Title"><input name="department" value="${esc(g.department ?? '')}" placeholder="Department"><input name="relationship" value="${esc(g.relationship ?? '')}" placeholder="Relationship to you"><select name="trust_group">${gopts(g.trust_group)}</select><input name="style" value="${esc(g.style ?? '')}" placeholder="Communication style"><div class="acts"><button class="btn" type="submit">Save card</button></div></form>`
        : `<div class="acts"><button class="btn" data-v="nailed" data-pid="${g.id}">Nailed it</button><button class="btn ghost" data-v="close" data-pid="${g.id}">Close</button><button class="btn ghost" data-v="not" data-pid="${g.id}">Not quite</button></div>`}
    </div>` : score !== null && judged.length ? `<p class="muted" style="margin:0">Setup done: Relay knew your people <span class="score">${score}%</span>. Trust groups now set what it may draft for each.</p>` : '';
  if (!g && !people.some((p) => p.verdict)) $('game').innerHTML = '<p class="muted" style="margin:0">No people yet. Click Guess from sessions and Relay finds them in your sessions; confirm each card in about two minutes. Or add people to the lists below.</p>';
  renderOrg(!g);
}

// ---------- mail -> tasks ----------
async function loadMail() {
  const m = await api('/api/mail');
  const bar = $('mailbar');
  bar.hidden = !m.enabled;
  if (!m.enabled) return;
  const when = m.checked ? new Date(m.checked).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : 'not yet';
  bar.innerHTML = `<span>✉ Mail from people above you${m.clients.length ? ' and ' + m.clients.length + ' client' + (m.clients.length > 1 ? 's' : '') : ''} becomes a task. Checked ${esc(when)}.</span>`
    + `<button type="button" class="btn ghost sm" id="mailcheck">Check mail</button>`
    + (m.error ? `<span class="err">${esc(m.error)}</span>` : '')
    + (m.muted.length ? `<details><summary>${m.muted.length} sender${m.muted.length > 1 ? 's' : ''} marked not a priority</summary>${m.muted.map((x) => `<span class="mute">${esc(x.label || x.key)} <button type="button" data-unmute="${esc(x.key)}">Undo</button></span>`).join('')}</details>` : '');
}
$('mailbar').addEventListener('click', async (ev) => {
  if (ev.target.id === 'mailcheck') {
    ev.target.disabled = true; ev.target.textContent = 'Checking…';
    try { const r = await api('/api/mail/check', {}); ev.target.textContent = r.added ? `${r.added} new task${r.added > 1 ? 's' : ''}` : 'Nothing new'; }
    catch (e) { /* shown in the bar */ }
    await loadMail(); return loadToday();
  }
  const u = ev.target.closest('[data-unmute]');
  if (u) { await api('/api/mail/unmute', { key: u.dataset.unmute }); loadMail(); }
});

// ---------- org chart: one list per department plus Outside; order is the reporting sequence ----------
let extraDepts = []; // new, still-empty departments you added
function orgLists() {
  const shown = new Set([org.me.id, ...people.filter((p) => p.verdict).map((p) => p.id)]);
  const lists = org.lists.map((l) => ({ department: l.department, outside: l.outside, ids: l.people.filter((id) => shown.has(id)) })).filter((l) => l.ids.length);
  for (const d of extraDepts) if (!lists.some((l) => l.department === d)) lists.splice(lists.findIndex((l) => l.outside) >>> 0, 0, { department: d, outside: false, ids: [] });
  if (!lists.some((l) => l.outside)) lists.push({ department: null, outside: true, ids: [] });
  return lists;
}
async function saveOrg(lists, focusId) {
  try { await api('/api/org/arrange', { lists }); } catch (e) { $('omsg').textContent = e.message; return; }
  extraDepts = extraDepts.filter((d) => !lists.some((l) => l.department === d && l.ids.length));
  orgEdit = true; await loadPeople();
  if (focusId != null) document.querySelector(`.orow[data-id="${focusId}"]`)?.focus();
}
/** A person's details, shown under their name when you click it. */
function personDetail(p) {
  if (!p || p.isMe) return '';
  const bits = [
    `<span class="w">${esc([p.role, p.relationship].filter(Boolean).join(' · ') || 'No title yet')}</span>`,
    p.style ? `<span class="w">Style: ${esc(p.style)}</span>` : '',
    p.open?.length ? `<span>Open: ${p.open.map(esc).join(' · ')}</span>` : '',
    p.owes?.length ? `<span>Owes from meetings: ${p.owes.map(esc).join(' · ')}</span>` : '',
    p.led?.length ? `<span class="w">Led: ${p.led.map((m) => `${esc(m.subject)} (${esc(shortDate(m.start))})`).join(' · ')}</span>` : '',
    p.drafts ? `<span class="w">${p.drafts} draft${p.drafts > 1 ? 's' : ''} in Approvals</span>` : '',
    DIRNOTE[p.direction] ? `<span class="w">${DIRNOTE[p.direction]}</span>` : '',
    p.suggested_group ? `<button type="button" class="sg" data-sg="${p.id}" data-g="${esc(p.suggested_group)}">Set trust group to ${esc(p.suggested_label)}?</button>` : '',
    `<div class="lk"><label>Trust group <select data-tg="${p.id}" aria-label="Trust group for ${esc(p.name)}">${gopts(p.trust_group)}</select></label>`
      + `<button type="button" data-trust="${p.id}" data-on="${p.trusted ? 0 : 1}">${p.trusted ? 'Unflag trusted' : 'Flag as trusted'}</button>`
      + `<button type="button" data-ask="${esc(p.name)}">Ask about ${esc(p.name.split(' ')[0])}</button>`
      + `<button type="button" data-pdel="${p.id}">Remove</button></div>`,
  ];
  return `<div class="pdet">${bits.join('')}</div>`;
}
const nameBtn = (p) => `<button type="button" class="pn" data-person="${p.id}" aria-expanded="${openPerson === p.id}">${p.trusted ? '★ ' : ''}${esc(p.isMe ? p.name + ' (me)' : p.name)}</button>`;

function renderOrg(gameDone) {
  const cards = people.filter((p) => p.verdict);
  const sec = $('org');
  sec.hidden = false;
  const company = T?.company || 'the company';
  const editing = orgEdit || !org.confirmed;
  const byId = new Map([[org.me.id, { ...org.me, isMe: true }], ...cards.map((p) => [p.id, p])]);
  $('oh').textContent = 'People';
  $('osub').textContent = org.confirmed && !editing ? `Org chart confirmed ${shortDate(org.confirmed)}. Click a name for details.` : !gameDone ? 'Finish the People cards to bring in everyone Relay found, or add people here. Drag to order, then confirm.' : 'Drag people into the right department and order, add anyone missing, then confirm.';
  $('oacts').innerHTML = '<button class="btn ghost sm" type="button" id="seedp">Guess from sessions</button>'
    + (editing ? '<button class="btn sm" type="button" id="oconfirm">Looks right, confirm</button>' : '<button class="btn ghost sm" type="button" id="oedit">Modify org chart</button>');
  const lists = orgLists();
  sec.classList.toggle('collapsed', !editing);
  window.__orgState = lists;
  if (!editing) {
    // Confirmed: just the Executive group, in org order, and a row to add someone.
    const order = lists.flatMap((l) => l.ids);
    const execs = cards.filter((p) => p.trust_group === 'executive').sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    const mine = Math.max(0, lists.findIndex((l) => l.ids.includes(org.me.id)));
    $('orgtree').innerHTML = `<div class="osum"><span class="lbl">Executive</span>`
      + (execs.map((p) => `<span class="ex">${nameBtn(p)}${p.role ? `<span class="t">${esc(p.role)}</span>` : ''}</span>`).join('') || '<span class="muted">No one in the Executive group yet. Click Modify org chart, then a name, to set it.</span>')
      + `</div>${execs.some((p) => p.id === openPerson) ? personDetail(byId.get(openPerson)) : ''}<form class="oquick" id="oquick"><input name="n" placeholder="Add a person" aria-label="Name of the person to add" autocomplete="off">`
      + `<select name="li" aria-label="Which list">${lists.map((l, i) => `<option value="${i}"${i === mine ? ' selected' : ''}>${l.outside ? `Outside ${esc(company)}` : esc(l.department ?? 'No department')}</option>`).join('')}</select>`
      + `<button class="btn ghost sm" type="submit">Add</button></form><div class="omsg" id="omsg" role="status"></div>`;
    return;
  }
  const row = (id) => {
    const p = byId.get(id);
    const name = p.isMe ? `${esc(p.name)} (me)` : esc(p.name);
    void name;
    return `<li class="orow${p.isMe ? ' me' : ''}" draggable="true" tabindex="0" data-id="${id}" aria-label="${esc(p.name)}. Alt+Up or Down to reorder, Alt+Left or Right to change list.">`
      + `<span class="grip" aria-hidden="true">☰</span>${nameBtn(p)}<input class="t" data-od="role" data-id="${id}" value="${esc(p.role ?? '')}" placeholder="Title (optional)" aria-label="Title for ${esc(p.name)}"></li>`
      + (openPerson === id ? `<li class="pdet-row">${personDetail(p)}</li>` : '');
  };
  $('orgtree').innerHTML = '<div class="depts">' + lists.map((l, li) => {
    const title = l.outside ? `Outside ${esc(company)}` : l.department ? esc(l.department) : 'No department yet';
    const head = editing && !l.outside
      ? `<input class="dname" data-li="${li}" value="${esc(l.department ?? '')}" placeholder="Name this department" aria-label="Department name">`
      : `<h3>${title}</h3>`;
    return `<section class="dept${l.outside ? ' ext' : ''}" data-li="${li}">${head}<ol>${l.ids.map(row).join('')}</ol>`
      + (editing && !l.ids.length ? '<p class="drop">Drag people here</p>' : '')
      + (editing ? `<form class="oadd" data-li="${li}"><input name="n" placeholder="+ Add a name" aria-label="Add a person to ${l.outside ? 'Outside' : esc(l.department ?? 'this list')}" autocomplete="off"></form>` : '')
      + '</section>';
  }).join('')
    + (editing ? '<form class="dept add" id="adddept"><input name="d" placeholder="Add a department" aria-label="New department name"><button class="btn ghost sm">Add</button></form>' : '')
    + '</div><div class="omsg" id="omsg" role="status"></div>';
  window.__orgState = lists;
}
const orgAt = (el) => { const li = Number(el.closest('.dept').dataset.li); return { lists: structuredClone(window.__orgState), li }; };
function moveIn(lists, id, toLi, toIdx) {
  for (const l of lists) { const i = l.ids.indexOf(id); if (i >= 0) { l.ids.splice(i, 1); if (l === lists[toLi] && toIdx > i) toIdx--; } }
  lists[toLi].ids.splice(Math.max(0, Math.min(toIdx, lists[toLi].ids.length)), 0, id);
  return lists;
}
let dragId = null;
$('org').addEventListener('dragstart', (ev) => { const r = ev.target.closest('.orow[data-id]'); if (!r) return; dragId = Number(r.dataset.id); r.classList.add('drag'); ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', r.dataset.id); });
$('org').addEventListener('dragend', () => { dragId = null; document.querySelectorAll('.orow.drag,.dept.over').forEach((x) => x.classList.remove('drag', 'over')); });
$('org').addEventListener('dragover', (ev) => { const d = ev.target.closest('.dept[data-li]'); if (!d || dragId == null) return; ev.preventDefault(); document.querySelectorAll('.dept.over').forEach((x) => x !== d && x.classList.remove('over')); d.classList.add('over'); });
$('org').addEventListener('drop', (ev) => {
  const d = ev.target.closest('.dept[data-li]'); if (!d || dragId == null) return;
  ev.preventDefault();
  const { lists, li } = orgAt(d);
  // Drop above the row under the pointer's upper half, else below it; empty space = end of list.
  const rows = [...d.querySelectorAll('.orow[data-id]')];
  let idx = rows.findIndex((r) => ev.clientY < r.getBoundingClientRect().top + r.offsetHeight / 2);
  if (idx < 0) idx = rows.length;
  const id = dragId; dragId = null;
  if (id === org.me.id && lists[li].outside) { $('omsg').textContent = 'You stay inside the company.'; return; }
  saveOrg(moveIn(lists, id, li, idx), id);
});
$('org').addEventListener('keydown', (ev) => {
  const r = ev.target.closest('.orow[data-id]');
  if (!r || !ev.altKey || !/^Arrow(Up|Down|Left|Right)$/.test(ev.key)) return;
  ev.preventDefault();
  const id = Number(r.dataset.id), { lists, li } = orgAt(r);
  const i = lists[li].ids.indexOf(id);
  if (ev.key === 'ArrowUp' && i > 0) saveOrg(moveIn(lists, id, li, i - 1), id);
  else if (ev.key === 'ArrowDown' && i < lists[li].ids.length - 1) saveOrg(moveIn(lists, id, li, i + 2), id);
  else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
    const to = li + (ev.key === 'ArrowLeft' ? -1 : 1);
    if (to < 0 || to >= lists.length || (id === org.me.id && lists[to].outside)) return;
    saveOrg(moveIn(lists, id, to, lists[to].ids.length), id);
  }
});
$('org').addEventListener('change', async (ev) => {
  const d = ev.target.closest('[data-od]');
  const dn = ev.target.closest('.dname');
  const tg = ev.target.closest('[data-tg]');
  try {
    if (tg) { await api('/api/people', { id: Number(tg.dataset.tg), trust_group: tg.value }); return loadPeople(); }
    if (d) { await api('/api/org/details', { id: Number(d.dataset.id), role: d.value }); orgEdit = true; return loadPeople(); }
    if (dn) {
      const { lists, li } = orgAt(dn);
      const name = dn.value.trim() || null;
      extraDepts = extraDepts.map((x) => (x === lists[li].department ? name : x)).filter(Boolean);
      lists[li].department = name;
      return saveOrg(lists);
    }
  } catch (e) { await loadPeople(); $('omsg').textContent = e.message; }
});
$('org').addEventListener('submit', async (ev) => {
  const add = ev.target.closest('.oadd');
  if (add) {
    // Add someone straight into this list, at the bottom; drag them into place after.
    ev.preventDefault();
    const name = add.n.value.trim();
    if (!name) return;
    const { lists, li } = orgAt(add);
    let r;
    try { r = await api('/api/people', { name }); } catch (e) { $('omsg').textContent = e.message; return; }
    await loadPeople();
    lists[li].ids.push(r.id);
    await saveOrg(lists);
    document.querySelector(`.dept[data-li="${li}"] .oadd input`)?.focus();
    return;
  }
  if (ev.target.id === 'oquick') {
    // Added at the bottom of the chosen list; the chart stays confirmed.
    ev.preventDefault();
    const f = ev.target, name = f.n.value.trim();
    if (!name) return;
    const lists = structuredClone(window.__orgState), li = Number(f.li.value);
    let r;
    try { r = await api('/api/people', { name }); lists[li].ids.push(r.id); await api('/api/org/arrange', { lists, keep_confirmed: true }); }
    catch (e) { $('omsg').textContent = e.message; return; }
    await loadPeople();
    $('omsg').textContent = `Added ${name} at the bottom of ${lists[li].outside ? 'Outside' : lists[li].department ?? 'the list'}. Use Modify org chart to move them up.`;
    return;
  }
  if (ev.target.id !== 'adddept') return;
  ev.preventDefault();
  const name = ev.target.d.value.trim();
  if (name && !extraDepts.includes(name)) extraDepts.push(name);
  renderOrg(true);
});
$('org').addEventListener('click', async (ev) => {
  const t = ev.target;
  if (t.id === 'oedit') { orgEdit = true; return loadPeople(); }
  if (t.id === 'oconfirm') { await api('/api/org/confirm', {}); orgEdit = false; extraDepts = []; return loadPeople(); }
  if (t.id === 'seedp') {
    t.disabled = true; flash($('pmsg'), 'Reading your sessions for the people in them… this can take up to a minute.');
    try {
      const r = await api('/api/people/seed', {});
      flash($('pmsg'), r.added ? `${r.added} new ${r.added === 1 ? 'card' : 'cards'} to confirm below.` : 'No new people found in your job-relevant sessions.');
      await loadPeople();
    } catch (e) { flash($('pmsg'), 'Could not read sessions: ' + e.message); }
    t.disabled = false;
    return;
  }
  const pn = t.closest('[data-person]');
  if (pn) { const id = Number(pn.dataset.person); openPerson = openPerson === id || id === org.me.id ? null : id; return renderOrg(!people.some((p) => !p.verdict)); }
  const sg = t.closest('[data-sg]');
  if (sg) { await api('/api/people', { id: Number(sg.dataset.sg), trust_group: sg.dataset.g }); return loadPeople(); }
  const tr = t.closest('[data-trust]');
  if (tr) { await api('/api/people', { id: Number(tr.dataset.trust), trusted: tr.dataset.on === '1' }); return loadPeople(); }
  const d = t.closest('[data-pdel]');
  if (d) { if (!confirm('Remove this person?')) return; await api('/api/people/delete', { id: Number(d.dataset.pdel) }); openPerson = null; return loadPeople(); }
  const a = t.closest('[data-ask]');
  if (a) { setThread(null); openDrawer(); $('cp').value = `About ${a.dataset.ask}: `; $('cp').focus(); }
});
// The setup game: confirm or fix each guessed card.
$('game').addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-v]');
  if (!b) return;
  if (b.dataset.v === 'nailed') { await api('/api/people', { id: Number(b.dataset.pid), verdict: 'nailed' }); gameEdit = false; return loadPeople(); }
  gameEdit = b.dataset.v; loadPeople();
});
$('game').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  const id = Number(ev.target.dataset.pid);
  await api('/api/people', { id, verdict: ev.target.dataset.verdict, role: f.get('role'), relationship: f.get('relationship'), trust_group: f.get('trust_group'), style: f.get('style') });
  if (f.get('department') !== null) await api('/api/org/details', { id, department: f.get('department') });
  gameEdit = false; loadPeople();
});

// ---------- Ask Relay drawer ----------
function openDrawer() { $('console').hidden = false; $('fab').setAttribute('aria-expanded', 'true'); $('cp').focus(); }
function closeDrawer() { $('console').hidden = true; $('fab').setAttribute('aria-expanded', 'false'); $('fab').focus(); }
$('fab').addEventListener('click', () => ($('console').hidden ? openDrawer() : closeDrawer()));
$('askbar').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const q = $('aq').value.trim();
  if (!q) return openDrawer();
  $('aq').value = '';
  openDrawer();
  $('cp').value = q;
  send();
});
$('dclose').addEventListener('click', closeDrawer);
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !$('console').hidden) closeDrawer(); });

// ---------- console ----------
let threadId = null;
let ctrl = null;
function setThread(id, title, keepLog = false) {
  threadId = id;
  const n = sessions.filter((x) => x.included).length;
  $('thread').textContent = id ? `Continuing: ${title ?? id}` : `New thread · remembers your ${n} job-relevant sessions`;
  if (!id && !keepLog) $('clog').innerHTML = '';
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
        else if (e.type === 'done' && !e.ok && e.error !== 'error_during_execution') addMsg('err', 'Stopped: ' + (e.error || 'unknown error'));
        else if (e.type === 'error') {
          if (/No conversation found/.test(e.error)) { addMsg('err', "Couldn't reopen that session: Claude Code no longer has it (moved or deleted). Starting a new thread; your question can still name it."); setThread(null, null, true); }
          else addMsg('err', e.error);
        }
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
  await Promise.all([loadSessions(), loadIdeas(), loadJournal(), loadApprovals(), loadPeople(), loadMail(), loadCai()]);
  await loadMeetings();
}
refreshAll().catch((e) => { $('headline').textContent = 'Relay server not reachable.'; console.error(e); });
let lastDay = new Date().toDateString();
setInterval(() => {
  const d = new Date().toDateString();
  if (d !== lastDay) { lastDay = d; refreshAll(); } else { loadToday(); loadApprovals(); loadMail(); loadMeetings(); }
}, 5 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAll(); });

// ---------- phone pairing ----------
async function renderPhone() {
  const st = await api('/api/phone');
  const body = $('phbody');
  if (!st.enabled || !st.listening) {
    const lan = st.allow === 'lan';
    body.innerHTML = `<p>Phone access is off. To turn it on:</p><ol>
      ${lan ? '<li>Put your phone on the same Wi-Fi as this PC.</li>' : '<li>Install Tailscale on this PC and on your phone, and sign both in to the same account.</li>'}
      <li>In <code>config/relay.yaml</code>, set <code>phone:</code> <code>enabled: true</code>.</li>
      <li>Restart Relay (close the Relay window, then run Start Relay.cmd). If Windows asks whether Node.js may use networks, allow it.</li></ol>
      <p class="muted">${st.enabled ? 'It is on in relay.yaml, but Relay was started before that. Restart Relay.' : lan ? 'Only paired phones on the same network can open Relay. Nothing is put on the public internet.' : 'Only paired phones on your Tailscale network can open Relay. Nothing is put on the public internet.'}</p>`;
    return;
  }
  const left = st.code ? Math.max(1, Math.round((st.code.expires - Date.now()) / 60000)) : 0;
  body.innerHTML = `
    ${st.urls.length ? `<p>On your phone, open:</p>${st.urls.map((u) => `<code>${esc(u.url)}</code> <span class="muted">(${esc(u.adapter ?? (u.tailscale ? 'Tailscale' : 'network'))}${u.kind === 'virtual' ? ': a VPN or virtual card, the phone probably can\'t reach this one' : ''})</span>`).join('<br>')}${st.allow === 'lan' ? '<p class="muted">The phone must be on the same Wi-Fi as this PC. If the page won\'t load, see "Phone won\'t connect" in the README.</p>' : ''}`
      : st.allow === 'lan' ? '<p>This PC has no Wi-Fi or network address right now. Is it connected?</p>' : '<p>No Tailscale address found on this PC. Is Tailscale running and signed in?</p>'}
    ${st.code ? `<p>${st.urls.length ? "Then type" : "Type"} this code on the phone. It works once, for ${left} more minute${left === 1 ? '' : 's'}.</p><div class="code" aria-label="Pairing code">${esc(st.code.code)}</div>`
      : '<p>Then pair it with a one-time code.</p>'}
    <div class="crow"><button type="button" class="btn" id="phcode">${st.code ? 'New code' : 'Show a pairing code'}</button>
      ${st.phones.length ? `<button type="button" class="btn ghost" id="phforget">Sign out all phones</button>` : ''}</div>
    <p class="muted">${st.phones.length ? `${st.phones.length} phone${st.phones.length === 1 ? '' : 's'} paired${st.phones.map((p) => p.last_seen ? ` · last used ${shortDate(p.last_seen)}` : '').join('')}.` : 'No phones paired yet.'} On the phone, Share › Add to Home Screen makes Relay an app.</p>`;
  $('phcode').onclick = async () => { await api('/api/phone/code', {}); renderPhone(); };
  if ($('phforget')) $('phforget').onclick = async () => { if (confirm('Sign out every paired phone?')) { await api('/api/phone/forget', {}); renderPhone(); } };
}
$('phoneb').addEventListener('click', async () => { $('phoned').showModal(); await renderPhone(); });
$('phclose').addEventListener('click', () => $('phoned').close());

// ---------- meetings: calendar + Otter transcript -> summary, primary speaker, action items ----------
let M = { status: { enabled: false }, meetings: [] };
const whoOpts = (sel, none) => `<option value=""${sel == null ? ' selected' : ''}>${none}</option><option value="me"${sel === 'me' ? ' selected' : ''}>You</option>`
  + people.filter((p) => !p.isMe).slice().sort((a, b) => a.name.localeCompare(b.name)).map((p) => `<option value="${p.id}"${sel === p.id ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
const meetTime = (m) => {
  const s = new Date(m.start), e = new Date(m.end);
  const t = (d) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return `${s.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} · ${t(s)}–${t(e)}`;
};
function meetingCard(m) {
  const body = m.status === 'ready' ? `<p class="msum">${esc(m.summary || 'Otter had no summary for this one.')}</p>`
    : m.status === 'waiting' ? `<p class="muted mwait">Waiting for the Otter transcript…${m.reason ? ' (' + esc(m.reason) + ')' : ''}</p>`
    : `<p class="muted mwait">No Otter transcript found${m.reason ? ': ' + esc(m.reason) : ''}. <button type="button" class="lnk" data-mretry="${esc(m.id)}">Look again</button></p>`;
  const otter = m.otter_speaker && m.speaker_name !== m.otter_speaker ? `<span class="muted">Otter: ${esc(m.otter_speaker)}</span>` : '';
  const items = m.items.length ? `<ul class="mitems">${m.items.map((i) => `<li${i.done ? ' class="done"' : ''}>
      <input type="checkbox" data-mdone="${i.id}"${i.done ? ' checked' : ''} aria-label="Done: ${esc(i.text)}">
      <span class="t">${esc(i.text)}</span>
      <select data-mown="${i.id}" aria-label="Owner of: ${esc(i.text)}">${whoOpts(i.owner, i.owner_name && i.owner !== 'me' && i.owner == null ? 'Owner: ' + i.owner_name + ' (no card)' : 'No owner')}</select></li>`).join('')}</ul>`
    : m.status === 'ready' ? '<p class="muted" style="margin:0">No action items.</p>' : '';
  return `<article class="meet">
    <div class="m"><span class="chip" style="background:${col(m.project)};color:#fff">${esc(m.project)}</span><span class="when">${esc(meetTime(m))}</span>${m.source === 'otter' ? '<span class="tag" title="From Otter; not on your Outlook calendar">Not on calendar</span>' : ''}<button type="button" class="x" data-mhide="${esc(m.id)}" aria-label="Hide ${esc(m.subject)}" title="Hide this meeting">×</button></div>
    <h3>${esc(m.subject)}</h3>
    ${body}
    <div class="mspk"><label>Primary speaker <select data-mspk="${esc(m.id)}">${whoOpts(m.speaker, 'Not set')}</select></label>${otter}</div>
    ${items}
  </article>`;
}
async function loadMeetings() {
  M = await api('/api/meetings');
  const st = M.status;
  $('mcheck').hidden = !st.enabled;
  if (!st.enabled) {
    $('mstat').textContent = '';
    $('meetings').innerHTML = '<p class="muted" style="margin:0">Meetings are off. Set enabled: true in config/meetings.yaml: each meeting from your Outlook calendar then gets a card with a two-sentence summary from its Otter transcript, its primary speaker, and who owns each action item.</p>';
    return;
  }
  const when = st.checked ? new Date(st.checked).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : 'not yet';
  $('mstat').textContent = `${st.busy ? 'Checking…' : 'Checked ' + when}${st.waiting ? ` · ${st.waiting} waiting for Otter` : ''}`;
  const nw = M.not_work ?? [];
  const skipped = nw.length ? `<details class="mnw"><summary>${nw.length} Otter ${nw.length === 1 ? 'recording' : 'recordings'} not on your calendar looked personal</summary><ul>${nw.map((r) => `<li>
      <b>${esc(r.title)}</b> · ${esc(meetTime(r))}${r.gist ? `<br>${esc(r.gist)}` : ''}
      <br><button type="button" class="lnk" data-madd="${esc(r.otter_id)}">Add as work</button></li>`).join('')}</ul></details>` : '';
  $('meetings').innerHTML = (st.error ? `<p class="err">${esc(st.error)}</p>` : '')
    + (M.meetings.length ? M.meetings.map(meetingCard).join('') : '<p class="muted" style="margin:0">No meetings yet. They show up here after they end.</p>')
    + skipped;
}
$('mcheck').addEventListener('click', async (ev) => {
  const b = ev.currentTarget;
  b.disabled = true; b.textContent = 'Checking…';
  try {
    const r = await api('/api/meetings/check', {});
    const added = r.added + (r.otter?.added ?? 0);
    b.textContent = added || r.summarised ? `${added} new, ${r.summarised} summarised` : 'Nothing new';
  }
  catch { b.textContent = 'Check meetings'; }
  b.disabled = false;
  setTimeout(() => { b.textContent = 'Check meetings'; }, 6000);
  await loadMeetings(); loadToday(); loadPeople(); loadJournal();
});
$('meetings').addEventListener('change', async (ev) => {
  const el = ev.target;
  if (el.dataset.mspk) { await api('/api/meetings/speaker', { id: el.dataset.mspk, who: el.value || null }); await loadMeetings(); return loadPeople(); }
  if (el.dataset.mown) { await api('/api/meetings/item-owner', { id: Number(el.dataset.mown), who: el.value || null }); await loadMeetings(); loadToday(); return loadPeople(); }
  if (el.dataset.mdone) { await api('/api/meetings/item-done', { id: Number(el.dataset.mdone), done: el.checked }); await loadMeetings(); loadToday(); return loadPeople(); }
});
$('meetings').addEventListener('click', async (ev) => {
  const r = ev.target.closest('[data-mretry]');
  if (r) { await api('/api/meetings/retry', { id: r.dataset.mretry }); return loadMeetings(); }
  const a = ev.target.closest('[data-madd]');
  if (a) { a.disabled = true; await api('/api/meetings/add-otter', { otter_id: a.dataset.madd }); return loadMeetings(); }
  const h = ev.target.closest('[data-mhide]');
  if (h && confirm('Hide this meeting? Its action items stay where they are.')) { await api('/api/meetings/hide', { id: h.dataset.mhide }); loadMeetings(); }
});
