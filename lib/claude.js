// Runs the local Claude Code CLI in print mode. It uses the CLI's own login
// (your Claude subscription), so Relay needs no API key and never reads tokens.
import { spawn } from 'node:child_process';

const WIN = process.platform === 'win32';
const quote = (a) => (WIN && /[\s"&|<>^]/.test(a) ? '"' + a.replace(/"/g, '""') + '"' : a);

/**
 * Spawn `claude -p`, write `input` to stdin, and call onEvent for each stream-json event.
 * Resolves with { code, stderr }. Returns { promise, kill }.
 */
export function runClaude({ command = 'claude', args, input, cwd, onEvent }) {
  // On Windows the CLI may be a .cmd shim, which needs a shell to run.
  const child = spawn(command, WIN ? args.map(quote) : args, { cwd, shell: WIN, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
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

/** Arguments for a console turn. */
export function consoleArgs({ cfg, memoryFile, mcpConfigFile, resume }) {
  const c = cfg.relay.console ?? {};
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--append-system-prompt-file', memoryFile, '--add-dir', cfg.claudeHome + '/projects'];
  // Relay's own MCP tools: read today/people, queue drafts for approval, add commitments.
  if (mcpConfigFile) args.push('--mcp-config', mcpConfigFile);
  const allowed = [...(c.allowed_tools ?? []), ...(mcpConfigFile ? ['mcp__relay'] : [])];
  if (allowed.length) args.push('--allowedTools', allowed.join(','));
  if (c.disallowed_tools?.length) args.push('--disallowedTools', c.disallowed_tools.join(','));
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
