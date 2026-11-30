// Taste memory rows in the agent database: the product last chosen per need item. Kept beside db.ts,
// which is at its size limit; the table is created on first use.
import type { Db } from './db.ts';

export interface PickRow { storeId: string; productId: string; packQty: number; unitPrice: number; pickedOn: string }

const ready = new WeakSet<Db>();
function table(db: Db): Db {
  if (!ready.has(db)) {
    db.raw.exec('CREATE TABLE IF NOT EXISTS taste_memory (item TEXT PRIMARY KEY, store_id TEXT NOT NULL, product_id TEXT NOT NULL, pack_qty REAL NOT NULL, unit_price REAL NOT NULL, picked_on TEXT NOT NULL)');
    ready.add(db);
  }
  return db;
}

/** Stores one pick, replacing the item's older one. */
export function rememberPick(db: Db, item: string, p: PickRow): void {
  table(db).run('INSERT OR REPLACE INTO taste_memory(item,store_id,product_id,pack_qty,unit_price,picked_on) VALUES(?,?,?,?,?,?)',
    item, p.storeId, p.productId, p.packQty, p.unitPrice, p.pickedOn);
}

/** Raw rows; callers parse each with the RememberedPick schema. */
export function rememberedPicks(db: Db): Array<Record<string, unknown> & { item: string }> {
  return table(db).all('SELECT item, store_id AS storeId, product_id AS productId, pack_qty AS packQty, unit_price AS unitPrice, picked_on AS pickedOn FROM taste_memory ORDER BY item');
}
