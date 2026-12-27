// Everything that is not bowling lives here: sound, music, rules, visual effects, restart and quit.
import { $ } from './ui.js';

export class Menu {
  constructor(sound, { save, restart, quit, opened, visualsClosed }) {
    this.view = null;
    this.on = { opened, visualsClosed };
    $('menubtn').addEventListener('click', () => (this.open ? this.close() : this.show('main')));
    for (const b of document.querySelectorAll('[data-view]')) b.addEventListener('click', () => this.show(b.dataset.view));
    for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => this.close());
    $('shade').addEventListener('click', () => this.close());
    const bind = (id, get, set, key) => {
      const box = $(id);
      box.checked = get();
      box.addEventListener('change', () => { sound.unlock(); set(!box.checked); save({ [key]: !box.checked }); });
    };
    bind('soundon', () => !sound.muted, (off) => sound.setMuted(off), 'muted');
    bind('musicon', () => !sound.musicOff, (off) => sound.setMusicOff(off), 'musicOff');
    $('restart').addEventListener('click', () => { this.close(); restart(); });
    $('quit').addEventListener('click', () => { this.close(); quit(); });
    addEventListener('keydown', (e) => { if (e.code === 'Escape' && this.open) { e.stopImmediatePropagation(); this.close(); } }, true);
  }

  get open() { return this.view !== null; }

  show(view) {
    if (!this.open) this.on.opened();
    if (this.view === 'visuals' && view !== 'visuals') this.on.visualsClosed();
    this.view = view;
    $('menu').hidden = false;
    $('shade').hidden = view === 'visuals'; // leave the alley in plain sight while comparing
    $('menu').dataset.view = view;
    for (const s of $('menu').children) s.hidden = s.id !== `menu-${view}`;
    $('menubtn').setAttribute('aria-expanded', true);
    $(`menu-${view}`).querySelector('button').focus({ preventScroll: true });
  }

  close() {
    if (this.view === 'visuals') this.on.visualsClosed();
    this.view = null;
    $('menu').hidden = $('shade').hidden = true;
    $('menubtn').setAttribute('aria-expanded', false);
    $('menubtn').blur();
  }
}
