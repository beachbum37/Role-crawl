import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRelay } from '../lib/relay.js';
import { keepMeeting, matchPerson, isMe, twoSentences, readOtterAnswer, otterArgs, otterPrompt, otterListPrompt, readOtterList, matchCalendar, isOneOnOne, titleKeywords, prepQuestion, prepVerdict } from '../lib/meetings.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = path.join(ROOT, 'config');
const fresh = () => fs.mkdtempSync(path.join(os.tmpdir(), 'relay-meet-'));
const NOW = new Date(2026, 11, 10, 16);
const mk = () => createRelay({ configDir: CONFIG, dataDir: fresh(), now: () => NOW });
const MC = { min_attendees: 2, skip_subjects: ['hold', 'focus time', 'lunch'] };
const at = (h, m = 0) => new Date(2026, 11, 10, h, m).toISOString();
const meeting = (o = {}) => ({ id: 'g1@' + at(10), subject: 'BI severity limits review', start: at(10), end: at(11), organizer: 'Isaac Cho',
  attendees: [{ name: 'Isaac Cho', email: 'isaac@x.com' }, { name: 'J', email: 'j@x.com' }], body: '', ...o });

test('which calendar entries count as meetings', () => {
  assert.deepEqual(keepMeeting(meeting(), MC), { keep: true });
  assert.equal(keepMeeting(meeting({ all_day: true }), MC).skip, 'all-day');
  assert.equal(keepMeeting(meeting({ canceled: true }), MC).skip, 'cancelled');
  assert.equal(keepMeeting(meeting({ declined: true }), MC).skip, 'declined');
  assert.equal(keepMeeting(meeting({ attendees: [{ name: 'J' }] }), MC).skip, 'no other attendees');
  assert.equal(keepMeeting(meeting({ subject: 'Hold for Q4 close' }), MC).skip, 'skip word in title');
  assert.equal(keepMeeting(meeting({ subject: 'Focus time' }), MC).skip, 'skip word in title');
  assert.ok(keepMeeting(meeting({ subject: 'Stakeholder review' }), MC).keep); // "hold" inside a word doesn't count
  assert.equal(prepVerdict(meeting({ subject: 'Actuarial team sync', start: new Date(Date.now() + 864e5).toISOString(), end: new Date(Date.now() + 9e7).toISOString(), attendees: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] }), { prep_skip_subjects: ['team sync'] }).why, 'no-prep word in title');
});

test('names: People cards, you, and two sentences', () => {
  const people = [{ id: 1, name: 'Isaac Cho' }, { id: 2, name: 'Chandah' }, { id: 3, name: 'Ana Ruiz' }, { id: 4, name: 'Ana Bell' }];
  assert.equal(matchPerson('Isaac Cho', people).id, 1);
  assert.equal(matchPerson('isaac', people).id, 1);
  assert.equal(matchPerson('Chandah P.', people).id, 2);
  assert.equal(matchPerson('Ana', people), null); // two Anas: don't guess
  assert.equal(matchPerson('Speaker 2', people), null);
  assert.ok(isMe('J', ['J', 'J Smith']) && isMe('j smith', ['J Smith']) && !isMe('Isaac', ['J']));
  assert.equal(twoSentences('One. Two! Three? Four.'), 'One. Two!');
  assert.equal(twoSentences('No full stop'), 'No full stop');
});

test('Otter lookups may use only the Otter connector', () => {
  const args = otterArgs({ relay: {}, meetings: { otter_server: 'claude_ai_Otter_ai' } });
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'mcp__claude_ai_Otter_ai');
  assert.match(args[args.indexOf('--disallowedTools') + 1], /Bash.*Write.*WebFetch/);
  const p = otterPrompt(meeting(), { owner: 'J', myNames: ['J', 'J Smith'] });
  assert.match(p, /Read only/);
  assert.match(p, /exactly two sentences/);
  assert.match(p, /created on 2026\/12\/10/);
});

test('reading Otter’s answer: speakers, primary speaker, and who owns each action item', () => {
  const people = [{ id: 1, name: 'Isaac Cho' }, { id: 2, name: 'Chandah' }];
  const r = readOtterAnswer({
    found: true, otter_id: 'abc', summary: 'We kept the 30/60 factors. Isaac sends the memo Friday. Extra sentence.',
    speakers: [{ name: 'Speaker 3', share: 50 }, { name: 'J', share: 20 }, { name: 'Isaac Cho', share: 60 }],
    primary_speaker: 'Isaac Cho',
    action_items: [{ owner: 'J', text: 'Send Isaac the severity exhibit' }, { owner: 'Isaac', text: 'Circulate the memo' }, { owner: 'Pat', text: 'Check the filing date' }, { owner: null, text: '' }],
  }, { people, myNames: ['J'] });
  assert.equal(r.summary, 'We kept the 30/60 factors. Isaac sends the memo Friday.');
  assert.deepEqual(r.speakers.map((s) => s.name), ['Isaac Cho', 'J']);
  assert.equal(r.primary_person_id, 1);
  assert.deepEqual(r.items.map((i) => [i.mine, i.person_id, i.owner]), [[true, null, 'J'], [false, 1, 'Isaac'], [false, null, 'Pat']]);
  assert.deepEqual(readOtterAnswer({ found: false, reason: 'not processed' }), { found: false, reason: 'not processed' });
  assert.equal(readOtterAnswer(null).found, false);
});

test('meetings flow: add from calendar, file Otter, your items become tasks, others stay on their card', () => {
  const r = mk();
  const isaac = r.db.addPerson({ name: 'Isaac Cho', trust_group: 'executive', verdict: 'nailed' });
  const chandah = r.db.addPerson({ name: 'Chandah', trust_group: 'peer', verdict: 'nailed' });
  const a = r.addMeetings([meeting(), meeting(), meeting({ id: 'g2', subject: 'Lunch', start: at(12), end: at(13) }), meeting({ id: 'g3', start: at(17), end: at(18) })], { name: 'Smith, J' });
  assert.equal(a.added, 1); // duplicate, lunch and a meeting not over yet are left out
  assert.deepEqual(a.skipped, { 'skip word in title': 1 });
  const m = r.db.meeting('g1@' + at(10));
  assert.equal(m.project, 'BI/PD limit severity');
  assert.equal(m.status, 'waiting');

  const ans = readOtterAnswer({ found: true, otter_id: 'o1', summary: 'Kept factors. Memo Friday.', primary_speaker: 'Isaac Cho', speakers: [{ name: 'Isaac Cho', share: 70 }],
    action_items: [{ owner: 'J', text: 'Send Isaac the severity exhibit' }, { owner: 'Chandah', text: 'Pull the standard market counts' }] }, { people: r.peopleView(), myNames: r.myNames() });
  assert.deepEqual(r.applyOtter(m.id, ans), { found: true, tasks: 1, journal: true });
  // The summary goes into the Journal once, for Claude memory.
  const j = r.db.journal().filter((e) => e.source === 'meeting:' + m.id);
  assert.equal(j.length, 1);
  assert.equal(j[0].day, '2026-12-10');
  assert.equal(j[0].auto, 1);
  assert.match(j[0].text, /^Meeting "BI severity limits review" at 10:00 AM \(BI\/PD limit severity\), led by Isaac Cho\. Kept factors\. Memo Friday\. Action items: Send Isaac the severity exhibit \(me\); Pull the standard market counts \(Chandah\)\.$/);
  assert.equal(r.journalMeeting(m.id), false);
  let v = r.meetingsView()[0];
  assert.equal(v.status, 'ready');
  assert.equal(v.speaker, isaac);
  assert.equal(v.speaker_name, 'Isaac Cho');
  assert.deepEqual(v.items.map((i) => [i.owner, i.owner_name]), [['me', 'You'], [chandah, 'Chandah']]);
  const task = r.db.commitments().find((c) => c.title === 'Send Isaac the severity exhibit');
  assert.equal(task.project, 'BI/PD limit severity');
  assert.equal(task.type, 'Communication');
  assert.equal(task.source, 'meeting:' + m.id);

  // People cards: what they led and what they owe.
  const pv = Object.fromEntries(r.peopleView().map((p) => [p.name, p]));
  assert.deepEqual(pv['Isaac Cho'].led.map((x) => x.subject), ['BI severity limits review']);
  assert.deepEqual(pv.Chandah.owes, ['Pull the standard market counts']);

  // Your pick of speaker sticks.
  r.setMeetingSpeaker(m.id, chandah);
  assert.equal(r.meetingsView()[0].speaker_name, 'Chandah');
  r.setMeetingSpeaker(m.id, 'me');
  assert.equal(r.meetingsView()[0].speaker, 'me');

  // Ticking your item ticks its task; others' items tick on the meeting.
  const [mine, theirs] = r.meetingsView()[0].items;
  r.setMeetingItemDone(mine.id, true);
  assert.ok(r.db.commitment(task.id).done_at);
  r.setMeetingItemDone(theirs.id, true);
  v = r.meetingsView()[0];
  assert.deepEqual(v.items.map((i) => i.done), [true, true]);
  assert.deepEqual(r.peopleView().find((p) => p.name === 'Chandah').owes, []);

  // Reassign: Chandah's item becomes yours (a task); yours goes to Isaac (task removed).
  r.setMeetingItemOwner(theirs.id, 'me');
  r.setMeetingItemOwner(mine.id, isaac);
  assert.ok(!r.db.commitment(task.id));
  assert.ok(r.db.commitments().some((c) => c.title === 'Pull the standard market counts'));
  assert.deepEqual(r.meetingsView()[0].items.map((i) => i.owner_name), ['Isaac Cho', 'You']);
});

test('no transcript: keeps waiting, then gives up after wait_hours', () => {
  const dataDir = fresh();
  const r = createRelay({ configDir: CONFIG, dataDir, now: () => NOW });
  r.addMeetings([meeting()]);
  const id = 'g1@' + at(10);
  r.applyOtter(id, { found: false, reason: 'not processed yet' });
  assert.equal(r.db.meeting(id).status, 'waiting');
  assert.equal(r.db.meeting(id).tries, 1);
  const late = createRelay({ configDir: CONFIG, dataDir, now: () => new Date(2026, 11, 11, 9) });
  late.addMeetings([meeting()]);
  late.applyOtter(id, { found: false, reason: 'nothing overlaps' });
  assert.equal(late.db.meeting(id).status, 'none');
  assert.equal(late.meetingsView()[0].reason, 'nothing overlaps');
});

test('server: Check meetings reads the calendar and asks Claude Code (Otter) for each transcript', async () => {
  const dir = fresh();
  const cfgDir = path.join(dir, 'config');
  fs.mkdirSync(cfgDir);
  for (const f of fs.readdirSync(CONFIG)) fs.copyFileSync(path.join(CONFIG, f), path.join(cfgDir, f));
  // A stand-in for the claude CLI that answers like the Otter lookup would.
  const fake = path.join(dir, 'fake-claude.mjs');
  fs.writeFileSync(fake, `#!/usr/bin/env node
let input = ''; process.stdin.on('data', (c) => { input += c; }); process.stdin.on('end', () => {
  const allowed = process.argv[process.argv.indexOf('--allowedTools') + 1];
  const ans = allowed !== 'mcp__claude_ai_Otter_ai' ? { found: false, reason: 'unexpected call' }
    : /^List /.test(input) ? { recordings: [
        { otter_id: 'ot1', title: 'Pricing sync', start: process.env.MS, end: process.env.ME },
        { otter_id: 'ot9', title: 'Severity tail check-in', start: process.env.ME, end: new Date(Date.parse(process.env.ME) + 15 * 60e3).toISOString(), gist: 'BI severity' },
        { otter_id: 'ot8', title: 'Call with the vet', start: process.env.ME, end: new Date(Date.parse(process.env.ME) + 10 * 60e3).toISOString() } ] }
    : /Otter recording id ot9/.test(input) ? { found: true, otter_id: 'ot9', summary: 'We checked the severity tail. J refits it Monday.', speakers: [], action_items: [] }
    : /Pricing sync/.test(input)
    ? { found: true, otter_id: 'ot1', summary: 'We agreed the BI limit factors. Isaac shares the memo Friday.', primary_speaker: 'Isaac Cho', speakers: [{ name: 'Isaac Cho', share: 60 }], action_items: [{ owner: 'J', text: 'Send the exhibit to Isaac' }, { owner: 'Isaac Cho', text: 'Share the memo' }] }
    : { found: false, reason: 'unexpected call' };
  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1' }));
  console.log(JSON.stringify({ type: 'result', session_id: 's1', result: JSON.stringify(ans) }));
});`);
  fs.chmodSync(fake, 0o755);
  const end = new Date(Date.now() - 3600e3), start = new Date(end.getTime() - 3600e3);
  const cal = path.join(dir, 'calendar.json');
  fs.writeFileSync(cal, JSON.stringify({ me: { name: 'J' }, meetings: [
    { id: 'm1', subject: 'Pricing sync', start: start.toISOString(), end: end.toISOString(), organizer: 'Isaac Cho', attendees: [{ name: 'Isaac Cho' }, { name: 'J' }] },
    { id: 'm2', subject: 'Lunch', start: start.toISOString(), end: end.toISOString(), attendees: [{ name: 'A' }, { name: 'B' }] },
  ] }));
  fs.writeFileSync(path.join(cfgDir, 'meetings.yaml'), fs.readFileSync(path.join(cfgDir, 'meetings.yaml'), 'utf8')
    .replace('enabled: false', 'enabled: true').replace('source: outlook', 'source: file').replace(/^file:.*$/m, `file: ${cal}`).replace(/check_every_minutes: \d+/, 'check_every_minutes: 0'));
  fs.writeFileSync(path.join(cfgDir, 'relay.yaml'), fs.readFileSync(path.join(cfgDir, 'relay.yaml'), 'utf8').replace(/command: claude\b/, `command: ${fake}`).replace(/phone:\n  enabled: true/, 'phone:\n  enabled: false'));
  const dataDir = path.join(dir, 'data');
  createRelay({ configDir: cfgDir, dataDir }).db.addPerson({ name: 'Isaac Cho', trust_group: 'executive', verdict: 'nailed' });
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server.js')], {
    env: { ...process.env, RELAY_CONFIG_DIR: cfgDir, RELAY_DATA_DIR: dataDir, PORT: String(port), HOME: dir, MS: start.toISOString(), ME: end.toISOString() },
  });
  try {
    await new Promise((res, rej) => {
      let out = '';
      child.stdout.on('data', (c) => { out += c; if (out.includes('Relay is running')) res(); });
      child.on('exit', () => rej(new Error('server exited: ' + out)));
      setTimeout(() => rej(new Error('server did not start')), 8000);
    });
    const post = (p, body) => fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Relay': '1' }, body: JSON.stringify(body) }).then((r) => r.json());
    const r = await post('/api/meetings/check', {});
    assert.equal(r.added, 1);
    assert.deepEqual(r.otter, { added: 1, matched: 1, not_work: 1 });
    assert.equal(r.summarised, 2);
    assert.equal(r.tasks, 1);
    assert.equal(r.journal, 2);
    const g = await (await fetch(`http://127.0.0.1:${port}/api/meetings`)).json();
    assert.deepEqual(g.meetings.map((x) => [x.subject, x.source]), [['Severity tail check-in', 'otter'], ['Pricing sync', 'outlook']]);
    assert.deepEqual(g.not_work.map((x) => x.title), ['Call with the vet']);
    const m = g.meetings[1];
    assert.equal(m.summary, 'We agreed the BI limit factors. Isaac shares the memo Friday.');
    assert.equal(m.speaker_name, 'Isaac Cho');
    assert.deepEqual(m.items.map((i) => i.owner_name), ['You', 'Isaac Cho']);
    const today = await (await fetch(`http://127.0.0.1:${port}/api/today`)).json();
    assert.ok(today.open.some((t) => t.title === 'Send the exhibit to Isaac'));
    const mem = await (await fetch(`http://127.0.0.1:${port}/api/memory`)).text();
    assert.match(mem, /Recent meetings[\s\S]*Pricing sync[\s\S]*led by Isaac Cho/);
    const journal = await (await fetch(`http://127.0.0.1:${port}/api/journal`)).json();
    assert.deepEqual(journal.filter((e) => e.source?.startsWith('meeting:')).map((e) => e.text.split(' at ')[0]).sort(), ['Meeting "Pricing sync"', 'Meeting "Severity tail check-in"']);
    assert.match(mem, /Journal[\s\S]*Meeting "Severity tail check-in"/);
  } finally {
    child.kill();
  }
});

test('Otter recordings off the calendar: matched ones are left alone, work ones added, the rest set aside', () => {
  const r = mk();
  const cal = [meeting(), meeting({ id: 'lunch', subject: 'Lunch', start: at(12), end: at(13) })];
  r.addMeetings(cal);
  const recs = readOtterList({ recordings: [
    { otter_id: 'a', title: 'BI severity limits review', start: at(10, 2), end: at(10, 58), gist: '' },       // the Outlook meeting
    { otter_id: 'b', title: 'Lunch chat', start: at(12, 5), end: at(12, 40) },                                // matches the skipped lunch
    { otter_id: 'c', title: 'Quick call with Dana', start: at(14), end: at(14, 20), gist: 'Talked through the loss development triangles' },
    { otter_id: 'd', title: 'Dentist', start: at(15), end: at(15, 15), gist: 'Rescheduled a cleaning' },
    { otter_id: 'e', title: 'Later', start: at(17), end: at(18) },                                           // not over yet
    { title: 'no id', start: at(9) },
  ] }, NOW.getTime());
  assert.deepEqual(recs.map((x) => x.otter_id), ['a', 'b', 'c', 'd']);
  assert.equal(matchCalendar(recs[0], cal).id, cal[0].id);
  assert.equal(matchCalendar(recs[2], cal), null);
  assert.deepEqual(r.addOtterRecordings(recs, cal), { added: 1, matched: 2, not_work: 1 });
  const c = r.db.meeting('otter:c');
  assert.equal(c.source, 'otter');
  assert.equal(c.otter_id, 'c');
  assert.ok(c.project !== 'Other' && r.cfg().projects.some((p) => p.name === c.project)); // a project keyword matched
  assert.equal(c.status, 'waiting');
  assert.match(otterPrompt(c), /Otter recording id c/);
  assert.deepEqual(r.notWorkRecordings().map((x) => x.title), ['Dentist']);
  // Run again: nothing new.
  assert.deepEqual(r.addOtterRecordings(recs, cal), { added: 0, matched: 2, not_work: 0 });
  // Summarised: its journal entry says it wasn't on the calendar.
  r.applyOtter('otter:c', readOtterAnswer({ found: true, otter_id: 'c', summary: 'Dana walks through the triangles. J reruns the tail factors.' }));
  assert.match(r.db.journal().find((e) => e.source === 'meeting:otter:c').text, /; not on your calendar\)/);
  // You can take a set-aside one in anyway.
  r.addOtterAnyway('d');
  assert.equal(r.db.meeting('otter:d').project, 'Other');
  assert.deepEqual(r.notWorkRecordings(), []);
  assert.match(otterListPrompt({ since: at(0), until: at(16) }), /Do not fetch transcripts/);
});

test('meeting prep: a Communication task for each group meeting in the next week, not one-on-ones', () => {
  const dataDir = fresh();
  const r = createRelay({ configDir: CONFIG, dataDir, now: () => NOW }); // Thu Dec 10, 4 PM
  const day = (d, h) => new Date(2026, 11, d, h).toISOString();
  const three = [{ name: 'Isaac Cho', email: 'isaac@x.com' }, { name: 'Dana Ruiz', email: 'dana@x.com' }, { name: 'J', email: 'j@x.com' }];
  const cal = [
    meeting({ id: 'p1@' + day(14, 10), subject: 'Weekly sync: BI severity limits', start: day(14, 10), end: day(14, 11), attendees: three }),
    meeting({ id: 'p2@' + day(11, 9), subject: 'Isaac / J 1:1', start: day(11, 9), end: day(11, 10), organizer: 'Isaac Cho', organizer_email: 'isaac@x.com', attendees: [three[0], three[2]] }),
    meeting({ id: 'p3@' + day(12, 9), subject: 'Focus time', start: day(12, 9), end: day(12, 11), attendees: three }),
    meeting({ id: 'p4@' + day(15, 9), subject: 'Loss development review', start: day(15, 9), end: day(15, 10), attendees: three, declined: true }),
    meeting({ id: 'p5@' + day(19, 9), subject: 'Too far out', start: day(19, 9), end: day(19, 10), attendees: three }),
    meeting(), // already over: summaries, not prep
  ];
  cal.push(meeting({ id: 'p6@' + day(14, 9), subject: 'Team Sync', start: day(14, 9), end: day(14, 10), attendees: three }));
  assert.ok(isOneOnOne(cal[1]) && !isOneOnOne(cal[0]));
  assert.ok(!isOneOnOne({ ...cal[1], attendees: [three[2], { name: 'Actuarial Team', group: true }] })); // a distribution list is a group
  assert.deepEqual(r.prepMeetings(cal), { added: 1, updated: 0, removed: 0 });
  const t = r.db.commitments().find((c) => c.source === 'prep');
  assert.equal(t.title, 'Prep for Weekly sync: BI severity limits');
  assert.equal(t.type, 'Communication');
  assert.equal(t.project, 'BI/PD limit severity');
  assert.match(t.reason, /^Meeting Mon, Dec 14, 10:00 AM · 3 invited$/);
  assert.match(t.ask, /^Prep me for "Weekly sync: BI severity limits" \(Monday, Dec 14, 10:00 AM, with Isaac Cho, Dana Ruiz, J\)\. Keywords: BI, severity, limits\./);
  assert.equal(r.today().open.find((x) => x.id === t.id).ask, t.ask); // the link's question reaches the page
  assert.deepEqual(r.prepMeetings(cal), { added: 0, updated: 0, removed: 0 }); // once per meeting

  // Moved within the same series id: the task follows. Cancelled: the open task goes.
  const moved = [{ ...cal[0], start: day(14, 13), end: day(14, 14) }];
  assert.deepEqual(r.prepMeetings(moved), { added: 0, updated: 1, removed: 0 });
  assert.match(r.db.commitment(t.id).reason, /1:00 PM/);
  assert.deepEqual(r.prepMeetings([{ ...moved[0], canceled: true }]), { added: 0, updated: 0, removed: 1 });
  assert.ok(!r.db.commitment(t.id));

  // A ticked prep task stays ticked; an open one goes once the meeting has started.
  r.prepMeetings(cal);
  const t2 = r.db.commitments().find((c) => c.source === 'prep');
  const later = createRelay({ configDir: CONFIG, dataDir, now: () => new Date(2026, 11, 14, 10, 30) });
  assert.deepEqual(later.prepMeetings([]), { added: 0, updated: 0, removed: 1 });
  r.prepMeetings(cal);
  const t3 = r.db.commitments().find((c) => c.source === 'prep');
  r.db.setCommitmentDone(t3.id, true);
  assert.equal(later.prepMeetings([]).removed, 0);
  assert.ok(r.db.commitment(t3.id) && !r.db.commitment(t2.id));
});

test('meeting titles as keywords', () => {
  assert.deepEqual(titleKeywords('RE: Weekly sync - BI/PD limit severity'), ['BI/PD', 'limit', 'severity']);
  assert.deepEqual(titleKeywords('Check-in'), ['Check-in']);
  assert.deepEqual(titleKeywords('Sync'), ['Sync']);
  assert.match(prepQuestion({ subject: 'Bottom-line forecast walkthrough', start: at(10), attendees: [] }), /^Prep me for "Bottom-line forecast walkthrough" \(Thursday, Dec 10, 10:00 AM\)\. Keywords: Bottom-line, forecast, walkthrough\./);
});
