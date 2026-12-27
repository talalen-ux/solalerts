// Who sits where. A trader who has lost 90% is broke: too little left to trade with. The desk closes until a
// replacement is hired (js/careers.js). Shared by both engines, so it must not import either of them.
export const BUST = 0.1;
const KEEP_PAST = 5, KEEP_LOG = 12;
const text = (s, n) => String(s ?? '').slice(0, n);

/** Seat state for a new or restored book. */
export function seat(t, s, known) {
  const h = s?.hire && known(s.hire.style) ? s.hire : null;
  // What training changed. Kept apart from the hire, so a trader keeps learning on top of what they came with.
  const skill = s?.skill?.level > 0 && (!s.style || s.style === (h || t).style) ? s.skill : { level: 1, tweak: null, log: [] };
  return {
    t: { ...t, ...h, ...(skill.tweak ? { tweak: skill.tweak } : {}) }, hire: h, skill, gen: h && Number.isInteger(s.gen) ? s.gen : 1, out: s?.out > 0 ? s.out : 0,
    since: s?.since > 0 ? s.since : 0, past: Array.isArray(s?.past) ? s.past.slice(0, KEEP_PAST) : [],
  };
}
export const savedSeat = (b) => ({ style: b.t.style, skill: b.skill, hire: b.hire, gen: b.gen, out: b.out, since: b.since, past: b.past });
export const seatView = (b) => ({ gen: b.gen, out: !!b.out, since: b.since, look: b.t.look, tweak: b.t.tweak, past: b.past, level: b.skill.level, training: b.skill.log, checked: b.skill.checked || null });

/** After training: same person, same account, better rules. */
export function learnt(b, { tweak, note }, equity, at) {
  if (!tweak) { b.skill = { ...b.skill, checked: { at, note: text(note, 300) } }; return false; }
  const log = [{ level: b.skill.level + 1, note: text(note, 300), equity: Math.round(equity), at }, ...b.skill.log].slice(0, KEEP_LOG);
  b.skill = { level: b.skill.level + 1, tweak: { ...b.t.tweak, ...tweak }, log, checked: null };
  b.t = { ...b.t, tweak: b.skill.tweak };
  return true;
}

/** Puts the replacement in the chair: fresh account, own record, and the old trader's review on file. */
export function takeSeat(b, first, hire, at) {
  const { report, why, proven, name, role, bio, look, style, tweak } = hire;
  b.past = [{ ...report, name: b.t.name, why: text(why, 400), proven: !!proven, next: name, at }, ...b.past].slice(0, KEEP_PAST);
  b.hire = { name: text(name, 20), role: text(role, 30), bio: text(bio, 200), look, style, tweak };
  b.t = { ...first, ...b.hire };
  b.skill = { level: 1, tweak: null, log: [] };
  b.gen++; b.out = 0; b.since = at; b.wins = b.losses = 0; b.open = []; b.recent = [];
}
