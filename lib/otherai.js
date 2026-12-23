// Chats from other AI chat apps: ChatGPT, Microsoft Copilot and Google Gemini.
// None of them lets an outside app read your chat history, and Relay never signs in for you or
// borrows a sign-in. So each one comes in the way claude.ai does: from the app's own data
// export, or from text you copy out of it and paste. Everything stays in Relay's data folder.
import fs from 'node:fs';
import path from 'node:path';
import { filesOf, savePasted, loadPasted, rereadPasted } from './claudeai.js';

export const PLATFORMS = {
  chatgpt: { name: 'ChatGPT', link: (id) => `https://chatgpt.com/c/${id}` },
  copilot: { name: 'Copilot', link: () => null },
  gemini: { name: 'Gemini', link: () => null },
};

const GAP_MS = 30 * 60 * 1000; // exports without chat ids: prompts this close together make one chat
const iso = (t) => {
  if (t == null || t === '') return null;
  const d = typeof t === 'number' ? new Date(t < 1e12 ? t * 1000 : t) : new Date(t);
  return isNaN(d) ? null : d.toISOString();
};
const stripHtml = (h) => String(h ?? '').replace(/<br\s*\/?>|<\/p>|<\/li>|<\/h\d>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&amp;/g, '&')
  .replace(/\n{3,}/g, '\n\n').trim();
const firstLine = (t) => String(t).replace(/\s+/g, ' ').trim().slice(0, 90);
const json = (f) => { try { return JSON.parse(f.read().toString('utf8').replace(/^\uFEFF/, '')); } catch { return undefined; } };

// ---------- ChatGPT: conversations.json, each chat a tree of messages under `mapping` ----------
const isChatGPT = (v) => Array.isArray(v) && v.some((c) => c && typeof c === 'object' && c.mapping && typeof c.mapping === 'object');
function chatgptChats(list) {
  return list.filter((c) => c?.mapping).map((c) => {
    const nodes = c.mapping;
    // Follow the branch you ended on, back to the start; fall back to every node by time.
    const path_ = [];
    for (let id = c.current_node, guard = 0; id && nodes[id] && guard < 10000; id = nodes[id].parent, guard++) path_.unshift(nodes[id]);
    const seq = path_.length ? path_ : Object.values(nodes).sort((a, b) => (a.message?.create_time ?? 0) - (b.message?.create_time ?? 0));
    const msgs = seq.map((n) => n.message).filter(Boolean).map((m) => {
      const role = m.author?.role;
      const parts = Array.isArray(m.content?.parts) ? m.content.parts : m.content?.text ? [m.content.text] : [];
      const text = parts.map((p) => (typeof p === 'string' ? p : typeof p?.text === 'string' ? p.text : '')).join('\n').trim();
      return role === 'user' || role === 'assistant' ? { who: role === 'user' ? 'human' : 'assistant', at: iso(m.create_time), text } : null;
    }).filter((m) => m && m.text);
    const id = String(c.conversation_id ?? c.id ?? '');
    return { id, title: String(c.title ?? '').trim(), created: iso(c.create_time), updated: iso(c.update_time) ?? iso(c.create_time), msgs, url: id ? PLATFORMS.chatgpt.link(id) : null };
  });
}

// ---------- Gemini: Google Takeout, My Activity › Gemini Apps › MyActivity.json ----------
// An activity log, one entry per prompt ("Prompted …", the reply as HTML). It has no chat ids,
// so prompts close together in time make one chat, titled by its first prompt.
const isGemini = (v) => Array.isArray(v) && v.some((e) => e && /gemini|bard/i.test(String(e.header ?? '') + ' ' + [].concat(e.products ?? []).join(' ')) && typeof e.title === 'string');
function geminiChats(list) {
  const turns = list.filter((e) => e && typeof e.title === 'string' && iso(e.time))
    .map((e) => ({ at: iso(e.time), prompt: e.title.replace(/^(Prompted|Asked|Searched for|Used)\s+/i, '').trim(), reply: stripHtml((e.safeHtmlItem ?? []).map((h) => h.html).join('\n')), link: e.titleUrl }))
    .filter((t) => t.prompt).sort((a, b) => a.at.localeCompare(b.at));
  return groupTurns(turns, 'gemini');
}

// ---------- Copilot: the privacy dashboard's CSV (or any chat list in JSON) ----------
function csvRows(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}
export function copilotCsv(text) {
  const rows = csvRows(String(text).replace(/^\uFEFF/, ''));
  if (rows.length < 2) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (re, not) => head.findIndex((h) => re.test(h) && !(not && not.test(h)));
  const iTime = col(/time|date|created/);
  const iWho = col(/author|role|sender|speaker|from|participant/);
  const iText = col(/message|text|content|prompt|body|request|query/, /id$/);
  const iConv = col(/conversation|thread|chat|session/, /message|text|content/);
  const iTitle = col(/title|topic|subject|name/);
  if (iText < 0 || iTime < 0) {
    throw new Error(`This CSV doesn't look like a Copilot activity export: it needs a time column and a message column. Its columns are: ${rows[0].slice(0, 10).join(', ')}.`);
  }
  const lines = rows.slice(1).map((r) => ({
    at: iso(r[iTime]), text: String(r[iText] ?? '').trim(), conv: iConv >= 0 ? r[iConv] : null, title: iTitle >= 0 ? r[iTitle] : null,
    who: iWho < 0 ? 'human' : /user|you|human|me\b/i.test(r[iWho] ?? '') ? 'human' : 'assistant',
  })).filter((l) => l.at && l.text).sort((a, b) => a.at.localeCompare(b.at));
  if (iConv >= 0) {
    const by = new Map();
    for (const l of lines) { const k = String(l.conv || 'none'); if (!by.has(k)) by.set(k, []); by.get(k).push(l); }
    return [...by.entries()].map(([k, ls]) => {
      const first = ls.find((l) => l.who === 'human') ?? ls[0];
      const named = ls.find((l) => l.title)?.title ?? (/\s/.test(k) ? k : null); // an id is no title
      return { id: k, title: String(named || '').trim() || firstLine(first.text), created: ls[0].at, updated: ls.at(-1).at, msgs: ls.map(({ who, at, text }) => ({ who, at, text })), url: null };
    });
  }
  // No conversation column: lines close together in time make one chat.
  const turns = [];
  for (const l of lines) {
    if (l.who === 'human' || !turns.length) turns.push({ at: l.at, prompt: l.who === 'human' ? l.text : '', reply: l.who === 'human' ? '' : l.text });
    else turns.at(-1).reply = [turns.at(-1).reply, l.text].filter(Boolean).join('\n\n');
  }
  return groupTurns(turns.filter((t) => t.prompt || t.reply), 'copilot');
}

function groupTurns(turns, platform) {
  const chats = [];
  for (const t of turns) {
    const cur = chats.at(-1);
    if (cur && Date.parse(t.at) - Date.parse(cur.updated) <= GAP_MS) { cur.turns.push(t); cur.updated = t.at; }
    else chats.push({ turns: [t], created: t.at, updated: t.at });
  }
  return chats.map((c) => {
    const first = c.turns.find((t) => t.prompt) ?? c.turns[0];
    return {
      id: `${platform}-${c.created}`, title: firstLine(first.prompt || first.reply), created: c.created, updated: c.updated, url: null,
      msgs: c.turns.flatMap((t) => [t.prompt && { who: 'human', at: t.at, text: t.prompt }, t.reply && { who: 'assistant', at: t.at, text: t.reply }].filter(Boolean)),
    };
  });
}

/**
 * Which app an upload came from, and its chats; null when it isn't from ChatGPT, Copilot or
 * Gemini (claude.ai's own export is read elsewhere).
 */
export function detect(uploads) {
  const files = filesOf(uploads);
  for (const f of files.filter((x) => /\.json$/i.test(x.name))) {
    const v = json(f);
    if (isChatGPT(v)) return { platform: 'chatgpt', chats: chatgptChats(v) };
    if (isGemini(v)) return { platform: 'gemini', chats: geminiChats(v) };
  }
  if (files.some((f) => /gemini apps/i.test(f.name) && /\.html?$/i.test(f.name)) && !files.some((f) => /\.json$/i.test(f.name))) {
    throw new Error('This Google Takeout is in HTML. Make it again with My Activity set to JSON (Multiple formats › Activity records › JSON), then pick that .zip.');
  }
  const csv = files.filter((f) => /\.csv$/i.test(f.name));
  if (csv.length) return { platform: 'copilot', chats: csv.flatMap((f) => copilotCsv(f.read().toString('utf8'))) };
  return null;
}

/** Save one app's chats into dir/<platform>/, replacing that app's last import. */
export function importOther({ platform, chats }, dir) {
  const p = PLATFORMS[platform];
  const base = path.join(dir, platform);
  fs.rmSync(path.join(base, 'chats'), { recursive: true, force: true });
  fs.mkdirSync(path.join(base, 'chats'), { recursive: true });
  const index = [];
  const seen = new Set();
  for (const c of chats) {
    if (!c.msgs.length) continue;
    const uuid = String(c.id || c.created).replace(/[^\w.-]/g, '').slice(0, 80);
    if (!uuid || seen.has(uuid)) continue;
    seen.add(uuid);
    const title = c.title || firstLine(c.msgs[0].text);
    const file = path.join(base, 'chats', uuid + '.md');
    fs.writeFileSync(file, [`# ${title}`, `${p.name} chat · started ${String(c.created).slice(0, 10)} · last ${String(c.updated).slice(0, 10)}`, '',
      ...c.msgs.map((m) => `## ${m.who === 'human' ? 'You' : p.name} (${String(m.at ?? '').slice(0, 16).replace('T', ' ')})\n\n${m.text}\n`)].join('\n'));
    const asks = c.msgs.filter((m) => m.who === 'human').map((m) => m.text.replace(/\s+/g, ' ').slice(0, 600));
    index.push({ uuid, title, created: c.created, updated: c.updated ?? c.created, url: c.url, starred: false,
      prompts: asks.slice(0, 12).concat(asks.length > 12 ? [asks.at(-1)] : []),
      lastReply: (c.msgs.filter((m) => m.who === 'assistant').at(-1)?.text ?? '').slice(0, 3000), file });
  }
  if (!index.length) throw new Error(`No chats found in this ${p.name} export.`);
  fs.writeFileSync(path.join(base, 'index.json'), JSON.stringify({ imported: new Date().toISOString(), chats: index }));
  return { platform, name: p.name, count: index.length };
}

/** Text copied out of one of these apps, kept like a claude.ai paste in dir/<platform>/. */
export const savePastedOther = (platform, text, dir, names, at) => savePasted(text, path.join(dir, platform), names, at);
export const rereadPastedOther = (dir, names) => { for (const k of Object.keys(PLATFORMS)) rereadPasted(path.join(dir, k), names); };

/** Every imported or pasted chat from these apps: [{ platform, …index entry }]. */
export function loadOther(dir) {
  const out = [];
  const status = {};
  for (const [k, p] of Object.entries(PLATFORMS)) {
    let x = { imported: null, chats: [] };
    try { x = JSON.parse(fs.readFileSync(path.join(dir, k, 'index.json'), 'utf8')); } catch {}
    const pasted = loadPasted(path.join(dir, k));
    const have = new Set(x.chats.map((c) => c.uuid));
    const chats = [...x.chats, ...pasted.chats.filter((c) => !have.has(c.uuid))];
    status[k] = { name: p.name, imported: x.imported, count: x.chats.length, pasted: pasted.saved, pasted_text: pasted.text, pasted_chats: pasted.chats.length };
    out.push(...chats.map((c) => ({ ...c, platform: k })));
  }
  return { chats: out, status };
}
