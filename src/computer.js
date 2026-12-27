// Computer opponents. They bowl on the same physics as you; a level only decides how
// steady their hand is. Easy, medium and hard average about 110, 145 and 195
// (tools/level-stats.mjs measures it).
import { SPOTS, HEAD_Z } from './physics.js';
import { BALLS, pace } from './balls.js';

export const LEVELS = {
  easy: { name: 'Easy', miss: 0.27, power: [0.2, 0.7], spin: 0, spare: 0.8 },
  medium: { name: 'Medium', miss: 0.135, power: [0.35, 0.75], spin: 0.35, spare: 0.9 },
  hard: { name: 'Hard', miss: 0.052, power: [0.5, 0.75], spin: 0.7, spare: 0.7 },
};
export const RIVALS = ['Roxy', 'Dex', 'Juno', 'Ace', 'Milo', 'Vega'];

const bell = (rnd) => (rnd() + rnd() + rnd() + rnd() - 2) * 1.73; // roughly normal, deviation 1
const POCKET = 0.062;
const REACH = 0.165; // ball radius plus pin radius

/** Where along the pins to send the ball, given what is standing. */
export function targetFor(standing, side = 1) {
  if (standing.includes(1) && standing.length > 6) return POCKET * side;
  let best = 0;
  let score = -1;
  for (let x = -0.5; x <= 0.5; x += 0.0125) {
    let s = 0;
    for (const n of standing) {
      const [px, pz] = SPOTS[n - 1];
      const off = Math.abs(px - x) / REACH;
      // Square hits count most, and front pins matter more because they knock others.
      if (off < 1) s += (1.2 - off * off) * (1 + (pz - HEAD_Z + 0.8) * 0.4);
    }
    if (s > score) { score = s; best = x; }
  }
  return best;
}

/** Sideways drift of a spun ball by the time it reaches the pins, fitted to the lane physics. */
export const drift = (spin, speed) => 0.474 * spin * (7.5 / speed) ** 1.8;

/** Picks a throw: { x, angle (radians), spin, power, ball }. */
export function planThrow(level, standing, ballIndex, rnd = Math.random) {
  const l = LEVELS[level];
  const ball = BALLS[ballIndex];
  const power = l.power[0] + (l.power[1] - l.power[0]) * rnd();
  const spin = standing.length === 10 ? -(l.spin * (0.7 + 0.3 * rnd())) : 0;
  const goal = targetFor(standing, spin <= 0 ? 1 : -1) + bell(rnd) * l.miss * (standing.length === 10 ? 1 : l.spare);
  const x = Math.max(-0.38, Math.min(0.38, goal * 0.4 - spin * 0.12 + (rnd() - 0.5) * 0.08));
  const angle = Math.atan((goal - drift(spin * ball.hook, pace(ball, power)) - x) / -HEAD_Z);
  return { x, angle, spin, power, ball: ballIndex };
}
