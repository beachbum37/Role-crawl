import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRelay } from '../lib/relay.js';
import { parseEml, readFolder, extractAsk, judge } from '../lib/mail.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIL = path.join(ROOT, 'test', 'fixtures', 'mail');

// Real config plus a mail.yaml with one client.
function setup() {
  const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-cfg-'));
  for (const f of fs.readdirSync(path.join(ROOT, 'config'))) fs.copyFileSync(path.join(ROOT, 'config', f), path.join(cfgDir, f));
  fs.writeFileSync(path.join(cfgDir, 'mail.yaml'), fs.readFileSync(path.join(ROOT, 'config', 'mail.yaml'), 'utf8')
    .replace('enabled: false', 'enabled: true').replace('clients:\n', 'clients:\n  - name: Acme Re\n    domains: [acmere.com]\n'));
  const r = createRelay({ configDir: cfgDir, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'relay-test-')), now: () => new Date(2026, 11, 4, 9) });
  const me = r.db.me();
  r.setOrgDetails(me.id, { role: 'Director, Pricing' });
  const isaac = r.db.addPerson({ name: 'Isaac Cho', role: 'VP, Product', trust_group: 'executive', verdict: 'nailed' });
  const marcus = r.db.addPerson({ name: 'Marcus Lee', role: 'Chief Actuary', trust_group: 'executive', verdict: 'nailed' });
  const chandah = r.db.addPerson({ name: 'Chandah Rao', role: 'Product manager', trust_group: 'peer', verdict: 'nailed' });
  r.arrangeOrg([{ department: 'Pricing', ids: [isaac, marcus, me.id] }, { department: 'Product', ids: [chandah] }]);
  return r;
}

test('eml: headers, encoded subjects, quoted-printable multipart, threads', () => {
  const m = parseEml(fs.readFileSync(path.join(MAIL, '3-client.eml'), 'utf8'));
  assert.equal(m.from_email, 'pat@acmere.com');
  assert.equal(m.from_name, 'Pat Lee');
  assert.equal(m.subject, 'Treaty renewal – data request');
  assert.match(m.body, /loss triangles for the renewal by next Tuesday\?/);
  const reply = parseEml(fs.readFileSync(path.join(MAIL, '2-isaac-reply.eml'), 'utf8'));
  assert.equal(reply.thread, '<a1@aspire.example>');
  assert.equal(readFolder(MAIL, 0).length, 7);
});

test('the ask is pulled out of the message, not "reply to email"', () => {
  assert.equal(extractAsk({ body: 'Hi J,\n\nThanks for the deck. Can you send me the BI/PD severity update by Friday?\n\nIsaac' }), 'Can you send me the BI/PD severity update by Friday?');
  assert.equal(extractAsk({ body: 'FYI only.\n\nOn Tue, Isaac wrote:\n> can you send it?' }), null);
});

test('mail from higher-ups and clients becomes one task per thread; the rest is skipped', () => {
  const r = setup();
  const before = r.db.commitments().length;
  const out = r.checkMail(readFolder(MAIL, 0), { name: 'J Smith', email: 'j.smith@aspire.example' });
  assert.deepEqual(out, { seen: 7, added: 3, updated: 1 });
  const mail = r.db.commitments().filter((c) => c.source === 'mail');
  const titles = mail.map((c) => c.title);
  assert.ok(titles.includes('Isaac: Can you send me the BI/PD severity update by Friday?'));
  assert.ok(titles.some((t) => /^Pat: Could you share the loss triangles/.test(t)));
  assert.ok(titles.some((t) => /^Marcus: Please bring the BI ultimate summary/.test(t))); // CC'd but named
  const isaacTask = mail.find((c) => c.title.startsWith('Isaac'));
  assert.equal(isaacTask.mail_count, 2); // the reply updated it
  assert.match(isaacTask.reason, /Isaac Cho \(VP, Product\) emailed you: /);
  assert.equal(isaacTask.project, 'BI/PD limit severity');
  assert.match(mail.find((c) => c.title.startsWith('Pat')).reason, /client: Acme Re/);
  assert.equal(r.db.commitments().length, before + 3);
  // mail tasks go to the top of your list
  assert.equal(r.db.commitments()[0].source, 'mail');
  // seen mail is not judged twice
  assert.deepEqual(r.checkMail(readFolder(MAIL, 0), { name: 'J Smith', email: 'j.smith@aspire.example' }), { seen: 0, added: 0, updated: 0 });
});

test('"Not a priority" drops the task and stops tasks from that sender; ticking off then a new reply reopens', () => {
  const r = setup();
  const me = { name: 'J Smith', email: 'j.smith@aspire.example' };
  r.checkMail(readFolder(MAIL, 0).filter((m) => /3-client/.test(m.id)), me);
  const pat = r.db.commitments().find((c) => c.source === 'mail');
  r.notPriority(pat.id);
  assert.ok(!r.db.commitments().some((c) => c.id === pat.id));
  const again = { ...parseEml(fs.readFileSync(path.join(MAIL, '3-client.eml'), 'utf8')), id: 'new-1', thread: '<other>' };
  assert.equal(r.checkMail([again], me).added, 0);
  assert.throws(() => r.notPriority(r.db.commitments()[0].id), /Only tasks made from mail/);

  r.checkMail(readFolder(MAIL, 0).filter((m) => /1-isaac/.test(m.id)), me);
  const t = r.db.commitments().find((c) => c.source === 'mail');
  r.db.setCommitmentDone(t.id, true);
  const reply = { ...parseEml(fs.readFileSync(path.join(MAIL, '2-isaac-reply.eml'), 'utf8')), id: 'r-2', received: '2099-01-01T00:00:00.000Z' };
  r.checkMail([reply], me);
  assert.equal(r.db.commitment(t.id).done_at, null);
});

test('links and tracking URLs never become the ask', () => {
  const body = 'Micah,\r\n\r\nSee the note below <https://click.example.com/collect/bc/68646c7c3d748966c8c0daf7?u=1>\r\nThoughts on the ILF concern?\r\n\r\nPaul\r\n\r\nFrom: Ann\r\nSent: Monday\r\nCan you look?';
  assert.equal(extractAsk({ body }), 'Thoughts on the ILF concern?');
  assert.equal(extractAsk({ body: 'FYI https://x.example.com/a/b?c=1' }), null);
  assert.equal(extractAsk({ body: 'CAUTION: This email originated from outside. Do not click links?\nCould you resend the triangles?' }), 'Could you resend the triangles?');
});

test('a first-name card matches the sender when only one card fits', () => {
  const ctx = { me: { names: ['J'], emails: ['j@x'] }, mailCfg: {}, orgCfg: {} };
  const m = { from_name: 'Isaac Cho', from_email: 'i@x', to: [{ email: 'j@x' }], subject: 's', body: '' };
  assert.equal(judge(m, { ...ctx, people: [{ id: 1, name: 'Isaac', direction: 'upward' }] }).task, true);
  assert.equal(judge(m, { ...ctx, people: [{ id: 1, name: 'Isaac', direction: 'upward' }, { id: 2, name: 'isaac', direction: 'peer' }] }).task, false);
});

test('a senior job title from Outlook counts even if they are not in your org chart', () => {
  const v = judge({ from_name: 'Ann Wu', from_email: 'ann@aspire.example', from_title: 'SVP, Claims', to: [{ name: 'J Smith', email: 'j@x' }], subject: 'x', body: '' },
    { me: { names: ['J'], emails: ['j@x'], title: 'Director, Pricing' }, mailCfg: {}, orgCfg: { title_levels: [{ match: '\\bs?vp\\b', level: 80 }, { match: 'director', level: 60 }] } });
  assert.equal(v.task, true);
  assert.match(v.why, /SVP, Claims/);
});

test('dry run previews tasks without saving anything', () => {
  const r = setup();
  const before = r.db.commitments().length;
  const p = r.checkMail(readFolder(MAIL, 0), { name: 'J Smith', email: 'j.smith@aspire.example' }, { dryRun: true });
  assert.equal(p.preview.filter((x) => x.task).length, 4);
  assert.equal(p.preview.filter((x) => x.updates_existing).length, 1); // the reply joins Isaac's thread
  assert.equal(r.db.commitments().length, before);
  assert.equal(r.db.meta('mail_checked'), null);
  assert.equal(r.checkMail(readFolder(MAIL, 0), { name: 'J Smith', email: 'j.smith@aspire.example' }).added, 3); // nothing was marked seen
});
