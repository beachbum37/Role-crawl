import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRelay } from '../lib/relay.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const fresh = () => createRelay({ configDir: path.join(ROOT, 'config'), dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'relay-')), now: () => new Date('2026-12-08T10:00:00') });

test('projects edited in Relay: add, rename (tasks follow), remove (tasks go to Other), Other always stays', () => {
  const r = fresh();
  const start = r.cfg().projects;
  const id = r.addCommitment({ title: 'Draft the standard market memo', project: 'Standard market strategy', type: 'Analysis' });
  const edited = start.filter((p) => p.name !== 'Other' && p.name !== 'Bottom-line forecast').map((p) => ({ ...p, was: p.name }));
  edited.find((p) => p.name === 'Standard market strategy').name = 'Standard market';
  edited.push({ name: 'Reserving', color: '#2f6fdf', keywords: 'IBNR, reserve, tail factor', was: null });
  r.setProjects(edited);
  const names = r.cfg().projects.map((p) => p.name);
  assert.deepEqual(names.slice(-2), ['Reserving', 'Other']);
  assert.ok(!names.includes('Bottom-line forecast'));
  assert.equal(r.db.commitment(id).project, 'Standard market');
  assert.deepEqual(r.cfg().projects.find((p) => p.name === 'Reserving').keywords, ['IBNR', 'reserve', 'tail factor']);
  // Scheduled routines in the config follow too: none points at a project that no longer exists.
  assert.ok(r.cfg().routines.every((x) => !x.project || names.includes(x.project)));
  assert.throws(() => r.setProjects([]), /at least one/);
});

test('task arrows move a task past its neighbour in the same box and priority group', () => {
  const r = fresh();
  const a = r.addCommitment({ title: 'First memo', project: 'Other', type: 'Communication' });
  r.addCommitment({ title: 'An analysis in between', project: 'Other', type: 'Analysis' });
  const b = r.addCommitment({ title: 'Second memo', project: 'Other', type: 'Communication' });
  const order = () => r.today().open.filter((x) => x.kind === 'commitment' && x.type === 'Communication').map((x) => x.id);
  const before = order();
  assert.ok(before.indexOf(a) < before.indexOf(b));
  // b moves up past whatever sits just above it in the Communication box
  const above = before[before.indexOf(b) - 1];
  const res = r.moveTask(b, -1);
  if (r.today().open.find((x) => x.id === above).st.pri === r.today().open.find((x) => x.id === b).st.pri) {
    assert.equal(res.moved, 1);
    const after = order();
    assert.ok(after.indexOf(b) < after.indexOf(above));
  } else assert.match(res.reason, /priorities/);
  assert.match(r.moveTask(order()[0], -1).reason ?? '', /top|priorities/);
});

test('sessions use your project list: a project name counts as a keyword, and a project you pick wins', async () => {
  const { classify, listSessions } = await import('../lib/sessions.js');
  const projects = [{ name: 'Marital Neutral', color: '#2f6fdf', keywords: [] }, { name: 'Other', color: '#6b7280', keywords: [] }];
  assert.equal(classify('Rerun the marital neutral factors for the filing', projects, [])?.project, 'Marital Neutral');
  assert.equal(classify('Birthday gift ideas', projects, []), null);

  const r = fresh();
  r.setProjects([...r.cfg().projects.map((p) => ({ ...p, was: p.name })), { name: 'Marital Neutral', color: '#2f6fdf', keywords: [] }]);
  const cfg = { ...r.cfg(), claudeHome: path.join(ROOT, 'test', 'fixtures', 'claude') };
  const all = listSessions(cfg, { all: true });
  const one = all[0];
  const picked = listSessions(cfg, { all: true, projectOf: new Map([[one.id, 'Marital Neutral']]) }).find((s) => s.id === one.id);
  assert.equal(picked.project, 'Marital Neutral');
  assert.equal(picked.picked, true);
  // a pick for a project that no longer exists falls back to keywords
  assert.equal(listSessions(cfg, { all: true, projectOf: new Map([[one.id, 'Gone']]) }).find((s) => s.id === one.id).picked, false);
  // pasted chats filed under a heading named like a project go there
  const chat = { uuid: 'note-1', title: 'Factor review', topic: 'marital neutral', prompts: ['Factor review'], lastReply: '', created: '2026-12-01', updated: '2026-12-01', pasted: true };
  assert.equal(listSessions(cfg, { all: true, imported: [chat] }).find((s) => s.id === 'cai-note-1').project, 'Marital Neutral');
});

test('a distinctive word of a project name files a session; generic words do not', async () => {
  const { classify } = await import('../lib/sessions.js');
  const projects = [{ name: 'Marital Neutral', keywords: [] }, { name: 'Monthly cycle', keywords: ['triangle'] }, { name: 'Other', keywords: [] }];
  assert.equal(classify('CDI marital status', projects, [])?.project, 'Marital Neutral');
  assert.equal(classify('Monthly budget check', projects, []), null);
  // a real keyword outweighs a name word
  assert.equal(classify('marital split in the triangle', [{ name: 'Marital Neutral', keywords: [] }, { name: 'Monthly cycle', keywords: ['triangle', 'loss triangle'] }], [])?.project, 'Monthly cycle');
});

test('threads listed in sessions-manual.yaml as Other are sorted by your projects too', async () => {
  const { listSessions } = await import('../lib/sessions.js');
  const cfg = { relay: {}, claudeHome: '/nonexistent', actuarialKeywords: [],
    manualSessions: [{ title: 'Kalman rate adequacy', summary: 'Excel demo of new-business loss ratio', project: 'Other', date: '2026-12-01' },
      { title: 'Standard program', summary: 'x', project: 'Standard market strategy', date: '2026-11-05' }],
    projects: [{ name: 'Rate adequacy', keywords: [] }, { name: 'Standard market strategy', keywords: [] }, { name: 'Other', keywords: [] }] };
  const s = listSessions(cfg, { all: true });
  assert.equal(s.find((x) => x.title === 'Kalman rate adequacy').project, 'Rate adequacy');
  assert.equal(s.find((x) => x.title === 'Standard program').project, 'Standard market strategy');
});

test('a common word in a project name does not file a session on its own ("development" is not Loss Development)', async () => {
  const { classify } = await import('../lib/sessions.js');
  const projects = [{ name: 'Loss Development', keywords: [] }, { name: 'Marital Neutral', keywords: [] }, { name: 'Other', keywords: [] }];
  assert.equal(classify('Development is moving to Claude Code', projects, []), null);
  assert.equal(classify('Rerun the loss development factors', projects, [])?.project, 'Loss Development');
});
