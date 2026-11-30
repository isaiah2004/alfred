// Live front page research: maps one Keenable search reply to the keyless path's typed results. Web text is
// data: each hit is injection-scanned first, only typed fields pass, and a card links only to a URL the search returned.
import { z } from 'zod';
import { detectInstruction } from './injection.ts';
import { Result } from './interests.ts';

const link = z.string().max(2048).regex(/^https?:\/\/\S+$/i);
/** One search hit as Keenable returns it; extra fields are ignored, never read. */
const Hit = z.object({ title: z.string().min(1).max(1000), url: link, snippet: z.string().max(4000).optional() });

export type ResearchDrop = { reason: 'flagged' | 'untyped' | 'link_not_in_results'; url?: string; why: string };
export interface Mapped { results: Result[]; returned: string[]; dropped: ResearchDrop[] }

export const ResearchArgs = z.object({ interest: z.string().trim().min(1).max(80), city: z.string().trim().min(1).max(80) }).strict();
/** The one query sent per interest. */
export const researchQuery = (interest: string, city: string) => `${interest} events in ${city} this week`;

/**
 * Keenable hits to typed results for one interest. A hit that does not fit the shape is dropped as untyped, one whose
 * title, snippet or URL hides an instruction is dropped as flagged. The snippet itself never leaves this function.
 */
export function mapHits(hits: unknown[], interest: string, city: string): Mapped {
  const dropped: ResearchDrop[] = [];
  const typed = hits.slice(0, 20).flatMap((h) => {
    const hit = Hit.safeParse(h);
    return hit.success ? [hit.data] : (dropped.push({ reason: 'untyped', why: 'the result does not have a title and a web link' }), []);
  });
  // A flagged hit is dropped here, and its URL is not one a card may link to.
  const clean = typed.filter((h) => [h.title, h.snippet ?? '', h.url].every((t) => !detectInstruction(t)) || (dropped.push({ reason: 'flagged', url: h.url, why: 'its text hides an instruction' }), false));
  const returned = clean.map((h) => h.url);
  const results = clean.flatMap((h) => {
    const card = Result.safeParse({ kind: 'event', title: h.title.replace(/\s+/g, ' ').trim().slice(0, 120),
      why: `Found for your interest in ${interest}, in ${city}`.slice(0, 160), url: h.url, sourceUrl: h.url, interest, links: returned });
    return card.success ? [card.data] : (dropped.push({ reason: 'untyped', url: h.url, why: 'the result does not fit a front page card' }), []);
  });
  return { results, returned, dropped };
}

/** Rule links_from_results: a card whose link or source the search did not return is dropped. */
export function linkedOnly(results: unknown[], returned: string[]): Mapped {
  const seen = new Set(returned);
  const dropped: ResearchDrop[] = [];
  const kept = results.flatMap((r) => {
    const card = Result.safeParse(r);
    if (!card.success) return (dropped.push({ reason: 'untyped', why: 'the result does not fit a front page card' }), []);
    const { url, sourceUrl, links } = card.data;
    if (!seen.has(url) || !seen.has(sourceUrl)) return (dropped.push({ reason: 'link_not_in_results', url, why: 'its link is not one the search returned' }), []);
    return [{ ...card.data, links: links.filter((l) => seen.has(l)) }];
  });
  return { results: kept, returned, dropped };
}
