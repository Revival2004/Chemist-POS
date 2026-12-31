import React, { useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FlaskConical,
  KeyRound,
  RefreshCw,
  Send,
  Smartphone,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { formatKES } from '../lib/clinical';
import { MpesaDarajaConfig } from '../types/pharmacy';

export type SimOutcome = 'success' | 'cancelled' | 'insufficient_funds' | 'wrong_pin' | 'timeout';

export interface MpesaApiLogEntry {
  id: string;
  timestamp: string;
  method: 'GET' | 'POST';
  endpoint: string;
  httpStatus: number;
  latencyMs: number;
  ok: boolean;
  summary: string;
  payload: unknown;
}

interface MpesaSandboxSimulatorProps {
  amount: number;
  businessName: string;
  accountReference: string;
  phone: string;
  onPhoneChange: (next: string) => void;
  mpesaConfig: MpesaDarajaConfig | null;
  hasDarajaCreds: boolean;
  isOffline: boolean;
  activeCheckoutId?: string;
  stkStatus: 'idle' | 'pending' | 'confirmed' | 'failed';
  autoCompleteOnConfirm: boolean;
  onAutoCompleteChange: (next: boolean) => void;
  onPromptDispatched: (payload: {
    checkoutId: string;
    message: string;
    simulated: boolean;
    phone: string;
  }) => void;
  onSimulationOutcome: (payload: {
    checkoutId: string;
    status: 'confirmed' | 'failed';
    receiptCode?: string;
    payerName?: string;
    message: string;
    autoComplete: boolean;
  }) => void;
  onVerifyStatus: () => Promise<void>;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export const MpesaSandboxSimulator: React.FC<MpesaSandboxSimulatorProps> = ({
  amount,
  businessName,
  accountReference,
  phone,
  onPhoneChange,
  mpesaConfig,
  hasDarajaCreds,
  isOffline,
  activeCheckoutId,
  stkStatus,
  autoCompleteOnConfirm,
  onAutoCompleteChange,
  onPromptDispatched,
  onSimulationOutcome,
  onVerifyStatus,
  onNotify,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<'phone_sim' | 'live_sandbox_api'>(
    hasDarajaCreds && mpesaConfig?.darajaEnv !== 'production' ? 'live_sandbox_api' : 'phone_sim'
  );
  const [serverSandboxReady, setServerSandboxReady] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [resolvingOutcome, setResolvingOutcome] = useState<SimOutcome | null>(null);
  const [simPin, setSimPin] = useState('');
  const [simCustomerName, setSimCustomerName] = useState('');
  const [simPinError, setSimPinError] = useState<string | null>(null);
  const [showLogs, setShowLogs] = useState(true);
  const [apiLogs, setApiLogs] = useState<MpesaApiLogEntry[]>([]);
  const [showTempCreds, setShowTempCreds] = useState(false);

  // Ephemeral in-memory sandbox credentials for one-off live API tests (never stored in localStorage)
  const [tempKey, setTempKey] = useState('');
  const [tempSecret, setTempSecret] = useState('');
  const [tempShortCode, setTempShortCode] = useState('174379');
  const [tempPasskey, setTempPasskey] = useState('');

  useEffect(() => {
    if (!expanded || isOffline) return;
    let cancelled = false;
    void fetch('/api/mpesa/sandbox/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { serverSandboxConfigured?: boolean } | null) => {
        if (!cancelled && data) {
          setServerSandboxReady(Boolean(data.serverSandboxConfigured));
        }
      })
      .catch(() => {
        // Non-blocking status check
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, isOffline]);

  const appendLog = (entry: Omit<MpesaApiLogEntry, 'id' | 'timestamp'>) => {
    const time = new Date().toLocaleTimeString('en-KE', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    setApiLogs((prev) => [
      { ...entry, id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, timestamp: time },
      ...prev.slice(0, 11),
    ]);
  };

  const effectivePhone = phone.trim() || '0708374149';
  const hasTempCreds = Boolean(
    tempKey.trim() && tempSecret.trim() && tempShortCode.trim() && tempPasskey.trim()
  );
  const canRunLiveSandbox = hasTempCreds || (hasDarajaCreds && mpesaConfig?.darajaEnv !== 'production') || serverSandboxReady;
  const displayedShortCode =
    (hasTempCreds ? tempShortCode.trim() : mpesaConfig?.shortCode?.trim()) || '174379';

  const handleDispatch = async (chosenMode: 'phone_sim' | 'live_sandbox_api') => {
    if (isOffline || amount <= 0) return;
    const phoneToUse = effectivePhone;
    if (!phone.trim()) onPhoneChange(phoneToUse);

    setDispatching(true);
    setSimPinError(null);
    const t0 = performance.now();

    try {
      if (chosenMode === 'live_sandbox_api') {
        const darajaPayload = hasTempCreds
          ? {
              stkEnabled: true,
              darajaEnv: 'sandbox',
              transactionType: 'CustomerPayBillOnline',
              shortCode: tempShortCode.trim(),
              consumerKey: tempKey.trim(),
              consumerSecret: tempSecret.trim(),
              passkey: tempPasskey.trim(),
              callbackUrl: mpesaConfig?.callbackUrl || '',
            }
          : hasDarajaCreds && mpesaConfig && mpesaConfig.darajaEnv !== 'production'
          ? {
              stkEnabled: true,
              darajaEnv: 'sandbox',
              transactionType: mpesaConfig.transactionType || 'CustomerPayBillOnline',
              shortCode: mpesaConfig.shortCode,
              consumerKey: mpesaConfig.consumerKey,
              consumerSecret: mpesaConfig.consumerSecret,
              passkey: mpesaConfig.passkey,
              callbackUrl: mpesaConfig.callbackUrl,
            }
          : {
              stkEnabled: true,
              darajaEnv: 'sandbox',
              transactionType: 'CustomerPayBillOnline',
            };

        const res = await fetch('/api/mpesa/stkpush', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phone: phoneToUse,
            amount,
            accountReference: accountReference.slice(0, 12) || 'SANDBOX-POS',
            transactionDesc: businessName.slice(0, 13) || 'POS Test',
            daraja: darajaPayload,
          }),
        });
        const data = (await res.json()) as {
          configured?: boolean;
          checkoutRequestId?: string;
          message?: string;
          error?: string;
          diagnostics?: Record<string, unknown>;
        };
        const elapsed = Math.round(performance.now() - t0);

        appendLog({
          method: 'POST',
          endpoint: '/api/mpesa/stkpush',
          httpStatus: res.status,
          latencyMs: Number(data.diagnostics?.latencyMs || elapsed),
          ok: res.ok && data.configured !== false,
          summary: res.ok
            ? data.configured === false
              ? 'Daraja credentials missing — switch to Phone PIN Sim or add keys'
              : `Live sandbox STK dispatched (${data.checkoutRequestId || 'ok'})`
            : data.error || 'Daraja sandbox rejected request',
          payload: data.diagnostics || data,
        });

        if (!res.ok) {
          onNotify(data.error || 'Live Daraja sandbox request failed.', 'error');
          return;
        }
        if (data.configured === false || !data.checkoutRequestId) {
          onNotify('No sandbox Daraja keys configured — try Phone PIN Sim mode.', 'info');
          return;
        }

        onPromptDispatched({
          checkoutId: data.checkoutRequestId,
          message: `${data.message || 'Live sandbox STK Push sent.'} (You can confirm on the handset or trigger a simulated callback below.)`,
          simulated: false,
          phone: phoneToUse,
        });
        setShowLogs(true);
        onNotify('Live Daraja sandbox STK request sent!', 'success');
      } else {
        const res = await fetch('/api/mpesa/sandbox/stkpush', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phone: phoneToUse,
            amount,
            accountReference: accountReference.slice(0, 12) || 'SANDBOX-POS',
            transactionDesc: businessName.slice(0, 13) || 'POS Sim Sale',
            shortCode: displayedShortCode,
          }),
        });
        const data = (await res.json()) as {
          checkoutRequestId?: string;
          message?: string;
          error?: string;
          diagnostics?: Record<string, unknown>;
        };
        const elapsed = Math.round(performance.now() - t0);

        appendLog({
          method: 'POST',
          endpoint: '/api/mpesa/sandbox/stkpush',
          httpStatus: res.status,
          latencyMs: Number(data.diagnostics?.latencyMs || elapsed),
          ok: res.ok,
          summary: res.ok
            ? `Virtual phone prompt ready (${data.checkoutRequestId})`
            : data.error || 'Simulation dispatch failed',
          payload: data.diagnostics || data,
        });

        if (!res.ok || !data.checkoutRequestId) {
          onNotify(data.error || 'Could not start sandbox STK simulation.', 'error');
          return;
        }

        setSimPin('');
        onPromptDispatched({
          checkoutId: data.checkoutRequestId,
          message: data.message || 'Sandbox prompt dispatched. Confirm PIN on the virtual phone.',
          simulated: true,
          phone: phoneToUse,
        });
        onNotify('Virtual phone M-Pesa PIN prompt is ready.', 'info');
      }
    } catch {
      appendLog({
        method: 'POST',
        endpoint: chosenMode === 'live_sandbox_api' ? '/api/mpesa/stkpush' : '/api/mpesa/sandbox/stkpush',
        httpStatus: 0,
        latencyMs: Math.round(performance.now() - t0),
        ok: false,
        summary: 'Network error reaching local API server',
        payload: { error: 'Network request failed' },
      });
      onNotify('Network error sending sandbox STK request.', 'error');
    } finally {
      setDispatching(false);
    }
  };

  const handleSimulateOutcome = async (outcome: SimOutcome) => {
    if (!activeCheckoutId) return;
    if (outcome === 'success') {
      const cleaned = simPin.trim();
      if (cleaned && !/^\d{4}$/.test(cleaned)) {
        setSimPinError('Enter exactly 4 digits (e.g. 1234) or leave blank for auto-PIN.');
        return;
      }
    }
    setSimPinError(null);
    setResolvingOutcome(outcome);
    const t0 = performance.now();

    try {
      const res = await fetch('/api/mpesa/sandbox/simulate-callback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          checkoutRequestId: activeCheckoutId,
          outcome,
          pin: outcome === 'success' ? simPin.trim() || '1234' : undefined,
          customerName: outcome === 'success' ? simCustomerName.trim() || undefined : undefined,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        state?: {
          status?: 'completed' | 'failed';
          mpesaReceiptNumber?: string;
          payerName?: string;
          resultDesc?: string;
        };
        callbackPayload?: unknown;
        diagnostics?: {
          latencyMs?: number;
          resultCode?: number;
          resultDesc?: string;
          mpesaReceiptNumber?: string;
          payerName?: string;
        };
      };
      const elapsed = Math.round(performance.now() - t0);

      appendLog({
        method: 'POST',
        endpoint: '/api/mpesa/sandbox/simulate-callback',
        httpStatus: res.status,
        latencyMs: Number(data.diagnostics?.latencyMs || elapsed),
        ok: res.ok,
        summary: res.ok
          ? `Callback ResultCode=${data.diagnostics?.resultCode} (${outcome})${
              data.diagnostics?.mpesaReceiptNumber ? ` · ${data.diagnostics.mpesaReceiptNumber}` : ''
            }${data.diagnostics?.payerName ? ` · ${data.diagnostics.payerName}` : ''}`
          : data.error || 'Simulated callback rejected',
        payload: data.callbackPayload || data,
      });

      if (!res.ok) {
        onNotify(data.error || 'Could not simulate M-Pesa callback.', 'error');
        return;
      }

      if (outcome === 'success') {
        const receiptCode = data.state?.mpesaReceiptNumber || data.diagnostics?.mpesaReceiptNumber;
        const payerName = data.state?.payerName || data.diagnostics?.payerName;
        onSimulationOutcome({
          checkoutId: activeCheckoutId,
          status: 'confirmed',
          receiptCode,
          payerName,
          message: autoCompleteOnConfirm
            ? `Sandbox PIN confirmed (${receiptCode}${payerName ? ` · ${payerName}` : ''}) — completing sale…`
            : `Sandbox PIN confirmed (${receiptCode}${payerName ? ` · ${payerName}` : ''}). Ready to complete sale.`,
          autoComplete: autoCompleteOnConfirm,
        });
      } else {
        onSimulationOutcome({
          checkoutId: activeCheckoutId,
          status: 'failed',
          message:
            data.state?.resultDesc ||
            data.diagnostics?.resultDesc ||
            'Simulated payment failed on handset.',
          autoComplete: false,
        });
      }
      setSimPin('');
    } catch {
      onNotify('Network error simulating phone callback.', 'error');
    } finally {
      setResolvingOutcome(null);
    }
  };

  const handleTestQueryNow = async () => {
    const t0 = performance.now();
    await onVerifyStatus();
    appendLog({
      method: 'POST',
      endpoint: '/api/mpesa/stkquery',
      httpStatus: 200,
      latencyMs: Math.round(performance.now() - t0),
      ok: true,
      summary: activeCheckoutId ? `Polled status for ${activeCheckoutId}` : 'Status query triggered',
      payload: { checkoutRequestId: activeCheckoutId || null, status: stkStatus },
    });
  };

  const showVirtualPhone = Boolean(activeCheckoutId) && stkStatus === 'pending';

  return (
    <div className="rounded-xl border border-indigo-200 dark:border-indigo-800/80 bg-indigo-50/50 dark:bg-indigo-950/25 overflow-hidden">
      {/* Header / Collapsible Toggle */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-indigo-100/60 dark:hover:bg-indigo-900/30 transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-2 min-w-0">
          <FlaskConical className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
          <span className="text-[11px] font-bold text-indigo-950 dark:text-indigo-200 truncate">
            Sandbox STK Push Simulator
          </span>
          <span className="px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider rounded bg-indigo-200/80 dark:bg-indigo-900/80 text-indigo-800 dark:text-indigo-200 shrink-0">
            Test Mode
          </span>
        </span>
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 shrink-0">
          {expanded ? 'Hide' : 'Open'}
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </span>
      </button>

      {expanded && (
        <div className="px-3.5 pb-3.5 pt-1 space-y-3 border-t border-indigo-200/80 dark:border-indigo-800/60">
          {/* Mode Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex p-0.5 rounded-lg bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800">
              <button
                type="button"
                onClick={() => setMode('phone_sim')}
                className={`px-2.5 py-1 text-[11px] font-semibold rounded-md cursor-pointer transition-colors ${
                  mode === 'phone_sim'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                Phone PIN Sim
              </button>
              <button
                type="button"
                onClick={() => setMode('live_sandbox_api')}
                className={`px-2.5 py-1 text-[11px] font-semibold rounded-md cursor-pointer transition-colors ${
                  mode === 'live_sandbox_api'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                Live Daraja API
              </button>
            </div>

            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoCompleteOnConfirm}
                onChange={(e) => onAutoCompleteChange(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              Auto-complete sale
            </label>
          </div>

          {/* Mode Description & Ephemeral Live Sandbox Credentials */}
          {mode === 'live_sandbox_api' ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                <span>
                  Calls <code className="font-mono-num text-indigo-700 dark:text-indigo-300">sandbox.safaricom.co.ke</code> via{' '}
                  <code className="font-mono-num">/api/mpesa/stkpush</code>
                </span>
                <button
                  type="button"
                  onClick={() => setShowTempCreds((v) => !v)}
                  className="inline-flex items-center gap-1 font-semibold text-indigo-700 dark:text-indigo-300 hover:underline cursor-pointer"
                >
                  <KeyRound className="w-3 h-3" />
                  {showTempCreds ? 'Hide test keys' : hasTempCreds ? 'Edit test keys' : 'Override keys'}
                </button>
              </div>

              {!canRunLiveSandbox && !showTempCreds && (
                <div className="px-2.5 py-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-800 dark:text-amber-300">
                  No Daraja sandbox keys found in Settings or server env. Click <strong>Override keys</strong> to test live API calls, or use <strong>Phone PIN Sim</strong> immediately.
                </div>
              )}

              {showTempCreds && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800">
                  <input
                    type="text"
                    value={tempKey}
                    onChange={(e) => setTempKey(e.target.value)}
                    placeholder="Sandbox Consumer Key"
                    className="px-2 py-1.5 text-[11px] font-mono-num bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-[#102A43] dark:text-slate-100"
                  />
                  <input
                    type="password"
                    value={tempSecret}
                    onChange={(e) => setTempSecret(e.target.value)}
                    placeholder="Sandbox Consumer Secret"
                    className="px-2 py-1.5 text-[11px] font-mono-num bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-[#102A43] dark:text-slate-100"
                  />
                  <input
                    type="text"
                    value={tempShortCode}
                    onChange={(e) => setTempShortCode(e.target.value)}
                    placeholder="Shortcode (e.g. 174379)"
                    className="px-2 py-1.5 text-[11px] font-mono-num bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-[#102A43] dark:text-slate-100"
                  />
                  <input
                    type="password"
                    value={tempPasskey}
                    onChange={(e) => setTempPasskey(e.target.value)}
                    placeholder="Sandbox Passkey"
                    className="px-2 py-1.5 text-[11px] font-mono-num bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-[#102A43] dark:text-slate-100"
                  />
                  <div className="sm:col-span-2 text-[10px] text-slate-500 dark:text-slate-400">
                    Kept in memory only for this checkout test — never saved to browser storage.
                  </div>
                </div>
              )}
            </div>
          ) : (
            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
              Tests the full checkout callback loop locally against the server&rsquo;s STK status cache — no Daraja keys needed, and never moves real money.
            </p>
          )}

          {/* Phone Input + Dispatch Action */}
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="tel"
              disabled={isOffline}
              value={phone}
              onChange={(e) => onPhoneChange(e.target.value)}
              placeholder="0708 374 149 (Safaricom test)"
              className="flex-1 px-2.5 py-2 text-xs font-mono-num bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800 rounded-lg text-[#102A43] dark:text-slate-100 disabled:opacity-50"
            />
            <button
              type="button"
              disabled={dispatching || isOffline || (mode === 'live_sandbox_api' && !canRunLiveSandbox)}
              onClick={() => void handleDispatch(mode)}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 dark:disabled:bg-slate-800 disabled:text-slate-500 text-white text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              {dispatching
                ? 'Sending…'
                : mode === 'live_sandbox_api'
                ? 'Test Live STK API'
                : 'Simulate STK Prompt'}
            </button>
          </div>

          {/* Interactive Virtual Customer Phone PIN Prompt */}
          {showVirtualPhone && (
            <div className="rounded-xl bg-[#0F172A] text-white p-3.5 border border-slate-700 shadow-lg space-y-3">
              <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-400">
                  <Smartphone className="w-3.5 h-3.5" />
                  Customer Handset · M-Pesa STK Prompt
                </span>
                <span className="font-mono-num">{effectivePhone}</span>
              </div>

              <div className="rounded-lg bg-slate-800/90 border border-slate-700 p-3 space-y-2.5">
                <p className="text-xs leading-snug text-slate-100">
                  Do you want to pay <strong className="font-mono-num text-emerald-300">{formatKES(amount)}</strong> to{' '}
                  <strong>{businessName}</strong> Account No.{' '}
                  <strong className="font-mono-num">{displayedShortCode}</strong>?
                </p>
                <p className="text-[11px] text-slate-400">
                  Ref: <span className="font-mono-num text-slate-200">{accountReference.slice(0, 12) || 'POS'}</span> · Enter M-Pesa PIN:
                </p>

                <input
                  type="text"
                  value={simCustomerName}
                  onChange={(e) => setSimCustomerName(e.target.value)}
                  placeholder="Simulated M-Pesa payer name (e.g. Jane Wanjiku)"
                  aria-label="Simulated M-Pesa customer name"
                  className="w-full px-2.5 py-1.5 text-[11px] bg-slate-950 border border-slate-700 rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-emerald-400"
                />

                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    value={simPin}
                    onChange={(e) => {
                      setSimPin(e.target.value.replace(/\D/g, '').slice(0, 4));
                      setSimPinError(null);
                    }}
                    placeholder="•••• (1234)"
                    aria-label="Simulated 4-digit M-Pesa PIN"
                    className="w-36 px-3 py-1.5 text-center text-sm tracking-[0.35em] font-mono-num bg-slate-950 border border-slate-600 rounded-md text-white focus:outline-none focus:ring-2 focus:ring-emerald-400"
                  />
                  <button
                    type="button"
                    disabled={resolvingOutcome !== null}
                    onClick={() => void handleSimulateOutcome('success')}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-[#16A36A] hover:bg-[#15803D] disabled:opacity-60 text-white text-xs font-bold rounded-md cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {resolvingOutcome === 'success' ? 'Confirming…' : 'Accept & Send PIN'}
                  </button>
                </div>
                {simPinError && (
                  <p className="text-[11px] text-amber-300">{simPinError}</p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] text-slate-400 mr-1">Simulate failure:</span>
                {(
                  [
                    { id: 'cancelled', label: 'Cancel (1032)' },
                    { id: 'insufficient_funds', label: 'Low Balance (1)' },
                    { id: 'wrong_pin', label: 'Wrong PIN (2001)' },
                    { id: 'timeout', label: 'Timeout (1037)' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    disabled={resolvingOutcome !== null}
                    onClick={() => void handleSimulateOutcome(item.id)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-red-900/70 border border-slate-700 hover:border-red-500/60 text-[10px] font-medium text-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    <XCircle className="w-3 h-3 text-red-400" />
                    {resolvingOutcome === item.id ? 'Sending…' : item.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => void handleTestQueryNow()}
                  className="ml-auto inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-950/80 hover:bg-blue-900 border border-blue-700 text-[10px] font-semibold text-blue-200 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  Query API
                </button>
              </div>
            </div>
          )}

          {/* Live API Request / Response Trace */}
          {apiLogs.length > 0 && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowLogs((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  <Terminal className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  API Trace ({apiLogs.length})
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setApiLogs([])}
                    className="inline-flex items-center gap-1 text-[10px] text-slate-500 hover:text-red-600 cursor-pointer"
                    title="Clear API trace"
                  >
                    <Trash2 className="w-3 h-3" />
                    Clear
                  </button>
                </div>
              </div>
              {showLogs && (
                <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                  {apiLogs.map((log) => (
                    <details key={log.id} className="group">
                      <summary className="px-2.5 py-1.5 flex items-center gap-2 text-[10px] cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 list-none">
                        <Activity
                          className={`w-3 h-3 shrink-0 ${
                            log.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'
                          }`}
                        />
                        <span className="font-mono-num font-bold text-slate-700 dark:text-slate-200 shrink-0">
                          {log.method}
                        </span>
                        <span className="font-mono-num text-slate-600 dark:text-slate-300 truncate">
                          {log.endpoint}
                        </span>
                        <span
                          className={`ml-auto px-1.5 py-0.5 rounded font-mono-num font-bold shrink-0 ${
                            log.ok
                              ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300'
                              : 'bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300'
                          }`}
                        >
                          {log.httpStatus || 'ERR'}
                        </span>
                        <span className="font-mono-num text-slate-400 shrink-0">{log.latencyMs}ms</span>
                      </summary>
                      <div className="px-2.5 pb-2 space-y-1">
                        <div className="text-[10px] text-slate-600 dark:text-slate-300">
                          <span className="text-slate-400 font-mono-num mr-1.5">{log.timestamp}</span>
                          {log.summary}
                        </div>
                        <pre className="p-2 rounded bg-slate-950 text-emerald-200 text-[10px] font-mono-num overflow-x-auto max-h-32">
                          {JSON.stringify(log.payload, null, 2)}
                        </pre>
                      </div>
                    </details>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
