// Lane simulation on Rapier: ball, pins, gutters, pit and the pin-setting machine.
// No rendering here, so the same code runs in the browser and in the tests.
// Units are metres, y is up, the lane runs along -z from the foul line at z = 0.

const IN = 0.0254;
export const LANE = { half: 20.75 * IN, gutter: 9.25 * IN, end: 19.16, pit: 20.1 };
export const BALL_R = 4.25 * IN;
export const HEAD_Z = -18.288;
const PIN_H = 15 * IN;
const PIN_COM = 5.8 * IN;
const PIN_MASS = 1.55;
const BALL_MASS = 6.6;
const G = 9.81;
export const DT = 1 / 240;
const MAX_SPIN = 9; // rad/s of side turn: about 0.45 m of hook at a normal pace
const LIFT = 0.85;
const SWEEP_FRONT = -17.95;
const SWEEP_BACK = -19.35;

/** Regulation spots: 12 in between centres. Index 0 is the head pin. */
export const SPOTS = [];
for (let row = 0; row < 4; row++) for (let i = 0; i <= row; i++) SPOTS.push([(i - row / 2) * 12 * IN, HEAD_Z - row * 12 * IN * Math.sqrt(0.75)]);

const PROFILE = [[0, 2.031], [0.75, 2.828], [2.25, 3.906], [3.375, 4.51], [4.5, 4.766], [5.875, 4.563], [7.25, 3.703], [8.625, 2.472], [9.375, 1.965], [10, 1.797], [10.875, 1.87], [11.75, 2.094], [12.625, 2.406], [13.5, 2.547], [14.3, 2.2], [14.8, 1.3], [15, 0.4]];

const B = 1, P = 2, LANE_B = 4, LANE_P = 8, FIXED = 16, SWEEP = 32;
const groups = (is, hits) => (is << 16) | hits;

const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const span = (t, a, b) => ease((t - a) / (b - a));

/** Lane friction: oiled for the first two thirds, dry near the pins. That is what makes a spun ball hook late. */
export function laneFriction(z) {
  const d = -z;
  return d < 11.5 ? 0.04 : d > 13.5 ? 0.2 : 0.04 + (0.16 * (d - 11.5)) / 2;
}

/** The pin machine at time t of its cycle: sweep bar height and depth, how far the pins are lifted, 0 to 1. */
export const SWAP_AT = 2.7;
export const CYCLE_END = 4.3;
export const freshStart = 0.75; // a fresh rack skips the lift
export function machineAt(elapsed, fresh) {
  const t = fresh ? elapsed + freshStart : elapsed;
  const z = SWEEP_FRONT + (SWEEP_BACK - SWEEP_FRONT) * (span(t, 1.3, 2.05) - span(t, 2.05, SWAP_AT));
  const y = 1.3 - 1.295 * (span(elapsed, 0, 0.45) - span(t, 3.75, CYCLE_END));
  const raised = (fresh ? 1 : span(t, 0.45, 1.2)) - span(t, 2.75, 3.6);
  return { t, y, z, lift: raised * LIFT };
}

export class BowlingLane {
  /** @param onHit called with (kind, speed): 'pin-ball' | 'pin-pin' | 'pin-wood' | 'ball-gutter' | 'ball-pit' */
  constructor(RAPIER, onHit = () => {}) {
    this.R = RAPIER;
    this.onHit = onHit;
    this.world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    this.world.timestep = DT;
    this.events = new RAPIER.EventQueue(true);
    this.kinds = new Map();
    this.pins = [];
    this.ball = null;
    this.cycle = null;
    this.sweepPos = { y: 1.3, z: SWEEP_FRONT };
    this.#buildStatics();
    this.rack();
  }

  #fixed(desc, kind, group, friction = 0.35, restitution = 0.3) {
    const c = this.world.createCollider(desc.setCollisionGroups(group).setFriction(friction).setRestitution(restitution));
    this.kinds.set(c.handle, kind);
    return c;
  }

  #box(x0, x1, y0, y1, z0, z1, kind, group, friction, restitution) {
    const d = this.R.ColliderDesc.cuboid((x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2).setTranslation((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    return this.#fixed(d, kind, group, friction, restitution);
  }

  #buildStatics() {
    const { half, gutter, end, pit } = LANE;
    const outer = half + gutter;
    const all = groups(FIXED, B | P);
    // The ball's lane friction is applied by hand in #ballFriction, so its lane is frictionless here.
    const forBall = this.#box(-half, half, -0.3, 0, -end, 6, 'lane', groups(LANE_B, B), 0, 0);
    forBall.setFrictionCombineRule(this.R.CoefficientCombineRule.Min);
    // Hardly any bounce, or standing pins chatter.
    const forPins = this.#box(-half, half, -0.3, 0, -end, 0, 'lane', groups(LANE_P, P), 0.35, 0.05);
    forPins.setRestitutionCombineRule(this.R.CoefficientCombineRule.Min);
    const r = gutter / 2;
    const n = 10;
    for (const s of [-1, 1]) {
      const v = [];
      const idx = [];
      for (let i = 0; i <= n; i++) {
        const a = Math.PI + (Math.PI * i) / n;
        for (const z of [0.5, -end]) v.push(s * (half + r) + r * Math.cos(a), r * Math.sin(a), z);
      }
      for (let i = 0; i < n; i++) {
        const k = i * 2;
        idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
      }
      this.#fixed(this.R.ColliderDesc.trimesh(new Float32Array(v), new Uint32Array(idx)), 'gutter', all, 0.1, 0.1);
      const wall = [s * outer, s * (outer + 0.2)].sort((a, b) => a - b);
      this.#box(...wall, -0.3, 1.3, -pit, -17.75, 'wood', all, 0.3, 0.5);
      this.#box(...wall, -0.3, 0.03, -17.75, 0.5, 'wood', all, 0.2, 0.2);
    }
    this.#box(-outer, outer, -0.5, -0.28, -pit - 0.2, -end, 'pit', all, 0.8, 0.05);
    this.#box(-outer, outer, -0.5, 1.6, -pit - 0.3, -pit, 'pit', all, 0.8, 0.05);
    this.#box(-outer, outer, 1.25, 1.4, -pit, -17.6, 'pit', all, 0.4, 0.1);

    const body = this.world.createRigidBody(this.R.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 1.3, SWEEP_FRONT));
    this.sweep = body;
    const c = this.world.createCollider(this.R.ColliderDesc.cuboid(0.75, 0.12, 0.02).setTranslation(0, 0.13, 0).setCollisionGroups(groups(SWEEP, P)).setFriction(0.3), body);
    this.kinds.set(c.handle, 'wood');
  }

  #makePin(i, x, y, z) {
    const { RigidBodyDesc, ColliderDesc, ActiveEvents } = this.R;
    const body = this.world.createRigidBody(RigidBodyDesc.dynamic().setTranslation(x, y, z).setCcdEnabled(true).setAngularDamping(0.25).setLinearDamping(0.05));
    // Two convex hulls, split at the neck because one hull would fill in the waist, on a true
    // cylinder foot. A many-sided flat hull base makes the solver rock standing pins over.
    const hulls = [PROFILE.slice(1, 10), PROFILE.slice(9)].map((part) => {
      const pts = [];
      for (const [h, d] of part) for (let k = 0; k < 14; k++) pts.push((d / 2) * IN * Math.cos((k * Math.PI) / 7), h * IN, (d / 2) * IN * Math.sin((k * Math.PI) / 7));
      return ColliderDesc.convexHull(new Float32Array(pts));
    });
    const foot = ColliderDesc.cylinder(0.012, (PROFILE[0][1] / 2) * IN).setTranslation(0, 0.012, 0);
    for (const desc of [...hulls, foot]) {
      const c = this.world.createCollider(
        desc.setDensity(0).setFriction(0.3).setRestitution(0.6)
          .setCollisionGroups(groups(P, B | P | LANE_P | FIXED | SWEEP)).setActiveEvents(ActiveEvents.COLLISION_EVENTS),
        body,
      );
      this.kinds.set(c.handle, 'pin');
    }
    body.setAdditionalMassProperties(PIN_MASS, { x: 0, y: PIN_COM, z: 0 }, { x: 0.0145, y: 0.0024, z: 0.0145 }, { x: 0, y: 0, z: 0, w: 1 }, true);
    return { i, body, number: i + 1, down: false };
  }

  #dropPin(pin) {
    for (let k = pin.body.numColliders() - 1; k >= 0; k--) this.kinds.delete(pin.body.collider(k).handle);
    this.world.removeRigidBody(pin.body);
  }

  /** Puts pins on their spots at once. `numbers` limits it to some pins (used to resume a saved game). */
  rack(numbers = null) {
    for (const p of this.pins) this.#dropPin(p);
    this.pins = SPOTS.flatMap(([x, z], i) => (!numbers || numbers.includes(i + 1) ? [this.#makePin(i, x, 0, z)] : []));
    this.world.step(this.events); // applies the mass properties
    for (const p of this.pins) p.body.sleep();
  }

  get standing() {
    return this.pins.filter((p) => !p.down).map((p) => p.number);
  }

  /**
   * @param x metres from lane centre  @param angle radians, positive to the right
   * @param speed m/s  @param spin -1 (hooks left) to 1 (hooks right)
   * @param mass kg  @param hook how strongly this ball turns spin into hook
   */
  throwBall({ x, angle, speed, spin, z = 0, mass = BALL_MASS, hook = 1 }) {
    this.removeBall();
    const { RigidBodyDesc, ColliderDesc, ActiveEvents } = this.R;
    const vx = Math.sin(angle) * speed;
    const vz = -Math.cos(angle) * speed;
    const roll = 0.72;
    const body = this.world.createRigidBody(
      RigidBodyDesc.dynamic().setTranslation(x, BALL_R + 0.001, z).setLinvel(vx, 0, vz)
        .setAngvel({ x: (vz / BALL_R) * roll, y: 0, z: (-vx / BALL_R) * roll - spin * hook * MAX_SPIN }).setCcdEnabled(true).setCanSleep(false),
    );
    const c = this.world.createCollider(
      ColliderDesc.ball(BALL_R).setMass(mass).setFriction(0.12).setRestitution(0.55)
        .setCollisionGroups(groups(B, P | LANE_B | FIXED)).setActiveEvents(ActiveEvents.COLLISION_EVENTS),
      body,
    );
    this.kinds.set(c.handle, 'ball');
    this.ball = { body, handle: c.handle, gutter: false, mass };
    this.time = 0;
    this.reached = null;
    this.quiet = 0;
  }

  removeBall() {
    if (!this.ball) return;
    this.kinds.delete(this.ball.handle);
    this.world.removeRigidBody(this.ball.body);
    this.ball = null;
  }

  #ballFriction() {
    const { body: b, mass } = this.ball;
    const p = b.translation();
    if (Math.abs(p.x) > LANE.half || p.y > BALL_R + 0.006 || p.y < BALL_R - 0.02 || p.z < -LANE.end) return;
    const v = b.linvel();
    const w = b.angvel();
    const sx = v.x + w.z * BALL_R;
    const sz = v.z - w.x * BALL_R;
    const slip = Math.hypot(sx, sz);
    if (slip < 1e-4) return;
    const j = Math.min(laneFriction(p.z) * mass * G * DT, slip * mass * (2 / 7));
    const jx = (-sx / slip) * j;
    const jz = (-sz / slip) * j;
    b.applyImpulse({ x: jx, y: 0, z: jz }, true);
    b.applyTorqueImpulse({ x: -BALL_R * jz, y: 0, z: BALL_R * jx }, true);
  }

  /** Advances one fixed tick of DT seconds. */
  step() {
    if (this.ball) {
      this.time += DT;
      this.#ballFriction();
    }
    if (this.cycle) this.#stepCycle();
    this.world.step(this.events);
    this.events.drainCollisionEvents((h1, h2, started) => {
      if (started) this.#report(h1, h2);
    });
    if (this.ball && !this.cycle) this.#watchThrow();
  }

  #report(h1, h2) {
    const kinds = [this.kinds.get(h1), this.kinds.get(h2)];
    const vel = (h) => this.world.getCollider(h)?.parent()?.linvel() ?? { x: 0, y: 0, z: 0 };
    if (!kinds[0] || !kinds[1]) return;
    const a = vel(h1);
    const c = vel(h2);
    const speed = Math.hypot(a.x - c.x, a.y - c.y, a.z - c.z);
    const has = (k) => kinds.includes(k);
    if (has('ball')) {
      if (has('pin')) this.onHit('pin-ball', speed);
      else if (has('gutter') && !this.ball?.gutter) {
        if (this.ball) this.ball.gutter = this.ball.body.translation().z > HEAD_Z + 0.3;
        this.onHit('ball-gutter', speed);
      } else if (has('pit')) this.onHit('ball-pit', speed);
    } else if (kinds[0] === 'pin' && kinds[1] === 'pin') this.onHit('pin-pin', speed);
    else if (has('pin') && speed > 0.4) this.onHit('pin-wood', speed);
  }

  static tilt(body) {
    const q = body.rotation();
    return 1 - 2 * (q.x * q.x + q.z * q.z); // y component of the pin's own up axis
  }

  #watchThrow() {
    const p = this.ball.body.translation();
    if (this.reached === null && p.z < HEAD_Z + 0.4) this.reached = this.time;
    for (const pin of this.pins) {
      const t = pin.body.translation();
      if (!pin.down && (BowlingLane.tilt(pin.body) < 0.8 || t.y < -0.03)) pin.down = true;
    }
    const moving = this.pins.some((pin) => {
      if (pin.body.isSleeping()) return false;
      const v = pin.body.linvel();
      const w = pin.body.angvel();
      const still = Math.hypot(v.x, v.y, v.z) < 0.04 && Math.hypot(w.x, w.y, w.z) < 0.25;
      return !still;
    });
    this.quiet = moving ? 0 : this.quiet + DT;
  }

  /** True once the ball is through and the pins have come to rest (or time is up). */
  get settled() {
    if (!this.ball) return true;
    if (this.reached === null) return this.time > 14;
    const since = this.time - this.reached;
    const p = this.ball.body.translation();
    const gone = p.z < -LANE.end || since > 3;
    return (gone && since > 1.3 && this.quiet > 0.35) || since > 7;
  }

  /** Starts the machine. `fresh` sets ten new pins, otherwise the standing ones are lifted and put back. */
  startCycle(fresh) {
    this.cycle = { t: 0, fresh, swapped: false, held: [] };
    if (!fresh) {
      for (const pin of this.pins.filter((p) => !p.down)) {
        const { x, z } = pin.body.translation();
        this.#hold(pin, x, z);
      }
    }
  }

  #hold(pin, x, z) {
    pin.body.setBodyType(this.R.RigidBodyType.KinematicPositionBased, true);
    pin.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    this.cycle.held.push({ pin, x, z });
  }

  #stepCycle() {
    const c = this.cycle;
    c.t += DT;
    const { t, y, z, lift } = machineAt(c.t, c.fresh);
    this.sweep.setNextKinematicTranslation({ x: 0, y, z });
    if (!c.swapped && t >= SWAP_AT) {
      c.swapped = true;
      this.removeBall();
      if (c.fresh) {
        for (const p of this.pins) this.#dropPin(p);
        this.pins = SPOTS.map(([x, sz], i) => this.#makePin(i, x, LIFT, sz));
        for (const p of this.pins) this.#hold(p, ...SPOTS[p.i]);
      } else {
        for (const p of this.pins.filter((q) => q.down)) this.#dropPin(p);
        this.pins = this.pins.filter((q) => !q.down);
      }
    }
    for (const { pin, x, z: pz } of c.held) pin.body.setNextKinematicTranslation({ x, y: lift, z: pz });
    if (t >= CYCLE_END) {
      for (const { pin } of c.held) {
        pin.body.setBodyType(this.R.RigidBodyType.Dynamic, true);
        pin.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        pin.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      }
      this.cycle = null;
    }
  }
}
