// claude.ai chats, from the data export claude.ai offers (a .zip with conversations.json).
// Relay never signs in to claude.ai or reads its tokens: you download the export and import it.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/** Pull one file out of a .zip held in memory. Handles stored and deflated entries. */
export function unzipEntry(buf, want) {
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
  const names = [];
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
    names.push(name);
    if (path.posix.basename(name) === want) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + csize);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data);
      throw new Error(`Can't unpack ${name} (compression ${method}).`);
    }
    off += 46 + nlen + xlen + clen;
  }
  throw new Error(`No ${want} in that .zip. Is it the claude.ai data export? It holds: ${names.slice(0, 6).join(', ')}`);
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
export function findChats(text) {
  const clean = text.replace(/^\uFEFF/, '').trim();
  let data;
  try { data = JSON.parse(clean); }
  catch {
    // JSON Lines: one chat per line.
    const lines = clean.split(/\r?\n/).filter(Boolean);
    try { data = lines.map((l) => JSON.parse(l)); } catch { throw new Error('conversations.json could not be read as JSON.'); }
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
  throw new Error(`No chats found in conversations.json. It holds ${shape}. Send this message to whoever set up Relay.`);
}

/**
 * Import an export (.zip, or conversations.json itself). Writes a slim index plus one
 * readable transcript per chat into `dir`, replacing the previous import.
 * Returns { count }.
 */
export function importExport(buf, dir) {
  const raw = buf[0] === 0x50 && buf[1] === 0x4b ? unzipEntry(buf, 'conversations.json') : buf;
  const convs = findChats(raw.toString('utf8'));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'chats'), { recursive: true });
  const index = [];
  for (const c of convs) {
    const uuid = String(c.uuid ?? c.id ?? c.conversation_id ?? c.conversation_uuid ?? '');
    if (!uuid) continue;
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
  return { count: index.length };
}

let cache = null;
/** The imported chats, or [] before the first import. */
export function loadImported(dir) {
  const f = path.join(dir, 'index.json');
  let st;
  try { st = fs.statSync(f); } catch { return { imported: null, chats: [] }; }
  if (cache?.mtime !== st.mtimeMs || cache.f !== f) cache = { f, mtime: st.mtimeMs, value: JSON.parse(fs.readFileSync(f, 'utf8')) };
  return cache.value;
}
