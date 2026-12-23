import { Link } from 'react-router-dom';

/** Nothing at this address (or nothing this visitor may see): a line, and the way back. */
export function NotFound({ children = 'Page not found.' }) {
  return (
    <div className="not-found">
      <p className="empty-state">{children}</p>
      <p className="not-found-more">You were still right to look.</p>
      <Link className="button-primary" to="/">
        Prove something else
      </Link>
    </div>
  );
}
