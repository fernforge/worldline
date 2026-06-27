# WORLDLINE — Design & Implementation Report

> An ambitious browser-based 3D RPG whose defining trick is **infinite, AI-generated content created on the spot** by a local LLM (Ollama). Every NPC, quest, item, rumor, and piece of lore can be born at the moment you encounter it — no two playthroughs the same, and the world never runs out.

**Status:** Planning only. Nothing built yet. Awaiting your go-ahead.

---

## 1. The one-sentence pitch

*Worldline is a 3D action-RPG that runs in your browser, where a local AI dungeon-master generates the world's people, quests, dialogue, and lore live as you play — so the game is literally endless and personal to you.*

The novelty isn't "an RPG with AI bolted on." It's that **the LLM is the content pipeline**, not a chatbot in a corner. Quests aren't picked from a list — they're authored when you walk up to someone. Dialogue isn't pre-written trees — the NPC reasons about who they are, what they want, and what you've done. The lore of a region is generated, then *remembered* and made consistent for the rest of your save.

---

## 2. What sets it apart (the "never been done quite like this" list)

### A. The AI Dungeon-Master layer (the headline feature)
- **Live NPC authoring.** Walk up to anyone → Ollama generates a name, personality, backstory, voice, current mood, and goals, seeded deterministically so they're stable forever after.
- **Emergent quests.** Quests are generated from the *actual world state* (this town is starving → fetch/escort/defend quest with real stakes), not pulled from a static table.
- **Reactive dialogue.** NPCs know what you've done (a "world memory" of your deeds) and react — gratitude, fear, rumor, grudges.
- **Infinite lore.** Books, signs, gravestones, overheard conversations, faction histories — all generated and cached so the world stays internally consistent.
- **The "anything" parser.** A free-text intent box: type *"I try to bribe the guard with my sword"* and the DM adjudicates the outcome against your stats and inventory. This is the closest thing to a tabletop GM in a 3D game.

### B. Procedural everything (so the AI has a world to talk about)
- **Procedural terrain** (heightmap + biomes) so the map is effectively unbounded.
- **Procedural towns/dungeons** placed on the terrain, each with a generated identity.
- **Procedural items** with generated names, stats, and flavor ("Ashvein Dagger, +3, hums near the dead").
- **Procedural creatures** assembled from parts with generated behaviors and bestiary entries.

### C. Systems depth (the "every single thing" RPG checklist)
Combat, stats/leveling, skill trees, inventory/equipment/crafting, factions & reputation, economy & trading, day/night + weather, hunger/rest survival layer, companions, housing, a living quest journal, save/load, and a New Game+ that carries your legend forward.

### D. Art & feel (punch above a solo build's weight)
- A deliberate, cohesive **stylized low-poly / "ink-and-watercolor" aesthetic** — cheap to render, ages well, hides the seams of procedural geometry. Far more achievable and attractive than chasing realism.
- Dynamic lighting, atmospheric fog, a custom toon/outline shader, particle effects, and a reactive ambient soundtrack.
- Readable, juicy game-feel: camera shake, hit-stop, screen-space feedback.

### E. The "Worldline" hook (the name pays off)
- Your save records a **timeline of your deeds** — a literal worldline. NPCs, songs, and bards reference your history. The world becomes a record of the specific story *you* caused. This is the thematic glue that makes the AI content feel like *yours*.

---

## 3. Technology choices (and why)

| Concern | Choice | Why |
|---|---|---|
| Runtime | **Browser (WebGL via Three.js)** | Zero install, runs anywhere, easy to share a link, great 3D ecosystem. |
| Language | **TypeScript** | Safety + maintainability for a large codebase. |
| Build | **Vite** | Instant dev server, simple bundling. |
| 3D | **Three.js** | Mature, well-documented, handles the rendering/lighting/shaders we need. |
| AI content | **Ollama (local), OpenAI-compatible `/v1`** | Already running in the sandbox; free, private, infinite. Models available: `qwen2.5-coder`, `llama3.2`. |
| Physics | Lightweight custom / **cannon-es** if needed | Full physics engine only if combat/movement demands it. |
| Persistence | **IndexedDB / localStorage + JSON saves** | Stores the generated world + your worldline so it's consistent across sessions. |
| Backend | **Small Node service** to broker Ollama + cache generated content | Keeps prompts/caching server-side and lets us pre-generate during loading. |

### The AI plumbing (this is the make-or-break detail)
Local CPU-only LLMs are **slow** (seconds per response). The design works *around* this:
1. **Pre-generation during loading/idle.** When you approach a town, we generate its NPCs/quests in the background before you arrive.
2. **Deterministic seeding + caching.** Each entity has a seed; once generated, it's cached to disk and never regenerated → consistency + zero repeat cost.
3. **Strict JSON schemas + retries.** The model is forced to return structured data (stats, names, quest objectives) we can drop straight into game systems.
4. **Tiered models.** Tiny/fast model (`llama3.2:1b`) for snappy one-liners; larger model (`qwen2.5-coder:7b`) for quests/lore where quality matters.
5. **Graceful fallback.** If the LLM is busy/unavailable, hand-authored template content fills in so the game never stalls.

---

## 4. Architecture (high level)

```
worldline/
├─ client/                 # Three.js + TS game
│  ├─ engine/              # renderer, camera, input, loop, ECS
│  ├─ world/              # terrain gen, biomes, town/dungeon placement
│  ├─ systems/            # combat, inventory, stats, factions, economy, quests
│  ├─ render/             # shaders (toon/outline), lighting, particles, FX
│  ├─ ui/                 # HUD, journal, dialogue, intent box, menus
│  └─ ai/                 # client-side AI client + prompt orchestration
├─ server/                # Node broker: Ollama proxy, cache, pre-gen queue
│  ├─ generators/         # npc, quest, item, lore, creature generators
│  └─ cache/              # on-disk generated content keyed by seed
└─ shared/                # types, schemas, RNG, content templates
```

Core engine pattern: a small **ECS** (entity-component-system) so we can mix authored and AI-generated entities uniformly.

---

## 5. Phased plan (how we actually get there)

I'll build in vertical slices — each phase is *playable*, then we deepen.

**Phase 0 — Skeleton (foundation)**
Vite + TS + Three.js boots; a lit 3D scene; WASD + mouse-look character controller on a ground plane; game loop, basic UI shell, save system stub.

**Phase 1 — The world**
Procedural terrain + biomes; sky/day-night/fog; a stylized toon shader + outlines so it looks intentional; one walkable town shell placed on the terrain.

**Phase 2 — The AI core (the differentiator, early)**
Node broker ↔ Ollama; JSON-schema generators for NPCs and dialogue; pre-gen + cache; talk to a generated NPC and get reactive, in-character dialogue. *This is the "wow" milestone — I'll prove it works fast.*

**Phase 3 — RPG systems**
Stats/leveling/skills; inventory/equipment; melee + ranged combat with game-feel; loot with generated items; enemies with generated bestiary entries.

**Phase 4 — Quests & the worldline**
AI quest generator tied to world state; quest journal; world-memory of your deeds; NPCs referencing your history; factions & reputation.

**Phase 5 — Depth & content systems**
Crafting, economy/trading, companions, dungeons, the free-text "intent" DM parser, survival layer, housing.

**Phase 6 — Polish & juice**
Particles, sound, music, hit-stop/camera FX, menus, onboarding, balancing, New Game+.

Each phase ends with something you can actually play and a `cb note` update. I'll keep `PROGRESS.md` as a living handoff so nothing is lost between runs.

---

## 6. Honest risks & how I'll handle them

- **LLM latency on CPU.** Mitigated by pre-generation, caching, tiered models, and template fallbacks (Section 3). The game never waits on the model in the critical path.
- **Scope = "literally everything."** Real risk of sprawl. The phased vertical-slice plan means we always have a playable game; we add systems in priority order and you can steer.
- **Procedural sameness.** Countered by AI-authored identity on top of procedural geometry + a strong unifying art style.
- **Art without an artist.** Stylized low-poly + shaders is the proven way a solo/programmatic build looks good. Possibly augment with procedural texture generation.
- **Browser performance.** Chunked world streaming, instanced rendering, LODs, and culling keep frame-rate sane.

---

## 7. What I'd like you to decide

I have a default plan and can start immediately. The only genuine forks are about **emphasis and scope**, which I'll confirm via a question before building:
1. **Lead with the AI** (prove infinite-content magic ASAP) vs. **lead with polish** (make a gorgeous small slice first).
2. **How wide** to go on systems — "deep core RPG done well" vs. "kitchen-sink everything, breadth over depth."
3. Anything you specifically *must* see in it (a setting/theme? combat style? tone — grim, whimsical, epic?).

Once you greenlight, I'll start at Phase 0 and report progress as I go.
