// Relay: local Today view + Claude Code console. Binds to localhost only, unless phone access
// is on (config/relay.yaml `phone:`): then paired phones on the same network (or Tailscale) may reach it too.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expandHome } from './lib/config.js';
import { createRelay } from './lib/relay.js';
import { groups } from './lib/permissions.js';
import { listSessions } from './lib/sessions.js';
import { buildMemory, writeMemory } from './lib/memory.js';
import { runClaude, consoleArgs, toClientEvent } from './lib/claude.js';
import { readMail } from './lib/mail.js';
import { readCalendar, otterArgs, otterPrompt, readOtterAnswer, otterListPrompt, readOtterList } from './lib/meetings.js';
import { importExport, loadImported, savePasted, loadPasted, rereadPasted } from './lib/claudeai.js';
import { detect, importOther, loadOther, savePastedOther, rereadPastedOther, PLATFORMS } from './lib/otherai.js';
import { phoneConfig, phoneView, peerAllowed, hostAllowed, isLoopback, addresses, createPairing, newToken, hashToken, parseCookies, COOKIE } from './lib/phone.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_DIR = process.env.RELAY_CONFIG_DIR ?? path.join(ROOT, 'config');
const DATA_DIR = process.env.RELAY_DATA_DIR ?? path.join(ROOT, 'data');
const CLAUDE_AI_DIR = path.join(DATA_DIR, 'claude-ai');
const OTHER_AI_DIR = path.join(DATA_DIR, 'other-ai'); // ChatGPT, Copilot, Gemini
const INTERNAL_DIR = path.join(DATA_DIR, 'internal'); // cwd for Relay's own background runs
const MEMORY_FILE = path.join(DATA_DIR, 'memory.md');
const MCP_FILE = path.join(DATA_DIR, 'mcp.json');
fs.mkdirSync(INTERNAL_DIR, { recursive: true });

const nowFn = () => (process.env.RELAY_NOW ? new Date(process.env.RELAY_NOW) : new Date());
const relay = createRelay({ configDir: CONFIG_DIR, dataDir: DATA_DIR, now: nowFn });
const { cfg, db } = relay;

// The console reaches Relay's store through this MCP server definition.
fs.writeFileSync(MCP_FILE, JSON.stringify({
  mcpServers: {
    relay: {
      command: process.execPath,
      args: ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'mcp.js')],
      env: { RELAY_CONFIG_DIR: CONFIG_DIR, RELAY_DATA_DIR: DATA_DIR, RELAY_ACTOR: 'Relay console' },
    },
  },
}, null, 2));

// ---------- view models ----------
/** Job-relevant (checked) sessions by default; all: true includes unchecked ones for the panel. */
function sessionsModel(c = cfg(), all = false) {
  return listSessions(c, {
    internalIds: db.internalRuns(),
    consoleIds: new Set(db.threads().map((t) => t.session_id)),
    internalDir: INTERNAL_DIR,
    flags: db.sessionFlags(),
    titles: db.sessionTitles(),
    projectOf: db.sessionProjects(),
    imported: [...loadImported(CLAUDE_AI_DIR).chats, ...loadOther(OTHER_AI_DIR).chats],
    all,
  });
}

function refreshMemory(c = cfg()) {
  const text = buildMemory({
    cfg: c, today: relay.today(c), journal: db.journal(40), sessions: sessionsModel(c), backlog: db.backlog(),
    people: relay.peopleView(), priorities: relay.weekPriorities(), approvals: db.actions(['pending', 'draft_only']),
    notes: [loadPasted(CLAUDE_AI_DIR).text, ...Object.values(loadOther(OTHER_AI_DIR).status).filter((x) => x.pasted_text).map((x) => `From ${x.name}:\n${x.pasted_text}`)].filter(Boolean).join('\n\n'), meetings: relay.meetingsView(),
  });
  writeMemory(MEMORY_FILE, text);
  return text;
}

const todayKey = () => {
  const n = nowFn();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
};

function ideasModel(c = cfg()) {
  const day = todayKey();
  const accepted = new Set(db.backlog().map((b) => b.idea_id));
  const pool = c.ideas.filter((i) => !accepted.has(i.id));
  const responses = db.ideaResponses(day);
  const todays = c.ideas.filter((i) => responses[i.id] === 'yes');
  if (!pool.length) return { day, ideas: todays.map((i) => ({ ...i, response: 'yes' })) };
  // Two a day, rotating by date; ideas you accepted today stay visible with their result.
  const di = Math.floor(Date.parse(day) / 864e5);
  const picks = [pool[di % pool.length], pool[(di + Math.ceil(pool.length / 2)) % pool.length]];
  const ideas = [...new Map([...todays, ...picks].map((i) => [i.id, i])).values()].slice(0, Math.max(2, todays.length));
  return { day, ideas: ideas.map((i) => ({ id: i.id, saw: i.saw, text: i.text, creates: i.creates ? Object.keys(i.creates)[0] : null, response: responses[i.id] ?? null })) };
}

// ---------- one-shot CLI calls (journal drafts, people guesses, routine parsing) ----------
async function askClaude(prompt, purpose) {
  const c = cfg();
  let result = null, sid = null;
  const run = runClaude({
    command: c.relay.claude?.command ?? 'claude',
    args: ['-p', '--output-format', 'stream-json', '--verbose', '--max-turns', '1',
      '--disallowedTools', 'Bash,Read,Write,Edit,Glob,Grep,WebFetch,WebSearch,NotebookEdit',
      ...(c.relay.claude?.model ? ['--model', c.relay.claude.model] : [])],
    input: prompt,
    cwd: INTERNAL_DIR,
    onEvent: (e) => {
      if (e.session_id && !sid) { sid = e.session_id; db.addInternalRun(sid, purpose); }
      if (e.type === 'result') result = e;
    },
  });
  const { code, stderr } = await run.promise;
  if (!result || result.is_error) throw new Error(result?.result || stderr.trim() || `claude exited with code ${code}`);
  return String(result.result);
}
const jsonIn = (text, open = '[') => {
  const m = text.match(open === '[' ? /\[[\s\S]*\]/ : /\{[\s\S]*\}/);
  if (!m) throw new Error('The reply was not JSON.');
  return JSON.parse(m[0]);
};
const rules = (c) => (c.relay.standing_rules ?? []).map((r) => 'Rule: ' + r);

async function draftJournal() {
  const c = cfg();
  const cutoff = new Date(nowFn().getTime() - (c.relay.journal?.draft_window_days ?? 14) * 864e5).toISOString();
  const seen = db.journalSources();
  const cands = sessionsModel(c)
    .filter((s) => s.prompts?.length && String(s.lastMoved) >= cutoff && !seen.has(s.id + '@' + s.lastMoved))
    .slice(0, c.relay.journal?.draft_max_sessions ?? 8);
  const days = c.relay.journal?.draft_window_days ?? 14;
  if (!cands.length) return { entries: [], note: `None of your job-relevant Claude Code sessions changed in the last ${days} days, or they are already in your journal. (Import your claude.ai chats to include those.)` };
  const brief = cands.map((s) => ({
    id: s.id, project: s.project, title: s.title, last_moved: String(s.lastMoved).slice(0, 10),
    asks: s.prompts.slice(0, 3).map((p) => p.slice(0, 400)).concat(s.prompts.length > 3 ? [s.prompts.at(-1).slice(0, 400)] : []),
    latest_answer: s.lastReply.slice(0, 1500),
  }));
  const out = jsonIn(await askClaude([
    "Write one journal entry per session below for an actuary's work journal.",
    'Each entry: 1-2 sentences stating the decision, position or next step the session reached. Start with the topic and a colon, e.g. "BI severity: ...".',
    'Use concrete action verbs, no business jargon. Do not invent numbers or decisions that are not in the material.',
    ...rules(c),
    'Reply with ONLY a JSON array: [{"id": "<session id>", "text": "<entry>"}].', '', JSON.stringify(brief, null, 1),
  ].join('\n'), 'journal-draft'));
  // Drafts come back for you to edit; nothing is saved until you click Save entry.
  const entries = [];
  for (const e of out) {
    const s = cands.find((x) => x.id === e.id);
    if (s && e.text) entries.push({ day: String(s.lastMoved).slice(0, 10), text: String(e.text).trim(), source: s.id + '@' + s.lastMoved });
  }
  return { entries, note: entries.length ? null : 'Claude found nothing worth an entry in your recent sessions.' };
}

/** Guess People cards from the sessions; you confirm each one in the setup game. */
async function seedPeople() {
  const c = cfg();
  const gs = groups(c.permissions);
  const known = new Set(db.people().map((p) => p.name.toLowerCase()));
  const brief = sessionsModel(c).slice(0, 60).map((s) => ({ project: s.project, title: s.title, asks: s.prompts.slice(0, 4).map((p) => p.slice(0, 300)), latest: s.lastReply.slice(0, 600) }));
  const out = jsonIn(await askClaude([
    `These are summaries of ${c.relay.owner ?? 'the user'}'s work sessions. ${c.relay.owner ?? 'The user'} is an actuary leading a pricing and analytics team at an insurer.`,
    `List the real people (not ${c.relay.owner ?? 'the user'}, not AI agents or software) named in them, up to 12, most important first.`,
    'For each, guess: role (job), relationship to the user (e.g. "executive sponsor of the severity work"), trust_group, communication style that would suit them, and the evidence (a short quote or paraphrase from the sessions).',
    'Also guess department (e.g. "Pricing & Analytics", "Product", "Claims"; null if unknown or outside the company); put their job title in role.',
    `Also guess reports_to: the name of their manager if the sessions suggest one, "me" if they report to ${c.relay.owner ?? 'the user'}, "external" if they work outside the company (regulator, reinsurer, vendor), or null if unknown. If someone is ${c.relay.owner ?? 'the user'}'s own manager, set my_manager: true on them.`,
    `trust_group must be one of: ${gs.map((g) => `${g.id} (${g.label})`).join(', ')}. Use unknown when unsure. Regulators and reinsurers must be regulator or reinsurer.`,
    'Reply with ONLY a JSON array: [{"name","role","department","relationship","trust_group","style","evidence","reports_to","my_manager"}].', '', JSON.stringify(brief),
  ].join('\n'), 'people-seed'));
  let added = 0;
  const fresh = [];
  for (const p of out) {
    if (!p?.name || known.has(String(p.name).toLowerCase())) continue;
    const tg = gs.some((g) => g.id === p.trust_group) ? p.trust_group : 'unknown';
    const guess = { role: p.role ?? null, relationship: p.relationship ?? null, trust_group: tg, style: p.style ?? null, reports_to: p.reports_to ?? null };
    const ext = p.reports_to === 'external' || ['regulator', 'reinsurer', 'vendor'].includes(tg);
    const id = db.addPerson({ name: p.name, ...guess, department: ext ? null : p.department ?? null, reports_to: null, external: ext, guess, evidence: p.evidence ?? null });
    if (id) { added++; fresh.push({ id, ...p }); }
  }
  // Second pass: reporting lines, once every guessed person has a row. Loops are skipped.
  const me = db.me();
  for (const p of fresh) {
    try {
      if (p.my_manager) relay.setReportsTo(me.id, p.id);
      if (p.reports_to === 'me') relay.setReportsTo(p.id, me.id);
      else if (p.reports_to && p.reports_to !== 'external') {
        const m = db.personByName(p.reports_to);
        if (m) relay.setReportsTo(p.id, m.id);
      }
    } catch { /* leave the line for you to set */ }
  }
  db.log({ actor: 'Relay', event: 'people guessed', detail: `${added} new cards from sessions` });
  return { added };
}

/** Turn "every quarter close, rerun the forecast" into a routine spec you confirm. */
async function parseRoutine(text) {
  const c = cfg();
  const spec = jsonIn(await askClaude([
    'Turn this request into a routine for a work planner. Reply with ONLY a JSON object with these keys:',
    'title (starts with a verb), type (one of: ' + (c.relay.task_types ?? []).join(', ') + '), project (one of: ' + c.projects.map((p) => p.name).join(', ') + '),',
    'cadence: "monthly" | "quarterly" | "weekly";',
    'for monthly/quarterly: start_day and end_day = business day of the month (1-23; quarterly runs in the month after quarter close: Jan, Apr, Jul, Oct);',
    'for weekly: weekday = Monday..Friday;',
    'lead = business days ahead it should surface (default 2);',
    'note = anything the cadence cannot express, else omit.',
    'If it needs a calendar (e.g. "before each meeting"), use the nearest cadence and say so in note.',
    ...rules(c), '', 'Request: ' + text,
  ].join('\n'), 'routine-parse'), '{');
  return spec;
}

// ---------- console streaming ----------
async function consoleTurn(req, res, body) {
  const c = cfg();
  const prompt = String(body.prompt ?? '').trim();
  if (!prompt) return json(res, 400, { error: 'Type a question first.' });
  refreshMemory(c);
  const resume = body.sessionId ? String(body.sessionId) : null;
  if (resume && !/^[0-9a-f-]{36}$/i.test(resume)) return json(res, 400, { error: 'Bad session id.' });
  // Resuming needs the session's own folder; new threads use console.cwd.
  let cwd = expandHome(c.relay.console?.cwd ?? '~');
  if (resume) {
    const t = db.threads().find((x) => x.session_id === resume);
    const want = t?.cwd ?? sessionsModel(c).find((x) => x.id === resume)?.cwd;
    if (want && fs.existsSync(want)) cwd = want;
  }
  if (!fs.existsSync(cwd)) return json(res, 400, { error: `Console folder not found: ${cwd}. Fix console.cwd in config/relay.yaml.` });
  // Edits (console.access files / files_and_web) are limited to one folder you name; never your whole home folder.
  let workFolder = null;
  if ((c.relay.console?.access ?? 'read_only') !== 'read_only') {
    workFolder = c.relay.console?.work_folder ? path.resolve(expandHome(c.relay.console.work_folder)) : null;
    if (!workFolder || !fs.existsSync(workFolder)) return json(res, 400, { error: 'Set console.work_folder in config/relay.yaml to the one folder Relay may edit, or set console.access to read_only.' });
    if (workFolder === path.resolve(expandHome('~')) || workFolder === path.parse(workFolder).root) return json(res, 400, { error: 'console.work_folder is your whole home folder or drive. Name your analysis folder instead.' });
  }

  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  const send = (o) => res.write(JSON.stringify(o) + '\n');
  let sid = resume;
  const run = runClaude({
    command: c.relay.claude?.command ?? 'claude',
    args: consoleArgs({ cfg: c, memoryFile: MEMORY_FILE, mcpConfigFile: MCP_FILE, resume, workFolder, extraDirs: fs.existsSync(CLAUDE_AI_DIR) ? [CLAUDE_AI_DIR] : [] }),
    input: prompt,
    cwd,
    onEvent: (e) => {
      if (e.type === 'system' && e.subtype === 'init' && e.session_id) {
        sid = e.session_id;
        db.touchThread({ sessionId: sid, title: prompt.slice(0, 90), cwd });
      }
      const ce = toClientEvent(e);
      if (ce) send(ce);
    },
  });
  res.on('close', () => { if (!res.writableEnded) run.kill(); });
  const { code, stderr } = await run.promise;
  if (sid) db.touchThread({ sessionId: sid, title: prompt.slice(0, 90), cwd });
  if (code !== 0) send({ type: 'error', error: stderr.trim().slice(-800) || `claude exited with code ${code}. Is the Claude Code CLI installed and logged in?` });
  res.end();
}

// ---------- http plumbing ----------
function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
const readBody = (req) => new Promise((resolve, reject) => {
  let s = '';
  req.on('data', (c) => { s += c; if (s.length > 5e6) req.destroy(); });
  req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
  req.on('error', reject);
});
const MIME = { '.webmanifest': 'application/manifest+json', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const PUBLIC = path.join(ROOT, 'public');

const sessionView = (s) => ({ id: s.id, source: s.source, project: s.project, title: s.title, auto_title: s.auto_title, line: s.line, lastMoved: s.lastMoved, resumable: s.resumable, url: s.url, cwd: s.cwd ?? null, auto: s.auto, included: s.included });
const ok = (res, extra = {}) => json(res, 200, { ok: true, ...extra });
// Every failure is logged in the Relay window and in data/relay.log, so it can be reported.
function logError(where, e) {
  const line = `[${new Date().toLocaleString()}] ${where}: ${e?.stack ?? e}`;
  console.error(line);
  try { fs.appendFileSync(path.join(DATA_DIR, 'relay.log'), line + '\n'); } catch { /* logging must never break a request */ }
}
const wrapErr = (fn) => async (req, res, b) => {
  try { await fn(req, res, b); } catch (e) { logError(`${req.method} ${req.url}`, e); if (!res.headersSent) json(res, 400, { error: e.message }); }
};

// ---------- mail -> tasks (read-only) ----------
let mailBusy = null;
let mailError = null;
async function checkMail() {
  const mc = cfg().mail ?? {};
  if (!mc.enabled) throw new Error('Mail is off. Set enabled: true in config/mail.yaml.');
  if (mailBusy) return mailBusy;
  mailBusy = (async () => {
    try {
      const r = await readMail(mc, ROOT);
      const out = relay.checkMail([].concat(r.messages ?? []), r.me ?? {});
      mailError = null;
      if (out.added || out.updated) refreshMemory();
      return out;
    } catch (e) { mailError = e.message; throw e; } finally { mailBusy = null; }
  })();
  return mailBusy;
}
function mailStatus() {
  const mc = cfg().mail ?? {};
  return { enabled: !!mc.enabled, source: mc.source ?? 'outlook', checked: relay.db.meta('mail_checked') || null, error: mailError,
    every: Number(mc.check_every_minutes ?? 10), clients: (mc.clients ?? []).map((c) => c.name), muted: relay.db.mailMutes() };
}
setInterval(() => {
  const mc = cfg().mail ?? {};
  const every = Number(mc.check_every_minutes ?? 10);
  if (!mc.enabled || !every) return;
  const last = Date.parse(relay.db.meta('mail_checked') || 0) || 0;
  if (Date.now() - last >= every * 60_000) checkMail().catch(() => {});
}, 60_000).unref();

// ---------- meetings: calendar titles, Otter transcripts (both read-only) ----------
let meetBusy = null;
let meetError = null;
/** Run Claude Code with only the Otter connector's tools; resolves its JSON answer (or null). */
async function otterAsk(input, purpose) {
  const c = cfg();
  let result = null, sid = null;
  const run = runClaude({
    command: c.relay.claude?.command ?? 'claude', args: otterArgs(c), cwd: INTERNAL_DIR, input,
    onEvent: (e) => {
      if (e.session_id && !sid) { sid = e.session_id; db.addInternalRun(sid, purpose); }
      if (e.type === 'result') result = e;
    },
  });
  const t = setTimeout(() => run.kill(), Number(c.meetings?.lookup_timeout_seconds ?? 240) * 1000);
  const { code, stderr } = await run.promise;
  clearTimeout(t);
  if (!result || result.is_error) throw new Error(result?.result || stderr.trim() || `claude exited with code ${code}`);
  try { return jsonIn(String(result.result), '{'); } catch { return null; }
}
/** Find and read one meeting's transcript. */
async function otterLookup(m) {
  const c = cfg();
  const ans = await otterAsk(otterPrompt({ ...m, attendees: JSON.parse(m.attendees || '[]') }, { owner: c.relay.owner ?? 'the user', myNames: relay.myNames(), rules: rules(c) }), 'otter-meeting')
    ?? { found: false, reason: 'Claude did not answer in the expected form.' };
  return readOtterAnswer(ans, { people: relay.peopleView(), myNames: relay.myNames() });
}
/** List the window's Otter recordings, to pick up work meetings that aren't on your calendar. */
async function otterSweep(mc) {
  const until = new Date();
  const since = new Date(until.getTime() - Number(mc.lookback_days ?? 2) * 864e5);
  const ans = await otterAsk(otterListPrompt({ since: since.toISOString(), until: until.toISOString(), owner: cfg().relay.owner ?? 'the user' }), 'otter-list');
  return readOtterList(ans, until.getTime());
}
async function checkMeetings({ force = false } = {}) {
  const mc = cfg().meetings ?? {};
  if (!mc.enabled) throw new Error('Meetings are off. Set enabled: true in config/meetings.yaml.');
  if (meetBusy) return meetBusy;
  meetBusy = (async () => {
    try {
      const r = await readCalendar(mc, ROOT);
      const out = relay.addMeetings(r.meetings, r.me ?? {});
      const prep = relay.prepMeetings(r.meetings);
      db.setMeta('meetings_checked', new Date().toISOString());
      // Otter recordings with no calendar entry: at most every unscheduled_every_minutes, or on a click.
      let otter = null;
      const every = Number(mc.unscheduled_every_minutes ?? 60);
      const swept = Date.parse(db.meta('otter_swept') || 0) || 0;
      if (mc.unscheduled !== false && (force || Date.now() - swept >= every * 60_000)) {
        otter = relay.addOtterRecordings(await otterSweep(mc), r.meetings);
        db.setMeta('otter_swept', new Date().toISOString());
      }
      // Then look for transcripts, newest meetings first, a few per check.
      let summarised = 0, tasks = 0, journal = 0;
      for (const m of db.waitingMeetings().slice(0, Number(mc.lookups_per_check ?? 3))) {
        const ans = await otterLookup(m);
        const res = relay.applyOtter(m.id, ans);
        if (res.found) { summarised++; tasks += res.tasks; journal += res.journal ? 1 : 0; }
      }
      meetError = null;
      if (out.added || summarised || otter?.added || prep.added) refreshMemory();
      return { ...out, prep, otter, summarised, tasks, journal };
    } catch (e) { meetError = e.message; throw e; } finally { meetBusy = null; }
  })();
  return meetBusy;
}
function meetingsStatus() {
  const mc = cfg().meetings ?? {};
  return { enabled: !!mc.enabled, checked: db.meta('meetings_checked') || null, error: meetError, busy: !!meetBusy,
    every: Number(mc.check_every_minutes ?? 15), waiting: db.waitingMeetings().length,
    unscheduled: mc.unscheduled !== false, swept: db.meta('otter_swept') || null };
}
setInterval(() => {
  const mc = cfg().meetings ?? {};
  const every = Number(mc.check_every_minutes ?? 15);
  if (!mc.enabled || !every) return;
  const last = Date.parse(db.meta('meetings_checked') || 0) || 0;
  if (Date.now() - last >= every * 60_000) checkMeetings().catch((e) => logError('meetings', e));
}, 60_000).unref();

/**
 * The files sent in one body: "RELAYFILES2", then for each file a 2-byte name length, the
 * name (UTF-8), an 8-byte length (little-endian) and its bytes. Anything else is one file sent as-is.
 */
function splitUpload(buf) {
  const MAGIC = 'RELAYFILES2';
  if (buf.toString('latin1', 0, MAGIC.length) !== MAGIC) return [buf];
  const out = [];
  for (let off = MAGIC.length; off < buf.length;) {
    const nl = buf.readUInt16LE(off);
    const name = buf.toString('utf8', off + 2, off + 2 + nl);
    const n = Number(buf.readBigUInt64LE(off + 2 + nl));
    const start = off + 10 + nl;
    out.push({ name, buf: buf.subarray(start, start + n) });
    off = start + n;
  }
  return out;
}

/** Import the claude.ai data export: the browser sends the file(s) as-is. */
async function importChats(req, res) {
  try {
    const parts = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 2e9) throw new Error('That file is over 2 GB.');
      parts.push(chunk);
    }
    if (!size) throw new Error('No file arrived.');
    const files = splitUpload(Buffer.concat(parts));
    // ChatGPT, Copilot or Gemini, told apart by what the export holds; otherwise claude.ai.
    const other = detect(files);
    if (other) {
      const r = importOther(other, OTHER_AI_DIR);
      const inc = sessionsModel(cfg()).filter((x) => x.id.startsWith(`ext-${r.platform}-`)).length;
      db.log({ actor: 'you', event: `${r.name} chats imported`, detail: `${r.count} chats · ${inc} job-relevant` });
      refreshMemory();
      return json(res, 200, { ok: true, app: r.name, count: r.count, included: inc, missing: [] });
    }
    const r = importExport(files, CLAUDE_AI_DIR);
    const inc = sessionsModel(cfg()).filter((x) => x.id.startsWith('cai-')).length;
    db.log({ actor: 'you', event: 'claude.ai chats imported', detail: `${r.count} chats · ${inc} job-relevant` });
    refreshMemory();
    json(res, 200, { ok: true, app: 'claude.ai', count: r.count, included: inc, missing: r.missing ?? [] });
  } catch (e) { logError('POST /api/claude-ai/import', e); json(res, 400, { error: e.message, links: e.links ?? [] }); }
}

/**
 * Saving a journal entry also notes the tasks you checked off since the last save, as one
 * journal entry ("Checked off: …"). It travels to Claude with the week's facts and feeds Ask Relay.
 * The first time, it looks back to the start of today. Returns how many it noted.
 */
/** Tasks checked off since the last journal save, as "title (project)". */
function checkedOffNames() {
  const since = db.meta('journal_done_through') ?? new Date(todayKey() + 'T00:00:00').toISOString();
  const done = db.doneSince(since);
  if (!done.length) return [];
  const routines = new Map(relay.allRoutines().map((r) => [r.id, r]));
  return done.map((d) => {
    if (d.kind === 'commitment') return `${d.title}${d.project && d.project !== 'Other' ? ` (${d.project})` : ''}`;
    const r = routines.get(d.id);
    return r ? `${r.title}${r.project ? ` (${r.project}, ${d.period})` : ''}` : null;
  }).filter(Boolean);
}

function noteCheckedOff() {
  const now = new Date().toISOString();
  const names = checkedOffNames();
  db.setMeta('journal_done_through', now);
  if (!names.length) return 0;
  db.addJournal({ day: todayKey(), text: `Checked off: ${names.join('; ')}.`, auto: true, source: 'done:' + now });
  return names.length;
}

// ---------- phone access ----------
const pairing = createPairing();
const phoneTokens = () => { try { return JSON.parse(db.meta('phone_tokens') ?? '[]'); } catch { return []; } };
const savePhoneTokens = (list) => db.setMeta('phone_tokens', JSON.stringify(list));
function phonePaired(req) {
  const t = parseCookies(req.headers.cookie)[COOKIE];
  if (!t) return null;
  const h = hashToken(t);
  return phoneTokens().find((x) => x.hash === h) ?? null;
}
const localOnly = (fn) => (req, res, b) => (req.relayLocal ? fn(req, res, b) : json(res, 403, { error: 'Manage phones from Relay on your PC.' }));
function phoneStatus() {
  const pc = phoneConfig(cfg().relay);
  const urls = addresses(pc.allow).map((a) => ({ url: `http://${a.address}:${port}/m`, tailscale: a.tailscale, adapter: a.adapter, kind: a.kind }))
    .concat(pc.hosts.map((h) => ({ url: `http://${h}:${port}/m`, tailscale: /\.ts\.net$/.test(h) })));
  return { enabled: pc.enabled, listening: listenHost !== '127.0.0.1', allow: pc.allow, urls, code: pairing.current(), phones: phoneTokens().map((p) => ({ label: p.label, paired_at: p.paired_at, last_seen: p.last_seen ?? null })) };
}

const routes = {
  'GET /api/phone': localOnly((req, res) => json(res, 200, phoneStatus())),
  'POST /api/phone/code': localOnly((req, res) => { if (!phoneConfig(cfg().relay).enabled) return json(res, 400, { error: 'Phone access is off. Set phone: enabled: true in config/relay.yaml and restart Relay.' }); pairing.issue(); json(res, 200, phoneStatus()); }),
  'POST /api/phone/forget': localOnly((req, res) => { savePhoneTokens([]); db.log({ actor: 'you', event: 'phones signed out' }); json(res, 200, phoneStatus()); }),
  'POST /api/phone/pair': (req, res, b) => {
    if (!pairing.check(b.code)) { db.log({ actor: 'phone', event: 'pairing refused', detail: normPeer(req) }); return json(res, 400, { error: 'That code is wrong or has expired. Show a new one on your PC: Phone › New code.' }); }
    const token = newToken();
    const label = String(req.headers['user-agent'] ?? 'Phone').replace(/\s+/g, ' ').slice(0, 120);
    savePhoneTokens([...phoneTokens(), { hash: hashToken(token), label, paired_at: new Date().toISOString() }].slice(-10));
    db.log({ actor: 'phone', event: 'phone paired', detail: label });
    res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`);
    ok(res);
  },
  'POST /api/phone/signout': (req, res) => {
    const p = phonePaired(req);
    if (p) savePhoneTokens(phoneTokens().filter((x) => x.hash !== p.hash));
    res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
    ok(res);
  },
  'GET /api/phone/view': (req, res) => json(res, 200, phoneView({ today: relay.today(), sessions: sessionsModel(cfg(), true), checkedOff: checkedOffNames() })),
  'GET /api/claude-ai': (req, res) => {
    const x = loadImported(CLAUDE_AI_DIR), p = loadPasted(CLAUDE_AI_DIR);
    json(res, 200, { imported: x.imported, count: x.chats.length, pasted: p.saved, pasted_text: p.text, pasted_chats: p.chats.length, others: loadOther(OTHER_AI_DIR).status });
  },
  // Text copied out of claude.ai, saved as a plain file. Replaces the last paste; empty clears it.
  'POST /api/claude-ai/paste': (req, res, body) => {
    const app = PLATFORMS[body.app] ? body.app : null; // ChatGPT, Copilot or Gemini; none = claude.ai
    const names = cfg().projects.map((p) => p.name);
    const r = app ? savePastedOther(app, body.text, OTHER_AI_DIR, names) : savePasted(body.text, CLAUDE_AI_DIR, names);
    db.log({ actor: 'you', event: `${app ? PLATFORMS[app].name : 'claude.ai'} notes pasted`, detail: `${r.chars} characters · ${r.chats} chats` });
    refreshMemory();
    json(res, 200, { ok: true, ...r });
  },
  'GET /api/mail': (req, res) => json(res, 200, mailStatus()),
  'GET /api/meetings': (req, res) => json(res, 200, { status: meetingsStatus(), meetings: relay.meetingsView(), not_work: relay.notWorkRecordings() }),
  'POST /api/meetings/check': async (req, res) => json(res, 200, { ...(await checkMeetings({ force: true })), status: meetingsStatus() }),
  'POST /api/meetings/add-otter': (req, res, b) => { const r = relay.addOtterAnyway(b.otter_id); refreshMemory(); ok(res, r); },
  'POST /api/meetings/speaker': (req, res, b) => { relay.setMeetingSpeaker(String(b.id), b.who ?? null); refreshMemory(); ok(res); },
  'POST /api/meetings/item-owner': (req, res, b) => { relay.setMeetingItemOwner(Number(b.id), b.who ?? null); refreshMemory(); ok(res); },
  'POST /api/meetings/item-done': (req, res, b) => { relay.setMeetingItemDone(Number(b.id), !!b.done); ok(res); },
  'POST /api/meetings/retry': (req, res, b) => { const m = db.meeting(String(b.id)); if (!m) throw new Error('No such meeting.'); db.updateMeeting(m.id, { status: 'waiting', reason: null }); ok(res); },
  'POST /api/meetings/hide': (req, res, b) => { db.updateMeeting(String(b.id), { hidden: 1 }); ok(res); },
  'POST /api/mail/check': async (req, res) => json(res, 200, { ...(await checkMail()), status: mailStatus() }),
  'POST /api/mail/not-priority': (req, res, b) => { relay.notPriority(String(b.id)); ok(res); },
  'POST /api/mail/unmute': (req, res, b) => { relay.db.unmuteMail(String(b.key)); ok(res); },
  'GET /api/today': (req, res) => json(res, 200, relay.today()),
  'GET /api/sessions': (req, res) => json(res, 200, sessionsModel(cfg(), true).map(sessionView)),
  'POST /api/sessions/title': (req, res, b) => {
    const s = sessionsModel(cfg(), true).find((x) => x.id === String(b.id));
    if (!s) throw new Error('No such session.');
    const t = String(b.title ?? '').trim().slice(0, 140);
    db.setSessionTitle(s.id, t && t !== s.auto_title ? t : null);
    ok(res);
  },
  // File a session under a project yourself (empty = let the keywords decide again).
  'POST /api/sessions/project': (req, res, b) => {
    const s = sessionsModel(cfg(), true).find((x) => x.id === String(b.id));
    if (!s) throw new Error('No such session.');
    const p = String(b.project ?? '');
    if (p && !cfg().projects.some((x) => x.name === p)) throw new Error('No such project.');
    db.setSessionProject(s.id, p || null);
    // Filing a session under a real project marks it job-relevant.
    if (p && p !== 'Other' && !s.included) db.setSessionFlag(s.id, true);
    db.log({ actor: 'you', event: 'session filed under a project', subject: s.title, detail: p || 'keywords decide' });
    refreshMemory();
    ok(res);
  },
  'POST /api/sessions/flag': (req, res, b) => {
    const s = sessionsModel(cfg(), true).find((x) => x.id === String(b.id));
    if (!s) throw new Error('No such session.');
    db.setSessionFlag(s.id, !!b.included);
    db.log({ actor: 'you', event: b.included ? 'session marked job-relevant' : 'session marked not relevant', subject: s.title });
    ok(res);
  },
  'GET /api/ideas': (req, res) => json(res, 200, ideasModel()),
  // Entries from before today that you copied into Claude's memory are marked hidden; the page
  // leaves them out (Ask Relay's memory still has them).
  'GET /api/journal': (req, res) => { const day = todayKey(); json(res, 200, db.journal().map((e) => ({ ...e, hidden: !!e.saved_at && e.day < day }))); },
  'POST /api/journal/saved': (req, res, b) => {
    const ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Number.isFinite);
    const n = db.markJournalSaved(ids);
    if (n) db.log({ actor: 'you', event: 'journal copied to Claude memory', detail: `${n} ${n === 1 ? 'entry' : 'entries'}` });
    ok(res, { marked: n });
  },
  'GET /api/people': (req, res) => json(res, 200, { people: relay.peopleView(), groups: groups(cfg().permissions), org: relay.orgView() }),
  'POST /api/org/arrange': (req, res, b) => { relay.arrangeOrg(b.lists, { keepConfirmed: !!b.keep_confirmed }); ok(res); },
  'POST /api/org/details': (req, res, b) => { relay.setOrgDetails(Number(b.id), b); ok(res); },
  'POST /api/org/confirm': (req, res) => { relay.confirmOrg(); ok(res); },
  'GET /api/approvals': (req, res) => json(res, 200, db.actions(['pending', 'draft_only', 'approved'])),
  'GET /api/log': (req, res) => json(res, 200, db.actionLog(200)),
  'GET /api/memory': (req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(refreshMemory()); },

  'POST /api/commitments': (req, res, b) => ok(res, { id: relay.addCommitment({ title: b.title, project: b.project, type: b.type, person: b.person || null }) }),
  'POST /api/commitments/move': (req, res, b) => ok(res, relay.moveTask(String(b.id), Number(b.dir))),
  'POST /api/projects': (req, res, b) => {
    const projects = relay.setProjects(b.projects);
    rereadPasted(CLAUDE_AI_DIR, projects.map((p) => p.name)); rereadPastedOther(OTHER_AI_DIR, projects.map((p) => p.name)); // headings named like a new project now count
    refreshMemory();
    ok(res, { projects });
  },
  'POST /api/commitments/delete': (req, res, b) => ok(res, { deleted: db.deleteCommitment(String(b.id)) }),
  'POST /api/done': (req, res, b) => {
    if (b.kind === 'routine') db.setRoutineDone(String(b.period), String(b.id), !!b.done);
    else db.setCommitmentDone(String(b.id), !!b.done);
    ok(res);
  },
  'POST /api/priorities': (req, res, b) => { relay.setPriorities(b.items); ok(res); },
  'POST /api/routines/parse': async (req, res, b) => {
    const text = String(b.text ?? '').trim();
    if (!text) return json(res, 400, { error: 'Describe the routine first.' });
    json(res, 200, { spec: await parseRoutine(text) });
  },
  'POST /api/routines': (req, res, b) => ok(res, { id: relay.addRoutine(b.spec ?? {}, 'plain language: ' + String(b.text ?? '').slice(0, 120)) }),
  'POST /api/routines/delete': (req, res, b) => {
    const id = String(b.id);
    const r = db.customRoutines().find((x) => x.id === id);
    if (!r) return json(res, 400, { error: 'Only routines you added in Relay can be deleted here; edit config/routines.yaml for the rest.' });
    db.deleteRoutine(id);
    db.log({ actor: 'you', event: 'routine deleted', subject: r.title });
    ok(res);
  },
  'POST /api/ideas': (req, res, b) => ok(res, relay.respondIdea(String(b.id), b.response, ideasModel().day)),
  'POST /api/journal': (req, res, b) => {
    // Drafted entries arrive one per paragraph, each tied to the session it came from.
    if (Array.isArray(b.entries)) {
      const list = b.entries.map((e) => ({ text: String(e.text ?? '').trim(), day: /^\d{4}-\d{2}-\d{2}$/.test(e.day ?? '') ? e.day : todayKey(), source: e.source ? String(e.source) : null })).filter((e) => e.text);
      if (!list.length) return json(res, 400, { error: 'Write something first.' });
      for (const e of list) db.addJournal({ ...e, auto: !!e.source });
      return ok(res, { added: list.length, checked: noteCheckedOff() });
    }
    const text = String(b.text ?? '').trim();
    if (!text) return json(res, 400, { error: 'Write something first.' });
    db.addJournal({ day: todayKey(), text });
    ok(res, { added: 1, checked: noteCheckedOff() });
  },
  'POST /api/done/copied': (req, res, b) => {
    const n = db.markCommitmentsCopied([].concat(b.ids ?? [])) + db.markRoutinesCopied([].concat(b.routines ?? []));
    if (n) db.log({ actor: 'you', event: 'checked tasks copied to Claude memory', detail: `${n} ${n === 1 ? 'task' : 'tasks'}` });
    ok(res, { copied: n });
  },
  'POST /api/journal/delete': (req, res, b) => ok(res, { deleted: db.deleteJournal(Number(b.id)) }),
  'POST /api/journal/draft': async (req, res) => json(res, 200, await draftJournal()),
  'POST /api/people': (req, res, b) => {
    const gs = groups(cfg().permissions).map((g) => g.id);
    const fields = {};
    for (const k of ['name', 'role', 'relationship', 'style', 'notes']) if (b[k] !== undefined) fields[k] = String(b[k]).trim() || null;
    if (b.trust_group !== undefined) { if (!gs.includes(b.trust_group)) throw new Error('Unknown trust group.'); fields.trust_group = b.trust_group; }
    if (b.trusted !== undefined) fields.trusted = !!b.trusted;
    if (b.verdict !== undefined) { if (!['nailed', 'close', 'not'].includes(b.verdict)) throw new Error('Bad verdict.'); fields.verdict = b.verdict; }
    if (b.id) {
      const before = db.person(Number(b.id));
      db.updatePerson(Number(b.id), fields);
      if (fields.trust_group && before && fields.trust_group !== before.trust_group)
        db.log({ actor: 'you', event: 'trust group changed', subject: before.name, detail: `${before.trust_group} → ${fields.trust_group}` });
      return ok(res);
    }
    if (!fields.name) throw new Error('A person needs a name.');
    const id = db.addPerson({ ...fields, verdict: 'nailed' });
    if (!id) throw new Error('There is already a card with that name.');
    db.log({ actor: 'you', event: 'person added', subject: fields.name, detail: fields.trust_group ?? 'unknown' });
    ok(res, { id });
  },
  'POST /api/people/delete': (req, res, b) => ok(res, { deleted: db.deletePerson(Number(b.id)) }),
  'POST /api/people/seed': async (req, res) => json(res, 200, await seedPeople()),
  'POST /api/actions': (req, res, b) => json(res, 200, relay.queueAction({ kind: b.kind, to: b.to, subject: b.subject, body: b.body, channel: b.channel, actor: 'you' })),
  'POST /api/approvals/decide': (req, res, b) => json(res, 200, relay.decide(Number(b.id), String(b.decision), { subject: b.subject, body: b.body })),
  'POST /api/console': consoleTurn,
};

const ALLOWED_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
// What a phone may load before it is paired: the phone page itself and the pairing call.
const PHONE_OPEN = new Set(['/m', '/m.html', '/m.css', '/m.js', '/m.webmanifest', '/relay-icon.png', '/relay-icon.svg', '/api/phone/pair']);
const normPeer = (req) => String(req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');

/** For a request that is not from this PC: null to let it through, else a function that refuses it. */
function phoneGate(req, url) {
  const pc = phoneConfig(cfg().relay);
  const peer = normPeer(req);
  const refuse = (status, error) => (res) => { logError('blocked', `${req.method} ${url.pathname} from ${peer}: ${error}`); json(res, status, { error }); };
  if (!pc.enabled) return refuse(403, `Open Relay at http://localhost:${port}`);
  if (!peerAllowed(peer, pc.allow)) return refuse(403, pc.allow === 'lan' ? 'Relay only answers devices on your own network or Tailscale.' : 'Relay only answers devices on your Tailscale network.');
  if (!hostAllowed(req.headers.host, pc.hosts)) return refuse(403, 'Open Relay by its IP address, or add this name to phone.hosts in config/relay.yaml.');
  if (url.pathname === '/') return (res) => { res.writeHead(302, { Location: '/m' }); res.end(); };
  if (PHONE_OPEN.has(url.pathname)) return null;
  const p = phonePaired(req);
  if (!p) return refuse(401, 'Pair this phone first.');
  if (!p.last_seen || Date.now() - Date.parse(p.last_seen) > 36e5) savePhoneTokens(phoneTokens().map((x) => (x.hash === p.hash ? { ...x, last_seen: new Date().toISOString() } : x)));
  return null;
}

const server = http.createServer(async (req, res) => {
  try {
    // Block DNS-rebinding and cross-site requests: only our own origin may call the API.
    const host = String(req.headers.host ?? '').replace(/:\d+$/, '');
    const url = new URL(req.url, 'http://localhost');
    req.relayLocal = ALLOWED_HOSTS.has(host) && isLoopback(req.socket.remoteAddress);
    if (!req.relayLocal) {
      const gate = phoneGate(req, url);
      if (gate) return gate(res);
    }
    if (url.pathname.startsWith('/api/')) {
      if (req.method === 'POST' && req.headers['x-relay'] !== '1') { logError('blocked', `${req.url} without the X-Relay header (a browser extension or proxy may be stripping it)`); return json(res, 403, { error: 'Relay blocked this save because a header was missing. A browser extension or proxy may be removing it.' }); }
      if (req.method === 'POST' && url.pathname === '/api/claude-ai/import') return await importChats(req, res);
      const h = routes[`${req.method} ${url.pathname}`];
      if (!h) return json(res, 404, { error: 'Not found' });
      const body = req.method === 'POST' ? await readBody(req) : {};
      return await (h === consoleTurn ? h : wrapErr(h))(req, res, body);
    }
    const file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname === '/m' ? 'm.html' : url.pathname));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    logError(`${req.method} ${req.url}`, e);
    if (!res.headersSent) json(res, 500, { error: e.message });
    else res.end();
  }
});

const port = Number(process.env.PORT ?? cfg().relay.port ?? 4317);
// Phone access listens on every network card; the gate above still refuses anything not on Tailscale (or your LAN).
const listenHost = phoneConfig(cfg().relay).enabled ? '0.0.0.0' : '127.0.0.1';
process.on('unhandledRejection', (e) => logError('background', e));
server.listen(port, listenHost, () => {
  console.log(`Relay is running at http://localhost:${port}`);
  if (listenHost !== '127.0.0.1') {
    const st = phoneStatus();
    console.log(st.urls.length ? `Phone: open ${st.urls[0].url}${st.urls[0].adapter ? ` (${st.urls[0].adapter})` : ''} and pair with the code from Phone on your PC.` : (phoneConfig(cfg().relay).allow === 'lan' ? 'Phone access is on, but this PC has no Wi-Fi or network address. Is it connected?' : 'Phone access is on, but no Tailscale address was found on this PC. Is Tailscale running?'));
  }
  try { rereadPasted(CLAUDE_AI_DIR, cfg().projects.map((p) => p.name)); rereadPastedOther(OTHER_AI_DIR, cfg().projects.map((p) => p.name)); } catch (e) { logError('re-reading pasted claude.ai notes', e); }
  try { refreshMemory(); } catch (e) { console.warn('Memory digest not built yet:', e.message); }
});
