# docs-site/

Astro/Starlight site for docs.restura.dev. It has its own `package-lock.json`, so install it with `npm --prefix docs-site ci`.

- Check: `npm run docs:check`, `npm run docs:claims` (backticked paths and scripts must exist), `npm run docs:test`
- Build: `npm run docs:build`

Gotchas:
- Pages are in `docs-site/src/content/docs/`. The capability table comes from `src/lib/shared/capabilities.ts`, so never edit it by hand.
- ADR pages under `architecture/adrs/` are point-in-time records. Do not update them to match the current code.
- Roadmap changes go through the `roadmap-sync` skill.
- Browser audit: see [Browser rendering audit](./README.md#browser-rendering-audit).
