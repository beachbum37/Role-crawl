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
  const defaults = { project: routines.default_project ?? 'Other', lead: routines.default_lead ?? 2 };
  return {
    dir,
    relay,
    projects: projects.projects ?? [],
    actuarialKeywords: projects.actuarial_keywords ?? [],
    routineDefaults: defaults,
    routines: (routines.routines ?? []).map((r) => normalizeRoutine(r, defaults)),
    seedTasks: f('tasks.yaml').tasks ?? [],
    ideas: f('ideas.yaml').ideas ?? [],
    holidays: f('holidays.yaml'),
    permissions: f('permissions.yaml'),
    org: f('org.yaml'),
    mail: f('mail.yaml'),
    meetings: f('meetings.yaml'),
    manualSessions: f('sessions-manual.yaml').sessions ?? [],
    claudeHome: expandHome(relay.claude?.home ?? '~/.claude'),
  };
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Fill defaults and expand cadence sugar. Throws on an invalid routine. */
export function normalizeRoutine(r, defaults = { project: 'Other', lead: 2 }) {
  const out = { cadence: 'monthly', project: defaults.project, lead: defaults.lead, type: 'Analysis', ...r };
  if (!out.id || !out.title) throw new Error('A routine needs an id and a title.');
  out.lead = Number(out.lead);
  if (out.cadence === 'quarterly') { out.cadence = 'monthly'; out.months = out.months ?? [1, 4, 7, 10]; out.quarterly = true; }
  if (out.cadence === 'monthly') {
    out.start_day = Number(out.start_day);
    out.end_day = Number(out.end_day ?? out.start_day);
    if (!(out.start_day >= 1 && out.end_day >= out.start_day && out.end_day <= 23)) throw new Error(`Routine "${out.title}": business days must run 1-23, start before end.`);
  } else if (out.cadence === 'weekly') {
    const wd = WEEKDAYS.findIndex((d) => d.toLowerCase() === String(out.weekday ?? '').toLowerCase());
    if (wd < 1 || wd > 5) throw new Error(`Routine "${out.title}": weekly routines need a weekday, Monday to Friday.`);
    out.weekdayIndex = wd;
    out.weekday = WEEKDAYS[wd];
  } else {
    throw new Error(`Routine "${out.title}": cadence must be monthly, quarterly or weekly.`);
  }
  return out;
}
