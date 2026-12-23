// Reads Claude Code session history from ~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl,
// keeps only actuarial sessions, and files each under a project.
import fs from 'node:fs';
import { projectFor } from './claudeai.js';
import path from 'node:path';

const cache = new Map(); // file -> { key, value }

const textOf = (content) => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  if (content.some((b) => b?.type === 'tool_result')) return '';
  return content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
};

const NOISE = /^\s*(<command-|<local-command|<bash-|Caveat:|\[Request interrupted)/;
const cleanPrompt = (t) =>
  t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/@"[^"]*\/([^/"]+)"/g, '@$1') // shorten attachment paths
    .replace(/\s+/g, ' ')
    .trim();

/** Parse one session file into a summary. Returns null for empty/sidechain-only files. */
export function parseSession(file) {
  const st = fs.statSync(file);
  const key = st.mtimeMs + ':' + st.size;
  const hit = cache.get(file);
  if (hit?.key === key) return hit.value;

  let id = path.basename(file, '.jsonl'), cwd = null, first = null, last = null, title = null, lastReply = '';
  const prompts = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    // Claude Code has stored titles several ways over versions: summary, custom-title, ai-title.
    const t = d.customTitle ?? (d.type === 'summary' ? d.summary : null) ?? d.aiTitle
      ?? (/title/i.test(String(d.type ?? '')) ? d.title ?? d.value : null);
    if (typeof t === 'string' && t.trim()) title = t.trim();
    if (d.isSidechain || (d.type !== 'user' && d.type !== 'assistant')) continue;
    if (d.sessionId) id = d.sessionId;
    if (d.cwd) cwd = d.cwd;
    if (d.timestamp) { first ??= d.timestamp; last = d.timestamp; }
    if (d.type === 'user' && !d.isMeta) {
      const txt = textOf(d.message?.content);
      if (txt && !NOISE.test(txt)) { const c = cleanPrompt(txt); if (c) prompts.push(c); }
    } else if (d.type === 'assistant') {
      const txt = textOf(d.message?.content).trim();
      if (txt) lastReply = txt;
    }
  }
  const value = prompts.length
    ? { id, file, cwd, started: first, lastMoved: last ?? st.mtime.toISOString(), title: title ?? prompts[0].slice(0, 90), prompts, lastReply }
    : null;
  cache.set(file, { key, value });
  return value;
}

/** All top-level session files under claudeHome/projects. */
export function scanSessionFiles(claudeHome) {
  const root = path.join(claudeHome, 'projects');
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return []; }
  return dirs.flatMap((d) => {
    const dir = path.join(root, d.name);
    try { return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f)); } catch { return []; }
  });
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const matcher = (kw) => {
  const caseSensitive = /^[A-Z0-9/]{1,4}$/.test(kw);
  return new RegExp(`(^|[^A-Za-z0-9])${escRe(kw)}($|[^A-Za-z0-9])`, caseSensitive ? '' : 'i');
};
const weight = (kw) => kw.split(/\s+/).length;
// Words too common in this work to file a session on their own.
const GENERIC = new Set(['limit', 'limits', 'market', 'markets', 'strategy', 'forecast', 'cycle', 'monthly', 'quarterly', 'annual', 'standard', 'project', 'projects',
  'analysis', 'review', 'other', 'work', 'data', 'report', 'reports', 'plan', 'model', 'models', 'study', 'bottom', 'line', 'severity', 'frequency', 'rate', 'rates',
  'loss', 'losses', 'update', 'team', 'with', 'from', 'into', 'and', 'the', 'for', 'new', 'level', 'development', 'process', 'program', 'programs',
  'product', 'products', 'pricing', 'claims', 'claim', 'management', 'planning', 'operations', 'research', 'business', 'system', 'systems',
  'tool', 'tools', 'automation', 'testing', 'support', 'general', 'misc', 'admin', 'internal', 'external', 'review', 'reviews', 'indication', 'indications']);
const nameWords = (name) => name.split(/[^A-Za-z0-9]+/).filter((w) => w.length >= 4 && !GENERIC.has(w.toLowerCase()));

/**
 * Pick the best project for a text by keyword score (multi-word keywords weigh more).
 * Returns null when nothing actuarial is found.
 */
export function classify(text, projects, actuarialKeywords) {
  let best = null;
  for (const p of projects) {
    // A project's own name counts as a keyword, so a new project works before you give it keywords;
    // each distinctive word of the name counts for half ("Marital Neutral" files "CDI marital status").
    const own = p.name && p.name !== 'Other' ? [p.name] : [];
    const kws = [...own, ...(p.keywords ?? [])];
    let score = kws.reduce((s, kw) => s + (matcher(String(kw)).test(text) ? weight(String(kw)) : 0), 0);
    if (own.length && own[0].includes(' ')) score += nameWords(own[0]).filter((w) => matcher(w).test(text)).length * 0.5;
    if (score > 0 && (!best || score > best.score)) best = { project: p.name, score };
  }
  if (best) return best;
  if (actuarialKeywords.some((kw) => matcher(String(kw)).test(text))) return { project: 'Other', score: 0 };
  return null;
}

const firstSentence = (s, n = 160) => {
  const t = s.replace(/[#*`>_]/g, '').replace(/\s+/g, ' ').trim();
  const m = t.match(/^.{20,}?[.!?](\s|$)/);
  const out = m ? m[0].trim() : t;
  return out.length > n ? out.slice(0, n - 1) + '…' : out;
};

const slug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

/**
 * Sessions, newest first: local Claude Code sessions plus manual claude.ai threads from config.
 * Each has `auto` (the keyword filter's verdict) and `included` (your checkbox, else auto).
 * By default only included (job-relevant) sessions are returned; pass all: true for every one.
 */
export function listSessions(cfg, { internalIds = new Set(), consoleIds = new Set(), internalDir = null, flags = new Map(), titles = new Map(), imported = [], projectOf = new Map(), all = false } = {}) {
  // A project you picked for a session beats the keywords, as long as the project still exists.
  const names = new Set(cfg.projects.map((p) => p.name));
  const picked = (id) => (names.has(projectOf.get(id)) ? projectOf.get(id) : null);
  const s = cfg.relay.sessions ?? {};
  const has = (list, cwd) => (list ?? []).some((p) => cwd && cwd.includes(p));
  const local = [];
  for (const file of scanSessionFiles(cfg.claudeHome)) {
    let sess;
    try { sess = parseSession(file); } catch { continue; }
    if (!sess || internalIds.has(sess.id)) continue;
    if (internalDir && sess.cwd && sess.cwd.startsWith(internalDir)) continue;
    const text = [sess.title, ...sess.prompts.slice(0, 8)].join('\n');
    const forcedOut = (s.exclude_ids ?? []).includes(sess.id) || has(s.exclude_paths, sess.cwd);
    const forcedIn = (s.include_ids ?? []).includes(sess.id) || has(s.include_paths, sess.cwd) || consoleIds.has(sess.id);
    const c = classify(text, cfg.projects, cfg.actuarialKeywords);
    const auto = !forcedOut && (forcedIn || !!c);
    local.push({
      id: sess.id,
      source: consoleIds.has(sess.id) ? 'relay' : 'claude-code',
      project: picked(sess.id) ?? c?.project ?? 'Other', picked: !!picked(sess.id),
      title: titles.get(sess.id) ?? sess.title,
      auto_title: sess.title,
      line: firstSentence(sess.lastReply || sess.prompts.at(-1) || ''),
      lastMoved: sess.lastMoved,
      cwd: sess.cwd,
      file: sess.file,
      prompts: sess.prompts,
      lastReply: sess.lastReply,
      resumable: true,
      url: null,
      auto,
      included: flags.get(sess.id) ?? auto,
    });
  }
  // claude.ai chats (and other AI apps') from your data export: real titles, your asks, and a transcript Ask Relay can read.
  // Chats from ChatGPT, Copilot and Gemini come the same way, marked with their app.
  const APPS = { chatgpt: 'ChatGPT', copilot: 'Copilot', gemini: 'Gemini' };
  const chats = imported.map((c) => {
    const app = APPS[c.platform] ?? null;
    const id = app ? `ext-${c.platform}-${c.uuid}` : 'cai-' + c.uuid;
    // A pasted chat filed under a heading named like a project goes there.
    // Other is the catch-all, so a chat filed under Other is still sorted by keywords.
    const byTopic = c.topic && projectFor(c.topic, cfg.projects.map((p) => p.name));
    const cl = byTopic ? { project: byTopic } : classify([c.title, ...c.prompts.slice(0, 8)].join('\n'), cfg.projects, cfg.actuarialKeywords);
    // Pasted conversations were picked as work-related when you asked Claude for them, so they start checked.
    const auto = !(s.exclude_ids ?? []).includes(id) && ((s.include_ids ?? []).includes(id) || !!cl || !!c.pasted);
    return {
      id, source: app ?? 'claude.ai', project: picked(id) ?? cl?.project ?? 'Other', picked: !!picked(id),
      title: titles.get(id) ?? c.title, auto_title: c.title,
      line: firstSentence(c.lastReply || c.prompts.at(-1) || ''),
      lastMoved: c.updated, started: c.created, file: c.file, prompts: c.prompts, lastReply: c.lastReply,
      resumable: false, url: app ? c.url ?? null : c.pasted && !c.link ? null : `https://claude.ai/chat/${c.uuid}`, starred: !!c.starred,
      auto, included: flags.get(id) ?? auto,
    };
  });
  const have = new Set(chats.map((c) => c.auto_title.toLowerCase()));
  const manual = cfg.manualSessions.filter((m) => !have.has(String(m.title).toLowerCase())).map((m) => {
    const id = 'manual-' + slug(m.title);
    return {
      id,
      source: 'claude.ai',
      // A project named in the file wins; Other or none means sort it by keywords like any session.
      project: picked(id) ?? (m.project && m.project !== 'Other' && names.has(m.project) ? m.project : classify([m.title, m.summary].filter(Boolean).join('\n'), cfg.projects, cfg.actuarialKeywords)?.project ?? 'Other'), picked: !!picked(id),
      title: titles.get(id) ?? m.title,
      auto_title: m.title,
      line: m.summary ?? '',
      lastMoved: String(m.date instanceof Date ? m.date.toISOString() : m.date),
      prompts: [],
      lastReply: m.summary ?? '',
      resumable: false,
      url: m.url ?? null,
      auto: true,
      included: flags.get(id) ?? true,
    };
  });
  return [...local, ...chats, ...manual]
    .filter((x) => all || x.included)
    .sort((a, b) => String(b.lastMoved).localeCompare(String(a.lastMoved)));
}
