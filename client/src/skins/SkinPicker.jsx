import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { SKINS, findSkin } from './skins.js';
import { exitSkinPreview, isFramePreview, setSkin, usePickerUnlocked, useSkin } from './skinState.js';

/** Floating "which skin?" switcher, bottom-right on every page. Only shown
 * to admins and to browsers that opened the site with ?skins / ?skin=<id>
 * (see skinState.js). Styled by skin-ui.css with an id selector so no skin
 * restyles the switcher itself. */
export function SkinPicker() {
  const { user } = useAuth();
  const unlocked = usePickerUnlocked();
  const active = useSkin();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    function handleClickOutside(event) {
      if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  if (isFramePreview || !(unlocked || user?.isAdmin)) return null;
  // The gallery page is itself the picker.
  if (location.pathname === '/skins') return null;

  return (
    <div id="skin-picker" ref={rootRef}>
      {open && (
        <div className="skin-picker-panel" role="dialog" aria-label="Choose a skin">
          <div className="skin-picker-head">
            <strong>Skin preview</strong>
            <span>Only you see this switcher.</span>
          </div>
          <ul className="skin-picker-list">
            {SKINS.map((skin) => (
              <li key={skin.id}>
                <button
                  type="button"
                  className={`skin-picker-option${skin.id === active ? ' is-active' : ''}`}
                  aria-pressed={skin.id === active}
                  onClick={() => setSkin(skin.id)}
                >
                  <span className="skin-picker-swatches" aria-hidden="true">
                    {skin.swatches.map((color) => (
                      <i key={color} style={{ background: color }} />
                    ))}
                  </span>
                  <span className="skin-picker-text">
                    <span className="skin-picker-name">{skin.name}</span>
                    <span className="skin-picker-blurb">{skin.blurb}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="skin-picker-foot">
            <Link to="/skins" onClick={() => setOpen(false)}>
              Compare side by side →
            </Link>
            {!user?.isAdmin && (
              <button type="button" className="skin-picker-exit" onClick={exitSkinPreview}>
                Exit preview
              </button>
            )}
          </div>
        </div>
      )}
      <button
        type="button"
        className="skin-picker-toggle"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span aria-hidden="true">🎨</span> Skin: {findSkin(active)?.name}
      </button>
    </div>
  );
}
