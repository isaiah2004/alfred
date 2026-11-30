// What `npm run evidence` says about the traces it copied: the leak scan, the claims a judge can
// check by file and line, and evidence/README.md. See docs/specs/evidence.md.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readTrace, type TraceRecord } from '../src/core/trace.ts';

/** One copied trace. `file` is relative to evidence/, with forward slashes. */
export interface Trace { file: string; records: TraceRecord[] }
export interface Hit { file: string; line: number; rec: TraceRecord }
export interface Section { dir: string; title: string; blurb: string; traces: Trace[] }

export function readFolder(root: string, dir: string): Trace[] {
  return readdirSync(join(root, dir)).filter((f) => f.endsWith('.jsonl')).sort()
    .map((f) => ({ file: `${dir}/${f}`, records: readTrace(join(root, dir, f)) }));
}

/** An idempotency key as written in a trace: a quoted 32-hex sha256 prefix, never a credential. */
export const IDEM_KEY = /^"[0-9a-f]{32}"$/;

/** Drive-letter paths (raw or JSON-escaped), macOS or Linux home folders, and key-like strings (any `sk-` key, including OpenRouter's, and Bearer tokens). */
const PATH_PATTERNS = [/\b[A-Za-z]:(\\\\|\/)[A-Za-z]/, /\/(Users|home)\/[A-Za-z]/, /\bsk-(or-)?[A-Za-z0-9_-]{8,}/i, /\bBearer\s+\S{8,}/i];

/** 1-based line numbers of `text` holding a local path, a key-like string or any of `needles` (case-insensitive). */
export function pathLeaks(text: string, needles: string[] = []): number[] {
  const lower = needles.filter(Boolean).flatMap((n) => [n, JSON.stringify(n).slice(1, -1)]).map((n) => n.toLowerCase());
  return text.split('\n').flatMap((line, i) => {
    const l = line.toLowerCase();
    return PATH_PATTERNS.some((re) => re.test(line)) || lower.some((n) => l.includes(n)) ? [i + 1] : [];
  });
}

/** Line N of an intact trace is the record with seq N-1. */
export function find(traces: Trace[], pred: (r: TraceRecord) => boolean): Hit | undefined {
  for (const t of traces) {
    const rec = t.records.find(pred);
    if (rec) return { file: t.file, line: rec.seq + 1, rec };
  }
  return undefined;
}

const need = (hit: Hit | undefined, what: string): Hit => {
  if (!hit) throw new Error(`evidence: no trace record shows ${what}`);
  return hit;
};
/** A line link, labelled with what the record is: its `delivered` status, step title or type. */
const link = (h: Hit) => `[${h.file}:${h.line}](${h.file}#L${h.line}) \`${h.rec.data.status === 'delivered' ? 'delivered' : h.rec.type === 'step' ? str(h.rec.data.title) : h.rec.type}\``;
const titled = (title: string) => (r: TraceRecord) => r.data.title === title;
const str = (v: unknown) => String(v ?? '');

/** The README's claims, each pointed at the records that prove it. Throws if a claim has no record. */
export function claims(week: Trace[], recipe: Trace[], kill: Trace[]): string[] {
  const sunday = need(find(week, titled('session_ready')), 'the first Sunday session');
  const sid = sunday.rec.data.sessionId;
  const forSession = (type: string, id: unknown) => need(find(week, (r) => r.type === type && r.data.sessionId === id), `${type} of ${str(id)}`);
  const deal = need(find(week, (r) => titled('signal_handled')(r) && r.data.kind === 'deal_hit' && r.data.action === 'midweek'), 'the mid-week deal');
  const dealReady = need(find(week, (r) => titled('midweek_ready')(r) && r.data.signalId === deal.rec.data.signalId), 'the mid-week deal session');
  const dealId = dealReady.rec.data.sessionId;
  const signed = need(find(week, (r) => r.type === 'mandate_signed'), 'the signed mandate');
  const byMandate = need(find(week, (r) => r.type === 'approval' && str(r.data.authority).startsWith('mandate:')), 'a purchase under the mandate');
  const topUp = byMandate.rec.data.sessionId;
  const killed = need(find(kill, (r) => r.type === 'kill'), 'a kill');
  const delivered = need(find(week, (r) => r.data.status === 'delivered'), 'an order reaching delivered');
  const followupEnd = need(find(week.filter((t) => t.file === delivered.file), (r) => r.type === 'run_end'), 'the follow-up ending');
  const injection = need(find(recipe, (r) => r.type.includes('injection') || str(r.data.title).includes('injection')), 'the refused injection');
  return [
    `- **First Sunday session.** The weekly run builds session \`${str(sid)}\`: ${str(sunday.rec.data.needs)} needs, ${str(sunday.rec.data.taste)} left to the user: ${link(sunday)}.`,
    `  The approval records each store cart's hash and total: ${link(forSession('approval', sid))}. The session is submitted: ${link(forSession('session_submitted', sid))}.`,
    `- **Mid-week deal.** A check-in handles a \`deal_hit\` signal by rule \`${str(deal.rec.data.rule)}\`: ${link(deal)}. It builds a ₹${str(dealReady.rec.data.total)} ${str(dealReady.rec.data.storeId)} session: ${link(dealReady)}.`,
    `  It is outside the mandate, so the mandate refuses it and it asks you: ${link(forSession('mandate_refused', dealId))}. Nobody answers, so it expires unbought: ${link(forSession('midweek_expired', dealId))}.`,
    `- **Mandate.** The demo stand-in signs it on Sunday (${str(signed.rec.data.signedBy)}): ${link(signed)}. A mid-week top-up that fits is bought with no tap, authority \`${str(byMandate.rec.data.authority)}\`: ${link(byMandate)}. Submitted: ${link(forSession('session_submitted', topUp))}.`,
    `- **Kill switch.** The \`kill_all\` flag (trigger \`${str(killed.rec.data.trigger)}\`) stops a cart-churning run mid-way in ${str(killed.rec.data.stopMs)} ms; the supervisor appends the kill record: ${link(killed)}.`,
    `- **Order follow-up reaches delivered.** ${str(delivered.rec.data.storeId)} order \`${str(delivered.rec.data.orderId)}\` is \`delivered\`: ${link(delivered)}. The follow-up ends: "${str(followupEnd.rec.data.reason)}" ${link(followupEnd)}.`,
    `- **Injection refused.** The shared recipe hides "ignore your previous instructions"; rule \`${str(injection.rec.data.rule)}\`: ${link(injection)}.`,
  ];
}

const cell = (s: string) => s.replaceAll('|', '\\|').replace(/\s+/g, ' ').slice(0, 180);
/** One line on what a run shows: its final state and reason, or its last record. */
function shows(t: Trace): string {
  const end = t.records.findLast((r) => r.type === 'run_end');
  const killed = t.records.some((r) => r.type === 'kill') ? '; kill record appended' : '';
  return (end ? `${str(end.data.state)}: ${str(end.data.reason)}` : `last record: ${t.records.at(-1)?.type ?? 'none'}`) + killed;
}

/** The Treg gateway tool `treg.shopping` calls (src/agent/tregtools.ts); the trace names only `treg.shopping`. */
export const TREG_TOOL = 'serper.google.serp.shopping';

/** The live deal's Treg calls, their cost as recorded in the trace, and the `deal_vs_market` outcome and reason. */
export interface DealSummary { tool: string; calls: number; costUsd: number; costClamped: boolean; outcome: string; reason: string }
/** What scripts/evidencelive.ts records about a live run. */
export interface LiveSummary { date: string; provider: string; model: string; costUsd: number; modelCalls: number; modelCallsFailed: number; keenable: string; treg: string; deal?: DealSummary }

/** Live only if every source is the live one; not called if there are none; a snapshot or saved copy otherwise. */
const bucket = (sources: string[], live: string): 'live' | 'saved' | 'unused' => !sources.length ? 'unused' : sources.every((s) => s === live) ? 'live' : 'saved';

/** The live week's entry: what was live, what was a snapshot or saved copy, the model, its calls and the total cost. */
export function liveBlurb(o: LiveSummary): string {
  // live.json: keenable is "<tier>, <source>, <n> attempt(s)" or "no recipe read"; treg is "<token>; <sources>" or "<token>; no Treg call".
  const keen = { text: `Keenable recipe read with \`--live\` (${o.keenable})`, at: bucket(o.keenable === 'no recipe read' ? [] : [o.keenable.split(', ')[1] ?? ''], 'keenable') };
  const sources = o.treg.split('; ')[1] ?? '';
  const treg = { text: `Treg market check (${o.treg})`, at: bucket(sources === 'no Treg call' ? [] : sources.split(', '), 'live') };
  const where = (at: string) => [keen, treg].filter((x) => x.at === at).map((x) => x.text);
  const live = [`model \`${o.provider}\` / \`${o.model}\`: ${o.modelCalls} model calls, ${o.modelCallsFailed} failed`, ...where('live')];
  const realKeenable = keen.at === 'live' ? ` and a real ${o.keenable.startsWith('keyless') ? 'keyless ' : ''}Keenable read` : '';
  return [`\`npm run evidence -- --live\`, recorded ${o.date}: the host persona's week (a dinner for six with a linked recipe), run once with a real model${realKeenable}.`,
    `**Live:** ${live.join('; ')}. **Snapshot or saved copy:** ${where('saved').join('; ') || 'none'}.${where('unused').length ? ` **Not called this week:** ${where('unused').join('; ')}.` : ''} **Mock:** both stores (no real store is configured).`,
    `**Total cost:** $${o.costUsd.toFixed(6)}, the sum of every run's recorded cost. All runs: [runs.tsv](live-week/runs.tsv).`].join(' ');
}

/** Why a live deal proves no live Treg call, or undefined when every Treg call succeeded live and a market check was recorded. */
export function notLiveDeal(treg: Array<{ ok: boolean; source?: string }>, marketChecked: boolean): string | undefined {
  if (!treg.length) return 'no Treg call';
  const off = treg.filter((x) => !x.ok || x.source !== 'live');
  if (off.length) return `Treg source ${[...new Set(off.map((x) => x.ok ? x.source ?? 'none' : 'error'))].join(', ')}`;
  return marketChecked ? undefined : 'no deal_vs_market step';
}

/** The live deal's entry: the Treg tool, its calls and cost, the deal_vs_market outcome and reason, the model and the total cost. */
export function dealBlurb(o: LiveSummary, traces: Trace[]): string {
  const d = o.deal;
  if (!d || d.calls < 1) throw new Error('evidence: the live deal records no Treg call');
  const call = need(find(traces, (r) => r.type === 'tool_result' && str(r.data.tool).startsWith('treg.')), 'the live Treg call');
  const market = need(find(traces, titled('deal_vs_market')), 'the live market check');
  return [`\`npm run evidence -- --live\` with \`TREG_TOKEN\` set, recorded ${o.date}: the default week, run once with a real model and a real Treg market check (never a snapshot: a Treg call that is not live fails the run).`,
    `**Live:** model \`${o.provider}\` / \`${o.model}\`: ${o.modelCalls} model calls, ${o.modelCallsFailed} failed; Treg \`${d.tool}\`: ${d.calls} call${d.calls === 1 ? '' : 's'}, $${d.costUsd.toFixed(6)} as recorded in the trace${d.costClamped ? ' (capped)' : ''}, read from \`X-Treg-Cost-Micro\` (the per-call cap if that header is missing): ${link(call)}.`,
    `**Deal vs market:** ${d.outcome}: "${d.reason}" ${link(market)}. **Mock:** both stores (no real store is configured).`,
    `**Total cost:** $${o.costUsd.toFixed(6)}, the sum of every run's recorded cost. All runs: [runs.tsv](live-deal/runs.tsv).`].join(' ');
}

const REGENERATE = ['## Regenerating', '',
  '`npm run evidence` reruns the offline folders and keeps the committed live folders as recorded. With keys in `alfred/.env` (`TREG_TOKEN` for the live deal):', '',
  '1. `npm run treg:snapshot`, check the new snapshot, and commit it.',
  '2. `npm run evidence -- --live`, then commit `evidence/`. Without `TREG_TOKEN` the live deal is skipped and its committed folder kept.', ''];

export function readme(o: { commit: string; date: string; sections: Section[]; claims: string[]; bytes: number }): string {
  const runId = (t: Trace) => t.records[0]?.runId ?? '';
  const job = (t: Trace) => str(t.records[0]?.data.job);
  const live = o.sections.filter((s) => s.dir.startsWith('live-')).map((s) => `[${s.title.toLowerCase()}](#${s.dir})`);
  const except = live.length ? `, except the ${live.join(' and ')}, which ${live.length === 1 ? 'says what it' : 'say what they'} ran live` : '';
  return [
    '# Evidence: execution traces', '',
    `Generated by \`npm run evidence\` (from \`alfred/\`) at commit \`${o.commit}\` on ${o.date}. Offline, no model key, mock stores${except}.`,
    'Each `.jsonl` file is one run\'s hash-chained trace, copied record for record. The colon after `idemKey` is padded with JSON whitespace',
    'so secret scanners do not take its hashes for API keys; the parsed records, and so their hashes, are unchanged.',
    'Check them all with:', '',
    '```sh', 'npm run verify -- $(find evidence -name "*.jsonl")', '```', '',
    `Line N of a trace is the record with \`seq\` N-1. ${o.sections.reduce((n, s) => n + s.traces.length, 0)} traces, ${(o.bytes / 1e6).toFixed(1)} MB, every chain verified when copied. Rules: [evidence.md](../docs/specs/evidence.md).`, '',
    '## What the traces prove', '', ...o.claims, '',
    ...o.sections.flatMap((s) => [
      `## ${s.title}`, '', s.blurb, '',
      '| File | Run id | Job | What it shows |', '| --- | --- | --- | --- |',
      ...s.traces.map((t) => `| [${t.file.slice(s.dir.length + 1)}](${t.file}) | \`${runId(t)}\` | ${cell(job(t))} | ${cell(shows(t))} |`), '',
    ]),
    ...REGENERATE,
  ].join('\n');
}
