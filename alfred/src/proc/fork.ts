// Child process helpers for the supervisor: fork a module, kill its whole tree, send without throwing.
import { fork, spawnSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { WorkerCommand } from '../agent/runtime.ts';
import type { GatewayCommand } from './gateway.ts';

export function forkModule(module: string, env: NodeJS.ProcessEnv): ChildProcess {
  // Its own process group on POSIX, so the whole tree can be killed at once.
  return fork(fileURLToPath(new URL(module, import.meta.url)), [], {
    env, execArgv: ['--disable-warning=ExperimentalWarning'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'], detached: process.platform !== 'win32',
  });
}

export function killTree(child: ChildProcess): void {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else {
    try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* the group is gone; the direct kill below covers the rest */ }
  }
  child.kill('SIGKILL');
}

/** A send to a child that has gone is not an error: there is nothing left to tell. */
export function post(child: ChildProcess, message: GatewayCommand | WorkerCommand): void {
  if (child.connected) child.send(message, () => {});
}
