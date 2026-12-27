import test from 'node:test';
import assert from 'node:assert/strict';
import RAPIER from '../vendor/rapier/rapier.js';
import { BowlingLane, DT, BALL_R } from '../src/physics.js';

await RAPIER.init();
const deg = Math.PI / 180;

function bowl(lane, shot) {
  lane.throwBall(shot);
  let at = null;
  while (!lane.settled) {
    lane.step();
    const p = lane.ball.body.translation();
    if (at === null && p.z < -18) at = p.x;
  }
  return { left: lane.standing, x: at, time: lane.time, gutter: lane.ball.gutter };
}
function run(lane, seconds) {
  for (let t = 0; t < seconds; t += DT) lane.step();
}

test('racked pins stand still on their own', () => {
  const lane = new BowlingLane(RAPIER);
  for (const p of lane.pins) p.body.wakeUp();
  run(lane, 8);
  assert.equal(lane.pins.length, 10);
  for (const p of lane.pins) assert.ok(BowlingLane.tilt(p.body) > 0.9999);
});

test('a straight ball goes straight and hits hard', () => {
  const lane = new BowlingLane(RAPIER);
  const r = bowl(lane, { x: 0.02, angle: 0, speed: 8, spin: 0 });
  assert.ok(Math.abs(r.x - 0.02) < 0.005, `x ${r.x}`);
  assert.ok(r.left.length <= 5, `left ${r.left}`);
  assert.ok(!r.gutter);
});

test('spin hooks the ball the way it is spun', () => {
  const at = (spin) => bowl(new BowlingLane(RAPIER), { x: 0, angle: 0, speed: 7.5, spin }).x;
  const [l, r] = [at(-1), at(1)];
  assert.ok(l < -0.2 && l > -0.6, `left ${l}`);
  assert.ok(Math.abs(l + r) < 0.02, `mirror ${l} ${r}`);
});

test('a wide ball drops in the gutter and scores nothing', () => {
  const r = bowl(new BowlingLane(RAPIER), { x: 0.4, angle: 2.5 * deg, speed: 7, spin: 0 });
  assert.equal(r.left.length, 10);
  assert.ok(r.gutter);
});

test('the machine puts standing pins back and clears the rest', () => {
  const lane = new BowlingLane(RAPIER);
  const { left } = bowl(lane, { x: 0.36, angle: 0, speed: 8, spin: 0 });
  assert.ok(left.length > 0 && left.length < 10, `left ${left}`);
  lane.startCycle(false);
  while (lane.cycle) lane.step();
  run(lane, 1);
  assert.deepEqual(lane.standing, left);
  assert.equal(lane.pins.length, left.length);
  assert.equal(lane.ball, null);
  for (const p of lane.pins) assert.ok(BowlingLane.tilt(p.body) > 0.999 && Math.abs(p.body.translation().y) < 0.004);
  lane.startCycle(true);
  while (lane.cycle) lane.step();
  run(lane, 1);
  assert.equal(lane.standing.length, 10);
});

test('the ball rests at its own radius', () => assert.ok(Math.abs(BALL_R - 0.10795) < 1e-6));
