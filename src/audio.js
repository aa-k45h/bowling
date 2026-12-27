// Every sound is synthesised, so there are no audio files to load.

export class Sound {
  constructor() {
    this.muted = false;
    this.musicOff = false;
    this.ctx = null;
  }

  /** Browsers only allow audio after a tap or key press, so call this from one. */
  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    try {
      const ctx = new AudioContext();
      this.ctx = ctx;
      this.out = ctx.createGain();
      this.out.gain.value = this.muted ? 0 : 0.8;
      const squash = ctx.createDynamicsCompressor();
      this.out.connect(squash).connect(ctx.destination);
      const n = ctx.sampleRate * 2;
      this.noise = ctx.createBuffer(1, n, ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
      // The rolling rumble runs all the time and is faded in with the ball's speed.
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      this.rumbleFilter = ctx.createBiquadFilter();
      this.rumbleFilter.type = 'lowpass';
      this.rumbleFilter.frequency.value = 160;
      this.rumble = ctx.createGain();
      this.rumble.gain.value = 0;
      src.connect(this.rumbleFilter).connect(this.rumble).connect(this.out);
      src.start();
      // A room full of people talking: band-limited noise that swells and fades.
      const talk = ctx.createBufferSource();
      talk.buffer = this.noise;
      talk.loop = true;
      talk.playbackRate.value = 0.6;
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = 420;
      band.Q.value = 0.7;
      const murmur = ctx.createGain();
      murmur.gain.value = 0.035;
      const swell = ctx.createOscillator();
      const depth = ctx.createGain();
      swell.frequency.value = 0.17;
      depth.gain.value = 0.014;
      swell.connect(depth).connect(murmur.gain);
      swell.start();
      talk.connect(band).connect(murmur).connect(this.out);
      talk.start();
      this.music = ctx.createGain();
      this.music.gain.value = this.musicOff ? 0 : 0.5;
      this.music.connect(this.out);
      this.beat = 0;
      this.next = ctx.currentTime + 0.2;
    } catch {
      this.ctx = null;
    }
  }

  setMuted(m) {
    this.muted = m;
    if (this.ctx) this.out.gain.setTargetAtTime(m ? 0 : 0.8, this.ctx.currentTime, 0.02);
  }

  setMusicOff(off) {
    this.musicOff = off;
    if (this.ctx) this.music.gain.setTargetAtTime(off ? 0 : 0.5, this.ctx.currentTime, 0.1);
  }

  #note(freq, at, length, gain, type, cut) {
    const { ctx } = this;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(cut, at);
    f.frequency.exponentialRampToValueAtTime(cut * 0.35, at + length);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(gain, at + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, at + length);
    o.connect(f).connect(g).connect(this.music);
    o.start(at);
    o.stop(at + length + 0.02);
  }

  /** Call every frame: keeps a quiet synth loop scheduled a moment ahead. */
  update() {
    if (!this.ctx || this.muted || this.musicOff || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (this.next < now - 0.5) this.next = now + 0.05; // the tab was asleep
    const step = 60 / 104 / 2;
    while (this.next < now + 0.18) {
      const i = this.beat % 64;
      const root = [57, 53, 48, 55][i >> 4]; // A minor, F, C, G
      const hz = (n) => 440 * 2 ** ((n - 69) / 12);
      this.#note(hz(root - 12 + (i % 4 === 3 ? 12 : 0)), this.next, step * 0.9, 0.13, 'sawtooth', 420);
      const third = root === 57 ? 3 : 4;
      if (i % 16 === 0) for (const n of [0, third, 7]) this.#note(hz(root + 12 + n), this.next, step * 15, 0.028, 'sawtooth', 1100);
      if ([0, 3, 6, 10, 12].includes(i % 16) && (this.beat >> 6) % 2) this.#note(hz(root + 24 + [0, 7, third, 12, 7][[0, 3, 6, 10, 12].indexOf(i % 16)]), this.next, step * 1.6, 0.03, 'triangle', 3000);
      if (i % 4 === 0) this.#note(52, this.next, 0.16, 0.24, 'sine', 300);
      this.beat++;
      this.next += step;
    }
  }

  /** A hit on another lane, quieter and to the side it came from. */
  far(lane, strength) {
    if (!this.ctx || this.muted) return;
    const { out } = this;
    const pan = this.ctx.createStereoPanner();
    pan.pan.value = Math.max(-0.9, Math.min(0.9, lane / 4));
    pan.connect(out);
    this.out = pan; // the usual voices, sent through the panner
    const v = (0.35 * (0.4 + 0.6 * strength)) / (1 + Math.abs(lane) * 0.45);
    for (let i = 0; i < 3; i++) this.#tone(700 + Math.random() * 700, 0.4 * v, 0.1, i * 0.035 + Math.random() * 0.03);
    this.#burst(900, 0.9, 1.2 * v, 0.22);
    this.out = out;
    setTimeout(() => pan.disconnect(), 1500);
  }

  /** People on another lane enjoying a strike. */
  farCheer(lane) {
    if (!this.ctx || this.muted) return;
    this.#crowd(0.10 / (1 + Math.abs(lane) * 0.4), 0.9);
  }

  #crowd(gain, length) {
    const { ctx } = this;
    const t = ctx.currentTime;
    for (const [f, k] of [[700, 1], [1250, 0.7]]) {
      const s = ctx.createBufferSource();
      s.buffer = this.noise;
      s.loop = true;
      const b = ctx.createBiquadFilter();
      b.type = 'bandpass';
      b.frequency.setValueAtTime(f * 0.8, t);
      b.frequency.linearRampToValueAtTime(f * 1.15, t + length * 0.35);
      b.Q.value = 2.2;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain * k, t + 0.12);
      g.gain.exponentialRampToValueAtTime(0.0001, t + length);
      s.connect(b).connect(g).connect(this.out);
      s.start(t, Math.random());
      s.stop(t + length + 0.05);
    }
  }

  /** Ball put down, or swapped on the tray. */
  tap() {
    if (!this.ctx) return;
    this.#tone(130, 0.35, 0.12, 0, 'sine');
    this.#burst(500, 1, 0.2, 0.05);
  }

  /** The aim is locked. */
  lock() {
    if (!this.ctx) return;
    this.#tone(660, 0.12, 0.09, 0, 'sine');
    this.#tone(990, 0.12, 0.12, 0.05, 'sine');
  }

  /** @param speed ball speed in m/s, 0 when there is no ball  @param inGutter hollower tone */
  roll(speed, inGutter) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.rumble.gain.setTargetAtTime(Math.min(speed / 9, 1) * (inGutter ? 0.75 : 0.5), t, 0.06);
    this.rumbleFilter.frequency.setTargetAtTime(inGutter ? 330 : 90 + speed * 16, t, 0.06);
  }

  #burst(freq, q, gain, length, type = 'bandpass') {
    const { ctx } = this;
    const t = ctx.currentTime;
    const s = ctx.createBufferSource();
    s.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + length);
    s.connect(f).connect(g).connect(this.out);
    s.start(t, Math.random(), length);
  }

  #tone(freq, gain, length, delay = 0, type = 'triangle') {
    const { ctx } = this;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + length);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + length + 0.02);
  }

  hit(kind, speed) {
    if (!this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    if (now - (this.last ?? 0) < 0.008) return; // pins collide in clusters; a few clacks are enough
    this.last = now;
    const v = Math.min(speed / 8, 1);
    if (v < 0.03) return;
    const wob = 0.85 + Math.random() * 0.35;
    if (kind === 'pin-ball') {
      this.#burst(900 * wob, 1.2, 1.1 * v, 0.12);
      this.#tone(620 * wob, 0.5 * v, 0.13);
      this.#tone(150, 0.5 * v, 0.14, 0, 'sine');
    } else if (kind === 'pin-pin') {
      this.#tone(1150 * wob, 0.4 * v, 0.09);
      this.#burst(2100 * wob, 2.5, 0.8 * v, 0.06);
    } else if (kind === 'pin-wood') {
      this.#burst(480 * wob, 1.6, 0.6 * v, 0.1);
      this.#tone(330 * wob, 0.22 * v, 0.09);
    } else if (kind === 'ball-gutter') {
      this.#burst(220, 1, 0.9, 0.22, 'lowpass');
      this.#tone(82, 0.6, 0.25, 0, 'sine');
    } else if (kind === 'ball-pit') this.#burst(130, 0.8, 1.2 * v, 0.3, 'lowpass');
  }

  /** Release thud as the ball lands on the boards. */
  release() {
    if (!this.ctx) return;
    this.#tone(95, 0.5, 0.16, 0, 'sine');
    this.#burst(300, 0.8, 0.3, 0.1, 'lowpass');
  }

  /** A little vibraphone figure for strikes and spares. */
  cheer(big) {
    if (!this.ctx) return;
    this.#crowd(big ? 0.5 : 0.25, big ? 2 : 1.2);
    (big ? [523, 659, 784, 1047, 1319] : [523, 659, 784]).forEach((f, i) => this.#tone(f, 0.22, 0.7, i * 0.085, 'sine'));
  }
}
