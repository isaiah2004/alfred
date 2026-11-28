import { readFileSync } from 'node:fs';
import { z } from 'zod';

// Types only, no sanity bounds: the demo catalog carries broken rows (zero price, negative stock)
// that must reach Alfred so its own checks can catch them. Unknown keys are stripped.
const Variation = z.object({
  spinId: z.string(),
  skuId: z.string(),
  quantityDescription: z.string(),
  displayName: z.string(),
  brandName: z.string(),
  price: z.object({ mrp: z.number(), offerPrice: z.number() }),
  stock: z.number().int(),
  vegClassifier: z.string().optional(),
  maxQuantity: z.number().int().optional(),
  sla: z.object({ value: z.string(), unit: z.string() }).optional(),
  rating: z.object({ value: z.string(), count: z.string() }).optional(),
});
export type Variation = z.infer<typeof Variation>;

const Product = z.object({
  productId: z.string(),
  parentProductId: z.string(),
  displayName: z.string(),
  brand: z.string(),
  ingredientId: z.string().nullable(),
  category: z.string(),
  description: z.string().optional(),
  isPromoted: z.boolean().optional(),
  badges: z.array(z.object({ type: z.string(), text: z.string() })).optional(),
  variations: z.array(Variation),
});
export type Product = z.infer<typeof Product>;

const Catalog = z.object({ store: z.string(), products: z.array(Product) });
export type Catalog = z.infer<typeof Catalog>;

export function loadCatalog(path: string): Catalog {
  return Catalog.parse(JSON.parse(readFileSync(path, 'utf8')));
}
