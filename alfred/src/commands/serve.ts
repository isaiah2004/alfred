import { loadConfig } from '../config.ts';
import { Db } from '../core/db.ts';
import { Bus } from '../core/bus.ts';
import { startDashboard } from '../server/http.ts';

export async function serve(): Promise<void> {
  const cfg = loadConfig(); const db = new Db(cfg.dbPath); const bus = new Bus(db);
  const dashboard = await startDashboard({ db, bus, port: cfg.port, publicDir: `${cfg.root}/public`, costBudgetUsd: cfg.costBudgetUsd, caps: cfg, dataDir: cfg.dataDir });
  console.log(`Alfred dashboard: http://127.0.0.1:${dashboard.port}`);
}
