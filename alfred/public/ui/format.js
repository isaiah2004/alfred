// Number and date formatting shared by the redesigned pages. Pure functions, no DOM.
const WHOLE = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const TWO = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** ₹3,000 · ₹2,593 · ₹1,164.50 only when there are paise. */
export const money = (n) => {
  const r = Math.round(n * 100) / 100;
  return `₹${Number.isInteger(r) ? WHOLE.format(r) : TWO.format(r)}`;
};

/** To the paisa, like the server's reason text: ₹7.58/pc, ₹245/kg, ₹1,245.50/kg. */
export const perUnit = (n, unit) => `${money(n)}/${unit}`;

/** Model spend in USD: two significant digits under a cent ($0.000082), cents above ($1.20). */
export const usd = (n) => {
  if (n === 0) return '$0';
  if (n < 0.000001) return '<$0.000001';
  if (n >= 0.01) return `$${n.toFixed(2)}`;
  const digits = Math.max(2, 1 - Math.floor(Math.log10(n)));
  return `$${n.toFixed(digits)}`;
};

export const minutes = (n) => `about ${Math.round(n)} min saved`;

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** 30 Nov, from an ISO date (2026-11-30) read in UTC. */
export const day = (iso) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** 14:05 local time from an ISO timestamp. */
export const clock = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
/** "Thu": the short weekday of `iso` in the same local time as `clock`, or '' when it is not a time. */
export const weekday = (iso) => (Number.isNaN(Date.parse(iso)) ? '' : new Date(iso).toLocaleDateString('en-IN', { weekday: 'short' }));

/** `?capture=1` on /m or /d hides the simulated-week badge, for clean screen captures. Off everywhere else. */
export const capture = new URLSearchParams(globalThis.location?.search ?? '').get('capture') === '1';
// The same flag as a class on <html>, so styles can hide what a capture should not show (the nerd links).
if (capture) globalThis.document?.documentElement.classList.add('capture');
/** The demo's header badge: Simulated week · Tue 1 Dec 08:00, in the same local time as `clock`, or · done once the week is over. */
export const simBadge = (iso, done = false) => {
  if (done) return 'Simulated week · done';
  const part = (options) => new Date(iso).toLocaleDateString('en-IN', options);
  return `Simulated week · ${part({ weekday: 'short' })} ${part({ day: 'numeric', month: 'short' })} ${clock(iso)}`;
};

export const STORES = { instamart: 'Instamart', dealsmart: 'DealsMart' };
export const storeName = (id) => STORES[id] ?? id;

/** Snake-case codes from the server (needs_reapproval) as words. */
export const words = (code) => String(code).replaceAll('_', ' ');
