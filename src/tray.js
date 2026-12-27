// The ball tray beside our lane. Its balls never stop going round; tap one to swap it for yours.
import * as THREE from 'three';
import { BALL_R } from './physics.js';
import { BALLS } from './balls.js';

const STRAIGHT = 0.62; // half the length between the round ends, as built in Blender
const TURN = 0.155;
const RIDE = 0.395 + BALL_R;
const LOOP = 4 * STRAIGHT + 2 * Math.PI * TURN;
const SPEED = 0.17;
const FLIGHT = 0.42;

/** Point on the belt a distance s along it, in the tray's own space (long side along x). */
function onBelt(s, out) {
  s = ((s % LOOP) + LOOP) % LOOP;
  const arc = Math.PI * TURN;
  if (s < 2 * STRAIGHT) return out.set(STRAIGHT - s, RIDE, TURN);
  s -= 2 * STRAIGHT;
  if (s < arc) { const a = s / TURN; return out.set(-STRAIGHT - Math.sin(a) * TURN, RIDE, Math.cos(a) * TURN); }
  s -= arc;
  if (s < 2 * STRAIGHT) return out.set(-STRAIGHT + s, RIDE, -TURN);
  const a = (s - 2 * STRAIGHT) / TURN;
  return out.set(STRAIGHT + Math.sin(a) * TURN, RIDE, -Math.cos(a) * TURN);
}

export class Tray {
  /** @param makeBall returns a new ball mesh in a given colour */
  constructor(model, makeBall) {
    this.group = new THREE.Group();
    this.group.add(model);
    this.group.rotation.y = Math.PI / 2;
    this.balls = BALLS.map((b) => { const m = makeBall(b.color); this.group.add(m); return m; });
    this.slots = BALLS.map((_, i) => i);
    this.inHand = null;
    this.flights = [];
    this.s = 0;
    this.axis = new THREE.Vector3();
    this.was = new THREE.Vector3();
    this.to = new THREE.Vector3();
  }

  /** Puts ball i in the bowler's hand with no ceremony, at the start of a turn. */
  give(i) {
    this.flights = [];
    if (this.inHand !== null && this.inHand !== i) this.slots[this.slots.indexOf(null)] = this.inHand;
    const k = this.slots.indexOf(i);
    if (k >= 0) this.slots[k] = null;
    this.inHand = i;
  }

  /** Ball j jumps to the hand and the one you had takes its place. `hand` is a world position. */
  swap(j, hand, done) {
    const old = this.inHand;
    const k = this.slots.indexOf(j);
    if (k < 0) return false;
    this.group.updateMatrixWorld();
    const at = this.group.worldToLocal(hand.clone());
    this.slots[k] = old;
    this.inHand = j;
    this.flights = [
      { ball: j, t: 0, from: this.balls[j].position.clone(), to: at, done },
      { ball: old, t: 0, from: at, slot: k },
    ];
    this.balls[old].visible = true;
    return true;
  }

  get busy() { return this.flights.length > 0; }

  update(dt, still) {
    if (!still) this.s += SPEED * dt;
    const gap = LOOP / BALLS.length;
    this.balls.forEach((m, i) => {
      const k = this.slots.indexOf(i);
      const f = this.flights.find((q) => q.ball === i);
      m.visible = k >= 0 || !!f;
      if (!m.visible) return;
      this.was.copy(m.position);
      if (f) {
        f.t = Math.min(1, f.t + dt / FLIGHT);
        const to = f.slot !== undefined ? onBelt(this.s + f.slot * gap, this.to) : f.to;
        const e = f.t * f.t * (3 - 2 * f.t);
        m.position.lerpVectors(f.from, to, e);
        m.position.y += Math.sin(Math.PI * e) * 0.38;
      } else {
        onBelt(this.s + k * gap, m.position);
        // Rolls as it rides, at the speed it is really moving.
        this.axis.set(m.position.z - this.was.z, 0, -(m.position.x - this.was.x));
        const d = this.axis.length();
        if (d > 1e-5 && d < 0.1) m.rotateOnWorldAxis(this.axis.normalize(), d / BALL_R);
      }
    });
    for (const f of this.flights.filter((q) => q.t >= 1)) f.done?.();
    this.flights = this.flights.filter((q) => q.t < 1);
  }

  /** World position of every ball on the belt: [ball index, position]. */
  spots() {
    return this.slots.flatMap((i) => (i === null ? [] : [[i, this.balls[i].getWorldPosition(new THREE.Vector3())]]));
  }
}
