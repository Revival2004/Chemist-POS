import React, { useState } from 'react';
import { doc, setDoc } from 'firebase/firestore';
import {
  AlertTriangle,
  BarChart3,
  Bot,
  Building2,
  CheckCircle2,
  Clock,
  CreditCard,
  Globe,
  Loader2,
  Lock,
  MapPin,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  Smartphone,
  Sparkles,
  Store,
  Tag,
} from 'lucide-react';
import { db } from '../../lib/firebase';
import {
  getOnlineSubscriptionDaysLeft,
  INSIGHT_ONLINE_MONTHLY_PRICE_KES,
  isOnlineLifetimeSubscription,
  isOnlineSubscriptionActive,
} from '../../lib/insightOnline';
import { scopedDoc } from '../../lib/tenantScope';
import type {
  OnlineSubscription,
  OnlineSubscriptionPaymentRecord,
} from '../../types/insightOnline';
import type { StaffMember } from '../../types/pharmacy';

interface InsightOnlineSubscriptionGateProps {
  businessId: string;
  businessName: string;
  branchCount: number;
  subscription: OnlineSubscription | null;
  staff: StaffMember;
  isAdmin: boolean;
  isOffline: boolean;
  pendingOrderCount?: number;
  onViewPendingOrders?: () => void;
  onSubscriptionUpdated?: (next: OnlineSubscription) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

const FEATURES = [
  {
    icon: Globe,
    title: 'Public Browser Storefront',
    desc: 'Customers shop from Chrome or any phone browser without installing or logging into Insight POS.',
  },
  {
    icon: Building2,
    title: 'All Branches Included',
    desc: 'One KSh 3,000/month fee covers every current and future branch under this business. Zero per-branch charges.',
  },
  {
    icon: MapPin,
    title: 'Smart Branch & Pickup Stations',
    desc: 'Live GPS or town matching recommends the closest branch or pickup station that can fulfil the full order.',
  },
  {
    icon: Bot,
    title: 'INSIGHT AI Shopping Assistant',
    desc: 'English & Swahili conversational search, budget lists, reordering, comparisons & safe cart actions grounded in real stock.',
  },
  {
    icon: Tag,
    title: 'Promotions, Loyalty & CRM',
    desc: 'Coupons, BOGO, bulk discounts, loyalty points, abandoned cart recovery, returns workflow & WhatsApp support.',
  },
  {
    icon: BarChart3,
    title: 'Online vs Physical Analytics',
    desc: 'Separate online & in-store revenue reporting with zero double counting plus CSV and Excel (.xlsx) exports.',
  },
];

export const InsightOnlineSubscriptionGate: React.FC<InsightOnlineSubscriptionGateProps> = ({
  businessId,
  businessName,
  branchCount,
  subscription,
  staff,
  isAdmin,
  isOffline,
  pendingOrderCount = 0,
  onViewPendingOrders,
  onSubscriptionUpdated,
  onNotify,
}) => {
  const [phone, setPhone] = useState(subscription?.mpesaPhone || '0712345678');
  const [receiptCode, setReceiptCode] = useState('');
  const [pendingRef, setPendingRef] = useState(subscription?.pendingCheckoutRequestId || '');
  const [startingCheckout, setStartingCheckout] = useState(false);
  const [verifying, setVerifying] = useState(false);

  const isLifetime = isOnlineLifetimeSubscription(subscription, staff.email);
  const active = isOnlineSubscriptionActive(subscription, staff.email);
  const daysLeft = getOnlineSubscriptionDaysLeft(subscription, staff.email);
  const status = isLifetime ? 'active' : subscription?.status || 'inactive';
  const expired = !isLifetime && (status === 'expired' || (status === 'active' && !active));
  const showRenewalBanner = !isLifetime && active && daysLeft !== null && daysLeft <= 7;

  const statusMeta: Record<string, { label: string; cls: string }> = {
    inactive: { label: 'Not Subscribed', cls: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300' },
    pending: { label: 'Payment Pending', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300' },
    active: {
      label: isLifetime ? 'Lifetime Access · All Branches' : 'Active · All Branches',
      cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
    },
    expired: { label: 'Subscription Expired', cls: 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300' },
    payment_failed: { label: 'Payment Failed', cls: 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300' },
    suspended: { label: 'Suspended', cls: 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300' },
  };
  const badge = expired ? statusMeta.expired : statusMeta[status] || statusMeta.inactive;

  const persistSubscription = async (next: OnlineSubscription) => {
    await setDoc(scopedDoc(db, 'onlineSubscriptions', 'current', businessId), next, { merge: true });
    onSubscriptionUpdated?.(next);
  };

  const handleStartCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) {
      onNotify('Only Business Administrators can manage the Insight Online subscription.', 'error');
      return;
    }
    if (isOffline) {
      onNotify('Connect to the internet to subscribe to Insight Online.', 'error');
      return;
    }
    const cleanPhone = phone.trim();
    if (cleanPhone.replace(/\D/g, '').length < 9) {
      onNotify('Enter a valid M-Pesa phone number (e.g. 0712345678).', 'error');
      return;
    }

    setStartingCheckout(true);
    try {
      const resp = await fetch(`/api/online/subscription/${encodeURIComponent(businessId)}/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessName,
          phone: cleanPhone,
          requestedByUid: staff.uid,
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        reference?: string;
        amountKes?: number;
        message?: string;
        error?: string;
      };
      if (!resp.ok || !data.reference) {
        throw new Error(data.error || 'Could not initiate M-Pesa subscription checkout.');
      }

      const record: OnlineSubscriptionPaymentRecord = {
        id: data.reference,
        reference: data.reference,
        method: 'mpesa',
        amountKes: INSIGHT_ONLINE_MONTHLY_PRICE_KES,
        phone: cleanPhone,
        status: 'pending',
        createdAtIso: new Date().toISOString(),
        note: 'Insight Online 30-day multi-branch subscription checkout',
      };

      const nextSub: OnlineSubscription = {
        businessId,
        businessName,
        monthlyPriceKes: INSIGHT_ONLINE_MONTHLY_PRICE_KES,
        status: active ? 'active' : 'pending',
        startDate: subscription?.startDate,
        expiryDate: subscription?.expiryDate,
        autoRenew: subscription?.autoRenew ?? false,
        lastPaymentRef: subscription?.lastPaymentRef,
        mpesaPhone: cleanPhone,
        pendingCheckoutRequestId: data.reference,
        paymentHistory: [record, ...(subscription?.paymentHistory || []).slice(0, 19)],
        updatedAtIso: new Date().toISOString(),
        updatedByUid: staff.uid,
      };

      await persistSubscription(nextSub);
      setPendingRef(data.reference);
      onNotify(
        data.message || `Checkout created (${data.reference}). Complete payment & verify your M-Pesa receipt below.`,
        'info'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Checkout failed. Please retry.', 'error');
    } finally {
      setStartingCheckout(false);
    }
  };

  const handleVerifyPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) {
      onNotify('Only Business Administrators can verify subscription payments.', 'error');
      return;
    }
    if (!pendingRef.trim()) {
      onNotify('Initiate checkout first to get a checkout reference.', 'error');
      return;
    }
    if (receiptCode.trim().length < 6) {
      onNotify('Enter the M-Pesa confirmation code (at least 6 characters).', 'error');
      return;
    }

    setVerifying(true);
    try {
      const resp = await fetch(`/api/online/subscription/${encodeURIComponent(businessId)}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reference: pendingRef.trim(),
          mpesaReceipt: receiptCode.trim().toUpperCase(),
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        status?: OnlineSubscription['status'];
        startDate?: string;
        expiryDate?: string;
        reference?: string;
        amountKes?: number;
        error?: string;
      };
      if (!resp.ok || data.status !== 'active') {
        throw new Error(data.error || 'Payment verification failed. Double-check your receipt code.');
      }

      const nowIso = new Date().toISOString();
      const updatedHistory = (subscription?.paymentHistory || []).map((item) =>
        item.reference === pendingRef.trim()
          ? {
              ...item,
              status: 'completed' as const,
              verifiedAtIso: nowIso,
              note: `Verified receipt ${receiptCode.trim().toUpperCase()}`,
            }
          : item
      );
      if (!updatedHistory.some((h) => h.reference === pendingRef.trim())) {
        updatedHistory.unshift({
          id: pendingRef.trim(),
          reference: pendingRef.trim(),
          method: 'mpesa',
          amountKes: INSIGHT_ONLINE_MONTHLY_PRICE_KES,
          phone: phone.trim(),
          status: 'completed',
          createdAtIso: nowIso,
          verifiedAtIso: nowIso,
          note: `Verified receipt ${receiptCode.trim().toUpperCase()}`,
        });
      }

      const nextSub: OnlineSubscription = {
        businessId,
        businessName,
        monthlyPriceKes: INSIGHT_ONLINE_MONTHLY_PRICE_KES,
        status: 'active',
        startDate: data.startDate,
        expiryDate: data.expiryDate,
        autoRenew: subscription?.autoRenew ?? false,
        lastPaymentRef: receiptCode.trim().toUpperCase(),
        mpesaPhone: phone.trim(),
        pendingCheckoutRequestId: '',
        paymentHistory: updatedHistory.slice(0, 20),
        updatedAtIso: nowIso,
        updatedByUid: staff.uid,
      };

      await persistSubscription(nextSub);
      setReceiptCode('');
      setPendingRef('');
      onNotify(`Insight Online activated for ${businessName} — all ${branchCount} branch(es) covered!`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Verification failed.', 'error');
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto p-4 sm:p-6 space-y-6">
      {/* Hero Banner */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-[#0B2545] via-[#134074] to-[#0D9488] text-white p-6 sm:p-8 shadow-lg">
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
          <div className="space-y-3 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white/15 text-xs font-bold tracking-wide uppercase">
                <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                Insight Online + Insight AI
              </span>
              <span className={`px-2.5 py-1 rounded-md text-xs font-bold ${badge.cls}`}>
                {badge.label}
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-display font-extrabold tracking-tight">
              Launch {businessName} Online Across All Branches
            </h1>
            <p className="text-sm text-blue-100 leading-relaxed">
              Give customers a browser-ready storefront with live branch stock, smart pickup stations,
              delivery zones, promotions, loyalty, and the <strong>INSIGHT AI</strong> shopping assistant in
              English &amp; Swahili.
            </p>
            <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-blue-100">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-300" />
                One Business = One Subscription
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Building2 className="w-4 h-4 text-emerald-300" />
                {branchCount} branch{branchCount === 1 ? '' : 'es'} covered automatically
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Store className="w-4 h-4 text-emerald-300" />
                Physical Insight POS stays 100% active
              </span>
            </div>
          </div>

          <div className="bg-white/10 backdrop-blur-sm border border-white/20 rounded-2xl p-5 min-w-[240px] shrink-0 text-center space-y-1">
            {isLifetime ? (
              <>
                <div className="text-xs uppercase tracking-wider font-semibold text-emerald-200">
                  Owner / Lifetime Grant
                </div>
                <div className="text-3xl font-mono-num font-black tracking-tight text-white">
                  LIFETIME
                </div>
                <div className="text-xs text-blue-100">Unlimited access · All branches</div>
                <div className="pt-2 text-[11px] font-semibold text-emerald-200">
                  No renewal payment required
                </div>
              </>
            ) : (
              <>
                <div className="text-xs uppercase tracking-wider font-semibold text-blue-100">
                  Independent Add-On Plan
                </div>
                <div className="text-3xl font-mono-num font-black tracking-tight">
                  KSh {INSIGHT_ONLINE_MONTHLY_PRICE_KES.toLocaleString()}
                </div>
                <div className="text-xs text-blue-100">per month · per parent business</div>
                <div className="pt-2 text-[11px] font-semibold text-emerald-200">
                  No per-branch fee · Future branches included
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Expiry / Pending Order Preservation Notice */}
      {(expired || showRenewalBanner) && (
        <div
          className={`rounded-xl border p-4 flex flex-wrap items-center justify-between gap-3 text-xs ${
            expired
              ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800 text-red-900 dark:text-red-200'
              : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold">
                {expired
                  ? 'Insight Online subscription expired — new online orders are paused.'
                  : `Your Insight Online plan expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'} (${subscription?.expiryDate}).`}
              </div>
              <p className="opacity-90 mt-0.5">
                All products, orders, customer profiles, and analytics remain safely preserved. Physical Insight POS continues operating normally.
              </p>
            </div>
          </div>
          {pendingOrderCount > 0 && onViewPendingOrders && (
            <button
              type="button"
              onClick={onViewPendingOrders}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-900 border border-current/25 rounded-lg font-bold cursor-pointer whitespace-nowrap"
            >
              <ShoppingBag className="w-3.5 h-3.5" />
              Fulfil {pendingOrderCount} Pending Order{pendingOrderCount === 1 ? '' : 's'}
            </button>
          )}
        </div>
      )}

      {/* Checkout & Verification Card */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <div className="lg:col-span-3 space-y-5">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CreditCard className="w-5 h-5 text-[#1565C0] dark:text-blue-400" />
                <h2 className="text-base font-bold text-[#102A43] dark:text-white">
                  {isLifetime
                    ? 'Lifetime Access Enabled'
                    : expired
                    ? 'Renew Subscription'
                    : active
                    ? 'Extend Subscription'
                    : 'Activate Insight Online'}
                </h2>
              </div>
              <span className="text-xs font-mono-num font-bold text-slate-600 dark:text-slate-300">
                {isLifetime ? 'KSh 0 · Lifetime' : `KSh ${INSIGHT_ONLINE_MONTHLY_PRICE_KES.toLocaleString()} / 30 days`}
              </span>
            </div>

            {isLifetime && (
              <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2.5">
                <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <div>
                  <div className="font-bold">Full Lifetime Insight Online &amp; INSIGHT AI Access</div>
                  <p className="opacity-90 mt-0.5">
                    This workspace has complimentary lifetime access across every current and future branch. You do not need to submit any payment.
                  </p>
                </div>
              </div>
            )}

            {!isAdmin && !isLifetime && (
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 flex items-center gap-2">
                <Lock className="w-4 h-4 shrink-0 text-slate-400" />
                Only a Business Administrator can subscribe or renew Insight Online.
              </div>
            )}

            <form onSubmit={handleStartCheckout} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Step 1 · M-Pesa Phone Number
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="relative flex-1">
                    <Smartphone className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      type="tel"
                      disabled={!isAdmin || startingCheckout}
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="0712 345 678"
                      className="w-full pl-9 pr-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white font-mono-num"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={!isAdmin || startingCheckout || isOffline}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-bold rounded-lg cursor-pointer whitespace-nowrap"
                  >
                    {startingCheckout ? <Loader2 className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4" />}
                    {expired ? 'Renew KSh 3,000' : 'Subscribe KSh 3,000'}
                  </button>
                </div>
              </div>
            </form>

            <form
              onSubmit={handleVerifyPayment}
              className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs"
            >
              <div className="font-semibold text-slate-700 dark:text-slate-300">
                Step 2 · Verify M-Pesa Confirmation Code
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Subscription activates only after backend payment verification. Never pay twice for branches — this covers all branches under <strong>{businessName}</strong>.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  disabled={!isAdmin || verifying}
                  value={pendingRef}
                  onChange={(e) => setPendingRef(e.target.value)}
                  placeholder="Checkout Ref (auto-filled)"
                  className="px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num text-slate-900 dark:text-white"
                />
                <input
                  type="text"
                  disabled={!isAdmin || verifying}
                  value={receiptCode}
                  onChange={(e) => setReceiptCode(e.target.value.toUpperCase())}
                  placeholder="M-Pesa Code e.g. TKA8X291PQ"
                  className="px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num uppercase text-slate-900 dark:text-white"
                />
              </div>
              <button
                type="submit"
                disabled={!isAdmin || verifying || isOffline || !pendingRef.trim()}
                className="inline-flex items-center gap-2 px-4 py-2 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white font-bold rounded-lg cursor-pointer"
              >
                {verifying ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                Verify &amp; Activate All Branches
              </button>
            </form>
          </div>

          {/* Payment History */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-bold text-[#102A43] dark:text-white">
              <Clock className="w-4 h-4 text-slate-400" />
              Subscription Payment History
            </div>
            {(subscription?.paymentHistory || []).length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No Insight Online subscription payments recorded yet for {businessName}.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="text-[11px] uppercase text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2 pr-3">Date</th>
                      <th className="py-2 pr-3">Reference</th>
                      <th className="py-2 pr-3">Amount</th>
                      <th className="py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {(subscription?.paymentHistory || []).map((row) => (
                      <tr key={row.id}>
                        <td className="py-2 pr-3 font-mono-num text-slate-600 dark:text-slate-300">
                          {row.createdAtIso.slice(0, 10)}
                        </td>
                        <td className="py-2 pr-3 font-mono-num text-slate-800 dark:text-slate-100">
                          {row.reference}
                        </td>
                        <td className="py-2 pr-3 font-mono-num font-semibold">
                          KSh {row.amountKes.toLocaleString()}
                        </td>
                        <td className="py-2">
                          <span
                            className={`px-2 py-0.5 rounded font-semibold ${
                              row.status === 'completed'
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                                : row.status === 'failed'
                                ? 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300'
                                : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                            }`}
                          >
                            {row.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Benefits Grid */}
        <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
          <h2 className="text-sm font-bold text-[#102A43] dark:text-white">
            Everything Included in Insight Online
          </h2>
          <div className="space-y-3.5">
            {FEATURES.map(({ icon: Icon, title, desc }) => (
              <div key={title} className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-lg bg-blue-50 dark:bg-blue-950/60 text-[#1565C0] dark:text-blue-400 flex items-center justify-center shrink-0">
                  <Icon className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-xs font-bold text-slate-900 dark:text-slate-100">{title}</div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                    {desc}
                  </p>
                </div>
              </div>
            ))}
          </div>
          {isLifetime ? (
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 text-[11px] text-emerald-700 dark:text-emerald-400 font-semibold flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Lifetime Access · All Branches Included
            </div>
          ) : (
            active && subscription?.expiryDate && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 text-[11px] text-emerald-700 dark:text-emerald-400 font-semibold flex items-center gap-1.5">
                <RefreshCw className="w-3.5 h-3.5" />
                Active through {subscription.expiryDate} ({daysLeft ?? 0} days remaining)
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
};
