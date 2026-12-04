#!/usr/bin/env node
// Relay MCP server (stdio). Gives Claude, and any MCP-capable tool, the same store
// the web app uses: today's ranking, People, commitments, and the approval queue.
// Nothing here can send: drafts go to the approval queue under the Permissions rules.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRelay } from './lib/relay.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const relay = createRelay({
  configDir: process.env.RELAY_CONFIG_DIR ?? path.join(ROOT, 'config'),
  dataDir: process.env.RELAY_DATA_DIR ?? path.join(ROOT, 'data'),
});
const ACTOR = process.env.RELAY_ACTOR ?? 'Relay console';

const str = (description) => ({ type: 'string', description });
const TOOLS = [
  {
    name: 'relay_today',
    description: "Today's ranked work list (scheduled routines merged with commitments), this week's priorities, and how many drafts wait for approval.",
    inputSchema: { type: 'object', properties: {} },
    run: () => {
      const t = relay.today();
      return [
        t.label,
        `Priorities (${t.priorities.confirmed ? 'confirmed this week' : 'not confirmed this week; last set shown'}): ${t.priorities.items.map((p, i) => `${i + 1}. ${p.text}`).join('  ') || 'none'}`,
        `Drafts waiting for approval: ${t.pendingApprovals}`,
        ...t.open.slice(0, 20).map((x) => `${x.rank}. ${x.title} [${x.project}]${x.person ? ' with ' + x.person : ''} (${x.st.l})`),
      ].join('\n');
    },
  },
  {
    name: 'relay_people',
    description: 'People cards: role, relationship, trust group (which sets what Relay may do for them), communication style, open commitments. Pass a name to get one card.',
    inputSchema: { type: 'object', properties: { name: str('Optional name to look up') } },
    run: ({ name }) => {
      let list = relay.peopleView();
      if (name) list = list.filter((p) => p.name.toLowerCase().includes(String(name).toLowerCase()));
      if (!list.length) return name ? `No card for "${name}".` : 'No people cards yet.';
      return list.map((p) => [`${p.name}${p.trusted ? ' (trusted)' : ''}: ${p.role ?? 'role not set'}; ${p.relationship ?? ''}${p.department ? '; ' + p.department : ''}${p.external ? '; outside the company' : p.reports_to_name ? '; reports to ' + p.reports_to_name : ''}`,
        `  direction from J: ${p.direction}${p.voice ? ' (write: ' + p.voice + ')' : ''}`,
        `  trust group: ${p.group_label}${p.style ? '; style: ' + p.style : ''}${p.notes ? '; notes: ' + p.notes : ''}`,
        p.open.length ? `  open: ${p.open.join(' | ')}` : null].filter(Boolean).join('\n')).join('\n');
    },
  },
  {
    name: 'relay_queue_draft',
    description: 'Put a drafted outward action (an email or message to send, a file to share, a meeting to schedule) in the approval queue. It is NOT sent: J approves, edits or rejects it, and the trust group may make it draft-only. Always tell J it is waiting for approval; never say it was sent.',
    inputSchema: {
      type: 'object',
      required: ['to', 'body'],
      properties: {
        to: str('Person it is for, by name as on their People card'),
        kind: { type: 'string', enum: ['send', 'share', 'schedule'], description: 'send = a message; share = share a file or result; schedule = a meeting request' },
        channel: str('email, teams, sms, meeting… (default email)'),
        subject: str('Subject line or meeting title'),
        body: str('The full draft text'),
      },
    },
    run: (a) => relay.queueAction({ ...a, actor: ACTOR }).message,
  },
  {
    name: 'relay_add_commitment',
    description: "Add something J owes or wants to do to J's task list (a commitment). It ranks under the weekly priorities.",
    inputSchema: {
      type: 'object',
      required: ['title'],
      properties: { title: str('Starts with a verb, e.g. "Send Isaac the PD $15k results"'), project: str('Project name'), person: str('Person it involves'), type: str('Type of work') },
    },
    run: (a) => { relay.addCommitment({ ...a, source: 'console', actor: ACTOR }); return `Added to your list: ${a.title}`; },
  },
  {
    name: 'relay_action_log',
    description: 'Recent entries from the action log: what was drafted, approved, edited, rejected or refused, when, and which permission applied.',
    inputSchema: { type: 'object', properties: { limit: { type: 'number' } } },
    run: ({ limit = 20 }) => relay.db.actionLog(Math.min(100, Number(limit) || 20))
      .map((l) => `${l.at.slice(0, 16).replace('T', ' ')} · ${l.actor} · ${l.event} · ${l.subject ?? ''}${l.detail ? ' · ' + l.detail : ''}${l.permission ? ' · [' + l.permission + ']' : ''}`).join('\n') || 'Log is empty.',
  },
];

const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
const fail = (id, code, message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');

function handle(msg) {
  const { id, method, params = {} } = msg;
  if (method === 'initialize') {
    return reply(id, { protocolVersion: params.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'relay', version: '0.2.0' } });
  }
  if (method === 'tools/list') return reply(id, { tools: TOOLS.map(({ run, ...t }) => t) });
  if (method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === params.name);
    if (!tool) return fail(id, -32602, `Unknown tool ${params.name}`);
    try { return reply(id, { content: [{ type: 'text', text: String(tool.run(params.arguments ?? {})) }] }); }
    catch (e) { return reply(id, { content: [{ type: 'text', text: e.message }], isError: true }); }
  }
  if (method === 'ping') return reply(id, {});
  if (id !== undefined) fail(id, -32601, `Method not found: ${method}`);
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    try { handle(JSON.parse(line)); } catch { fail(null, -32700, 'Parse error'); }
  }
});
