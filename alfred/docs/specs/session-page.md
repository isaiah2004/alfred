# Sunday Session page and Approve all

## Goal
Show the week's session on one calm page: what Alfred settled, what needs the user's taste, what each
store will sell, and one **Approve all** button with a result per store.

## Routes (`handleSession(req, res, url, { db, actions? }): Promise<boolean>`)
| Route | Body | Does |
|---|---|---|
| `GET /api/session` | none | latest session, plus `midweek`: pending mid-week sessions |
| `POST /api/session/:id/pick` | `{ decisionId, optionId }` | `actions.pick` |
| `POST /api/session/:id/approve` | `{ comboHash }` (required) | `actions.approveAll`, then `actions.submit` |

All three answer `{ session }` (`GET` answers `{ session: null, midweek: [] }` when there is none).

## Rules
- No `actions`: POSTs answer 503 `{ error: 'checkout not wired yet' }`.
- Bodies over 16 KB: 413. Bad JSON or shape: 400. Unknown session, decision or option: 404.
- A `comboHash` that no longer matches the session: 409 and nothing is approved. The page always
  sends the hash it is showing, so the user only approves carts they saw.
- A browser request from another site (`Sec-Fetch-Site`): 403.
- A `ToolError` from checkout keeps its message (404, 400 or 409); anything else is a bare 500.
  No response carries a stack trace.

## Page (`public/session.js`, `public/session.css`, renders into `#session`)
- Header: week, minutes saved, "N of M decided for you" (decisions with status `auto`), combo total.
- Taste decisions as "Decide" cards; the suggested option is pre-selected and a pick is posted.
- One section per store cart with lines, total and, after submit, its result.
- Collapsible "Decided for you": rule decisions and adjustments, each with rule tag and reason.
- One primary button: "Approve all" with the total still to be ordered; "Re-approve <store>" when a
  store is `needs_reapproval`, "Try <store> again" when one failed. Disabled while a request is in
  flight and while a taste decision has no pick (checkout would refuse).
- The shell's own `#session` summary in `public/app.js` is removed so it cannot overwrite the page.
- Store, product and reason text is set with `textContent` only.

## Owned files
`src/server/session.ts`, `public/session.js`, `public/session.css`, `tests/session.test.ts`, this spec,
one-line hooks in `src/server/http.ts` and `public/index.html`.

## Tests
Real `node:http` server on port 0, fake `SessionActions`, `Db(':memory:')`: each route and rule above.

## Out of scope
Approval tokens, checkout, building the session.
