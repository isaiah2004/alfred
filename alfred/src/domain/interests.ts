// Your front page: typed cards built by rules from what matches your interests, checked against your calendar.
// Notify only: nothing here buys, books or calls a store. Result text is data, scanned for hidden instructions first.
import { z } from 'zod';
import { detectInstruction } from './injection.ts';
import type { CalendarEvent } from './schemas.ts';
import { istDate } from './signals.ts';

export const FRONT_PAGE_KEY = 'front_page';
const WEEK_MS = 7 * 86_400_000;
const link = z.string().max(2048).regex(/^https?:\/\/\S+$/i);

export const Interests = z.object({ city: z.string().min(1).max(80), interests: z.array(z.string().min(1).max(80)).max(20) });

/** One front page card. Anything that doesn't fit is dropped before it is read. */
export const Card = z.object({
  kind: z.enum(['event', 'release', 'deal', 'club', 'video', 'plan']),
  title: z.string().min(1).max(120),
  why: z.string().min(1).max(160),
  when: z.iso.datetime({ offset: true }).optional(),
  where: z.string().min(1).max(120).optional(),
  url: link,
  sourceUrl: link,
  interest: z.string().min(1).max(80),
}).strict();
export type Card = z.infer<typeof Card>;
/** One search result: the card rules built from it, and the links the result itself carried. */
export const Result = Card.extend({ links: z.array(link).max(20) }).strict();
export type Result = z.infer<typeof Result>;

/** Stored under FRONT_PAGE_KEY: the IST day last built, every card key decided so far, and the cards shown. */
const FrontPageState = z.object({ day: z.string().optional(), seen: z.array(z.string()), cards: z.array(Card.extend({ key: z.string(), status: z.enum(['new', 'reminded', 'hidden']) })) });
export function readFrontPage(raw: string | undefined): z.infer<typeof FrontPageState> {
  try { return FrontPageState.parse(JSON.parse(raw ?? '')); } catch { return { seen: [], cards: [] }; }
}

export type DropReason = 'clash' | 'flagged' | 'duplicate' | 'link_not_in_results' | 'past';
export type Outcome =
  | { kind: 'shown'; card: Card; key: string }
  | { kind: 'dropped'; card: Card; key: string; reason: DropReason; why: string };

export const cardKey = (c: Pick<Card, 'kind' | 'title' | 'when'>) => `${c.kind}|${c.when ? new Date(c.when).toISOString() : ''}|${c.title.toLowerCase()}`;

/** "Wed 2 Dec 19:10" in IST, or just the day. */
export function istWhen(iso: string, withTime = true): string {
  const d = new Date(Date.parse(iso) + 330 * 60_000);
  const day = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(',', '');
  return withTime ? `${day} ${d.toISOString().slice(11, 16)}` : day;
}

/** The interest a result matches, in the persona's own words, or undefined. */
export function matchInterest(r: Pick<Card, 'interest'>, interests: string[]): string | undefined {
  const norm = (s: string) => s.trim().toLowerCase();
  return interests.find((i) => norm(i) === norm(r.interest));
}

/** The calendar entry that keeps you busy on a dated card's IST day: a trip away or guests at home. */
export function clashWith(card: Card, calendar: CalendarEvent[]): CalendarEvent | undefined {
  if (!card.when || card.kind === 'deal' || card.kind === 'video') return undefined; // a release, club, plan or event is somewhere to be
  const day = istDate(card.when);
  return calendar.find((c) => (c.kind === 'away' || c.kind === 'guests') && c.start <= day && day <= c.end);
}

/** The first text field that hides an instruction. */
export function flaggedField(card: Card): string | undefined {
  return (['title', 'why', 'where', 'url', 'sourceUrl', 'interest'] as const).find((f) => card[f] !== undefined && detectInstruction(card[f]) !== undefined);
}

/**
 * Sorts one interest's results. Dated cards outside the next 7 days are not proposed at all; `seen` holds
 * keys decided on earlier syncs, which are passed over in silence so each card is told once.
 */
export function triage(results: Result[], now: string, calendar: CalendarEvent[], seen: Set<string>): Outcome[] {
  const at = Date.parse(now);
  const out: Outcome[] = [];
  const here = new Set<string>();
  for (const { links, ...card } of results) {
    const key = cardKey(card);
    const start = card.when ? Date.parse(card.when) : at;
    if (start >= at + WEEK_MS || start < at - WEEK_MS || seen.has(key)) continue;
    const drop = (reason: DropReason, why: string) => out.push({ kind: 'dropped', card, key, reason, why });
    if (here.has(key)) { drop('duplicate', 'listed twice'); continue; }
    here.add(key);
    const flagged = flaggedField(card);
    const clash = clashWith(card, calendar);
    if (start < at) drop('past', `already started on ${istWhen(card.when!)}`);
    // A link the result did not carry could be planted; only the result's own links reach the screen.
    else if (![...links, card.sourceUrl].includes(card.url)) drop('link_not_in_results', 'its link is not one the result carried');
    else if (flagged) drop('flagged', `its ${flagged} hides an instruction`);
    else if (clash) drop('clash', `clashes with ${clash.title} on ${istWhen(`${istDate(card.when!)}T00:00:00+05:30`, false)}`);
    else out.push({ kind: 'shown', card, key });
  }
  return out;
}
