import { useEffect, useSyncExternalStore } from 'react';
import { useSkin } from '../skinState.js';
import { CRT_SOUND_SKINS, COLOR_GLITCH_SKINS, TEXT_GLITCH_SKINS } from '../skins.js';
import { startLinkGlitches } from '../../components/ui/glitchText.js';
import * as crt from './crtAudio.js';
import { startColorGlitch, triggerPop } from './colorGlitch.js';
import { useAuth } from '../../context/AuthContext.jsx';

/* Mounted once in App. In the skins listed in skins.js it runs the CRT
 * sound (from page load where the browser allows it, otherwise from the
 * first click, tap or keypress), the colour-fade glitch and, in the
 * glitch-text skins, the link-text glitches. Leaving those skins stops
 * both. */
export function CrtEffects() {
  const skin = useSkin();
  const sound = CRT_SOUND_SKINS.includes(skin);
  const glitch = COLOR_GLITCH_SKINS.includes(skin);
  const textGlitch = TEXT_GLITCH_SKINS.includes(skin);

  useEffect(() => {
    if (!sound) return undefined;
    crt.setEnabled(true);
    // Try straight away: browsers that allow this page sound without a click
    // play it now; the rest start on the first click, tap or keypress.
    if (crt.ensureContext()) crt.powerOn();
    const gestures = ['pointerdown', 'keydown', 'touchend', 'click'];
    const onGesture = (event) => {
      // The speaker button decides for itself (on or off).
      if (event.target instanceof Element && event.target.closest('.sound-toggle')) return;
      crt.unlock();
      crt.powerOn();
      if (crt.isAudible()) gestures.forEach((type) => window.removeEventListener(type, onGesture, true));
    };
    gestures.forEach((type) => window.addEventListener(type, onGesture, true));
    const onVisibility = () => (document.hidden ? crt.suspend() : crt.resume());
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      gestures.forEach((type) => window.removeEventListener(type, onGesture, true));
      document.removeEventListener('visibilitychange', onVisibility);
      crt.powerOff();
      crt.setEnabled(false);
    };
  }, [sound]);

  useEffect(() => (glitch ? startColorGlitch() : undefined), [glitch]);
  const { user } = useAuth();

  // Now and then a few letters of a link on screen glitch (glitchText.js).
  useEffect(() => (textGlitch ? startLinkGlitches({ onGlitch: crt.glitchTick }) : undefined), [textGlitch]);

  // Admins get a button that fires the pop back to colour at once (debugging).
  if (!glitch || !user?.isAdmin) return null;
  return (
    <button type="button" className="crt-debug-pop" onClick={triggerPop} title="Fire the colour pop now (admin debug)">
      ⚡ glitch
    </button>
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
