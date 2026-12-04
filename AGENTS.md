# Notes for agents

Popi Tyr: a Tyr build planner and replay analyzer (vanilla JS modules in `site/`, built to `dist/`).

## Rules
- Keep out of the repo: `local/` (real replays name other players), `data/builds.json`, credentials,
  and anything about how or where the site is hosted or deployed.
- Match history stays in the browser. Nothing per-player is sent to a server.
- Less prose in the UI and on link cards: numbers, colour, scale.
- Shared match links carry only the scoreboard and the sharer's party's names by default; names, clans,
  keystones, killers and the health graph are opt-in. Cards blur names outside the party.
- Old build links must keep opening. The id lists in `site/sharing.js` and the dictionaries in
  `site/share-code.js` are append-only: links store positions in them.

## Map
- `site/replay/`, `site/replay.js`: replay parser. `site/replay-summary.js`: what's stored per match.
- `site/replay-stats.js`, `site/analyzer.js`, `site/replay-view.js`, `site/charts.js`: the Replays view.
- `site/sharing.js` (build codes), `site/pack.js` (bit packing), `site/share-code.js` (replay codes;
  `matchBits()` shows what each part costs), `site/share-stats.js` (what a link carries).
- `server/`: link-preview cards. `scripts/`: build, checks (`scripts/check.mjs`), GameData updates.

## Checking
`npm run build && npm test`, then look at it: `npm run serve`, screenshots at 1440, 900 and 390 px.
Cards: `SITE_DIR=$PWD/dist PORT=8799 node server/embed.mjs`, then open `/hq/og/<code>.png`.
