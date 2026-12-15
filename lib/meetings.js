// Meetings: titles and attendees from your Outlook calendar as meetings end, then the
// transcript from Otter (through your Claude Code login's Otter connector) for a two-sentence
// summary, the primary speaker and who owes which action item. Calendar and Otter are only read.
import fs from 'node:fs';
import path from 'node:path';
import { expandHome } from './config.js';
import { runOutlookScript } from './mail.js';
import { classify } from './sessions.js';

const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/** How many days ahead to read for meeting prep (0 when prep is off). */
export const prepDays = (mc = {}) => (mc.prep === false ? 0 : Number(mc.prep_days ?? 7));

/**
 * Calendar entries from Outlook or (for testing) a JSON file: those that started in the last
 * lookback_days, plus the next prep_days for meeting prep. Resolves { me, meetings }; callers
 * pick ended or upcoming ones.
 */
export async function readCalendar(mc, root) {
  const days = Number(mc.lookback_days ?? 2);
  const ahead = prepDays(mc);
  if ((mc.source ?? 'outlook') === 'file') {
    const f = expandHome(mc.file ?? '');
    if (!f || !fs.existsSync(f)) throw new Error(`Meetings file not found: ${f}. Fix file in config/meetings.yaml.`);
    const r = JSON.parse(fs.readFileSync(f, 'utf8'));
    const since = Date.now() - days * 864e5;
    const until = Date.now() + ahead * 864e5;
    return { me: r.me ?? {}, meetings: [].concat(r.meetings ?? []).filter((m) => Date.parse(m.start) >= since && Date.parse(m.start) <= until) };
  }
  const r = await runOutlookScript(path.join(root, 'scripts', 'outlook-calendar.ps1'), ['-Days', String(days), '-Ahead', String(ahead), '-Max', String(Number(mc.max_meetings ?? 200))],
    { timeoutSec: Number(mc.timeout_seconds ?? 120), slow: 'Is it open and finished loading?' });
  return { me: r.me ?? {}, meetings: [].concat(r.meetings ?? []) };
}

/** Does the title contain one of these words or phrases, as whole words? */
export function titleHas(subject, words = []) {
  const subj = norm(subject);
  return [].concat(words ?? []).some((w) => norm(w) && new RegExp(`(^|[^a-z0-9])${norm(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(subj));
}

/** Which calendar entries count as meetings: not all-day, cancelled, declined, solo, or a skip word. */
export function keepMeeting(m, mc = {}) {
  if (m.all_day) return { keep: false, skip: 'all-day' };
  if (m.canceled) return { keep: false, skip: 'cancelled' };
  if (m.declined) return { keep: false, skip: 'declined' };
  // Whole words only: "hold" skips "Hold for Q4" but not "Stakeholder review".
  if (titleHas(m.subject, mc.skip_subjects)) return { keep: false, skip: 'skip word in title' };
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
  const find = m.source === 'otter' && m.otter_id
    ? [`Read one Otter recording ${owner} made, using only the Otter tools. Read only: never share, edit or delete anything in Otter.`,
      `Otter recording id ${m.otter_id}: "${m.subject}", ${local(m.start)} (UTC ${m.start}). Fetch it by that id. If it is gone or has no transcript yet, answer found false.`]
    : [`Find the Otter transcript of one meeting ${owner} attended, using only the Otter tools. Read only: never share, edit or delete anything in Otter.`,
      `Meeting from Outlook: "${m.subject}", ${local(m.start)} to ${local(m.end)} (UTC ${m.start} to ${m.end}).`,
      `Organizer: ${m.organizer ?? 'unknown'}. Invited: ${[].concat(m.attendees ?? []).map((a) => a.name).filter(Boolean).join(', ') || 'unknown'}.`,
      `Search Otter for meetings created on ${day(m.start)} (created_after and created_before both that date); try distinctive title words, then attendees. Pick the recording whose time overlaps the meeting. If none overlaps, it may not be processed yet: answer found false.`];
  return [
    ...find,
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

/**
 * Otter recordings that match no Outlook meeting (hallway calls, ad-hoc Teams calls, a phone
 * recording). Claude lists the window's recordings from Otter's search results only, without
 * reading transcripts, so Relay can match them to the calendar and keyword-check the rest.
 */
export function otterListPrompt({ since, until, owner = 'the user' }) {
  const day = (iso) => { const d = new Date(iso); return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`; };
  return [
    `List ${owner}'s Otter recordings created from ${day(since)} to ${day(until)} (UTC ${since} to ${until}), using only the Otter tools. Read only: never share, edit or delete anything in Otter.`,
    'Use the search results only (search with created_after and created_before, no query, as many pages as needed). Do not fetch transcripts.',
    "For each recording give its id, title, start and end in UTC ISO form, and a gist: Otter's own short summary, outline or keywords from the search result, at most 300 characters. Leave gist empty if the result has none.",
    'Reply with ONLY a JSON object:',
    '{"recordings": [{"otter_id": "<id>", "title": "<title>", "start": "<ISO>", "end": "<ISO or null>", "gist": "<text>"}]}',
  ].join('\n');
}

/** Tidy the list Claude gave: recordings with an id and a start time, ended ones only. */
export function readOtterList(ans, nowMs = Date.now()) {
  return [].concat(ans?.recordings ?? []).map((r) => {
    const start = Date.parse(r?.start);
    let end = Date.parse(r?.end);
    if (!Number.isFinite(end) || end < start) end = start + 30 * 60e3; // no end given: assume half an hour
    return { otter_id: String(r?.otter_id ?? '').trim().slice(0, 80), title: String(r?.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || '(untitled recording)',
      start: Number.isFinite(start) ? new Date(start).toISOString() : null, end: Number.isFinite(start) ? new Date(end).toISOString() : null,
      gist: String(r?.gist ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) };
  }).filter((r) => r.otter_id && r.start && Date.parse(r.end) <= nowMs);
}

/**
 * The Outlook meeting a recording belongs to: at least 5 minutes of overlap, or starts within
 * 10 minutes of each other. Calendar entries Relay skipped (lunch, a hold) still count as a match,
 * so their recordings aren't picked up again as unscheduled.
 */
export function matchCalendar(rec, calendar = []) {
  const rs = Date.parse(rec.start), re = Date.parse(rec.end);
  let best = null, bestOverlap = -Infinity;
  for (const m of calendar) {
    if (!m?.start || !m?.end || m.all_day) continue;
    const ms = Date.parse(m.start), me = Date.parse(m.end);
    const overlap = Math.min(re, me) - Math.max(rs, ms);
    if ((overlap >= 5 * 60e3 || Math.abs(rs - ms) <= 10 * 60e3) && overlap > bestOverlap) { best = m; bestOverlap = overlap; }
  }
  return best;
}

/**
 * Is an unscheduled recording work? Yes if its title or gist names a project, an actuarial
 * keyword or one of meetings.work_keywords. Returns the project ('Other' for a plain work match)
 * or null.
 */
export function workProject(rec, c) {
  const text = `${rec.title}\n${rec.gist ?? ''}`;
  const hit = classify(text, c.projects ?? [], [...(c.actuarialKeywords ?? []), ...(c.meetings?.work_keywords ?? [])]);
  return hit?.project ?? null;
}

/** The Journal entry for a summarised meeting, so it travels to Claude memory with the week. */
export function meetingJournal(m, { speaker = null, items = [] } = {}) {
  const t = new Date(m.start).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const who = (i) => i.mine ? 'me' : i.person ?? i.owner ?? 'no owner';
  const acts = items.length ? ` Action items: ${items.map((i) => `${i.text} (${who(i)})`).join('; ')}.` : '';
  const lead = speaker ? `, led by ${speaker}` : '';
  const label = m.source === 'otter' ? `${m.project}; not on your calendar` : m.project;
  return `Meeting "${m.subject}" at ${t} (${label})${lead}. ${m.summary ?? ''}${acts}`.replace(/\s+/g, ' ').trim();
}

/** The local calendar day of an ISO time, YYYY-MM-DD (the Journal's day key). */
export const localDay = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** Distinct people on an invite, organizer included (rooms are already left out; a distribution list counts as a group). */
export function inviteCount(m) {
  const names = new Set(), emails = new Set();
  let n = 0;
  const add = (a) => {
    const e = norm(a?.email), nm = norm(a?.name);
    if ((!e && !nm) || (e && emails.has(e)) || (nm && names.has(nm))) return;
    if (e) emails.add(e);
    if (nm) names.add(nm);
    n++;
  };
  [].concat(m.attendees ?? []).forEach(add);
  add({ name: m.organizer, email: m.organizer_email });
  // A distribution list on the invite means a group meeting, however few names are listed.
  if ([].concat(m.attendees ?? []).some((a) => a?.group)) n = Math.max(n, 3);
  return n;
}

/** A one-on-one: you and one other person. */
export const isOneOnOne = (m) => inviteCount(m) <= 2;

const STOP = new Set(['meeting', 'meet', 'sync', 'call', 'chat', 'check', 'in', 'checkin', 'catch', 'up', 'catchup', 'weekly', 'biweekly', 'monthly', 'daily',
  'recurring', 'the', 'a', 'an', 'and', 'of', 'for', 'on', 'with', 'to', 're', 'fw', 'fwd', 'teams', 'zoom', 'invite', 'invitation', 'updated', 'tentative']);
/** The meeting title as search keywords: its words, less filler like "sync", "weekly" or "re:". */
export function titleKeywords(subject) {
  const words = String(subject ?? '').replace(/[^\p{L}\p{N}/&+-]+/gu, ' ').split(' ').map((w) => w.replace(/^-+|-+$/g, '')).filter(Boolean);
  const keep = words.filter((w) => !STOP.has(w.toLowerCase()));
  return [...new Set(keep.length ? keep : words)];
}

/**
 * What the prep task's link asks Relay, in a new conversation: the meeting title as keywords,
 * searched across everything Relay remembers.
 */
export function prepQuestion(m) {
  const when = new Date(m.start).toLocaleString('en-US', { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const who = [].concat(m.attendees ?? []).map((a) => a.name).filter(Boolean);
  return [
    `Prep me for "${m.subject}" (${when}${who.length ? `, with ${who.slice(0, 8).join(', ')}${who.length > 8 ? ` and ${who.length - 8} more` : ''}` : ''}).`,
    `Keywords: ${titleKeywords(m.subject).join(', ')}.`,
    'Search everything you remember for them: my sessions, journal, earlier meetings, mail tasks and open tasks.',
    "Then tell me briefly: where each related project stands, what was already decided, what I owe or am owed by the people invited, and two or three questions I should raise.",
  ].join(' ');
}

/** Why an upcoming calendar entry does or doesn't get a prep task (for npm run check). */
export function prepVerdict(m, mc = {}, nowMs = Date.now()) {
  const st = Date.parse(m.start);
  if (!(st > nowMs)) return { prep: false, why: 'already started' };
  if (st > nowMs + prepDays(mc) * 864e5) return { prep: false, why: `more than ${prepDays(mc)} days out` };
  const k = keepMeeting(m, mc);
  if (!k.keep) return { prep: false, why: k.skip };
  if (isOneOnOne(m)) return { prep: false, why: `one-on-one (${inviteCount(m)} people on the invite)` };
  if (titleHas(m.subject, mc.prep_skip_subjects)) return { prep: false, why: 'no-prep word in title' };
  return { prep: true, why: `${inviteCount(m)} people on the invite` };
}
