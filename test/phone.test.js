import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createRelay } from '../lib/relay.js';
import { phoneConfig, peerAllowed, hostAllowed, isLoopback, addresses, createPairing, parseCookies, phoneView, REVIEW_TYPE } from '../lib/phone.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = path.join(ROOT, 'config');
const fresh = () => fs.mkdtempSync(path.join(os.tmpdir(), 'relay-phone-'));
const mk = () => createRelay({ configDir: CONFIG, dataDir: fresh(), now: () => new Date(2026, 11, 7, 9) });

test('phone access is off unless enabled; Tailscale only unless allow is lan', () => {
  assert.deepEqual(phoneConfig({}), { enabled: false, allow: 'tailscale', hosts: [] });
  assert.equal(phoneConfig({ phone: { enabled: 'yes' } }).enabled, false); // only a real true turns it on
  assert.deepEqual(phoneConfig({ phone: { enabled: true, allow: 'lan', hosts: ['My-PC.tail1.ts.net'] } }), { enabled: true, allow: 'lan', hosts: ['my-pc.tail1.ts.net'] });

  assert.ok(peerAllowed('100.101.2.3'));
  assert.ok(peerAllowed('::ffff:100.64.0.1'));
  assert.ok(peerAllowed('fd7a:115c:a1e0::1'));
  assert.ok(!peerAllowed('100.128.0.1')); // just outside 100.64/10
  assert.ok(!peerAllowed('192.168.1.20'));
  assert.ok(peerAllowed('192.168.1.20', 'lan'));
  assert.ok(peerAllowed('10.0.0.5', 'lan'));
  assert.ok(!peerAllowed('8.8.8.8', 'lan'));
  assert.ok(!peerAllowed('127.0.0.1'));

  assert.ok(isLoopback('127.0.0.1') && isLoopback('::1') && isLoopback('::ffff:127.0.0.1'));
  assert.ok(!isLoopback('100.101.2.3'));
});

test('Host must be an IP address or a listed name (no DNS rebinding)', () => {
  assert.ok(hostAllowed('100.101.2.3:4317'));
  assert.ok(hostAllowed('[fd7a:115c:a1e0::1]:4317'));
  assert.ok(!hostAllowed('evil.example.com:4317'));
  assert.ok(!hostAllowed('999.1.1.1'));
  assert.ok(hostAllowed('my-pc.tail1.ts.net:4317', ['my-pc.tail1.ts.net']));
});

test('addresses lists this PC’s Tailscale address first', () => {
  const nets = { eth0: [{ family: 'IPv4', address: '192.168.1.9' }], Tailscale: [{ family: 'IPv4', address: '100.70.1.2' }, { family: 'IPv6', address: 'fd7a:115c:a1e0::2' }] };
  assert.deepEqual(addresses('tailscale', nets), [{ address: '100.70.1.2', tailscale: true, adapter: 'Tailscale', kind: 'tailscale' }]);
  assert.deepEqual(addresses('lan', nets).map((a) => a.address), ['100.70.1.2', '192.168.1.9']);
  // A company VPN's card is listed after Wi-Fi, whatever order Windows reports them in.
  const win = { 'aspire-it-vnet-mainnetwork-prod-westus2': [{ family: 'IPv4', address: '10.8.0.14' }], 'vEthernet (WSL)': [{ family: 'IPv4', address: '172.20.16.1' }], 'Wi-Fi': [{ family: 'IPv4', address: '192.168.1.23' }] };
  assert.deepEqual(addresses('lan', win).map((a) => [a.adapter, a.kind]), [['Wi-Fi', 'wifi'], ['aspire-it-vnet-mainnetwork-prod-westus2', 'virtual'], ['vEthernet (WSL)', 'virtual']]);
});

test('pairing code: works once, expires, dies after five wrong tries', () => {
  let t = 0;
  const p = createPairing({ now: () => t });
  assert.equal(p.check('123456'), false); // no code yet
  const { code } = p.issue();
  assert.match(code, /^\d{6}$/);
  assert.equal(p.check(code), true);
  assert.equal(p.check(code), false); // used up

  const c2 = p.issue().code;
  const wrong = c2 === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal(p.check(wrong), false);
  assert.equal(p.check(c2), false); // dead after five misses

  const c3 = p.issue().code;
  t += 15 * 60e3 + 1;
  assert.equal(p.current(), null);
  assert.equal(p.check(c3), false); // expired
  assert.deepEqual(parseCookies('a=1; relay_phone=abc%20d'), { a: '1', relay_phone: 'abc d' });
});

test('priorities keep a week colour; re-confirming without one keeps it per project', () => {
  const r = mk();
  r.setPriorities([{ text: 'BI/PD limit severity', project: 'BI/PD limit severity', color: '#2563EB' }, { text: 'Standard market strategy', project: 'Standard market strategy', color: 'nope' }]);
  let items = r.weekPriorities().items;
  assert.equal(items[0].color, '#2563eb');
  assert.equal(items[1].color, null); // bad colour → the project's own
  r.setPriorities([{ text: 'Standard', project: 'Standard market strategy' }, { text: 'BI', project: 'BI/PD limit severity' }]);
  items = r.weekPriorities().items;
  assert.equal(items[1].project, 'BI/PD limit severity');
  assert.equal(items[1].color, '#2563eb');
});

test('phone view: top three as sequences, every open task by work type, agent runs under review', () => {
  const r = mk();
  r.setPriorities([
    { text: 'BI/PD limit severity', project: 'BI/PD limit severity', color: '#7c3aed' },
    { text: 'Monthly cycle', project: 'Monthly cycle' },
    { text: 'Standard market strategy', project: 'Standard market strategy' },
    { text: 'Bottom-line forecast', project: 'Bottom-line forecast' },
  ]);
  r.addCommitment({ title: 'Refit PD severity', project: 'BI/PD limit severity', type: 'Analysis' });
  const sessions = [
    { id: 'a', project: 'BI/PD limit severity', included: true, title: 'Old', lastMoved: '2026-11-01', source: 'claude-code', resumable: true },
    { id: 'b', project: 'BI/PD limit severity', included: true, title: 'New', lastMoved: '2026-12-05', source: 'claude.ai', url: 'https://claude.ai/chat/b' },
    { id: 'c', project: 'BI/PD limit severity', included: false, title: 'Unchecked', lastMoved: '2026-12-06', source: 'claude-code' },
  ];
  const v = phoneView({ today: r.today(), sessions, checkedOff: ['x'] });
  assert.equal(v.priorities.length, 3); // only the top three
  assert.equal(v.priorities[0].color, '#7c3aed');
  const bi = v.sequences[0];
  assert.equal(bi.primary.title, 'Set up follow-up communications with Isaac');
  assert.deepEqual(bi.steps.map((s) => s.title), ['Refit PD severity']);
  assert.deepEqual(bi.primary.sessions.map((s) => s.id), ['b', 'a']); // newest first, checked only
  assert.equal(bi.primary.sessions[0].url, 'https://claude.ai/chat/b');

  const names = v.workTypes.map((w) => w.name);
  assert.equal(names.at(-1), REVIEW_TYPE);
  const review = v.workTypes.at(-1).items;
  assert.ok(review.length && review.every((t) => t.runs_as)); // agent-run routines wait for review
  assert.ok(!v.sequences[1].steps.concat(v.sequences[1].primary ?? []).some((t) => t.runs_as));
  const comm = v.workTypes.find((w) => w.name === 'Communication');
  const chandah = comm.items.find((t) => /Chandah/.test(t.title));
  assert.equal(chandah.color, '#d6336c'); // priority 3: its project's colour
  const bl = v.workTypes.find((w) => w.name === 'Analysis').items.find((t) => t.project === 'Bottom-line forecast');
  assert.equal(bl.color, '#6b7280'); // priority 4 is outside the top three: grey
  assert.deepEqual(v.checkedOff, ['x']);
  assert.equal(v.askPriorities, false);
});

test('server: phone page and the PC work; other hosts and non-Tailscale devices are refused', async () => {
  const cfgDir = fresh();
  for (const f of fs.readdirSync(CONFIG)) fs.copyFileSync(path.join(CONFIG, f), path.join(cfgDir, f));
  const yml = path.join(cfgDir, 'relay.yaml');
  fs.writeFileSync(yml, fs.readFileSync(yml, 'utf8').replace(/phone:\n  enabled: (true|false)/, 'phone:\n  enabled: true'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server.js')], {
    env: { ...process.env, RELAY_CONFIG_DIR: cfgDir, RELAY_DATA_DIR: fresh(), PORT: String(port), HOME: fresh() },
  });
  try {
    await new Promise((res, rej) => {
      let out = '';
      child.stdout.on('data', (c) => { out += c; if (out.includes('Relay is running')) res(); });
      child.on('exit', () => rej(new Error('server exited: ' + out)));
      setTimeout(() => rej(new Error('server did not start')), 8000);
    });
    // fetch() won't send a Host of our choosing, so use http.request.
    const get = (p, host) => new Promise((res, rej) => {
      http.get({ host: '127.0.0.1', port, path: p, headers: host ? { Host: host } : {} }, (r) => {
        let body = '';
        r.on('data', (c) => { body += c; });
        r.on('end', () => res({ status: r.statusCode, text: async () => body, json: async () => JSON.parse(body) }));
      }).on('error', rej);
    });
    assert.equal((await get('/api/today')).status, 200);
    const m = await get('/m');
    assert.equal(m.status, 200);
    assert.match(await m.text(), /Pair this phone|m\.js/);
    assert.equal((await get('/api/phone/view')).status, 200);
    assert.equal((await get('/api/today', 'evil.example.com')).status, 403);
    // From this machine but not by localhost: treated as a phone, and 127.0.0.1 isn't on Tailscale.
    assert.equal((await get('/m', `100.70.1.2:${port}`)).status, 403);

    const st = await (await get('/api/phone')).json();
    assert.equal(st.enabled, true);
    assert.equal(st.listening, true);
    const post = (p, body) => fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Relay': '1' }, body: JSON.stringify(body) });
    const { code } = (await (await post('/api/phone/code', {})).json()).code;
    assert.equal((await post('/api/phone/pair', { code: '000000' === code ? '111111' : '000000' })).status, 400);
    const ok = await post('/api/phone/pair', { code });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('set-cookie'), /relay_phone=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Strict/);
    const after = await (await get('/api/phone')).json();
    assert.equal(after.phones.length, 1);
    assert.equal(after.code, null);
  } finally {
    child.kill();
  }
});
