// The other lanes: two players on each, taking turns. Throws are replays of real ones
// (assets/throws.json), scores follow the real rules, and nothing here can affect our own lane.
import * as THREE from 'three';
import { OTHERS, PITCH } from './layout.js';
import { SPOTS, BALL_R, CYCLE_END, SWAP_AT, machineAt } from './physics.js';
import { BALLS } from './balls.js';
import { position, callFor, currentTotal } from './scoring.js';

const NAMES = ['Mia', 'Theo', 'Lou', 'Kai', 'Ines', 'Sam', 'Zoe', 'Max', 'Ada', 'Leo', 'Ivy', 'Rex', 'Nia', 'Gus', 'Bea', 'Otis'];
const RUN = 1.6; // the ball rolls in from this far behind the foul line
const pick = (list) => list[Math.floor(Math.random() * list.length)];

export class Throws {
  constructor(json) {
    const raw = Uint8Array.from(atob(json.data), (c) => c.charCodeAt(0));
    this.data = new Int16Array(raw.buffer);
    this.rate = json.rate;
    this.clips = json.clips;
  }

  /** Ball position at time t, or null once it is out of sight. */
  ball(th, t, out) {
    const f = t * this.rate;
    const i = Math.floor(f);
    if (i + 1 >= th.path[1]) return null;
    const a = th.path[0] + i * 3;
    const k = f - i;
    const d = this.data;
    return out.set(d[a] + (d[a + 3] - d[a]) * k, d[a + 1] + (d[a + 4] - d[a + 1]) * k, d[a + 2] + (d[a + 5] - d[a + 2]) * k).multiplyScalar(0.001);
  }

  /** Pose of the m-th pin that moved, at time t. */
  pin(th, m, t, pos, quat, q2) {
    const f = Math.max(0, Math.min(t * this.rate - th.start, th.pins[1] - 1.001));
    const i = Math.floor(f);
    const k = f - i;
    const d = this.data;
    const a = th.pins[0] + (i * th.moved.length + m) * 7;
    const b = a + th.moved.length * 7;
    pos.set(d[a] + (d[b] - d[a]) * k, d[a + 1] + (d[b + 1] - d[a + 1]) * k, d[a + 2] + (d[b + 2] - d[a + 2]) * k).multiplyScalar(0.001);
    quat.set(d[a + 3], d[a + 4], d[a + 5], d[a + 6]).normalize();
    quat.slerp(q2.set(d[b + 3], d[b + 4], d[b + 5], d[b + 6]).normalize(), k);
  }

  length(th) { return th.frames / this.rate; }
}

export class Neighbours {
  /**
   * @param throws a Throws
   * @param meshes { pins: InstancedMesh[], balls, sweeps: InstancedMesh[] }
   * @param on { hit(lane, strength), score(lane, text, team), change(lane, team) }
   */
  constructor(throws, meshes, on) {
    Object.assign(this, { throws, meshes, on });
    this.m = new THREE.Matrix4();
    this.p = new THREE.Vector3();
    this.q = new THREE.Quaternion();
    this.q2 = new THREE.Quaternion();
    this.one = new THREE.Vector3(1, 1, 1);
    this.zero = new THREE.Matrix4().makeScale(0, 0, 0);
    this.up = new THREE.Quaternion();
    this.time = 0;
    this.lanes = OTHERS.map((lane, i) => {
      const l = { i, lane, x: lane * PITCH, seed: i * 1.7, rest: [] };
      this.#newGame(l, true);
      // Everyone is somewhere different in their game when you walk in.
      l.phase = 'wait';
      l.t = -((i * 5) % OTHERS.length) * 1.5;
      this.#rack(l);
      return l;
    });
    for (const m of meshes.sweeps) for (let i = 0; i < OTHERS.length; i++) m.setMatrixAt(i, this.zero);
  }

  #newGame(l, warm) {
    l.team = [0, 1].map((k) => ({ name: NAMES[(l.i * 2 + k) % NAMES.length], color: k ? '#25d5e8' : '#ff5fa8', rolls: [], ball: Math.floor(Math.random() * BALLS.length) }));
    l.turn = 0;
    if (warm) {
      const frames = 1 + ((l.i * 3) % 7);
      for (const p of l.team) for (let f = 0; f < frames; f++) {
        const c = pick(this.throws.clips);
        p.rolls.push(10 - c[0].left.length);
        if (c[1]) p.rolls.push(c[0].left.length - c[1].left.length);
      }
    }
    this.#choose(l);
  }

  #choose(l) {
    l.clip = pick(this.throws.clips);
    l.n = 0;
  }

  get list() { return this.lanes; }

  #rack(l) {
    l.rest = SPOTS.map(([x, z]) => ({ x, z, up: true }));
    for (let k = 0; k < 10; k++) this.#pin(l, k, this.p.set(l.x + SPOTS[k][0], 0, SPOTS[k][1]), this.up);
  }

  #pin(l, k, pos, quat) {
    this.m.compose(pos, quat, this.one);
    for (const mesh of this.meshes.pins) mesh.setMatrixAt(l.i * 10 + k, this.m);
    this.pinsMoved = true;
  }

  #hidePin(l, k) {
    for (const mesh of this.meshes.pins) mesh.setMatrixAt(l.i * 10 + k, this.zero);
    this.pinsMoved = true;
  }

  #ball(l, pos) {
    this.m.makeRotationX(-this.time * (l.phase === 'wait' ? 0 : 40)).setPosition(pos);
    this.meshes.balls.setMatrixAt(l.i, pos.y < -5 ? this.zero : this.m);
  }

  #finishThrow(l) {
    const p = l.team[l.turn];
    const th = l.clip[l.n];
    const was = position(p.rolls);
    p.rolls.push(was.standing - th.left.length);
    const text = callFor(p.rolls, th.left, th.gutter);
    const to = position(p.rolls);
    l.turnOver = to.over || to.frame !== was.frame;
    l.fresh = l.turnOver || th.left.length === 0;
    l.happy = th.left.length === 0;
    this.on.score(l, text);
    l.phase = 'machine';
    l.t = 0;
    l.swapped = false;
  }

  #next(l) {
    if (l.team.every((p) => position(p.rolls).over)) {
      this.#newGame(l, false);
      l.phase = 'wait';
      l.t = -4 - Math.random() * 5;
    } else {
      if (l.turnOver) l.turn = 1 - l.turn;
      if (l.fresh) this.#choose(l);
      else l.n = 1;
      l.phase = 'wait';
      l.t = l.turnOver ? -0.6 - Math.random() * 2.5 : -0.4;
    }
    this.on.change(l);
  }

  update(dt) {
    this.time += dt;
    const { throws } = this;
    for (const l of this.lanes) {
      l.t += dt;
      const th = l.clip[l.n];
      let done = false;

      if (l.phase === 'wait' && l.t >= 0) { l.phase = 'approach'; l.t = 0; }
      if (l.phase === 'wait') this.#ball(l, this.p.set(0, -9, 0));
      else if (l.phase === 'approach') {
        // Rolls up to the line at the speed the recording starts with.
        const d = throws.data;
        const a = th.path[0];
        const speed = ((d[a + 2] - d[a + 5]) / 1000) * throws.rate;
        const z = RUN - speed * l.t;
        this.#ball(l, this.p.set(l.x + d[a] / 1000, BALL_R, Math.max(z, 0)));
        if (z <= 0) { l.phase = 'roll'; l.t = 0; l.struck = false; l.sank = false; }
      } else if (l.phase === 'roll') {
        const at = throws.ball(th, l.t, this.p);
        if (at) { at.x += l.x; this.#ball(l, at); } else if (!l.sank) { l.sank = true; this.#ball(l, this.p.set(0, -9, 0)); }
        const since = l.t - th.start / throws.rate;
        if (since >= 0) {
          if (!l.struck && th.hit) { l.struck = true; this.on.hit(l, th.moved.length / 10); }
          th.moved.forEach((k, m) => {
            throws.pin(th, m, l.t, this.p, this.q, this.q2);
            this.p.x += l.x;
            this.#pin(l, k, this.p, this.q);
          });
        }
        if (l.t >= throws.length(th)) {
          th.moved.forEach((k, m) => { throws.pin(th, m, 999, this.p, this.q, this.q2); l.rest[k].x = this.p.x; l.rest[k].z = this.p.z; });
          l.rest.forEach((r, k) => { r.up = th.left.includes(k + 1); });
          this.#finishThrow(l);
        }
      } else {
        const s = machineAt(l.t, l.fresh);
        this.m.makeTranslation(l.x, s.y, s.z);
        done = s.t >= CYCLE_END;
        for (const mesh of this.meshes.sweeps) { mesh.setMatrixAt(l.i, s.y < 1.2 && !done ? this.m : this.zero); mesh.instanceMatrix.needsUpdate = true; }
        if (!l.swapped && s.t >= SWAP_AT) {
          l.swapped = true;
          if (l.fresh) l.rest = SPOTS.map(([x, z]) => ({ x, z, up: true }));
          else l.rest.forEach((r, k) => { if (!r.up) this.#hidePin(l, k); });
        }
        if (l.swapped || !l.fresh) l.rest.forEach((r, k) => { if (r.up) this.#pin(l, k, this.p.set(l.x + r.x, s.lift, r.z), this.up); });
        // Swept pins ride back into the pit ahead of the bar.
        if (!l.swapped) l.rest.forEach((r, k) => {
          if ((r.up && !l.fresh) || s.y > 0.1 || r.z < s.z - 0.1) return;
          r.z = s.z - 0.1;
          this.q2.setFromAxisAngle(this.p.set(1, 0, 0), -Math.PI / 2);
          this.#pin(l, k, this.p.set(l.x + r.x, 0.05, r.z), this.q2);
        });
        this.#ball(l, this.p.set(0, -9, 0));
      }

      if (done) this.#next(l);
    }
    if (this.pinsMoved) for (const mesh of this.meshes.pins) mesh.instanceMatrix.needsUpdate = true;
    this.pinsMoved = false;
    this.meshes.balls.instanceMatrix.needsUpdate = true;
  }

  static total(p) { return currentTotal(p.rolls); }
}
