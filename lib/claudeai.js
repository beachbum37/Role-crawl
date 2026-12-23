// claude.ai chats, from the data export claude.ai offers (a .zip with conversations.json).
// Relay never signs in to claude.ai or reads its tokens: you download the export and import it.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/** List the files in a .zip held in memory: [{ name, read() }]. Handles stored, deflated and zip64 entries. */
export function zipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('That file is not a readable .zip.');
  let count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  // Zip64: the real directory offset sits in the zip64 end record.
  if (off === 0xffffffff || count === 0xffff) {
    const loc = eocd - 20;
    if (loc >= 0 && buf.readUInt32LE(loc) === 0x07064b50) {
      const z = Number(buf.readBigUInt64LE(loc + 8));
      count = Number(buf.readBigUInt64LE(z + 32));
      off = Number(buf.readBigUInt64LE(z + 48));
    }
  }
  const out = [];
  for (let n = 0; n < count && buf.readUInt32LE(off) === 0x02014b50; n++) {
    const method = buf.readUInt16LE(off + 10);
    let csize = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28), xlen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32);
    let local = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nlen);
    // Zip64 sizes and offsets live in the extra field (id 0x0001).
    for (let x = off + 46 + nlen; x < off + 46 + nlen + xlen;) {
      const id = buf.readUInt16LE(x), sz = buf.readUInt16LE(x + 2);
      if (id === 1) {
        let p = x + 4;
        if (buf.readUInt32LE(off + 24) === 0xffffffff) p += 8;
        if (csize === 0xffffffff) { csize = Number(buf.readBigUInt64LE(p)); p += 8; }
        if (local === 0xffffffff) local = Number(buf.readBigUInt64LE(p));
      }
      x += 4 + sz;
    }
    if (!name.endsWith('/')) out.push({
      name,
      read() {
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const data = buf.subarray(start, start + csize);
        if (method === 0) return data;
        if (method === 8) return zlib.inflateRawSync(data);
        throw new Error(`Can't unpack ${name} (compression ${method}).`);
      },
    });
    off += 46 + nlen + xlen + clen;
  }
  return out;
}

/** Pull one file (matched by its name, without folders) out of a .zip held in memory. */
export function unzipEntry(buf, want) {
  const all = zipEntries(buf);
  const e = all.find((x) => path.posix.basename(x.name) === want);
  if (e) return e.read();
  throw new Error(`No ${want} in that .zip. Is it the claude.ai data export? It holds: ${all.slice(0, 6).map((x) => x.name).join(', ')}`);
}

const isZip = (b) => b.length > 3 && b[0] === 0x50 && b[1] === 0x4b;
const gunzip = (b) => (b.length > 2 && b[0] === 0x1f && b[1] === 0x8b ? zlib.gunzipSync(b) : b);

/**
 * Every file in what was uploaded, as one list: [{ name, in: [zip names], read() }].
 * Each upload is { name, buf } (or a bare Buffer). A .zip is opened, including .zip files
 * inside it; `in` records which .zip files a file came out of.
 */
export function filesOf(uploads) {
  const out = [];
  const add = (buf, name, inside, depth) => {
    if (isZip(buf) && depth < 4) {
      for (const e of zipEntries(buf)) {
        if (/\.zip$/i.test(e.name)) add(e.read(), e.name, [...inside, bare(name)], depth + 1);
        else out.push({ name: e.name, in: [...inside, bare(name)], read: () => gunzip(e.read()) });
      }
    } else out.push({ name, in: inside, read: () => gunzip(buf) });
  };
  for (const u of uploads) add(u.buf, u.name, [], 0);
  return out;
}

// The file named by one data_files entry: a string, or an object holding the name.
const fileNameOf = (d) => {
  if (typeof d === 'string') return d;
  if (!d || typeof d !== 'object') return null;
  for (const k of ['path', 'file', 'filename', 'file_name', 'name', 'key', 'url']) if (typeof d[k] === 'string') return d[k];
  return Object.values(d).find((v) => typeof v === 'string' && /\.(jsonl?|gz|zip)$/i.test(v)) ?? null;
};
const bare = (n) => path.posix.basename(String(n).replace(/\\/g, '/').split('?')[0]);
const dataLike = (f) => /\.(jsonl?|json\.gz|jsonl\.gz)$/i.test(f.name) || !/\.\w+$/.test(f.name);

// Chats in a list of files; files that hold something else are passed over.
function chatsFrom(files) {
  const chats = [];
  for (const f of files.filter(dataLike)) {
    try { chats.push(...findChats(f.read().toString('utf8'), bare(f.name))); }
    catch (e) { if (!/^No chats found|could not be read/.test(e.message)) throw e; }
  }
  return chats;
}

/** The chats in an export, following conversations.json's data_files list when it has one. */
function chatsIn(input) {
  const uploads = input.map((u, i) => (Buffer.isBuffer(u) ? { name: isZip(u) ? `upload-${i + 1}.zip` : 'conversations.json', buf: u } : u));
  const files = filesOf(uploads);
  // The files a data_files entry points to: that file, or everything inside a .zip of that name.
  const find = (want) => {
    const w = String(want).replace(/\\/g, '/').replace(/^\.?\//, '').split('?')[0];
    const one = files.find((f) => f.name === w) ?? files.find((f) => f.name.endsWith('/' + w)) ?? files.find((f) => bare(f.name) === bare(w));
    if (one) return [one];
    return files.filter((f) => f.in.includes(bare(w)));
  };
  // The table of contents lists data_files. claude.ai has called it conversations.json and
  // manifest-<…>.json, so it is recognized by what it holds, not by its name.
  let manifest = null;
  for (const f of files.filter((x) => /\.json$/i.test(x.name) && x.in.length === 0 || bare(x.name) === 'conversations.json' || /^manifest/i.test(bare(x.name)))) {
    let v = null;
    try { v = JSON.parse(f.read().toString('utf8').replace(/^\uFEFF/, '')); } catch {}
    if (v && !Array.isArray(v) && Array.isArray(v.data_files)) { manifest = v; break; }
  }
  if (!manifest) {
    // No table of contents: the chats are in the files themselves.
    const chats = chatsFrom(files);
    if (chats.length) return chats;
    throw new Error(`No chats found in what you picked. Is it the claude.ai data export? It holds: ${files.slice(0, 6).map((x) => x.name).join(', ')}`);
  }

  // The chats sit in the files the table of contents lists.
  // Only the files about chats matter; projects, memories and the like are left alone.
  const names = manifest.data_files.map(fileNameOf).filter(Boolean);
  const chatNames = names.filter((n) => /conversation|chat/i.test(bare(n)));
  const wanted = chatNames.length ? chatNames : names;
  const missing = wanted.filter((n) => !find(n).length);
  const chats = chatsFrom(wanted.flatMap(find));
  if (chats.length) return Object.assign(chats, { missing: missing.map(bare) });
  if (missing.length) {
    const all = names.map(bare);
    const many = missing.length > 1;
    // The manifest's own note on where the data files are, and any download links it holds.
    const note = typeof manifest.instructions === 'string' ? manifest.instructions.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
    const links = [];
    for (const d of manifest.data_files) {
      const name = bare(fileNameOf(d) ?? '');
      if (!missing.some((m) => bare(m) === name)) continue;
      const url = [d, ...(d && typeof d === 'object' ? Object.values(d) : [])].find((v) => typeof v === 'string' && /^https:\/\//i.test(v));
      if (url) links.push({ name, url });
    }
    const err = new Error(`The file you picked is only the export's table of contents. Your chats are in ${missing.map(bare).join(' and ')}, which Relay didn't get. `
      + `Download ${many ? 'those files' : 'that file'}, then pick ${many ? 'them' : 'it'} together with the table of contents (hold Ctrl and click each one). `
      + (note ? `The export's own note says: "${note}" ` : '')
      + `The export lists these files: ${all.join(', ')}.`);
    err.links = links;
    throw err;
  }
  throw new Error(`No chats found in ${wanted.slice(0, 3).map(bare).join(', ')}. Send this message to whoever set up Relay.`);
}

const textOf = (m) => {
  const blocks = Array.isArray(m.content) ? m.content : Array.isArray(m.content?.parts) ? m.content.parts.map((t) => ({ type: 'text', text: t })) : [];
  const t = blocks.filter((b) => (b.type === 'text' || !b.type) && typeof b.text === 'string').map((b) => b.text).join('\n');
  if (t) return t;
  return typeof m.content === 'string' ? m.content : String(m.text ?? '');
};

const msgsOf = (c) => c.chat_messages ?? c.messages ?? c.turns ?? null;
const looksLikeChat = (c) => c && typeof c === 'object' && !Array.isArray(c) && Array.isArray(msgsOf(c));

/** Find the chats wherever the export keeps them: a list, a list under a key, a map, or one chat per line. */
export function findChats(text, file = 'conversations.json') {
  const clean = text.replace(/^\uFEFF/, '').trim();
  let data;
  try { data = JSON.parse(clean); }
  catch {
    // JSON Lines: one chat per line.
    const lines = clean.split(/\r?\n/).filter(Boolean);
    try { data = lines.map((l) => JSON.parse(l)); } catch { throw new Error(`${file} could not be read as JSON.`); }
  }
  const seen = new Set();
  const walk = (v, depth) => {
    if (!v || typeof v !== 'object' || depth > 4 || seen.has(v)) return null;
    seen.add(v);
    if (Array.isArray(v)) {
      if (v.some(looksLikeChat)) return v.filter(looksLikeChat);
      for (const x of v) { const r = walk(x, depth + 1); if (r) return r; }
      return null;
    }
    if (looksLikeChat(v)) return [v];
    const vals = Object.values(v);
    if (vals.length && vals.every((x) => looksLikeChat(x) || x == null)) return vals.filter(Boolean);
    for (const x of vals) { const r = walk(x, depth + 1); if (r) return r; }
    return null;
  };
  const chats = walk(data, 0);
  if (chats) return chats;
  // Say what was there (names only, never content) so the import can be taught this layout.
  const shape = Array.isArray(data) ? `a list of ${data.length} items${data[0] && typeof data[0] === 'object' ? ' with fields ' + Object.keys(data[0]).slice(0, 12).join(', ') : ''}`
    : data && typeof data === 'object' ? 'an object with keys ' + Object.keys(data).slice(0, 12).join(', ') : typeof data;
  throw new Error(`No chats found in ${file}. It holds ${shape}. Send this message to whoever set up Relay.`);
}

/**
 * Import an export: one or more .zip files (an export can come split in several), or
 * conversations.json itself. Writes a slim index plus one readable transcript per chat
 * into `dir`, replacing the previous import. Returns { count }, plus `missing`: chat
 * files the export lists that were not picked, if any.
 */
export function importExport(input, dir) {
  const convs = chatsIn(Array.isArray(input) ? input : [input]);
  // Replace the last export's files only; pasted notes stay.
  fs.rmSync(path.join(dir, 'chats'), { recursive: true, force: true });
  fs.rmSync(path.join(dir, 'index.json'), { force: true });
  fs.mkdirSync(path.join(dir, 'chats'), { recursive: true });
  const index = [];
  const done = new Set();
  for (const c of convs) {
    const uuid = String(c.uuid ?? c.id ?? c.conversation_id ?? c.conversation_uuid ?? '');
    if (!uuid || done.has(uuid)) continue;
    done.add(uuid);
    c.uuid = uuid;
    c.name ??= c.title ?? c.summary_title;
    c.created_at ??= c.create_time ?? c.createdAt;
    c.updated_at ??= c.update_time ?? c.updatedAt ?? c.created_at;
    const who = (m) => { const r = String(m.sender ?? m.role ?? m.author?.role ?? m.author ?? '').toLowerCase(); return r === 'human' || r === 'user' ? 'human' : 'assistant'; };
    const msgs = (msgsOf(c) ?? []).map((m) => ({ who: who(m), at: m.created_at ?? m.create_time ?? m.timestamp, text: textOf(m).trim() })).filter((m) => m.text);
    if (!msgs.length) continue;
    const title = String(c.name ?? '').trim() || msgs[0].text.slice(0, 90);
    const file = path.join(dir, 'chats', c.uuid.replace(/[^\w-]/g, '') + '.md');
    fs.writeFileSync(file, [`# ${title}`, `claude.ai chat · started ${String(c.created_at).slice(0, 10)} · last ${String(c.updated_at).slice(0, 10)}`, '',
      ...msgs.map((m) => `## ${m.who === 'human' ? 'You' : 'Claude'} (${String(m.at ?? '').slice(0, 16).replace('T', ' ')})\n\n${m.text}\n`)].join('\n'));
    const asks = msgs.filter((m) => m.who === 'human').map((m) => m.text.replace(/\s+/g, ' ').slice(0, 600));
    index.push({
      uuid: c.uuid, title, created: c.created_at, updated: c.updated_at ?? c.created_at,
      starred: !!(c.is_starred ?? c.starred), prompts: asks.slice(0, 12).concat(asks.length > 12 ? [asks.at(-1)] : []),
      lastReply: (msgs.filter((m) => m.who === 'assistant').at(-1)?.text ?? '').slice(0, 3000), file,
    });
  }
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ imported: new Date().toISOString(), chats: index }));
  return convs.missing?.length ? { count: index.length, missing: convs.missing } : { count: index.length };
}

// ---------- Pasted text ----------
// The simple route: copy text out of claude.ai (your memory, or a list of chats Claude wrote for
// you) and paste it into Relay. It is kept as plain text in notes.md. Each conversation in it,
// with or without a claude.ai link, becomes a session; the rest is background for Ask Relay.

const CHAT_LINK = /https:\/\/claude\.ai\/chat\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const DATE_ISO = /\(?\b(20\d\d-\d\d-\d\d)\b\)?/;
const DATE_WORDS = /\(?\b((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.? \d{1,2},? 20\d\d)\b\)?/i;
const plain = (t) => t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, '').replace(/[*_`#>]+/g, ' ')
  .replace(/^\s*(?:[-•+]|\d+[.)])\s*/, '').replace(/\s*[(\[]\s*[)\]]\s*/g, ' ').replace(/\s*[-–—:|]+\s*$/, '').replace(/^\s*[-–—:|]+\s*/, '').replace(/\s+/g, ' ').trim();
const dateIn = (t) => {
  const iso = t.match(DATE_ISO)?.[1];
  if (iso) return iso;
  const w = t.match(DATE_WORDS)?.[1];
  const d = w ? new Date(w.replace(/(\w{3})\w*\.?/, '$1').replace(',', '')) : null;
  return d && !isNaN(d) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : null;
};
// A title exactly as Claude wrote it, less only the Markdown around it: heading marks, a list
// bullet, link brackets, bold or quote marks wrapping the whole title, a trailing date.
const WRAPS = [['**', '**'], ['__', '__'], ['*', '*'], ['_', '_'], ['`', '`'], ['"', '"'], ['\u201c', '\u201d'], ["'", "'"], ['\u2018', '\u2019']];
export const titleText = (t) => {
  let x = String(t ?? '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, '').trim();
  x = x.replace(/^(?:#{1,6}\s+|(?:[-•+]|\d+[.)])\s+)/, '');
  x = x.replace(new RegExp('\\s*[(\\[]\\s*(?:' + DATE_ISO.source.replace(/\\\(\?|\\\)\?/g, '') + '|' + DATE_WORDS.source.replace(/\\\(\?|\\\)\?/g, '') + ')\\s*[)\\]]\\s*$', 'i'), '');
  x = x.replace(/\s*[-–—|·,]\s*(?:20\d\d-\d\d-\d\d)\s*$/, '').replace(/\s*[-–—:|·]+\s*$/, '').trim();
  for (let again = true; again;) {
    again = false;
    for (const [a, b] of WRAPS) if (x.length > a.length + b.length && x.startsWith(a) && x.endsWith(b)) { x = x.slice(a.length, -b.length).trim(); again = true; }
  }
  return x.replace(/\s+/g, ' ').slice(0, 300);
};
const noDates = (t) => t.replace(new RegExp(DATE_ISO.source, 'g'), '').replace(new RegExp(DATE_WORDS.source, 'gi'), '');
// Headings that introduce a list of conversations (as opposed to facts about you).
const CONV_HEAD = /\b(conversations?|chats?|sessions?|discussions?|threads?|projects? worked on)\b/i;
// The project a heading is about: its name exactly, or a heading holding every word of the name
// ("Monthly indication cycle" is about "Monthly cycle"). Other never matches. Returns the name or null.
const words = (t) => String(t).toLowerCase().split(/[^a-z0-9$]+/).filter((w) => w.length > 1);
export function projectFor(heading, names = []) {
  const h = String(heading ?? '').trim().toLowerCase();
  if (!h) return null;
  const hw = new Set(words(h));
  let best = null;
  for (const n of names) {
    if (!n || n === 'Other') continue;
    if (n.toLowerCase() === h) return n;
    const nw = words(n);
    if (nw.length && nw.every((w) => hw.has(w)) && (!best || nw.length > words(best).length)) best = n;
  }
  return best;
}
// "Title: …", "Summary: …", "Date: …" labels, bold or not.
const label = (line) => line.replace(/[*_]/g, '').match(/^\s*(?:[-•+]|\d+[.)])?\s*(title|conversation|chat|session|summary|about|date|when|topic|project)\s*[:：]\s*(.*)$/i);
const shortHash = (t) => { let h = 2166136261; for (const ch of t) h = Math.imul(h ^ ch.codePointAt(0), 16777619); return (h >>> 0).toString(16).padStart(8, '0'); };

/**
 * Text selected on the page and copied loses its Markdown: headings and **bold** become plain
 * lines. Put heading marks back: a short line on its own, after a blank line, with text under it.
 * Under a heading about conversations, such lines are conversation titles (###); the first short
 * line right under a title is its summary, not another title.
 */
export function withHeadings(text, projectNames = []) {
  const isList = (t) => CONV_HEAD.test(t) && t.split(/\s+/).length <= 6 || !!projectFor(t, projectNames) || (t.trim().toLowerCase() === 'other' && projectNames.includes('Other'));
  if (/^\s*#{1,6}\s/m.test(text) || /\*\*[^*]+\*\*/.test(text)) return text;
  const lines = text.split('\n');
  const isDate = (t) => /^\(?\s*(?:date\s*[:：]\s*)?\S+(?: \S+){0,3}\s*\)?$/i.test(t) && !!dateIn(t) && t.length < 30;
  let inConv = false, titleOpen = false;
  return lines.map((line, i) => {
    const t = line.trim();
    if (!t) return line;
    const prevBlank = i === 0 || !lines[i - 1].trim();
    const next = lines.slice(i + 1).find((x) => x.trim());
    const headingLike = prevBlank && next !== undefined && t.length <= 90 && !/[.!?;,:]$/.test(t)
      && !/^(?:[-•+*]|\d+[.)])\s/.test(t) && !isDate(t) && !label(t);
    if (!headingLike) { if (!isDate(t)) titleOpen = false; return line; }
    if (isList(t)) { inConv = true; titleOpen = false; return '## ' + t; }
    if (inConv) {
      if (titleOpen) { titleOpen = false; return line; } // the summary under a title
      titleOpen = true;
      return '### ' + t;
    }
    return '## ' + t;
  }).join('\n');
}

/**
 * The conversations in pasted text. A conversation is any of:
 *  - a line with a claude.ai chat link (titled by the link text or the line);
 *  - a "Title: …" line (with "Summary:" / "Date:" lines after it);
 *  - under a heading about conversations/chats/sessions: a sub-heading, a **bold** lead,
 *    or a list item "Title — summary", with the text under it as its summary.
 * Everything else is left as notes.
 */
export function chatsInText(text, at = new Date().toISOString(), projectNames = []) {
  // A heading about one of your projects is a list of conversations too (the import prompt asks
  // Claude to group them by project). Under it, only sub-headings and **bold** titles start a
  // conversation; plain list items are notes about it.
  const isOther = (t) => t.trim().toLowerCase() === 'other' && projectNames.includes('Other');
  const projHead = (t) => !CONV_HEAD.test(t) && (!!projectFor(t, projectNames) || isOther(t));
  const isList = (t) => CONV_HEAD.test(t) || projHead(t);
  let byProject = false;
  let sticky = null;         // set by a "Conversations" heading: are same-level headings after it its categories?
  const lines = withHeadings(text.replace(/\r/g, ''), projectNames).split('\n');
  const out = new Map();
  const heads = [];          // heading text by level
  let convLevel = 0;         // level of the heading that started a list of conversations (0 = none)
  let cur = null;            // the conversation being read

  const finish = () => {
    if (!cur) return;
    const title = titleText(cur.title);
    const summary = cur.about.map((x) => plain(noDates(x))).filter((x) => x.length > 2).join(' ').slice(0, 1200);
    if (title && !/^(link|chat|open|here|summary|untitled)$/i.test(title)) {
      const key = cur.uuid ?? 'note-' + shortHash(title.toLowerCase());
      if (!out.has(key) && ![...out.values()].some((c) => c.title.toLowerCase() === title.toLowerCase())) {
        // A date on the title line, or in the first lines under it ("2026-11-20", "Date: Oct 2, 2026").
        const when = cur.date ?? cur.about.slice(0, 2).map(dateIn).find(Boolean) ?? at;
        const topic = cur.topic ?? null;
        out.set(key, { uuid: key, link: !!cur.uuid, title, created: when, updated: when, starred: false,
          prompts: [title, summary, topic].filter(Boolean), lastReply: summary, topic, pasted: true });
      }
    }
    cur = null;
  };
  const start = (title, rest, uuid = null, kind = 'other') => {
    // A heading with nothing under it before the next entry was a topic group, not a conversation.
    if (cur?.kind === 'heading' && !cur.about.length) cur = null;
    finish();
    cur = { kind, title, about: rest ? [rest] : [], uuid, date: dateIn(title) ?? (rest ? dateIn(rest) : null), topic: heads.slice(1).filter(Boolean).filter((h) => !CONV_HEAD.test(h)).at(-1) ?? null };
  };

  for (const line of lines) {
    const h = line.match(/^\s*(#{1,6})\s+(.*)$/);
    const link = line.match(CHAT_LINK);
    if (h && !link) {
      const lvl = h[1].length, txt = plain(h[2]);
      if (convLevel && lvl <= convLevel) {
        // "## Conversations" straight followed by "## Marital Neutral", "## Monthly indication cycle" …
        // at the same level: those are categories of the conversations, not the end of them.
        if (sticky && lvl === convLevel && (sticky.empty || sticky.on)) {
          if (cur?.kind === 'heading' && !cur.about.length) cur = null;
          finish();
          heads[lvl] = txt; heads.length = lvl + 1;
          sticky.on = true; byProject = true;
          continue;
        }
        convLevel = 0; sticky = null;
      }
      if (convLevel && lvl > convLevel) {
        // A sub-heading inside a conversation list: a topic group if more headings sit under it
        // is unknowable here, so treat it as a conversation; a later deeper heading makes it a topic.
        heads.length = lvl;
        start(h[2], '', null, 'heading');
        heads[lvl] = txt;
        continue;
      }
      finish();
      heads[lvl] = txt; heads.length = lvl + 1;
      if (isList(txt)) { convLevel = lvl; byProject = projHead(txt); sticky = CONV_HEAD.test(txt) ? { empty: true, on: false } : null; }
      continue;
    }
    if (sticky && !sticky.on && line.trim()) sticky.empty = false;
    if (link) {
      const linkText = line.match(/\[([^\]]+)\]\(https:\/\/claude\.ai\/chat\//)?.[1];
      let title = linkText ?? line.replace(/\[[^\]]*\]\([^)]*\)/g, '').split(/\s[-–—:|]\s/)[0];
      if (!plain(noDates(title)) || /^(link|chat|open|here)$/i.test(plain(title))) title = heads.filter(Boolean).at(-1) ?? 'claude.ai chat';
      const rest = line.replace(/\[[^\]]*\]\([^)]*\)/g, '').replace(/https?:\/\/\S+/g, '').replace(title, '');
      start(title, rest, link[1].toLowerCase());
      if (!cur.date) cur.date = dateIn(line);
      continue;
    }
    const lab = label(line);
    if (lab) {
      const [, key, val] = lab;
      if (/^(title|conversation|chat|session)$/i.test(key) && val.trim()) { start(val); continue; }
      if (cur && /^(date|when)$/i.test(key)) { cur.date = dateIn(val) ?? cur.date; continue; }
      if (cur && /^(topic|project)$/i.test(key)) { cur.topic = plain(val); continue; }
      if (cur && val.trim()) { cur.about.push(val); continue; }
    }
    if (convLevel) {
      const item = line.match(/^\s*(?:[-•+]|\d+[.)])\s+(.*)$/);
      const indented = /^\s{2,}\S/.test(line) || /^\t/.test(line);
      const bold = line.match(/^\s*(?:(?:[-•+]|\d+[.)])\s+)?\*\*([^*]+?)\*\*\s*[:：\-–—]?\s*(.*)$/);
      if (indented && cur) { cur.about.push(line.replace(/^\s*(?:[-•+]|\d+[.)])\s+/, '')); continue; }
      // A **bold** lead starts a conversation, except inside one that has a heading and text already.
      // A bold line ending in a colon ("**Titles with no details:**") is a label, not a title.
      if (bold && !(/[:：]\s*$/.test(bold[1]) && !bold[2].trim()) && !(cur?.kind === 'heading' && cur.about.length)) { start(bold[1], bold[2], null, 'bold'); continue; }
      if (item) {
        // "Title — summary" or "Title: summary" starts a conversation. A plain item is a
        // conversation in a plain list, or a detail under a heading or bold title.
        const m = item[1].match(/^(.{3,100}?)\s+[-–—]\s+(.*)$/) ?? item[1].match(/^([^:]{3,100}):\s+(.*)$/);
        if (!byProject && m && (!cur || cur.kind === 'item' || (cur.kind === 'heading' && !cur.about.length))) { start(m[1], m[2], null, 'item'); continue; }
        if (!byProject && (!cur || cur.kind === 'item')) { start(item[1], '', null, 'item'); continue; }
      }
    }
    if (cur && line.trim()) cur.about.push(line.replace(/^\s*(?:[-•+]|\d+[.)])\s+/, ''));
    else if (cur && !line.trim() && cur.about.length && !convLevel) finish();
  }
  finish();
  return [...out.values()];
}

/** Save pasted text as notes.md (replacing the last paste). Returns { chats, chars }. */
export function savePasted(text, dir, projectNames = [], at = new Date().toISOString()) {
  const t = String(text ?? '').replace(/\r/g, '').trim();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'notes.md');
  if (!t) { fs.rmSync(file, { force: true }); fs.rmSync(path.join(dir, 'pasted.json'), { force: true }); return { chats: 0, chars: 0 }; }
  fs.writeFileSync(file, t + '\n');
  const chats = chatsInText(t, at, projectNames).map((c) => ({ ...c, file }));
  fs.writeFileSync(path.join(dir, 'pasted.json'), JSON.stringify({ saved: at, chats }));
  return { chats: chats.length, chars: t.length, titles: chats.map((c) => c.title) };
}

/** Read the saved paste again with today's rules and project list; keeps the date it was pasted. */
export function rereadPasted(dir, projectNames = []) {
  const p = loadPasted(dir);
  if (p.text) savePasted(p.text, dir, projectNames, p.saved);
}

/** The pasted text and when it was saved, or empty. */
export function loadPasted(dir) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'pasted.json'), 'utf8'));
    return { saved: meta.saved, text: fs.readFileSync(path.join(dir, 'notes.md'), 'utf8'), chats: meta.chats };
  } catch { return { saved: null, text: '', chats: [] }; }
}

let cache = null;
function loadExport(dir) {
  const f = path.join(dir, 'index.json');
  let st;
  try { st = fs.statSync(f); } catch { return { imported: null, chats: [] }; }
  if (cache?.mtime !== st.mtimeMs || cache.f !== f) cache = { f, mtime: st.mtimeMs, value: JSON.parse(fs.readFileSync(f, 'utf8')) };
  return cache.value;
}

/** The chats from the data export plus those from pasted text (the export wins for the same chat). */
export function loadImported(dir) {
  const x = loadExport(dir);
  const p = loadPasted(dir);
  const have = new Set(x.chats.map((c) => c.uuid));
  return { imported: x.imported, pasted: p.saved, chats: [...x.chats, ...p.chats.filter((c) => !have.has(c.uuid))] };
}
