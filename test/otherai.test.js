import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detect, importOther, loadOther, savePastedOther, copilotCsv } from '../lib/otherai.js';

const up = (name, v) => ({ name, buf: Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)) });

test('ChatGPT export: titles, the branch you ended on, and a link back', () => {
  const conv = [{
    title: 'Loss triangle tail factor', create_time: 1765900000, update_time: 1765903600, conversation_id: 'abc-123', current_node: 'n3',
    mapping: {
      n0: { id: 'n0', message: null, parent: null, children: ['n1'] },
      n1: { id: 'n1', parent: 'n0', message: { author: { role: 'user' }, create_time: 1765900000, content: { content_type: 'text', parts: ['How should I pick a tail factor for the loss development triangle?'] } } },
      n2: { id: 'n2', parent: 'n1', message: { author: { role: 'assistant' }, create_time: 1765900100, content: { content_type: 'text', parts: ['An abandoned answer.'] } } },
      n3: { id: 'n3', parent: 'n1', message: { author: { role: 'assistant' }, create_time: 1765900200, content: { content_type: 'text', parts: ['Fit a curve to the age-to-age factors.'] } } },
    },
  }];
  const r = detect([up('conversations.json', conv)]);
  assert.equal(r.platform, 'chatgpt');
  assert.equal(r.chats[0].title, 'Loss triangle tail factor');
  assert.deepEqual(r.chats[0].msgs.map((m) => m.text), ['How should I pick a tail factor for the loss development triangle?', 'Fit a curve to the age-to-age factors.']);
  assert.equal(r.chats[0].url, 'https://chatgpt.com/c/abc-123');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-oai-'));
  assert.equal(importOther(r, dir).count, 1);
  const { chats, status } = loadOther(dir);
  assert.equal(chats[0].platform, 'chatgpt');
  assert.equal(status.chatgpt.count, 1);
  assert.match(fs.readFileSync(chats[0].file, 'utf8'), /## ChatGPT/);
});

test('Gemini Takeout: prompts close together make one chat, titled by the first prompt', () => {
  const act = [
    { header: 'Gemini Apps', title: 'Prompted What drives BI severity at higher limits?', time: '2026-12-16T15:00:00Z', products: ['Gemini Apps'], safeHtmlItem: [{ html: '<p>Large losses &amp; trend.</p>' }] },
    { header: 'Gemini Apps', title: 'Prompted And for PD?', time: '2026-12-16T15:10:00Z', products: ['Gemini Apps'] },
    { header: 'Gemini Apps', title: 'Prompted Draft a reserve memo', time: '2026-12-17T09:00:00Z', products: ['Gemini Apps'] },
  ];
  const r = detect([up('Takeout/My Activity/Gemini Apps/MyActivity.json', act)]);
  assert.equal(r.platform, 'gemini');
  assert.deepEqual(r.chats.map((c) => [c.title, c.msgs.length]), [['What drives BI severity at higher limits?', 3], ['Draft a reserve memo', 1]]);
  assert.equal(r.chats[0].msgs[1].text, 'Large losses & trend.');
});

test('Copilot CSV: grouped by conversation when it has one, by time when not', () => {
  const withConv = 'Conversation,Time,Author,Message\nc1,2026-12-18T10:00:00Z,User,"Summarize the rate filing, please"\nc1,2026-12-18T10:00:05Z,Copilot,Here is a summary.\nc2,2026-12-18T14:00:00Z,User,Plan the indication cycle\n';
  assert.deepEqual(copilotCsv(withConv).map((c) => [c.title, c.msgs.length]), [['Summarize the rate filing, please', 2], ['Plan the indication cycle', 1]]);
  const noConv = 'Time,Author,Message\n2026-12-18T10:00:00Z,You,First ask\n2026-12-18T10:01:00Z,Copilot,Reply\n2026-12-18T16:00:00Z,You,Later ask\n';
  const r = detect([up('Copilot activity.csv', noConv)]);
  assert.equal(r.platform, 'copilot');
  assert.deepEqual(r.chats.map((c) => c.title), ['First ask', 'Later ask']);
  assert.throws(() => copilotCsv('Name,Email\na,b\n'), /doesn't look like a Copilot/);
});

test("claude.ai's own export is left to the claude.ai importer", () => {
  assert.equal(detect([up('conversations.json', [{ uuid: 'u1', name: 'x', chat_messages: [{ sender: 'human', text: 'hi' }] }])]), null);
});

test('pasted notes from another app become that app\'s chats', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-oai-'));
  const r = savePastedOther('copilot', '## Conversations\n\n### Monthly indication check\nWent over the cohort indication.\n', dir, ['Monthly indication cycle']);
  assert.equal(r.chats, 1);
  const { chats, status } = loadOther(dir);
  assert.deepEqual(chats.map((c) => [c.platform, c.title]), [['copilot', 'Monthly indication check']]);
  assert.equal(status.copilot.pasted_chats, 1);
});
