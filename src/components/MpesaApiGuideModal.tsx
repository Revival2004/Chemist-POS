import React, { useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Info,
  KeyRound,
  Link2,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';

interface MpesaApiGuideModalProps {
  open: boolean;
  onClose: () => void;
  onApplyCallbackUrl?: (url: string) => void;
  onApplySandboxShortcode?: (code: string) => void;
}

export const MpesaApiGuideModal: React.FC<MpesaApiGuideModalProps> = ({
  open,
  onClose,
  onApplyCallbackUrl,
  onApplySandboxShortcode,
}) => {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  if (!open) return null;

  const callbackUrl =
    typeof window !== 'undefined' && window.location.origin.startsWith('https://')
      ? `${window.location.origin}/api/mpesa/callback`
      : 'https://your-domain.com/api/mpesa/callback';

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Clipboard blocked in restricted context
    }
  };

  const steps = [
    {
      number: '1',
      title: 'Create a Safaricom Daraja Portal Account',
      body: 'Go to developer.safaricom.co.ke and sign up for a free Daraja developer account using your business email and phone number.',
      action: (
        <a
          href="https://developer.safaricom.co.ke"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline mt-1.5"
        >
          Open Daraja Portal
          <ExternalLink className="w-3.5 h-3.5" />
        </a>
      ),
    },
    {
      number: '2',
      title: 'Consumer Key & Consumer Secret',
      body: 'Open My Apps → Add a New App, name it (e.g. "My POS"), and tick M-Pesa Sandbox (or Lipa na M-Pesa for live). Open the created app and copy the Consumer Key and click Show to copy the Consumer Secret.',
      badge: 'From My Apps → App Keys',
    },
    {
      number: '3',
      title: 'Business Shortcode (Paybill or Buy Goods Store No.)',
      body: 'For Sandbox testing, use Safaricom’s standard test Paybill 174379. For Production (real money), enter your real Paybill Number or Buy Goods Store/Head Office Number. Note: Safaricom STK Push cannot settle directly to a personal 07XX number—link a free Buy Goods Till (*234#) to your phone first.',
      action: (
        <div className="flex flex-wrap items-center gap-2 mt-2">
          <div className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono-num text-xs text-slate-900 dark:text-slate-100">
            <span>Sandbox: 174379</span>
            <button
              type="button"
              onClick={() => void copyValue('shortcode', '174379')}
              className="text-emerald-700 dark:text-emerald-400 hover:text-emerald-800 cursor-pointer"
              title="Copy 174379"
            >
              {copiedKey === 'shortcode' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          </div>
          {onApplySandboxShortcode && (
            <button
              type="button"
              onClick={() => {
                onApplySandboxShortcode('174379');
                onClose();
              }}
              className="px-2.5 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 cursor-pointer"
            >
              Use 174379 in Settings
            </button>
          )}
        </div>
      ),
    },
    {
      number: '4',
      title: 'Lipa na M-Pesa Online Passkey',
      body: 'In Sandbox, open APIs → M-Pesa Express → Simulate to view the shared sandbox passkey (starts with bfb279f9...). For Production, Safaricom emails your unique Live Passkey after your Go-Live request is approved.',
      badge: 'Emailed after Go-Live approval',
    },
    {
      number: '5',
      title: 'Callback URL (Live HTTPS Endpoint)',
      body: 'Paste the exact HTTPS endpoint below into the Callback URL field so Safaricom can send real-time payment confirmations and customer details back to your POS.',
      action: (
        <div className="space-y-2 mt-2">
          <div className="flex items-center gap-2 p-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
            <Link2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <code className="flex-1 text-[11px] font-mono-num text-slate-800 dark:text-slate-100 break-all">
              {callbackUrl}
            </code>
            <button
              type="button"
              onClick={() => void copyValue('callback', callbackUrl)}
              className="p-1.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-emerald-500 cursor-pointer shrink-0"
              title="Copy callback URL"
            >
              {copiedKey === 'callback' ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
          {onApplyCallbackUrl && callbackUrl.startsWith('https://') && (
            <button
              type="button"
              onClick={() => {
                onApplyCallbackUrl(callbackUrl);
                onClose();
              }}
              className="px-2.5 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 cursor-pointer"
            >
              Fill Callback URL Automatically
            </button>
          )}
        </div>
      ),
    },
    {
      number: '6',
      title: 'C2B Paybill / Till Auto-Detection URLs (Optional)',
      body: 'To auto-detect walk-in customers paying directly to your Till or Paybill (with their full M-Pesa name), register these two HTTPS endpoints in Daraja or click "Register C2B URLs" inside the POS Live Till / Paybill Feed.',
      action: (
        <div className="space-y-1.5 mt-2">
          {[
            { key: 'c2b-val', label: 'Validation', url: callbackUrl.replace(/\/api\/mpesa\/callback$/, '/api/mpesa/c2b/validation') },
            { key: 'c2b-conf', label: 'Confirmation', url: callbackUrl.replace(/\/api\/mpesa\/callback$/, '/api/mpesa/c2b/confirmation') },
          ].map((item) => (
            <div
              key={item.key}
              className="flex items-center gap-2 p-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
            >
              <span className="text-[10px] font-bold uppercase text-teal-700 dark:text-teal-300 w-20 shrink-0">
                {item.label}
              </span>
              <code className="flex-1 text-[10px] font-mono-num text-slate-800 dark:text-slate-100 break-all">
                {item.url}
              </code>
              <button
                type="button"
                onClick={() => void copyValue(item.key, item.url)}
                className="p-1 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer shrink-0"
                title={`Copy ${item.label} URL`}
              >
                {copiedKey === item.key ? (
                  <Check className="w-3 h-3 text-emerald-600" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
              </button>
            </div>
          ))}
        </div>
      ),
    },
    {
      number: '7',
      title: 'Going Live & Testing Before Launch',
      body: 'Start in Sandbox mode and test using the built-in Sandbox STK Push Simulator and Live Till/Paybill Feed inside the POS Checkout screen. When ready for real money, complete Go-Live in Daraja, switch Environment to Production, paste your live credentials, and turn STK Active on.',
      badge: 'Test in Sandbox first',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 bg-gradient-to-r from-emerald-700 to-teal-700 text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
              <KeyRound className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-extrabold leading-tight truncate">
                M-Pesa Daraja STK Push Setup Guide
              </h2>
              <p className="text-xs text-emerald-100 truncate">
                Step-by-step instructions for Sandbox testing and Production Go-Live
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close guide"
            className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {/* Quick personal phone callout */}
          <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800 flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
            <Info className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <div className="space-y-1">
              <div className="font-bold">Want payments sent to your own M-Pesa phone number?</div>
              <p className="leading-relaxed">
                Safaricom requires a <strong>Buy Goods Till</strong> or <strong>Paybill</strong> for Daraja STK Push. Dial <strong>*234#</strong> to register a Buy Goods Till linked to your Safaricom line so funds settle into your account, or use Paystack if you do not have a Till/Paybill yet.
              </p>
            </div>
          </div>

          {/* Step-by-step guide */}
          <div className="space-y-3">
            {steps.map((step) => (
              <div
                key={step.number}
                className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex items-start gap-3"
              >
                <span className="w-7 h-7 rounded-full bg-emerald-600 text-white text-xs font-extrabold flex items-center justify-center shrink-0">
                  {step.number}
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      {step.title}
                    </h3>
                    {step.badge && (
                      <span className="px-2 py-0.5 text-[10px] font-semibold rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300">
                        {step.badge}
                      </span>
                    )}
                  </div>
                  <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                    {step.body}
                  </p>
                  {step.action}
                </div>
              </div>
            ))}
          </div>

          {/* Receipt Customer Name Detection note */}
          <div className="p-3.5 rounded-xl bg-blue-50 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-800 flex items-start gap-2.5 text-xs text-blue-900 dark:text-blue-200">
            <Smartphone className="w-4 h-4 shrink-0 mt-0.5 text-blue-600 dark:text-blue-400" />
            <p className="leading-relaxed">
              <strong>Automatic customer name on receipts:</strong> Whenever M-Pesa sends a payer name in the payment callback—or when the payer&rsquo;s phone number matches a saved customer in your directory—the POS automatically captures that name and prints it on the receipt.
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
            Never share your Consumer Secret or Passkey publicly.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
