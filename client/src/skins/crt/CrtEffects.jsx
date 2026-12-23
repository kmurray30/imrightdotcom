import { useEffect, useSyncExternalStore } from 'react';
import { useSkin } from '../skinState.js';
import { CRT_SOUND_SKINS, COLOR_GLITCH_SKINS, TEXT_GLITCH_SKINS } from '../skins.js';
import { prefersReducedMotion, startLinkGlitches } from '../../components/ui/glitchText.js';
import * as crt from './crtAudio.js';
import { startColorGlitch, triggerPop } from './colorGlitch.js';
import { passedThisSession, setGate, useGate } from './gate.js';

// How long to wait, on opening, to see whether the browser lets sound start
// without a click before showing the "click to open" screen.
const GATE_CHECK_MS = 150;

const IS_TOUCH = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

/* Mounted once in App. In the skins listed in skins.js it runs the CRT
 * sound (from page load where the browser allows it, otherwise from a
 * "click to open" screen, gate.js), the colour-fade glitch and, in the
 * glitch-text skins, the link-text glitches. Leaving those skins stops
 * both. */
export function CrtEffects() {
  const skin = useSkin();
  const sound = CRT_SOUND_SKINS.includes(skin);
  const glitch = COLOR_GLITCH_SKINS.includes(skin);
  const textGlitch = TEXT_GLITCH_SKINS.includes(skin);

  const gate = useGate();

  useEffect(() => {
    if (!sound) {
      setGate('passed');
      return undefined;
    }
    crt.setEnabled(true);
    // Try straight away: browsers that allow this page sound without a click
    // play it now; elsewhere the "click to open" screen asks for one.
    if (crt.ensureContext()) crt.powerOn();
    const check = () => {
      if (crt.isMuted() || crt.isRunning() || !crt.ensureContext() || passedThisSession()) setGate('passed');
      else setGate('shown');
    };
    let checkTimer = window.setTimeout(check, GATE_CHECK_MS);
    // Any tap, click or key starts the sound if the browser hasn't let it
    // yet (the screen's own click, or any tap once the site was opened).
    const gestures = ['pointerdown', 'keydown', 'touchend', 'click'];
    let armed = false;
    const disarm = () => {
      if (armed) gestures.forEach((type) => window.removeEventListener(type, onGesture, true));
      armed = false;
    };
    const arm = () => {
      if (!armed) gestures.forEach((type) => window.addEventListener(type, onGesture, true));
      armed = true;
    };
    function onGesture(event) {
      // The sound menu item decides for itself (on or off).
      if (event.target instanceof Element && event.target.closest('.sound-toggle')) return;
      crt.unlock();
      crt.powerOn();
      if (crt.isAudible()) disarm();
    }
    arm();
    // Coming back to the tab: start the sound again. If the browser won't
    // without a tap (iPhone, after the app was in the background), the next
    // tap does it; the "tap to open" screen is only for the first open and a refresh (gate.js).
    const onVisibility = () => {
      if (document.hidden) {
        crt.suspend();
        return;
      }
      crt.resume();
      window.clearTimeout(checkTimer);
      checkTimer = window.setTimeout(() => {
        if (passedThisSession()) {
          if (!crt.isRunning()) arm();
        } else {
          check();
        }
      }, 400);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearTimeout(checkTimer);
      disarm();
      document.removeEventListener('visibilitychange', onVisibility);
      crt.powerOff();
      crt.setEnabled(false);
    };
  }, [sound]);

  useEffect(() => (glitch ? startColorGlitch() : undefined), [glitch]);

  // Now and then a few letters of a link on screen glitch (glitchText.js).
  useEffect(() => (textGlitch ? startLinkGlitches({ onGlitch: crt.glitchTick }) : undefined), [textGlitch]);

  if (!sound || gate !== 'shown') return null;
  const open = () => {
    crt.unlock();
    crt.powerOn();
    setGate('passed');
    if (glitch && !prefersReducedMotion()) triggerPop();
  };
  return (
    <div
      className="crt-gate"
      role="button"
      tabIndex={0}
      aria-label="Open the site, with sound"
      onClick={open}
      onKeyDown={open}
      ref={(el) => el?.focus({ preventScroll: true })}
    >
      <p className="crt-gate-message">{IS_TOUCH ? 'tap to open' : 'click to open'}</p>
    </div>
  );
}

/** Sound on/off, in the header menu, in the CRT sound skins. On by default. */
export function SoundMenuItem() {
  const skin = useSkin();
  // Shows the setting (on unless muted), even before the browser lets sound
  // start. The menu stays open so the change is visible.
  const muted = useSyncExternalStore(crt.subscribe, crt.isMuted);
  if (!CRT_SOUND_SKINS.includes(skin)) return null;
  return (
    <button
      type="button"
      className="link-button sound-toggle"
      aria-pressed={!muted}
      onClick={() => {
        if (muted) {
          crt.unlock();
          crt.setMuted(false);
          crt.powerOn();
        } else {
          crt.setMuted(true);
        }
      }}
    >
      Sound: {muted ? 'off' : 'on'}
    </button>
  );
}
