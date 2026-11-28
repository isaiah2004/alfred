# Combo checkout and per-store tokens

**Goal.** One **Approve all** approves every store cart in the Sunday session. Each store
cart gets its own single-use token, so a later change at one store re-asks only that store,
and a failure at one store never leaves the others half-done or untracked.

## Interface (owned here, used by the Session page)

```ts
// src/agent/checkout.ts
export interface SessionActions {
  pick(sessionId: string, decisionId: string, optionId: string): Promise<Session>;
  approveAll(sessionId: string): Session;
  submit(sessionId: string): Promise<Session>;
}
export function createSessionActions(deps: {
  db: Db; tokens: ApprovalTokens;
  caps: { perStore: number; combo: number };          // from config, never raised here
  approvalMode: 'token' | 'handoff';
  call: (name: string, args: unknown, ctx: { approvalToken?: string }) => Promise<ToolOutcome>;
  step: (type: string, data: Record<string, unknown>) => void;   // trace writer
}): SessionActions;
```

Refusals throw `ToolError` with `details.rule`. `call` is `ToolRunner.call` with the run's
signal bound. Store tools are `<storeId>.get_cart` (returns `{ lines: CartLine[] }`) and
`<storeId>.checkout` (args `{}`, irreversible, returns `{ orderId }`).

## Rules

- `domain/combo.ts` (pure): `checkCaps` denies `spend_cap_store` when one cart is over the
  per-store cap and `spend_cap_combo` when the sum is over the combo cap. `applyPick` answers
  the decision, replaces the need's line, rebuilds only the stores it touched with
  `storeCart`, recomputes `comboHash` and marks stale stores `needs_reapproval`.
  `staleStores` lists stores whose current cart hash differs from the approved hash.
- **approveAll** refuses `taste_decision_pending` while a taste decision is pending with no
  default `chosenId`, then refuses on caps. Otherwise it mints one token per non-empty store
  cart that is not already approved at its current hash, records `tokenId` and
  `approvedHash` on the store result, and sets status `approved`. In `handoff` mode it mints
  nothing: every store result is `handed_off` with an instruction, status `submitted`.
- **submit**, each store independently: skip `submitted`; no token or a stale cart is
  `needs_reapproval`; read the cart back with `get_cart`, and if its hash differs from the
  approved hash revoke that store's token (`cart_changed_since_approval`) and skip; otherwise
  `checkout` with the token, so policy verifies it. Record `submitted` + `orderId` or `failed`
  + error code, save the session after every store, and write a trace step per outcome.
  Status ends `submitted`, `partial` or `failed`.
- **pick** applies `applyPick` (re-picking the current option is a no-op; `Option.price` is
  the whole line, so one pack costs `price / qty`), writes each changed store cart with
  `<storeId>.update_cart` (`cartArgs`, skus from `Session.skus`) before saving, and revokes only
  the tokens of stores that became stale. A failed write throws and saves nothing.
- A pending decision with no options is settled by Approve all as `no_option_found` ("Alfred
  could not find an option"); its need has no cart line.
- When the live cart differs at submit, the session cart is replaced by the live one (need ids
  kept by product), so one re-approval is enough.
- Token strings live only in memory inside `createSessionActions`; the session (shown on the
  dashboard) holds the token id. After a restart there are no tokens, so unsubmitted stores
  fail closed to `needs_reapproval`. Re-running submit never double-orders: `submitted`
  stores are skipped, and the journal and single-use token guard the rest.
- The token is reserved before the effect by whatever sends the order. With the gateway that is
  the gateway, so the main process's `verifyApproval` only verifies (`integrate-checkout.md`).

## Contract additions

`StoreResult.tokenId?: string`, `StoreResult.approvedHash?: string`; `ApprovalTokens.revoke(id)`.

## Owned files

`src/domain/combo.ts`, `src/agent/checkout.ts`, `src/core/tokens.ts` (revoke),
`src/domain/schemas.ts` (two optional fields), `tests/checkout.test.ts`, this spec.

## Tests

Mint per store and combo hash; refused over combo and per-store caps; pick invalidates only
the changed store; one store fails while the other succeeds (`partial`); changed cart at
submit means no checkout; double submit orders once; replayed token rejected; handoff makes
no checkout calls.

## Out of scope

The store tools themselves (`feat/gateway`), the Session page, wiring `verifyApproval` in the
runtime, re-reading prices before approval.
