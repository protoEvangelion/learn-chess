# Agent notes — chess-3d

## UI components (Cult UI + shadcn)

Prefer **Cult UI** / **shadcn** for new UI chrome. Discover via the **shadcn MCP** (`.cursor/mcp.json`) or CLI:

```bash
npx shadcn@latest search @cult-ui --query "<need>"
npx shadcn@latest search @shadcn --query "<need>"
npx shadcn@latest add <name>
npx shadcn@latest add @cult-ui/<name>
```

Registry config: `components.json` (`@cult-ui` + default `@shadcn`).

### Stack

- **Vite + React** with **Tailwind v4** (`@tailwindcss/vite`) and **shadcn** (radix-nova).
- Tailwind entry + `@theme` tokens live in `src/App.css` (not a separate `index.css` import) so utilities resolve.
- App chrome uses `--sw-*`; shadcn `--accent` in `.dark` is tuned for visible hover on dark panels.
- Tailwind v4 no longer sets `cursor: pointer` on buttons in Preflight; we restore it in `@layer base` (official upgrade-guide pattern). Select items use Radix `data-highlighted` (not `:hover`) for list highlight.

### Workflow for agents

1. Search Cult / shadcn (MCP or CLI) for the need.
2. Prefer `npx shadcn@latest add …` when Tailwind works for that surface.
3. **If no suitable component exists (or it’s Pro-only / blocked): say so explicitly** — do not invent a fake wrapper.
4. Cult UI **Pro** needs `CULT_UI_API_KEY` on the shadcn MCP env (https://pro.cult-ui.com/mcp).

### Opening-drill line picker

- Uses **`@shadcn/select`** in `DrillDialog` (`src/components/ui/select.tsx`).
- Cult **Animated Select** is Pro-only — call that out if upgrading later.

### Opening coach cards (Turso)

- Pregenerated per-line briefing: `POST /api/opening-card` with `{ line: { id, name, eco, summary, moves[{san,hint}] } }`.
- Stored in Turso (`TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN`). Dev and prod are two databases; local and Preview use dev, Production uses prod. There is no local SQLite fallback.
- Seed all cards after changes with `OPENING_CARD_BASE_URL=<deployment> npm run seed:opening-cards`.
- DeepSeek is for live coach responses only; opening cards must not call an LLM at runtime.
- Prefetched when a drill line starts; coach `/api/explain` + `/api/coach-chat` inject the **cached** card only (never the whole pack).

### AggroChess (second, sacrificial engine)

- Build: `public/engines/aggrochess.wasm` + `aggro-worker.js` (v4.6.1, GPL-3.0, see `public/engines/aggrochess-LICENSE.txt`). Not UCI: the worker calls WASM exports. A bare FEN is rejected; `set_position` needs `<fen>|`.
- Role: **candidate generator only.** `src/lib/aggroReview.ts` asks it for a move (250 ms, ~depth 12), then Stockfish prices that move at depth 12. Never show its score as the verdict.
- A move counts as a sacrifice when AggroChess sets its own flag **or** material is really given up once Stockfish's expected reply is played. The flag alone is too rare (measured ~8% of plies in its own games, near zero in a club game).
- Shown only when Stockfish still rates it `>= -2.50`; the coach only calls one out at `>= -1.00` ("SAC" rows in `buildReviewPrompt`).
- Nothing is cached or stored: the pass reruns on every review, one pass over player plies (`maxPlies: 48`).

### Visual verification: 2D mode only

- Always do visual verification in **2D board mode only** - never against the 3D board.
- 2D is opt-in, so set `localStorage['chess-3d:boardView'] = '2d'` before load (or toggle it in Settings) rather than relying on the default 3D view.
- Reason: the flat board is deterministic and fast to assert on; WebGL/camera framing makes 3D screenshots flaky.

### Enabling MCP in Cursor

1. `.cursor/mcp.json` → `shadcn`
2. Cursor Settings → MCP → enable **shadcn**
3. Optional Pro: set `CULT_UI_API_KEY` in the environment
