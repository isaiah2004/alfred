import { loadConfig } from '../config.ts';
import { Db } from '../core/db.ts';
import { requestKill } from '../proc/supervisor.ts';

/** alfred kill [runId|all] : stops one run, or everything. Works from any terminal through the database. */
export function kill(args: string[]): number {
  const [target = 'all'] = args;
  const db = new Db(loadConfig().dbPath);
  try {
    if (target !== 'all' && !db.getRun(target)) {
      console.log(`no run ${target}`);
      return 1;
    }
    const revoked = requestKill(db, target, 'cli');
    db.setControl('scheduler', 'paused');
    console.log(`kill requested: ${target}  (${revoked} approval token(s) revoked)`);
    return 0;
  } finally {
    db.close();
  }
}
