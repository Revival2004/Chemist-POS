import React, { useMemo, useState } from 'react';
import { Check, Copy, Download, ExternalLink, Monitor, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'header' | 'card';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ variant = 'header' }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [copied, setCopied] = useState(false);

  const inIframe = useMemo(() => {
    try {
      return typeof window !== 'undefined' && window.self !== window.top;
    } catch {
      return true;
    }
  }, []);

  const appUrl = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return window.location.origin + '/';
  }, []);

  const handleCopyUrl = async () => {
    if (!appUrl) return;
    try {
      await navigator.clipboard.writeText(appUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be restricted inside some frames
    }
  };

  if (isInstalled) {
    return null;
  }

  // Native Chrome / Edge one-click install prompt (desktop & Android when opened directly)
  if (isInstallable && !inIframe) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={
          variant === 'card'
            ? 'inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0'
            : 'inline-flex items-center gap-1.5 px-2.5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0'
        }
        title="Install Insight POS as a mini app in Chrome"
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span className={variant === 'card' ? '' : 'hidden sm:inline'}>
          {variant === 'card' ? 'Install App' : 'Install'}
        </span>
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowGuide(true)}
        className={
          variant === 'card'
            ? 'inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0'
            : 'inline-flex items-center gap-1.5 px-2.5 py-2 border border-[#CBD5E1] dark:border-slate-700 text-[#102A43] dark:text-slate-200 hover:bg-[#F4F7FB] dark:hover:bg-slate-800 text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0'
        }
        title="Install Insight POS as a standalone mini app"
      >
        <Download className={variant === 'card' ? 'w-3.5 h-3.5 shrink-0' : 'w-3.5 h-3.5 text-[#1565C0] dark:text-blue-400 shrink-0'} />
        <span className={variant === 'card' ? '' : 'hidden sm:inline'}>
          {isIOS ? 'Install on iOS' : 'Install App'}
        </span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Download className="w-4 h-4 text-[#1565C0] dark:text-blue-400 shrink-0" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                  {isIOS ? 'Install on iPhone / iPad' : 'Install as a Chrome Mini App'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close install guide"
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {inIframe && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 space-y-2">
                  <p className="font-semibold">Open the app in its own Chrome tab first</p>
                  <p className="text-[11px]">
                    Chrome hides the install option when an app is inside a preview frame. Open the direct link below, then install it as its own app window.
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {appUrl && (
                      <a
                        href={appUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#1565C0] hover:bg-[#104E96] text-white text-[11px] font-semibold rounded-lg"
                      >
                        Open in New Tab
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopyUrl()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 text-[11px] font-semibold rounded-lg cursor-pointer"
                    >
                      {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                      {copied ? 'Link Copied' : 'Copy Link'}
                    </button>
                  </div>
                </div>
              )}

              {isIOS ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-slate-100">
                    <Smartphone className="w-3.5 h-3.5 text-[#1565C0]" />
                    <span>Safari on iPhone / iPad</span>
                  </div>
                  <p>1. Open the app URL directly in <strong>Safari</strong>.</p>
                  <p>2. Tap the <strong>Share</strong> icon in Safari&apos;s toolbar.</p>
                  <p>3. Scroll down and tap <strong>Add to Home Screen</strong>.</p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-1.5">
                    <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-slate-100">
                      <Monitor className="w-3.5 h-3.5 text-[#1565C0]" />
                      <span>Chrome on Computer (Windows / Mac / Chromebook)</span>
                    </div>
                    <p>1. Click the <strong>Install</strong> icon on the right side of Chrome&apos;s address bar.</p>
                    <p>
                      2. Or click <strong>⋮</strong> → <strong>Cast, save, and share</strong> → <strong>Install page as app…</strong> (or <strong>Install Insight POS</strong>).
                    </p>
                  </div>

                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-1.5">
                    <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-slate-100">
                      <Smartphone className="w-3.5 h-3.5 text-[#1565C0]" />
                      <span>Chrome on Android Phone / Tablet</span>
                    </div>
                    <p>1. Open the link directly in <strong>Chrome</strong>.</p>
                    <p>
                      2. Tap <strong>⋮</strong> (top right) → <strong>Install app</strong> (or <strong>Add to Home screen</strong> → <strong>Install</strong>).
                    </p>
                  </div>
                </div>
              )}

              {!inIframe && appUrl && (
                <div className="flex items-center justify-between gap-2 pt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="truncate font-mono-num">{appUrl}</span>
                  <button
                    type="button"
                    onClick={() => void handleCopyUrl()}
                    className="inline-flex items-center gap-1 font-semibold text-[#1565C0] dark:text-blue-400 hover:underline shrink-0 cursor-pointer"
                  >
                    {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="px-4 py-2 bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                Got it
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
