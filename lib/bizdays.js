// Business-day math: weekends and holidays (US federal + config) are skipped.

const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const nthWeekday = (y, m, wd, n) => {
  const off = (wd - new Date(y, m, 1).getDay() + 7) % 7;
  return new Date(y, m, 1 + off + 7 * (n - 1));
};
const lastWeekday = (y, m, wd) => {
  const last = new Date(y, m + 1, 0);
  return new Date(y, m, last.getDate() - ((last.getDay() - wd + 7) % 7));
};
// Federal rule: a Saturday holiday is observed Friday, a Sunday one Monday.
const observed = (d) => {
  const shift = d.getDay() === 6 ? -1 : d.getDay() === 0 ? 1 : 0;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + shift);
};

function federalFor(y) {
  return [
    ["New Year's Day", observed(new Date(y, 0, 1))],
    ['Martin Luther King Jr. Day', nthWeekday(y, 0, 1, 3)],
    ['Presidents Day', nthWeekday(y, 1, 1, 3)],
    ['Memorial Day', lastWeekday(y, 4, 1)],
    ['Juneteenth', observed(new Date(y, 5, 19))],
    ['Independence Day', observed(new Date(y, 6, 4))],
    ['Labor Day', nthWeekday(y, 8, 1, 1)],
    ['Columbus Day', nthWeekday(y, 9, 1, 2)],
    ['Veterans Day', observed(new Date(y, 10, 11))],
    ['Thanksgiving Day', nthWeekday(y, 10, 4, 4)],
    ['Christmas Day', observed(new Date(y, 11, 25))],
  ];
}

/** Observed US federal holidays that fall in calendar year y (catches Jan 1 observed on Dec 31). */
export function usFederalHolidays(y) {
  return [y - 1, y, y + 1]
    .flatMap(federalFor)
    .filter(([, d]) => d.getFullYear() === y)
    .map(([name, d]) => ({ date: ymd(d), name }));
}

const asDate = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

/** Map of 'YYYY-MM-DD' -> holiday name for year y. */
export function holidayMap(y, cfg = {}) {
  const map = new Map();
  if (cfg.us_federal !== false) {
    const skip = new Set((cfg.skip ?? []).map((s) => String(s).toLowerCase()));
    for (const h of usFederalHolidays(y)) if (!skip.has(h.name.toLowerCase())) map.set(h.date, h.name);
  }
  for (const e of cfg.extra ?? []) {
    const date = asDate(e.date ?? e);
    if (date.startsWith(String(y))) map.set(date, e.name ?? 'Company holiday');
  }
  return map;
}

/** Day-of-month numbers that are business days in month m (0-based) of year y. */
export function businessDays(y, m, holidays) {
  const out = [];
  const n = new Date(y, m + 1, 0).getDate();
  for (let d = 1; d <= n; d++) {
    const dt = new Date(y, m, d);
    const w = dt.getDay();
    if (w !== 0 && w !== 6 && !holidays.has(ymd(dt))) out.push(d);
  }
  return out;
}

/**
 * Where `now` sits in its month. On a non-business day, `today` is halfway
 * between the business days either side (e.g. 4.5 on the weekend after day 4).
 */
export function dayInfo(now, cfg = {}) {
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  const hol = holidayMap(y, cfg);
  const bds = businessDays(y, m, hol);
  const isBD = bds.includes(d);
  let today = bds.filter((x) => x <= d).length;
  if (!isBD) today += 0.5;
  const monthHolidays = [...hol].filter(([k]) => k.startsWith(`${y}-${pad(m + 1)}`)).map(([date, name]) => ({ date, name }));
  return {
    date: ymd(now),
    year: y,
    month: m + 1,
    monthKey: `${y}-${pad(m + 1)}`,
    bds,
    total: bds.length,
    today,
    isBD,
    holidayToday: hol.get(ymd(now)) ?? null,
    weekend: now.getDay() === 0 || now.getDay() === 6,
    monthHolidays,
  };
}
