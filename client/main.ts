import { Game } from './game';
import { GameState } from './systems/state';
import * as save from './save';
import * as AI from './ai/client';

const $ = (id: string) => document.getElementById(id)!;
const canvas = $('game') as HTMLCanvasElement;

let game: Game | null = null;

async function boot() {
  // health check → enable play
  const status = $('ai-status');
  const playBtn = $('play-btn') as HTMLButtonElement;
  const contBtn = $('continue-btn') as HTMLButtonElement;

  if (save.hasSave()) contBtn.style.display = 'inline-block';

  AI.checkHealth().then(({ ai, models }) => {
    if (ai) status.innerHTML = `✦ The storyteller is awake <small>(${models.join(', ')})</small>`;
    else status.innerHTML = '⚠ <b>AI storyteller offline.</b> The world stays fully playable on its deterministic fallback teller, but the headline feature — <b>infinite content written live by a local LLM</b> — needs <b>Ollama + the Worldline broker</b> running on your own machine. See the <a href="https://github.com/fernforge/worldline#run-the-full-ai-version" target="_blank" rel="noopener">README</a> to run the full version.';
    playBtn.disabled = false;
    playBtn.textContent = 'Enter the world';
  });
  // don't hard-block on health; allow play after a moment regardless
  setTimeout(() => { playBtn.disabled = false; }, 6000);

  playBtn.addEventListener('click', () => startGame(freshState()));
  contBtn.addEventListener('click', () => {
    const data = save.load();
    startGame(data ? GameState.from(data) : freshState());
  });
}

function freshState(): GameState {
  const s = new GameState();
  s.seed = 'worldline-' + Math.floor(Math.random() * 1e6);
  // starting kit
  const sword = s.addItem({ seed: 'start-sword', name: 'Wayfarer Blade', type: 'weapon', tier: 'common', power: 4, value: 10, flavor: 'A plain but trusty sword, nicked from many roads.' });
  const tunic = s.addItem({ seed: 'start-armor', name: 'Travelworn Tunic', type: 'armor', tier: 'common', power: 2, value: 6, flavor: 'It has kept out more rain than blades.' });
  const potion = s.addItem({ seed: 'start-potion', name: 'Red Draught', type: 'potion', tier: 'common', power: 40, value: 12, flavor: 'Tastes of iron and cherries.' });
  s.equip.weapon = sword.uid; s.equip.armor = tunic.uid;
  s.recordDeed('set out into an unwritten world');
  return s;
}

function startGame(state: GameState) {
  $('title').classList.add('hidden');
  $('hud').classList.remove('hidden');
  game = new Game(canvas, state, { testMode: testModeRequested() });
  (window as any).game = game;
  game.start();
  setTimeout(() => game!.input.relock(), 200);
}

function testModeRequested(): boolean {
  // Easily disableable: off unless the title checkbox is ticked or the URL has ?test=1.
  const checked = (document.getElementById('testmode-check') as HTMLInputElement | null)?.checked ?? false;
  const param = /[?&]test=1\b/.test(location.search);
  return checked || param;
}

boot();
