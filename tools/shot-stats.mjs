// Prints pin counts over sweeps of shots, for tuning the physics: node tools/shot-stats.mjs
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import RAPIER from '../vendor/rapier/rapier.js';
import { BowlingLane } from '../src/physics.js';

const range = (a, b, n) => Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
const TABLES = [
  ['straight, across the lane', range(-0.3, 0.3, 31).map((x) => ({ x, angle: 0, speed: 8, spin: 0 }))],
  ['hooking left, by aim', range(0, 3, 31).map((a) => ({ x: 0.1, angle: (a * Math.PI) / 180, speed: 7.8, spin: -0.8 }))],
  ...[6, 7.5, 9].map((speed) => [`pocket at ${speed} m/s`, range(0.03, 0.1, 15).map((x) => ({ x, angle: 0, speed, spin: 0 }))]),
];

if (isMainThread) {
  TABLES.forEach((_, i) => new Worker(new URL(import.meta.url), { workerData: i }).on('message', (m) => console.log(m)));
} else {
  await RAPIER.init();
  const [name, shots] = TABLES[workerData];
  const out = shots.map((shot) => {
    const lane = new BowlingLane(RAPIER);
    lane.throwBall(shot);
    let x = null;
    while (!lane.settled) {
      lane.step();
      const p = lane.ball.body.translation();
      if (x === null && p.z < -18.05) x = p.x;
    }
    const pins = 10 - lane.standing.length;
    lane.world.free();
    return { pins, x };
  });
  const avg = out.reduce((a, o) => a + o.pins, 0) / out.length;
  parentPort.postMessage(`${name}: average ${avg.toFixed(2)}, strikes ${out.filter((o) => o.pins === 10).length}/${out.length}\n  ${out.map((o) => `${o.x?.toFixed(2)}:${o.pins}`).join(' ')}`);
}
