import React, { useCallback, useEffect, useState } from 'react';
import { doc, serverTimestamp, setDoc, writeBatch } from 'firebase/firestore';
import {
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import { daysUntilExpiry, downloadExcelCsv, formatKES, formatTimestamp, generateDocId, sanitizeProductPhotoUrl } from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { useSessionState } from '../lib/sessionProgress';
import {
  BillingInvoice,
  MpesaDarajaConfig,
  StaffMember,
  StoreSettings,
  SubscriptionPlan,
} from '../types/pharmacy';

export const OWNER_BILLING_MPESA = '+254 713289710';

interface BillingViewProps {
  staff: StaffMember;
  settings: StoreSettings;
  mpesaConfig: MpesaDarajaConfig | null;
  subscription: SubscriptionPlan | null;
  invoices: BillingInvoice[];
  isOffline?: boolean;
  onOpenSettings: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

const PLANS = [
  {
    id: 'basic' as const,
    name: 'Basic Chemist',
    priceKes: 12000,
    features: [
      'OTC & Rx POS Terminal (KES)',
      '16% VAT & 0% Exempt Billing',
      'Print, WhatsApp & Email Receipts',
      'Up to 3 Staff Accounts',
      'Low Stock Alerts & Shift Cash-Up',
      'Sales & Stock CSV Exports',
    ],
  },
  {
    id: 'pro' as const,
    name: 'Pro Dispensary',
    priceKes: 20000,
    features: [
      'Everything in Basic Chemist',
      'Unlimited Staff & Email Onboarding',
      'FEFO Batch & Expiry Radar',
      'Allergy & Drug Interaction Alerts',
      'Supplier POs & GRN Intake',
      'Fast-Moving Stock & Profit Analytics',
      'M-Pesa Daraja STK Push & Paystack',
    ],
  },
];

export const BillingView: React.FC<BillingViewProps> = ({
  staff,
  settings,
  mpesaConfig,
  subscription,
  invoices,
  isOffline = false,
  onOpenSettings,
  onNotify,
}) => {
  const [checkoutPlan, setCheckoutPlan] = useSessionState<'basic' | 'pro' | null>('bill_checkout_plan', null);
  const [startingTrial, setStartingTrial] = useState(false);
  const [payChannel, setPayChannel] = useSessionState<'mpesa' | 'paystack'>('bill_pay_channel', 'mpesa');
  const [mpesaPhone, setMpesaPhone] = useSessionState<string>('bill_mpesa_phone', '');
  const [mpesaCode, setMpesaCode] = useSessionState<string>('bill_mpesa_code', '');
  const [billingEmail, setBillingEmail] = useSessionState<string>(
    'bill_email',
    () => subscription?.billingEmail || staff.email
  );
  const [stkStatus, setStkStatus] = useState<string | null>(null);
  const [stkSending, setStkSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [copiedMpesa, setCopiedMpesa] = useState(false);

  // Paystack state
  const [paystackConfigured, setPaystackConfigured] = useState(false);
  const [paystackSession, setPaystackSession] = useSessionState<{
    authorizationUrl: string;
    reference: string;
  } | null>('bill_paystack_session', null);
  const [paystackLoading, setPaystackLoading] = useState(false);
  const [paystackError, setPaystackError] = useState<string | null>(null);

  const isAdmin = staff.role === 'admin';
  const currentPlan = subscription?.plan || 'trial';
  const isLifetimePro =
    subscription?.plan === 'pro' &&
    (subscription.lastPaymentRef === 'LIFETIME-PRO-OWNER' || subscription.nextBillingDate === '2099-12-31');

  const hasDarajaCreds = Boolean(
    mpesaConfig?.consumerKey &&
      mpesaConfig?.consumerSecret &&
      mpesaConfig?.shortCode &&
      mpesaConfig?.passkey
  );
  const stkActive = Boolean(mpesaConfig?.stkEnabled);

  useEffect(() => {
    fetch('/api/paystack/config')
      .then((r) => r.json())
      .then((d: { configured?: boolean }) => {
        setPaystackConfigured(Boolean(d.configured));
      })
      .catch(() => setPaystackConfigured(false));
  }, []);

  const sendBillingEmailConfirmation = useCallback(
    async (plan: 'basic' | 'pro', amountKes: number, invoiceNumber: string, ref: string, emailTo: string) => {
      try {
        await fetch('/api/email/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            to: emailTo,
            subject: `${settings.pharmacyName} Plan Activated (${invoiceNumber})`,
            text: `Your ${plan.toUpperCase()} subscription for ${settings.pharmacyName} is now active.\n\nInvoice: ${invoiceNumber}\nAmount: ${formatKES(
              amountKes
            )}\nReference: ${ref}\n\nThank you for using ${settings.pharmacyName}.`,
            brandName: settings.pharmacyName,
            brandSubtitle: settings.branchName,
            logoUrl: sanitizeProductPhotoUrl(settings.logoUrl),
          }),
        });
      } catch {
        // Non-blocking receipt email
      }
    },
    [settings.branchName, settings.logoUrl, settings.pharmacyName]
  );

  const recordSubscriptionActivation = useCallback(
    async (params: {
      plan: 'basic' | 'pro';
      amountKes: number;
      method: 'mpesa' | 'paystack';
      ref: string;
      phone?: string;
      email: string;
    }) => {
      if (!isAdmin) return;
      const nextDate = new Date();
      nextDate.setDate(nextDate.getDate() + 30);
      const nextBillingDate = nextDate.toISOString().slice(0, 10);

      const wb = writeBatch(db);
      const now = serverTimestamp();
      const invId = generateDocId('inv');
      const invoiceNumber = `INV-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

      wb.set(doc(db, 'subscriptions', 'current'), {
        plan: params.plan,
        monthlyPriceKes: params.amountKes,
        status: 'active',
        billingEmail: params.email.trim(),
        mpesaPhone: (params.phone || OWNER_BILLING_MPESA).trim(),
        lastPaymentRef: params.ref.trim().toUpperCase(),
        nextBillingDate,
        updatedByUid: staff.uid,
        updatedAt: now,
      });

      wb.set(doc(db, 'billingInvoices', invId), {
        invoiceNumber,
        plan: params.plan,
        amountKes: params.amountKes,
        paymentMethod: params.method,
        mpesaRef: params.ref.trim().toUpperCase(),
        phone: (params.phone || '').trim(),
        billingEmail: params.email.trim(),
        status: 'paid',
        createdByUid: staff.uid,
        createdAt: now,
      });

      if (params.method === 'mpesa') {
        const txId = generateDocId('mpx');
        wb.set(doc(db, 'mpesaTransactions', txId), {
          checkoutRequestId: `SUB-${Date.now()}`,
          phone: (params.phone || OWNER_BILLING_MPESA).trim(),
          amount: params.amountKes,
          accountReference: invoiceNumber,
          purpose: 'subscription',
          mpesaReceiptNumber: params.ref.trim().toUpperCase(),
          status: 'completed',
          createdByUid: staff.uid,
          createdAt: now,
          updatedAt: now,
        });
      }

      await wb.commit();
      void sendBillingEmailConfirmation(
        params.plan,
        params.amountKes,
        invoiceNumber,
        params.ref.trim().toUpperCase(),
        params.email.trim()
      );
    },
    [isAdmin, sendBillingEmailConfirmation, staff.uid]
  );

  const verifyPaystackReference = useCallback(
    async (reference: string) => {
      setPaystackLoading(true);
      setPaystackError(null);
      try {
        const res = await fetch(`/api/paystack/verify/${encodeURIComponent(reference)}`);
        const data = (await res.json()) as {
          verified?: boolean;
          plan?: 'basic' | 'pro';
          amountKes?: number;
          reference?: string;
          customerEmail?: string;
          error?: string;
        };
        if (!res.ok || !data.verified || !data.plan || !data.amountKes) {
          setPaystackError(data.error || 'Payment not yet confirmed on Paystack.');
          return;
        }

        await recordSubscriptionActivation({
          plan: data.plan,
          amountKes: data.amountKes,
          method: 'paystack',
          ref: data.reference || reference,
          email: billingEmail || data.customerEmail || staff.email,
        });
        onNotify(`Paystack verified. ${data.plan.toUpperCase()} plan activated.`, 'success');
        setCheckoutPlan(null);
        setPaystackSession(null);
      } catch (err) {
        if (err instanceof Error && err.message.includes('permission')) {
          handleFirestoreError(err, OperationType.WRITE, 'subscriptions/current');
        } else {
          setPaystackError('Could not verify Paystack payment.');
        }
      } finally {
        setPaystackLoading(false);
      }
    },
    [billingEmail, onNotify, recordSubscriptionActivation, staff.email]
  );

  // Auto-verify when returning from Paystack redirect (?reference= or ?trxref=)
  useEffect(() => {
    if (!isAdmin) return;
    const params = new URLSearchParams(window.location.search);
    const ref = params.get('reference') || params.get('trxref');
    if (ref) {
      const cleanUrl = window.location.pathname;
      window.history.replaceState({}, document.title, cleanUrl);
      void verifyPaystackReference(ref);
    }
  }, [isAdmin, verifyPaystackReference]);

  const handleCopyOwnerMpesa = async () => {
    await navigator.clipboard.writeText('0713289710');
    setCopiedMpesa(true);
    window.setTimeout(() => setCopiedMpesa(false), 2000);
    onNotify('Billing M-Pesa number copied.', 'success');
  };

  const triggerMpesaStk = async () => {
    if (!checkoutPlan || !stkActive || !hasDarajaCreds || !mpesaConfig) return;
    const price = checkoutPlan === 'pro' ? 20000 : 12000;
    setStkSending(true);
    setStkStatus(null);
    try {
      const res = await fetch('/api/mpesa/stkpush', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: mpesaPhone,
          amount: price,
          accountReference: `BC-${checkoutPlan.toUpperCase()}`,
          transactionDesc: `BlueCross ${checkoutPlan}`,
          daraja: {
            stkEnabled: mpesaConfig.stkEnabled,
            darajaEnv: mpesaConfig.darajaEnv,
            transactionType: mpesaConfig.transactionType,
            shortCode: mpesaConfig.shortCode,
            consumerKey: mpesaConfig.consumerKey,
            consumerSecret: mpesaConfig.consumerSecret,
            passkey: mpesaConfig.passkey,
            callbackUrl: mpesaConfig.callbackUrl,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStkStatus(data.error || 'M-Pesa request failed.');
      } else {
        setStkStatus(data.message);
      }
    } catch {
      setStkStatus('Gateway unreachable. Enter M-Pesa confirmation code below.');
    } finally {
      setStkSending(false);
    }
  };

  const handleInitPaystack = async () => {
    if (!checkoutPlan || !isAdmin) return;
    setPaystackLoading(true);
    setPaystackError(null);
    try {
      const res = await fetch('/api/paystack/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: billingEmail.trim(),
          plan: checkoutPlan,
          callbackUrl: window.location.origin,
        }),
      });
      const data = (await res.json()) as {
        authorizationUrl?: string;
        reference?: string;
        error?: string;
      };
      if (!res.ok || !data.authorizationUrl || !data.reference) {
        setPaystackError(data.error || 'Could not start Paystack checkout.');
        return;
      }
      setPaystackSession({
        authorizationUrl: data.authorizationUrl,
        reference: data.reference,
      });
    } catch {
      setPaystackError('Paystack server unreachable.');
    } finally {
      setPaystackLoading(false);
    }
  };

  const handleActivatePlanMpesa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkoutPlan || !isAdmin) return;
    if (!mpesaCode.trim()) {
      onNotify('Enter the M-Pesa confirmation code.', 'error');
      return;
    }

    const amountKes = checkoutPlan === 'pro' ? 20000 : 12000;
    setSubmitting(true);
    try {
      await recordSubscriptionActivation({
        plan: checkoutPlan,
        amountKes,
        method: 'mpesa',
        ref: mpesaCode.trim().toUpperCase(),
        phone: mpesaPhone.trim() || OWNER_BILLING_MPESA,
        email: billingEmail.trim(),
      });
      onNotify(`Activated ${checkoutPlan.toUpperCase()} (${formatKES(amountKes)}/mo).`, 'success');
      setCheckoutPlan(null);
      setMpesaCode('');
      setStkStatus(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'subscriptions/current');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportInvoicesCsv = () => {
    const totalBilled = invoices.reduce((sum, i) => sum + i.amountKes, 0);
    downloadExcelCsv({
      filename: `bluecross-billing-invoices-${new Date().toISOString().slice(0, 10)}.csv`,
      reportTitle: 'SUBSCRIPTION BILLING & INVOICE LEDGER',
      pharmacyName: settings.pharmacyName,
      branchName: settings.branchName,
      filterLabel: 'All Recorded Invoices',
      summaryRows: [
        ['Total Invoices', invoices.length],
        ['Total Billed (KES)', totalBilled.toFixed(2)],
      ],
      headers: ['Invoice #', 'Plan', 'Amount (KES)', 'Method', 'Reference', 'Billing Email', 'Status', 'Date'],
      rows: invoices.map((i) => [
        i.invoiceNumber,
        i.plan.toUpperCase(),
        i.amountKes.toFixed(2),
        i.paymentMethod.toUpperCase(),
        i.mpesaRef || '',
        i.billingEmail,
        i.status.toUpperCase(),
        formatTimestamp(i.createdAt),
      ]),
      totalsRow: ['TOTAL', '', totalBilled.toFixed(2), '', '', '', '', ''],
    });
  };

  const trialDaysLeft =
    subscription?.plan === 'trial' && subscription.nextBillingDate
      ? daysUntilExpiry(subscription.nextBillingDate)
      : null;

  const handleStartFreeTrial = async () => {
    if (!isAdmin || isOffline || subscription) return;
    setStartingTrial(true);
    const ends = new Date();
    ends.setDate(ends.getDate() + 7);
    const nextBillingDate = ends.toISOString().slice(0, 10);
    try {
      await setDoc(doc(db, 'subscriptions', 'current'), {
        plan: 'trial',
        monthlyPriceKes: 0,
        status: 'trialing',
        billingEmail: staff.email,
        mpesaPhone: '',
        lastPaymentRef: 'TRIAL-7DAY',
        nextBillingDate,
        updatedByUid: staff.uid,
        updatedAt: serverTimestamp(),
      });
      onNotify(`7-Day Free Trial activated until ${nextBillingDate}.`, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'subscriptions/current');
    } finally {
      setStartingTrial(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Active Plan & Billing M-Pesa Strip */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 flex items-center justify-center text-blue-700 dark:text-blue-400">
            {currentPlan === 'trial' ? <Clock className="w-5 h-5" /> : <ShieldCheck className="w-5 h-5" />}
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Current Plan</div>
            <div className="text-lg font-bold text-slate-900 dark:text-slate-100">
              {isLifetimePro
                ? 'Pro Dispensary · Lifetime Access'
                : currentPlan === 'pro'
                ? 'Pro Dispensary · KSh 20,000/mo'
                : currentPlan === 'basic'
                ? 'Basic Chemist · KSh 12,000/mo'
                : subscription
                ? `7-Day Free Trial · ${trialDaysLeft !== null && trialDaysLeft > 0 ? `${trialDaysLeft}d left` : 'Ended'}`
                : '7-Day Free Trial Available'}
            </div>
            {subscription && (
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono-num">
                {isLifetimePro
                  ? `Lifetime Pro unlocked for ${subscription.billingEmail}`
                  : `${currentPlan === 'trial' ? 'Trial ends' : 'Renews'} ${subscription.nextBillingDate}`}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!subscription && isAdmin && (
            <button
              type="button"
              disabled={startingTrial || isOffline}
              onClick={() => void handleStartFreeTrial()}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-xl cursor-pointer"
            >
              <Clock className="w-3.5 h-3.5" />
              {startingTrial ? 'Starting…' : 'Start 7-Day Free Trial'}
            </button>
          )}
          <button
            type="button"
            onClick={handleCopyOwnerMpesa}
            className="inline-flex items-center gap-2 px-3 py-2 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 rounded-xl text-xs font-semibold text-emerald-800 dark:text-emerald-300 cursor-pointer"
          >
            <Smartphone className="w-3.5 h-3.5" />
            <span className="font-mono-num">M-Pesa: {OWNER_BILLING_MPESA}</span>
            {copiedMpesa ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
          </button>
          {(settings.mpesaPaybill || settings.mpesaTill) && (
            <div className="text-xs text-slate-500 dark:text-slate-400 font-mono-num">
              {settings.mpesaPaybill ? `Paybill ${settings.mpesaPaybill}` : ''}
              {settings.mpesaPaybill && settings.mpesaTill ? ' · ' : ''}
              {settings.mpesaTill ? `Till ${settings.mpesaTill}` : ''}
            </div>
          )}
        </div>
      </div>

      {/* Plan Comparison Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {PLANS.map((plan) => {
          const isCurrent = currentPlan === plan.id;
          const isPro = plan.id === 'pro';
          return (
            <div
              key={plan.id}
              className={`rounded-2xl p-6 border flex flex-col justify-between ${
                isPro
                  ? 'bg-gradient-to-b from-blue-50/70 to-white dark:from-blue-950/40 dark:to-slate-900 border-blue-300 dark:border-blue-700'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">{plan.name}</h3>
                  {isCurrent && (
                    <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400">Active</span>
                  )}
                </div>
                <div className="mt-3 flex items-baseline gap-1.5">
                  <span className="font-mono-num text-3xl font-bold text-blue-800 dark:text-blue-400">
                    {formatKES(plan.priceKes)}
                  </span>
                  <span className="text-xs text-slate-500 dark:text-slate-400">/ month · 7-day free trial</span>
                </div>

                <ul className="mt-5 space-y-2 text-xs text-slate-700 dark:text-slate-300">
                  {plan.features.map((feat) => (
                    <li key={feat} className="flex items-start gap-2">
                      <CheckCircle2 className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0 mt-0.5" />
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-6 pt-5 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  disabled={!isAdmin || isOffline}
                  title={isOffline ? 'Unavailable offline' : undefined}
                  onClick={() => {
                    setCheckoutPlan(plan.id);
                    setPayChannel(paystackConfigured ? 'paystack' : 'mpesa');
                    setMpesaPhone(subscription?.mpesaPhone || '');
                    setMpesaCode('');
                    setStkStatus(null);
                    setPaystackSession(null);
                    setPaystackError(null);
                  }}
                  className={`w-full py-3 px-4 text-xs font-semibold rounded-xl transition-colors cursor-pointer disabled:opacity-50 ${
                    isPro
                      ? 'bg-blue-700 hover:bg-blue-800 text-white'
                      : 'bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 text-white'
                  }`}
                >
                  {isOffline
                    ? 'Unavailable Offline'
                    : !isAdmin
                    ? 'Admin Required'
                    : isCurrent
                    ? `Renew ${plan.name}`
                    : `Select ${plan.name}`}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Billing Invoices Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-blue-700 dark:text-blue-400" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Invoices</h3>
          </div>
          {invoices.length > 0 && (
            <button
              type="button"
              onClick={handleExportInvoicesCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              CSV
            </button>
          )}
        </div>
        {invoices.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            No invoices yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                  <th className="py-3 px-4">Invoice #</th>
                  <th className="py-3 px-4">Plan</th>
                  <th className="py-3 px-4">Method</th>
                  <th className="py-3 px-4">Reference</th>
                  <th className="py-3 px-4">Billing Email</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-4">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {invoices.map((inv) => (
                  <tr key={inv.id}>
                    <td className="py-3 px-4 font-mono-num font-semibold text-blue-700 dark:text-blue-400">
                      {inv.invoiceNumber}
                    </td>
                    <td className="py-3 px-4 uppercase font-semibold">{inv.plan}</td>
                    <td className="py-3 px-4 uppercase font-medium text-slate-700 dark:text-slate-300">
                      {inv.paymentMethod}
                    </td>
                    <td className="py-3 px-4 font-mono-num">{inv.mpesaRef || '—'}</td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-400">{inv.billingEmail}</td>
                    <td className="py-3 px-4 text-right font-mono-num font-bold">{formatKES(inv.amountKes)}</td>
                    <td className="py-3 px-4 font-mono-num text-slate-500 dark:text-slate-400">
                      {formatTimestamp(inv.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Subscription Payment Modal (M-Pesa +254 713289710 & Paystack) */}
      {checkoutPlan && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  Plan Activation
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {checkoutPlan === 'pro' ? 'Pro · KSh 20,000' : 'Basic · KSh 12,000'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCheckoutPlan(null)}
                className="p-1.5 text-slate-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Channel Switcher */}
            <div className="px-6 pt-4">
              <div className="grid grid-cols-2 gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs">
                <button
                  type="button"
                  onClick={() => setPayChannel('mpesa')}
                  className={`py-2 font-semibold rounded-lg transition-colors cursor-pointer ${
                    payChannel === 'mpesa'
                      ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  M-Pesa (+254 713289710)
                </button>
                <button
                  type="button"
                  onClick={() => setPayChannel('paystack')}
                  className={`py-2 font-semibold rounded-lg transition-colors cursor-pointer ${
                    payChannel === 'paystack'
                      ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Paystack (Card / M-Pesa)
                </button>
              </div>
            </div>

            {payChannel === 'mpesa' ? (
              <form onSubmit={handleActivatePlanMpesa}>
                <div className="p-6 space-y-3.5 text-xs">
                  <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-emerald-900 dark:text-emerald-200">
                        Send {formatKES(checkoutPlan === 'pro' ? 20000 : 12000)} to M-Pesa
                      </div>
                      <div className="font-mono-num text-sm font-bold text-emerald-700 dark:text-emerald-300 mt-0.5">
                        {OWNER_BILLING_MPESA}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleCopyOwnerMpesa}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-700 rounded-lg font-semibold text-emerald-800 dark:text-emerald-300 cursor-pointer"
                    >
                      {copiedMpesa ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedMpesa ? 'Copied' : 'Copy'}
                    </button>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Billing Email *
                    </label>
                    <input
                      type="email"
                      required
                      value={billingEmail}
                      onChange={(e) => setBillingEmail(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
                    />
                  </div>

                  {stkActive && hasDarajaCreds ? (
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Your M-Pesa Phone (STK Push)
                      </label>
                      <div className="flex gap-2">
                        <input
                          type="tel"
                          value={mpesaPhone}
                          onChange={(e) => setMpesaPhone(e.target.value)}
                          placeholder="0712 345 678"
                          className="flex-1 px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num"
                        />
                        <button
                          type="button"
                          disabled={stkSending}
                          onClick={triggerMpesaStk}
                          className="inline-flex items-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-lg cursor-pointer whitespace-nowrap"
                        >
                          <Smartphone className="w-3.5 h-3.5" />
                          {stkSending ? 'Sending…' : 'Send STK Push'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2">
                      <span className="text-slate-600 dark:text-slate-300">
                        Daraja STK optional
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setCheckoutPlan(null);
                          onOpenSettings();
                        }}
                        className="font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        Daraja Settings
                      </button>
                    </div>
                  )}

                  {stkStatus && (
                    <div className="p-3 rounded-lg bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-blue-900 dark:text-blue-200">
                      {stkStatus}
                    </div>
                  )}

                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      M-Pesa Confirmation Code *
                    </label>
                    <input
                      type="text"
                      required
                      value={mpesaCode}
                      onChange={(e) => setMpesaCode(e.target.value)}
                      placeholder="e.g. UBK74H91P2"
                      className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num uppercase"
                    />
                  </div>
                </div>

                <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setCheckoutPlan(null)}
                    className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg cursor-pointer"
                  >
                    {submitting ? 'Activating…' : 'Activate Plan'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="p-6 space-y-4 text-xs">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Billing Email *
                  </label>
                  <input
                    type="email"
                    required
                    value={billingEmail}
                    onChange={(e) => setBillingEmail(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
                  />
                </div>

                {!paystackConfigured && (
                  <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200">
                    Add <span className="font-mono-num font-semibold">PAYSTACK_SECRET_KEY</span> in Secrets to enable Paystack checkout, or switch to M-Pesa ({OWNER_BILLING_MPESA}).
                  </div>
                )}

                {paystackError && (
                  <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300">
                    {paystackError}
                  </div>
                )}

                {paystackSession ? (
                  <div className="space-y-3 p-4 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800">
                    <div className="text-[11px] font-mono-num text-blue-900 dark:text-blue-200">
                      Ref: {paystackSession.reference}
                    </div>
                    <a
                      href={paystackSession.authorizationUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-700 hover:bg-blue-800 text-white font-semibold rounded-lg"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open Paystack Checkout
                    </a>
                    <button
                      type="button"
                      disabled={paystackLoading}
                      onClick={() => void verifyPaystackReference(paystackSession.reference)}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-semibold rounded-lg cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      {paystackLoading ? 'Verifying…' : 'Verify & Activate Plan'}
                    </button>
                  </div>
                ) : (
                  <div className="flex justify-end gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setCheckoutPlan(null)}
                      className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={paystackLoading || !paystackConfigured}
                      onClick={handleInitPaystack}
                      className="px-5 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white font-semibold rounded-lg cursor-pointer"
                    >
                      {paystackLoading
                        ? 'Initializing…'
                        : `Pay ${formatKES(checkoutPlan === 'pro' ? 20000 : 12000)} via Paystack`}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
