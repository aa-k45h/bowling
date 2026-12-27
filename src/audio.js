// Every sound is synthesised, so there are no audio files to load.

export class Sound {
  constructor() {
    this.muted = false;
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
    } catch {
      this.ctx = null;
    }
  }

  setMuted(m) {
    this.muted = m;
    if (this.ctx) this.out.gain.setTargetAtTime(m ? 0 : 0.8, this.ctx.currentTime, 0.02);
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
    (big ? [523, 659, 784, 1047, 1319] : [523, 659, 784]).forEach((f, i) => this.#tone(f, 0.22, 0.7, i * 0.085, 'sine'));
  }
}
