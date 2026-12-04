import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';

const cache = new Map();

export function loadYaml(file, fallback = {}) {
  let st;
  try { st = fs.statSync(file); } catch { return fallback; }
  const hit = cache.get(file);
  if (hit && hit.mtime === st.mtimeMs) return hit.value;
  const value = YAML.parse(fs.readFileSync(file, 'utf8')) ?? fallback;
  cache.set(file, { mtime: st.mtimeMs, value });
  return value;
}

export function expandHome(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/** Re-reads changed files on every call, so YAML edits apply without a restart. */
export function loadConfig(dir) {
  const f = (name) => loadYaml(path.join(dir, name));
  const relay = f('relay.yaml');
  const projects = f('projects.yaml');
  const routines = f('routines.yaml');
  return {
    dir,
    relay,
    projects: projects.projects ?? [],
    actuarialKeywords: projects.actuarial_keywords ?? [],
    routines: (routines.routines ?? []).map((r) => ({
      project: 'Monthly cycle',
      lead: routines.default_lead ?? 2,
      ...r,
      end_day: r.end_day ?? r.start_day,
    })),
    seedTasks: f('tasks.yaml').tasks ?? [],
    ideas: f('ideas.yaml').ideas ?? [],
    holidays: f('holidays.yaml'),
    manualSessions: f('sessions-manual.yaml').sessions ?? [],
    claudeHome: expandHome(relay.claude?.home ?? '~/.claude'),
  };
}
