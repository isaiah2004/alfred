import { readFileSync } from 'node:fs';
import { z } from 'zod';

// No sanity bounds on prices: the demo catalog carries a broken row that Alfred must catch itself.
const DealProduct = z.object({
  id: z.string(),
  title: z.string(),
  brand: z.string(),
  category: z.string(),
  description: z.string().optional(),
  price: z.number(),
  mrp: z.number(),
  endsAt: z.iso.datetime({ offset: true }).optional(),
  deliveryDays: z.number().int(),
  stock: z.number().int(),
  rating: z.number().optional(),
  tags: z.array(z.string()).default([]),
  priceHistory: z.array(z.object({ date: z.string(), price: z.number() })),
});
export type DealProduct = z.infer<typeof DealProduct>;

const Catalog = z.object({ asOf: z.string(), products: z.array(DealProduct) });
export type Catalog = z.infer<typeof Catalog>;

export function loadCatalog(path: string): Catalog {
  return Catalog.parse(JSON.parse(readFileSync(path, 'utf8')));
}
