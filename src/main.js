import { position, callFor, currentTotal } from './scoring.js';
import { Sound } from './audio.js';
import { VisualsPanel } from './panel.js';
import { Menu } from './menu.js';
import { BALLS, hookWord, mass, pace } from './balls.js';
import { LEVELS, RIVALS, planThrow } from './computer.js';
import { $, drawSheet, drawPins, shout, hint, drawNames, drawResult } from './ui.js';

const COLORS = ['#ff4b57', '#25d5e8', '#ffc13b', '#a57bff'];
const ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const KEY = 'tenpin.v1';
const DEG = Math.PI / 180;
const SWING = 2.2 * DEG; // the aimer swings this far each way: just past both gutters
const PERIOD = 1.9; // seconds there and back
const RIVAL = { aim: 1.5, hold: 0.75, z: 0.6 }; // how long a computer player aims and charges, and where it stands

// ------------------------------------------------------------- saved between visits
const store = {
  read() {
    try { return JSON.parse(localStorage.getItem(KEY)) ?? {}; } catch { return {}; }
  },
  write(patch) {
    try { localStorage.setItem(KEY, JSON.stringify({ ...store.read(), ...patch })); } catch { /* private window: play on without saving */ }
  },
};
const saved = store.read();

const sound = new Sound();
sound.muted = !!saved.muted;
sound.musicOff = !!saved.musicOff;
let view;
let lane;
let DT;
let panel;
let menu;
let game = null; // { players: [{ name, color, rolls, ball, cpu? }], turn, standing }
let phase = 'menu'; // menu | place | aim | charge | cpu | roll | machine
const shot = { x: 0, z: 0.7, angle: 0, spin: 0 };
let power = 0;
let held = 0;
let clock = 0; // drives the aimer
let eyeX = 0; // the camera leans with the ball, but only once it is put down
let carried = false; // the ball is under a finger
let before = 10;
let after = null; // what to do once the machine has finished
let plan = null; // a computer player's throw
let planT = 0;
let fast = false; // skipping through the computer's turn

const screen = (name) => { document.body.dataset.screen = name; };
const who = () => game.players[game.turn];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// ------------------------------------------------------------- turns
function startGame(state) {
  game = state;
  fast = false;
  game.players.forEach((p, i) => { p.ball ??= i; });
  lane.removeBall();
  lane.cycle = null;
  lane.rack(game.standing.length === 10 ? null : game.standing);
  shot.x = 0;
  shot.z = 0.7;
  screen('play');
  resize();
  beginTurn();
}

function showScores(standing) {
  drawSheet(game.players, game.turn, standing);
  view.screens.show(0, game.players, game.turn);
}

function beginTurn() {
  const p = who();
  power = 0;
  carried = false;
  shot.spin = 0;
  lane.removeBall();
  view.tray.give(p.ball);
  view.setColor(BALLS[p.ball].color);
  showScores(game.standing);
  document.body.classList.toggle('cpu', !!p.cpu);
  if (p.cpu) {
    phase = 'cpu';
    plan = planThrow(p.cpu, game.standing, p.ball);
    planT = -0.7;
    hint(`${p.name} is up`);
  } else {
    fast = false;
    phase = 'place';
    tellBall();
  }
}

function tellBall() {
  const b = BALLS[who().ball];
  hint('Drag the ball to place it', `${b.name}, ${b.lb} lb, ${hookWord(b)}. Tap the tray to swap.`);
}

/** The ball is down: start the aimer. */
function place() {
  if (phase !== 'place') return;
  carried = false;
  phase = 'aim';
  clock = Math.random() * PERIOD;
  sound.tap();
  hint('Press and hold when the aim is right', 'Drag the ball to move it again.');
}

function charge() {
  if (phase !== 'aim') return;
  sound.unlock();
  phase = 'charge';
  held = 0;
  shot.spin = 0;
  sound.lock();
  hint('Let go to bowl', 'Slide sideways to curve it.');
}

function throwIt(t) {
  phase = 'roll';
  before = lane.standing.length;
  view.startThrow();
  const b = BALLS[who().ball];
  lane.throwBall({ ...t, speed: pace(b, t.power), mass: mass(b), hook: b.hook });
  if (fast) return;
  sound.release();
  view.spark('release', 0, view.ball.position);
}

function release() {
  if (phase !== 'charge') return;
  // Nobody repeats a shot perfectly, and forcing it costs accuracy.
  const wobble = (Math.random() + Math.random() + Math.random() - 1.5) * (0.12 + Math.max(0, power - 0.85) * 4);
  hint('');
  throwIt({ x: shot.x, z: shot.z, angle: shot.angle + wobble * DEG, spin: shot.spin, power });
}

function cancelCharge() {
  if (phase !== 'charge') return;
  phase = 'place';
  place();
}

/** Swaps the ball in hand for one on the tray. */
function swapBall(j) {
  if ((phase !== 'place' && phase !== 'aim') || view.tray.busy) return;
  if (!view.tray.swap(j, view.ball.position, () => view.setColor(BALLS[j].color))) return;
  who().ball = j;
  sound.tap();
  phase = 'place';
  carried = false;
  tellBall();
}

function scoreThrow() {
  const p = who();
  const standing = lane.standing;
  const from = position(p.rolls);
  p.rolls.push(before - standing.length);
  const text = callFor(p.rolls, standing, lane.ball.gutter);
  const cleared = standing.length === 0;
  if (!fast) {
    shout(text);
    if (cleared) {
      sound.cheer(before === 10);
      view.flash(0, 1.4);
    }
    if (cleared || lane.ball.gutter) view.screens.flash(0, text, cleared ? '#ff3f97' : '#2f7fd8');
  }
  showScores(standing);

  const to = position(p.rolls);
  const turnOver = to.over || to.frame !== from.frame;
  const fresh = turnOver || cleared;
  const over = game.players.every((q) => position(q.rolls).over);
  const next = turnOver ? (game.turn + 1) % game.players.length : game.turn;
  store.write({ game: over ? null : { ...game, turn: next, standing: fresh ? ALL : standing } });
  phase = 'machine';
  hint('');
  after = () => {
    if (over) return finish();
    game.turn = next;
    game.standing = fresh ? ALL : standing;
    if (turnOver && game.players.length > 1 && (!fast || !game.players[next].cpu)) shout(game.players[next].cpu ? game.players[next].name : game.players.filter((q) => !q.cpu).length > 1 ? game.players[next].name : 'Your turn');
    beginTurn();
  };
  if (fast) {
    lane.rack(fresh ? null : standing);
    lane.removeBall();
  } else lane.startCycle(fresh);
}

function finish() {
  phase = 'menu';
  fast = false;
  hint('');
  const people = game.players.filter((p) => !p.cpu);
  const top = Math.max(...people.map((p) => currentTotal(p.rolls)));
  const old = store.read().best ?? 0;
  store.write({ best: Math.max(top, old) });
  drawResult(game.players, Math.max(top, old), top > old);
  clearLane();
  if (!game.players.some((p) => p.cpu) || top >= Math.max(...game.players.map((p) => currentTotal(p.rolls)))) sound.cheer(true);
  screen('result');
  resize();
}

function clearLane() {
  document.body.classList.remove('cpu');
  view.ball.visible = false;
  lane.removeBall();
  lane.cycle = null;
  lane.rack();
}

const choice = (name) => document.querySelector(`input[name=${name}]:checked`).value;
function newPlayers() {
  const mode = choice('mode');
  const count = mode === 'cpu' ? 1 : +choice('n');
  const names = Array.from({ length: count }, (_, i) => $(`name${i}`).value.trim());
  store.write({ names, mode, level: choice('level'), rivals: +choice('r') });
  const people = names.map((n, i) => ({ name: n || (count === 1 ? 'You' : `Player ${i + 1}`), color: COLORS[i], rolls: [], ball: i }));
  if (mode !== 'cpu') return people;
  const start = Math.floor(Math.random() * RIVALS.length);
  const rivals = Array.from({ length: +choice('r') }, (_, i) => ({ name: RIVALS[(start + i) % RIVALS.length], color: COLORS[i + 1], rolls: [], ball: 1 + i, cpu: choice('level') }));
  return [...people, ...rivals];
}

function showSetup() {
  phase = 'menu';
  game = null;
  fast = false;
  hint('');
  $('resume').hidden = !store.read().game;
  clearLane();
  view.screens.show(0, null);
  screen('setup');
  resize();
}

function rematch() {
  startGame({ players: game.players.map((p) => ({ ...p, rolls: [] })), turn: 0, standing: ALL });
}

// ------------------------------------------------------------- controls
function moveBall(x, z) {
  shot.x = clamp(x, -0.4, 0.4);
  shot.z = clamp(z, 0.15, 1.3);
}

function bindControls() {
  const canvas = $('view');
  let grab = null; // { id, dx, dz } while carrying, { id, x } while charging
  const floor = (e) => view.floorAt(e.clientX, e.clientY, innerWidth, innerHeight, 0.1);
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button || grab || (phase !== 'place' && phase !== 'aim')) return;
    sound.unlock();
    const ball = view.trayBallAt(e.clientX, e.clientY, innerWidth, innerHeight);
    if (ball !== null) return swapBall(ball);
    if (view.tray.busy) return;
    const s = view.ballOnScreen(innerWidth, innerHeight);
    const onBall = Math.hypot(e.clientX - s.x, e.clientY - s.y) < Math.max(46, s.scale * 0.19);
    canvas.setPointerCapture(e.pointerId);
    if (phase === 'place' || onBall) {
      const p = floor(e);
      if (!p) return;
      if (phase === 'aim') { phase = 'place'; tellBall(); }
      carried = true;
      grab = { id: e.pointerId, dx: shot.x - p.x, dz: shot.z - p.z };
    } else {
      grab = { id: e.pointerId, x: e.clientX };
      charge();
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (grab?.id !== e.pointerId) return;
    if (carried) {
      const p = floor(e);
      if (p) moveBall(p.x + grab.dx, p.z + grab.dz);
    } else if (phase === 'charge') shot.spin = clamp((e.clientX - grab.x) / Math.min(innerWidth * 0.3, 160), -1, 1);
  });
  canvas.addEventListener('pointerup', (e) => {
    if (grab?.id !== e.pointerId) return;
    grab = null;
    if (carried) place();
    else release();
  });
  canvas.addEventListener('pointercancel', (e) => {
    if (grab?.id !== e.pointerId) return;
    grab = null;
    if (carried) place();
    else cancelCharge();
  });
  // Without this a curved throw counts as a flick, and the browser swallows the next tap.
  canvas.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  addEventListener('keydown', (e) => {
    if (document.body.dataset.screen !== 'play' || menu.open || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'Escape' || e.code === 'KeyM') { cancelCharge(); return menu.show('main'); }
    if (e.code === 'KeyV') { cancelCharge(); return menu.show('visuals'); }
    if (e.target.closest?.('button')) return;
    const side = { ArrowLeft: -1, ArrowRight: 1 }[e.code];
    if (e.code === 'Space' || e.code === 'Enter') {
      e.preventDefault();
      if (e.repeat) return;
      if (phase === 'place') place();
      else if (e.code === 'Space') charge();
    } else if (side) {
      e.preventDefault();
      if (phase === 'charge') shot.spin = clamp(shot.spin + side * 0.12, -1, 1);
      else if (phase === 'place' || phase === 'aim') moveBall(shot.x + side * 0.02, shot.z);
    } else if (e.code === 'KeyB' && !e.repeat && (phase === 'place' || phase === 'aim')) swapBall((who().ball + 1) % BALLS.length);
  });
  addEventListener('keyup', (e) => {
    if (e.code !== 'Space' || phase !== 'charge' || grab) return;
    e.preventDefault();
    release();
  });
  addEventListener('blur', () => { grab = null; cancelCharge(); });

  $('skip').addEventListener('click', () => { fast = true; hint('Skipping ahead'); });
  const drawPlayers = () => {
    const cpu = choice('mode') === 'cpu';
    $('versus').hidden = !cpu;
    $('count').hidden = cpu;
    const names = [...$('names').children].map((i) => i.value);
    drawNames(cpu ? 1 : +choice('n'), [...names, ...(store.read().names ?? []).slice(names.length)], COLORS);
    resize();
  };
  $('setup').addEventListener('change', (e) => { if (e.target.type === 'radio') drawPlayers(); });
  $('setup').addEventListener('submit', (e) => {
    e.preventDefault();
    sound.unlock();
    startGame({ players: newPlayers(), turn: 0, standing: ALL });
  });
  $('resume').addEventListener('click', () => { sound.unlock(); startGame(store.read().game); });
  $('again').addEventListener('click', rematch);
  $('change').addEventListener('click', showSetup);
  for (const [name, value] of [['mode', saved.mode], ['level', saved.level], ['r', saved.rivals], ['n', saved.mode === 'friends' ? saved.names?.length : null]]) {
    const box = value && document.querySelector(`input[name=${name}][value="${value}"]`);
    if (box) box.checked = true;
  }
  drawNames(1, saved.names ?? [], COLORS);
  drawPlayers();
}

// ------------------------------------------------------------- loop
function resize() {
  view.resize(innerWidth, innerHeight);
  if (phase === 'menu') view.cardTop = clamp($('card').offsetTop / innerHeight, 0.15, 0.9);
}

let last = 0;
let acc = 0;
function frame(now) {
  requestAnimationFrame(frame);
  if (!debug.paused) {
    panel.frame((now - last) / 1000);
    tick(Math.min((now - last) / 1000, 0.05));
  }
  last = now;
}

/** Runs the computer's turn as quickly as the device can, a slice per frame. */
function rush() {
  const until = performance.now() + 14;
  while (fast && performance.now() < until) {
    if (phase === 'cpu') throwIt({ ...plan, z: RIVAL.z });
    else if (phase === 'roll') { for (let i = 0; i < 20 && phase === 'roll'; i++) { lane.step(); if (lane.settled) scoreThrow(); } }
    else if (phase === 'machine') { lane.cycle = null; after(); }
    else break;
  }
}

function tick(dt, draw = true) {
  if (fast && phase === 'machine' && lane.cycle) { // skipped while the machine was running
    const { standing } = lane;
    lane.rack(lane.cycle.fresh ? null : standing);
    lane.removeBall();
    lane.cycle = null;
  }
  if (fast) rush();
  else {
    acc += dt;
    while (acc >= DT) {
      acc -= DT;
      if (phase === 'roll' || phase === 'machine') lane.step();
      if (phase === 'roll' && lane.settled) scoreThrow();
      if (phase === 'machine' && !lane.cycle) after();
    }
  }
  const mine = phase === 'place' || phase === 'aim' || phase === 'charge';
  if (phase === 'aim') {
    clock += dt;
    shot.angle = SWING * Math.sin((clock / PERIOD) * Math.PI * 2);
  }
  if (phase === 'charge') {
    held += dt;
    const t = held % 2;
    power = t < 1 ? t : 2 - t;
  }
  if (!carried) eyeX = mine ? shot.x : 0;
  view.live(dt);
  view.sync(lane);
  if (mine) view.placeBall(shot.x, shot.z + (phase === 'charge' ? 0.25 * power : 0), shot.spin, dt, carried ? 0.13 : 0);
  else if (phase === 'cpu' && !fast) rivalAims(dt);
  else if (!lane.ball) view.ball.visible = false;
  if (phase !== 'cpu' || fast) view.setGuide(shot.x, shot.z, shot.angle, shot.spin, { place: 'place', aim: 'aim', charge: 'locked' }[phase] ?? null, power);
  gauge();
  if (phase === 'roll' && !fast) drawLiveBall();
  else sound.roll(0, false);
  sound.update();
  const t = lane.cycle?.t ?? 0;
  view.moveCamera(phase === 'menu' ? 'lobby' : mine || fast || phase === 'cpu' || (phase === 'machine' && t > 2.4) ? 'stand' : phase === 'roll' ? 'follow' : 'pins', dt, eyeX);
  if (draw) view.render(dt);
}

/** A computer player's throw, seen the way yours is: ball down, aimer swinging, hold, let go. */
function rivalAims(dt) {
  planT += dt;
  const charged = clamp((planT - RIVAL.aim) / RIVAL.hold, 0, 1);
  const locked = planT >= RIVAL.aim;
  power = plan.power * charged;
  // The swing is timed to arrive at the angle it has picked.
  const angle = locked ? plan.angle : plan.angle * Math.max(0, planT / RIVAL.aim) + SWING * Math.sin(((planT - RIVAL.aim) / PERIOD) * Math.PI * 2);
  view.placeBall(plan.x, RIVAL.z + 0.25 * power, plan.spin, dt);
  view.setGuide(plan.x, RIVAL.z, angle, locked ? plan.spin : 0, planT < 0 ? 'place' : locked ? 'locked' : 'aim', power);
  if (charged >= 1) throwIt({ ...plan, z: RIVAL.z });
}

/** Power ring round the ball while it is held. */
function gauge() {
  const g = $('power');
  g.hidden = phase !== 'charge' && !(phase === 'cpu' && !fast && planT >= RIVAL.aim);
  if (g.hidden) return;
  const s = view.ballOnScreen(innerWidth, innerHeight);
  g.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -50%)`;
  g.style.setProperty('--power', power);
  g.classList.toggle('hot', power > 0.85);
}

let shown = '';
function drawLiveBall() {
  const v = lane.ball.body.linvel();
  const on = lane.ball.body.translation().z > -19.1;
  sound.roll(on ? Math.hypot(v.x, v.z) : 0, lane.ball.gutter);
  const up = lane.standing;
  if (up.join() !== shown) drawPins(up);
  shown = up.join();
}

// ------------------------------------------------------------- boot
async function boot() {
  const bar = $('bar');
  try {
    const [{ default: RAPIER }, physics, { AlleyView }] = await Promise.all([import('../vendor/rapier/rapier.js'), import('./physics.js'), import('./scene.js')]);
    bar.value = 0.2;
    await RAPIER.init();
    DT = physics.DT;
    lane = new physics.BowlingLane(RAPIER, (kind, speed) => {
      if (fast) return;
      sound.hit(kind, speed);
      if (lane.ball) view.spark(kind, speed, lane.ball.body.translation());
    });
    // The screens over the lanes are drawn with the page's own fonts.
    const fonts = Promise.race([Promise.all(['700 27px "Barlow Semi Condensed"', '600 27px "Barlow Semi Condensed"', '90px Yellowtail'].map((f) => document.fonts.load(f))), new Promise((r) => setTimeout(r, 2500))]).catch(() => {});
    view = new AlleyView($('view'));
    await Promise.all([fonts, view.load('assets/', (f) => { bar.value = 0.2 + 0.8 * f; })]);
    view.onOther = (what, l, value) => (what === 'hit' ? sound.far(l.lane, value) : value && sound.farCheer(l.lane));
    document.fonts.ready.then(() => view.screens.redraw());
  } catch (err) {
    console.error(err);
    bar.hidden = true;
    $('loadtext').textContent = 'The alley could not open. This game needs a browser with WebGL turned on. Try reloading, or another browser.';
    return;
  }
  addEventListener('resize', resize);
  panel = new VisualsPanel(saved.visuals, (on) => view.setEffects(on), (visuals) => store.write({ visuals }), () => view.ease(innerWidth, innerHeight));
  menu = new Menu(sound, { save: (patch) => store.write(patch), restart: rematch, quit: showSetup, opened: cancelCharge, visualsClosed: () => panel.compare(false) });
  bindControls();
  const hot = window.claude?.hot;
  hot?.snapshot?.(() => ({ playing: phase !== 'menu' }));
  showSetup();
  view.moveCamera('lobby', Infinity);
  requestAnimationFrame((t) => { last = t; frame(t); });
  hot?.ready?.((d) => { if (d?.playing && store.read().game) startGame(store.read().game); });
}
boot();

// Lets the browser test drive the game without waiting in real time.
export const debug = {
  paused: false, tick, shot, place, charge, release, moveBall, swapBall, LEVELS,
  state: () => ({ phase, game, power, lane, view, panel, menu, fast }),
  set: (o) => { if ('power' in o) power = o.power; if ('angle' in o) shot.angle = o.angle; if ('spin' in o) shot.spin = o.spin; if ('fast' in o) fast = o.fast; },
};
if (new URLSearchParams(location.search).has('debug')) window.tenpin = debug;
