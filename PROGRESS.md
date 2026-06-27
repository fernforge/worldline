# PROGRESS — Worldline

## Goal
"Worldline": a browser 3D action-RPG whose headline differentiator is **infinite content generated
live by a local LLM (Ollama)** — NPCs, dialogue, quests, item flavor, creature lore, chronicle saga,
grimoire, and free-text action outcomes authored on the spot, seeded + cached for consistency, masked by
pre-generation so gameplay never blocks. Stylized toon/low-poly art. Full design in WORLDLINE_PLAN.md +
DEEPER_PLAN.md.

**Active operator directive (2026-06-27):** Add the project to GitHub + publish the playable client to
GitHub Pages, with a clear warning that the AI features won't work unless the user runs Ollama locally.

## Current state
Complete, runnable vertical slice + many depth passes (engine, infinite world, towns/dungeons/bosses,
full RPG systems, spells/FOC caster build, World Bible cohesion, live Ollama content). Details of the
build history are in `.cb/log/progress-archive-2026062{6,7}.md`. tsc clean, 36 logic + 23 render tests
pass, `npm run build` green. Server runs standalone on :8787 (serves built client + AI broker).

**Architecture relevant to this directive:**
- `client/` = pure browser app (Three.js + TS), built by Vite into `dist/`. Talks to AI only via
  `/api/*` fetches in `client/ai/client.ts`.
- `server/` = Node broker (built-ins only) that proxies to Ollama at `host.docker.internal:11434`
  / `localhost:11434`. This is the part Pages CANNOT host.
- Pages can host the static `dist/` client. Without a local broker+Ollama, AI calls fail → game must
  **degrade gracefully** to deterministic fallbacks (most generators already have `fallback*`, but the
  client currently assumes the broker exists; need to confirm it survives fetch failures).

## What's left (this directive)
1. **git init + first commit** (repo is NOT currently a git repo).
2. **Make the client degrade gracefully when `/api/*` is unreachable** so the Pages build is playable
   (fallbacks client-side, or catch fetch errors and use local seeded content). VERIFY this.
3. **Build config for Pages**: Vite `base` must be the repo subpath; output to `dist/`.
4. **GitHub Actions workflow** to build + deploy `dist/` to Pages on push.
5. **Warning banner** in the title/loading UI: "AI features require a local Ollama + broker; without it
   you get deterministic fallback content." Plus README section explaining how to run the full version.
6. **Create the GitHub repo + push** (need `gh` auth — check `gh auth status`; if no auth, that's the
   one genuine blocker → `cb ask` for a token / decision).

## Next concrete step
Check `gh auth status` and whether the client already tolerates a missing broker (grep `client/ai/client.ts`
for fetch error handling). Then `git init`. Do graceful-degradation + Pages config before pushing.

## Key decisions & why
- **Single hot model** (qwen2.5-coder:3b) for ALL AI tiers (CPU Ollama keeps one model resident).
- **AI never blocks gameplay**: dialogue opens with seeded local persona, enriches in background; all
  generators have deterministic `fallback*` paths.
- Server uses only Node built-ins (no express).

## Gotchas
- **No git remote / not a git repo yet.** Need `gh auth` to create+push.
- Pages is static-only → the Node broker can't run there; AI must fall back gracefully or be clearly gated.
- **No WebGL in this sandbox** → can't run the real browser draw; verify via headless logic + render
  tests + Playwright DOM checks, not eyeballing the 3D canvas.
- Launch the server with Bash `run_in_background`, not `(setsid node … &)`. If :8787 is stuck, scan
  `/proc/*/cmdline` to kill stragglers.

## How to run/test
- Dev: `npm install && npm run dev` → http://localhost:5173 (vite + broker, proxied /api).
- Standalone: `npm run build && npm start` → http://localhost:8787 (serves client + AI).
- Tests: `node test/logic.test.mjs && node test/render.test.mjs`; `npm run typecheck`.
- Verify server: `curl -s localhost:8787/api/health` (expect ok + ai:true).

## Log
- 2026-06-27: trimmed PROGRESS.md (was 13.5KB); FOC/spell/cohesion detail → archive-20260627.md.
  Starting GitHub + Pages publish directive.
