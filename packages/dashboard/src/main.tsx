import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from '@tanstack/react-router';
import { ThemeProvider } from './hooks/useTheme';
import { getTauriDesktopBridge } from './lib/tauri-desktop';
import { dismissBootSplash } from './lib/boot-splash';
import { NotchReceiptView } from './components/NotchReceiptView';
import { DesktopWidgetView } from './components/DesktopWidgetView';
import { TrayPopoverView } from './components/TrayPopoverView';
import { router } from './router';
import './index.css';

if (getTauriDesktopBridge()?.platform === 'darwin') {
  document.documentElement.classList.add('tauri-darwin');
}

const desktopView = getTauriDesktopBridge()
  ? new URLSearchParams(location.search).get('view')
  : null;

/** Removes the static index.html startup shell once the app has committed. */
function BootSplashExit() {
  useEffect(() => {
    dismissBootSplash();
  }, []);
  return null;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      <BootSplashExit />
      {desktopView === 'tray-popover' ? (
        <TrayPopoverView />
      ) : desktopView === 'notch-receipt' ? (
        <NotchReceiptView />
      ) : desktopView === 'desktop-widget' ? (
        <DesktopWidgetView />
      ) : (
        <RouterProvider router={router} />
      )}
    </ThemeProvider>
  </StrictMode>,
);
