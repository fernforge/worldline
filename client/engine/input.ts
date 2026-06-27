// Keyboard + pointer-lock mouse look. Disabled while a UI panel grabs focus.

/** True when focus is in an editable field, so game hotkeys must yield to typing. */
function isTyping(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable;
}

export class Input {
  keys = new Set<string>();
  mouseDX = 0; mouseDY = 0;
  locked = false;
  enabled = true;
  private canvas: HTMLElement;
  onAttack?: () => void;
  onKey?: (k: string) => void; // single-press actions

  constructor(canvas: HTMLElement) {
    this.canvas = canvas;
    addEventListener('keydown', (e) => {
      // While typing in a text field, let the field have its keys so hotkeys like "i"/"t" don't
      // hijack typing. Escape is the one exception: blur the field and let it close the panel.
      if (isTyping()) {
        if (e.code === 'Escape') { (document.activeElement as HTMLElement)?.blur(); this.onKey?.('Escape'); }
        return;
      }
      if (!this.enabled && e.code !== 'Escape') return;
      const k = e.code;
      if (!this.keys.has(k)) this.onKey?.(k);
      this.keys.add(k);
      if (['Space', 'KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(k)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    canvas.addEventListener('click', () => { if (this.enabled && !this.locked) canvas.requestPointerLock?.(); });
    document.addEventListener('pointerlockchange', () => { this.locked = document.pointerLockElement === canvas; });
    addEventListener('mousemove', (e) => {
      if (this.locked && this.enabled) { this.mouseDX += e.movementX; this.mouseDY += e.movementY; }
    });
    addEventListener('mousedown', (e) => { if (this.locked && this.enabled && e.button === 0) this.onAttack?.(); });
  }

  down(k: string) { return this.keys.has(k); }
  consumeMouse() { const d = { x: this.mouseDX, y: this.mouseDY }; this.mouseDX = 0; this.mouseDY = 0; return d; }
  unlock() { document.exitPointerLock?.(); }
  relock() { if (this.enabled) this.canvas.requestPointerLock?.(); }
}
