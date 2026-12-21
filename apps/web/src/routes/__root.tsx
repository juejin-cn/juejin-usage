import { createRootRoute, Outlet, useLocation } from '@tanstack/react-router';
import { WebShell } from '../WebShell';

function Root() {
  const path = useLocation({ select: location => location.pathname });
  return /\/20[0-9]{2}\/?$/.test(path) ? <Outlet /> : <WebShell />;
}

export const Route = createRootRoute({ component: Root });
