// `npm run check`: checks the pieces Relay needs on this PC, then previews which
// recent mail would become tasks. It saves nothing and changes nothing in Outlook.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRelay } from '../lib/relay.js';
import { readMail } from '../lib/mail.js';
import { readCalendar, keepMeeting, prepDays, prepVerdict } from '../lib/meetings.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = process.env.RELAY_CONFIG_DIR ?? path.join(ROOT, 'config');
const DATA = process.env.RELAY_DATA_DIR ?? path.join(ROOT, 'data');
const ok = (s) => console.log('  OK    ' + s);
const bad = (s) => console.log('  FIX   ' + s);
const note = (s) => console.log('        ' + s);
let problems = 0;

console.log('\nRelay setup check\n');

// 1. Node
const [maj, min] = process.versions.node.split('.').map(Number);
if (maj > 22 || (maj === 22 && min >= 13)) ok(`Node ${process.versions.node}`);
else { bad(`Node ${process.versions.node} is too old. Install Node 22.13 or newer (LTS) from nodejs.org.`); problems++; }

fs.mkdirSync(DATA, { recursive: true });
const relay = createRelay({ configDir: CONFIG, dataDir: DATA });
const c = relay.cfg();

// 2. Claude Code CLI (your subscription; Relay never reads its tokens)
const cmd = c.relay.claude?.command ?? 'claude';
const v = process.platform === 'win32'
  ? spawnSync(`"${cmd}" --version`, { encoding: 'utf8', shell: true, timeout: 30000, windowsHide: true })
  : spawnSync(cmd, ['--version'], { encoding: 'utf8', timeout: 30000 });
if (v.status === 0) ok(`Claude Code ${v.stdout.trim()}`);
else { bad(`Claude Code not found ("${cmd}"). Install it (https://code.claude.com), run "claude" once to sign in, then run this check again.`); problems++; }

// 3. Sessions
const proj = path.join(c.claudeHome, 'projects');
if (fs.existsSync(proj)) {
  const n = fs.readdirSync(proj).reduce((s, d) => { try { return s + fs.readdirSync(path.join(proj, d)).filter((f) => f.endsWith('.jsonl')).length; } catch { return s; } }, 0);
  ok(`${n} Claude Code sessions in ${proj}`);
} else note(`No Claude Code sessions yet in ${proj}. That's fine; Relay shows them once you have some.`);

// 4. Mail (dry run)
const mc = c.mail ?? {};
console.log(`\nMail (${mc.enabled ? 'on' : 'off'} in config/mail.yaml; source: ${mc.source ?? 'outlook'}). Reading only, nothing is saved.\n`);
try {
  const t0 = Date.now();
  const r = await readMail(mc, ROOT);
  ok(`Read ${r.messages.length} messages from the last ${mc.lookback_days ?? 3} days in ${r.folder} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  if (r.me?.email) ok(`Outlook says you are ${r.me.name} <${r.me.email}>${r.me.title ? ', ' + r.me.title : ''}`);
  const p = relay.checkMail(r.messages, r.me, { dryRun: true });
  if (!p.me.title) note('Add your own job title in the org chart (or Outlook) so senior titles can be compared with yours.');
  if (!(mc.clients ?? []).length) note('No clients listed yet in config/mail.yaml; only mail from people above you will count.');
  if (!relay.peopleView().some((x) => x.direction === 'upward')) note('Nobody is above you in your org chart yet. Play the People game and arrange the org chart in Relay first.');
  const tasks = p.preview.filter((x) => x.task);
  console.log(`\n  ${tasks.length} of ${p.preview.length} messages would become or update a task:\n`);
  for (const x of tasks) console.log(`   + ${x.would_be}${x.updates_existing ? '  (updates the same thread)' : ''}\n       ${x.reason}`);
  const skips = {};
  for (const x of p.preview.filter((y) => !y.task)) skips[x.skip] = (skips[x.skip] ?? 0) + 1;
  if (Object.keys(skips).length) console.log('\n  Skipped: ' + Object.entries(skips).map(([k, n]) => `${n} ${k}`).join(', '));
  if (!mc.enabled) console.log('\n  Happy with this? Set enabled: true in config/mail.yaml, then run npm start.');
} catch (e) {
  bad(e.message);
  problems++;
}

// 5. Meetings (dry run) and the Otter connector
const gc = c.meetings ?? {};
console.log(`\nMeetings (${gc.enabled ? 'on' : 'off'} in config/meetings.yaml; source: ${gc.source ?? 'outlook'}). Reading only, nothing is saved.\n`);
try {
  const r = await readCalendar(gc, ROOT);
  const ended = r.meetings.filter((m) => Date.parse(m.end) <= Date.now());
  const kept = ended.filter((m) => keepMeeting(m, gc).keep);
  ok(`Read ${ended.length} calendar entries that ended in the last ${gc.lookback_days ?? 2} days; ${kept.length} count as meetings`);
  for (const m of kept.slice(0, 12)) console.log(`   + ${new Date(m.start).toLocaleString()}  ${m.subject}  (${[].concat(m.attendees ?? []).length} people)`);
  const skips = {};
  for (const m of ended) { const v = keepMeeting(m, gc); if (!v.keep) skips[v.skip] = (skips[v.skip] ?? 0) + 1; }
  if (prepDays(gc)) {
    // Every upcoming entry Outlook gave us, and why it does or doesn't get a prep task.
    const ahead = r.meetings.filter((m) => Date.parse(m.start) > Date.now()).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    const v = ahead.map((m) => ({ m, ...prepVerdict(m, gc) }));
    ok(`Meeting prep: read ${ahead.length} calendar entries in the next ${prepDays(gc)} days; ${v.filter((x) => x.prep).length} would get a prep task`);
    for (const x of v) console.log(`   ${x.prep ? "+" : "-"} ${new Date(x.m.start).toLocaleString()}  ${x.m.subject}  · ${x.why}`);
    if (!ahead.length) console.log('   Outlook returned nothing upcoming. Is the meeting on your own default calendar (not a shared or second mailbox\'s)? Did you pull the latest scripts/outlook-calendar.ps1?');
  }
} catch (e) { (gc.enabled ? bad : note)(e.message); if (gc.enabled) problems++; }
const ml = process.platform === 'win32'
  ? spawnSync(`"${cmd}" mcp list`, { encoding: 'utf8', shell: true, timeout: 60000, windowsHide: true })
  : spawnSync(cmd, ['mcp', 'list'], { encoding: 'utf8', timeout: 60000 });
const otterLine = String(ml.stdout ?? '').split(/\r?\n/).find((l) => /otter/i.test(l));
if (otterLine) ok('Otter for Claude Code: ' + otterLine.trim());
else {
  (gc.enabled ? bad : note)('Claude Code has no Otter connector. On claude.ai, add Otter under Settings › Connectors, then run "claude mcp list" and look for Otter. Meetings still appear without it, but with no summary or action items.');
  if (gc.enabled) problems++;
}
if (!gc.enabled) console.log('\n  Happy with this? Set enabled: true in config/meetings.yaml.');

console.log(problems ? `\n${problems} thing${problems > 1 ? 's' : ''} to fix above.\n` : '\nAll set. Run npm start and open http://localhost:' + (c.relay.port ?? 4317) + '\n');
process.exit(problems ? 1 : 0);
