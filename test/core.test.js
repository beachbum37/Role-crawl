import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRelay } from '../lib/relay.js';
import { check } from '../lib/permissions.js';
import { loadConfig } from '../lib/config.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = path.join(ROOT, 'config');
const fresh = () => fs.mkdtempSync(path.join(os.tmpdir(), 'relay-test-'));
const mk = () => createRelay({ configDir: CONFIG, dataDir: fresh(), now: () => new Date(2026, 11, 4, 9) });

test('permissions: regulators are draft only; unknown groups fall back to draft only', () => {
  const p = loadConfig(CONFIG).permissions;
  assert.equal(check(p, { trust_group: 'regulator' }, 'send').level, 'draft_only');
  assert.equal(check(p, { trust_group: 'executive' }, 'send').level, 'approve');
  assert.equal(check(p, { trust_group: 'nonsense' }, 'send').level, 'draft_only');
  assert.equal(check({ groups: { x: { send: 'never' } } }, { trust_group: 'x' }, 'send').level, 'never');
});

test('seed tasks load once; commitments link to named people', () => {
  const r = mk();
  assert.equal(r.db.commitments().length, 3);
  r.db.addPerson({ name: 'Isaac Newton', trust_group: 'executive' });
  r.addCommitment({ title: 'Send Isaac the PD results' });
  const c = r.db.commitments().at(-1);
  assert.equal(c.person, 'Isaac Newton');
  assert.equal(c.type, 'Communication');
});

test('approval check: queue, edit, approve, log; draft-only cannot be approved', () => {
  const r = mk();
  r.db.addPerson({ name: 'Isaac', trust_group: 'executive' });
  r.db.addPerson({ name: 'State DOI', trust_group: 'regulator' });
  const a = r.queueAction({ to: 'Isaac', subject: 'PD $15k', body: 'Draft', actor: 'test' });
  assert.equal(a.status, 'pending');
  r.decide(a.id, 'edit', { body: 'Edited draft' });
  const done = r.decide(a.id, 'approve');
  assert.equal(done.status, 'approved');
  assert.equal(done.body, 'Edited draft');
  const b = r.queueAction({ to: 'State DOI', body: 'Filing note', actor: 'test' });
  assert.equal(b.status, 'draft_only');
  assert.throws(() => r.decide(b.id, 'approve'), /Can't approve/);
  // a stranger gets a card in the default (draft-only) group
  assert.equal(r.queueAction({ to: 'New Person', body: 'Hi', actor: 'test' }).status, 'draft_only');
  const events = r.db.actionLog().map((l) => l.event);
  for (const e of ['drafted', 'edited', 'approved', 'person added']) assert.ok(events.includes(e), e);
  assert.ok(r.db.actionLog().some((l) => l.permission === 'Regulator · unknown: send = draft_only'));
});

test('Automate turns an idea into a routine or a commitment', () => {
  const r = mk();
  const a = r.respondIdea('isaac-draft', 'yes', '2026-12-04');
  assert.equal(a.created, 'routine');
  assert.ok(r.allRoutines().some((x) => x.title === 'Draft the weekly Isaac severity update' && x.cadence === 'weekly'));
  assert.equal(r.respondIdea('memo-template', 'yes', '2026-12-04').created, 'commitment');
  assert.throws(() => r.addRoutine({ title: 'BI ultimate selection', runs_as: 'agent', start_day: 5 }, 'x'), /stays manual/);
});

test('weekly priorities: prompt until confirmed, then rank by them', () => {
  const r = mk();
  assert.equal(r.today().askPriorities, true);
  r.setPriorities([{ text: 'Forecast', project: 'Bottom-line forecast' }]);
  const t = r.today();
  assert.equal(t.askPriorities, false);
  const mine = t.open.filter((x) => x.kind === 'commitment');
  assert.equal(mine[0].project, 'Bottom-line forecast');
});

test('MCP server lists tools and queues a draft into the same store', async () => {
  const dataDir = fresh();
  createRelay({ configDir: CONFIG, dataDir }).db.addPerson({ name: 'Chandah', trust_group: 'peer' });
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'mcp.js')], { env: { ...process.env, RELAY_DATA_DIR: dataDir, RELAY_CONFIG_DIR: CONFIG } });
  const out = [];
  let buf = '';
  child.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { out.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const msgs = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'relay_queue_draft', arguments: { to: 'Chandah', subject: 'Standard market', body: 'Weekly note' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'relay_today', arguments: {} } },
  ];
  child.stdin.end(msgs.map((m) => JSON.stringify(m)).join('\n') + '\n');
  await new Promise((res) => child.on('close', res));
  const byId = Object.fromEntries(out.map((m) => [m.id, m]));
  assert.equal(byId[1].result.serverInfo.name, 'relay');
  assert.deepEqual(byId[2].result.tools.map((t) => t.name).sort(), ['relay_action_log', 'relay_add_commitment', 'relay_people', 'relay_queue_draft', 'relay_today']);
  assert.match(byId[3].result.content[0].text, /waits in Approvals/);
  assert.match(byId[4].result.content[0].text, /Drafts waiting for approval: 1/);
  assert.equal(out.length, 4); // no reply to the notification
});

test('org chart: list order is the reporting sequence; arranging asks for confirmation again', () => {
  const r = mk();
  const me = r.db.me();
  assert.equal(me.name, 'J');
  assert.ok(!r.db.people().some((p) => p.is_me)); // never a card
  r.setOrgDetails(me.id, { role: 'Director, Pricing' });
  const isaac = r.db.addPerson({ name: 'Isaac', trust_group: 'unknown', verdict: 'nailed' });
  const ana = r.db.addPerson({ name: 'Ana', trust_group: 'unknown', verdict: 'nailed' });
  const bo = r.db.addPerson({ name: 'Bo', role: 'Product analyst', trust_group: 'unknown', verdict: 'nailed' });
  const doi = r.db.addPerson({ name: 'DOI', trust_group: 'regulator', verdict: 'nailed' });
  r.arrangeOrg([
    { department: 'Pricing', ids: [isaac, me.id, ana] },
    { department: 'Product', ids: [bo] },
    { outside: true, ids: [doi] },
  ]);
  const v = Object.fromEntries(r.peopleView().map((p) => [p.name, p]));
  assert.equal(v.Isaac.direction, 'upward');
  assert.equal(v.Ana.direction, 'downward');
  assert.equal(v.Bo.direction, 'peer'); // another department, junior title
  assert.equal(v.DOI.direction, 'external');
  assert.equal(v.Isaac.suggested_group, 'executive');
  assert.equal(v.Ana.suggested_group, 'team');
  assert.equal(v.DOI.suggested_group, null);
  const o = r.orgView();
  assert.deepEqual(o.lists.map((l) => l.department ?? (l.outside ? 'Outside' : '-')), ['Pricing', 'Product', 'Outside']);
  assert.deepEqual(o.lists[0].people, [isaac, me.id, ana]);
  assert.equal(o.confirmed, null);
  r.confirmOrg();
  assert.ok(r.orgView().confirmed);
  r.arrangeOrg([{ department: 'Pricing', ids: [me.id, isaac, ana] }]); // reorder: Isaac now below you
  assert.equal(r.orgView().confirmed, null);
  assert.equal(r.peopleView().find((p) => p.name === 'Isaac').direction, 'downward');
  assert.throws(() => r.arrangeOrg([{ department: 'X', ids: [ana, ana] }]), /twice/);
  assert.throws(() => r.arrangeOrg([{ outside: true, ids: [me.id] }]), /inside/);
});

test('older databases gain the org columns in place', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = fresh();
  const old = new DatabaseSync(path.join(dir, 'relay.db'));
  old.exec(`CREATE TABLE people (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    role TEXT, relationship TEXT, trust_group TEXT NOT NULL DEFAULT 'unknown', style TEXT, notes TEXT,
    trusted INTEGER NOT NULL DEFAULT 0, verdict TEXT, guess TEXT, evidence TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO people (name, created_at, updated_at) VALUES ('Isaac', 'x', 'x');`);
  old.close();
  const r = createRelay({ configDir: CONFIG, dataDir: dir });
  assert.equal(r.db.people()[0].name, 'Isaac');
  assert.equal(r.db.me().name, 'J');
});

test('org: unplaced people are slotted by title; direction drives permissions', async () => {
  const { orgPicture, titleLevel } = await import('../lib/org.js');
  const ocfg = loadConfig(CONFIG).org;
  assert.equal(titleLevel('Chief Actuary', ocfg), 90);
  assert.equal(titleLevel('VP, Product', ocfg), 70);
  assert.equal(titleLevel('Pricing analyst', ocfg), 20);
  assert.equal(titleLevel('', ocfg), null);
  const me = { id: 1, role: 'Director, Pricing & Analytics', department: 'Pricing & Analytics' };
  const ppl = [
    { id: 2, role: 'Chief Actuary', department: 'Actuarial' },
    { id: 3, role: 'Senior Director', reports_to: 1 },        // title says above me, line says below: line wins
    { id: 4, role: 'Product manager', department: 'Product' }, // no line: titles decide
    { id: 5, role: null },                                     // nothing to go on
    { id: 6, role: 'Examiner', external: 1 },
  ];
  const { info: o, lists } = orgPicture(me, ppl, ocfg);
  assert.equal(o.get(2).direction, 'upward'); // other department, much more senior title
  assert.equal(o.get(3).direction, 'downward'); // guessed line puts them in my list, below me
  assert.equal(o.get(3).department, 'Pricing & Analytics'); // inherited from me
  assert.deepEqual(lists[0].people, [1, 3]);
  assert.equal(o.get(4).direction, 'peer'); // junior title, other department: a peer, not a report
  assert.equal(o.get(5).direction, 'unknown');
  assert.equal(o.get(6).direction, 'external');
  // placed people keep their position whatever their title
  const placed = orgPicture({ ...me, rank: 0 }, [{ ...ppl[1], rank: 1 }], ocfg).info;
  assert.equal(placed.get(3).direction, 'downward');
  const flipped = orgPicture({ ...me, rank: 1 }, [{ ...ppl[1], rank: 0 }], ocfg).info;
  assert.equal(flipped.get(3).direction, 'upward');
  // a stricter direction rule wins over a looser trust group
  const p = loadConfig(CONFIG).permissions;
  const strict = { direction: { upward: { send: 'draft_only' } } };
  assert.equal(check(p, { trust_group: 'executive' }, 'send', 'upward', strict).level, 'draft_only');
  assert.match(check(p, { trust_group: 'executive' }, 'send', 'upward', ocfg).rule, /Executive · upward: send = approve/);
});

test('console access presets: edits only inside the work folder, never the shell', async () => {
  const { consoleTools, permPath } = await import('../lib/claude.js');
  assert.equal(permPath('/home/j/analysis/'), '//home/j/analysis/**');
  assert.equal(permPath('C:\\Users\\J\\analysis'), '//c/Users/J/analysis/**');
  const ro = consoleTools({});
  assert.deepEqual(ro.allowed, ['Read', 'Glob', 'Grep']);
  assert.ok(ro.denied.includes('Write') && ro.denied.includes('Bash'));
  const f = consoleTools({ access: 'files' }, '/home/j/analysis');
  assert.ok(f.allowed.includes('Write(//home/j/analysis/**)') && f.allowed.includes('Edit(//home/j/analysis/**)'));
  assert.ok(!f.denied.includes('Write') && f.denied.includes('WebFetch') && f.denied.includes('Bash'));
  const w = consoleTools({ access: 'files_and_web', disallowed_tools: [] }, '/home/j/analysis');
  assert.ok(w.allowed.includes('WebFetch') && w.denied.includes('Bash'));
  assert.throws(() => consoleTools({ access: 'files' }), /work_folder/);
});
