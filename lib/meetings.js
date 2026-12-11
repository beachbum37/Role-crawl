// Meetings: titles and attendees from your Outlook calendar as meetings end, then the
// transcript from Otter (through your Claude Code login's Otter connector) for a two-sentence
// summary, the primary speaker and who owes which action item. Calendar and Otter are only read.
import fs from 'node:fs';
import path from 'node:path';
import { expandHome } from './config.js';
import { runOutlookScript } from './mail.js';

const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Meetings that have ended, from Outlook or (for testing) a JSON file. Resolves { me, meetings }. */
export async function readCalendar(mc, root) {
  const days = Number(mc.lookback_days ?? 2);
  if ((mc.source ?? 'outlook') === 'file') {
    const f = expandHome(mc.file ?? '');
    if (!f || !fs.existsSync(f)) throw new Error(`Meetings file not found: ${f}. Fix file in config/meetings.yaml.`);
    const r = JSON.parse(fs.readFileSync(f, 'utf8'));
    const since = Date.now() - days * 864e5;
    return { me: r.me ?? {}, meetings: [].concat(r.meetings ?? []).filter((m) => Date.parse(m.end) <= Date.now() && Date.parse(m.start) >= since) };
  }
  const r = await runOutlookScript(path.join(root, 'scripts', 'outlook-calendar.ps1'), ['-Days', String(days), '-Max', String(Number(mc.max_meetings ?? 100))],
    { timeoutSec: Number(mc.timeout_seconds ?? 120), slow: 'Is it open and finished loading?' });
  return { me: r.me ?? {}, meetings: [].concat(r.meetings ?? []) };
}

/** Which calendar entries count as meetings: not all-day, cancelled, declined, solo, or a skip word. */
export function keepMeeting(m, mc = {}) {
  if (m.all_day) return { keep: false, skip: 'all-day' };
  if (m.canceled) return { keep: false, skip: 'cancelled' };
  if (m.declined) return { keep: false, skip: 'declined' };
  const subj = norm(m.subject);
  // Whole words only: "hold" skips "Hold for Q4" but not "Stakeholder review".
  if ((mc.skip_subjects ?? []).some((w) => norm(w) && new RegExp(`(^|[^a-z0-9])${norm(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(subj))) return { keep: false, skip: 'skip word in title' };
  const people = [].concat(m.attendees ?? []).length;
  if (people < Number(mc.min_attendees ?? 2)) return { keep: false, skip: 'no other attendees' };
  return { keep: true };
}

/**
 * Match a name from a transcript or invite to a People card: full name, email, or a first name
 * that only one card has ("Isaac" or "Isaac C." → Isaac Cho).
 */
export function matchPerson(name, people = [], email = null) {
  const n = norm(name).replace(/[.,]/g, '');
  const e = norm(email);
  if (!n && !e) return null;
  const exact = people.find((p) => (n && norm(p.name) === n) || (e && p.email && norm(p.email) === e));
  if (exact) return exact;
  const first = n.split(' ')[0];
  if (!first || first.length < 2) return null;
  const hits = people.filter((p) => norm(p.name).split(' ')[0] === first);
  return hits.length === 1 ? hits[0] : null;
}

export const isMe = (name, myNames = []) => {
  const n = norm(name).replace(/[.,]/g, '');
  return !!n && myNames.some((m) => { const x = norm(m); return x && (x === n || x.split(' ')[0] === n || n.split(' ')[0] === x); });
};

/** At most two sentences. */
export function twoSentences(text) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  const parts = t.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) ?? [];
  return parts.slice(0, 2).join('').trim();
}

/** The claude CLI arguments for one Otter lookup: only the Otter connector's tools, nothing else. */
export function otterArgs(c) {
  const server = c.meetings?.otter_server ?? 'claude_ai_Otter_ai';
  return ['-p', '--output-format', 'stream-json', '--verbose', '--max-turns', String(Number(c.meetings?.max_turns ?? 8)),
    '--allowedTools', `mcp__${server}`,
    '--disallowedTools', 'Bash,Read,Write,Edit,Glob,Grep,WebFetch,WebSearch,NotebookEdit,Task',
    ...(c.relay.claude?.model ? ['--model', c.relay.claude.model] : [])];
}

/** What Claude is asked to do with Otter for one meeting. */
export function otterPrompt(m, { owner = 'the user', myNames = [], rules = [] } = {}) {
  const local = (iso) => new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const day = (iso) => { const d = new Date(iso); return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`; };
  return [
    `Find the Otter transcript of one meeting ${owner} attended, using only the Otter tools. Read only: never share, edit or delete anything in Otter.`,
    `Meeting from Outlook: "${m.subject}", ${local(m.start)} to ${local(m.end)} (UTC ${m.start} to ${m.end}).`,
    `Organizer: ${m.organizer ?? 'unknown'}. Invited: ${[].concat(m.attendees ?? []).map((a) => a.name).filter(Boolean).join(', ') || 'unknown'}.`,
    `Search Otter for meetings created on ${day(m.start)} (created_after and created_before both that date); try distinctive title words, then attendees. Pick the recording whose time overlaps the meeting. If none overlaps, it may not be processed yet: answer found false.`,
    'If you find it, fetch the transcript and work out:',
    '- summary: exactly two sentences on what was decided and what happens next. Concrete action verbs, no business jargon, no numbers or decisions that are not in the transcript.',
    "- speakers: each named speaker and their rough share of talk time in percent (use the transcript's speaker labels; leave out unnamed labels like \"Speaker 3\").",
    '- primary_speaker: the person who led or did most of the talking.',
    `- action_items: every action item and who owns it, by the name used in the meeting. ${owner} may appear as ${myNames.filter(Boolean).join(' or ') || owner}; use "${owner}" as the owner for those. Owner null if nobody was named.`,
    ...rules.map((r) => 'Rule: ' + r),
    'Reply with ONLY a JSON object:',
    '{"found": true, "otter_id": "<id>", "title": "<Otter title>", "summary": "<two sentences>", "speakers": [{"name": "<name>", "share": 40}], "primary_speaker": "<name>", "action_items": [{"owner": "<name or null>", "text": "<what, starting with a verb>"}]}',
    'or {"found": false, "reason": "<short reason>"}',
  ].join('\n');
}

/** Tidy Claude's answer and tie names to People cards and to you. */
export function readOtterAnswer(ans, { people = [], myNames = [] } = {}) {
  if (!ans || typeof ans !== 'object' || !ans.found) return { found: false, reason: ans?.reason ? String(ans.reason).slice(0, 200) : 'not in Otter yet' };
  const speakers = [].concat(ans.speakers ?? [])
    .map((s) => ({ name: String(s?.name ?? '').trim(), share: Math.max(0, Math.min(100, Math.round(Number(s?.share) || 0))) }))
    .filter((s) => s.name && !/^speaker\s*\d+$/i.test(s.name))
    .sort((a, b) => b.share - a.share);
  const primary = String(ans.primary_speaker ?? '').trim() || speakers[0]?.name || null;
  const items = [].concat(ans.action_items ?? []).map((a) => {
    const owner = a?.owner ? String(a.owner).trim() : null;
    const mine = owner ? isMe(owner, myNames) : false;
    const person = owner && !mine ? matchPerson(owner, people) : null;
    return { owner, mine, person_id: person?.id ?? null, text: String(a?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) };
  }).filter((a) => a.text);
  const pp = primary && !isMe(primary, myNames) ? matchPerson(primary, people) : null;
  return {
    found: true,
    otter_id: ans.otter_id ? String(ans.otter_id).slice(0, 80) : null,
    summary: twoSentences(ans.summary),
    speakers,
    primary_speaker: primary,
    primary_is_me: primary ? isMe(primary, myNames) : false,
    primary_person_id: pp?.id ?? null,
    items,
  };
}
