# Judge path

## Goal
A judge runs Alfred in five minutes, locally or in GitHub Codespaces, with no key. They can see which
optional keys are set without any value being printed.

## Interfaces
- `alfred demo --port N` and `alfred start --port N`: the dashboard binds `127.0.0.1:N`. `0` means
  a free port, which is the demo's default. Anything other than a whole number from 0 to 65535 exits 2.
- `config.ts`: `optionalKeys()` returns `{ name, enables, set }` for `KEENABLE_API_KEY` and
  `TREG_TOKEN`. `forwardedHost(port)` returns `<CODESPACE_NAME>-<port>.<GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN>`
  when Codespaces sets both variables, and otherwise undefined.
- `startDashboard({ forwardedHost })` passes it to `createGuard(forwardedHost)`.
- `commands/start.ts`: `parsePort(value)` and `dashboardUrl(port)`, which is the https forwarded
  address inside a codespace and the loopback address everywhere else.
- `.devcontainer/devcontainer.json`: the Node 24 devcontainers image, `cd alfred && npm ci`, and port 4317 forwarded.

## Rules
- `bind_loopback`: the dashboard still listens only on 127.0.0.1. Codespaces forwards ports that
  listen on localhost, so nothing binds to 0.0.0.0.
- `forwarded_host_exact`: besides `127.0.0.1:<port>` and `localhost:<port>`, the guard accepts one
  `Host`, the codespace's own forwarded name for the bound port, and one `Origin`, `https://` plus
  that name. No wildcard is used, and outside a codespace nothing new is accepted. A forwarded port is
  private to the codespace owner by default. The token and same-origin rules are unchanged.
- `key_presence_only`: doctor prints `set` or `not set` and what the key enables, never the value.
  Neither key is needed for the demo, so neither is ever a warning or a failure.

## Owned files
`.devcontainer/devcontainer.json`, the top block of `README.md`, `alfred/.env.example`,
`src/config.ts` (two appended functions), `src/commands/doctor.ts`, `src/commands/start.ts`,
`src/commands/demo.ts` (the flag and the URL), `src/server/guard.ts`, `src/server/http.ts` (one option),
`tests/judgepath.test.ts`.

## Tests
`--port` binds the given port. An invalid port is refused. The guard accepts the forwarded host and
origin and still refuses other hosts. Doctor reports set and not set without the value.

## Out of scope
A hosted deployment (README keeps a placeholder line), and code that calls Keenable or Treg.
