/** Images live at a stable URL namespace regardless of where they physically
 * resolve on disk (dev vs. prod volume) — see serve-site.js's /article-images
 * mount and the plan's image durability fix. Exported so ArticleCard can
 * build the same URL for its Discover-feed thumbnail. */
export function imageUrl(slug, filename) {
  return `/article-images/${slug}/${filename}`;
}

/** Every article photo sits in a .photo-frame. By default the frame is
 * display: contents, so it adds no box and no skin sees it; a skin that wants
 * to draw over a photo (grain, a date stamp, brackets) gives it a box and uses
 * its ::before/::after, which an <img> cannot have. */
export function PhotoFrame({ kind, children }) {
  return <span className={`photo-frame photo-frame-${kind}`}>{children}</span>;
}

const webLink = (url) => (/^https?:\/\//.test(url ?? '') ? url : null);

function CreditLink({ url, children }) {
  const href = webLink(url);
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ) : (
    children
  );
}

/** Who took the photo: "Photo: Jane Doe, CC BY-SA 4.0, via Wikimedia Commons". Saved with the
 * article (articleData.images['hero-credit']); older articles have none. */
function PhotoCredit({ credit }) {
  if (!credit?.site) return null;
  const { site, url, by, license, licenseUrl } = credit;
  return (
    <small className="photo-credit">
      Photo: {by && <>{by}, </>}
      {license && (
        <>
          <CreditLink url={licenseUrl}>{license}</CreditLink>,{' '}
        </>
      )}
      {by || license ? 'via ' : ''}
      <CreditLink url={url}>{site}</CreditLink>
    </small>
  );
}

export function HeroImage({ slug, images }) {
  const filename = images?.hero;
  if (!filename) return null;
  return (
    <>
      <PhotoFrame kind="hero">
        <img className="article-hero-image" src={imageUrl(slug, filename)} alt="" loading="eager" fetchPriority="high" />
      </PhotoFrame>
      <PhotoCredit credit={images['hero-credit']} />
    </>
  );
}

export function SectionImage({ slug, images, sectionIndex }) {
  const filename = images?.[`section-${sectionIndex}`];
  if (!filename) return null;
  return (
    <>
      <PhotoFrame kind="section">
        <img className="article-section-image" src={imageUrl(slug, filename)} alt="" loading="lazy" />
      </PhotoFrame>
      <PhotoCredit credit={images[`section-${sectionIndex}-credit`]} />
    </>
  );
}
