import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importExport, loadImported, unzipEntry } from '../lib/claudeai.js';
import { listSessions } from '../lib/sessions.js';
import { loadConfig } from '../lib/config.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ZIP = path.join(ROOT, 'test', 'fixtures', 'claude-ai', 'export.zip');

test('claude.ai export: chats keep their real titles and become readable transcripts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cai-'));
  assert.deepEqual(importExport(fs.readFileSync(ZIP), dir), { count: 2 }); // the empty chat is skipped
  const { chats } = loadImported(dir);
  const c = chats.find((x) => x.title === 'Quantifying economic benefits of rate plan');
  assert.ok(c);
  assert.match(fs.readFileSync(c.file, 'utf8'), /quantify the economic benefit/);
  // conversations.json on its own works too
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'cai-'));
  assert.equal(importExport(unzipEntry(fs.readFileSync(ZIP), 'conversations.json'), dir2).count, 2);
  assert.throws(() => importExport(Buffer.from('PK nonsense'), dir2), /not a readable .zip/);
});

test('imported chats appear as sessions: actuarial ones checked, others unchecked, with a claude.ai link', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cai-'));
  importExport(fs.readFileSync(ZIP), dir);
  const cfg = { ...loadConfig(path.join(ROOT, 'config')), claudeHome: path.join(ROOT, 'test', 'fixtures', 'claude') };
  const all = listSessions(cfg, { imported: loadImported(dir).chats, all: true });
  const rate = all.find((s) => s.title === 'Quantifying economic benefits of rate plan');
  assert.equal(rate.source, 'claude.ai');
  assert.equal(rate.included, true);
  assert.equal(rate.url, 'https://claude.ai/chat/11111111-2222-3333-4444-555555555555');
  assert.equal(all.find((s) => s.title === 'Birthday gift ideas').included, false);
});

test('other export layouts: chats under a key, a map by id, JSON Lines, and title/messages/role names', async () => {
  const { findChats } = await import('../lib/claudeai.js');
  const chat = { id: 'x1', title: 'Rate plan', messages: [{ role: 'user', content: 'Quantify it' }] };
  assert.equal(findChats(JSON.stringify({ conversations: [chat] })).length, 1);
  assert.equal(findChats(JSON.stringify({ meta: { v: 2 }, data: { items: [chat] } })).length, 1);
  assert.equal(findChats(JSON.stringify({ x1: chat, x2: { ...chat, id: 'x2' } })).length, 2);
  assert.equal(findChats([chat, { ...chat, id: 'x2' }].map((c) => JSON.stringify(c)).join('\n')).length, 2);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cai-'));
  assert.equal(importExport(Buffer.from(JSON.stringify({ conversations: [chat] })), dir).count, 1);
  assert.equal(loadImported(dir).chats[0].title, 'Rate plan');
  assert.throws(() => findChats(JSON.stringify({ account: {}, settings: [1] })), /It holds an object with keys account, settings/);
});

// A minimal .zip writer (stored entries) for building test exports.
import zlib from 'node:zlib';
function makeZip(files) {
  const locals = [], dir = [];
  let off = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const nm = Buffer.from(name), crc = zlib.crc32(data);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(nm.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(off, 42);
    locals.push(h, nm, data); dir.push(c, nm); off += 30 + nm.length + data.length;
  }
  const cd = Buffer.concat(dir), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(dir.length / 2, 8); e.writeUInt16LE(dir.length / 2, 10);
  e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, e]);
}
const chat = (id, title) => ({ uuid: id, name: title, created_at: '2026-11-01T10:00:00Z', chat_messages: [{ sender: 'human', text: 'Quantify the rate plan', content: [{ type: 'text', text: 'Quantify the rate plan' }] }] });
const manifest = (files) => JSON.stringify({ instructions: 'Chats are in data_files', created_at: '2026-12-01', total_files: files.length, data_files: files, version: 2 });

test('a conversations.json that lists data files: chats are read from those files, in the same .zip', () => {
  const zip = makeZip({
    'conversations.json': manifest(['conversations/part-0001.jsonl', { path: 'conversations/part-0002.json.gz' }]),
    'conversations/part-0001.jsonl': [chat('a1', 'Reserve review'), chat('a2', 'Loss triangle')].map((c) => JSON.stringify(c)).join('\n'),
    'conversations/part-0002.json.gz': zlib.gzipSync(JSON.stringify([chat('a3', 'IBNR check'), chat('a1', 'Reserve review')])),
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cai-'));
  assert.equal(importExport(zip, dir).count, 3); // a1 appears twice, kept once
  assert.deepEqual(loadImported(dir).chats.map((c) => c.title).sort(), ['IBNR check', 'Loss triangle', 'Reserve review']);
});

test('an export split over several .zip files: all of them together import; one alone says what is missing', () => {
  const one = makeZip({ 'conversations.json': manifest(['data/chats-1.json', 'data/chats-2.json']), 'data/chats-1.json': JSON.stringify([chat('b1', 'Pricing memo')]) });
  const two = makeZip({ 'data/chats-2.json': JSON.stringify([chat('b2', 'Experience study')]) });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cai-'));
  assert.equal(importExport([one, two], dir).count, 2);
  assert.deepEqual(importExport(one, dir), { count: 1, missing: ['chats-2.json'] }); // imports what it has, says what is missing
  assert.throws(() => importExport(Buffer.from(manifest(['data/chats-1.json'])), dir), /only the export's table of contents\. Your chats are in chats-1\.json/);
  // the earlier import is still there after a failed one
  assert.equal(loadImported(dir).chats.length, 1);
});

test('the claude.ai layout: conversations.json lists .zip files beside it; only the chat ones are needed', () => {
  const toc = manifest(['light_metadata-000.zip', 'projects-000.zip', 'memories-000.zip', 'conversations-000.zip', 'frames-000.zip']);
  const convZip = makeZip({ 'conversations-000.jsonl': [chat('c1', 'Reserve review'), chat('c2', 'IBNR check')].map((c) => JSON.stringify(c)).join('\n') });
  const projZip = makeZip({ 'projects-000.jsonl': JSON.stringify({ uuid: 'p1', name: 'Pricing', docs: [] }) });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cai-'));
  // conversations.json and the .zip files picked together (projects etc. not needed)
  const picked = [{ name: 'conversations.json', buf: Buffer.from(toc) }, { name: 'conversations-000.zip', buf: convZip }, { name: 'projects-000.zip', buf: projZip }];
  assert.deepEqual(importExport(picked, dir), { count: 2 });
  // the one .zip claude.ai gave, with the others nested inside it
  assert.equal(importExport(makeZip({ 'conversations.json': toc, 'conversations-000.zip': convZip }), dir).count, 2);
  // conversations.json on its own names the file that holds the chats
  assert.throws(() => importExport([{ name: 'conversations.json', buf: Buffer.from(toc) }], dir), /Your chats are in conversations-000\.zip, which Relay didn't get/);
  // the table of contents can be called manifest-<…>.json
  const mf = 'manifest-1234-2026-12-07-23-44-25.json';
  assert.deepEqual(importExport([{ name: mf, buf: Buffer.from(toc) }, { name: 'conversations-000.zip', buf: convZip }], dir), { count: 2 });
  assert.throws(() => importExport([{ name: mf, buf: Buffer.from(toc) }], dir), /table of contents\. Your chats are in conversations-000\.zip.*lists these files: light_metadata-000\.zip/);
});

test('a table of contents alone: the error carries its own note and any download links', () => {
  const toc = JSON.stringify({ instructions: 'Download each data file from the export page.', data_files: [{ name: 'conversations-000.zip', url: 'https://example.com/c.zip' }, 'projects-000.zip'] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cai-'));
  try { importExport([{ name: 'manifest-1.json', buf: Buffer.from(toc) }], dir); assert.fail('should not import'); }
  catch (e) {
    assert.match(e.message, /Download that file.*The export's own note says: "Download each data file from the export page\."/);
    assert.deepEqual(e.links, [{ name: 'conversations-000.zip', url: 'https://example.com/c.zip' }]);
  }
});

test('pasted text: chat links become sessions, the rest is kept as notes, and the export wins for the same chat', async () => {
  const { savePasted, loadPasted, chatsInText } = await import('../lib/claudeai.js');
  const text = [
    '## Reserving',
    '- [Q3 IBNR review](https://claude.ai/chat/11111111-2222-3333-4444-555555555555) (2026-10-02)',
    '  Checked the tail factors against the 2024 study.',
    '2. Rate plan memo — https://claude.ai/chat/aaaaaaaa-2222-3333-4444-555555555555',
    '',
    'Memory: J prefers chain-ladder with Bornhuetter-Ferguson for immature years.',
  ].join('\n');
  const chats = chatsInText(text, '2026-12-08T00:00:00Z');
  assert.deepEqual(chats.map((c) => [c.title, c.created]), [['Q3 IBNR review', '2026-10-02'], ['Rate plan memo', '2026-12-08T00:00:00Z']]);
  assert.match(chats[0].lastReply, /tail factors/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cai-'));
  assert.deepEqual(savePasted(text, dir), { chats: 2, chars: text.length, titles: ['Q3 IBNR review', 'Rate plan memo'] });
  assert.match(loadPasted(dir).text, /Bornhuetter-Ferguson/);
  // A data export with the same chat: its fuller record wins; the other pasted chat stays.
  importExport(fs.readFileSync(ZIP), dir);
  const all = loadImported(dir).chats;
  assert.equal(all.filter((c) => c.uuid === '11111111-2222-3333-4444-555555555555').length, 1);
  assert.ok(!all.find((c) => c.uuid === '11111111-2222-3333-4444-555555555555').pasted);
  assert.ok(all.find((c) => c.title === 'Rate plan memo'));
  // Saving empty text clears the paste.
  assert.deepEqual(savePasted('  ', dir).chats, 0);
  assert.equal(loadPasted(dir).text, '');
});

test('pasted answers to the memory prompt: conversations are found in the layouts Claude tends to use', async () => {
  const { chatsInText } = await import('../lib/claudeai.js');
  const get = (t) => chatsInText(t, 'NOW').map((c) => [c.title, c.created, c.topic, c.lastReply.slice(0, 20)]);
  // Topic headings, then **bold** titles with a date and a summary; facts above stay notes.
  assert.deepEqual(get([
    '## Role and work', '- **Role:** Director of Analytics', '',
    '## Work-related conversations', '### Reserving',
    '**Q3 IBNR review** (Oct 2, 2026) — Reviewed tail factors against the 2024 study.', '',
    '### Pricing', '1. **Rate plan memo** – Drafted the memo on the rate plan.',
  ].join('\n')), [['Q3 IBNR review', '2026-10-02', 'Reserving', 'Reviewed tail factor'], ['Rate plan memo', 'NOW', 'Pricing', 'Drafted the memo on ']]);
  // The layout the copied prompt asks for: ### title, date, summary.
  assert.deepEqual(get(['## Conversations', '### Severity study', '2026-11-20', 'Built severity curves by limit.', '- Compared against ISO', '## Preferences', '- Concise answers'].join('\n')),
    [['Severity study', '2026-11-20', null, 'Built severity curve']]);
  // Labels, and a plain list under a sessions heading.
  assert.deepEqual(get('**Title:** Forecast refresh\n**Date:** 2026-11-20\n**Summary:** Updated with October actuals.').map((c) => c[0]), ['Forecast refresh']);
  assert.deepEqual(get('## Work sessions\n- Standard market strategy — Compared growth options.\n- Reserve committee prep: Built talking points.').map((c) => c[0]), ['Standard market strategy', 'Reserve committee prep']);
  // Memory facts alone make no sessions.
  assert.deepEqual(get('## Work\n- **Role:** Director of Analytics\n- Prefers chain-ladder'), []);
});

test('pasted text copied off the page, with no Markdown left: headings and titles are worked out from the layout', async () => {
  const { chatsInText } = await import('../lib/claudeai.js');
  const t = ['What I remember about you', '', 'Work', 'Director of Analytics. Works on reserving.', '',
    'Work-related conversations', '', 'Reserve committee talking points', '2026-12-02', 'Built talking points on the IBNR change.', '',
    'Workers comp loss trend', '', 'Compared frequency trend by state', '', 'Rate plan memo', 'Drafted the rate plan memo.'].join('\n');
  assert.deepEqual(chatsInText(t, 'NOW').map((c) => [c.title, c.created, c.lastReply]), [
    ['Reserve committee talking points', '2026-12-02', 'Built talking points on the IBNR change.'],
    ['Workers comp loss trend', 'NOW', 'Compared frequency trend by state'],
    ['Rate plan memo', 'NOW', 'Drafted the rate plan memo.'],
  ]);
});

test('pasted chats grouped under headings named like your projects: titles verbatim, Other does not override keywords', async () => {
  const { chatsInText } = await import('../lib/claudeai.js');
  const { listSessions } = await import('../lib/sessions.js');
  const text = ['# What I learned about you', '- Works on rate filings', '',
    '## Marital Neutral', '### CDI_marital status (v2)', 'Compared marital-neutral factors.', '',
    '## Other', '### **CDI marital status**', 'Checked the CDI marital split.', '',
    '## BI/PD limit severity', '- **"PD $15k limit — severity"** – Ran the $15k cut.'].join('\n');
  const chats = chatsInText(text, 'NOW', ['Marital Neutral', 'BI/PD limit severity', 'Other']);
  assert.deepEqual(chats.map((c) => [c.title, c.topic]), [
    ['CDI_marital status (v2)', 'Marital Neutral'], ['CDI marital status', 'Other'], ['PD $15k limit — severity', 'BI/PD limit severity']]);
  const cfg = { relay: {}, claudeHome: '/nonexistent', manualSessions: [], actuarialKeywords: [],
    projects: [{ name: 'Marital Neutral', keywords: [] }, { name: 'BI/PD limit severity', keywords: [] }, { name: 'Other', keywords: [] }] };
  const s = listSessions(cfg, { all: true, imported: chats.map((c) => ({ ...c, prompts: c.prompts })) });
  assert.equal(s.find((x) => x.title === 'CDI marital status').project, 'Marital Neutral'); // filed under Other, sorted by keywords
  assert.equal(s.find((x) => x.title === 'PD $15k limit — severity').project, 'BI/PD limit severity');
});

test('the memory paste layout: topic headings about a project, each conversation a ### with notes under it', async () => {
  const { chatsInText, projectFor } = await import('../lib/claudeai.js');
  const { listSessions } = await import('../lib/sessions.js');
  assert.equal(projectFor('Monthly indication cycle', ['Monthly cycle', 'Other']), 'Monthly cycle');
  assert.equal(projectFor('Other topics', ['Other']), null);
  const text = ['# What I learned about you', '', '## Work context', '- Director of Analytics', '',
    '## Monthly indication cycle', '', '### Cohort indication',
    'Replacing rolling-12 rate adequacy with a Kalman filter/smoother on written-policy-month ultimate LRs for Advantage and Savings.', '',
    '- The estimate borrows from neighboring cohorts on both sides instead of using a traditional complement.',
    '- Plan: win the boss over with a backtest against rolling-12.',
    '- **Retention:** about 60% on annual policies, about 40% on semiannual.', '',
    '### Triangle stability review', 'Checked the incurred triangles.', '',
    '## BI/PD limit severity', '- BI is written unprofitably and is about 1/3 of premium.'].join('\n');
  const names = ['BI/PD limit severity', 'Monthly cycle', 'Other'];
  const chats = chatsInText(text, 'NOW', names);
  assert.deepEqual(chats.map((c) => c.title), ['Cohort indication', 'Triangle stability review']); // facts under a project heading are not sessions
  assert.match(chats[0].lastReply, /Kalman filter.*backtest against rolling-12.*Retention/);
  const cfg = { relay: {}, claudeHome: '/nonexistent', manualSessions: [], actuarialKeywords: [], projects: names.map((name) => ({ name, keywords: [] })) };
  const s = listSessions(cfg, { all: true, imported: chats });
  assert.equal(s.find((x) => x.title === 'Cohort indication').project, 'Monthly cycle');
});

test('"## Conversations" followed by same-level category headings: every category keeps its conversations', async () => {
  const { chatsInText } = await import('../lib/claudeai.js');
  const text = ['# What Claude learned this week', '', '## Conversations', '', '## Marital Neutral', '', '### Rating factor removal', 'Removing a rating factor.', '- A detail.', '',
    '## Monthly indication cycle', '', '### Cohort indication', 'A smoother on cohort loss ratios.', '- **Retention:** about 60%.', '',
    '## Loss Development', '', 'No chats this week.', '', '## Other', '', '### Side project (personal)', '- An app idea.', '',
    '## Not yet matched', '', '**Titles with no saved details:**', '- ILF script', '- Another title'].join('\n');
  for (const names of [[], ['Monthly cycle', 'Other'], ['Marital Neutral', 'Monthly cycle', 'Other']]) {
    assert.deepEqual(chatsInText(text, 'NOW', names).map((c) => [c.title, c.topic]), [
      ['Rating factor removal', 'Marital Neutral'], ['Cohort indication', 'Monthly indication cycle'], ['Side project (personal)', 'Other']]);
  }
});
