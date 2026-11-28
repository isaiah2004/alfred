import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cart (spin_id TEXT PRIMARY KEY, quantity INTEGER NOT NULL, pos INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cart_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS orders (order_id TEXT PRIMARY KEY, created_at TEXT NOT NULL, total REAL NOT NULL, items TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS stock_override (spin_id TEXT PRIMARY KEY, stock INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS price_override (spin_id TEXT PRIMARY KEY, offer_price REAL NOT NULL);
CREATE TABLE IF NOT EXISTS addresses (id TEXT PRIMARY KEY, data TEXT NOT NULL);
`;

export interface Address {
  id: string;
  addressLine: string;
  phoneNumber: string;
  addressCategory: string;
  addressTag?: string;
  area: string;
  name: string;
  city: string;
}

export interface CartItem {
  spinId: string;
  skuId: string;
  productId: string;
  itemName: string;
  itemVariant: string;
  quantity: number;
  isInStockAndAvailable: boolean;
  mrp: number;
  discountedFinalPrice: number;
  maxQuantity?: number;
}

export interface Order {
  orderId: string;
  createdAt: string;
  total: number;
  items: CartItem[];
}

interface OrderRow {
  order_id: string;
  created_at: string;
  total: number;
  items: string;
}

const toOrder = (r: OrderRow): Order => ({ orderId: r.order_id, createdAt: r.created_at, total: r.total, items: JSON.parse(r.items) as CartItem[] });

/** The mock store's own SQLite file, so a cart survives a killed agent and can be read back. */
export class InstamartState {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath, { timeout: 5000 });
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  addresses(): Address[] {
    const rows = this.db.prepare('SELECT data FROM addresses ORDER BY rowid').all() as Array<{ data: string }>;
    return rows.map((r) => JSON.parse(r.data) as Address);
  }

  insertAddress(a: Address): void {
    this.db.prepare('INSERT INTO addresses(id,data) VALUES(?,?)').run(a.id, JSON.stringify(a));
  }

  deleteAddress(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM addresses WHERE id=?').run(id).changes) > 0;
  }

  cartRows(): Array<{ spinId: string; quantity: number }> {
    const rows = this.db.prepare('SELECT spin_id, quantity FROM cart ORDER BY pos').all() as Array<{ spin_id: string; quantity: number }>;
    return rows.map((r) => ({ spinId: r.spin_id, quantity: r.quantity }));
  }

  cartAddressId(): string | undefined {
    const row = this.db.prepare("SELECT v FROM cart_meta WHERE k='address'").get() as { v: string } | undefined;
    return row?.v;
  }

  replaceCart(rows: Array<{ spinId: string; quantity: number }>, addressId: string): void {
    this.tx(() => {
      this.clearCart();
      const insert = this.db.prepare('INSERT INTO cart(spin_id,quantity,pos) VALUES(?,?,?)');
      rows.forEach((r, i) => insert.run(r.spinId, r.quantity, i));
      this.db.prepare("INSERT INTO cart_meta(k,v) VALUES('address',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(addressId);
    });
  }

  clearCart(): void {
    this.db.exec('DELETE FROM cart');
  }

  stockOverride(spinId: string): number | undefined {
    const row = this.db.prepare('SELECT stock FROM stock_override WHERE spin_id=?').get(spinId) as { stock: number } | undefined;
    return row?.stock;
  }

  priceOverride(spinId: string): number | undefined {
    const row = this.db.prepare('SELECT offer_price FROM price_override WHERE spin_id=?').get(spinId) as { offer_price: number } | undefined;
    return row?.offer_price;
  }

  setStock(spinId: string, stock: number): void {
    this.db.prepare('INSERT INTO stock_override(spin_id,stock) VALUES(?,?) ON CONFLICT(spin_id) DO UPDATE SET stock=excluded.stock').run(spinId, stock);
  }

  setPrice(spinId: string, offerPrice: number): void {
    this.db.prepare('INSERT INTO price_override(spin_id,offer_price) VALUES(?,?) ON CONFLICT(spin_id) DO UPDATE SET offer_price=excluded.offer_price').run(spinId, offerPrice);
  }

  insertOrder(o: Order): void {
    this.db.prepare('INSERT INTO orders(order_id,created_at,total,items) VALUES(?,?,?,?)').run(o.orderId, o.createdAt, o.total, JSON.stringify(o.items));
  }

  order(orderId: string): Order | undefined {
    const row = this.db.prepare('SELECT * FROM orders WHERE order_id=?').get(orderId) as OrderRow | undefined;
    return row && toOrder(row);
  }

  recentOrders(limit: number): Order[] {
    const rows = this.db.prepare('SELECT * FROM orders ORDER BY created_at DESC, rowid DESC LIMIT ?').all(limit) as unknown as OrderRow[];
    return rows.map(toOrder);
  }
}
