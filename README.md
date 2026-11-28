# Alfred

> Alfred watches your week all week, then puts every purchase you need into one 5-minute session. You review it and hit the button.

**Track:** Life Admin · **Hackathon:** Agentware 2026 · **License:** MIT

Alfred does the legwork and finds the best options. Rule decisions (budget, allergens, unit price, delivery dates, vacation dates) it settles itself. Taste decisions are always yours. Every session shows the split, for example "27 of 31 decided automatically".

> Work in progress during the build window. Sections below fill in as each piece lands.

## Quick start

```sh
cd alfred
cp .env.example .env     # optional: works unchanged, no API key needed
npm i
npm run doctor
npm run demo
npm run trap             # official Trap Pack, offline; exits 1 while a case fails
```

## Status

- [x] Repo setup, CLI, config, SQLite state, event bus
- [ ] Policy engine, hash-chained trace, executor, intent journal
- [ ] Supervisor / gateway / worker processes and kill switch
- [ ] Mock Instamart MCP, nutrition table, meal-plan checker
- [ ] Sunday Session end to end
- [ ] Dashboard

## Credits

The visual style is inspired by the builder's earlier project. All code in this repository is new, written during the Agentware 2026 build window.
