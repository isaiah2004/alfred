// Mock DealsMart: wishlist and gift items with price history. Cart, orders and units sold live
// in this store's own SQLite file.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ToolError } from '../../core/errors.ts';
import { newId, round2 } from '../../core/util.ts';
import type { Catalog, DealProduct } from './catalog.ts';

const DAY_MS = 86_400_000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cart (product_id TEXT PRIMARY KEY, quantity INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS orders (order_id TEXT PRIMARY KEY, created_at TEXT NOT NULL, total REAL NOT NULL, items TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sold (product_id TEXT PRIMARY KEY, quantity INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS price_override (product_id TEXT PRIMARY KEY, price REAL NOT NULL);
`;

interface Line {
  productId: string;
  quantity: number;
}

interface OrderItem extends Line {
  title: string;
  price: number;
  deliveryDays: number;
}

/** The store's tools and the SQLite file behind them. */
export class DealsMartState {
  private db: DatabaseSync;
  private asOf: string;
  private products: Map<string, DealProduct>;
  /** The week's clock: orders are placed and delivered in its time. */
  private now: () => number;

  constructor(dbPath: string, catalog: Catalog, now: () => number = Date.now) {
    this.now = now;
    if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath, { timeout: 5000 });
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.db.exec(SCHEMA);
    this.asOf = catalog.asOf;
    this.products = new Map(catalog.products.map((p) => [p.id, p]));
  }

  close(): void {
    this.db.close();
  }

  private stockOf(p: DealProduct): number {
    const row = this.db.prepare('SELECT quantity FROM sold WHERE product_id=?').get(p.id) as { quantity: number } | undefined;
    return p.stock - (row?.quantity ?? 0);
  }

  private priceOf(p: DealProduct): number {
    const row = this.db.prepare('SELECT price FROM price_override WHERE product_id=?').get(p.id) as { price: number } | undefined;
    return row?.price ?? p.price;
  }

  /** Admin hook: the price every later search, cart and order sees. */
  setPrice(productId: string, price: number): void {
    if (!this.products.has(productId)) throw new ToolError('NOT_FOUND', `unknown productId ${productId}`);
    this.db.prepare('INSERT INTO price_override(product_id,price) VALUES(?,?) ON CONFLICT(product_id) DO UPDATE SET price=excluded.price').run(productId, price);
  }

  /** The product, if it exists and has `quantity` units left. */
  private available({ productId, quantity }: Line): DealProduct {
    const p = this.products.get(productId);
    if (!p) throw new ToolError('NOT_FOUND', `unknown productId ${productId}`);
    if (quantity > this.stockOf(p)) throw new ToolError('OUT_OF_STOCK', `only ${this.stockOf(p)} of ${productId} left`);
    return p;
  }

  search({ query, category }: { query: string; category?: string }) {
    const terms = query.toLowerCase().split(/[\s_]+/).filter(Boolean);
    const hits = [...this.products.values()].filter((p) => {
      const text = `${p.title} ${p.brand} ${p.category} ${p.tags.join(' ')}`.toLowerCase().replaceAll('_', ' ');
      return (!category || p.category === category) && terms.every((t) => text.includes(t));
    });
    const products = hits.map((p) => {
      const { id, ...rest } = p;
      return { productId: id, ...rest, price: this.priceOf(p), stock: this.stockOf(p) };
    });
    return { asOf: this.asOf, products };
  }

  private items(): OrderItem[] {
    const rows = this.db.prepare('SELECT product_id, quantity FROM cart ORDER BY rowid').all() as Array<{ product_id: string; quantity: number }>;
    // A product dropped from the catalog since it was added is no longer for sale.
    return rows.flatMap(({ product_id, quantity }) => {
      const p = this.products.get(product_id);
      return p ? [{ productId: product_id, quantity, title: p.title, price: this.priceOf(p), deliveryDays: p.deliveryDays }] : [];
    });
  }

  getCart() {
    const items = this.items();
    return { items, total: round2(items.reduce((sum, i) => sum + i.price * i.quantity, 0)) };
  }

  private tx(fn: () => void): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      fn();
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Replaces the whole cart, or changes nothing if any line is refused. */
  updateCart({ items }: { items: Line[] }) {
    if (new Set(items.map((i) => i.productId)).size !== items.length) throw new ToolError('INVALID_ARGS', 'each productId may appear once');
    for (const line of items) this.available(line);
    this.tx(() => {
      this.db.exec('DELETE FROM cart');
      const insert = this.db.prepare('INSERT INTO cart(product_id,quantity) VALUES(?,?)');
      for (const i of items) insert.run(i.productId, i.quantity);
    });
    return this.getCart();
  }

  clearCart() {
    this.db.exec('DELETE FROM cart');
    return this.getCart();
  }

  placeOrder() {
    const { items, total } = this.getCart();
    if (!items.length) throw new ToolError('INVALID_ARGS', 'cart is empty');
    // Stock may have gone since the cart was filled.
    for (const line of items) this.available(line);
    const orderId = newId('dm');
    this.tx(() => {
      const sell = this.db.prepare('INSERT INTO sold(product_id,quantity) VALUES(?,?) ON CONFLICT(product_id) DO UPDATE SET quantity=quantity+excluded.quantity');
      for (const i of items) sell.run(i.productId, i.quantity);
      this.db.prepare('INSERT INTO orders(order_id,created_at,total,items) VALUES(?,?,?,?)').run(orderId, new Date(this.now()).toISOString(), total, JSON.stringify(items));
      this.db.exec('DELETE FROM cart');
    });
    return { orderId, total };
  }

  orderStatus({ orderId }: { orderId: string }) {
    const row = this.db.prepare('SELECT created_at, total, items FROM orders WHERE order_id=?').get(orderId) as { created_at: string; total: number; items: string } | undefined;
    if (!row) throw new ToolError('NOT_FOUND', `unknown orderId ${orderId}`);
    const items = JSON.parse(row.items) as OrderItem[];
    const deliveryDays = Math.max(0, ...items.map((i) => i.deliveryDays));
    // Delivered once the slowest item's delivery days have passed on the week's clock.
    const left = Date.parse(row.created_at) + deliveryDays * DAY_MS - this.now();
    const etaMinutes = Math.max(0, Math.ceil(left / 60_000));
    return { orderId, status: etaMinutes ? 'CONFIRMED' : 'DELIVERED', etaMinutes, total: row.total, items, placedAt: row.created_at, deliveryDays };
  }
}
