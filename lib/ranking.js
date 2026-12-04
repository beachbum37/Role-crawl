// The dual-prioritization merge rule from the handoff:
// 1. routines overdue, due now, or inside their lead window (in that order, then by start day)
// 2. my tasks, in my order
// 3. later routines, by start day
// Done items drop out of the ranking.

const span = (r) => r.start_day + (r.end_day > r.start_day ? '–' + r.end_day : '');

export function routineStatus(r, today, done) {
  if (done) return { k: 'done', l: 'Done', w: 9 };
  if (today > r.end_day) return { k: 'late', l: 'Overdue · day ' + span(r), w: 0 };
  if (today >= r.start_day) return { k: 'due', l: 'Due now · day ' + span(r), w: 1 };
  if (r.start_day - today <= r.lead) return { k: 'soon', l: 'Starts day ' + r.start_day, w: 2 };
  return { k: 'later', l: 'Day ' + span(r), w: 5 };
}

/**
 * @param routines  routine configs (already filtered to this month)
 * @param tasks     [{id,title,project,type,done}] in the user's order
 * @param doneIds   Set of routine ids done this month
 * @param today     business-day position (may be fractional on non-business days)
 */
export function rank({ routines, tasks, doneIds, today }) {
  const rr = routines.map((r) => ({ ...r, kind: 'routine', st: routineStatus(r, today, doneIds.has(r.id)) }));
  const urgent = rr.filter((r) => r.st.w <= 2).sort((a, b) => a.st.w - b.st.w || a.start_day - b.start_day);
  const later = rr.filter((r) => r.st.w === 5).sort((a, b) => a.start_day - b.start_day);
  const mine = tasks.map((t) => ({ ...t, kind: 'task', st: t.done ? { k: 'done', l: 'Done', w: 9 } : { k: 'mine', l: 'Your list', w: 3 } }));
  const open = [...urgent, ...mine.filter((t) => !t.done), ...later].map((x, i) => ({ ...x, rank: i + 1 }));
  const done = [...rr, ...mine].filter((x) => x.st.k === 'done');
  return { open, done, all: [...open, ...done] };
}

export const routinesForMonth = (routines, month) => routines.filter((r) => !r.months || r.months.includes(month));
