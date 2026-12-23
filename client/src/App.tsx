import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { createAppQueryClient } from './api/queryClient';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { RouteProgress } from './components/RouteProgress';
import { LocaleProvider, useLocale } from './i18n/LocaleProvider';
import { LoginGate, RequireAuth } from './routes/guards';
import { WorkspaceAnimatedRoutes } from './routes/WorkspaceAnimatedRoutes';
import { ThemeBackdropSync } from './theme/ThemeBackdropSync';
import { ThemeProvider } from './theme/ThemeProvider';
import { ThemeVisualEffects } from './theme/ThemeVisualEffects';
import { UploadProgressProvider } from './context/UploadProgressContext';
import { UploadProgressModal } from './components/upload/UploadProgressModal';

// Динамический импорт страниц — каждая страница попадает в отдельный JS‑чанк.
// Это разрезает единый 743 KB "index" на несколько маленьких файлов, которые
// браузер загружает только при переходе на соответствующий маршрут.
const LoginPage = lazy(() => import('./pages/LoginPage'));
const MobilePage = lazy(() => import('./pages/MobilePage'));
const MobileLoginPage = lazy(() => import('./pages/MobileLoginPage'));
const PublicServersPage = lazy(() => import('./pages/PublicServersPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));

const qc = createAppQueryClient();

function AppRoutes() {
  const { publicPageEnabled, publicPageRoute, ready } = useLocale();

  if (!ready) return null;

  return (
    <Suspense fallback={null}>
      <Routes>
        <Route
          path="/login"
          element={
            <LoginGate>
              <LoginPage />
            </LoginGate>
          }
        />
        <Route path="/" element={<WorkspaceAnimatedRoutes />} />
        <Route path="/panel/*" element={<WorkspaceAnimatedRoutes />} />
        <Route
          path="/mobile/login"
          element={
            <LoginGate redirectTo="/mobile">
              <MobileLoginPage />
            </LoginGate>
          }
        />
        <Route
          path="/mobile"
          element={
            <RequireAuth loginPath="/mobile/login">
              <MobilePage />
            </RequireAuth>
          }
        />
        {publicPageEnabled && publicPageRoute ? (
          <Route path={publicPageRoute} element={<PublicServersPage />} />
        ) : publicPageRoute ? (
          <Route path={publicPageRoute} element={<NotFoundPage />} />
        ) : null}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}

export default function App() {
  return (
    <AppErrorBoundary>
      <ThemeProvider>
        <LocaleProvider>
          <QueryClientProvider client={qc}>
            <UploadProgressProvider>
              <BrowserRouter>
                <RouteProgress />
                <ThemeBackdropSync />
                <ThemeVisualEffects />
                <AppRoutes />
                <UploadProgressModal />
              </BrowserRouter>
            </UploadProgressProvider>
          </QueryClientProvider>
        </LocaleProvider>
      </ThemeProvider>
    </AppErrorBoundary>
  );
}
