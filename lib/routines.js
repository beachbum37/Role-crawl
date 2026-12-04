// Routine status for any cadence, relative to `now`, in business days.
import { holidayMap, businessDays, ymd } from './bizdays.js';

const pad = (n) => String(n).padStart(2, '0');

/** ISO week key, e.g. 2026-W49. */
export function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const week = Math.ceil(((t - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7);
  return `${y}-W${pad(week)}`;
}

const isBusinessDay = (d, hcfg) => d.getDay() !== 0 && d.getDay() !== 6 && !holidayMap(d.getFullYear(), hcfg).has(ymd(d));

/** Business days from a to b (b later => positive). Same day => 0. */
export function bdBetween(a, b, hcfg) {
  const s = new Date(a.getFullYear(), a.getMonth(), a.getDate());
  const e = new Date(b.getFullYear(), b.getMonth(), b.getDate());
  const sign = e >= s ? 1 : -1;
  let n = 0;
  for (let d = new Date(s); sign > 0 ? d < e : d > e; d.setDate(d.getDate() + sign)) {
    const next = new Date(d); next.setDate(d.getDate() + sign);
    if (isBusinessDay(sign > 0 ? next : d, hcfg)) n += sign;
  }
  return n;
}

const span = (r) => r.start_day + (r.end_day > r.start_day ? '–' + r.end_day : '');

/** Status of a business-day-of-month routine; `today` is the month position (fractional off business days). */
export function monthlyStatus(r, today, done) {
  if (done) return { k: 'done', l: 'Done', w: 9 };
  if (today > r.end_day) return { k: 'late', l: 'Overdue · day ' + span(r), w: 0 };
  if (today >= r.start_day) return { k: 'due', l: 'Due now · day ' + span(r), w: 1 };
  if (r.start_day - today <= r.lead) return { k: 'soon', l: 'Starts day ' + r.start_day, w: 2 };
  return { k: 'later', l: 'Day ' + span(r), w: 5 };
}

/**
 * Routines that apply now, each with its period key (for done marks), status and a
 * sort day (business day of month it starts).
 */
export function routinesNow(routines, { now, day, hcfg, isDone }) {
  const out = [];
  for (const r of routines) {
    if (r.cadence === 'monthly') {
      if (r.months && !r.months.includes(day.month)) continue;
      const period = day.monthKey;
      out.push({ ...r, period, sortDay: r.start_day, st: monthlyStatus(r, day.today, isDone(r.id, period)) });
    } else if (r.cadence === 'weekly') {
      // This week's occurrence, pushed to the next business day if it lands on a holiday.
      const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
      let due = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + r.weekdayIndex - 1);
      while (!isBusinessDay(due, hcfg)) due.setDate(due.getDate() + 1);
      const period = isoWeek(now);
      const ahead = bdBetween(now, due, hcfg);
      const todayIsBD = isBusinessDay(now, hcfg);
      const sameDay = ymd(now) === ymd(due);
      const when = due.toLocaleDateString('en-US', { weekday: 'long' });
      let st;
      if (isDone(r.id, period)) st = { k: 'done', l: 'Done', w: 9 };
      else if (sameDay) st = { k: 'due', l: 'Due today · weekly', w: 1 };
      else if (due < now) st = { k: 'late', l: `Overdue · was due ${when}`, w: 0 };
      else if (ahead - (todayIsBD ? 0 : 1) <= r.lead) st = { k: 'soon', l: `Due ${when}`, w: 2 };
      else st = { k: 'later', l: `Every ${r.weekday}`, w: 5 };
      const bds = businessDays(due.getFullYear(), due.getMonth(), holidayMap(due.getFullYear(), hcfg));
      out.push({ ...r, period, dueDate: ymd(due), sortDay: Math.max(1, bds.filter((d) => d <= due.getDate()).length), st });
    }
  }
  return out;
}
