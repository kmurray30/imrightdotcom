/* The CRT's sounds, made on the fly with Web Audio (no audio files):
 *
 *   powerOn()  the thunk and degauss "bwong" of a tube monitor switching on,
 *              then the hum it makes while it's on: mains buzz, a slowly
 *              warbling electrical whirr, faint hiss and the high flyback
 *              whine.
 *   key()      one keystroke click (the example beliefs typing out).
 *   glitchTick()  a blip of digital chatter (the title scrambling in).
 *   sag(s)     the hum drops in pitch and level over s seconds (the screen
 *              fading to gray), until...
 *   smack()    a burst of static and a thump as the colour comes back.
 *
 * Browsers only let a page make sound after the visitor clicks or types, so
 * nothing plays until then (see CrtEffects.jsx). Everything is a no-op while
 * muted or before the first gesture. */

const MUTE_KEY = 'imright-sound';
const HUM_LEVEL = 0.5; // the hum bus, relative to master
const MASTER_LEVEL = 0.13;

let ctx = null;
let master = null;
let humBus = null;
let humOscs = []; // the hum's pitched oscillators, which sag() and smack() bend
let humSources = []; // every source the hum runs, stopped by powerOff()
let enabled = false; // only the CRT skins make sound (CrtEffects.jsx)
let noiseBuffer = null;
let humOn = false;
let muted = readMuted();
const listeners = new Set();

function readMuted() {
  try {
    return localStorage.getItem(MUTE_KEY) === 'off';
  } catch {
    return false;
  }
}

export function setEnabled(next) {
  enabled = next;
}

export function isUnlocked() {
  return ctx !== null;
}

export function isMuted() {
  return muted;
}

export function subscribeMuted(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setMuted(next) {
  muted = next;
  try {
    localStorage.setItem(MUTE_KEY, next ? 'off' : 'on');
  } catch {
    // Storage unavailable: the choice lasts this page view.
  }
  listeners.forEach((fn) => fn());
  if (!ctx) return;
  const now = ctx.currentTime;
  master.gain.cancelScheduledValues(now);
  master.gain.setTargetAtTime(next ? 0 : MASTER_LEVEL, now, 0.08);
  if (next) powerOff();
  else powerOn();
}

/** Creates the audio context. Call from a click/keypress handler. */
export function unlock() {
  if (!ctx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;
    ctx = new AudioCtx();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : MASTER_LEVEL;
    master.connect(ctx.destination);
    noiseBuffer = makeNoise(2);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return true;
}

export function suspend() {
  if (ctx && ctx.state === 'running') ctx.suspend();
}

export function resume() {
  if (ctx && ctx.state === 'suspended') ctx.resume();
}

function makeNoise(seconds) {
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

function noiseSource(loop = false) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  src.loop = loop;
  return src;
}

function envelope(gainNode, t, attack, peak, decay) {
  gainNode.gain.setValueAtTime(0.0001, t);
  gainNode.gain.exponentialRampToValueAtTime(peak, t + attack);
  gainNode.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
}

function thump(t, freq = 70, peak = 0.9, decay = 0.35) {
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.frequency.setValueAtTime(freq * 1.8, t);
  osc.frequency.exponentialRampToValueAtTime(freq, t + 0.08);
  envelope(g, t, 0.005, peak, decay);
  osc.connect(g).connect(master);
  osc.start(t);
  osc.stop(t + decay + 0.05);
}

function crackle(t, duration, peak, lowFreq = 2500) {
  const src = noiseSource();
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = lowFreq;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  // Static is uneven: a burst of random spikes, not a smooth swell.
  const steps = Math.max(4, Math.floor(duration / 0.02));
  for (let i = 0; i <= steps; i++) {
    const level = (1 - i / steps) ** 1.5 * peak * (0.3 + Math.random() * 0.7);
    g.gain.setValueAtTime(Math.max(0.0001, level), t + (i / steps) * duration);
  }
  g.gain.setValueAtTime(0.0001, t + duration);
  src.connect(hp).connect(g).connect(master);
  src.start(t, Math.random());
  src.stop(t + duration + 0.05);
}

/** The switch-on, then the steady hum. */
export function powerOn() {
  if (!ctx || humOn || muted || !enabled) return;
  humOn = true;
  const t = ctx.currentTime + 0.02;

  // Relay thunk, a crackle of static as the tube charges, and the degauss coil.
  thump(t, 55, 0.45, 0.4);
  crackle(t + 0.05, 0.5, 0.1);
  const degauss = ctx.createOscillator();
  const dg = ctx.createGain();
  const wobble = ctx.createOscillator();
  const wobbleDepth = ctx.createGain();
  degauss.frequency.value = 60;
  degauss.type = 'sawtooth';
  wobble.frequency.value = 9;
  wobbleDepth.gain.value = 0.12;
  wobble.connect(wobbleDepth).connect(dg.gain);
  const dgLp = ctx.createBiquadFilter();
  dgLp.type = 'lowpass';
  dgLp.frequency.value = 400;
  dg.gain.setValueAtTime(0.0001, t);
  dg.gain.exponentialRampToValueAtTime(0.25, t + 0.06);
  dg.gain.exponentialRampToValueAtTime(0.0001, t + 1.1);
  degauss.connect(dgLp).connect(dg).connect(master);
  degauss.start(t);
  wobble.start(t);
  degauss.stop(t + 1.2);
  wobble.stop(t + 1.2);

  // The hum, fading in as the tube warms up.
  humBus = ctx.createGain();
  humBus.gain.setValueAtTime(0.0001, t);
  humBus.gain.exponentialRampToValueAtTime(HUM_LEVEL, t + 1.8);
  humBus.connect(master);
  humOscs = [];
  humSources = [];

  // Mains buzz: 60 Hz and its harmonics.
  [
    [60, 0.1, 'sine'],
    [120, 0.07, 'sine'],
    [180, 0.035, 'sine'],
    [240, 0.02, 'sine'],
  ].forEach(([freq, level, type]) => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    g.gain.value = level;
    osc.connect(g).connect(humBus);
    osc.start(t);
    humOscs.push({ osc, freq });
    humSources.push(osc);
  });

  // The whirr: a buzzy 120 Hz tone through a band-pass that drifts slowly.
  const buzz = ctx.createOscillator();
  buzz.type = 'sawtooth';
  buzz.frequency.value = 120;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 900;
  bp.Q.value = 1.6;
  const drift = ctx.createOscillator();
  const driftDepth = ctx.createGain();
  drift.frequency.value = 0.23;
  driftDepth.gain.value = 260;
  drift.connect(driftDepth).connect(bp.frequency);
  const buzzGain = ctx.createGain();
  buzzGain.gain.value = 0.5;
  const flutter = ctx.createOscillator();
  const flutterDepth = ctx.createGain();
  flutter.frequency.value = 3.1;
  flutterDepth.gain.value = 0.12;
  flutter.connect(flutterDepth).connect(buzzGain.gain);
  buzz.connect(bp).connect(buzzGain).connect(humBus);
  buzz.start(t);
  drift.start(t);
  flutter.start(t);
  humOscs.push({ osc: buzz, freq: 120 });
  humSources.push(buzz, drift, flutter);

  // Faint hiss.
  const hiss = noiseSource(true);
  const hissLp = ctx.createBiquadFilter();
  hissLp.type = 'lowpass';
  hissLp.frequency.value = 1400;
  const hissGain = ctx.createGain();
  hissGain.gain.value = 0.045;
  hiss.connect(hissLp).connect(hissGain).connect(humBus);
  hiss.start(t);
  humSources.push(hiss);

  // Flyback whine (15.7 kHz): very quiet, and younger ears hear it most.
  const whine = ctx.createOscillator();
  whine.frequency.value = 15734;
  const whineGain = ctx.createGain();
  whineGain.gain.value = 0.006;
  whine.connect(whineGain).connect(humBus);
  whine.start(t);
  humSources.push(whine);
}

/** The hum drops in pitch and level over `seconds`, like a power sag. */
export function sag(seconds) {
  if (!ctx || !humOn || muted || !enabled) return;
  const t = ctx.currentTime;
  humOscs.forEach(({ osc, freq }) => {
    osc.frequency.cancelScheduledValues(t);
    osc.frequency.setValueAtTime(osc.frequency.value, t);
    osc.frequency.linearRampToValueAtTime(freq * 0.97, t + seconds);
  });
  humBus.gain.cancelScheduledValues(t);
  humBus.gain.setValueAtTime(humBus.gain.value, t);
  humBus.gain.linearRampToValueAtTime(HUM_LEVEL * 0.75, t + seconds);
}

/** Static and a thump as the screen gets smacked back into colour. */
export function smack() {
  if (!ctx || muted || !enabled) return;
  const t = ctx.currentTime + 0.01;
  thump(t, 80, 0.35, 0.2);
  crackle(t, 0.35, 0.16, 2200);
  // A quick rising zap as the colour comes back.
  const zap = ctx.createOscillator();
  const zg = ctx.createGain();
  zap.type = 'square';
  zap.frequency.setValueAtTime(300, t);
  zap.frequency.exponentialRampToValueAtTime(2400, t + 0.12);
  envelope(zg, t, 0.005, 0.02, 0.12);
  zap.connect(zg).connect(master);
  zap.start(t);
  zap.stop(t + 0.2);
  if (humOn) {
    humOscs.forEach(({ osc, freq }) => {
      osc.frequency.cancelScheduledValues(t);
      osc.frequency.setValueAtTime(freq * 1.015, t);
      osc.frequency.exponentialRampToValueAtTime(freq, t + 0.4);
    });
    humBus.gain.cancelScheduledValues(t);
    humBus.gain.setValueAtTime(HUM_LEVEL * 1.12, t);
    humBus.gain.linearRampToValueAtTime(HUM_LEVEL, t + 0.5);
  }
}

/** One keystroke: a short, slightly random click. */
export function key() {
  if (!ctx || muted || !enabled || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  const src = noiseSource();
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 1800 + Math.random() * 2200;
  bp.Q.value = 1.4;
  const g = ctx.createGain();
  envelope(g, t, 0.002, 0.16 + Math.random() * 0.1, 0.03);
  src.connect(bp).connect(g).connect(master);
  src.start(t, Math.random() * 1.5);
  src.stop(t + 0.06);
  // The key bottoming out: a tiny low tick.
  const tick = ctx.createOscillator();
  const tg = ctx.createGain();
  tick.frequency.value = 140 + Math.random() * 60;
  envelope(tg, t, 0.002, 0.05, 0.03);
  tick.connect(tg).connect(master);
  tick.start(t);
  tick.stop(t + 0.05);
}

/** One blip of digital chatter, for text scrambling on screen. */
export function glitchTick() {
  if (!ctx || muted || !enabled || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = Math.random() < 0.5 ? 'square' : 'sawtooth';
  osc.frequency.value = 900 + Math.random() * 3200;
  envelope(g, t, 0.001, 0.035 + Math.random() * 0.03, 0.012 + Math.random() * 0.018);
  osc.connect(g).connect(master);
  osc.start(t);
  osc.stop(t + 0.05);
}

/** Stops the hum (leaving the skin). */
export function powerOff() {
  if (!ctx || !humOn) return;
  humOn = false;
  const t = ctx.currentTime;
  humBus.gain.cancelScheduledValues(t);
  humBus.gain.setValueAtTime(humBus.gain.value, t);
  humBus.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
  humSources.forEach((source) => source.stop(t + 0.35));
  const bus = humBus;
  setTimeout(() => bus.disconnect(), 500);
  humOscs = [];
  humSources = [];
}
