// Records real throws from the lane physics for the other lanes to replay: node tools/record_throws.mjs
// Each clip is one frame: a first ball at a full rack and, unless it was a strike, the second ball.
// Playing them back costs almost nothing, where simulating eight more lanes would not run on a phone.
import { writeFileSync, readFileSync } from 'node:fs';
import RAPIER from '../vendor/rapier/rapier.js';
import { BowlingLane, BALL_R } from '../src/physics.js';
import { planThrow } from '../src/computer.js';
import { BALLS, mass, pace } from '../src/balls.js';

const RATE = 30;
const EVERY = 240 / RATE;
await RAPIER.init();
let seed = 11;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const data = [];
const put = (...v) => data.push(...v.map((n) => Math.max(-32767, Math.min(32767, Math.round(n)))));
const pose = (b) => { const t = b.translation(); const q = b.rotation(); return [t.x, t.y, t.z, q.x, q.y, q.z, q.w]; };
const lane = new BowlingLane(RAPIER);

function record(level, ball) {
  const p = planThrow(level, lane.standing, ball, rnd);
  const rest = lane.pins.map((q) => pose(q.body));
  const pins = lane.pins.slice();
  let hitAt = null;
  lane.onHit = (kind) => { if (kind === 'pin-ball' && hitAt === null) hitAt = Math.floor(lane.time * RATE); };
  lane.throwBall({ ...p, z: 0, speed: pace(BALLS[ball], p.power), mass: mass(BALLS[ball]), hook: BALLS[ball].hook });
  const path = [];
  const poses = [];
  for (let i = 0; ; i++) {
    if (i % EVERY === 0) {
      const b = lane.ball.body.translation();
      path.push([b.x, b.y, b.z]);
      poses.push(pins.map((q) => pose(q.body)));
    }
    if (lane.settled) break;
    lane.step();
  }
  const start = Math.max(0, hitAt ?? path.length - 1);
  const moved = pins.map((_, k) => k).filter((k) => poses.some((f) => Math.hypot(f[k][0] - rest[k][0], f[k][1] - rest[k][1], f[k][2] - rest[k][2]) > 0.002));
  const at = data.length;
  // Once the ball has dropped out of sight its path is not worth keeping.
  let end = path.findIndex((b) => b[2] < -19.9);
  if (end < 0) end = path.length - 1;
  for (const b of path.slice(0, end + 1)) put(b[0] * 1000, b[1] * 1000, b[2] * 1000);
  const pinsAt = data.length;
  for (const f of poses.slice(start)) for (const k of moved) put(f[k][0] * 1000, f[k][1] * 1000, f[k][2] * 1000, ...f[k].slice(3).map((v) => v * 32767));
  return { ball, frames: path.length, path: [at, end + 1], start, gutter: lane.ball.gutter, pins: [pinsAt, poses.length - start], moved: moved.map((k) => pins[k].i), left: lane.standing, hit: hitAt !== null };
}

const PLAN = ['hard', 'hard', 'medium', 'medium', 'hard', 'easy', 'medium', 'medium', 'easy', 'hard', 'medium', 'medium', 'easy', 'medium'];
const clips = PLAN.map((level, i) => {
  lane.removeBall();
  lane.rack();
  const throws = [record(level, i % BALLS.length)];
  if (lane.standing.length) {
    lane.startCycle(false);
    while (lane.cycle) lane.step();
    throws.push(record(level === 'easy' ? 'medium' : level, i % BALLS.length));
  }
  return throws;
});
const bin = Buffer.from(Int16Array.from(data).buffer);
const file = new URL('../assets/throws.json', import.meta.url);
writeFileSync(file, JSON.stringify({ rate: RATE, radius: +BALL_R.toFixed(5), clips, data: bin.toString('base64') }));
console.log(clips.map((c) => c.map((t) => 10 - t.left.length).join('-')).join('  '), '|', readFileSync(file).length, 'bytes');
const list = new URL('../assets/assets.json', import.meta.url);
const info = JSON.parse(readFileSync(list));
info.bytes['throws.json'] = readFileSync(file).length;
writeFileSync(list, JSON.stringify(info, null, 2));
