import { GameState, Item } from '../systems/state';
import { Recipe, canCraft, recipeCost } from '../systems/crafting';
import { SPELLS } from '../systems/spells';

const $ = (id: string) => document.getElementById(id)!;

export interface UICallbacks {
  onSay: (text: string) => void;
  onEquip: (item: Item) => void;
  onUse: (item: Item) => void;
  onDrop: (item: Item) => void;
  onIntent: (text: string) => void;
  onChronicle: () => void;
  onPanelToggle: (open: boolean) => void;
  onSpend: (stat: 'str' | 'agi' | 'vit' | 'foc') => void;
}

export class UI {
  cb: UICallbacks;
  dialogueOpen = false;
  private panels = ['inventory', 'journal', 'bestiary', 'chronicle', 'world', 'crafting', 'intent', 'reading', 'map', 'spellbook'];

  constructor(cb: UICallbacks) {
    this.cb = cb;
    $('reading-close').addEventListener('click', () => { this.closeReading(); this.cb.onPanelToggle(false); });
    $('chronicle-reroll').addEventListener('click', () => this.cb.onChronicle());
    $('say-btn').addEventListener('click', () => this.submitSay());
    $('say-input').addEventListener('keydown', (e: any) => { if (e.key === 'Enter') this.submitSay(); });
    $('intent-input').addEventListener('keydown', (e: any) => {
      if (e.key === 'Enter' && e.target.value.trim()) { this.cb.onIntent(e.target.value.trim()); e.target.value = ''; }
    });
  }

  anyPanelOpen() {
    return this.dialogueOpen || this.panels.some((p) => !$(p).classList.contains('hidden'));
  }

  toast(text: string, kind: '' | 'good' | 'bad' = '') {
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.textContent = text;
    $('toast-wrap').appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .5s'; }, 3200);
    setTimeout(() => el.remove(), 3800);
  }

  setWeather(label: string) { const el = document.getElementById('weather'); if (el) el.textContent = label; }

  setTestMode(on: boolean) {
    const el = document.getElementById('testmode');
    if (el) el.classList.toggle('hidden', !on);
    if (!on) { const a = document.getElementById('cavearrow'); if (a) a.classList.add('hidden'); }
  }

  // Super-mode homing arrow toward the nearest cave/dungeon. angleDeg is the on-screen
  // bearing (0 = up/forward); pass null to hide it (no caves loaded yet).
  setCaveArrow(angleDeg: number | null, dist: number) {
    const el = document.getElementById('cavearrow');
    if (!el) return;
    if (angleDeg == null) { el.classList.add('hidden'); return; }
    el.classList.remove('hidden');
    const svg = el.querySelector('svg') as SVGElement | null;
    if (svg) svg.style.transform = `rotate(${angleDeg}deg)`;
    const lbl = document.getElementById('cavearrow-label');
    if (lbl) lbl.textContent = `nearest cave · ${Math.round(dist)}u`;
  }

  prompt(text: string | null) {
    const el = $('prompt');
    if (!text) { el.classList.add('hidden'); return; }
    el.innerHTML = text;
    el.classList.remove('hidden');
  }

  updateHUD(s: GameState, place: string) {
    ($('hp-fill') as HTMLElement).style.transform = `scaleX(${Math.max(0, s.hp / s.maxHp)})`;
    $('hp-label').textContent = `${Math.max(0, Math.ceil(s.hp))}/${s.maxHp}`;
    ($('stam-fill') as HTMLElement).style.transform = `scaleX(${Math.max(0, s.stamina / s.maxStamina)})`;
    ($('xp-fill') as HTMLElement).style.transform = `scaleX(${s.xp / s.xpToNext})`;
    $('xp-label').textContent = `Lv ${s.level}`;
    $('gold').textContent = `⦿ ${s.gold}`;
    $('place').textContent = place;
    const hh = Math.floor(s.dayTime * 24).toString().padStart(2, '0');
    const mm = Math.floor((s.dayTime * 24 % 1) * 60).toString().padStart(2, '0');
    const icon = s.dayTime > 0.25 && s.dayTime < 0.75 ? '☀' : '☾';
    $('clock').textContent = `${icon} Day ${s.day} · ${hh}:${mm} · ${s.seasonIcon} ${s.season}`;
    // quest tracker = first active quest
    const q = s.quests.find((x) => x.status === 'active');
    $('quest-tracker').innerHTML = q
      ? `<div class="qt-title">⚑ ${q.title}</div><div class="qt-obj">${q.objective} ${q.need > 1 ? `(${q.have}/${q.need})` : ''}</div>`
      : '';
  }

  // --- Dialogue ---
  openDialogue(name: string, role: string) {
    this.dialogueOpen = true;
    $('npc-name').textContent = name;
    $('npc-role').textContent = role;
    $('npc-line').textContent = '';
    $('dialogue-actions').innerHTML = '';
    $('dialogue').classList.remove('hidden');
    this.cb.onPanelToggle(true);
  }
  setLine(text: string, thinking = false) {
    const el = $('npc-line');
    el.textContent = text;
    el.className = 'npc-line' + (thinking ? ' thinking' : '');
  }
  setActions(actions: { label: string; fn: () => void }[]) {
    const wrap = $('dialogue-actions');
    wrap.innerHTML = '';
    for (const a of actions) {
      const b = document.createElement('button');
      b.textContent = a.label;
      b.addEventListener('click', a.fn);
      wrap.appendChild(b);
    }
  }
  closeDialogue() {
    this.dialogueOpen = false;
    $('dialogue').classList.add('hidden');
    this.cb.onPanelToggle(false);
  }
  private submitSay() {
    const inp = $('say-input') as HTMLInputElement;
    const v = inp.value.trim();
    if (!v) return;
    inp.value = '';
    this.cb.onSay(v);
  }

  // --- Inventory ---
  toggleInventory(s: GameState) { this.togglePanel('inventory', () => this.renderInventory(s)); }
  renderInventory(s: GameState) {
    const stats = $('stats-block');
    const crit = Math.round(s.critChance * 100), dodge = Math.round(s.dodgeChance * 100);
    // STR / AGI / VIT rows get a [+] button while points are banked, so allocation lives right beside the stat.
    const attrRow = (key: 'str' | 'agi' | 'vit' | 'foc', label: string, val: number) =>
      `<div class="stat"><span>${label}</span><b>${val}${s.unspent > 0 ? ` <button class="spend" data-stat="${key}">+</button>` : ''}</b></div>`;
    stats.innerHTML = [
      `<div class="stat"><span>Name</span><b>${s.name}</b></div>`,
      `<div class="stat"><span>Level</span><b>${s.level}</b></div>`,
      `<div class="stat"><span>HP</span><b>${Math.ceil(s.hp)}/${s.maxHp}</b></div>`,
      `<div class="stat"><span>Focus</span><b>${Math.ceil(s.mana)}/${s.maxMana}</b></div>`,
      `<div class="stat"><span>Attack</span><b>${s.attack}</b></div>`,
      `<div class="stat"><span>Defense</span><b>${s.defense}</b></div>`,
      `<div class="stat"><span>Gold</span><b>${s.gold}</b></div>`,
      attrRow('str', 'STR', s.str),
      attrRow('agi', 'AGI', s.agi),
      attrRow('vit', 'VIT', s.vit),
      attrRow('foc', 'FOC', s.foc),
      `<div class="stat"><span>Crit</span><b>${crit}%</b></div>`,
      `<div class="stat"><span>Dodge</span><b>${dodge}%</b></div>`,
      `<div class="stat"><span>Spell pow.</span><b>${s.spellPower('bolt')}</b></div>`,
      `<div class="stat"><span>Kills</span><b>${s.kills}</b></div>`,
    ].join('') + (s.unspent > 0
      ? `<div class="points-note">★ ${s.unspent} attribute point${s.unspent > 1 ? 's' : ''} to spend — STR raises damage, AGI raises crit & dodge, VIT raises HP & defense, FOC raises spell power, focus pool & regen.</div>`
      : '');
    stats.querySelectorAll('button.spend').forEach((b) => b.addEventListener('click', () => {
      this.cb.onSpend((b as HTMLElement).dataset.stat as 'str' | 'agi' | 'vit' | 'foc');
      this.renderInventory(s);
    }));
    $('bag-count').textContent = `(${s.bag.length})`;
    const grid = $('bag-grid');
    grid.innerHTML = '';
    if (!s.bag.length) grid.innerHTML = '<p style="opacity:.6">Your bag is empty. Slay something.</p>';
    for (const it of s.bag) {
      const equipped = Object.values(s.equip).includes(it.uid);
      const div = document.createElement('div');
      div.className = 'item' + (equipped ? ' equipped' : '');
      const meta = it.type === 'material'
        ? `material${it.quest ? ' · quest item' : ' · ⦿' + it.value}`
        : `${it.type} · +${it.power} ${it.type === 'potion' ? 'heal' : 'pwr'} · ⦿${it.value}${equipped ? ' · <b>equipped</b>' : ''}`;
      div.innerHTML = `<div class="iname tier-${it.tier}">${it.name}</div>
        <div class="imeta">${meta}</div>
        <div class="iflavor">${it.flavor}</div>`;
      div.addEventListener('click', () => {
        if (it.type === 'potion') this.cb.onUse(it);
        else this.cb.onEquip(it);
        this.renderInventory(s);
      });
      div.addEventListener('contextmenu', (e) => { e.preventDefault(); this.cb.onDrop(it); this.renderInventory(s); });
      grid.appendChild(div);
    }
  }

  // --- Journal ---
  toggleJournal(s: GameState) { this.togglePanel('journal', () => this.renderJournal(s)); }
  renderJournal(s: GameState) {
    const ql = $('quest-list');
    const active = s.quests.filter((q) => q.status !== 'turned-in');
    ql.innerHTML = active.length ? '' : '<p style="opacity:.6">No quests yet. Talk to townsfolk.</p>';
    for (const q of active) {
      const div = document.createElement('div');
      div.className = 'q' + (q.status === 'done' ? ' done' : '');
      div.innerHTML = `<div class="qt">${q.status === 'done' ? '✓ ' : '⚑ '}${q.title}</div>
        <div class="qs">${q.summary}</div>
        <div class="qs">Objective: ${q.objective} ${q.need > 1 ? `(${q.have}/${q.need})` : ''} · ⦿${q.rewardGold} · ${q.rewardXp}xp${q.status === 'done' ? ' — return to ' + q.giver : ''}</div>`;
      ql.appendChild(div);
    }
    const wl = $('worldline-list');
    wl.innerHTML = '';
    const deeds = s.worldline.slice().reverse().slice(0, 40);
    if (!deeds.length) wl.innerHTML = '<p style="opacity:.6">Your story is unwritten.</p>';
    for (const d of deeds) {
      const div = document.createElement('div');
      div.className = 'w';
      div.innerHTML = `<span class="wt">Day ${d.day} —</span> ${d.text}`;
      wl.appendChild(div);
    }
  }

  // --- Bestiary ---
  toggleBestiary(s: GameState) { this.togglePanel('bestiary', () => this.renderBestiary(s)); }
  renderBestiary(s: GameState) {
    const entries = Object.values(s.bestiary).sort((a, b) => b.kills - a.kills);
    $('bestiary-count').textContent = `(${entries.length} known)`;
    const list = $('bestiary-list');
    list.innerHTML = '';
    if (!entries.length) { list.innerHTML = '<p style="opacity:.6">No creatures recorded. The wilds are full of things to name.</p>'; return; }
    for (const e of entries) {
      const div = document.createElement('div');
      div.className = 'beast';
      div.innerHTML = `<div class="bt">${e.kind}</div>
        <div class="bmeta">slain ×${e.kills} · up to lv ${e.maxLevel} · first felled Day ${e.firstDay}</div>
        <div class="blore">${e.lore || '<em class="thinking">the storyteller pens its legend…</em>'}</div>`;
      list.appendChild(div);
    }
  }

  // --- Chronicle ---
  toggleChronicle(s: GameState) {
    const wasHidden = $('chronicle').classList.contains('hidden');
    this.togglePanel('chronicle', () => {
      $('chronicle-count').textContent = `(${s.worldline.length} deeds)`;
    });
    // Opening (now visible) triggers a fresh saga.
    if (wasHidden && !$('chronicle').classList.contains('hidden')) this.cb.onChronicle();
  }
  setChronicle(text: string, thinking = false) {
    const el = $('chronicle-text');
    el.textContent = text;
    el.className = 'chronicle-text' + (thinking ? ' thinking' : '');
  }

  // --- World Codex ---
  toggleWorld(bible: any) { this.togglePanel('world', () => this.renderWorld(bible)); }
  renderWorld(b: any) {
    const era = $('world-era');
    const body = $('world-body');
    if (!b) {
      era.textContent = '';
      body.innerHTML = '<p class="thinking">The loremaster is still drawing up the map of this world…</p>';
      return;
    }
    era.textContent = b.era ? `· ${b.era}` : '';
    const regions = (b.regions || []).map((r: any) => `<div class="w-item"><b>${r.name}</b> — ${r.trait}</div>`).join('');
    const factions = (b.factions || []).map((f: any) => `<div class="w-item"><b>${f.name}</b> — “${f.creed}”</div>`).join('');
    body.innerHTML = `
      <div class="w-sec"><div class="w-h">Realm</div><div class="w-realm">${b.realm || 'an unnamed land'}</div></div>
      <div class="w-sec"><div class="w-h">Founding myth</div><p>${b.myth || ''}</p></div>
      <div class="w-sec"><div class="w-h">The looming threat</div><p>${b.threat || ''}</p></div>
      <div class="w-sec"><div class="w-h">Sworn by</div><p>${b.deity || ''}</p></div>
      <div class="w-sec"><div class="w-h">Regions</div>${regions || '<p>uncharted</p>'}</div>
      <div class="w-sec"><div class="w-h">Factions</div>${factions || '<p>none yet known</p>'}</div>`;
  }

  // --- Spellbook (P) ---
  toggleSpellbook(s: GameState, grimoire: Record<string, { name: string; flavor: string }>) {
    this.togglePanel('spellbook', () => this.renderSpellbook(s, grimoire));
  }
  renderSpellbook(s: GameState, grimoire: Record<string, { name: string; flavor: string }>) {
    const body = $('spellbook-body');
    body.innerHTML = SPELLS.map((sp) => {
      const known = s.level >= sp.minLevel;
      const name = grimoire[sp.id]?.name || sp.defaultName;
      const flavor = grimoire[sp.id]?.flavor || sp.blurb;
      const pow = s.spellPower(sp.id);
      const powLabel = sp.offensive ? `${pow} dmg` : `+${pow} HP`;
      const meta = known
        ? `<span class="sp-cost">⟁ ${sp.manaCost} focus · ${sp.cooldown}s · ${powLabel}</span>`
        : `<span class="sp-lock">🔒 unlocks at level ${sp.minLevel}</span>`;
      return `<div class="sp-row${known ? '' : ' locked'}">
        <div class="sp-key">${sp.slot}</div>
        <div class="sp-main">
          <div class="sp-name">${sp.icon} ${name} ${meta}</div>
          <div class="sp-flavor">${known ? flavor : sp.blurb}</div>
        </div></div>`;
    }).join('');
  }

  // Refresh the on-screen mana bar + hotbar (called every frame from updateHUD).
  updateSpellBar(s: GameState, cooldowns: Record<string, number>, grimoire: Record<string, { name: string; flavor: string }>) {
    const mfill = document.getElementById('mana-fill');
    if (mfill) (mfill as HTMLElement).style.transform = `scaleX(${Math.max(0, s.mana / s.maxMana)})`;
    const bar = document.getElementById('spellbar');
    if (!bar) return;
    let html = '';
    for (const sp of SPELLS) {
      const known = s.level >= sp.minLevel;
      const cd = cooldowns[sp.id] || 0;
      const cdPct = known && cd > 0 ? Math.min(1, cd / sp.cooldown) : 0;
      const ready = known && cd <= 0 && s.mana >= sp.manaCost;
      const cls = !known ? 'locked' : (ready ? 'ready' : 'wait');
      const label = known ? `${grimoire[sp.id]?.name || sp.defaultName}` : `Lv ${sp.minLevel}`;
      html += `<div class="slot ${cls}" title="${label}">
        <div class="slot-cd" style="height:${cdPct * 100}%"></div>
        <div class="slot-key">${sp.slot}</div>
        <div class="slot-icon">${known ? sp.icon : '🔒'}</div></div>`;
    }
    bar.innerHTML = html;
  }

  // --- Crafting ---
  toggleCrafting(s: GameState, recipes: Recipe[], onCraft: (r: Recipe) => void, forceRender = false) {
    const render = () => {
      const list = $('crafting-list');
      list.innerHTML = '';
      for (const r of recipes) {
        const ok = canCraft(s, r);
        const div = document.createElement('div');
        div.className = 'recipe' + (ok ? '' : ' locked');
        div.innerHTML = `<div class="rt">${r.name}</div>
          <div class="rs">${r.desc}</div>
          <div class="rcost">${recipeCost(s, r)}</div>`;
        const btn = document.createElement('button');
        btn.textContent = ok ? 'Craft' : 'Need materials';
        btn.disabled = !ok;
        btn.addEventListener('click', () => onCraft(r));
        div.appendChild(btn);
        list.appendChild(div);
      }
    };
    if (forceRender) { render(); return; }
    this.togglePanel('crafting', render);
  }

  // --- Lore reading ---
  openReading(topic: string, text: string, thinking = false) {
    $('reading-topic').textContent = topic;
    const el = $('reading-text');
    el.textContent = text;
    el.className = 'reading-text' + (thinking ? ' thinking' : '');
    $('reading').classList.remove('hidden');
    this.cb.onPanelToggle(true);
  }
  setReading(text: string) { const el = $('reading-text'); el.textContent = text; el.className = 'reading-text'; }
  closeReading() { $('reading').classList.add('hidden'); }

  // --- Map ---
  toggleMap(onOpen?: () => void) { this.togglePanel('map', onOpen); }
  /** Force the map open (used from a village mapboard even if a dialogue is up). */
  openMap() {
    for (const p of this.panels) $(p).classList.add('hidden');
    if (this.dialogueOpen) this.closeDialogue();
    $('map').classList.remove('hidden');
    this.cb.onPanelToggle(true);
  }

  // --- Intent ---
  toggleIntent() { this.togglePanel('intent', () => { setTimeout(() => ($('intent-input') as HTMLElement).focus(), 30); }); }
  setIntentOut(text: string, thinking = false) {
    const el = $('intent-out');
    el.textContent = text;
    el.className = 'intent-out' + (thinking ? ' thinking' : '');
  }

  private togglePanel(id: string, onOpen?: () => void) {
    const el = $(id);
    const willOpen = el.classList.contains('hidden');
    // close others
    for (const p of this.panels) $(p).classList.add('hidden');
    if (this.dialogueOpen) this.closeDialogue();
    if (willOpen) { el.classList.remove('hidden'); onOpen?.(); this.cb.onPanelToggle(true); }
    else this.cb.onPanelToggle(false);
  }

  closeAll() {
    for (const p of this.panels) $(p).classList.add('hidden');
    if (this.dialogueOpen) this.closeDialogue();
    this.cb.onPanelToggle(false);
  }
}
