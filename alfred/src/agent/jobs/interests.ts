// frontpage.build: once a day, in the free sync tier, builds the front page by rules from the committed mock
// results for each interest. No model, no tools, no store call, no token and no money.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseIcs } from '../../domain/calendar.ts';
import { FRONT_PAGE_KEY, FrontPageState, Interests, Result, matchInterest, triage } from '../../domain/interests.ts';
import { istDate } from '../../domain/signals.ts';
import { loadCalendar } from '../inputs.ts';
import { readRows, type ScriptDeps, type ScriptRt } from './sync.ts';

export const INTERESTS_FILE = 'week/interests.json';
export const MOCK_RESULTS = 'week/frontpage.mock.json';

export function readFrontPage(raw: string | undefined): FrontPageState {
  try { return FrontPageState.parse(JSON.parse(raw ?? '')); } catch { return { seen: [], cards: [] }; }
}

/** Returns how many cards were shown. Runs at most once per IST day; a missing interests file is a no-op. */
export async function frontPageBuild(rt: ScriptRt, { sink, dataDir }: ScriptDeps, now: string): Promise<number> {
  if (!existsSync(join(dataDir, INTERESTS_FILE))) return 0;
  const state = readFrontPage(sink.getControl(FRONT_PAGE_KEY));
  const today = istDate(now);
  if (state.day === today) return 0;
  const { interests } = Interests.parse(JSON.parse(readFileSync(join(dataDir, INTERESTS_FILE), 'utf8')));
  const mock = existsSync(join(dataDir, MOCK_RESULTS)) ? readRows(dataDir, MOCK_RESULTS, Result) : [];
  const calendar = loadCalendar(dataDir, parseIcs, now).events;
  const seen = new Set(state.seen);
  let shown = 0;
  let dropped = 0;
  for (const interest of interests) {
    rt.signal.throwIfAborted();
    const results = mock.filter((r) => matchInterest(r, [interest]) !== undefined);
    await rt.step('interest_research', { interest, source: 'mock', tools: [], results: results.length, costUsd: 0 });
    for (const o of triage(results, now, calendar, seen)) {
      const { kind, title, when, where, url } = o.card;
      await rt.step('card_proposed', { interest, kind, card: title, when, where, url });
      if (o.kind === 'dropped') {
        dropped++;
        // A step's own `title` names the step, so the card's title travels as `card`.
        await rt.step('card_dropped', { interest, kind, card: o.reason === 'flagged' ? '(flagged)' : title, when, reason: o.reason, why: o.why });
      } else {
        shown++;
        state.cards.push({ ...o.card, interest, key: o.key, status: 'new' });
      }
      seen.add(o.key);
    }
  }
  sink.setControl(FRONT_PAGE_KEY, JSON.stringify({ ...state, day: today, seen: [...seen] }));
  if (shown || dropped) {
    const cards = state.cards.slice(state.cards.length - shown).map((c) => ({ kind: c.kind, title: c.title, interest: c.interest }));
    await rt.step('front_page_built', { shown, dropped, cards, at: now });
  }
  return shown;
}
