import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from '@tanstack/react-router';
import { ThemeProvider } from './hooks/useTheme';
import { getTauriDesktopBridge } from './lib/tauri-desktop';
import { NotchReceiptView } from './components/NotchReceiptView';
import { TrayPopoverView } from './components/TrayPopoverView';
import { router } from './router';
import './index.css';

if (getTauriDesktopBridge()?.platform === 'darwin') {
  document.documentElement.classList.add('tauri-darwin');
}

const desktopView = getTauriDesktopBridge()
  ? new URLSearchParams(location.search).get('view')
  : null;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      {desktopView === 'tray-popover' ? (
        <TrayPopoverView />
      ) : desktopView === 'notch-receipt' ? (
        <NotchReceiptView />
      ) : (
        <RouterProvider router={router} />
      )}
    </ThemeProvider>
  </StrictMode>,
);
