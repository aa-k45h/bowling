// The Visuals panel: one switch per effect, a before/after button and the frame rate.
import { EFFECTS, BEFORE, FrameGuard } from './effects.js';
import { $ } from './ui.js';

export class VisualsPanel {
  constructor(saved, apply, save) {
    this.apply = apply;
    this.save = save;
    this.comparing = false;
    this.held = false; // the frame-rate guard is holding motion blur and particles off
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.on = Object.fromEntries(EFFECTS.map((e) => [e.id, saved?.[e.id] ?? (e.on && !(calm && (e.id === 'blur' || e.id === 'particles')))]));
    this.guard = new FrameGuard((fps) => this.#tooSlow(fps));
    $('effects').replaceChildren(...EFFECTS.map((e) => {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.id = `fx-${e.id}`;
      box.checked = this.on[e.id];
      box.addEventListener('change', () => this.set(e.id, box.checked));
      label.append(box, e.name);
      return label;
    }));
    $('compare').addEventListener('click', () => this.compare(!this.comparing));
    $('visualsbtn').addEventListener('click', () => this.open($('visuals').hidden));
    $('visualsclose').addEventListener('click', () => { this.open(false); $('visualsbtn').focus(); });
    addEventListener('keydown', (e) => {
      if (document.body.dataset.screen !== 'play' || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      if (e.code === 'KeyV') this.open($('visuals').hidden);
    });
    this.#update();
  }

  open(show) {
    $('visuals').hidden = !show;
    $('visualsbtn').setAttribute('aria-expanded', show);
    if (!show) this.compare(false);
  }

  set(id, value) {
    this.on[id] = value;
    if (this.held && value && (id === 'blur' || id === 'particles')) {
      this.held = false; // asked for by hand: give it another go
      this.guard.reset();
    }
    this.save({ ...this.on });
    this.compare(false);
  }

  compare(before) {
    this.comparing = before;
    $('compare').setAttribute('aria-pressed', before);
    $('compare').textContent = before ? 'Showing before. Go back' : 'Show before';
    $('visuals').classList.toggle('comparing', before);
    this.#update();
  }

  #tooSlow(fps) {
    if (!this.on.blur && !this.on.particles) return;
    this.held = true;
    $('autooff').textContent = `Motion blur and particles switched off: the frame rate fell to ${fps}.`;
    this.#update();
  }

  #update() {
    const on = this.comparing ? { ...BEFORE } : { ...this.on };
    if (this.held && !this.comparing) on.blur = on.particles = false;
    for (const e of EFFECTS) $(`fx-${e.id}`).checked = this.held && (e.id === 'blur' || e.id === 'particles') ? false : this.on[e.id];
    $('autooff').hidden = !this.held;
    this.apply(on);
  }

  frame(dt) {
    this.guard.frame(dt);
    const text = `${Math.round(this.guard.fps)} fps`;
    if (!$('visuals').hidden && $('fps').textContent !== text) $('fps').textContent = text;
  }
}
