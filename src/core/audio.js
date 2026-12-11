// All sound is synthesized with WebAudio: no audio files needed.

export class Audio {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.musicOn = true;
    this.started = false;
    this.speed = 0;
    this.intensity = 0; // 0..1 music intensity
    this.combat = 0;
  }

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.8;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    this.master.connect(comp).connect(ctx.destination);

    this.sfx = ctx.createGain();
    this.sfx.gain.value = 0.9;
    this.sfx.connect(this.master);
    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = 0.32;
    this.musicBus.connect(this.master);

    // shared noise buffer
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.brown = ctx.createBuffer(1, len, ctx.sampleRate);
    const bd = this.brown.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      bd[i] = last * 3.5;
    }

    // wind (speed driven)
    const wind = ctx.createBufferSource();
    wind.buffer = this.noise;
    wind.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.Q.value = 0.7;
    this.windFilter.frequency.value = 400;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    wind.connect(this.windFilter).connect(this.windGain).connect(this.sfx);
    wind.start();

    // city ambience
    const amb = ctx.createBufferSource();
    amb.buffer = this.brown;
    amb.loop = true;
    const ambF = ctx.createBiquadFilter();
    ambF.type = 'lowpass';
    ambF.frequency.value = 500;
    this.ambGain = ctx.createGain();
    this.ambGain.gain.value = 0.12;
    amb.connect(ambF).connect(this.ambGain).connect(this.sfx);
    amb.start();

    // siren
    this.sirenOsc = ctx.createOscillator();
    this.sirenOsc.type = 'sawtooth';
    this.sirenOsc.frequency.value = 700;
    const sirenF = ctx.createBiquadFilter();
    sirenF.type = 'lowpass';
    sirenF.frequency.value = 1600;
    this.sirenGain = ctx.createGain();
    this.sirenGain.gain.value = 0;
    this.sirenOsc.connect(sirenF).connect(this.sirenGain).connect(this.sfx);
    this.sirenOsc.start();

    this._musicTime = ctx.currentTime + 0.2;
    this._step = 0;
    this.started = true;
  }

  get t() {
    return this.ctx.currentTime;
  }

  _env(gainNode, t, a, peak, dec, sus = 0.0001) {
    const g = gainNode.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(0.0001, t);
    g.exponentialRampToValueAtTime(peak, t + a);
    g.exponentialRampToValueAtTime(Math.max(sus, 0.0001), t + a + dec);
  }

  _noiseBurst({ dur = 0.15, type = 'highpass', freq = 2000, q = 0.7, gain = 0.4, freqEnd = null, dest = null, attack = 0.005 }) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = this.t;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (freqEnd) f.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    this._env(g, t, attack, gain, dur);
    src.connect(f).connect(g).connect(dest || this.sfx);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + attack + 0.05);
  }

  _tone({ type = 'sine', f0 = 440, f1 = null, dur = 0.2, gain = 0.3, attack = 0.005, delay = 0, dest = null }) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = this.t + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + dur);
    o.connect(g).connect(dest || this.sfx);
    o.start(t);
    o.stop(t + attack + dur + 0.05);
  }

  thwip() {
    this._noiseBurst({ dur: 0.09, type: 'bandpass', freq: 5200, freqEnd: 1800, q: 1.2, gain: 0.35 });
    this._tone({ type: 'triangle', f0: 1400, f1: 380, dur: 0.08, gain: 0.08 });
  }
  zip() {
    this._noiseBurst({ dur: 0.25, type: 'bandpass', freq: 900, freqEnd: 3500, q: 1.5, gain: 0.3, attack: 0.03 });
    this.thwip();
  }
  whoosh(strength = 1) {
    this._noiseBurst({ dur: 0.35, type: 'bandpass', freq: 500, freqEnd: 1600, q: 0.9, gain: 0.25 * strength, attack: 0.08 });
  }
  jump() {
    this._noiseBurst({ dur: 0.18, type: 'lowpass', freq: 1200, freqEnd: 300, gain: 0.2 });
  }
  land(strength = 1) {
    this._tone({ type: 'sine', f0: 140, f1: 45, dur: 0.18, gain: 0.35 * strength });
    this._noiseBurst({ dur: 0.12, type: 'lowpass', freq: 900, gain: 0.25 * strength });
  }
  hit(heavy = false) {
    this._tone({ type: 'sine', f0: heavy ? 160 : 210, f1: 50, dur: heavy ? 0.22 : 0.14, gain: heavy ? 0.6 : 0.45 });
    this._noiseBurst({ dur: 0.07, type: 'bandpass', freq: heavy ? 1200 : 2200, q: 0.8, gain: 0.45 });
  }
  swish() {
    this._noiseBurst({ dur: 0.12, type: 'bandpass', freq: 1500, freqEnd: 600, q: 1, gain: 0.18, attack: 0.02 });
  }
  hurt() {
    this._tone({ type: 'sawtooth', f0: 220, f1: 90, dur: 0.2, gain: 0.25 });
    this._noiseBurst({ dur: 0.1, type: 'lowpass', freq: 1500, gain: 0.4 });
  }
  sense() {
    this._tone({ type: 'sine', f0: 1900, dur: 0.05, gain: 0.12 });
    this._tone({ type: 'sine', f0: 2500, dur: 0.06, gain: 0.1, delay: 0.05 });
  }
  gunshot() {
    this._noiseBurst({ dur: 0.18, type: 'lowpass', freq: 3000, freqEnd: 300, gain: 0.6 });
    this._tone({ type: 'square', f0: 90, f1: 40, dur: 0.1, gain: 0.2 });
  }
  collect() {
    [0, 4, 7, 12].forEach((n, i) => this._tone({ type: 'triangle', f0: 660 * Math.pow(2, n / 12), dur: 0.25, gain: 0.15, delay: i * 0.06 }));
  }
  ring() {
    this._tone({ type: 'sine', f0: 1320, dur: 0.2, gain: 0.15 });
    this._tone({ type: 'sine', f0: 1980, dur: 0.25, gain: 0.1, delay: 0.04 });
  }
  photo() {
    this._noiseBurst({ dur: 0.05, type: 'highpass', freq: 3000, gain: 0.4 });
    this._noiseBurst({ dur: 0.08, type: 'bandpass', freq: 1500, gain: 0.3 });
  }
  levelUp() {
    [0, 4, 7, 12, 16, 19, 24].forEach((n, i) => this._tone({ type: 'triangle', f0: 392 * Math.pow(2, n / 12), dur: 0.5, gain: 0.12, delay: i * 0.07 }));
  }
  success() {
    [0, 7, 12, 16].forEach((n, i) => this._tone({ type: 'sawtooth', f0: 294 * Math.pow(2, n / 12), dur: 0.6, gain: 0.06, delay: i * 0.1 }));
    [0, 7, 12, 16].forEach((n, i) => this._tone({ type: 'triangle', f0: 588 * Math.pow(2, n / 12), dur: 0.6, gain: 0.08, delay: i * 0.1 }));
  }
  alert() {
    this._tone({ type: 'square', f0: 880, dur: 0.1, gain: 0.07 });
    this._tone({ type: 'square', f0: 660, dur: 0.15, gain: 0.07, delay: 0.12 });
  }
  horn() {
    const f = 300 + Math.random() * 150;
    this._tone({ type: 'sawtooth', f0: f, dur: 0.35, gain: 0.03 });
    this._tone({ type: 'sawtooth', f0: f * 1.26, dur: 0.35, gain: 0.025 });
  }
  cheer() {
    for (let i = 0; i < 6; i++) this._noiseBurst({ dur: 0.5 + Math.random() * 0.4, type: 'bandpass', freq: 900 + Math.random() * 900, q: 3, gain: 0.05, attack: 0.1 });
  }
  ui() {
    this._tone({ type: 'sine', f0: 900, dur: 0.05, gain: 0.08 });
  }
  /** Radio squelch at the start of a comms line. */
  radio(villain = false) {
    this._noiseBurst({ dur: 0.12, type: 'bandpass', freq: villain ? 900 : 2400, q: 2, gain: 0.12 });
    this._tone({ type: 'square', f0: villain ? 420 : 1250, dur: 0.04, gain: 0.03, delay: 0.1 });
    if (villain) this._tone({ type: 'sawtooth', f0: 120, f1: 60, dur: 0.3, gain: 0.05 });
  }
  /** Wordless 'voice' babble so lines feel spoken: short filtered syllables around a pitch. */
  voice(pitch, n, villain = false) {
    if (!this.ctx) return;
    let d = 0.12;
    for (let i = 0; i < n; i++) {
      const len = 0.055 + Math.random() * 0.06;
      const f = pitch * (0.85 + Math.random() * 0.35);
      this._tone({ type: villain ? 'sawtooth' : 'triangle', f0: f, f1: f * (0.9 + Math.random() * 0.2), dur: len, gain: villain ? 0.018 : 0.03, delay: d });
      d += len + 0.03 + (Math.random() < 0.15 ? 0.12 : 0);
    }
  }
  thunder(dist = 1) {
    if (!this.ctx) return;
    const g = 0.5 / (0.6 + dist);
    this._noiseBurst({ dur: 2.8, type: 'lowpass', freq: 380, freqEnd: 90, q: 0.5, gain: g, attack: 0.08 });
    this._noiseBurst({ dur: 1.4, type: 'lowpass', freq: 900, freqEnd: 150, q: 0.4, gain: g * 0.6, attack: 0.02 });
    this._tone({ type: 'sine', f0: 55, f1: 32, dur: 2.2, gain: g * 0.5, attack: 0.05 });
  }
  /** Hideout alarm: a rising two-tone klaxon. */
  alarm() {
    for (let i = 0; i < 4; i++) {
      this._tone({ type: 'sawtooth', f0: 520, f1: 780, dur: 0.32, gain: 0.05, delay: i * 0.4 });
      this._tone({ type: 'square', f0: 260, f1: 390, dur: 0.32, gain: 0.025, delay: i * 0.4 });
    }
  }
  /** A guard notices something: a tense rising sting. */
  suspicious() {
    this._tone({ type: 'triangle', f0: 600, f1: 1250, dur: 0.35, gain: 0.07 });
    this._tone({ type: 'sine', f0: 1800, dur: 0.12, gain: 0.04, delay: 0.3 });
  }
  /** Silent takedown: muffled thump and a web cinch. */
  takedown() {
    this._tone({ type: 'sine', f0: 120, f1: 40, dur: 0.25, gain: 0.45 });
    this._noiseBurst({ dur: 0.22, type: 'bandpass', freq: 2600, freqEnd: 900, q: 1.4, gain: 0.25, attack: 0.02 });
    this._tone({ type: 'triangle', f0: 880, f1: 1320, dur: 0.14, gain: 0.05, delay: 0.12 });
  }
  /** Final blow of a fight: sub boom with a reversed swell. */
  finalHit() {
    this._tone({ type: 'sine', f0: 70, f1: 30, dur: 1.1, gain: 0.6, attack: 0.01 });
    this._noiseBurst({ dur: 0.7, type: 'lowpass', freq: 600, freqEnd: 120, gain: 0.4, attack: 0.01 });
    this._noiseBurst({ dur: 0.5, type: 'bandpass', freq: 400, freqEnd: 2400, q: 0.8, gain: 0.15, attack: 0.4 });
  }
  /** Trophy unlocked chime. */
  trophy() {
    [0, 7, 12].forEach((n, i) => this._tone({ type: 'sine', f0: 784 * Math.pow(2, n / 12), dur: 0.45, gain: 0.1, delay: i * 0.09 }));
    this._tone({ type: 'triangle', f0: 1568, dur: 0.6, gain: 0.05, delay: 0.27 });
  }
  /** Camera shutter for photo mode. */
  shutter() {
    this._noiseBurst({ dur: 0.04, type: 'highpass', freq: 4000, gain: 0.45 });
    this._noiseBurst({ dur: 0.06, type: 'bandpass', freq: 1800, gain: 0.35, attack: 0.002 });
    this._tone({ type: 'square', f0: 2200, dur: 0.02, gain: 0.03, delay: 0.07 });
  }
  /** Electric web: crackling arc with a buzzing tail. */
  zap() {
    this._noiseBurst({ dur: 0.3, type: 'highpass', freq: 3800, freqEnd: 1200, q: 0.8, gain: 0.32 });
    this._tone({ type: 'sawtooth', f0: 95, f1: 70, dur: 0.35, gain: 0.08 });
    this._tone({ type: 'square', f0: 2400, f1: 600, dur: 0.12, gain: 0.03 });
  }
  /** Trip mine armed: two short beeps. */
  mineArm() {
    this._tone({ type: 'sine', f0: 1700, dur: 0.05, gain: 0.06 });
    this._tone({ type: 'sine', f0: 2200, dur: 0.06, gain: 0.06, delay: 0.09 });
  }
  /** Trip mine fires: tethers snap taut. */
  tether() {
    this._noiseBurst({ dur: 0.18, type: 'bandpass', freq: 1600, freqEnd: 5200, q: 2, gain: 0.35, attack: 0.01 });
    this._tone({ type: 'triangle', f0: 300, f1: 900, dur: 0.15, gain: 0.08 });
  }
  /** Impact web: a heavy thump. */
  impact() {
    this._tone({ type: 'sine', f0: 180, f1: 50, dur: 0.22, gain: 0.45 });
    this._noiseBurst({ dur: 0.16, type: 'lowpass', freq: 2400, freqEnd: 500, gain: 0.35 });
  }
  /** Harbor Feed notification. */
  feed() {
    this._tone({ type: 'sine', f0: 1320, dur: 0.06, gain: 0.04 });
    this._tone({ type: 'sine', f0: 1760, dur: 0.09, gain: 0.035, delay: 0.07 });
  }
  /** Gadget wheel opens. */
  wheel() {
    this._tone({ type: 'sine', f0: 520, f1: 780, dur: 0.1, gain: 0.05 });
  }
  /** Shield blocks a blow. */
  clang() {
    this._tone({ type: 'square', f0: 1250, f1: 900, dur: 0.18, gain: 0.05 });
    this._tone({ type: 'triangle', f0: 2800, f1: 2400, dur: 0.25, gain: 0.04 });
    this._noiseBurst({ dur: 0.08, type: 'highpass', freq: 3000, gain: 0.2 });
  }
  bossSlam() {
    this._tone({ type: 'sine', f0: 90, f1: 28, dur: 0.6, gain: 0.7 });
    this._noiseBurst({ dur: 0.5, type: 'lowpass', freq: 1400, freqEnd: 200, gain: 0.6 });
    this._noiseBurst({ dur: 0.25, type: 'bandpass', freq: 4000, q: 2, gain: 0.2 });
  }
  charge(k) {
    this._tone({ type: 'sawtooth', f0: 200 + k * 500, dur: 0.08, gain: 0.03 });
  }

  /** Called every frame. */
  update(dt, { speed = 0, siren = 0, combat = 0, paused = false } = {}) {
    if (!this.ctx) return;
    const t = this.t;
    const s = Math.min(1, speed / 55);
    this.windGain.gain.setTargetAtTime(paused ? 0 : s * s * 0.55, t, 0.1);
    this.windFilter.frequency.setTargetAtTime(300 + s * 1500, t, 0.15);
    this.sirenGain.gain.setTargetAtTime(paused ? 0 : siren * 0.05, t, 0.2);
    this.sirenOsc.frequency.setValueAtTime(650 + 250 * (0.5 + 0.5 * Math.sin(t * 5.5)), t);
    this.ambGain.gain.setTargetAtTime(paused ? 0.03 : 0.12, t, 0.3);
    this.intensity += ((paused ? 0 : Math.max(s * 1.2, combat)) - this.intensity) * Math.min(1, dt * 0.8);
    this.combat = combat;
    this.musicBus.gain.setTargetAtTime(this.musicOn ? (paused ? 0.12 : 0.3) : 0, t, 0.5);
    if (this.musicOn) this._scheduleMusic();
  }

  // Simple procedural, adaptive score: pads + arpeggio + drums that build with speed/combat.
  _scheduleMusic() {
    const ctx = this.ctx;
    const bpm = 112;
    const stepDur = 60 / bpm / 4;
    // Dm - Bb - F - C (i - VI - III - VII), heroic minor
    const chords = [
      [62, 65, 69],
      [58, 62, 65],
      [65, 69, 72],
      [60, 64, 67],
    ];
    if (this._musicTime < ctx.currentTime - 0.5) this._musicTime = ctx.currentTime + 0.05;
    while (this._musicTime < ctx.currentTime + 0.25) {
      const t = this._musicTime;
      const step = this._step;
      const bar = Math.floor(step / 16) % 4;
      const s16 = step % 16;
      const chord = chords[bar];
      const I = this.intensity;
      const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
      if (s16 === 0) {
        // pad
        for (const n of chord) {
          const o = ctx.createOscillator();
          o.type = 'sawtooth';
          o.frequency.value = mtof(n - 12);
          o.detune.value = (Math.random() - 0.5) * 14;
          const f = ctx.createBiquadFilter();
          f.type = 'lowpass';
          f.frequency.value = 500 + I * 1200;
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(0.06, t + 0.4);
          g.gain.exponentialRampToValueAtTime(0.0001, t + stepDur * 16 + 0.3);
          o.connect(f).connect(g).connect(this.musicBus);
          o.start(t);
          o.stop(t + stepDur * 16 + 0.4);
        }
        // bass
        const b = ctx.createOscillator();
        b.type = 'triangle';
        b.frequency.value = mtof(chord[0] - 24);
        const bg = ctx.createGain();
        bg.gain.setValueAtTime(0.0001, t);
        bg.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
        bg.gain.exponentialRampToValueAtTime(0.0001, t + stepDur * 15);
        b.connect(bg).connect(this.musicBus);
        b.start(t);
        b.stop(t + stepDur * 16);
      }
      // arpeggio
      if (I > 0.15 && s16 % 2 === 0) {
        const pat = [0, 1, 2, 1, 0, 2, 1, 2];
        const n = chord[pat[(s16 / 2) % 8]] + (s16 >= 8 && I > 0.5 ? 12 : 0);
        const o = ctx.createOscillator();
        o.type = 'square';
        o.frequency.value = mtof(n);
        const f = ctx.createBiquadFilter();
        f.type = 'lowpass';
        f.frequency.value = 1200 + I * 2000;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.035 * Math.min(1, I * 1.5), t + 0.005);
        g.gain.exponentialRampToValueAtTime(0.0001, t + stepDur * 1.8);
        o.connect(f).connect(g).connect(this.musicBus);
        o.start(t);
        o.stop(t + stepDur * 2);
      }
      // drums
      if (I > 0.35) {
        if (s16 % 4 === 0 || (I > 0.7 && s16 === 10)) {
          const o = ctx.createOscillator();
          o.frequency.setValueAtTime(130, t);
          o.frequency.exponentialRampToValueAtTime(40, t + 0.12);
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.5, t);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
          o.connect(g).connect(this.musicBus);
          o.start(t);
          o.stop(t + 0.22);
        }
        if (s16 % 8 === 4) {
          const src = ctx.createBufferSource();
          src.buffer = this.noise;
          const f = ctx.createBiquadFilter();
          f.type = 'bandpass';
          f.frequency.value = 1800;
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.25, t);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
          src.connect(f).connect(g).connect(this.musicBus);
          src.start(t, Math.random());
          src.stop(t + 0.16);
        }
        if (s16 % 2 === 1 || I > 0.75) {
          const src = ctx.createBufferSource();
          src.buffer = this.noise;
          const f = ctx.createBiquadFilter();
          f.type = 'highpass';
          f.frequency.value = 7000;
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.06, t);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
          src.connect(f).connect(g).connect(this.musicBus);
          src.start(t, Math.random());
          src.stop(t + 0.05);
        }
      }
      this._musicTime += stepDur;
      this._step++;
    }
  }
}
