import assert from 'node:assert/strict';

/** The headers the dashboard page sends with a change: its origin and the token it was served. */
export async function pageHeaders(base: string): Promise<{ origin: string; 'x-alfred-token': string }> {
  const token = /name="alfred-token" content="([0-9a-f]{64})"/.exec(await (await fetch(base)).text())?.[1];
  assert.ok(token, 'the page carries a token');
  return { origin: base, 'x-alfred-token': token };
}
