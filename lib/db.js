import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, project TEXT NOT NULL, type TEXT NOT NULL,
  position INTEGER NOT NULL, created_at TEXT NOT NULL, done_at TEXT);
CREATE TABLE IF NOT EXISTS routine_done (
  month TEXT NOT NULL, routine_id TEXT NOT NULL, done_at TEXT NOT NULL,
  PRIMARY KEY (month, routine_id));
CREATE TABLE IF NOT EXISTS journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, text TEXT NOT NULL,
  auto INTEGER NOT NULL DEFAULT 0, source TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS idea_responses (
  day TEXT NOT NULL, idea_id TEXT NOT NULL, response TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (day, idea_id));
CREATE TABLE IF NOT EXISTS automation_backlog (
  idea_id TEXT PRIMARY KEY, text TEXT NOT NULL, added_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS console_threads (
  session_id TEXT PRIMARY KEY, title TEXT, cwd TEXT, started_at TEXT NOT NULL, last_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS internal_runs (session_id TEXT PRIMARY KEY, purpose TEXT, at TEXT NOT NULL);
`;

const nowIso = () => new Date().toISOString();

export function openDb(file, seedTasks = []) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  const seeded = db.prepare("SELECT value FROM meta WHERE key='seeded'").get();
  if (!seeded) {
    const ins = db.prepare('INSERT INTO tasks (id,title,project,type,position,created_at) VALUES (?,?,?,?,?,?)');
    seedTasks.forEach((t, i) => ins.run('seed' + (i + 1), t.title, t.project ?? 'Other', t.type ?? 'Analysis', i + 1, nowIso()));
    db.prepare("INSERT INTO meta (key,value) VALUES ('seeded','1')").run();
  }
  return wrap(db);
}

function wrap(db) {
  const q = (sql) => db.prepare(sql);
  return {
    raw: db,
    tasks: () => q('SELECT * FROM tasks ORDER BY position').all().map((t) => ({ ...t, done: !!t.done_at })),
    addTask({ title, project, type }) {
      const pos = (q('SELECT MAX(position) p FROM tasks').get().p ?? 0) + 1;
      const id = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      q('INSERT INTO tasks (id,title,project,type,position,created_at) VALUES (?,?,?,?,?,?)').run(id, title, project, type, pos, nowIso());
      return id;
    },
    setTaskDone: (id, done) => q('UPDATE tasks SET done_at=? WHERE id=?').run(done ? nowIso() : null, id).changes,
    deleteTask: (id) => q('DELETE FROM tasks WHERE id=?').run(id).changes,
    routineDone: (month) => new Set(q('SELECT routine_id FROM routine_done WHERE month=?').all(month).map((r) => r.routine_id)),
    setRoutineDone(month, id, done) {
      if (done) q('INSERT OR REPLACE INTO routine_done (month,routine_id,done_at) VALUES (?,?,?)').run(month, id, nowIso());
      else q('DELETE FROM routine_done WHERE month=? AND routine_id=?').run(month, id);
    },
    journal: (limit = 200) => q('SELECT * FROM journal ORDER BY day DESC, id DESC LIMIT ?').all(limit),
    addJournal: ({ day, text, auto = false, source = null }) =>
      q('INSERT INTO journal (day,text,auto,source,created_at) VALUES (?,?,?,?,?)').run(day, text, auto ? 1 : 0, source, nowIso()),
    journalSources: () => new Set(q('SELECT source FROM journal WHERE source IS NOT NULL').all().map((r) => r.source)),
    ideaResponses: (day) => Object.fromEntries(q('SELECT idea_id, response FROM idea_responses WHERE day=?').all(day).map((r) => [r.idea_id, r.response])),
    respondIdea(day, idea, response) {
      q('INSERT OR REPLACE INTO idea_responses (day,idea_id,response,at) VALUES (?,?,?,?)').run(day, idea.id, response, nowIso());
      if (response === 'yes') q('INSERT OR IGNORE INTO automation_backlog (idea_id,text,added_at) VALUES (?,?,?)').run(idea.id, idea.text, nowIso());
    },
    backlog: () => q('SELECT * FROM automation_backlog ORDER BY added_at').all(),
    touchThread({ sessionId, title, cwd }) {
      q(`INSERT INTO console_threads (session_id,title,cwd,started_at,last_at) VALUES (?,?,?,?,?)
         ON CONFLICT(session_id) DO UPDATE SET last_at=excluded.last_at`).run(sessionId, title, cwd, nowIso(), nowIso());
    },
    threads: () => q('SELECT * FROM console_threads ORDER BY last_at DESC').all(),
    addInternalRun: (sessionId, purpose) => q('INSERT OR IGNORE INTO internal_runs (session_id,purpose,at) VALUES (?,?,?)').run(sessionId, purpose, nowIso()),
    internalRuns: () => new Set(q('SELECT session_id FROM internal_runs').all().map((r) => r.session_id)),
  };
}
