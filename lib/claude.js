// Runs the local Claude Code CLI in print mode. It uses the CLI's own login
// (your Claude subscription), so Relay needs no API key and never reads tokens.
import { spawn } from 'node:child_process';

const WIN = process.platform === 'win32';
const quote = (a) => (WIN && /[\s"&|<>^]/.test(a) ? '"' + a.replace(/"/g, '""') + '"' : a);

/**
 * Start a command-line program. On Windows the CLI may be a .cmd shim, which needs a
 * shell; we hand the shell one quoted command line (Node warns about separate args).
 */
export function spawnCli(command, args, opts = {}) {
  if (WIN) return spawn([command, ...args].map(quote).join(' '), { ...opts, shell: true, windowsHide: true });
  return spawn(command, args, { ...opts, windowsHide: true });
}

/**
 * Spawn `claude -p`, write `input` to stdin, and call onEvent for each stream-json event.
 * Resolves with { code, stderr }. Returns { promise, kill }.
 */
export function runClaude({ command = 'claude', args, input, cwd, onEvent }) {
  const child = spawnCli(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '', stderr = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try { onEvent?.(JSON.parse(line)); } catch { /* ignore non-JSON lines */ }
    }
  });
  child.stderr.on('data', (c) => { stderr += c; });
  const promise = new Promise((resolve) => {
    child.on('error', (err) => resolve({ code: -1, stderr: String(err.message) }));
    child.on('close', (code) => resolve({ code, stderr }));
  });
  child.stdin.end(input);
  return { promise, kill: () => child.kill() };
}

/** A folder as a Claude Code permission path: `//` + absolute POSIX path (C:\x -> //c/x). */
export function permPath(abs) {
  const p = abs.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase()).replace(/\/+$/, '');
  return '/' + p + '/**';
}

/**
 * What the console may do, from console.access:
 *  read_only      read files and your sessions (default)
 *  files          also create and edit files, but only inside console.work_folder
 *  files_and_web  also read web pages and search the web
 * Shell commands stay off in every mode; sending anything still goes through Approvals.
 */
export function consoleTools(c = {}, workFolder) {
  const access = c.access ?? 'read_only';
  const allowed = new Set(c.allowed_tools ?? ['Read', 'Glob', 'Grep']);
  const denied = new Set(c.disallowed_tools ?? ['Bash', 'Write', 'Edit', 'NotebookEdit', 'WebFetch', 'WebSearch']);
  if (access === 'files' || access === 'files_and_web') {
    if (!workFolder) throw new Error('console.access needs console.work_folder (or console.cwd) to limit edits to one folder.');
    allowed.add(`Write(${permPath(workFolder)})`).add(`Edit(${permPath(workFolder)})`);
    // A bare Write/Edit deny would override the folder grant, so lift it; other folders stay unwritable.
    denied.delete('Write'); denied.delete('Edit');
  }
  if (access === 'files_and_web') {
    allowed.add('WebFetch').add('WebSearch');
    denied.delete('WebFetch'); denied.delete('WebSearch');
  }
  denied.add('Bash');
  return { access, allowed: [...allowed], denied: [...denied] };
}

/** Arguments for a console turn. */
export function consoleArgs({ cfg, memoryFile, mcpConfigFile, resume, workFolder, extraDirs = [] }) {
  const c = cfg.relay.console ?? {};
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--append-system-prompt-file', memoryFile, '--add-dir', cfg.claudeHome + '/projects'];
  const t = consoleTools(c, workFolder);
  if (t.access !== 'read_only') args.push('--add-dir', workFolder);
  for (const d of extraDirs) args.push('--add-dir', d);
  // Relay's own MCP tools: read today/people, queue drafts for approval, add commitments.
  if (mcpConfigFile) args.push('--mcp-config', mcpConfigFile);
  const allowed = [...t.allowed, ...(mcpConfigFile ? ['mcp__relay'] : [])];
  if (allowed.length) args.push('--allowedTools', allowed.join(','));
  if (t.denied.length) args.push('--disallowedTools', t.denied.join(','));
  if (cfg.relay.claude?.model) args.push('--model', cfg.relay.claude.model);
  if (resume) args.push('--resume', resume);
  return args;
}

/** Map a raw stream-json event to the small set the browser needs. */
export function toClientEvent(e) {
  if (e.type === 'system' && e.subtype === 'init') return { type: 'init', session_id: e.session_id };
  if (e.type === 'stream_event' && e.event?.type === 'content_block_delta' && e.event.delta?.type === 'text_delta')
    return { type: 'text', text: e.event.delta.text };
  if (e.type === 'stream_event' && e.event?.type === 'message_start') return { type: 'turn' };
  if (e.type === 'assistant') {
    const tools = (e.message?.content ?? []).filter((b) => b.type === 'tool_use');
    if (tools.length) return { type: 'tools', tools: tools.map((t) => ({ name: t.name.replace(/^mcp__relay__relay_/, 'Relay: '), target: t.input?.file_path ?? t.input?.pattern ?? t.input?.path ?? t.input?.to ?? t.input?.title ?? '' })) };
  }
  if (e.type === 'result') return { type: 'done', session_id: e.session_id, ok: !e.is_error, result: e.result, error: e.is_error ? (e.result || e.subtype) : null };
  return null;
}
