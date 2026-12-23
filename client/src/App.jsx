import { useEffect, useRef } from 'react';
import { Routes, Route, useLocation, useNavigationType } from 'react-router-dom';
import { checkLiveVersion, isStaleBuild } from './appVersion.js';
import { AuthProvider } from './context/AuthContext.jsx';
import { GuestGateProvider } from './context/GuestGateContext.jsx';
import { Toaster } from './components/ui/Toast.jsx';
import { BackgroundTasks } from './tasks/BackgroundTasks.jsx';
import { Header } from './components/layout/Header.jsx';
import { AdminRoute } from './components/layout/AdminRoute.jsx';
import { useAuth } from './context/AuthContext.jsx';
import { setSkinAdmin } from './skins/skinState.js';
import { HomePage } from './pages/HomePage.jsx';
import { NotFound } from './components/layout/NotFound.jsx';
import { ArticlePage } from './pages/ArticlePage.jsx';
import { LoginPage } from './pages/LoginPage.jsx';
import { SignupPage } from './pages/SignupPage.jsx';
import { HistoryPage } from './pages/HistoryPage.jsx';
import { BookmarksPage } from './pages/BookmarksPage.jsx';
import { ProfilePage } from './pages/ProfilePage.jsx';
import { WorkshopPage } from './pages/WorkshopPage.jsx';
import { FeedbackPage } from './pages/FeedbackPage.jsx';
import { BunkyLabPage } from './pages/BunkyLabPage.jsx';
import { SkinsPage } from './skins/SkinsPage.jsx';
import { CrtEffects } from './skins/crt/CrtEffects.jsx';
import { startCardHighlight } from './components/discover/cardHighlight.js';

/** When a newer build of the site is live than the one this tab runs (appVersion.js), the next
 * page change loads that page fresh, so the tab picks up the new build. */
function StaleBuildReload() {
  const location = useLocation();
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (isStaleBuild()) window.location.reload();
  }, [location.key]);

  useEffect(() => {
    function onVisible() {
      if (document.visibilityState === 'visible') checkLiveVersion();
    }
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onVisible);
    };
  }, []);

  return null;
}

/** Opening a new page starts it at the top. Back and forward keep the
 * browser's own scroll restoring. */
function ScrollToTop() {
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  useEffect(() => {
    if (navigationType !== 'POP') window.scrollTo(0, 0);
  }, [pathname, navigationType]);
  return null;
}

/** An admin's browser gets their own pick of skin; everyone else the default
 * (skins/skinState.js). Decided once the account has loaded. */
function SkinForAccount() {
  const { user, isLoading } = useAuth();
  const isAdmin = Boolean(user?.isAdmin);
  useEffect(() => {
    if (!isLoading) setSkinAdmin(isAdmin);
  }, [isAdmin, isLoading]);
  return null;
}

export default function App() {
  useEffect(() => startCardHighlight(), []);
  return (
    <AuthProvider>
      <GuestGateProvider>
        <SkinForAccount />
        <div className="safe-area-top" aria-hidden="true" />
        <Header />
        <main className="app-main">
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/a/:id" element={<ArticlePage />} />
            <Route path="/a/:id/:slug" element={<ArticlePage />} />
            <Route path="/u/:username" element={<ProfilePage />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/bookmarks" element={<BookmarksPage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/signup" element={<SignupPage />} />
            {/* One route for both, so starting a workbench (its first Run) keeps the page and its edits. */}
            <Route
              path="/workshop/:runId?"
              element={
                <AdminRoute>
                  <WorkshopPage />
                </AdminRoute>
              }
            />
            <Route
              path="/feedback"
              element={
                <AdminRoute>
                  <FeedbackPage />
                </AdminRoute>
              }
            />
            <Route path="/bunky" element={<BunkyLabPage />} />
            <Route
              path="/skins"
              element={
                <AdminRoute>
                  <SkinsPage />
                </AdminRoute>
              }
            />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </main>
        <Toaster />
        <BackgroundTasks />
        <StaleBuildReload />
        <ScrollToTop />
        <CrtEffects />
      </GuestGateProvider>
    </AuthProvider>
  );
}
