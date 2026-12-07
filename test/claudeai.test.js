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
