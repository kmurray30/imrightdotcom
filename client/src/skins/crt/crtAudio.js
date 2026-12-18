/* The CRT's sounds, made on the fly with Web Audio (no audio files):
 *
 *   powerOn()  the thunk of a tube monitor switching on and the swell of its
 *              low, fluttering 60 Hz buzz, which then settles into the hum
 *              it makes while it's on.
 *   key()      one keystroke click (the example beliefs typing out).
 *   backspaceDown() / backspaceUp()  the big backspace key pressed and
 *              held while an example belief deletes, then let go. A held key
 *              is silent while it auto-repeats, so there's nothing between.
 *   cardBlip()  a tiny dry crackle of static as an article card lights up.
 *   glitchTick()  a blip of digital chatter (the title scrambling in).
 *   sag(s)     the hum drops in pitch and level over s seconds (the screen
 *              fading to gray), until...
 *   smack()    a soft crackle of static as the colour comes back.
 *   alertChime()  the RealityCheck antivirus popping up: a soft two-note
 *              system chime, nothing like the CRT's own sounds.
 *
 * Browsers only let a page make sound after the visitor clicks or types, so
 * nothing plays until then (see CrtEffects.jsx). Everything is a no-op while
 * muted or before the first gesture. */

// A fresh key: the old one could hold an "off" saved by a since-fixed bug.
const MUTE_KEY = 'imright-sound-v2';
const HUM_LEVEL = 0.5; // the hum bus, relative to master
const HUM_STEADY = 0.3; // the hum's level once the switch-on swell has settled
const HUM_SETTLED = 0.7; // ...and, relative to that, after its first half-minute
const HUM_CUTOFF = 240; // Hz: how muffled the hum is (lower is more)
// The hum's overtones (300-700 Hz), added back on their own, just a touch, so
// small earbuds (which can't play the low buzz) still carry a hint of it.
// Keep it very subtle: it should only round the hum out (2 and 0.35 were too loud).
const HUM_PRESENCE = 0.1;
const SAG_PITCH = 0.88; // the hum's pitch at the grayest point of the colour fade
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

export function isMuted() {
  return muted;
}

export function subscribe(fn) {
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
  notify();
  if (!ctx) return;
  const now = ctx.currentTime;
  master.gain.cancelScheduledValues(now);
  master.gain.setTargetAtTime(next ? 0 : MASTER_LEVEL, now, 0.08);
  if (next) powerOff();
  else powerOn();
}

/** Creates the audio context, if it doesn't exist yet. Outside a click or
 * keypress most browsers create it suspended (silent) until unlock(); where
 * the visitor allows sound without one, it plays straight away. */
export function ensureContext() {
  if (!ctx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;
    ctx = new AudioCtx();
    ctx.onstatechange = notify;
    master = ctx.createGain();
    master.gain.value = muted ? 0 : MASTER_LEVEL;
    master.connect(ctx.destination);
    noiseBuffer = makeNoise(2);
  }
  return true;
}

/** Starts the sound. Call from a click, tap or keypress handler. */
export function unlock() {
  if (!ensureContext()) return false;
  if (ctx.state !== 'running') ctx.resume();
  return true;
}

/** Whether the browser is letting the page make sound yet (it waits for a
 * click, tap or keypress unless the visitor allows sound for the site). */
export function isRunning() {
  return Boolean(ctx) && ctx.state === 'running';
}

/** Whether sound is actually coming out: allowed by the browser and not muted. */
export function isAudible() {
  return Boolean(ctx) && ctx.state === 'running' && !muted;
}

function notify() {
  listeners.forEach((fn) => fn());
}

// While the tab is hidden. (Not resumed if the browser never let it start.)
let hiddenSuspended = false;
export function suspend() {
  if (ctx && ctx.state === 'running') {
    hiddenSuspended = true;
    ctx.suspend();
  }
}

export function resume() {
  if (ctx && hiddenSuspended) {
    hiddenSuspended = false;
    ctx.resume();
  }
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

// Static: a burst of uneven noise. `attack` fades it in rather than letting
// it hit at full level (what makes people jump); `highFreq` takes the hiss
// off the top; a smaller `grainMs` makes it finer and crisper.
function crackle(t, duration, peak, lowFreq = 2500, { attack = 0, highFreq = 0, grainMs = 20 } = {}) {
  const src = noiseSource();
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = lowFreq;
  let chain = src.connect(hp);
  if (highFreq) {
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = highFreq;
    chain = chain.connect(lp);
  }
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  // Static is uneven: a burst of random spikes, not a smooth swell.
  const steps = Math.max(4, Math.floor(duration / (grainMs / 1000)));
  for (let i = 0; i <= steps; i++) {
    const at = (i / steps) * duration;
    const fadeIn = attack ? Math.min(1, at / attack) : 1;
    const level = (1 - i / steps) ** 1.5 * peak * fadeIn * (0.3 + Math.random() * 0.7);
    g.gain.linearRampToValueAtTime(Math.max(0.0001, level), t + at);
  }
  g.gain.linearRampToValueAtTime(0.0001, t + duration);
  chain.connect(g).connect(master);
  src.start(t, Math.random());
  src.stop(t + duration + 0.05);
}

/** The switch-on, then the steady hum. */
export function powerOn() {
  if (!ctx || humOn || muted || !enabled) return;
  humOn = true;
  const t = ctx.currentTime + 0.02;

  // Relay thunk and a crackle of static as the tube charges.
  thump(t, 55, 0.45, 0.4);
  crackle(t + 0.05, 0.5, 0.1);

  humBus = ctx.createGain();
  humBus.gain.value = HUM_LEVEL;
  humBus.connect(master);

  // The hum: a low 60 Hz buzz, muffled (low-passed), with a quick flutter. It
  // swells in with the switch-on, like a degauss coil, then settles and stays.
  const buzz = ctx.createOscillator();
  buzz.type = 'sawtooth';
  buzz.frequency.value = 60;
  const lowpass = ctx.createBiquadFilter();
  lowpass.type = 'lowpass';
  lowpass.frequency.value = HUM_CUTOFF;
  lowpass.Q.value = 0.5;
  const level = ctx.createGain();
  level.gain.setValueAtTime(0.0001, t);
  level.gain.exponentialRampToValueAtTime(0.5, t + 0.06);
  level.gain.exponentialRampToValueAtTime(HUM_STEADY, t + 1.2);
  const flutter = ctx.createOscillator();
  const flutterDepth = ctx.createGain();
  flutter.frequency.value = 9;
  flutterDepth.gain.value = HUM_STEADY * 0.45;
  flutter.connect(flutterDepth).connect(level.gain);

  // So it never sits still: two slow swells in volume, out of step with each
  // other so the pattern doesn't repeat, and a slow drift in how muffled it
  // is and how fast it flutters.
  const swell = ctx.createGain();
  swell.gain.value = 1;
  const drifts = [
    [0.071, 0.12, swell.gain], // volume, ~14s
    [0.029, 0.08, swell.gain], // volume, ~34s
    [0.043, HUM_CUTOFF * 0.3, lowpass.frequency], // muffling, ~23s
    [0.05, 1.5, flutter.frequency], // flutter speed, ~20s
  ].map(([rate, depth, param]) => {
    const lfo = ctx.createOscillator();
    const amount = ctx.createGain();
    lfo.frequency.value = rate;
    amount.gain.value = depth;
    lfo.connect(amount).connect(param);
    lfo.start(t);
    return lfo;
  });

  // Ears tune out a steady sound sooner if it settles a little after it
  // starts: ease down over the first half-minute.
  const settle = ctx.createGain();
  settle.gain.setValueAtTime(1, t + 1.2);
  settle.gain.linearRampToValueAtTime(HUM_SETTLED, t + 30);

  buzz.connect(lowpass).connect(level).connect(swell).connect(settle).connect(humBus);
  const presenceLow = ctx.createBiquadFilter();
  presenceLow.type = 'highpass';
  presenceLow.frequency.value = 300;
  const presenceHigh = ctx.createBiquadFilter();
  presenceHigh.type = 'lowpass';
  presenceHigh.frequency.value = 700;
  const presence = ctx.createGain();
  presence.gain.value = HUM_PRESENCE;
  buzz.connect(presenceLow).connect(presenceHigh).connect(presence).connect(level);
  buzz.start(t);
  flutter.start(t);
  humOscs = [{ osc: buzz, freq: 60 }];
  humSources = [buzz, flutter, ...drifts];
}

/** The hum's pitch drifts down (and it dips a little) over `seconds`, as the
 * colour drains; smack() snaps it back. */
export function sag(seconds) {
  if (!ctx || !humOn || muted || !enabled) return;
  const t = ctx.currentTime;
  humOscs.forEach(({ osc, freq }) => {
    osc.frequency.cancelScheduledValues(t);
    osc.frequency.setValueAtTime(osc.frequency.value, t);
    osc.frequency.linearRampToValueAtTime(freq * SAG_PITCH, t + seconds);
  });
  humBus.gain.cancelScheduledValues(t);
  humBus.gain.setValueAtTime(humBus.gain.value, t);
  humBus.gain.linearRampToValueAtTime(HUM_LEVEL * 0.85, t + seconds);
}

/** A soft crackle of static as the colour comes back: a low bump, static
 * that fades in rather than hitting all at once (with its hiss filtered
 * off), and a faint rising chirp. */
export function smack() {
  if (!ctx || muted || !enabled) return;
  const t = ctx.currentTime + 0.01;
  // A soft low bump, eased in.
  const bump = ctx.createOscillator();
  const bg = ctx.createGain();
  bump.frequency.setValueAtTime(90, t);
  bump.frequency.exponentialRampToValueAtTime(55, t + 0.12);
  bg.gain.setValueAtTime(0.0001, t);
  bg.gain.exponentialRampToValueAtTime(0.16, t + 0.025);
  bg.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
  bump.connect(bg).connect(master);
  bump.start(t);
  bump.stop(t + 0.35);
  // The static: as soft as ever, but crisp: brighter, finer-grained and
  // quicker to hit than a muffled rumble.
  crackle(t, 0.32, 0.1, 2800, { attack: 0.006, highFreq: 11000, grainMs: 6 });
  // A faint rising chirp as the colour comes back.
  const chirp = ctx.createOscillator();
  const cg = ctx.createGain();
  chirp.type = 'triangle';
  chirp.frequency.setValueAtTime(400, t + 0.03);
  chirp.frequency.exponentialRampToValueAtTime(1600, t + 0.16);
  cg.gain.setValueAtTime(0.0001, t + 0.03);
  cg.gain.exponentialRampToValueAtTime(0.018, t + 0.06);
  cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
  chirp.connect(cg).connect(master);
  chirp.start(t + 0.03);
  chirp.stop(t + 0.22);
  if (humOn) {
    humOscs.forEach(({ osc, freq }) => {
      osc.frequency.cancelScheduledValues(t);
      // Snaps back up, a hair past where it was, and settles.
      osc.frequency.setValueAtTime(osc.frequency.value, t);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.02, t + 0.1);
      osc.frequency.exponentialRampToValueAtTime(freq, t + 0.35);
    });
    humBus.gain.cancelScheduledValues(t);
    humBus.gain.setValueAtTime(humBus.gain.value, t);
    humBus.gain.linearRampToValueAtTime(HUM_LEVEL, t + 0.6);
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

/** The wide backspace key going down: a muffled, rounder thock than a
 * letter's click (key()). */
export function backspaceDown() {
  if (!ctx || muted || !enabled || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  const src = noiseSource();
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 1400;
  const g = ctx.createGain();
  envelope(g, t, 0.003, 0.18, 0.045);
  src.connect(lp).connect(g).connect(master);
  src.start(t, Math.random() * 1.5);
  src.stop(t + 0.07);
  const body = ctx.createOscillator();
  const bg = ctx.createGain();
  body.frequency.value = 120 + Math.random() * 20;
  envelope(bg, t, 0.003, 0.1, 0.05);
  body.connect(bg).connect(master);
  body.start(t);
  body.stop(t + 0.07);
}

/** The backspace key coming back up: a lighter, higher tick. */
export function backspaceUp() {
  if (!ctx || muted || !enabled || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  const src = noiseSource();
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 2600;
  bp.Q.value = 1.2;
  const g = ctx.createGain();
  envelope(g, t, 0.002, 0.07, 0.02);
  src.connect(bp).connect(g).connect(master);
  src.start(t, Math.random() * 1.5);
  src.stop(t + 0.04);
}

/** An article card lighting up under the pointer or a finger: the dry little
 * crackle of static a CRT makes when a bright patch hits the screen. Very
 * short and quiet, and at most one every CARD_BLIP_GAP_MS, so sweeping the
 * pointer over a row of cards doesn't rattle. */
const CARD_BLIP_GAP_MS = 120;
let lastCardBlip = 0;

export function cardBlip() {
  if (!ctx || muted || !enabled || ctx.state !== 'running') return;
  const nowMs = performance.now();
  if (nowMs - lastCardBlip < CARD_BLIP_GAP_MS) return;
  lastCardBlip = nowMs;
  const t = ctx.currentTime;
  // The crackle: a few milliseconds of high, band-limited noise.
  const src = noiseSource();
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 2400;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 7000;
  const g = ctx.createGain();
  envelope(g, t, 0.001, 0.07, 0.022);
  src.connect(hp).connect(lp).connect(g).connect(master);
  src.start(t, Math.random() * 1.5);
  src.stop(t + 0.035);
  // Under it, a faint electrical tick.
  const tick = ctx.createOscillator();
  const tg = ctx.createGain();
  tick.type = 'square';
  tick.frequency.value = 180;
  envelope(tg, t, 0.001, 0.012, 0.012);
  tick.connect(tg).connect(master);
  tick.start(t);
  tick.stop(t + 0.02);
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

/** A threat alert from the RealityCheck antivirus (components/antivirus/):
 * two soft sine notes, falling, like an operating-system notification. */
export function alertChime() {
  if (!ctx || muted || !enabled || ctx.state !== 'running') return;
  const t = ctx.currentTime + 0.01;
  [
    [988, 0],
    [740, 0.13],
  ].forEach(([freq, at]) => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    // A gentle attack and a long fade: soft, not a beep.
    envelope(g, t + at, 0.015, 0.45, 0.6);
    osc.connect(g).connect(master);
    osc.start(t + at);
    osc.stop(t + at + 0.7);
  });
}

/** RealityCheck giving a section the all clear: the alert's two notes,
 * rising instead of falling. */
export function cleanChime() {
  if (!ctx || muted || !enabled || ctx.state !== 'running') return;
  const t = ctx.currentTime + 0.01;
  [
    [740, 0],
    [988, 0.13],
  ].forEach(([freq, at]) => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    envelope(g, t + at, 0.015, 0.45, 0.6);
    osc.connect(g).connect(master);
    osc.start(t + at);
    osc.stop(t + at + 0.7);
  });
}

/** A rubber stamp coming down on a case file (a stage of the article done):
 * a soft low thud with a papery slap on top. */
export function stamp() {
  if (!ctx || muted || !enabled || ctx.state !== 'running') return;
  const t = ctx.currentTime + 0.005;
  thump(t, 62, 0.32, 0.16);
  const src = noiseSource();
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 1400;
  const g = ctx.createGain();
  envelope(g, t, 0.002, 0.14, 0.07);
  src.connect(lp).connect(g).connect(master);
  src.start(t, Math.random() * 1.5);
  src.stop(t + 0.1);
}

/** The verdict (the article is ready): three quick rising square-wave
 * notes, an old terminal's "access granted". */
export function verdict() {
  if (!ctx || muted || !enabled || ctx.state !== 'running') return;
  const t = ctx.currentTime + 0.01;
  [
    [523, 0],
    [659, 0.09],
    [1047, 0.18],
  ].forEach(([freq, at], i) => {
    const osc = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2600;
    const g = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = freq;
    envelope(g, t + at, 0.004, i === 2 ? 0.09 : 0.06, i === 2 ? 0.45 : 0.12);
    osc.connect(lp).connect(g).connect(master);
    osc.start(t + at);
    osc.stop(t + at + 0.55);
  });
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
