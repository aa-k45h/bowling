// Plays whole games with each computer level and prints the averages: node tools/level-stats.mjs [games]
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import RAPIER from '../vendor/rapier/rapier.js';
import { BowlingLane } from '../src/physics.js';
import { position, currentTotal } from '../src/scoring.js';
import { LEVELS, planThrow } from '../src/computer.js';
import { BALLS, mass, pace } from '../src/balls.js';

if (isMainThread) {
  for (const level of Object.keys(LEVELS)) new Worker(new URL(import.meta.url), { workerData: { level, games: +(process.argv[2] ?? 8) } }).on('message', (m) => console.log(m));
} else {
  await RAPIER.init();
  const { level, games } = workerData;
  const totals = [];
  const lane = new BowlingLane(RAPIER);
  for (let g = 0; g < games; g++) {
    const rolls = [];
    const ball = g % BALLS.length;
    while (!position(rolls).over) {
      const fresh = position(rolls).standing === 10;
      if (fresh) lane.rack();
      const before = lane.standing;
      if (!fresh) lane.rack(before); // skips the machine: same pins, back on their spots
      const p = planThrow(level, before, ball);
      lane.throwBall({ ...p, z: 0.6, speed: pace(BALLS[ball], p.power), mass: mass(BALLS[ball]), hook: BALLS[ball].hook });
      while (!lane.settled) lane.step();
      rolls.push(before.length - lane.standing.length);
    }
    totals.push(currentTotal(rolls));
  }
  parentPort.postMessage(`${level.padEnd(6)} average ${Math.round(totals.reduce((a, b) => a + b) / games)}  games ${totals.join(' ')}`);
}
