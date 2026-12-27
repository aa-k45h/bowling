import { position, callFor, currentTotal } from './scoring.js';
import { Sound } from './audio.js';
import { VisualsPanel } from './panel.js';
import { $, drawSheet, drawPins, shout, drawNames, drawResult } from './ui.js';

const COLORS = ['#d8222c', '#12a5a0', '#f0ad1e', '#6b4fc4'];
const ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const KEY = 'tenpin.v1';
const DEG = Math.PI / 180;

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
let view;
let lane;
let DT;
let panel;
let game = null; // { players: [{ name, color, rolls }], turn, standing }
let phase = 'menu'; // menu | aim | charge | roll | machine
const shot = { x: 0, angle: 0, spin: 0 };
let power = 0;
let held = 0;
let before = 10;
let after = null; // what to do once the machine has finished

const screen = (name) => { document.body.dataset.screen = name; };

// ------------------------------------------------------------- turns
function startGame(state) {
  game = state;
  phase = 'aim';
  lane.removeBall();
  lane.cycle = null;
  lane.rack(game.standing.length === 10 ? null : game.standing);
  screen('play');
  resize();
  beginTurn();
}

function beginTurn() {
  phase = 'aim';
  power = 0;
  lane.removeBall();
  view.setColor(game.players[game.turn].color);
  drawSheet(game.players, game.turn, game.standing);
  $('controls').classList.remove('busy');
  $('bowl').style.setProperty('--power', 0);
}

function release() {
  if (phase !== 'charge') return;
  // Nobody repeats a shot perfectly, and forcing it costs accuracy.
  const wobble = (Math.random() + Math.random() + Math.random() - 1.5) * (0.12 + Math.max(0, power - 0.85) * 4);
  phase = 'roll';
  before = lane.standing.length;
  view.startThrow();
  lane.throwBall({ x: shot.x, z: view.ball.position.z, angle: (shot.angle + wobble) * DEG, spin: shot.spin, speed: 5.6 + 3.9 * power });
  sound.release();
  view.spark('release', 0, view.ball.position);
  $('controls').classList.add('busy');
  $('bowl').classList.remove('hot');
}

function scoreThrow() {
  const p = game.players[game.turn];
  const standing = lane.standing;
  const from = position(p.rolls);
  p.rolls.push(before - standing.length);
  const text = callFor(p.rolls, standing, lane.ball.gutter);
  shout(text);
  if (standing.length === 0) sound.cheer(before === 10);
  drawSheet(game.players, game.turn, standing);

  const to = position(p.rolls);
  const turnOver = to.over || to.frame !== from.frame;
  const fresh = turnOver || standing.length === 0;
  const over = game.players.every((q) => position(q.rolls).over);
  const next = turnOver ? (game.turn + 1) % game.players.length : game.turn;
  store.write({ game: over ? null : { ...game, turn: next, standing: fresh ? ALL : standing } });
  phase = 'machine';
  lane.startCycle(fresh);
  after = () => {
    if (over) return finish();
    game.turn = next;
    game.standing = fresh ? ALL : standing;
    if (turnOver && game.players.length > 1) shout(game.players[next].name);
    beginTurn();
  };
}

function finish() {
  phase = 'menu';
  const top = Math.max(...game.players.map((p) => currentTotal(p.rolls)));
  const old = store.read().best ?? 0;
  store.write({ best: Math.max(top, old) });
  drawResult(game.players, Math.max(top, old), top > old);
  view.ball.visible = false;
  screen('result');
  resize();
}

function newPlayers() {
  const count = +document.querySelector('input[name=n]:checked').value;
  const names = Array.from({ length: count }, (_, i) => $(`name${i}`).value.trim());
  store.write({ names });
  return names.map((n, i) => ({ name: n || `Player ${i + 1}`, color: COLORS[i], rolls: [] }));
}

function showSetup() {
  phase = 'menu';
  game = null;
  const s = store.read();
  $('resume').hidden = !s.game;
  view.ball.visible = false;
  lane.removeBall();
  lane.cycle = null;
  lane.rack();
  screen('setup');
  resize();
}

// ------------------------------------------------------------- controls
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
function setShot(patch) {
  if (phase !== 'aim' && phase !== 'charge') return;
  if ('x' in patch) shot.x = clamp(patch.x, -0.4, 0.4);
  if ('angle' in patch) shot.angle = clamp(patch.angle, -3, 3);
  if ('spin' in patch) shot.spin = clamp(patch.spin, -1, 1);
  $('stand').value = shot.x;
  $('aim').value = shot.angle;
  $('spin').value = shot.spin;
}
function charge() {
  if (phase !== 'aim') return;
  sound.unlock();
  phase = 'charge';
  held = 0;
}

function bindControls() {
  $('stand').addEventListener('input', (e) => setShot({ x: +e.target.value }));
  $('aim').addEventListener('input', (e) => setShot({ angle: +e.target.value }));
  $('spin').addEventListener('input', (e) => setShot({ spin: +e.target.value }));

  const b = $('bowl');
  b.addEventListener('pointerdown', (e) => { if (e.button) return; b.setPointerCapture(e.pointerId); charge(); });
  b.addEventListener('pointerup', release);
  b.addEventListener('pointercancel', () => { if (phase === 'charge') beginTurn(); });
  b.addEventListener('contextmenu', (e) => e.preventDefault());

  const canvas = $('view');
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (phase !== 'aim') return;
    canvas.setPointerCapture(e.pointerId);
    const s = view.ballOnScreen(innerWidth, innerHeight);
    const onBall = Math.hypot(e.clientX - s.x, e.clientY - s.y) < Math.max(44, s.scale * 0.2);
    drag = { onBall, x: e.clientX, from: onBall ? shot.x : shot.angle, scale: s.scale };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    setShot(drag.onBall ? { x: drag.from + dx / drag.scale } : { angle: drag.from + dx * 0.014 });
  });
  for (const t of ['pointerup', 'pointercancel']) canvas.addEventListener(t, () => { drag = null; });

  const keys = { KeyA: () => ({ angle: shot.angle - 0.1 }), KeyD: () => ({ angle: shot.angle + 0.1 }), KeyQ: () => ({ spin: shot.spin - 0.1 }), KeyE: () => ({ spin: shot.spin + 0.1 }), ArrowLeft: () => ({ x: shot.x - 0.02 }), ArrowRight: () => ({ x: shot.x + 0.02 }) };
  addEventListener('keydown', (e) => {
    if (document.body.dataset.screen !== 'play' || e.ctrlKey || e.metaKey || e.altKey) return;
    const other = e.target.closest?.('#corner button');
    if (e.code === 'Space' && !other) {
      e.preventDefault();
      if (!e.repeat) charge();
    } else if (keys[e.code] && !(e.target.type === 'range' && e.code.startsWith('Arrow'))) {
      e.preventDefault();
      setShot(keys[e.code]());
    }
  });
  addEventListener('keyup', (e) => {
    if (e.code !== 'Space' || phase !== 'charge') return;
    e.preventDefault();
    release();
  });
  addEventListener('blur', () => { if (phase === 'charge') beginTurn(); });

  $('controls').addEventListener('submit', (e) => e.preventDefault());
  const showMute = () => { $('mute').textContent = sound.muted ? 'Sound off' : 'Sound on'; $('mute').setAttribute('aria-pressed', sound.muted); };
  showMute();
  $('mute').addEventListener('click', () => { sound.unlock(); sound.setMuted(!sound.muted); store.write({ muted: sound.muted }); showMute(); });
  $('quit').addEventListener('click', showSetup);

  $('count').addEventListener('change', (e) => {
    const names = [...$('names').children].map((i) => i.value);
    drawNames(+e.target.value, [...names, ...(store.read().names ?? []).slice(names.length)], COLORS);
  });
  $('setup').addEventListener('submit', (e) => {
    e.preventDefault();
    sound.unlock();
    setShotDefaults();
    startGame({ players: newPlayers(), turn: 0, standing: ALL });
  });
  $('resume').addEventListener('click', () => { sound.unlock(); setShotDefaults(); startGame(store.read().game); });
  $('again').addEventListener('click', () => {
    setShotDefaults();
    startGame({ players: game.players.map((p) => ({ ...p, rolls: [] })), turn: 0, standing: ALL });
  });
  $('change').addEventListener('click', showSetup);
}
function setShotDefaults() {
  phase = 'aim';
  setShot({ x: 0, angle: 0, spin: 0 });
}

// ------------------------------------------------------------- loop
function resize() {
  view.resize(innerWidth, innerHeight);
  if (phase === 'menu') view.cardTop = clamp($('card').offsetTop / innerHeight, 0.3, 0.8);
}

let last = 0;
let acc = 0;
function frame(now) {
  requestAnimationFrame(frame);
  if (!debug.paused) panel.frame((now - last) / 1000);
  if (!debug.paused) tick(Math.min((now - last) / 1000, 0.05));
  last = now;
}

function tick(dt, draw = true) {
  acc += dt;
  while (acc >= DT) {
    acc -= DT;
    if (phase === 'roll' || phase === 'machine') lane.step();
    if (phase === 'roll' && lane.settled) scoreThrow();
    if (phase === 'machine' && !lane.cycle) after();
  }
  if (phase === 'charge') {
    held += dt;
    const t = (held / 1.15) % 2;
    power = t < 1 ? t : 2 - t;
    $('bowl').style.setProperty('--power', power);
    $('bowl').classList.toggle('hot', power > 0.85);
  }
  const aiming = phase === 'aim' || phase === 'charge';
  view.sync(lane);
  if (aiming) view.placeBall(shot.x, phase === 'charge' ? 0.1 + 0.35 * power : 0.1, shot.spin, dt);
  else if (!lane.ball) view.ball.visible = false;
  view.setGuide(shot.x, shot.angle * DEG, aiming);
  if (phase === 'roll') drawLiveBall();
  else sound.roll(0, false);
  const t = lane.cycle?.t ?? 0;
  view.moveCamera(phase === 'menu' ? 'sign' : aiming || (phase === 'machine' && t > 2.4) ? 'stand' : phase === 'roll' ? 'follow' : 'pins', dt, aiming ? shot.x : 0);
  if (draw) view.render(dt);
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
      sound.hit(kind, speed);
      if (lane.ball) view.spark(kind, speed, lane.ball.body.translation());
    });
    view = new AlleyView($('view'));
    await view.load('assets/', (f) => { bar.value = 0.2 + 0.8 * f; });
  } catch (err) {
    console.error(err);
    bar.hidden = true;
    $('loadtext').textContent = 'The alley could not open. This game needs a browser with WebGL turned on. Try reloading, or another browser.';
    return;
  }
  addEventListener('resize', resize);
  bindControls();
  panel = new VisualsPanel(saved.visuals, (on) => view.setEffects(on), (visuals) => store.write({ visuals }));
  const hot = window.claude?.hot;
  hot?.snapshot?.(() => ({ playing: phase !== 'menu' }));
  const names = saved.names ?? [];
  if (names.length > 1) $(`n${Math.min(names.length, 4)}`).checked = true;
  drawNames(Math.max(1, names.length), names, COLORS);
  showSetup();
  requestAnimationFrame((t) => { last = t; frame(t); });
  hot?.ready?.((d) => { if (d?.playing && store.read().game) startGame(store.read().game); });
}
boot();

// Lets the browser test drive the game without waiting in real time.
export const debug = { paused: false, tick, shot, setShot, charge, release, state: () => ({ phase, game, power, lane, view, panel }), setPower: (p) => { power = p; } };
if (new URLSearchParams(location.search).has('debug')) window.tenpin = debug;
