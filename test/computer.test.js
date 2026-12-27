import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LEVELS, planThrow, targetFor } from '../src/computer.js';
import { SPOTS, HEAD_Z } from '../src/physics.js';
import { BALLS, mass, pace } from '../src/balls.js';

const ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

test('aims for the pocket at a full rack and straight at a lone pin', () => {
  assert.ok(Math.abs(targetFor(ALL) - 0.062) < 1e-9);
  for (const n of [7, 10, 5]) assert.ok(Math.abs(targetFor([n]) - Math.max(-0.5, Math.min(0.5, SPOTS[n - 1][0]))) < 0.08, `pin ${n}`);
});

test('each level is steadier than the one below', () => {
  const spread = (level) => {
    let s = 0;
    for (let i = 0; i < 4000; i++) { const p = planThrow(level, [5], 0); s += (p.x + Math.tan(p.angle) * -HEAD_Z - targetFor([5])) ** 2; }
    return Math.sqrt(s / 4000);
  };
  const [e, m, h] = Object.keys(LEVELS).map(spread);
  assert.ok(e > m * 1.5 && m > h * 1.5, `${e} ${m} ${h}`);
});

test('throws stay within what a player could do', () => {
  for (const level of Object.keys(LEVELS)) for (let i = 0; i < 500; i++) {
    const p = planThrow(level, ALL, i % BALLS.length);
    assert.ok(Math.abs(p.x) <= 0.4 && Math.abs(p.spin) <= 1 && p.power >= 0 && p.power <= 1 && Math.abs(p.angle) < 0.09, JSON.stringify(p));
  }
});

test('house balls are legal weights and speeds', () => {
  for (const b of BALLS) assert.ok(mass(b) > 4 && mass(b) < 7.3 && pace(b, 0) > 5 && pace(b, 1) < 10.5);
});

test('recorded throws for the other lanes are complete', () => {
  const { clips, data } = JSON.parse(readFileSync(new URL('../assets/throws.json', import.meta.url)));
  const n = Buffer.from(data, 'base64').length / 2;
  for (const c of clips) {
    assert.equal(c.length, c[0].left.length ? 2 : 1);
    if (c[1]) assert.ok(c[1].left.every((p) => c[0].left.includes(p)));
    for (const t of c) assert.ok(t.path[0] + t.path[1] * 3 <= n && t.pins[0] + t.pins[1] * t.moved.length * 7 <= n && t.pins[1] >= 1);
  }
});
