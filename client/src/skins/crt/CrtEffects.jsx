import { useEffect, useSyncExternalStore } from 'react';
import { useSkin } from '../skinState.js';
import { CRT_SOUND_SKINS, COLOR_GLITCH_SKINS, TEXT_GLITCH_SKINS } from '../skins.js';
import { prefersReducedMotion, startLinkGlitches } from '../../components/ui/glitchText.js';
import * as crt from './crtAudio.js';
import { startColorGlitch, triggerPop } from './colorGlitch.js';
import { setGate, useGate } from './gate.js';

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
      if (crt.isMuted() || crt.isRunning() || !crt.ensureContext()) setGate('passed');
      else setGate('shown');
    };
    let checkTimer = window.setTimeout(check, GATE_CHECK_MS);
    const gestures = ['pointerdown', 'keydown', 'touchend', 'click'];
    const onGesture = (event) => {
      // The speaker button decides for itself (on or off).
      if (event.target instanceof Element && event.target.closest('.sound-toggle')) return;
      crt.unlock();
      crt.powerOn();
      if (crt.isAudible()) gestures.forEach((type) => window.removeEventListener(type, onGesture, true));
    };
    gestures.forEach((type) => window.addEventListener(type, onGesture, true));
    // Coming back to the tab: if the browser won't restart the sound without
    // a click (iPhone, after the app was in the background), ask again.
    const onVisibility = () => {
      if (document.hidden) {
        crt.suspend();
        return;
      }
      crt.resume();
      window.clearTimeout(checkTimer);
      checkTimer = window.setTimeout(check, 400);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearTimeout(checkTimer);
      gestures.forEach((type) => window.removeEventListener(type, onGesture, true));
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

/** The header's speaker button, in the CRT sound skins. */
export function SoundToggle() {
  const skin = useSkin();
  // The icon shows the setting (on unless muted), even before the browser
  // lets sound start on the first click.
  const muted = useSyncExternalStore(crt.subscribe, crt.isMuted);
  if (!CRT_SOUND_SKINS.includes(skin)) return null;
  return (
    <button
      type="button"
      className="sound-toggle"
      aria-label={muted ? 'Turn sound on' : 'Mute sound'}
      title={muted ? 'Sound off' : 'Sound on'}
      aria-pressed={!muted}
      onClick={() => {
        if (!muted && !crt.isRunning()) {
          // On, but the browser hasn't let it start yet: this click starts it.
          crt.unlock();
          crt.powerOn();
        } else if (muted) {
          crt.unlock();
          crt.setMuted(false);
        } else {
          crt.setMuted(true);
        }
      }}
    >
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M11 5 6 9H3v6h3l5 4V5z" />
        {muted ? (
          <path d="m22 9-6 6M16 9l6 6" />
        ) : (
          <>
            <path d="M15.5 8.5a5 5 0 0 1 0 7" />
            <path d="M18.5 5.5a9 9 0 0 1 0 13" />
          </>
        )}
      </svg>
    </button>
  );
}
