import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FlaskConical,
  Link2,
  Radio,
  RefreshCw,
  Search,
  User,
} from 'lucide-react';
import { formatKES } from '../lib/clinical';
import { MpesaDarajaConfig } from '../types/pharmacy';

export interface C2bIncomingPayment {
  transId: string;
  transType: string;
  transTime: string;
  amount: number;
  businessShortCode: string;
  billRefNumber: string;
  msisdn: string;
  payerName: string;
  env: 'sandbox' | 'production';
  simulated: boolean;
  receivedAt: number;
  claimed: boolean;
  claimedByReceipt?: string;
}

interface MpesaC2bFeedPanelProps {
  expectedAmount: number;
  mpesaConfig: MpesaDarajaConfig | null;
  hasDarajaCreds: boolean;
  isOffline: boolean;
  selectedTransId?: string;
  onApplyPayment: (payment: C2bIncomingPayment) => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

function formatTimeAgo(timestampMs: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.floor(min / 60)}h ago`;
}

export const MpesaC2bFeedPanel: React.FC<MpesaC2bFeedPanelProps> = ({
  expectedAmount,
  mpesaConfig,
  hasDarajaCreds,
  isOffline,
  selectedTransId,
  onApplyPayment,
  onNotify,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [items, setItems] = useState<C2bIncomingPayment[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [simulating, setSimulating] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [simName, setSimName] = useState('');
  const [simRef, setSimRef] = useState('');

  const shortCodeFilter = mpesaConfig?.shortCode?.trim() || '';
  const isLiveProduction = Boolean(hasDarajaCreds && mpesaConfig?.darajaEnv === 'production');

  const fetchFeed = useCallback(
    async (silent = false) => {
      if (isOffline) return;
      if (!silent) setLoading(true);
      try {
        const params = new URLSearchParams({ limit: '20' });
        if (shortCodeFilter) params.set('shortCode', shortCodeFilter);
        const res = await fetch(`/api/mpesa/c2b/feed?${params.toString()}`);
        if (!res.ok) return;
        const data = (await res.json()) as { items?: C2bIncomingPayment[] };
        setItems(Array.isArray(data.items) ? data.items : []);
      } catch {
        // Non-blocking background polling
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [isOffline, shortCodeFilter]
  );

  // Lightweight background poll so badge count stays live even before expanding
  useEffect(() => {
    if (isOffline) return;
    void fetchFeed(true);
    const intervalMs = expanded ? 4500 : 12000;
    const timer = window.setInterval(() => {
      void fetchFeed(true);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [expanded, fetchFeed, isOffline]);

  const unclaimedItems = useMemo(() => items.filter((p) => !p.claimed), [items]);
  const exactMatchCount = useMemo(
    () =>
      unclaimedItems.filter((p) => Math.abs(p.amount - expectedAmount) < 0.5).length,
    [unclaimedItems, expectedAmount]
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const sorted = [...items].sort((a, b) => {
      if (a.claimed !== b.claimed) return a.claimed ? 1 : -1;
      const aExact = Math.abs(a.amount - expectedAmount) < 0.5 ? 1 : 0;
      const bExact = Math.abs(b.amount - expectedAmount) < 0.5 ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
      return b.receivedAt - a.receivedAt;
    });
    if (!q) return sorted;
    return sorted.filter(
      (p) =>
        p.transId.toLowerCase().includes(q) ||
        p.payerName.toLowerCase().includes(q) ||
        p.billRefNumber.toLowerCase().includes(q) ||
        p.msisdn.toLowerCase().includes(q) ||
        String(p.amount).includes(q)
    );
  }, [items, searchQuery, expectedAmount]);

  const handleSimulateTillPayment = async () => {
    if (isOffline || expectedAmount <= 0) return;
    setSimulating(true);
    try {
      const res = await fetch('/api/mpesa/c2b/sandbox-simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: expectedAmount,
          customerName: simName.trim() || 'Peter Mwangi Njoroge',
          billRefNumber: simRef.trim() || 'TILL-POS',
          shortCode: shortCodeFilter || '174379',
          transType:
            mpesaConfig?.transactionType === 'CustomerBuyGoodsOnline' ? 'Buy Goods' : 'Pay Bill',
        }),
      });
      const data = (await res.json()) as { payment?: C2bIncomingPayment; error?: string };
      if (!res.ok || !data.payment) {
        onNotify(data.error || 'Could not simulate Till/Paybill payment.', 'error');
        return;
      }
      setSimName('');
      setSimRef('');
      await fetchFeed(true);
      onNotify(
        `Detected ${formatKES(data.payment.amount)} from ${data.payment.payerName} (${data.payment.transId})!`,
        'success'
      );
    } catch {
      onNotify('Network error simulating Till payment.', 'error');
    } finally {
      setSimulating(false);
    }
  };

  const handleRegisterUrls = async () => {
    if (!hasDarajaCreds || !mpesaConfig || isOffline) return;
    setRegistering(true);
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const res = await fetch('/api/mpesa/c2b/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          daraja: {
            darajaEnv: mpesaConfig.darajaEnv,
            shortCode: mpesaConfig.shortCode,
            consumerKey: mpesaConfig.consumerKey,
            consumerSecret: mpesaConfig.consumerSecret,
            passkey: mpesaConfig.passkey,
            transactionType: mpesaConfig.transactionType,
          },
          validationUrl: origin.startsWith('https://') ? `${origin}/api/mpesa/c2b/validation` : undefined,
          confirmationUrl: origin.startsWith('https://')
            ? `${origin}/api/mpesa/c2b/confirmation`
            : undefined,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string; shortCode?: string };
      if (!res.ok || !data.ok) {
        onNotify(data.error || 'Failed to register C2B URLs.', 'error');
        return;
      }
      onNotify(`C2B Validation & Confirmation URLs registered for ${data.shortCode}!`, 'success');
    } catch {
      onNotify('Network error registering C2B URLs.', 'error');
    } finally {
      setRegistering(false);
    }
  };

  return (
    <div className="rounded-xl border border-teal-200 dark:border-teal-800/80 bg-teal-50/40 dark:bg-teal-950/25 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-teal-100/50 dark:hover:bg-teal-900/30 transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-2 min-w-0">
          <Radio
            className={`w-3.5 h-3.5 shrink-0 ${
              unclaimedItems.length > 0
                ? 'text-emerald-600 dark:text-emerald-400 animate-pulse'
                : 'text-teal-600 dark:text-teal-400'
            }`}
          />
          <span className="text-[11px] font-bold text-teal-950 dark:text-teal-200 truncate">
            Live Till / Paybill Feed
          </span>
          {unclaimedItems.length > 0 && (
            <span className="px-1.5 py-0.5 text-[10px] font-mono-num font-bold rounded bg-emerald-600 text-white shrink-0">
              {unclaimedItems.length} new
            </span>
          )}
          {exactMatchCount > 0 && (
            <span className="px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider rounded bg-amber-100 dark:bg-amber-900/70 text-amber-900 dark:text-amber-200 shrink-0">
              {exactMatchCount} match
            </span>
          )}
        </span>
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-800 dark:text-teal-300 shrink-0">
          {expanded ? 'Hide' : 'Auto-Match'}
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </span>
      </button>

      {expanded && (
        <div className="px-3.5 pb-3.5 pt-2 space-y-2.5 border-t border-teal-200/80 dark:border-teal-800/60">
          {/* Toolbar */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[160px]">
              <Search className="w-3 h-3 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by name, code, or ref…"
                className="w-full pl-7 pr-2.5 py-1.5 text-[11px] bg-white dark:bg-slate-900 border border-teal-200 dark:border-teal-800 rounded-lg text-[#102A43] dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-teal-500"
              />
            </div>
            <button
              type="button"
              disabled={loading || isOffline}
              onClick={() => void fetchFeed(false)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-teal-200 dark:border-teal-800 text-[11px] font-semibold text-teal-800 dark:text-teal-300 hover:bg-teal-50 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            {hasDarajaCreds && (
              <button
                type="button"
                disabled={registering || isOffline}
                onClick={() => void handleRegisterUrls()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                title="Register Validation & Confirmation URLs with Safaricom"
              >
                <Link2 className="w-3 h-3" />
                {registering ? 'Registering…' : 'Register C2B URLs'}
              </button>
            )}
          </div>

          {/* Sandbox C2B Test Arrival */}
          {!isLiveProduction && (
            <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-dashed border-teal-300 dark:border-teal-700 flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={simName}
                onChange={(e) => setSimName(e.target.value)}
                placeholder="Payer name (e.g. Peter Mwangi)"
                className="flex-1 min-w-[140px] px-2 py-1 text-[11px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-[#102A43] dark:text-slate-100"
              />
              <input
                type="text"
                value={simRef}
                onChange={(e) => setSimRef(e.target.value)}
                placeholder="Ref (opt)"
                className="w-24 px-2 py-1 text-[11px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-[#102A43] dark:text-slate-100"
              />
              <button
                type="button"
                disabled={simulating || isOffline || expectedAmount <= 0}
                onClick={() => void handleSimulateTillPayment()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <FlaskConical className="w-3 h-3" />
                {simulating ? 'Simulating…' : `Test ${formatKES(expectedAmount)} Arrival`}
              </button>
            </div>
          )}

          {/* Live Payments List */}
          {filteredItems.length === 0 ? (
            <div className="py-4 px-3 text-center text-[11px] text-slate-500 dark:text-slate-400 bg-white/70 dark:bg-slate-900/50 rounded-lg border border-teal-100 dark:border-teal-900/50">
              {isOffline
                ? 'Offline — live Till/Paybill feed resumes when back online.'
                : 'Waiting for incoming Paybill / Till payments…'}
            </div>
          ) : (
            <div className="max-h-56 overflow-y-auto space-y-1.5">
              {filteredItems.map((p) => {
                const isExactMatch = !p.claimed && Math.abs(p.amount - expectedAmount) < 0.5;
                const isSelected = selectedTransId === p.transId;
                return (
                  <div
                    key={p.transId}
                    className={`p-2.5 rounded-lg border flex flex-wrap items-center justify-between gap-2 transition-colors ${
                      p.claimed
                        ? 'bg-slate-50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-800 opacity-65'
                        : isSelected
                        ? 'bg-emerald-100/80 dark:bg-emerald-950/60 border-emerald-500'
                        : isExactMatch
                        ? 'bg-amber-50/90 dark:bg-amber-950/35 border-amber-300 dark:border-amber-700'
                        : 'bg-white dark:bg-slate-900 border-teal-200 dark:border-teal-800'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-[#102A43] dark:text-slate-100 truncate">
                          <User className="w-3 h-3 text-teal-600 dark:text-teal-400 shrink-0" />
                          {p.payerName}
                        </span>
                        {p.simulated && (
                          <span className="px-1.5 py-0.2 text-[9px] font-bold uppercase rounded bg-indigo-100 dark:bg-indigo-900/70 text-indigo-800 dark:text-indigo-200">
                            Sandbox
                          </span>
                        )}
                        {isExactMatch && (
                          <span className="px-1.5 py-0.2 text-[9px] font-bold uppercase rounded bg-emerald-100 dark:bg-emerald-900/70 text-emerald-800 dark:text-emerald-200">
                            Exact Match
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] font-mono-num text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2">
                        <span className="font-semibold text-slate-700 dark:text-slate-300">{p.transId}</span>
                        {p.billRefNumber && <span>Ref: {p.billRefNumber}</span>}
                        {p.msisdn && <span>{p.msisdn}</span>}
                        <span>{formatTimeAgo(p.receivedAt)}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono-num text-xs font-extrabold text-emerald-700 dark:text-emerald-400">
                        {formatKES(p.amount)}
                      </span>
                      {p.claimed ? (
                        <span className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-200 dark:bg-slate-800 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                          <CheckCircle2 className="w-3 h-3" />
                          {p.claimedByReceipt ? `Matched (${p.claimedByReceipt})` : 'Matched'}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onApplyPayment(p)}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-emerald-700 text-white'
                              : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                          }`}
                        >
                          {isSelected ? 'Applied' : 'Match & Apply'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
