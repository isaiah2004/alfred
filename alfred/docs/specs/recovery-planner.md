# Recovery planner

Goal: recover from final tool failures without exposing external prose to a model,
and keep the demo useful with no key.

Inputs: a strict RecoveryView of shared Capability, NeedSource and ToolErrorCode
enums, a constrained store id, booleans and numeric recovery context. Outputs:
one closed RecoveryAction, a snake_case rule, fixed reason and model/offline origin.

Rules: stop on policy, abort, invalid token or cap failures; substitute available
stock; ask about price rises above 10%; retry infrastructure failures below two
attempts, then skip non-perishables and ask about perishable diet needs. Other
cases ask the user. Model calls have a five-second deadline, validated actions,
and a positive remaining cost budget. Errors, invalid output and exhausted budgets
use model_fallback. Models cannot override a stop or introduce stop_run elsewhere.
Both boundaries validate the view; no external prose enters a prompt.

Owned files: src/agent/planner.ts, src/proc/model.ts, tests/planner.test.ts,
docs/specs/recovery-planner.md. No dependencies or shared contract changes.
The requested gateway model port explicitly imports the planner schemas and reads
provider keys inside proc/model.ts, exceptions to ENGINEERING sections 2 and 6.
It uses AI SDK structured output and approximate per-provider token cost estimates.
Replay has no live provider and fails into the deterministic fallback.

Tests: offline rule rows and boundaries; injection-shaped input rejection;
fake model success, invalid action, throw, virtual-time timeout, stop guardrail,
budget exhaustion and keyless provider construction. All tests run offline.

Not done: gateway registration as a ToolRunner tool, worker RPC transport, budget
accounting and trace emission belong to gateway/weekly-run integration. The weekly
job injects recover(view); the gateway will expose createGenerate through its tool
boundary and deduct returned costUsd, including calls whose result is discarded.
The model port also supplies a provider deadline; local timeout cannot cancel an
arbitrary injected generate implementation. Token prices are estimates, not billing.
