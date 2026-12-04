// The dual-prioritization merge rule:
// 1. routines overdue, due now, or inside their lead window (in that order, then by start day)
// 2. commitments: those under this week's confirmed priorities first (in priority order),
//    then the rest, each group in your own order
// 3. later routines, by start day
// Done items drop out of the ranking.

/** Index of the first priority a commitment falls under, or Infinity. */
export function priorityIndex(c, priorities) {
  const i = priorities.findIndex((p) => (p.project && p.project === c.project) || (p.person_id && p.person_id === c.person_id));
  return i < 0 ? Infinity : i;
}

/**
 * @param routines     output of routinesNow (each has st, sortDay)
 * @param commitments  [{id,title,project,done,...}] in your order
 * @param priorities   this week's confirmed priorities [{text, project}] in order
 */
export function rank({ routines, commitments, priorities = [] }) {
  const rr = routines.map((r) => ({ ...r, kind: 'routine' }));
  const urgent = rr.filter((r) => r.st.w <= 2).sort((a, b) => a.st.w - b.st.w || a.sortDay - b.sortDay);
  const later = rr.filter((r) => r.st.w === 5).sort((a, b) => a.sortDay - b.sortDay);
  const mine = commitments.map((c, order) => {
    const pi = priorityIndex(c, priorities);
    const st = c.done ? { k: 'done', l: 'Done', w: 9 }
      : pi < Infinity ? { k: 'mine', l: 'Priority ' + (pi + 1), w: 3, pri: pi } : { k: 'mine', l: 'Your list', w: 3 };
    return { ...c, kind: 'commitment', st, _pi: pi, _order: order };
  });
  const open = mine.filter((c) => !c.done).sort((a, b) => a._pi - b._pi || a._order - b._order);
  const ranked = [...urgent, ...open, ...later].map((x, i) => ({ ...x, rank: i + 1 }));
  const done = [...rr, ...mine].filter((x) => x.st.k === 'done');
  return { open: ranked, done };
}
