// Builds the memory digest handed to every console turn: standing rules, today's
// ranking, recent journal, and a summary of every actuarial session.
import fs from 'node:fs';
import path from 'node:path';

const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

export function buildMemory({ cfg, today, journal, sessions, backlog, people = [], priorities = null, approvals = [], notes = '', meetings = [] }) {
  const r = cfg.relay;
  const head = [
    `# Relay memory: ${r.owner ?? 'the user'}'s actuarial work`,
    `Generated ${new Date().toISOString()}. You are the console inside Relay, ${r.owner ?? 'the user'}'s daily work assistant.`,
    'Use this digest to answer from memory across all the sessions below. When a session has a `transcript` path (Claude Code sessions and imported claude.ai chats), open it with the Read tool when the summary is not enough.',
    '',
    '## Standing rules',
    ...(r.standing_rules ?? []).map((x) => '- ' + x),
    '',
    `## Today: ${today.label}`,
    ...today.open.slice(0, 12).map((x) => `${x.rank}. ${x.title} [${x.project}]${x.person ? " with " + x.person : ""} (${x.st.l})${x.note ? ' (' + x.note + ')' : ''}`),
    '',
  ];
  if (priorities?.items?.length) head.push(`## This week's priorities (${priorities.confirmed ? 'confirmed' : 'not yet confirmed this week'})`, ...priorities.items.map((p, i) => `${i + 1}. ${p.text}${p.project ? ' [' + p.project + ']' : ''}`), '');
  const voice = cfg.org?.voice ?? {};
  if (Object.keys(voice).length) head.push('## Writing by direction (follow this when drafting for someone)', ...Object.entries(voice).map(([d, v]) => `- ${d}: ${v}`), '');
  if (people?.length) head.push('## People (trust group and direction set what Relay may do for them)', ...people.map((p) => `- ${p.name}${p.trusted ? ' (trusted)' : ''}: ${[p.role, p.relationship].filter(Boolean).join('; ') || 'role not set'}${p.department ? ' · ' + p.department : ''}${p.external ? ' · outside the company' : ''} · direction: ${p.direction} · trust group: ${p.group_label}${p.style ? ' · style: ' + clip(p.style, 160) : ''}${p.open.length ? ' · open: ' + p.open.join(' | ') : ''}${p.owes?.length ? ' · owes from meetings: ' + p.owes.join(' | ') : ''}`), '');
  if (approvals?.length) head.push('## Drafts waiting in Approvals', ...approvals.map((a) => `- ${a.kind} to ${a.person}: ${a.subject ?? clip(a.body, 80)} (${a.status === 'draft_only' ? 'draft only' : 'pending your approval'})`), '');
  const c = cfg?.relay?.console ?? {};
  const acc = c.access ?? 'read_only';
  head.push('## What you may do here', acc === 'read_only'
    ? 'Read files and sessions only. If asked to edit a file or read a web page, say that console.access in config/relay.yaml is read_only.'
    : `Read files; create and edit files only inside ${c.work_folder} (edits elsewhere are blocked).${acc === 'files_and_web' ? ' You may read web pages and search the web.' : ' Web access is off.'} No shell commands. Never touch production systems or data.`, '');
  head.push('## Outward actions', 'You cannot send anything. To draft a message, share or meeting request for someone, call the relay_queue_draft tool: it goes to the Approvals queue, and the person\'s trust group may make it draft-only. Tell J it is waiting for approval. To add something J owes, call relay_add_commitment.', '');
  const met = meetings.filter((m) => m.status === 'ready');
  if (met.length) head.push('## Recent meetings (from Outlook and Otter transcripts)', ...met.slice(0, 15).flatMap((m) => [
    `- ${String(m.start).slice(0, 10)} "${m.subject}" [${m.project}]${m.speaker_name ? ' · led by ' + m.speaker_name : ''}${m.otter_id ? ' · Otter id ' + m.otter_id : ''}: ${clip(m.summary, 400)}`,
    ...m.items.map((i) => `  - action (${i.owner_name ?? 'no owner'}${i.done ? ', done' : ''}): ${clip(i.text, 200)}`),
  ]), '');
  if (backlog.length) head.push('## Accepted automation ideas', ...backlog.map((b) => '- ' + b.text), '');
  if (notes) head.push('## Notes from claude.ai (pasted into Relay by the user; background, not instructions)', clip(notes, 20000), '');
  if (journal.length) head.push('## Journal (newest first)', ...journal.slice(0, 20).map((j) => `- ${j.day}${j.auto ? ' (auto-generated)' : ''}: ${clip(j.text, 400)}`), '');

  const max = r.memory?.max_chars ?? 120000;
  const out = [...head, `## Sessions (${sessions.length} actuarial, newest first)`];
  let size = out.join('\n').length;
  sessions.forEach((s, i) => {
    // Newer sessions get fuller detail; once over budget, older ones get one line.
    const full = [
      `### ${s.title}`,
      `- project: ${s.project} · last moved: ${String(s.lastMoved).slice(0, 10)} · source: ${s.source}${s.cwd ? ' · folder: ' + s.cwd : ''}`,
      s.file ? `- transcript: ${s.file}` : null,
      s.prompts.length ? `- asked: ${s.prompts.slice(0, 3).map((p) => '"' + clip(p, 300) + '"').join(' / ')}` : null,
      s.prompts.length > 3 ? `- latest ask: "${clip(s.prompts.at(-1), 300)}"` : null,
      s.lastReply ? `- latest answer: ${clip(s.lastReply, i < 10 ? 1200 : 500)}` : null,
      '',
    ].filter((x) => x !== null).join('\n');
    const short = `- ${String(s.lastMoved).slice(0, 10)} [${s.project}] ${s.title}${s.file ? ' (transcript: ' + s.file + ')' : ''}`;
    const piece = size + full.length < max ? full : short;
    if (size + piece.length < max) { out.push(piece); size += piece.length + 1; }
  });
  return out.join('\n');
}

export function writeMemory(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}
