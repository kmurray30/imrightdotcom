import { NotFound } from './NotFound.jsx';
import { useAuth } from '../../context/AuthContext.jsx';

/** Renders its children for admins only. Everyone else gets the same "Page
 * not found." as an unknown URL (the server 404s these APIs for non-admins
 * too), and nothing renders while the account is still loading. */
export function AdminRoute({ children }) {
  const { user, isLoading } = useAuth();
  if (isLoading) return null;
  if (!user?.isAdmin) return <NotFound />;
  return children;
}
