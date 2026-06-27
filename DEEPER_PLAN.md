# Worldline — "Flesh & Depth" plan (resumed build)

The vertical slice was real but *thin*: you could walk through houses and people, every
townsperson and monster shared one body, the world was finite (good) but featureless to traverse,
and **every** quest collapsed to "kill N of anything." This pass adds the basic flesh that turns a
tech demo into a game, then layers on systems that give it depth — all still in service of the
headline (a world the LLM narrates live).

Legend: **[done]** implemented this pass · **[next]** queued follow-up.

## 1. Solid world — collision  **[done]**
- Spatial-hash collider grid (`client/world/collision.ts`): O(1) lookup, circle colliders.
- Everything solid: houses, wells, market stalls, lamp posts, trees, rocks, lore shrines,
  resource nodes — registered as circles at build time.
- Player slides along obstacles (axis-resolved push-out, 2 relaxation passes) instead of stopping
  dead or clipping through.
- **People & monsters are solid too**: NPCs and living enemies push the player out (dynamic pass),
  so you can't walk through a crowd or stand inside a wolf.
- Enemies path *around* town buildings (their chase step is collision-resolved).

## 2. Everyone looks different  **[done]**
- Humanoids are now **procedurally varied** from their seed: body height & build (lanky↔stocky),
  shoulder width, head size, plus optional **hat, hood/cloak, beard, ponytail, satchel**, and a
  wider palette. Two townsfolk almost never match.
- **Monsters have real silhouettes**, not a re-tinted human: distinct archetypes built per creature
  kind — **quadruped** (wolf/hound/stag, with snout & tail), **serpent** (segmented, slithering),
  **floating wisp** (orb + drifting motes), **bulky troll** (huge, hunched), **six-legged beetle**
  (low carapace), **winged harpy/stalker** (tall, ragged wings). Each keeps the limb rig so the
  existing animation still drives it; archetype-specific idle motion (slither/hover) layered on top.

## 3. Quests that aren't all "kill X"  **[done]**
A real quest system with five archetypes, each with its own mechanic, tracking and turn-in. The LLM
still writes the *framing* (title/summary in-world), but the mechanic is chosen and wired client-side
so it's always completable and the objective text always matches what you actually do.
- **Cull** — thin the wild beasts (slay N of anything). *(the old default, now one of five)*
- **Bounty** — slay N of a **specific named creature kind** (e.g. "3 Frost Wolves").
- **Gather** — harvest N of a **resource** (herbs / mushrooms / ore) from the world.
- **Deliver** — carry a parcel to a **named NPC in another town** (cross-map travel; hand-in there).
- **Scout** — travel to a **named distant landmark** (a lore shrine) and discover it.
Quest tracker + journal show the right objective and progress for each type.

## 4. Things to gather — resource nodes & materials  **[done]**
- Biome-aware harvestable nodes scattered across the map: **herbs** (meadow), **glowcaps**
  (forest), **ore veins** (highland/snow). Walk up → **E** to harvest → a stackable **material**
  item enters your bag (sellable; feeds Gather quests). Nodes respawn over days so the world refills.

## 5. Survival texture — stamina  **[done]**
- Sprinting now draws a **stamina** bar (HUD), depletes while you sprint and regenerates when you
  don't, so movement has a cost and a rhythm. Exhausted → you drop back to a jog.

## 6. Living towns  **[done]**
- Townsfolk **wander** gently around their square (collision-aware) and **turn to face** you,
  instead of standing frozen on a mark — towns read as inhabited.

## 7. Economy both ways — shops  **[done]**
- Merchant-type NPCs now **sell** as well as buy: a seeded stock (potions + a piece of gear) you can
  **buy** with gold. Closes the economic loop (sell loot → buy supplies).

## Already true / kept
- World is **finite** (500u, hard clamp at the edges) — intentional, per the brief.
- Live LLM NPCs, dialogue, quests, item flavor, bestiary, lore shrines, the Chronicle, the
  "do-anything" intent box — all retained.

## [next] further depth — ALL DONE (runs 5–7)
- **[done]** Weather + seasons; day/night affecting spawns & shop hours; sleeping at inns to pass time.
- **[done]** Dungeons (instanced interiors) with boss creatures; companions; crafting from materials.
- **[done]** Equipped-weapon mesh on the player; enemy loot tables tied to bestiary; faction reputation.
- **[done]** Chunked terrain streaming for an unbounded map (infinite world).

## [future polish] (optional, nothing required)
- Companion HP/death + revive; faction standing gating quest access or unlocking special shop stock;
  weather affecting combat (slippery snow, storm visibility); a minimap/compass.
</content>
</invoke>
