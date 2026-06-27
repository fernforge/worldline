// Persistence: the whole game state (player, worldline, generated entities) as a JSON save.
// Uses localStorage for simplicity + reliability; the save IS your worldline.

const KEY = 'worldline.save.v1';

export function hasSave(): boolean {
  return !!localStorage.getItem(KEY);
}

export function save(state: any) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (e) {
    console.warn('save failed', e);
  }
}

export function load(): any | null {
  try {
    const s = localStorage.getItem(KEY);
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}

export function wipe() {
  localStorage.removeItem(KEY);
}
