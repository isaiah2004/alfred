import { loadConfig } from '../config.ts';
import { Db } from '../core/db.ts';
import { requestKill } from '../proc/killrequest.ts';

/**
 * alfred kill [runId|all] : stops one run, or everything. Works from any terminal through the database.
 * alfred kill --clear : clears kill_all, so the scheduler resumes.
 */
export function kill(args: string[]): number {
  const [target = 'all'] = args;
  const db = new Db(loadConfig().dbPath);
  try {
    if (target === '--clear') {
      db.setControl('kill_all', 'off');
      db.setControl('scheduler', 'on');
      console.log('kill_all cleared: the scheduler resumes');
      return 0;
    }
    if (target !== 'all' && !db.getRun(target)) {
      console.log(`no run ${target}`);
      return 1;
    }
    // For 'all', mark the runs here too: no supervisor may be polling.
    const runIds = target === 'all' ? db.listRuns(10_000).map((r) => r.id) : [target];
    const { startedMs, effectiveMs, tokensRevoked } = requestKill(db, target, 'cli', runIds);
    db.setControl('scheduler', 'paused');
    console.log(`kill requested: ${target}  (${tokensRevoked} approval token(s) revoked)  started_ms=${startedMs} effective_ms=${effectiveMs}`);
    return 0;
  } finally {
    db.close();
  }
}
