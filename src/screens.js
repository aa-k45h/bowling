// The score screens over every lane. Each lane has one small canvas, shown on both of its
// screens and redrawn only when its score changes or a strike is flashing.
import * as THREE from 'three';
import { SCREENS, PITCH, laneNumber } from './layout.js';
import { scoresheet, currentTotal, position } from './scoring.js';

const W = 384;
const H = 212;
const BODY = '"Barlow Semi Condensed", "Arial Narrow", sans-serif';
const SCRIPT = 'Yellowtail, cursive';

export class Screens {
  constructor(lanes, aniso) {
    this.group = new THREE.Group();
    this.at = new Map(lanes.map((lane) => {
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = Math.min(aniso, 4);
      const pos = [];
      const uv = [];
      for (const s of SCREENS) {
        const [x0, x1, y0, y1] = [lane * PITCH - s.w / 2, lane * PITCH + s.w / 2, s.y - s.h / 2, s.y + s.h / 2];
        pos.push(x0, y0, s.z, x1, y0, s.z, x1, y1, s.z, x0, y0, s.z, x1, y1, s.z, x0, y1, s.z);
        uv.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      this.group.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: texture, toneMapped: false })));
      return [lane, { lane, g: canvas.getContext('2d'), texture, players: null, turn: 0, flash: null }];
    }));
  }

  /** players: [{ name, color, rolls }] or null for a screen with nobody playing. */
  show(lane, players, turn = 0) {
    const s = this.at.get(lane);
    s.players = players;
    s.turn = turn;
    if (!s.flash) this.#draw(s);
  }

  /** Big flashing word, then back to the scores. */
  flash(lane, text, color = '#ff3f97') {
    this.at.get(lane).flash = { text, color, t: 0, drawn: -1 };
  }

  redraw() { for (const s of this.at.values()) this.#draw(s); }

  update(dt, still) {
    for (const s of this.at.values()) {
      const f = s.flash;
      if (!f) continue;
      f.t += dt;
      if (f.t > 2.6) { s.flash = null; this.#draw(s); continue; }
      const step = still ? 0 : Math.floor(f.t * 10);
      if (step !== f.drawn) { f.drawn = step; this.#splash(s, f, step); }
    }
  }

  #splash(s, f, step) {
    const { g } = s;
    g.save();
    g.fillStyle = '#120a33';
    g.fillRect(0, 0, W, H);
    g.translate(W / 2, H / 2);
    for (let i = 0; i < 16; i++) {
      g.fillStyle = (i + step) % 2 ? f.color : '#2a1766';
      g.beginPath();
      g.moveTo(0, 0);
      g.arc(0, 0, W, (i / 16) * Math.PI * 2, ((i + 1) / 16) * Math.PI * 2);
      g.fill();
    }
    g.rotate(-0.08);
    const pop = 1 + 0.12 * Math.max(0, 1 - f.t * 4);
    g.scale(pop, pop);
    let size = 96;
    do g.font = `${size}px ${SCRIPT}`; while (g.measureText(f.text).width > W * 0.86 && (size -= 6) > 30);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 16;
    g.lineJoin = 'round';
    g.strokeStyle = '#120a33';
    g.strokeText(f.text, 0, 4);
    g.fillStyle = '#fff';
    g.fillText(f.text, 0, 4);
    g.restore();
    s.texture.needsUpdate = true;
  }

  #draw(s) {
    const { g } = s;
    g.fillStyle = '#0d0a2b';
    g.fillRect(0, 0, W, H);
    g.fillStyle = s.lane === 0 ? '#ff3f97' : '#1c7f96';
    g.fillRect(0, 0, W, 38);
    g.fillStyle = '#fff';
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.font = `700 27px ${BODY}`;
    g.fillText(`LANE ${laneNumber(s.lane)}`, 14, 20);
    g.textAlign = 'right';
    if (!s.players) {
      g.fillText('OPEN', W - 14, 20);
      g.textAlign = 'center';
      g.fillStyle = '#ff7ab8';
      g.font = `104px ${SCRIPT}`;
      g.fillText('Ten Pin', W / 2, 128);
    } else {
      const pos = position(s.players[s.turn].rolls);
      g.fillText(pos.over ? 'FINAL' : `FRAME ${pos.frame + 1}`, W - 14, 20);
      const rows = s.players.length;
      const h = (H - 44) / rows;
      s.players.forEach((p, i) => {
        const y = 42 + h * i;
        if (i === s.turn && !pos.over) {
          g.fillStyle = '#ffffff1f';
          g.fillRect(0, y, W, h);
          g.fillStyle = p.color;
          g.fillRect(0, y, 7, h);
        }
        const big = Math.min(62, h * 0.86);
        g.textAlign = 'right';
        g.fillStyle = '#ffd35c';
        g.font = `700 ${big}px ${BODY}`;
        g.fillText(currentTotal(p.rolls), W - 14, y + h / 2 + 2);
        g.textAlign = 'left';
        g.fillStyle = '#fff';
        const two = h > 60;
        g.font = `600 ${two ? 34 : Math.min(34, h * 0.7)}px ${BODY}`;
        g.fillText(p.name, 20, y + (two ? h * 0.32 : h / 2), 160);
        const marks = scoresheet(p.rolls).filter((f) => f.marks.length).slice(-4);
        g.fillStyle = '#8ee9f5';
        g.font = `600 ${two ? 28 : 24}px ${BODY}`;
        if (two) g.fillText(marks.map((f) => f.marks.join('')).join('   '), 20, y + h * 0.73, 240);
        else g.fillText(marks.slice(-3).map((f) => f.marks.join('')).join('  '), 186, y + h / 2, 90);
      });
    }
    s.texture.needsUpdate = true;
  }
}
