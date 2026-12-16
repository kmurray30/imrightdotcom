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

export function HeroImage({ slug, images }) {
  const filename = images?.hero;
  if (!filename) return null;
  return (
    <PhotoFrame kind="hero">
      <img className="article-hero-image" src={imageUrl(slug, filename)} alt="" loading="eager" />
    </PhotoFrame>
  );
}

export function SectionImage({ slug, images, sectionIndex }) {
  const filename = images?.[`section-${sectionIndex}`];
  if (!filename) return null;
  return (
    <PhotoFrame kind="section">
      <img className="article-section-image" src={imageUrl(slug, filename)} alt="" loading="lazy" />
    </PhotoFrame>
  );
}
