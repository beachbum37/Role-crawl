// SQLite store for the four core objects (People, Commitments, Routines, Permissions
// decisions via actions + log) plus journal, ideas, priorities and console threads.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role TEXT, relationship TEXT, trust_group TEXT NOT NULL DEFAULT 'unknown', style TEXT, notes TEXT,
  trusted INTEGER NOT NULL DEFAULT 0, verdict TEXT, guess TEXT, evidence TEXT,
  reports_to INTEGER REFERENCES people(id) ON DELETE SET NULL, external INTEGER NOT NULL DEFAULT 0,
  is_me INTEGER NOT NULL DEFAULT 0, department TEXT, level INTEGER, rank INTEGER,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS commitments (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, project TEXT NOT NULL, type TEXT NOT NULL,
  person_id INTEGER REFERENCES people(id) ON DELETE SET NULL, source TEXT NOT NULL DEFAULT 'you',
  position INTEGER NOT NULL, created_at TEXT NOT NULL, done_at TEXT);
CREATE TABLE IF NOT EXISTS routines_custom (
  id TEXT PRIMARY KEY, spec TEXT NOT NULL, source TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS routine_done (
  period TEXT NOT NULL, routine_id TEXT NOT NULL, done_at TEXT NOT NULL, PRIMARY KEY (period, routine_id));
CREATE TABLE IF NOT EXISTS priorities (
  week TEXT NOT NULL, position INTEGER NOT NULL, text TEXT NOT NULL, project TEXT,
  PRIMARY KEY (week, position));
CREATE TABLE IF NOT EXISTS actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, person_id INTEGER REFERENCES people(id),
  channel TEXT, subject TEXT, body TEXT NOT NULL, status TEXT NOT NULL, permission TEXT NOT NULL,
  level TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT, edited INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS action_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, event TEXT NOT NULL,
  action_id INTEGER, subject TEXT, detail TEXT, permission TEXT);
CREATE TABLE IF NOT EXISTS journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, text TEXT NOT NULL,
  auto INTEGER NOT NULL DEFAULT 0, source TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS idea_responses (
  day TEXT NOT NULL, idea_id TEXT NOT NULL, response TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (day, idea_id));
CREATE TABLE IF NOT EXISTS automation_backlog (idea_id TEXT PRIMARY KEY, text TEXT NOT NULL, added_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS console_threads (
  session_id TEXT PRIMARY KEY, title TEXT, cwd TEXT, started_at TEXT NOT NULL, last_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS session_flags (session_id TEXT PRIMARY KEY, included INTEGER NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mail_seen (id TEXT PRIMARY KEY, at TEXT NOT NULL, result TEXT);
CREATE TABLE IF NOT EXISTS mail_mutes (key TEXT PRIMARY KEY, label TEXT, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS session_titles (session_id TEXT PRIMARY KEY, title TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS session_projects (session_id TEXT PRIMARY KEY, project TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS internal_runs (session_id TEXT PRIMARY KEY, purpose TEXT, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meetings (
  id TEXT PRIMARY KEY, subject TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL, organizer TEXT, organizer_email TEXT,
  attendees TEXT, location TEXT, project TEXT NOT NULL DEFAULT 'Other', status TEXT NOT NULL DEFAULT 'waiting', reason TEXT,
  tries INTEGER NOT NULL DEFAULT 0, checked_at TEXT, otter_id TEXT, summary TEXT, speakers TEXT, primary_speaker TEXT,
  speaker_person_id INTEGER REFERENCES people(id) ON DELETE SET NULL, speaker_is_me INTEGER NOT NULL DEFAULT 0,
  speaker_set INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meeting_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT, meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  owner TEXT, person_id INTEGER REFERENCES people(id) ON DELETE SET NULL, mine INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL, commitment_id TEXT, done_at TEXT);
CREATE TABLE IF NOT EXISTS otter_skipped (
  otter_id TEXT PRIMARY KEY, title TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL, gist TEXT, reason TEXT NOT NULL, at TEXT NOT NULL);
`;

const nowIso = () => new Date().toISOString();
const newId = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// Columns added after the first release; ALTER older databases in place.
function migrate(db) {
  const cols = db.prepare('PRAGMA table_info(people)').all().map((c) => c.name);
  if (!cols.includes('reports_to')) db.exec('ALTER TABLE people ADD COLUMN reports_to INTEGER REFERENCES people(id) ON DELETE SET NULL');
  if (!cols.includes('external')) db.exec('ALTER TABLE people ADD COLUMN external INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('is_me')) db.exec('ALTER TABLE people ADD COLUMN is_me INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('department')) db.exec('ALTER TABLE people ADD COLUMN department TEXT');
  if (!cols.includes('level')) db.exec('ALTER TABLE people ADD COLUMN level INTEGER');
  // Journal entries you copied into Claude's memory; they leave the Journal list the next day.
  if (!db.prepare('PRAGMA table_info(journal)').all().some((c) => c.name === 'saved_at')) db.exec('ALTER TABLE journal ADD COLUMN saved_at TEXT');
  if (!cols.includes('rank')) db.exec('ALTER TABLE people ADD COLUMN rank INTEGER');
  const cc = db.prepare('PRAGMA table_info(commitments)').all().map((c) => c.name);
  for (const [c, t] of [['reason', 'TEXT'], ['thread_key', 'TEXT'], ['mail_from', 'TEXT'], ['mail_at', 'TEXT'], ['mail_count', 'INTEGER'], ['mail_subject', 'TEXT'], ['copied_at', 'TEXT'], ['ask', 'TEXT'], ['meet_at', 'TEXT']])
    if (!cc.includes(c)) db.exec(`ALTER TABLE commitments ADD COLUMN ${c} ${t}`);
  // A priority's colour for its week (set at the Monday check-in); blank = the project's colour.
  if (!db.prepare('PRAGMA table_info(priorities)').all().some((c) => c.name === 'color')) db.exec('ALTER TABLE priorities ADD COLUMN color TEXT');
  // Where a meeting came from: 'outlook' (your calendar) or 'otter' (a recording with no calendar entry).
  if (!db.prepare('PRAGMA table_info(routine_done)').all().some((c) => c.name === 'copied_at')) db.exec('ALTER TABLE routine_done ADD COLUMN copied_at TEXT');
  if (!db.prepare('PRAGMA table_info(meetings)').all().some((c) => c.name === 'source')) db.exec("ALTER TABLE meetings ADD COLUMN source TEXT NOT NULL DEFAULT 'outlook'");
}

export function openDb(file, seedTasks = [], owner = 'Me') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  migrate(db);
  const w = wrap(db);
  // You are the root of the org chart: a People row that never appears as a card.
  if (!db.prepare('SELECT 1 FROM people WHERE is_me=1').get()) {
    const t = new Date().toISOString();
    db.prepare("INSERT INTO people (name,role,trust_group,verdict,is_me,created_at,updated_at) VALUES (?,?,'team','nailed',1,?,?) ON CONFLICT(name) DO UPDATE SET is_me=1").run(owner, 'You', t, t);
  }
  if (!db.prepare("SELECT value FROM meta WHERE key='seeded'").get()) {
    for (const t of seedTasks) w.addCommitment({ title: t.title, project: t.project ?? 'Other', type: t.type ?? 'Analysis', source: 'seed' });
    db.prepare("INSERT INTO meta (key,value) VALUES ('seeded','1')").run();
  }
  return w;
}

function wrap(db) {
  const q = (sql) => db.prepare(sql);
  const self = {
    raw: db,
    log({ actor, event, actionId = null, subject = null, detail = null, permission = null }) {
      q('INSERT INTO action_log (at,actor,event,action_id,subject,detail,permission) VALUES (?,?,?,?,?,?,?)')
        .run(nowIso(), actor, event, actionId, subject, detail, permission);
    },
    actionLog: (limit = 100) => q('SELECT * FROM action_log ORDER BY id DESC LIMIT ?').all(limit),

    // ---- people
    people: () => q('SELECT * FROM people WHERE is_me=0 ORDER BY verdict IS NULL, name').all(),
    me: () => q('SELECT * FROM people WHERE is_me=1').get(),
    meta: (k) => q('SELECT value FROM meta WHERE key=?').get(k)?.value ?? null,
    setMeta: (k, v) => q('INSERT INTO meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v),
    person: (id) => q('SELECT * FROM people WHERE id=?').get(id),
    personByName(name) {
      const n = String(name ?? '').trim();
      if (!n) return null;
      return q('SELECT * FROM people WHERE is_me=0 AND name=?').get(n)
        ?? q("SELECT * FROM people WHERE is_me=0 AND (name LIKE ? || ' %' OR name LIKE '% ' || ?)").get(n, n) ?? null;
    },
    addPerson(p) {
      const r = q(`INSERT INTO people (name,role,relationship,trust_group,style,notes,trusted,verdict,guess,evidence,reports_to,external,department,level,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(name) DO NOTHING`).run(
        p.name.trim(), p.role ?? null, p.relationship ?? null, p.trust_group ?? 'unknown', p.style ?? null, p.notes ?? null,
        p.trusted ? 1 : 0, p.verdict ?? null, p.guess ? JSON.stringify(p.guess) : null, p.evidence ?? null,
        p.reports_to ?? null, p.external ? 1 : 0, p.department ?? null, p.level ?? null, nowIso(), nowIso());
      return r.changes ? Number(r.lastInsertRowid) : null;
    },
    updatePerson(id, f) {
      const cur = self.person(id);
      if (!cur) return 0;
      const m = { ...cur, ...f };
      return q('UPDATE people SET name=?,role=?,relationship=?,trust_group=?,style=?,notes=?,trusted=?,verdict=?,reports_to=?,external=?,department=?,level=?,updated_at=? WHERE id=?')
        .run(m.name, m.role, m.relationship, m.trust_group, m.style, m.notes, m.trusted ? 1 : 0, m.verdict, m.reports_to ?? null, m.external ? 1 : 0, m.department ?? null, m.level ?? null, nowIso(), id).changes;
    },
    placePerson: (id, department, external, rank) =>
      q('UPDATE people SET department=?, external=?, rank=?, updated_at=? WHERE id=?').run(department, external ? 1 : 0, rank, nowIso(), id).changes,
    deletePerson: (id) => q('DELETE FROM people WHERE id=? AND is_me=0').run(id).changes,

    // ---- commitments
    commitments: () => q(`SELECT c.*, p.name AS person FROM commitments c LEFT JOIN people p ON p.id=c.person_id ORDER BY c.position`).all()
      .map((c) => ({ ...c, done: !!c.done_at })),
    addCommitment({ title, project, type, person_id = null, source = 'you' }) {
      const pos = (q('SELECT MAX(position) p FROM commitments').get().p ?? 0) + 1;
      const id = newId('c');
      q('INSERT INTO commitments (id,title,project,type,person_id,source,position,created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(id, title, project, type, person_id, source, pos, nowIso());
      return id;
    },
    addMailCommitment({ title, project, type, person_id, reason, thread_key, mail_from, mail_at, mail_subject }) {
      // Mail tasks go to the top of your list; move them if they matter less.
      const pos = (q('SELECT MIN(position) p FROM commitments').get().p ?? 1) - 1;
      const id = newId('c');
      q(`INSERT INTO commitments (id,title,project,type,person_id,source,position,created_at,reason,thread_key,mail_from,mail_at,mail_count,mail_subject)
         VALUES (?,?,?,?,?,'mail',?,?,?,?,?,?,1,?)`).run(id, title, project, type, person_id, pos, nowIso(), reason, thread_key, mail_from, mail_at, mail_subject);
      return id;
    },
    /** A meeting-prep task: Communication, at the top of your list, with the question its link asks Relay. */
    addPrepCommitment({ title, project, reason, thread_key, ask, meet_at }) {
      const pos = (q('SELECT MIN(position) p FROM commitments').get().p ?? 1) - 1;
      const id = newId('c');
      q(`INSERT INTO commitments (id,title,project,type,person_id,source,position,created_at,reason,thread_key,ask,meet_at)
         VALUES (?,?,?,'Communication',NULL,'prep',?,?,?,?,?,?)`).run(id, title, project, pos, nowIso(), reason, thread_key, ask, meet_at);
      return id;
    },
    prepCommitments: () => q("SELECT * FROM commitments WHERE source='prep'").all(),
    updatePrepCommitment: (id, { title, reason, ask, meet_at }) => q('UPDATE commitments SET title=?, reason=?, ask=?, meet_at=? WHERE id=?').run(title, reason, ask, meet_at, id).changes,
    commitmentByThread: (key) => q('SELECT * FROM commitments WHERE thread_key=? ORDER BY created_at DESC LIMIT 1').get(key) ?? null,
    commitment: (id) => q('SELECT * FROM commitments WHERE id=?').get(id) ?? null,
    bumpMailCommitment: (id, { reason, mail_at, reopen }) =>
      q(`UPDATE commitments SET mail_count=COALESCE(mail_count,1)+1, mail_at=?, reason=?${reopen ? ', done_at=NULL' : ''} WHERE id=?`).run(mail_at, reason, id).changes,
    mailSeen: (id) => !!q('SELECT 1 FROM mail_seen WHERE id=?').get(id),
    markMailSeen: (id, result) => q('INSERT OR IGNORE INTO mail_seen (id,at,result) VALUES (?,?,?)').run(id, nowIso(), result),
    mailMutes: () => q('SELECT * FROM mail_mutes ORDER BY at DESC').all(),
    muteMail: (key, label) => q('INSERT OR REPLACE INTO mail_mutes (key,label,at) VALUES (?,?,?)').run(key, label, nowIso()),
    unmuteMail: (key) => q('DELETE FROM mail_mutes WHERE key=?').run(key).changes,
    setCommitmentDone: (id, done) => q('UPDATE commitments SET done_at=?, copied_at=NULL WHERE id=?').run(done ? nowIso() : null, id).changes,
    /** Checked tasks you copied for Claude memory; they leave the list once their week is over. */
    markCommitmentsCopied(ids) {
      const st = q('UPDATE commitments SET copied_at=COALESCE(copied_at, ?) WHERE id=? AND done_at IS NOT NULL');
      let n = 0;
      for (const id of ids) n += st.run(nowIso(), String(id)).changes;
      return n;
    },
    deleteCommitment: (id) => q('DELETE FROM commitments WHERE id=?').run(id).changes,
    /** Swap two tasks in your order. Positions are renumbered first so two tasks never share one. */
    swapCommitments(a, b) {
      const all = q('SELECT id FROM commitments ORDER BY position, created_at').all();
      const set = q('UPDATE commitments SET position=? WHERE id=?');
      all.forEach((x, i) => set.run(i + 1, x.id));
      const pa = all.findIndex((x) => x.id === a) + 1, pb = all.findIndex((x) => x.id === b) + 1;
      if (!pa || !pb) return 0;
      set.run(pb, a); set.run(pa, b);
      return 1;
    },
    /** A project was renamed: tasks, priorities and your own routines follow it. */
    renameProject(from, to) {
      q('UPDATE commitments SET project=? WHERE project=?').run(to, from);
      q('UPDATE session_projects SET project=? WHERE project=?').run(to, from);
      q('UPDATE priorities SET project=? WHERE project=?').run(to, from);
      for (const r of q('SELECT id, spec FROM routines_custom').all()) {
        const spec = JSON.parse(r.spec);
        if (spec.project === from) q('UPDATE routines_custom SET spec=? WHERE id=?').run(JSON.stringify({ ...spec, project: to }), r.id);
      }
    },
    /** A project was removed: its tasks and routines go to Other; priorities lose the link. */
    dropProject(name) {
      q("UPDATE commitments SET project='Other' WHERE project=?").run(name);
      q('DELETE FROM session_projects WHERE project=?').run(name); // those sessions are sorted by keyword again
      q('UPDATE priorities SET project=NULL WHERE project=?').run(name);
      for (const r of q('SELECT id, spec FROM routines_custom').all()) {
        const spec = JSON.parse(r.spec);
        if (spec.project === name) q('UPDATE routines_custom SET spec=? WHERE id=?').run(JSON.stringify({ ...spec, project: 'Other' }), r.id);
      }
    },

    // ---- routines (custom ones; YAML ones live in config)
    customRoutines: () => q('SELECT * FROM routines_custom ORDER BY created_at').all().map((r) => ({ ...JSON.parse(r.spec), id: r.id, custom: true, source: r.source })),
    addRoutine(spec, source) {
      const id = newId('r');
      q('INSERT INTO routines_custom (id,spec,source,created_at) VALUES (?,?,?,?)').run(id, JSON.stringify({ ...spec, id }), source, nowIso());
      return id;
    },
    deleteRoutine: (id) => q('DELETE FROM routines_custom WHERE id=?').run(id).changes,
    isDone: (id, period) => !!q('SELECT 1 FROM routine_done WHERE period=? AND routine_id=?').get(period, id),
    routineDone: (id, period) => q('SELECT done_at, copied_at FROM routine_done WHERE period=? AND routine_id=?').get(period, id) ?? null,
    markRoutinesCopied: (list) => list.reduce((n, r) => n + q('UPDATE routine_done SET copied_at=COALESCE(copied_at, ?) WHERE period=? AND routine_id=?').run(nowIso(), String(r.period), String(r.id)).changes, 0),
    setRoutineDone(period, id, done) {
      if (done) q('INSERT OR REPLACE INTO routine_done (period,routine_id,done_at) VALUES (?,?,?)').run(period, id, nowIso());
      else q('DELETE FROM routine_done WHERE period=? AND routine_id=?').run(period, id);
    },

    // ---- weekly priorities
    priorities: (week) => q('SELECT * FROM priorities WHERE week=? ORDER BY position').all(week),
    lastPriorities() {
      const w = q('SELECT MAX(week) w FROM priorities').get().w;
      return w ? self.priorities(w) : [];
    },
    setPriorities(week, items) {
      q('DELETE FROM priorities WHERE week=?').run(week);
      const ins = q('INSERT INTO priorities (week,position,text,project,color) VALUES (?,?,?,?,?)');
      items.forEach((p, i) => ins.run(week, i + 1, p.text, p.project || null, p.color || null));
    },

    // ---- actions (approval queue)
    actions: (statuses = ['pending', 'draft_only', 'approved']) =>
      q(`SELECT a.*, p.name AS person, p.trust_group FROM actions a LEFT JOIN people p ON p.id=a.person_id
         WHERE a.status IN (${statuses.map(() => '?').join(',')}) ORDER BY a.id DESC LIMIT 100`).all(...statuses),
    action: (id) => q('SELECT a.*, p.name AS person FROM actions a LEFT JOIN people p ON p.id=a.person_id WHERE a.id=?').get(id),
    addAction(a) {
      const r = q(`INSERT INTO actions (kind,person_id,channel,subject,body,status,permission,level,created_by,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(a.kind, a.person_id, a.channel ?? 'email', a.subject ?? null, a.body, a.status, a.permission, a.level, a.created_by, nowIso());
      return Number(r.lastInsertRowid);
    },
    updateAction(id, f) {
      const cur = self.action(id);
      const m = { ...cur, ...f };
      q('UPDATE actions SET subject=?,body=?,status=?,decided_at=?,edited=? WHERE id=?').run(m.subject, m.body, m.status, m.decided_at, m.edited ? 1 : 0, id);
    },

    // ---- journal, ideas, threads
    journal: (limit = 200) => q('SELECT * FROM journal ORDER BY day DESC, id DESC LIMIT ?').all(limit),
    addJournal: ({ day, text, auto = false, source = null }) =>
      q('INSERT INTO journal (day,text,auto,source,created_at) VALUES (?,?,?,?,?)').run(day, text, auto ? 1 : 0, source, nowIso()),
    /** Tasks and routines checked off after `since` (an ISO time), oldest first. */
    doneSince(since) {
      const c = q('SELECT id, title, project, done_at FROM commitments WHERE done_at IS NOT NULL AND done_at > ? ORDER BY done_at').all(since)
        .map((x) => ({ kind: 'commitment', ...x }));
      const r = q('SELECT routine_id AS id, period, done_at FROM routine_done WHERE done_at > ? ORDER BY done_at').all(since)
        .map((x) => ({ kind: 'routine', ...x }));
      return [...c, ...r].sort((a, b) => String(a.done_at).localeCompare(String(b.done_at)));
    },
    markJournalSaved(ids) {
      const st = q('UPDATE journal SET saved_at=COALESCE(saved_at, ?) WHERE id=?');
      let n = 0;
      for (const id of ids) n += st.run(nowIso(), Number(id)).changes;
      return n;
    },
    deleteJournal: (id) => q('DELETE FROM journal WHERE id=?').run(id).changes,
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
    sessionFlags: () => new Map(q('SELECT session_id, included FROM session_flags').all().map((r) => [r.session_id, !!r.included])),
    sessionTitles: () => new Map(q('SELECT session_id, title FROM session_titles').all().map((r) => [r.session_id, r.title])),
    setSessionTitle: (id, title) => (title
      ? q('INSERT INTO session_titles (session_id,title,at) VALUES (?,?,?) ON CONFLICT(session_id) DO UPDATE SET title=excluded.title, at=excluded.at').run(id, title, nowIso())
      : q('DELETE FROM session_titles WHERE session_id=?').run(id)),
    sessionProjects: () => new Map(q('SELECT session_id, project FROM session_projects').all().map((r) => [r.session_id, r.project])),
    setSessionProject: (id, project) => (project
      ? q('INSERT INTO session_projects (session_id,project,at) VALUES (?,?,?) ON CONFLICT(session_id) DO UPDATE SET project=excluded.project, at=excluded.at').run(id, project, nowIso())
      : q('DELETE FROM session_projects WHERE session_id=?').run(id)),
    setSessionFlag: (id, included) => q('INSERT INTO session_flags (session_id,included,at) VALUES (?,?,?) ON CONFLICT(session_id) DO UPDATE SET included=excluded.included, at=excluded.at').run(id, included ? 1 : 0, nowIso()),
    internalRuns: () => new Set(q('SELECT session_id FROM internal_runs').all().map((r) => r.session_id)),

    // ---- meetings (from your calendar; transcripts from Otter)
    meeting: (id) => q('SELECT * FROM meetings WHERE id=?').get(id) ?? null,
    meetings: ({ since = null, limit = 30, hidden = false } = {}) =>
      q(`SELECT m.*, p.name AS speaker_name FROM meetings m LEFT JOIN people p ON p.id=m.speaker_person_id
         WHERE (? IS NULL OR m.start >= ?) AND (? OR m.hidden=0) ORDER BY m.start DESC LIMIT ?`).all(since, since, hidden ? 1 : 0, limit),
    waitingMeetings: () => q("SELECT * FROM meetings WHERE status='waiting' AND hidden=0 ORDER BY end DESC").all(),
    addMeeting(m) {
      return q(`INSERT OR IGNORE INTO meetings (id,subject,start,end,organizer,organizer_email,attendees,location,project,speaker_person_id,source,otter_id,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(m.id, m.subject || '(no title)', m.start, m.end, m.organizer ?? null, m.organizer_email ?? null,
        JSON.stringify(m.attendees ?? []), m.location ?? null, m.project ?? 'Other', m.speaker_person_id ?? null, m.source ?? 'outlook', m.otter_id ?? null, nowIso()).changes;
    },
    meetingByOtter: (otterId) => q('SELECT * FROM meetings WHERE otter_id=?').get(otterId) ?? null,
    otterSkipped: (since = null) => q('SELECT * FROM otter_skipped WHERE (? IS NULL OR start >= ?) ORDER BY start DESC').all(since, since),
    otterSkip: (otterId) => q('SELECT * FROM otter_skipped WHERE otter_id=?').get(otterId) ?? null,
    addOtterSkip: (r, reason) => q('INSERT OR IGNORE INTO otter_skipped (otter_id,title,start,end,gist,reason,at) VALUES (?,?,?,?,?,?,?)')
      .run(r.otter_id, r.title, r.start, r.end, r.gist ?? null, reason, nowIso()).changes,
    dropOtterSkip: (otterId) => q('DELETE FROM otter_skipped WHERE otter_id=?').run(otterId).changes,
    updateMeeting(id, f) {
      const keys = Object.keys(f);
      if (!keys.length) return 0;
      return q(`UPDATE meetings SET ${keys.map((k) => k + '=?').join(',')} WHERE id=?`).run(...keys.map((k) => f[k]), id).changes;
    },
    meetingItems: (meetingId = null) => q(`SELECT i.*, p.name AS person, c.done_at AS task_done_at FROM meeting_items i
        LEFT JOIN people p ON p.id=i.person_id LEFT JOIN commitments c ON c.id=i.commitment_id
        WHERE (? IS NULL OR i.meeting_id=?) ORDER BY i.id`).all(meetingId, meetingId),
    addMeetingItem: (it) => Number(q('INSERT INTO meeting_items (meeting_id,owner,person_id,mine,text,commitment_id) VALUES (?,?,?,?,?,?)')
      .run(it.meeting_id, it.owner ?? null, it.person_id ?? null, it.mine ? 1 : 0, it.text, it.commitment_id ?? null).lastInsertRowid),
    meetingItem: (id) => q('SELECT * FROM meeting_items WHERE id=?').get(id) ?? null,
    updateMeetingItem(id, f) {
      const keys = Object.keys(f);
      return keys.length ? q(`UPDATE meeting_items SET ${keys.map((k) => k + '=?').join(',')} WHERE id=?`).run(...keys.map((k) => f[k]), id).changes : 0;
    },
  };
  return self;
}
