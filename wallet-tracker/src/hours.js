/**
 * "/calls 7d", "/calls 7 days", "/calls 1 week", "/calls week", "/calls 12h" -> hours.
 * Anything unreadable falls back to `def`; capped at 30 days (the record keeps 30 days).
 */
export function hoursArg(arg, def = 24) {
  const s = String(arg || '').trim().toLowerCase();
  if (!s) return def;
  if (/^(all|all ?time|max)$/.test(s)) return 30 * 24;
  const w = /^(\d+(?:\.\d+)?)?\s*(h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks)?$/.exec(s);
  if (!w || (!w[1] && !w[2])) return def;
  const n = w[1] ? Number(w[1]) : 1;
  const unit = (w[2] || 'h')[0];
  const h = n * (unit === 'w' ? 168 : unit === 'd' ? 24 : 1);
  return h > 0 ? Math.min(Math.round(h), 30 * 24) : def;
}
