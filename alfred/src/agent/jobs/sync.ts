// The frequent script job: reads the fitness feed, the calendar, the wishlist deals and the front page results, and writes
// signals. No model, and no store write. Each script is its own trace step and fails on its own.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Db, RunState } from '../../core/db.ts';
import { ToolError, asToolError } from '../../core/errors.ts';
import { newId } from '../../core/util.ts';
import { parseIcs } from '../../domain/calendar.ts';
import { FRONT_PAGE_KEY, Interests, Result, matchInterest, readFrontPage, triage } from '../../domain/interests.ts';
import { FitnessDay, WishItem } from '../../domain/schemas.ts';
import { calendarChanges, dealHit, istDate, workloadSpikes, type Finding } from '../../domain/signals.ts';
import { loadCalendar } from '../inputs.ts';
import { liveResults } from '../research.ts';
import { dealWatch, type Rt } from './dealwatch.ts';

const Snapshot = z.object({
  rev: z.number().int(),
  events: z.array(z.object({ id: z.string(), start: z.string(), end: z.string() })),
});
const SearchRows = z.object({ products: z.array(z.unknown()) });
const EndingRow = z.object({ productId: z.string(), endsAt: z.iso.datetime({ offset: true }) });

/** The slice of the job runtime a script uses. */
export interface ScriptRt extends Rt {
  readonly params: Record<string, unknown>;
}
/** The runtime exposes no database, so the caller passes in the slice of it scripts need. */
export interface ScriptDeps {
  sink: Pick<Db, 'addSignal' | 'getControl' | 'setControl'>;
  dataDir: string;
}

/** The run's time. Scripts never read the clock, so a simulated week is reproducible. */
export function runNow(rt: ScriptRt): string {
  const now = z.iso.datetime({ offset: true }).safeParse(rt.params.now);
  if (!now.success) throw new ToolError('INVALID_ARGS', 'params.now must be an ISO time');
  return new Date(now.data).toISOString();
}

/** Reads a JSON array file. A bad row is dropped, not fatal; an unreadable file fails the script. */
export function readRows<T>(dataDir: string, file: string, row: z.ZodType<T>): T[] {
  let rows: unknown[];
  try {
    rows = z.array(z.unknown()).parse(JSON.parse(readFileSync(join(dataDir, file), 'utf8')));
  } catch (e) {
    throw new ToolError('INVALID_ARGS', `${file}: ${asToolError(e).message}`);
  }
  return rows.flatMap((r) => { const p = row.safeParse(r); return p.success ? [p.data] : []; });
}

/** Stamps and stores findings; returns how many were new. */
export function emit(sink: ScriptDeps['sink'], now: string, source: string, findings: Finding[]): number {
  return findings.filter((f) => sink.addSignal({ ...f, id: newId('sig'), at: now, source })).length;
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; } // invalid JSON reads as no snapshot
}

function fitnessSync({ sink, dataDir }: ScriptDeps, now: string): number {
  const today = istDate(now);
  const days = readRows(dataDir, 'feed/fitness.json', FitnessDay).filter((d) => d.date <= today);
  sink.setControl('fitness_days', JSON.stringify(days));
  return emit(sink, now, 'fitness.sync', workloadSpikes(days));
}

function calendarSync(rt: ScriptRt, { sink, dataDir }: ScriptDeps, now: string): number {
  const calendar = loadCalendar(dataDir, parseIcs, now);
  // An event the parser refused is named in the trace, never dropped silently.
  if (calendar.skipped.length) rt.step('calendar_skipped', { events: calendar.skipped });
  const events = calendar.events.map(({ id, start, end }) => ({ id, start, end }));
  const stored = sink.getControl('calendar_snapshot');
  // A corrupt snapshot re-baselines instead of failing every run until someone clears it.
  const prev = stored === undefined ? undefined : Snapshot.safeParse(safeJson(stored)).data;
  const found = prev ? calendarChanges(prev.rev, prev.events, events) : [];
  // Signals go in first: a crash before the snapshot moves repeats the same keys, which are ignored.
  const added = emit(sink, now, 'calendar.sync', found);
  if (!prev || found.length) sink.setControl('calendar_snapshot', JSON.stringify({ rev: (prev?.rev ?? -1) + 1, events }));
  return added;
}

async function dealsWatch(rt: ScriptRt, { sink, dataDir }: ScriptDeps, now: string): Promise<number> {
  const file = 'week/wishlist.json';
  const wishlist = existsSync(join(dataDir, file)) ? readRows(dataDir, file, WishItem) : [];
  const stores = new Map(wishlist.map((w) => [w.id, w.storeId ?? 'dealsmart']));
  // dealWatch reports no end time, so it is noted from the search rows as they pass through.
  const ends = new Map<string, string>();
  const { hits } = await dealWatch({
    signal: rt.signal,
    step: (title, data) => rt.step(title, data),
    call: async (name, args, why) => {
      const reply = await rt.call(name, args, why);
      const rows = reply.ok ? SearchRows.safeParse(reply.result).data?.products : undefined;
      for (const row of rows ?? []) {
        const ending = EndingRow.safeParse(row).data;
        if (ending) ends.set(`${name}:${ending.productId}`, ending.endsAt);
      }
      return reply;
    },
  }, wishlist);
  return emit(sink, now, 'deals.watch', hits.filter((h) => h.targetMet).map(({ wishId, productId, price }) => {
    const storeId = stores.get(wishId)!;
    const query = wishlist.find((w) => w.id === wishId)?.query;
    return dealHit({ productId, storeId, price, endsAt: ends.get(`${storeId}.search:${productId}`), wishId, query }, now);
  }));
}

// frontpage.build: once an IST day, builds the front page by rules from the mock results for each interest.
// No model, no tools and no money. Returns how many cards were shown; with no interests file it does nothing.
export async function frontPageBuild(rt: ScriptRt, { sink, dataDir }: ScriptDeps, now: string): Promise<number> {
  if (!existsSync(join(dataDir, 'week/interests.json'))) return 0;
  const state = readFrontPage(sink.getControl(FRONT_PAGE_KEY));
  if (state.day === istDate(now)) return 0;
  const { city, interests } = Interests.parse(JSON.parse(readFileSync(join(dataDir, 'week/interests.json'), 'utf8')));
  const mock = existsSync(join(dataDir, 'week/frontpage.mock.json')) ? readRows(dataDir, 'week/frontpage.mock.json', Result) : [];
  const calendar = loadCalendar(dataDir, parseIcs, now).events;
  const seen = new Set(state.seen);
  const shown: typeof state.cards = [];
  let dropped = 0;
  for (const interest of interests) {
    rt.signal.throwIfAborted();
    const live = await liveResults(rt, interest, city);
    const results = live ?? mock.filter((r) => matchInterest(r, [interest]) !== undefined);
    if (!live) await rt.step('interest_research', { interest, source: 'mock', tools: [], results: results.length, costUsd: 0 });
    for (const o of triage(results, now, calendar, seen)) {
      const { kind, title, when, where, url } = o.card;
      // A step's own `title` names the step, so the card's title travels as `card`; a flagged one is not repeated.
      await rt.step('card_proposed', o.kind === 'dropped' && o.reason === 'flagged' ? { interest, kind, card: '(flagged)', when } : { interest, kind, card: title, when, where, url });
      if (o.kind === 'dropped') { dropped++; await rt.step('card_dropped', { interest, kind, card: o.reason === 'flagged' ? '(flagged)' : title, when, reason: o.reason, why: o.why }); }
      else shown.push({ ...o.card, interest, key: o.key, status: 'new' });
      seen.add(o.key);
    }
  }
  sink.setControl(FRONT_PAGE_KEY, JSON.stringify({ day: istDate(now), seen: [...seen], cards: [...readFrontPage(sink.getControl(FRONT_PAGE_KEY)).cards, ...shown] }));
  if (shown.length || dropped) await rt.step('front_page_built', { shown: shown.length, dropped, cards: shown.map((c) => ({ kind: c.kind, title: c.title, interest: c.interest })), at: now });
  return shown.length;
}

type Script = [name: string, run: () => number | Promise<number>];

/** Runs scripts in order. A failure is recorded on its step and the rest still run; an abort stops all. */
export async function runScripts(rt: ScriptRt, scripts: Script[]): Promise<{ state: RunState; reason: string }> {
  const failed: string[] = [];
  let total = 0;
  for (const [name, run] of scripts) {
    rt.signal.throwIfAborted();
    const started = performance.now();
    let signals = 0;
    let error: { code: string; message: string } | undefined;
    try {
      signals = await run();
    } catch (e) {
      rt.signal.throwIfAborted();
      const { code, message } = asToolError(e);
      error = { code, message };
      failed.push(name);
    }
    total += signals;
    await rt.step('script', { name, ms: Math.round(performance.now() - started), signals, ...(error ? { error } : {}) });
  }
  return failed.length
    ? { state: 'failed_safe', reason: `${total} new signals; failed: ${failed.join(', ')}` }
    : { state: 'completed', reason: `${total} new signals` };
}

export async function sync(rt: ScriptRt, deps: ScriptDeps): Promise<{ state: RunState; reason: string }> {
  const now = runNow(rt);
  return runScripts(rt, [
    ['fitness.sync', () => fitnessSync(deps, now)],
    ['calendar.sync', () => calendarSync(rt, deps, now)],
    ['deals.watch', () => dealsWatch(rt, deps, now)],
    // The front page notifies only: it adds no signal, so its step counts none.
    ['frontpage.build', async () => { await frontPageBuild(rt, deps, now); return 0; }],
  ]);
}
