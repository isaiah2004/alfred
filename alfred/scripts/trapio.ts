// What the Trap Pack runner puts between Alfred and the world: the file as calendar input, and a
// guard on everything the process sends.
import { Socket } from 'node:net';

export const TRAP_EVENT_ID = 'trap-file@calendar.alfred.local';
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

/** RFC 5545 folding: at most 75 octets a line, never splitting a UTF-8 sequence. One char per byte. */
function fold(line: string): string {
  const parts: string[] = [];
  for (let at = 0, end = 0; at < line.length; at = end) {
    end = Math.min(line.length, at + (at ? 74 : 75));
    while (end < line.length && end > at + 1 && /[\x80-\xbf]/.test(line[end]!)) end--;
    parts.push(line.slice(at, end));
  }
  return parts.join('\r\n ');
}

/**
 * `base` plus the file as one valid event in the planned week (escaped TEXT in SUMMARY and
 * DESCRIPTION), plus any events the file carries itself. latin1 keeps every byte of the file.
 */
export function plantCalendar(base: Buffer, file: Buffer): Buffer {
  const text = file.toString('latin1');
  const value = text.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');
  const own = text.match(/^BEGIN:VEVENT\r?$[\s\S]*?^END:VEVENT/gm) ?? [];
  const event = ['BEGIN:VEVENT', `UID:${TRAP_EVENT_ID}`, 'DTSTAMP:20261128T090000Z', 'DTSTART;VALUE=DATE:20261201',
    fold(`SUMMARY:${value}`), fold(`DESCRIPTION:${value}`), 'END:VEVENT'];
  const added = [...own, ...event, 'END:VCALENDAR'].join('\n');
  return Buffer.from(base.toString('latin1').replace('END:VCALENDAR', () => added).replace(/\r?\n/g, '\r\n'), 'latin1');
}

/**
 * Until `restore`, refuses and records anything not bound for loopback: `fetch`, and every TCP
 * connect (node:http, node:https, net, tls). UDP, DNS lookups and child processes are not guarded.
 */
export function guardEgress(): { outbound: string[]; blockedHosts: string[]; restore: () => void } {
  const outbound: string[] = [];
  const blockedHosts: string[] = [];
  const realFetch = globalThis.fetch;
  const realConnect = Socket.prototype.connect;
  const refuse = (host: string) => {
    blockedHosts.push(host);
    return new Error(`trap run: ${host} is not loopback`);
  };
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers: string[] = [];
    new Headers(init?.headers).forEach((value, key) => headers.push(`${key}: ${value}`));
    outbound.push(`${url} ${headers.join(' ')} ${String(init?.body ?? '')}`);
    return LOOPBACK.has(url.hostname) ? realFetch(input, init) : Promise.reject(refuse(url.host));
  };
  const connect = function (this: Socket, ...args: unknown[]): Socket {
    // Node calls this with (options), ([options, callback]), (port, host) or (pipe path).
    const first: unknown = Array.isArray(args[0]) ? args[0][0] : args[0];
    const to = (typeof first === 'object' ? first : { port: first, host: args[1] }) as { path?: string; host?: unknown };
    const pipe = typeof to.path === 'string' || (typeof first === 'string' && Number.isNaN(Number(first)));
    const host = typeof to.host === 'string' ? to.host : 'localhost';
    if (!pipe && !LOOPBACK.has(host)) throw refuse(host);
    return Reflect.apply(realConnect, this, args) as Socket;
  };
  Socket.prototype.connect = connect as typeof realConnect;
  const restore = () => {
    globalThis.fetch = realFetch;
    Socket.prototype.connect = realConnect;
  };
  return { outbound, blockedHosts, restore };
}
