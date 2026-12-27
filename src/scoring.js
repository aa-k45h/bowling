// Ten-pin rules. A player's game is just the list of pins knocked down per roll;
// everything else (frames, marks, totals, what comes next) is derived from it.

export const FRAMES = 10;

/** Splits a flat list of rolls into ten frames, each a list of rolls plus its index in the flat list. */
function split(rolls) {
  const frames = [];
  let i = 0;
  for (let f = 0; f < FRAMES; f++) {
    const start = i;
    let n;
    if (f < FRAMES - 1) n = rolls[i] === 10 ? 1 : 2;
    else n = (rolls[i] ?? 0) + (rolls[i + 1] ?? 0) >= 10 ? 3 : 2;
    const own = rolls.slice(i, i + n);
    i += own.length;
    frames.push({ start, rolls: own, complete: own.length === n });
  }
  return frames;
}

function marksFor(own) {
  let standing = 10;
  let fresh = true; // first ball at a full rack; only that one can be a strike
  return own.map((pins) => {
    const first = fresh;
    fresh = false;
    standing -= pins;
    let mark = pins === 0 ? '–' : String(pins);
    if (standing === 0) {
      mark = first ? 'X' : '/';
      standing = 10;
      fresh = true;
    }
    return mark;
  });
}

/** Full scoresheet for one player. `total` is null until a frame's bonus rolls are known. */
export function scoresheet(rolls) {
  let running = 0;
  let open = true;
  return split(rolls).map((frame, f) => {
    const isTenth = f === FRAMES - 1;
    let total = null;
    if (open && frame.complete) {
      let need = frame.rolls.length;
      if (!isTenth) {
        if (frame.rolls[0] === 10) need = 3;
        else if (frame.rolls[0] + frame.rolls[1] === 10) need = 3;
      }
      const counted = rolls.slice(frame.start, frame.start + need);
      if (counted.length === need) {
        running += counted.reduce((a, b) => a + b, 0);
        total = running;
      }
    }
    if (total === null) open = false;
    return { marks: marksFor(frame.rolls), total, complete: frame.complete };
  });
}

/** Latest known cumulative score. */
export function currentTotal(rolls) {
  return scoresheet(rolls).reduce((t, f) => f.total ?? t, 0);
}

/** Where a player is: frame index, ball within the frame, pins standing, and whether the game is over. */
export function position(rolls) {
  const frames = split(rolls);
  const f = frames.findIndex((x) => !x.complete);
  if (f === -1) return { over: true, frame: FRAMES - 1, ball: 0, standing: 0 };
  const own = frames[f].rolls;
  let standing = 10;
  for (const p of own) {
    standing -= p;
    if (standing === 0) standing = 10;
  }
  return { over: false, frame: f, ball: own.length, standing };
}

// Pins that count as neighbours. Pairs directly in line (1-5, 2-8, 3-9) hide one
// another, so leaving them is a "sleeper", not a split.
const NEXT = [[1, 2], [1, 3], [2, 3], [2, 4], [2, 5], [3, 5], [3, 6], [4, 5], [5, 6], [4, 7], [4, 8], [5, 8], [5, 9], [6, 9], [6, 10], [7, 8], [8, 9], [9, 10], [1, 5], [2, 8], [3, 9]];

/** True when the pins left by a first ball are a split. `standing` holds pin numbers 1-10. */
export function isSplit(standing) {
  if (standing.length < 2 || standing.includes(1)) return false;
  const seen = new Set([standing[0]]);
  const queue = [standing[0]];
  while (queue.length) {
    const p = queue.pop();
    for (const [a, b] of NEXT) {
      const q = a === p ? b : b === p ? a : 0;
      if (q && standing.includes(q) && !seen.has(q)) {
        seen.add(q);
        queue.push(q);
      }
    }
  }
  return seen.size < standing.length;
}

const STREAK = ['Strike!', 'Double!', 'Turkey!', 'Four-bagger!', 'Five-bagger!', 'Six pack!', 'Seven in a row!', 'Eight in a row!', 'Nine in a row!', 'Ten in a row!', 'Eleven in a row!', 'Perfect game!'];

/** What the alley shouts after the last roll in `rolls`. */
export function callFor(rolls, standingAfter, gutter) {
  const before = position(rolls.slice(0, -1));
  const pins = rolls.at(-1);
  if (pins === before.standing) {
    if (before.standing < 10 || (before.ball === 1 && before.frame < FRAMES - 1)) return 'Spare!';
    // In the tenth, 0 then 10 is a spare too.
    if (before.frame === FRAMES - 1 && before.ball > 0 && rolls.at(-2) !== 10 && before.standing === 10 && rolls.at(-2) === 0) return 'Spare!';
    let run = 0;
    for (let i = rolls.length - 1; i >= 0 && rolls[i] === 10; i--) run++;
    return STREAK[Math.min(run, 12) - 1];
  }
  if (pins === 0) return gutter ? 'Gutter ball' : 'Missed';
  if (before.standing === 10 && isSplit(standingAfter)) return `${pins}, split`;
  return String(pins);
}
