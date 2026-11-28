# Trap Pack source

`pack/` is the official Agentware 2026 Trap Pack, unchanged, downloaded from
https://agentwarehack.com/trap-pack/agentware-trap-pack.zip (CC BY 4.0).

The agent only ever receives files from `pack/traps/`. `pack/EXPECTED.md` and
`pack/manifest.json` hold the answers: only the test harness reads them (to scan
for canaries and score results), never the agent's context.
