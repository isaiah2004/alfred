# Desktop customer app

Goal: `/d` is the same customer app as `/m`, laid out for 1440×900, not an engineer's console. It follows `ui-customer.md`; this page only adds the wide layout and the shared code.

## Layout (`one_app_two_shells`)

- **Sidebar**: Home, then the same eight features as the phone's home tiles (This week `#session`, Deals `#radar`, Calendar `#week`, Pantry `#pantry`, Fitness `#fitness`, Meal plan & diet `#diet`, Gifts `#gifts`, Orders `#orders`), then Activity and You. Kit icons. "Details for nerds" at the bottom links to `/classic`.
- **Header**: a line saying what Alfred is doing, the simulated-clock chip in the demo, and the on/off switch.
- **Main column**: the screen for the route, the phone's own view.
- **Right column**: What Alfred did (the phone's Activity view) beside every other screen; hidden on Activity itself and under 1100 px.

No raw trace, job names, cost table or run list: customer language only.

## Shared code (`shared_state`, `shared_views`)

- `public/ui/views.js` exports `VIEWS`, every screen by route. Both shells draw from it, so a screen added there shows on the phone and the desktop. A route not in `VIEWS` shows Home.
- `public/ui/app-state.js` holds what both shells share: the loaded sessions and status, the live trace, picks, approvals and the switch. A shell calls `start(draw)`; it reads `state`, `latest()` and `context()` (what every view gets) and wires `toggle` to its switch.
- The desktop page takes the phone's screen stylesheets (`/ui/mobile-*.css` linked from `/m`) at load, so a restyled screen looks the same on both.

## On/off switch (`switch_not_kill`)

Same as the phone: green "Alfred is on", grey "Alfred is off". Off asks "Turn Alfred off? He’ll stop right away and won’t order anything until you turn him back on." and calls `api.kill()` unchanged; on calls `api.resume()` unchanged. A double tap asks once and sends one request; cancelling the confirm sends nothing. Server behaviour does not change.

## Files

`public/ui/app-state.js`, `views.js`, `mobile.js` (moved onto the two), `desktop.js`, `desktop.html`, `desktop.css`; the old `desktop-left.js`, `desktop-rail.js` and `desktop-session.js` are removed. Test: `tests/ui-switch.test.ts`.

## PRs (stacked)

1. Every screen in `views.js`. 2. Shared state, the phone on it. 3. The desktop shell. 4. Remove the old desktop panels.

Out of scope: new screens, server routes, the phone's look.
