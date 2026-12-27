import test from 'node:test';
import assert from 'node:assert/strict';
import { scoresheet, currentTotal, position, isSplit, callFor } from '../src/scoring.js';

const x = (n, v) => Array(n).fill(v);

test('known totals', () => {
  assert.equal(currentTotal(x(12, 10)), 300);
  assert.equal(currentTotal(x(21, 5)), 150);
  assert.equal(currentTotal(x(20, 0)), 0);
  assert.equal(currentTotal(x(10, [9, 0]).flat()), 90);
  assert.equal(currentTotal([10, 7, 3, 9, 0, 10, 0, 8, 8, 2, 0, 6, 10, 10, 10, 8, 1]), 167);
});

test('totals stay blank until bonus rolls are in', () => {
  assert.deepEqual(scoresheet([10, 10]).slice(0, 2).map((f) => f.total), [null, null]);
  assert.deepEqual(scoresheet([10, 10, 4]).slice(0, 3).map((f) => f.total), [24, null, null]);
  assert.deepEqual(scoresheet([5, 5]).slice(0, 1).map((f) => f.total), [null]);
  assert.equal(currentTotal([3, 4, 10]), 7);
});

test('marks', () => {
  assert.deepEqual(scoresheet([10, 0, 10, 0, 0, 3, 4]).slice(0, 4).map((f) => f.marks), [['X'], ['–', '/'], ['–', '–'], ['3', '4']]);
  const tenth = (r) => scoresheet([...x(18, 0), ...r])[9].marks;
  assert.deepEqual(tenth([10, 10, 10]), ['X', 'X', 'X']);
  assert.deepEqual(tenth([10, 3, 7]), ['X', '3', '/']);
  assert.deepEqual(tenth([10, 0, 10]), ['X', '–', '/']);
  assert.deepEqual(tenth([0, 10, 10]), ['–', '/', 'X']);
  assert.deepEqual(tenth([4, 6, 5]), ['4', '/', '5']);
});

test('turn position', () => {
  assert.deepEqual(position([]), { over: false, frame: 0, ball: 0, standing: 10 });
  assert.deepEqual(position([10]), { over: false, frame: 1, ball: 0, standing: 10 });
  assert.deepEqual(position([7]), { over: false, frame: 0, ball: 1, standing: 3 });
  assert.deepEqual(position([...x(18, 0), 10, 4]), { over: false, frame: 9, ball: 2, standing: 6 });
  assert.deepEqual(position([...x(18, 0), 4, 6]), { over: false, frame: 9, ball: 2, standing: 10 });
  assert.equal(position([...x(18, 0), 4, 5]).over, true);
  assert.equal(position(x(12, 10)).over, true);
  assert.equal(position(x(11, 10)).over, false);
});

test('splits', () => {
  for (const s of [[7, 10], [5, 7], [3, 10], [2, 7], [4, 6, 7, 10], [8, 10], [5, 6 + 1]]) assert.equal(isSplit(s), true, s.join());
  for (const s of [[10], [2, 8], [3, 6, 10], [1, 7, 10], [2, 4, 5, 8], []]) assert.equal(isSplit(s), false, s.join());
});

test('calls', () => {
  assert.equal(callFor([10], [], false), 'Strike!');
  assert.equal(callFor([10, 10, 10], [], false), 'Turkey!');
  assert.equal(callFor([3, 7], [], false), 'Spare!');
  assert.equal(callFor([0, 10], [], false), 'Spare!');
  assert.equal(callFor([...x(18, 0), 0, 10], [], false), 'Spare!');
  assert.equal(callFor([...x(18, 0), 10, 0, 10], [], false), 'Spare!');
  assert.equal(callFor([...x(18, 0), 10, 10], [], false), 'Double!');
  assert.equal(callFor([...x(18, 0), 3, 7, 10], [], false), 'Strike!');
  assert.equal(callFor([0], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], true), 'Gutter ball');
  assert.equal(callFor([8], [7, 10], false), '8, split');
  assert.equal(callFor(x(12, 10), [], false), 'Perfect game!');
});
