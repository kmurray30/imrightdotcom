import { Routes, Route } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext.jsx';
import { GuestGateProvider } from './context/GuestGateContext.jsx';
import { Header } from './components/layout/Header.jsx';
import { AdminRoute } from './components/layout/AdminRoute.jsx';
import { HomePage } from './pages/HomePage.jsx';
import { ArticlePage } from './pages/ArticlePage.jsx';
import { LoginPage } from './pages/LoginPage.jsx';
import { SignupPage } from './pages/SignupPage.jsx';
import { HistoryPage } from './pages/HistoryPage.jsx';
import { BookmarksPage } from './pages/BookmarksPage.jsx';
import { ProfilePage } from './pages/ProfilePage.jsx';
import { WorkshopPage } from './pages/WorkshopPage.jsx';
import { WorkshopRunPage } from './pages/WorkshopRunPage.jsx';
import { FeedbackPage } from './pages/FeedbackPage.jsx';
import { BunkyLabPage } from './pages/BunkyLabPage.jsx';
import { SkinsPage } from './skins/SkinsPage.jsx';

export default function App() {
  return (
    <AuthProvider>
      <GuestGateProvider>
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
            <Route
              path="/workshop"
              element={
                <AdminRoute>
                  <WorkshopPage />
                </AdminRoute>
              }
            />
            <Route
              path="/workshop/:runId"
              element={
                <AdminRoute>
                  <WorkshopRunPage />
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
            <Route path="/skins" element={<SkinsPage />} />
            <Route path="*" element={<p className="empty-state">Page not found.</p>} />
          </Routes>
        </main>
      </GuestGateProvider>
    </AuthProvider>
  );
}
