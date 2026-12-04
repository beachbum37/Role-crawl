import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, listSessions } from '../lib/sessions.js';
import { loadConfig } from '../lib/config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const cfg = { ...loadConfig(path.join(here, '..', 'config')), claudeHome: path.join(here, 'fixtures', 'claude'), manualSessions: [] };

test('classify picks the best project; multi-word keywords win', () => {
  const c = cfg;
  assert.equal(classify('Extend the BI severity work to PD liability', c.projects, c.actuarialKeywords).project, 'BI/PD limit severity');
  assert.equal(classify('Review the BI ultimate selection', c.projects, c.actuarialKeywords).project, 'Monthly cycle');
  assert.equal(classify('Kalman rate adequacy demo', c.projects, c.actuarialKeywords).project, 'Other');
  assert.equal(classify('fix the development server css', c.projects, c.actuarialKeywords), null);
  assert.equal(classify('bi-weekly pd notes', c.projects, c.actuarialKeywords), null); // short caps keywords are case-sensitive
});

test('listSessions keeps actuarial sessions only, newest first', () => {
  const list = listSessions(cfg);
  assert.deepEqual(list.map((s) => s.id), [
    '11111111-1111-1111-1111-111111111111',
    '22222222-2222-2222-2222-222222222222',
    '44444444-4444-4444-4444-444444444444',
  ]);
  const [a, b] = list;
  assert.equal(a.project, 'BI/PD limit severity');
  assert.equal(a.prompts.length, 1); // tool_result lines are not prompts
  assert.match(a.lastReply, /\$15k PD limit/);
  assert.equal(b.title, 'BI ultimate vs new diagonal');
  assert.equal(b.project, 'Monthly cycle');
});

test('exclude and include overrides', () => {
  const c2 = { ...cfg, relay: { ...cfg.relay, sessions: { exclude_ids: ['11111111-1111-1111-1111-111111111111'], include_paths: ['/home/j/webapp'] } } };
  const ids = listSessions(c2).map((s) => s.id);
  assert.ok(!ids.includes('11111111-1111-1111-1111-111111111111'));
  assert.ok(ids.includes('33333333-3333-3333-3333-333333333333'));
});

test('your checkbox overrides the keyword filter, both ways', () => {
  const flags = new Map([['33333333-3333-3333-3333-333333333333', true], ['11111111-1111-1111-1111-111111111111', false]]);
  const ids = listSessions(cfg, { flags }).map((s) => s.id);
  assert.ok(ids.includes('33333333-3333-3333-3333-333333333333'));
  assert.ok(!ids.includes('11111111-1111-1111-1111-111111111111'));
  const all = listSessions(cfg, { flags, all: true });
  assert.equal(all.length, 4);
  const web = all.find((s) => s.id.startsWith('3333'));
  assert.equal(web.auto, false);
  assert.equal(web.included, true);
});
