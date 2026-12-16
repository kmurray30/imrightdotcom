import { useEffect, useSyncExternalStore } from 'react';
import { useSkin } from '../skinState.js';
import { CRT_SOUND_SKINS, COLOR_GLITCH_SKINS } from '../skins.js';
import * as crt from './crtAudio.js';
import { startColorGlitch } from './colorGlitch.js';

/* Mounted once in App. In the skins listed in skins.js it runs the CRT
 * sound (hum from the first click or keypress on, since browsers allow no
 * sound before one) and the colour-fade glitch. Leaving those skins stops
 * both. */
export function CrtEffects() {
  const skin = useSkin();
  const sound = CRT_SOUND_SKINS.includes(skin);
  const glitch = COLOR_GLITCH_SKINS.includes(skin);

  useEffect(() => {
    if (!sound) return undefined;
    crt.setEnabled(true);
    const start = () => {
      if (crt.unlock()) crt.powerOn();
    };
    if (crt.isUnlocked()) start();
    const onGesture = () => {
      start();
      window.removeEventListener('pointerdown', onGesture, true);
      window.removeEventListener('keydown', onGesture, true);
    };
    window.addEventListener('pointerdown', onGesture, true);
    window.addEventListener('keydown', onGesture, true);
    const onVisibility = () => (document.hidden ? crt.suspend() : crt.resume());
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pointerdown', onGesture, true);
      window.removeEventListener('keydown', onGesture, true);
      document.removeEventListener('visibilitychange', onVisibility);
      crt.powerOff();
      crt.setEnabled(false);
    };
  }, [sound]);

  useEffect(() => (glitch ? startColorGlitch() : undefined), [glitch]);

  return null;
}

/** The header's speaker button, in the CRT sound skins. */
export function SoundToggle() {
  const skin = useSkin();
  const muted = useSyncExternalStore(crt.subscribeMuted, crt.isMuted);
  if (!CRT_SOUND_SKINS.includes(skin)) return null;
  return (
    <button
      type="button"
      className="sound-toggle"
      aria-label={muted ? 'Turn sound on' : 'Mute sound'}
      title={muted ? 'Sound off' : 'Sound on'}
      aria-pressed={!muted}
      onClick={() => {
        crt.unlock();
        crt.setMuted(!muted);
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
