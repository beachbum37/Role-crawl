// Relay core: the rules every surface shares (web UI, console MCP tools, tests).
import path from 'node:path';
import { loadConfig, normalizeRoutine } from './config.js';
import { dayInfo } from './bizdays.js';
import { routinesNow, isoWeek } from './routines.js';
import { rank } from './ranking.js';
import { openDb } from './db.js';
import { check, groups } from './permissions.js';
import { orgPicture } from './org.js';
import { judge, extractAsk, threadKey } from './mail.js';
import { classify } from './sessions.js';

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const cleanSubject = (s) => String(s ?? '').replace(/^\s*((re|fw|fwd|aw|sv)\s*:\s*)+/i, '').trim() || '(no subject)';
const norm = (x) => String(x ?? '').toLowerCase().trim();

export function createRelay({ configDir, dataDir, now = () => new Date() }) {
  const base = loadConfig(configDir);
  const db = openDb(path.join(dataDir, 'relay.db'), base.seedTasks, base.relay.owner ?? 'Me');
  // Projects you edit in Relay are kept in its own data, so git pull never clashes with them.
  // Scheduled routines in config/routines.yaml follow a project you renamed or removed.
  const cfg = () => {
    const c = loadConfig(configDir);
    const saved = db.meta('projects');
    if (!saved) return c;
    const { projects, renamed = {} } = JSON.parse(saved);
    const names = new Set(projects.map((p) => p.name));
    const follow = (n) => { let x = n, k = 0; while (renamed[x] && k++ < 20) x = renamed[x]; return names.has(x) ? x : 'Other'; };
    return { ...c, projects, routines: c.routines.map((r) => (r.project && !names.has(r.project) ? { ...r, project: follow(r.project) } : r)) };
  };

  function allRoutines(c = cfg()) {
    const custom = [];
    for (const r of db.customRoutines()) {
      try { custom.push(normalizeRoutine(r, c.routineDefaults)); } catch { /* skip a broken custom routine */ }
    }
    return [...c.routines, ...custom];
  }

  function weekPriorities() {
    const week = isoWeek(now());
    const items = db.priorities(week);
    return { week, confirmed: items.length > 0, items: items.length ? items : db.lastPriorities() };
  }

  function today(c = cfg()) {
    const n = now();
    const day = dayInfo(n, c.holidays);
    const routines = routinesNow(allRoutines(c), { now: n, day, hcfg: c.holidays, isDone: db.isDone });
    const pri = weekPriorities();
    const { open, done } = rank({ routines, commitments: db.commitments(), priorities: pri.items });
    const due = open.filter((x) => x.st.k === 'due' || x.st.k === 'late').length;
    const dateLabel = n.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    const where = day.isBD ? `business day ${day.today} of ${day.total}` : day.holidayToday ? `${day.holidayToday} (holiday)` : 'weekend';
    const pending = db.actions(['pending']).length;
    return {
      label: `${dateLabel} · ${where}`,
      headline: due ? (due === 1 ? 'One scheduled job is due now.' : `${due} scheduled jobs are due now.`) : 'Your list leads today.',
      day,
      open,
      done,
      priorities: pri,
      // Monday asks for this week's priorities; any day without them shows the prompt too.
      askPriorities: !pri.confirmed,
      pendingApprovals: pending,
      company: c.relay.company ?? null,
      types: c.relay.task_types ?? [],
      projects: c.projects.map((p) => ({ name: p.name, color: p.color, keywords: p.keywords ?? [] })),
      review: allRoutines(c).filter((r) => r.runs_as || r.manual_only).map((r) => ({
        id: r.id, title: r.title, project: r.project, runs_as: r.runs_as ?? null, manual_only: !!r.manual_only,
      })),
    };
  }

  /** Link a commitment to a person named in its title (first name or full name). */
  function detectPerson(title) {
    for (const p of db.people()) {
      const names = [p.name, p.name.split(/\s+/)[0]].filter((x) => x.length > 2);
      if (names.some((nm) => new RegExp(`\\b${escRe(nm)}\\b`, 'i').test(title))) return p;
    }
    return null;
  }

  function addCommitment({ title, project, type, person, source = 'you', actor = 'you' }) {
    const c = cfg();
    title = String(title ?? '').trim();
    if (!title) throw new Error('A commitment needs a title.');
    const proj = c.projects.some((p) => p.name === project) ? project : 'Other';
    const ty = (c.relay.task_types ?? []).includes(type) ? type
      : /\b(send|email|follow|call|meet|reply|tell|ask|draft|schedule)\b/i.test(title) ? 'Communication' : 'Analysis';
    const p = person ? db.personByName(person) : detectPerson(title);
    const id = db.addCommitment({ title, project: proj, type: ty, person_id: p?.id ?? null, source });
    db.log({ actor, event: 'commitment added', subject: title, detail: [proj, p ? 'with ' + p.name : null].filter(Boolean).join(' · ') });
    return id;
  }

  /**
   * Propose an outward action. The permission for the person's trust group decides:
   * approve -> waits in the queue; draft_only -> kept as a draft you copy out; never -> refused.
   */
  function queueAction({ kind = 'send', to, subject = null, body, channel = 'email', actor }) {
    const c = cfg();
    if (!(c.permissions.actions ?? ['send', 'share', 'schedule']).includes(kind)) throw new Error(`Unknown action "${kind}".`);
    if (!String(body ?? '').trim()) throw new Error('A draft needs a body.');
    let person = db.personByName(to);
    if (!person && String(to ?? '').trim()) {
      // Unknown people start in the default group, which is draft-only.
      const id = db.addPerson({ name: String(to).trim(), trust_group: c.permissions.default_group ?? 'unknown', notes: 'Added when a draft named them.' });
      person = db.person(id);
      db.log({ actor, event: 'person added', subject: person.name, detail: 'from a draft; trust group not set' });
    }
    if (!person) throw new Error('Say who this is for.');
    const perm = check(c.permissions, person, kind, org().get(person.id)?.direction ?? 'unknown', c.org ?? {});
    if (perm.level === 'never') {
      db.log({ actor, event: 'refused', subject: subject ?? kind, detail: `to ${person.name}`, permission: perm.rule });
      return { status: 'refused', permission: perm.rule, message: `Not allowed: ${perm.rule}. Nothing was drafted.` };
    }
    const status = perm.level === 'approve' ? 'pending' : 'draft_only';
    const id = db.addAction({ kind, person_id: person.id, channel, subject, body: String(body).trim(), status, permission: perm.rule, level: perm.level, created_by: actor });
    db.log({ actor, event: 'drafted', actionId: id, subject: subject ?? kind, detail: `${kind} to ${person.name} via ${channel}`, permission: perm.rule });
    return {
      id, status, permission: perm.rule,
      message: status === 'pending'
        ? `Queued for ${person.name}. It waits in Approvals until you approve, edit or reject it.`
        : `Saved as a draft only (${perm.rule}). Relay will never send it; you can copy it from Approvals.`,
    };
  }

  /** You approve, edit, reject, or copy out an action. */
  function decide(id, decision, edits = {}) {
    const a = db.action(id);
    if (!a) throw new Error('No such action.');
    const when = new Date().toISOString();
    if (decision === 'edit') {
      db.updateAction(id, { subject: edits.subject ?? a.subject, body: edits.body ?? a.body, edited: 1 });
      db.log({ actor: 'you', event: 'edited', actionId: id, subject: edits.subject ?? a.subject, detail: `${a.kind} to ${a.person}`, permission: a.permission });
    } else if (decision === 'approve') {
      if (a.level !== 'approve') throw new Error(`Can't approve: ${a.permission}. Copy the draft out instead.`);
      if (a.status !== 'pending') throw new Error('Only a pending action can be approved.');
      db.updateAction(id, { status: 'approved', decided_at: when });
      // Phase 1 has no connector: approval hands it back to you to send.
      db.log({ actor: 'you', event: 'approved', actionId: id, subject: a.subject, detail: `${a.kind} to ${a.person}; handed to you to send (no connector yet)`, permission: a.permission });
    } else if (decision === 'reject') {
      db.updateAction(id, { status: 'rejected', decided_at: when });
      db.log({ actor: 'you', event: 'rejected', actionId: id, subject: a.subject, detail: `${a.kind} to ${a.person}`, permission: a.permission });
    } else if (decision === 'copied') {
      db.log({ actor: 'you', event: 'copied out', actionId: id, subject: a.subject, detail: `${a.kind} to ${a.person}`, permission: a.permission });
    } else if (decision === 'sent') {
      db.updateAction(id, { status: 'sent', decided_at: when });
      db.log({ actor: 'you', event: 'marked sent', actionId: id, subject: a.subject, detail: `${a.kind} to ${a.person}, sent by you`, permission: a.permission });
    } else throw new Error('Unknown decision.');
    return db.action(id);
  }

  function addRoutine(spec, source, actor = 'you') {
    const c = cfg();
    const r = normalizeRoutine({ ...spec, id: 'tmp' }, c.routineDefaults);
    if (/\bBI ultimate\b/i.test(r.title) && r.runs_as) throw new Error('BI ultimate selection stays manual; it cannot run as an agent.');
    delete r.id; delete r.weekdayIndex;
    if (r.quarterly) { r.cadence = 'quarterly'; delete r.quarterly; delete r.months; }
    const id = db.addRoutine(r, source);
    db.log({ actor, event: 'routine added', subject: r.title, detail: source });
    return id;
  }

  /** Automate turns an idea into the routine or commitment it describes. */
  function respondIdea(ideaId, response, day) {
    const idea = cfg().ideas.find((i) => i.id === ideaId);
    if (!idea || !['yes', 'no'].includes(response)) throw new Error('Unknown idea.');
    db.respondIdea(day, idea, response);
    if (response !== 'yes') return { created: null };
    if (idea.creates?.routine) return { created: 'routine', id: addRoutine(idea.creates.routine, 'idea:' + idea.id) };
    if (idea.creates?.commitment) return { created: 'commitment', id: addCommitment({ ...idea.creates.commitment, source: 'idea:' + idea.id }) };
    return { created: null };
  }

  function setPriorities(items) {
    const week = isoWeek(now());
    // A week's colour sticks to its project when the list is re-confirmed without one (the desktop form).
    const prev = Object.fromEntries(weekPriorities().items.filter((p) => p.project && p.color).map((p) => [p.project, p.color]));
    const hex = (c) => (/^#[0-9a-f]{6}$/i.test(String(c ?? '')) ? String(c).toLowerCase() : null);
    const clean = (items ?? []).map((p) => {
      const project = p.project || null;
      return { text: String(p.text ?? '').trim(), project, color: hex(p.color) ?? (project ? prev[project] ?? null : null) };
    }).filter((p) => p.text).slice(0, 5);
    if (!clean.length) throw new Error('Name at least one priority.');
    db.setPriorities(week, clean);
    db.log({ actor: 'you', event: 'priorities confirmed', subject: week, detail: clean.map((p) => p.text).join(' | ') });
  }

  /**
   * Save the project list you edited: [{ name, color, keywords, was }] in order (`was` is the
   * name it had before, for a rename). Tasks follow a rename; a removed project's tasks go to Other.
   */
  function setProjects(list) {
    const seen = new Set();
    const clean = [];
    for (const p of list ?? []) {
      const name = String(p.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      const color = /^#[0-9a-f]{6}$/i.test(p.color) ? p.color.toLowerCase() : '#6b7280';
      const kw = (Array.isArray(p.keywords) ? p.keywords : String(p.keywords ?? '').split(','))
        .map((k) => String(k).trim()).filter(Boolean).slice(0, 60);
      clean.push({ name, color, keywords: kw, was: p.was ? String(p.was) : null });
    }
    if (!clean.length) throw new Error('Keep at least one project.');
    if (!clean.some((p) => p.name === 'Other')) clean.push({ name: 'Other', color: '#6b7280', keywords: [], was: null });
    const before = cfg().projects.map((p) => p.name);
    const prev = JSON.parse(db.meta('projects') ?? '{}').renamed ?? {};
    const renamed = { ...prev };
    for (const p of clean) {
      if (p.was && p.was !== p.name && before.includes(p.was)) { db.renameProject(p.was, p.name); renamed[p.was] = p.name; }
    }
    const kept = new Set(clean.map((p) => p.was ?? p.name));
    for (const n of before) if (!kept.has(n) && !clean.some((p) => p.name === n)) { db.dropProject(n); renamed[n] = 'Other'; }
    for (const p of clean) delete renamed[p.name]; // a name back in use is no longer a rename
    const projects = clean.map(({ was, ...p }) => p);
    db.setMeta('projects', JSON.stringify({ projects, renamed }));
    db.log({ actor: 'you', event: 'projects edited', detail: projects.map((p) => p.name).join(' | ') });
    return projects;
  }

  /**
   * Move a task up or down within its box on the Tasks card. Tasks under this week's
   * priorities stay above the rest, so a task moves only past one in the same group.
   */
  function moveTask(id, dir) {
    const t = today();
    const me = t.open.find((x) => x.kind === 'commitment' && x.id === id);
    if (!me) return { moved: 0, reason: 'That task is done or gone.' };
    const box = t.open.filter((x) => x.kind === 'commitment' && x.type === me.type);
    const nb = box[box.indexOf(me) + (dir < 0 ? -1 : 1)];
    if (!nb) return { moved: 0, reason: dir < 0 ? 'Already at the top.' : 'Already at the bottom.' };
    if ((nb.st.pri ?? -1) !== (me.st.pri ?? -1)) return { moved: 0, reason: "Tasks under this week's priorities stay above the rest. Change the priorities to reorder them." };
    return { moved: db.swapCommitments(id, nb.id) };
  }

  /** Department, seniority and direction (relative to you) for everyone. */
  function org() {
    return orgPicture(db.me(), db.people(), cfg().org ?? {}).info;
  }

  function peopleView() {
    const open = db.commitments().filter((c) => !c.done);
    const pend = db.actions(['pending', 'draft_only']);
    const gl = Object.fromEntries(groups(cfg().permissions).map((g) => [g.id, g.label]));
    const me = db.me();
    const ppl = db.people();
    const names = new Map([[me.id, me.name], ...ppl.map((p) => [p.id, p.name])]);
    const info = org();
    const voice = cfg().org?.voice ?? {};
    return ppl.map((p) => {
      const o = info.get(p.id);
      // Position suggests a trust group: above you Executive, below you My team.
      const suggested = o.direction === 'upward' ? 'executive' : o.direction === 'downward' ? 'team' : null;
      return {
        ...p,
        ...o,
        voice: voice[o.direction] ?? null,
        trusted: !!p.trusted,
        external: !!p.external,
        group_label: gl[p.trust_group] ?? p.trust_group,
        reports_to_name: p.reports_to ? names.get(p.reports_to) ?? null : null,
        suggested_group: suggested && suggested !== p.trust_group ? suggested : null,
        suggested_label: suggested ? gl[suggested] ?? suggested : null,
        guess: p.guess ? JSON.parse(p.guess) : null,
        open: open.filter((c) => c.person_id === p.id).map((c) => c.title),
        drafts: pend.filter((a) => a.person_id === p.id).length,
      };
    });
  }

  /** Set a reporting line; refuses loops. managerId null = not known; 'external' = outside the company. */
  function setReportsTo(id, managerId) {
    const me = db.me();
    const person = id === me.id ? me : db.person(id);
    if (!person) throw new Error('No such person.');
    if (managerId === 'external') {
      if (person.is_me) throw new Error('You are inside the company.');
      db.updatePerson(id, { reports_to: null, external: 1 });
    } else {
      const mid = managerId === null || managerId === '' ? null : Number(managerId);
      if (mid !== null) {
        if (mid === id) throw new Error('Someone cannot report to themselves.');
        const all = new Map([me, ...db.people()].map((p) => [p.id, p]));
        if (!all.has(mid)) throw new Error('No such manager.');
        for (let p = all.get(mid), seen = new Set(); p; seen.add(p.id), p = all.get(p.reports_to)) {
          if (p.id === id) throw new Error(`That would make a loop: ${all.get(mid).name} already reports up to ${person.name}.`);
          if (seen.has(p.id)) break;
        }
      }
      db.updatePerson(id, { reports_to: mid, external: 0 });
    }
    db.setMeta('org_confirmed', '');
  }

  /** Title, department or manual level for a person (or you). Any change asks for confirmation again. */
  function setOrgDetails(id, f) {
    const me = db.me();
    const person = id === me.id ? me : db.person(id);
    if (!person) throw new Error('No such person.');
    const u = {};
    if (f.role !== undefined) u.role = String(f.role ?? '').trim() || null;
    if (f.department !== undefined) u.department = String(f.department ?? '').trim() || null;
    if (f.level !== undefined) u.level = f.level === null || f.level === '' ? null : Number(f.level);
    db.updatePerson(id, u);
    db.setMeta('org_confirmed', '');
  }

  function orgView() {
    const me = db.me();
    const pic = orgPicture(me, db.people(), cfg().org ?? {});
    return { me: { id: me.id, name: me.name, role: me.role === 'You' ? null : me.role }, lists: pic.lists, confirmed: db.meta('org_confirmed') || null };
  }

  /**
   * Save the org as you arranged it: lists of ids per department (or Outside).
   * Position in a list is the reporting order.
   */
  function arrangeOrg(lists, { keepConfirmed = false } = {}) {
    const me = db.me();
    const known = new Set([me.id, ...db.people().map((p) => p.id)]);
    const seen = new Set();
    for (const l of lists ?? []) {
      const dep = l.outside ? null : String(l.department ?? '').trim() || null;
      (l.ids ?? []).forEach((raw, i) => {
        const id = Number(raw);
        if (!known.has(id) || seen.has(id)) throw new Error('The org lists name someone twice or someone unknown.');
        if (id === me.id && l.outside) throw new Error('You are inside the company.');
        seen.add(id);
        db.placePerson(id, dep, !!l.outside, i);
      });
    }
    // Adding someone at the end of a list keeps the chart confirmed; any reorder asks again.
    if (!keepConfirmed) db.setMeta('org_confirmed', '');
  }

  function confirmOrg() {
    const when = new Date().toISOString();
    db.setMeta('org_confirmed', when);
    const l = orgPicture(db.me(), db.people(), cfg().org ?? {}).lists;
    db.log({ actor: 'you', event: 'org chart confirmed', detail: l.map((x) => `${x.outside ? 'Outside' : x.department ?? 'No department'}: ${x.people.length}`).join(' · ') });
  }

  /**
   * Turn new mail into tasks. `messages` come from Outlook or .eml files; `mailbox`
   * is who Outlook says you are ({name, email, title}). Mail is only read, never changed.
   */
  function checkMail(messages, mailbox = {}, { dryRun = false } = {}) {
    const c = cfg();
    const mc = c.mail ?? {};
    const me = db.me();
    const full = mailbox.name ? [mailbox.name, mailbox.name.split(/[\s,]+/).filter(Boolean)[0]] : [];
    const meCtx = {
      names: [...new Set([c.relay.owner, me.name, ...full, ...(mc.my_names ?? [])].filter(Boolean))],
      emails: [mailbox.email, ...(mc.my_addresses ?? [])].filter(Boolean),
      title: (me.role && me.role !== 'You' ? me.role : null) ?? mailbox.title ?? null,
    };
    const muted = new Set(db.mailMutes().map((m) => m.key));
    const people = peopleView();
    let added = 0, updated = 0, seen = 0;
    const preview = [];
    const previewKeys = new Set();
    const sorted = [...(messages ?? [])].sort((a, b) => String(a.received).localeCompare(String(b.received)));
    for (const raw of sorted) {
      const m = { ...raw, to: [].concat(raw.to ?? []), cc: [].concat(raw.cc ?? []) };
      if (!m.id || (!dryRun && db.mailSeen(m.id))) continue;
      seen++;
      const v = judge(m, { me: meCtx, people, mailCfg: mc, orgCfg: c.org ?? {}, muted });
      const key = threadKey(m);
      const ask = v.task ? extractAsk(m) : null;
      const reason = v.task ? `${v.why}: “${m.subject || '(no subject)'}”` : null;
      if (dryRun) {
        const again = v.task && (previewKeys.has(key) || db.commitmentByThread(key));
        if (v.task) previewKeys.add(key);
        preview.push({ updates_existing: !!again, from: m.from_name || m.from_email, title_from_outlook: m.from_title ?? null, subject: m.subject, received: m.received,
          task: v.task, skip: v.skip ?? null, would_be: v.task ? (ask ? `${v.who.split(/\s+/)[0]}: ${ask}` : `Reply to ${v.who}: ${cleanSubject(m.subject)}`) : null, reason });
        continue;
      }
      if (!v.task) { db.markMailSeen(m.id, 'skip: ' + v.skip); continue; }
      const prev = db.commitmentByThread(key);
      if (prev) {
        // One task per thread: a reply updates it, and reopens it if you had ticked it off before this mail.
        const reopen = !!prev.done_at && m.received && m.received > prev.done_at;
        db.bumpMailCommitment(prev.id, { reason, mail_at: m.received, reopen });
        db.log({ actor: 'Relay', event: reopen ? 'mail task reopened' : 'mail task updated', subject: prev.title, detail: reason });
        db.markMailSeen(m.id, 'updated ' + prev.id);
        updated++;
        continue;
      }
      const proj = classify(`${m.subject}\n${m.body}`, c.projects, c.actuarialKeywords)?.project ?? 'Other';
      const title = ask ? `${v.who.split(/\s+/)[0]}: ${ask}` : `Reply to ${v.who}: ${cleanSubject(m.subject)}`;
      const id = db.addMailCommitment({ title, project: proj, type: 'Communication', person_id: v.person?.id ?? null, reason, thread_key: key,
        mail_from: norm(m.from_email || m.from_name), mail_at: m.received, mail_subject: m.subject });
      db.log({ actor: 'Relay', event: 'task from mail', subject: title, detail: reason });
      db.markMailSeen(m.id, 'task ' + id);
      added++;
    }
    if (dryRun) return { me: meCtx, seen, preview };
    db.setMeta('mail_checked', now().toISOString());
    if (added || updated) db.log({ actor: 'Relay', event: 'mail checked', detail: `${seen} new messages · ${added} tasks added · ${updated} updated` });
    return { seen, added, updated };
  }

  /** "Not a priority": drop the task and stop making tasks from that sender. */
  function notPriority(id) {
    const t = db.commitment(id);
    if (!t || t.source !== 'mail') throw new Error('Only tasks made from mail can be marked this way.');
    db.muteMail(t.mail_from, t.reason?.split(' (')[0] ?? t.mail_from);
    db.deleteCommitment(id);
    db.log({ actor: 'you', event: 'not a priority', subject: t.title, detail: `No more tasks from ${t.mail_from}` });
  }

  return { checkMail, notPriority, setProjects, moveTask, cfg, db, now, today, allRoutines, addCommitment, queueAction, decide, addRoutine, respondIdea, setPriorities, peopleView, weekPriorities, setReportsTo, orgView, confirmOrg, setOrgDetails, arrangeOrg };
}
