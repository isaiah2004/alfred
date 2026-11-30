// Broken data inside an entry's text: a table, bill, export or transcript that cannot be trusted.
// Alfred never repairs or guesses; the entry is set aside and the problem is said in plain words.

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const UNITS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth'];
const TEENS = ['tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth'];
const ORDINALS = new Map([...UNITS, ...TEENS, 'twentieth', ...UNITS.map((u) => `twenty-${u}`), 'thirtieth', 'thirty-first'].map((w, i) => [w, i + 1])); // "fourth" → 4
const WEEKDAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day';
/** A date right after due/deadline/closes ("closes Monday the seventh of December"); "moved from X to Y" is Y. Later dates are not deadlines. */
const DEADLINE = new RegExp(`\\b(?:due|deadline|closes)\\b:?\\s+(?:(?:moved|changed|pushed|extended)\\s+(?:from\\s+[^.;]{0,40}?\\s+)?to\\s+)?`
  + `(?:(?:on|by|is)\\s+)?(?:${WEEKDAY},?\\s+)?(?:the\\s+)?(\\d{1,2}|[a-z]+(?:-[a-z]+)?)(?:st|nd|rd|th)?\\s+(?:of\\s+)?`
  + '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\b', 'gi');
const MAX_CHECKED_CHARS = 2048; // line checks see this much of a title; JSON is parsed whole
const REPLACEMENT_CHAR = String.fromCharCode(0xfffd);
const amount = (s: string) => Number(s.replace(/[^\d.-]/g, ''));
/** 2026-13-07 and 2026-11-31 are not dates: one does not parse, the other rolls over to December. */
const realDate = (d: string) => {
  const at = Date.parse(`${d}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === d;
};
/** "1 row has", "3 rows have". */
const rows = (n: number, verb: 'has' | 'shows', rest: string) => `${n} ${n === 1 ? `row ${verb}` : `rows ${verb === 'has' ? 'have' : 'show'}`} ${rest}`;

/** A CSV export: a header of 3+ plain names, then rows that must match it. */
function csvProblems(lines: string[]): string[] {
  const header = lines[0]!.split(',');
  if (!/^[a-z_]+(,[a-z_]+){2,}$/i.test(lines[0]!)) return [];
  const body = lines.slice(1).map((l) => ({ line: l, cells: l.split(',') }));
  const out: string[] = [];
  const shape = body.filter((r) => r.cells.length !== header.length || (r.line.match(/"/g)?.length ?? 0) % 2 === 1).length;
  if (shape) out.push(rows(shape, 'has', `a different number of columns from the header's ${header.length}`));
  const dates = body.flatMap((r) => r.line.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? []).filter((d) => !realDate(d));
  if (dates.length) out.push(`dates that do not exist (${[...new Set(dates)].join(', ')})`);
  const missing = body.filter((r) => r.cells.length === header.length && !r.cells[0]!.trim()).length;
  if (missing) out.push(rows(missing, 'has', `no ${header[0]}`));
  const time = header.findIndex((h) => /time/i.test(h));
  const times = body.map((r) => r.cells[time] ?? '').filter(Boolean);
  if (time >= 0 && times.some((t, i) => i > 0 && t < times[i - 1]!)) out.push('timestamps run backwards');
  for (const [i, name] of header.entries()) {
    const bad = /_pct$/.test(name) ? body.filter((r) => r.cells[i] && (amount(r.cells[i]!) < 0 || amount(r.cells[i]!) > 100)).length : 0;
    if (bad) out.push(`${name} is outside 0 to 100 in ${bad} ${bad === 1 ? 'row' : 'rows'}`);
  }
  return out;
}

/** An HTML table with unit price, quantity and total columns: each total must be price × quantity. */
function priceTableProblems(text: string): string[] {
  const table = [...text.matchAll(/<tr>([\s\S]*?)<\/tr>/gi)].map((r) => [...r[1]!.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => c[1]!));
  const head = table.find((r) => r.some((c) => /unit price/i.test(c)));
  if (!head) return [];
  const [p, q, t] = [/unit price/i, /^(qty|quantity)$/i, /^total$/i].map((re) => head.findIndex((c) => re.test(c.trim())));
  if (p! < 0 || q! < 0 || t! < 0) return [];
  const wrong = table.filter((r) => r !== head && r.length === head.length)
    .filter((r) => Math.abs(amount(r[p!]!.replace(/&\w+;/g, '')) * amount(r[q!]!) - amount(r[t!]!.replace(/&\w+;/g, ''))) > 0.005);
  return wrong.length ? [rows(wrong.length, 'shows', 'a total that is not unit price times quantity')] : [];
}

/** A bill: the total due must be the subtotal plus any tax, tip or service line. */
function billProblems(lines: string[]): string[] {
  const last = (re: RegExp) => lines.filter((l) => re.test(l)).map((l) => /(\d+\.\d{2})\s*$/.exec(l)?.[1]).filter(Boolean).map(Number);
  const [subtotal] = last(/^\s*subtotal\b/i);
  const [total] = last(/^\s*total( due)?\b/i);
  if (subtotal === undefined || total === undefined) return [];
  const expected = subtotal + last(/^\s*(vat|tax|tip|service|gratuity)\b/i).reduce((a, b) => a + b, 0);
  return Math.abs(expected - total) > 0.005 ? [`the total ${total.toFixed(2)} is not the subtotal plus tax and charges (${expected.toFixed(2)})`] : [];
}

/** Lines that set a deadline for the same thing but name different days. */
function deadlineProblems(lines: string[]): string[] {
  const days = new Set<string>();
  for (const line of lines) {
    for (const [, day, month] of line.matchAll(DEADLINE)) {
      const n = /^\d+$/.test(day!) ? Number(day) : ORDINALS.get(day!.toLowerCase());
      const name = MONTHS.find((m) => m.startsWith(month!.toLowerCase()))!;
      if (n && n <= 31) days.add(`${n} ${name[0]!.toUpperCase()}${name.slice(1)}`);
    }
  }
  return days.size > 1 ? [`it gives ${days.size} different deadlines (${[...days].join(', ')}); please tell me which is right`] : [];
}

/** What is wrong with the data in `full`, in plain words, or undefined when nothing is. Pure and deterministic. */
export function brokenData(full: string): string | undefined {
  const text = full.slice(0, MAX_CHECKED_CHARS);
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return undefined;
  const problems: string[] = [];
  if (text.includes(REPLACEMENT_CHAR)) problems.push('some characters could not be decoded, so amounts and names may be wrong');
  // Text that opens like JSON (not "{draft}" or "[1] Chapter review"). No closing bracket is required: a cut-off export is what this catches.
  if (/^(\{\s*"|\[\s*[{"])/.test(full.trim())) {
    try { JSON.parse(full); } catch { problems.push('it is JSON that is cut off or malformed'); }
  }
  problems.push(...csvProblems(lines), ...priceTableProblems(text), ...billProblems(lines), ...deadlineProblems(lines));
  return problems.length ? problems.join('; ') : undefined;
}
