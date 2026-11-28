# Dashboard guard

## Goal
The dashboard has no login. Stop other web pages, including DNS rebinding, from using the user's
browser to read it, clear the kill switch, pick or approve.

## Interfaces
- `server/guard.ts`: `createGuard()` returns `{ token, check(req, path, port) }`. The token is random
  and new on every dashboard start.
- `GET /` embeds the token in `<meta name="alfred-token">`. The page sends it as `x-alfred-token`.
- Bus event `request_refused`: `{ rule, method, path }`. Never the token or any header.

## Rules
- `wrong_host` (421): every request, unless `Host` is `127.0.0.1:<port>` or `localhost:<port>`.
- `cross_origin` (403): every request other than GET, unless `Origin` is `http://<Host>`, or
  `Origin` is absent and `Sec-Fetch-Site` is `same-origin`.
- `bad_token` (403): every request other than GET and `POST /api/kill`, without the current token.
- `POST /api/kill` needs no token: it only stops things, and a page left open across a restart
  must still be able to do it.
- GET routes change nothing. No response may be framed by another page (clickjacking would send
  same-origin requests).

## Owned files
`src/server/guard.ts`, `src/server/http.ts`, `public/index.html`, `public/app.js`,
`public/session.js`, `tests/dashboard.test.ts`, `tests/session.test.ts`,
`tests/integration.test.ts`, `tests/helpers/dashboard.ts`.

## Tests
Wrong `Host` refused; cross-site clear refused; clear and approve refused without the token;
same-origin POST with the token works; kill works without it; refusals leave an event.

## Out of scope
Logins, HTTPS, rate limits on refusals, and other programs on this machine, which can read the page
and so the token.
