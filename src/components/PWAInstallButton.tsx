import React, { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'header' | 'card';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ variant = 'header' }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={
          variant === 'card'
            ? 'inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0'
            : 'inline-flex items-center gap-1.5 px-2.5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0'
        }
        title="Install BlueCross POS App on Android / Desktop"
      >
        <Download className="w-3.5 h-3.5" />
        <span>{variant === 'card' ? 'Install Android / Desktop App' : 'Install App'}</span>
      </button>
    );
  }

  if (isIOS || variant === 'card') {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowGuide(true)}
          className={
            variant === 'card'
              ? 'inline-flex items-center gap-2 px-4 py-2 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 border border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-300 text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0'
              : 'inline-flex items-center gap-1.5 px-2.5 py-2 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0'
          }
          title="Install on Android or iOS"
        >
          <Smartphone className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
          <span>{isIOS ? 'Install on iOS' : 'Android Install'}</span>
        </button>

        {showGuide && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-sm overflow-hidden shadow-xl">
              <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  {isIOS ? 'Install on iPhone / iPad' : 'Install BlueCross POS on Android'}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-5 space-y-3 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {isIOS ? (
                  <>
                    <p>1. Tap the <strong>Share</strong> button in the Safari toolbar.</p>
                    <p>2. Scroll down and tap <strong>Add to Home Screen</strong>.</p>
                  </>
                ) : (
                  <>
                    <p>1. Open this app URL in <strong>Chrome for Android</strong>.</p>
                    <p>2. Tap the <strong>Install App</strong> banner or Chrome menu (⋮) → <strong>Install app</strong>.</p>
                    <p>3. For a Play Store / standalone <code>.apk</code> package, run <code>npm run build</code> and wrap <code>dist/</code> with PWABuilder or Capacitor Android Studio.</p>
                  </>
                )}
              </div>
              <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
