// Relay: local Today view + Claude Code console. Binds to localhost only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, expandHome } from './lib/config.js';
import { dayInfo } from './lib/bizdays.js';
import { rank, routinesForMonth } from './lib/ranking.js';
import { openDb } from './lib/db.js';
import { listSessions } from './lib/sessions.js';
import { buildMemory, writeMemory } from './lib/memory.js';
import { runClaude, consoleArgs, toClientEvent } from './lib/claude.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_DIR = process.env.RELAY_CONFIG_DIR ?? path.join(ROOT, 'config');
const DATA_DIR = process.env.RELAY_DATA_DIR ?? path.join(ROOT, 'data');
const INTERNAL_DIR = path.join(DATA_DIR, 'internal'); // cwd for Relay's own background runs
const MEMORY_FILE = path.join(DATA_DIR, 'memory.md');
fs.mkdirSync(INTERNAL_DIR, { recursive: true });

const cfg = () => loadConfig(CONFIG_DIR);
const db = openDb(path.join(DATA_DIR, 'relay.db'), cfg().seedTasks);
const nowFn = () => (process.env.RELAY_NOW ? new Date(process.env.RELAY_NOW) : new Date());

// ---------- view models ----------
function todayModel(c = cfg()) {
  const now = nowFn();
  const di = dayInfo(now, c.holidays);
  const routines = routinesForMonth(c.routines, di.month);
  const { open, done } = rank({ routines, tasks: db.tasks(), doneIds: db.routineDone(di.monthKey), today: di.today });
  const due = open.filter((x) => x.st.k === 'due' || x.st.k === 'late').length;
  const dateLabel = now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const where = di.isBD ? `business day ${di.today} of ${di.total}` : di.holidayToday ? `${di.holidayToday} (holiday)` : 'weekend';
  return {
    label: `${dateLabel} · ${where}`,
    headline: due ? (due === 1 ? 'One monthly job is due now.' : `${due} monthly jobs are due now.`) : 'Your list leads today.',
    day: di,
    open,
    done,
    types: c.relay.task_types ?? [],
    projects: c.projects.map((p) => ({ name: p.name, color: p.color })),
  };
}

function sessionsModel(c = cfg()) {
  return listSessions(c, {
    internalIds: db.internalRuns(),
    consoleIds: new Set(db.threads().map((t) => t.session_id)),
    internalDir: INTERNAL_DIR,
  });
}

function refreshMemory(c = cfg()) {
  const text = buildMemory({ cfg: c, today: todayModel(c), journal: db.journal(40), sessions: sessionsModel(c), backlog: db.backlog() });
  writeMemory(MEMORY_FILE, text);
  return text;
}

function ideasModel(c = cfg()) {
  const day = nowFn().toISOString().slice(0, 10);
  const accepted = new Set(db.backlog().map((b) => b.idea_id));
  const pool = c.ideas.filter((i) => !accepted.has(i.id));
  const responses = db.ideaResponses(day);
  if (!pool.length) return { day, ideas: [] };
  // Two a day, rotating by date; ideas you already accepted on this day stay visible.
  const di = Math.floor(Date.parse(day) / 864e5);
  const picks = [pool[di % pool.length], pool[(di + Math.ceil(pool.length / 2)) % pool.length]];
  const todays = c.ideas.filter((i) => responses[i.id] === 'yes');
  const ideas = [...new Map([...todays, ...picks].map((i) => [i.id, i])).values()].slice(0, Math.max(2, todays.length));
  return { day, ideas: ideas.map((i) => ({ ...i, response: responses[i.id] ?? null })) };
}

// ---------- journal drafting (uses the CLI, marked Auto-generated) ----------
async function draftJournal() {
  const c = cfg();
  const windowDays = c.relay.journal?.draft_window_days ?? 14;
  const cutoff = new Date(nowFn().getTime() - windowDays * 864e5).toISOString();
  const seen = db.journalSources();
  const cands = sessionsModel(c)
    .filter((s) => s.source !== 'claude.ai' && String(s.lastMoved) >= cutoff && !seen.has(s.id + '@' + s.lastMoved))
    .slice(0, c.relay.journal?.draft_max_sessions ?? 8);
  if (!cands.length) return { added: 0, note: 'No sessions moved since the last drafts.' };
  const brief = cands.map((s) => ({
    id: s.id, project: s.project, title: s.title, last_moved: String(s.lastMoved).slice(0, 10),
    asks: s.prompts.slice(0, 3).map((p) => p.slice(0, 400)).concat(s.prompts.length > 3 ? [s.prompts.at(-1).slice(0, 400)] : []),
    latest_answer: s.lastReply.slice(0, 1500),
  }));
  const prompt = [
    'Write one journal entry per session below for an actuary\'s work journal.',
    'Each entry: 1-2 sentences in the first person plural or impersonal voice, stating the decision, position or next step the session reached. Start with the topic and a colon, e.g. "BI severity: ...".',
    'Use concrete action verbs, no business jargon. Do not invent numbers or decisions that are not in the material.',
    ...(c.relay.standing_rules ?? []).map((r) => 'Rule: ' + r),
    'Reply with ONLY a JSON array: [{"id": "<session id>", "text": "<entry>"}].',
    '',
    JSON.stringify(brief, null, 1),
  ].join('\n');
  let result = null, sid = null;
  const run = runClaude({
    command: c.relay.claude?.command ?? 'claude',
    args: ['-p', '--output-format', 'stream-json', '--verbose', '--max-turns', '1', '--disallowedTools', 'Bash,Read,Write,Edit,Glob,Grep,WebFetch,WebSearch,NotebookEdit',
      ...(c.relay.claude?.model ? ['--model', c.relay.claude.model] : [])],
    input: prompt,
    cwd: INTERNAL_DIR,
    onEvent: (e) => { if (e.session_id && !sid) { sid = e.session_id; db.addInternalRun(sid, 'journal-draft'); } if (e.type === 'result') result = e; },
  });
  const { code, stderr } = await run.promise;
  if (!result || result.is_error) throw new Error(result?.result || stderr.trim() || `claude exited with code ${code}`);
  const m = String(result.result).match(/\[[\s\S]*\]/);
  if (!m) throw new Error('The draft reply was not a JSON list.');
  const entries = JSON.parse(m[0]);
  let added = 0;
  for (const e of entries) {
    const s = cands.find((x) => x.id === e.id);
    if (!s || !e.text) continue;
    db.addJournal({ day: String(s.lastMoved).slice(0, 10), text: String(e.text).trim(), auto: true, source: s.id + '@' + s.lastMoved });
    added++;
  }
  return { added };
}

// ---------- console streaming ----------
async function consoleTurn(req, res, body) {
  const c = cfg();
  const prompt = String(body.prompt ?? '').trim();
  if (!prompt) return json(res, 400, { error: 'Type a question first.' });
  refreshMemory(c);
  let resume = body.sessionId ? String(body.sessionId) : null;
  if (resume && !/^[0-9a-f-]{36}$/i.test(resume)) return json(res, 400, { error: 'Bad session id.' });
  // Resuming needs the session's own folder; new threads use console.cwd.
  let cwd = expandHome(c.relay.console?.cwd ?? '~');
  if (resume) {
    const s = sessionsModel(c).find((x) => x.id === resume);
    const t = db.threads().find((x) => x.session_id === resume);
    const want = t?.cwd ?? s?.cwd;
    if (want && fs.existsSync(want)) cwd = want;
  }
  if (!fs.existsSync(cwd)) return json(res, 400, { error: `Console folder not found: ${cwd}. Fix console.cwd in config/relay.yaml.` });

  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  const send = (o) => res.write(JSON.stringify(o) + '\n');
  let sid = resume;
  const run = runClaude({
    command: c.relay.claude?.command ?? 'claude',
    args: consoleArgs({ cfg: c, memoryFile: MEMORY_FILE, resume }),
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
  req.on('data', (c) => { s += c; if (s.length > 1e6) req.destroy(); });
  req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
  req.on('error', reject);
});
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const PUBLIC = path.join(ROOT, 'public');

const sessionView = (s) => ({ id: s.id, source: s.source, project: s.project, title: s.title, line: s.line, lastMoved: s.lastMoved, resumable: s.resumable });

const routes = {
  'GET /api/today': (req, res) => json(res, 200, todayModel()),
  'GET /api/sessions': (req, res) => json(res, 200, sessionsModel().map(sessionView)),
  'GET /api/ideas': (req, res) => json(res, 200, ideasModel()),
  'GET /api/journal': (req, res) => json(res, 200, db.journal()),
  'GET /api/memory': (req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(refreshMemory()); },
  'POST /api/tasks': (req, res, b) => {
    const c = cfg();
    const title = String(b.title ?? '').trim();
    if (!title) return json(res, 400, { error: 'Task needs a title.' });
    const project = c.projects.some((p) => p.name === b.project) ? b.project : 'Other';
    const type = (c.relay.task_types ?? []).includes(b.type) ? b.type
      : /\b(send|email|follow|call|meet|reply|tell|ask)\b/i.test(title) ? 'Communication' : 'Analysis';
    json(res, 200, { id: db.addTask({ title, project, type }) });
  },
  'POST /api/done': (req, res, b) => {
    if (b.kind === 'routine') db.setRoutineDone(dayInfo(nowFn(), cfg().holidays).monthKey, String(b.id), !!b.done);
    else db.setTaskDone(String(b.id), !!b.done);
    json(res, 200, { ok: true });
  },
  'POST /api/tasks/delete': (req, res, b) => json(res, 200, { deleted: db.deleteTask(String(b.id)) }),
  'POST /api/ideas': (req, res, b) => {
    const idea = cfg().ideas.find((i) => i.id === b.id);
    if (!idea || !['yes', 'no'].includes(b.response)) return json(res, 400, { error: 'Unknown idea.' });
    db.respondIdea(ideasModel().day, idea, b.response);
    json(res, 200, { ok: true });
  },
  'POST /api/journal': (req, res, b) => {
    const text = String(b.text ?? '').trim();
    if (!text) return json(res, 400, { error: 'Write something first.' });
    db.addJournal({ day: nowFn().toISOString().slice(0, 10), text });
    json(res, 200, { ok: true });
  },
  'POST /api/journal/draft': async (req, res) => {
    try { json(res, 200, await draftJournal()); } catch (e) { json(res, 500, { error: e.message }); }
  },
  'POST /api/console': consoleTurn,
};

const ALLOWED_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const server = http.createServer(async (req, res) => {
  try {
    // Block DNS-rebinding and cross-site requests: only our own origin may call the API.
    const host = String(req.headers.host ?? '').replace(/:\d+$/, '');
    if (!ALLOWED_HOSTS.has(host)) return json(res, 403, { error: 'Forbidden host' });
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      if (req.method === 'POST' && req.headers['x-relay'] !== '1') return json(res, 403, { error: 'Missing X-Relay header' });
      const h = routes[`${req.method} ${url.pathname}`];
      if (!h) return json(res, 404, { error: 'Not found' });
      const body = req.method === 'POST' ? await readBody(req) : {};
      return await h(req, res, body);
    }
    const file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    if (!res.headersSent) json(res, 500, { error: e.message });
    else res.end();
  }
});

const port = Number(process.env.PORT ?? cfg().relay.port ?? 4317);
server.listen(port, '127.0.0.1', () => {
  console.log(`Relay is running at http://localhost:${port}`);
  try { refreshMemory(); } catch (e) { console.warn('Memory digest not built yet:', e.message); }
});
