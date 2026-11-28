# Model port

## Goal
Let worker jobs use a model without ever holding its key. The gateway is the only holder of the
provider key, as it is of store tokens, and every model call is leased, budgeted, killable and costed.

## Interfaces
- `POST /model` on the gateway, same headers as `/call` (`x-alfred-run`, `x-alfred-capability`).
  Body is `ModelAsk` (in `proc/gatewayclient.ts`, shared by both sides):
  `{ task, facts, choices }`. `task` and every string are safe words (`/^[A-Za-z0-9_.:-]{1,64}$/`);
  `facts` is at most 16 fields of numbers, booleans, safe words or arrays of safe words; `choices`
  is 1 to 8 safe words. Reply: `{ choice, costUsd }`, `choice` one of `choices`.
- `ModelProvider` (in `proc/model.ts`): `(req: { system, prompt, choices, maxOutputTokens }, signal)
  => Promise<{ choice: unknown; inputTokens; outputTokens; costUsd }>`. `createProvider(cfg)` builds it
  with the AI SDK and `apiKeyFor` from `config.ts`; it returns `undefined` for `offline` and `replay`.
  Tests inject a fake through `GatewayOptions.modelProvider`.
- `GatewayCommand` `grant` gains `tokens?: number`: the run's `params.budget.tokens`, sent by the
  supervisor. `init` gains `llm: { provider, model }`.
- `WorkerStart.cfg.model?: boolean`: a key is configured. Only then does the runtime register the
  read tool `model.choose` (args `ModelAsk`) and expose `rt.choose(task, facts, choices)`.

## Rules
- `model_key_gateway_only`: the key is read only by `config.ts`, used only in the gateway process;
  the worker env stays scrubbed and no request, reply or trace carries it.
- `model_needs_lease`: a model call needs a live lease, a `running` run and `kill_all` off, checked
  just before the provider call. A revoke aborts the call in flight.
- `model_token_budget`: a run with no token budget gets no model call (fail closed). A call is
  refused with `BUDGET_TOKENS` if tokens used plus this call's estimate (prompt length / 3 plus
  `MODEL_MAX_OUTPUT_TOKENS`) exceed the budget; the estimate is reserved before the call and settled
  to the real usage after it.
- `model_timeout`: each provider call is cut off after `MODEL_TIMEOUT_MS` (`TIMEOUT`).
- `model_spend_recorded`: each answered call adds its USD cost to `runs.cost_usd` (`Db.addCost`),
  which the existing `cost_budget` policy rule reads.
- `model_fixed_prompt`: the system prompt is fixed in the gateway; facts are data in the user turn.
  A reply outside `choices` is refused.
- `keyless_fallback`: with no key, jobs get no `choose`, and behave exactly as before.
- `used_model_truthful`: `usedModel` is true only if a model answer actually came back.

## Owned files
`docs/specs/model-port.md`, `src/proc/model.ts`, `src/proc/modelport.ts`, `src/proc/gateway.ts`, `src/proc/gatewayclient.ts`,
`src/agent/runtime.ts`, `src/agent/jobs.ts`, `tests/modelport.test.ts`, `tests/planner.test.ts`.
One-line edits: `src/core/errors.ts` (`BUDGET_TOKENS`), `src/proc/supervisor.ts` (grant tokens,
`init.llm`, `cfg.model`), `src/agent/jobs/checkin.ts` (truthful `usedModel`).

## Tests (`tests/modelport.test.ts`, offline, fake provider)
A call over the budget is refused and the provider is not called; calls after a revoke are
refused; a worker never sees the key (scrubbed env, request and reply); unsafe facts are refused
before the provider; spend lands in `cost_usd`; a check-in through the port reports `usedModel: true`.

## Out of scope
Free-text generation, streaming, tool calling by the model, per-model price tables beyond a rough
estimate, a token ledger that survives a gateway restart.
