import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { FEATURED_SKINS, SKINS } from './skins.js';
import { exitSkinPreview, setSkin, unlockSkins, useSkin } from './skinState.js';

// Featured skins first (skins.js), then the rest in their usual order.
const GALLERY = [
  ...FEATURED_SKINS.map((id) => SKINS.find((skin) => skin.id === id)).filter(Boolean),
  ...SKINS.filter((skin) => !FEATURED_SKINS.includes(skin.id)),
];

const FRAME_SIZES = {
  desktop: { width: 1280, height: 860 },
  phone: { width: 390, height: 780 },
};

/** A live, non-interactive render of the real site in one skin: an iframe
 * at full size (with ?skin-frame=<id>, so it remembers nothing), scaled down
 * to the card's width. */
function SkinFrame({ skinId, path, device }) {
  const boxRef = useRef(null);
  const [scale, setScale] = useState(0.3);
  const size = FRAME_SIZES[device];

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return undefined;
    const observer = new ResizeObserver(([entry]) => setScale(entry.contentRect.width / size.width));
    observer.observe(box);
    return () => observer.disconnect();
  }, [size.width]);

  const separator = path.includes('?') ? '&' : '?';
  return (
    <div
      ref={boxRef}
      className={`skins-frame skins-frame-${device}`}
      style={{ aspectRatio: `${size.width} / ${size.height}` }}
    >
      <iframe
        title={`${skinId} preview`}
        src={`${path}${separator}skin-frame=${skinId}`}
        width={size.width}
        height={size.height}
        style={{ transform: `scale(${scale})` }}
        loading="lazy"
        tabIndex={-1}
        scrolling="no"
      />
    </div>
  );
}

/** /skins (linked from the nav menu's "Skins" item, which only admins and
 * ?skins browsers get): every skin side by side, each a live preview of the
 * home page or an article, with a button to switch. */
export function SkinsPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const active = useSkin();
  const [view, setView] = useState('home');
  const [device, setDevice] = useState('desktop');
  const [articlePath, setArticlePath] = useState(null);

  useEffect(() => {
    unlockSkins();
    api
      .get(`/api/discover?seed=${crypto.randomUUID()}&sort=popular&cursor=0`)
      .then((data) => {
        const rows = data?.articles ?? [];
        const pick = rows.find((a) => a.heroImage) ?? rows[0];
        if (pick) setArticlePath(`/a/${pick.id}`);
      })
      .catch(() => {});
  }, []);

  const path = view === 'article' && articlePath ? articlePath : '/';

  return (
    <div className="skins-page">
      <div className="skins-page-head">
        <div>
          <h1>Pick a skin</h1>
          <p className="page-subtitle">
            Live previews of the real site. Choosing one restyles the site for this browser only; nobody else sees a
            change.
          </p>
        </div>
        <div className="skins-controls">
          <div className="skins-segmented" role="group" aria-label="Page to preview">
            <button type="button" className={view === 'home' ? 'is-active' : ''} onClick={() => setView('home')}>
              Home
            </button>
            <button
              type="button"
              className={view === 'article' ? 'is-active' : ''}
              onClick={() => setView('article')}
              disabled={!articlePath}
            >
              Article
            </button>
          </div>
          <div className="skins-segmented" role="group" aria-label="Device">
            <button
              type="button"
              className={device === 'desktop' ? 'is-active' : ''}
              onClick={() => setDevice('desktop')}
            >
              Desktop
            </button>
            <button type="button" className={device === 'phone' ? 'is-active' : ''} onClick={() => setDevice('phone')}>
              Phone
            </button>
          </div>
          {/* Admins always have the Skins menu link; anyone else who got here
           * via ?skins can go back to Classic and drop the link. */}
          {!user?.isAdmin && (
            <button
              type="button"
              onClick={() => {
                exitSkinPreview();
                navigate('/');
              }}
            >
              Exit preview
            </button>
          )}
        </div>
      </div>
      <div className={`skins-grid skins-grid-${device}`}>
        {GALLERY.map((skin) => (
          <div key={skin.id} className={`skins-card${skin.id === active ? ' is-active' : ''}`}>
            {/* Not a <button>: every skin restyles buttons, and this one only
             * wraps the preview. */}
            <div
              role="button"
              tabIndex={0}
              className="skins-card-preview"
              onClick={() => setSkin(skin.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  setSkin(skin.id);
                }
              }}
              aria-label={`Use the ${skin.name} skin`}
            >
              <SkinFrame skinId={skin.id} path={path} device={device} />
            </div>
            <div className="skins-card-body">
              <div className="skins-card-title">
                <h2>{skin.name}</h2>
                <span className="skins-card-swatches" aria-hidden="true">
                  {skin.swatches.map((color) => (
                    <i key={color} style={{ background: color }} />
                  ))}
                </span>
              </div>
              <p>{skin.blurb}</p>
              <button
                type="button"
                className={skin.id === active ? '' : 'button-primary'}
                disabled={skin.id === active}
                onClick={() => setSkin(skin.id)}
              >
                {skin.id === active ? 'Current skin' : 'Use this skin'}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
