import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  try {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || refreshing) return;
      refreshing = true;
      window.location.reload();
    });

    registerSW({
      immediate: true,
      onRegisteredSW(_swUrl, registration) {
        if (!registration) return;
        const checkForUpdate = () => {
          if (navigator.onLine) {
            void registration.update().catch(() => {});
          }
        };
        checkForUpdate();
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            checkForUpdate();
          }
        });
        window.setInterval(checkForUpdate, 5 * 60 * 1000);
      },
      onRegisterError(error) {
        console.warn('Service worker registration skipped:', error);
      },
    });
  } catch {
    // Safe fallback if SW registration is unavailable in restricted contexts
  }
}

createRoot(document.getElementById('root')!).render(<App />);
