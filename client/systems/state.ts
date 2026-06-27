// Serializable game state: the player, their bag, quests, and the worldline of deeds.
// This object IS the save file.

import { maxManaFor, spellMagnitude } from './spells';

export interface Item {
  uid: string; seed: string; name: string; type: 'weapon' | 'armor' | 'trinket' | 'potion' | 'material';
  tier: 'common' | 'uncommon' | 'rare' | 'legendary'; power: number; value: number; flavor: string; source?: string;
  resource?: string; // for materials: 'herb' | 'glowcap' | 'ore'
  quest?: boolean;   // a parcel / quest item, not sellable
}
export type QuestKind = 'cull' | 'bounty' | 'gather' | 'deliver' | 'visit';
export interface Quest {
  id: string; seed: string; title: string; summary: string; objective: string;
  kind: QuestKind;
  giver: string; town: string; need: number; have: number;
  rewardGold: number; rewardXp: number; status: 'active' | 'done' | 'turned-in';
  targetKind?: string;  // bounty: creature kind to slay
  resource?: string;    // gather: resource kind to harvest
  deliverTo?: string;     // deliver: recipient NPC name (display)
  deliverToSeed?: string; // deliver: recipient NPC seed (reliable match)
  deliverTown?: string;   // deliver: recipient's town
  parcelUid?: string;     // deliver: the carried parcel item uid
  visitName?: string;   // visit: landmark label
  visitX?: number; visitZ?: number; // visit: target coords
}
export interface Deed { t: number; day: number; text: string; }

export interface NPCMemory { seed: string; name: string; metAt: number; rep: number; }

export interface BestiaryEntry { kind: string; lore: string; kills: number; firstDay: number; maxLevel: number; }

export interface CompanionData { seed: string; name: string; role: string; level: number; styleSeed: number; recruitedDay: number; }

// A discovered landmark on the player's map (towns, caves, lore shrines).
export interface MapMark { type: 'town' | 'cave' | 'shrine'; x: number; z: number; label: string; day: number; }

export const SEASONS = ['Spring', 'Summer', 'Autumn', 'Winter'] as const;
export type Season = typeof SEASONS[number];
export const SEASON_LEN = 6; // days per season → a 24-day year

// Faction standing tiers, by accumulated reputation points.
const STANDING_TIERS: Array<[number, string]> = [
  [80, 'Revered'], [40, 'Honored'], [15, 'Friendly'], [-1, 'Neutral'], [-20, 'Disliked'], [-Infinity, 'Hated'],
];

export class GameState {
  seed = 'worldline-1';
  name = 'Wanderer';
  // vitals
  level = 1; xp = 0; hp = 100; maxHp = 100;
  stamina = 100; maxStamina = 100;
  mana = 40;                 // focus spent to cast spells; maxMana is derived from level
  gold = 0;
  // attributes
  str = 5; agi = 5; vit = 5; foc = 5;   // FOC (focus) drives spell power, mana pool & regen → a caster build
  unspent = 0;   // attribute points waiting to be assigned (3 awarded each level)
  // position + time
  px = 0; py = 0; pz = 0; yaw = 0;
  dayTime = 0.3; day = 1; playSeconds = 0;
  // collections
  bag: Item[] = [];
  equip: { weapon?: string; armor?: string; trinket?: string } = {};
  quests: Quest[] = [];
  worldline: Deed[] = [];
  npcMemory: Record<string, NPCMemory> = {};
  bestiary: Record<string, BestiaryEntry> = {};
  loreRead: Record<string, { topic: string; text: string; day: number }> = {};
  cavesFound: Record<string, { text: string; day: number }> = {};
  weather = 'clear';
  kills = 0;
  uidc = 0;
  // depth systems
  factions: Record<string, number> = {};   // town/faction name → reputation points
  companion: CompanionData | null = null;   // a recruited follower (at most one)
  dungeonsCleared: Record<string, { day: number }> = {}; // cave seed → when its depths were cleared
  // map / cartography
  hasMap = false;                              // bought a map → M opens it, it fills in as you roam
  mapCells: Record<string, number> = {};       // revealed fog cells "cx,cz" → day discovered (coarse terrain)
  mapMarks: Record<string, MapMark> = {};      // discovered landmarks keyed by a stable id

  uid(prefix = 'i') { return prefix + (++this.uidc) + '_' + Math.floor(this.playSeconds); }

  // ---- cartography / fog-of-war map ----
  static MAPCELL = 22; // world units per revealed map cell
  /** Reveal a disc of terrain cells around (x,z) so the map shows that area's layout. */
  revealAround(x: number, z: number, radius: number) {
    const C = GameState.MAPCELL;
    const rc = Math.ceil(radius / C);
    const cx0 = Math.round(x / C), cz0 = Math.round(z / C);
    for (let dz = -rc; dz <= rc; dz++)
      for (let dx = -rc; dx <= rc; dx++) {
        if (dx * dx + dz * dz > rc * rc) continue;
        const k = (cx0 + dx) + ',' + (cz0 + dz);
        if (this.mapCells[k] === undefined) this.mapCells[k] = this.day;
      }
  }
  isRevealed(x: number, z: number): boolean {
    const C = GameState.MAPCELL;
    return this.mapCells[Math.round(x / C) + ',' + Math.round(z / C)] !== undefined;
  }
  /** Record a landmark on the map the first time it's discovered (idempotent by id). */
  revealMark(id: string, mark: MapMark) { if (!this.mapMarks[id]) this.mapMarks[id] = mark; }

  // ---- time of day / calendar ----
  /** True when it's night — drives tougher spawns and shuttered shops. */
  isNight(): boolean { return this.dayTime < 0.23 || this.dayTime > 0.78; }
  get seasonIndex(): number { return Math.floor((this.day - 1) / SEASON_LEN) % 4; }
  get season(): Season { return SEASONS[this.seasonIndex]; }
  get seasonIcon(): string { return ['❀', '☀', '🍂', '❄'][this.seasonIndex]; }
  get yearDay(): number { return ((this.day - 1) % SEASON_LEN) + 1; }

  // ---- factions / reputation with settlements ----
  adjustFaction(name: string, delta: number) {
    this.factions[name] = (this.factions[name] || 0) + delta;
  }
  factionValue(name: string): number { return this.factions[name] || 0; }
  factionStanding(name: string): { value: number; label: string; discount: number } {
    const v = this.factionValue(name);
    let label = 'Neutral';
    for (const [thr, l] of STANDING_TIERS) { if (v >= thr) { label = l; break; } }
    // friendly+ settlements give a price discount, hostile ones a surcharge
    const discount = Math.max(-0.25, Math.min(0.3, v / 200));
    return { value: v, label, discount };
  }

  // Focus pool for spellcasting — derived from level + FOC (not stored) so it can never drift in a save.
  get maxMana() { return maxManaFor(this.level, this.foc); }

  get xpToNext() { return Math.floor(50 * Math.pow(this.level, 1.5)); }
  get attack() {
    const w = this.bag.find((i) => i.uid === this.equip.weapon);
    return this.str + (w ? w.power : 0);
  }
  get defense() {
    const a = this.bag.find((i) => i.uid === this.equip.armor);
    const t = this.bag.find((i) => i.uid === this.equip.trinket);
    return Math.floor(this.vit / 2) + (a ? a.power : 0) + (t ? Math.floor(t.power / 2) : 0);
  }
  // --- AGI-driven combat depth: a build that pours into AGI trades raw HP/damage for
  // landing crits and slipping blows, so attribute allocation actually changes how you fight.
  // Tuned so AGI is a genuine hybrid pick, not a trap stat: vs STR's flat +1 attack (~+2.2 dps)
  // and VIT's +5 HP, one AGI point buys +1.2% crit (at a meatier x2.0 mult) AND +0.8% dodge —
  // a little offense + a little evasion, so a crit/evasion build is competitive with pure STR/VIT. ---
  get critChance() { return Math.min(0.6, 0.03 + this.agi * 0.012); }     // agi5→9% … capped 60%
  get critMult() { return 2.0; }                                         // crits hit for double
  get dodgeChance() { return Math.min(0.35, this.agi * 0.008); }         // agi5→4% … capped 35%

  /** Spend one banked attribute point. VIT also grows max HP; FOC also tops the focus pool toward its
   *  new (larger) max so the gain is felt immediately. Returns true if spent. */
  spendPoint(stat: 'str' | 'agi' | 'vit' | 'foc'): boolean {
    if (this.unspent <= 0) return false;
    this.unspent--;
    this[stat]++;
    if (stat === 'vit') { this.maxHp += 5; this.hp = Math.min(this.maxHp, this.hp + 5); }
    if (stat === 'foc') { this.mana = Math.min(this.maxMana, this.mana + 4); } // the +4 maxMana FOC just bought
    return true;
  }

  /** Predicted magnitude (damage or heal) of a spell at the current level + FOC — for UI display. */
  spellPower(id: 'bolt' | 'mend' | 'nova' | 'chain'): number { return spellMagnitude(id, this.level, this.foc); }

  /** Refund every attribute point spent past the level-1 baseline, returning them to `unspent`.
   *  Base stats are 5/5/5 at L1; each level grants 3 points. So total allotted = (level-1)*3, and the
   *  spent amount is whatever was poured into str/agi/vit beyond their starting 5. VIT's bonus HP is
   *  rebuilt from scratch so a respec can't be farmed for free max-HP. Returns points reclaimed. */
  respec(): number {
    const spentStr = this.str - 5, spentAgi = this.agi - 5, spentVit = this.vit - 5, spentFoc = this.foc - 5;
    const reclaimed = spentStr + spentAgi + spentVit + spentFoc;
    if (reclaimed <= 0) return 0;
    this.str = 5; this.agi = 5; this.vit = 5; this.foc = 5;
    this.unspent += reclaimed;
    // maxHp = 100 base + 10 per level gained (the guaranteed bump) — VIT bonuses are now unallocated.
    this.maxHp = 100 + (this.level - 1) * 10;
    this.hp = Math.min(this.hp, this.maxHp);
    this.mana = Math.min(this.mana, this.maxMana); // FOC reset shrinks the pool back to the level-only max
    return reclaimed;
  }

  addXp(n: number): boolean {
    this.xp += n;
    let leveled = false;
    while (this.xp >= this.xpToNext) {
      this.xp -= this.xpToNext;
      this.level++;
      // Modest guaranteed survivability bump, then 3 points the PLAYER allocates (build agency).
      this.maxHp += 10; this.hp = this.maxHp;
      this.mana = this.maxMana; // a level-up also refills (and grows) the focus pool
      this.unspent += 3;
      leveled = true;
    }
    return leveled;
  }

  addItem(it: Omit<Item, 'uid'>): Item {
    const item: Item = { ...it, uid: this.uid('it') } as Item;
    this.bag.push(item);
    return item;
  }
  removeItem(uid: string) {
    this.bag = this.bag.filter((i) => i.uid !== uid);
    for (const slot of ['weapon', 'armor', 'trinket'] as const)
      if (this.equip[slot] === uid) delete this.equip[slot];
  }

  recordDeed(text: string) {
    this.worldline.push({ t: this.playSeconds, day: this.day, text });
    if (this.worldline.length > 200) this.worldline.shift();
  }

  /** Record a slain creature in the bestiary; returns true the first time a kind is discovered. */
  recordSlain(kind: string, level: number): boolean {
    const e = this.bestiary[kind];
    if (!e) {
      this.bestiary[kind] = { kind, lore: '', kills: 1, firstDay: this.day, maxLevel: level };
      return true;
    }
    e.kills++;
    if (level > e.maxLevel) e.maxLevel = level;
    return false;
  }

  /** Advance any active quest whose objective this kill satisfies. Returns quests that just completed. */
  advanceKill(enemyKind: string): Quest[] {
    const done: Quest[] = [];
    for (const q of this.quests) {
      if (q.status !== 'active') continue;
      if (q.kind === 'cull' || (q.kind === 'bounty' && q.targetKind && q.targetKind.toLowerCase() === enemyKind.toLowerCase())) {
        q.have++;
        if (q.have >= q.need) { q.status = 'done'; done.push(q); }
      }
    }
    return done;
  }

  /** Advance gather quests for a harvested resource. Returns quests that just completed. */
  advanceHarvest(resource: string): Quest[] {
    const done: Quest[] = [];
    for (const q of this.quests) {
      if (q.status !== 'active' || q.kind !== 'gather' || q.resource !== resource) continue;
      q.have++;
      if (q.have >= q.need) { q.status = 'done'; done.push(q); }
    }
    return done;
  }

  meetNPC(seed: string, name: string) {
    if (!this.npcMemory[seed]) this.npcMemory[seed] = { seed, name, metAt: this.playSeconds, rep: 0 };
    return this.npcMemory[seed];
  }

  reputationPhrase(): string {
    const k = this.kills, q = this.quests.filter((x) => x.status === 'turned-in').length;
    if (q > 4) return 'is spoken of as a hero in these lands';
    if (q > 1) return 'has done good deeds nearby';
    if (k > 12) return 'is rumored to be a dangerous killer';
    if (this.worldline.length > 3) return 'is a known wanderer';
    return 'is a stranger here';
  }

  serialize() {
    const o: any = {};
    for (const k of Object.keys(this)) o[k] = (this as any)[k];
    return o;
  }
  static from(data: any): GameState {
    const g = new GameState();
    Object.assign(g, data);
    return g;
  }
}
