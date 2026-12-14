import { Navigate, createLazyFileRoute } from '@tanstack/react-router';

// Non-Sentry upstream page: retired in Phase 2, old bookmarks fall back safely.
export const Route = createLazyFileRoute('/_authed/_dashboard/config/engines/$engineId')({
  component: () => <Navigate to="/config/global" replace />,
});
