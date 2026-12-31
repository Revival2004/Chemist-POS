import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  FileText,
  Headphones,
  PauseCircle,
  PlayCircle,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Sliders,
  Smartphone,
  Sparkles,
  Trash2,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  downloadExcelCsv,
  formatKES,
  formatTimestamp,
  generateDocId,
  logAuditEvent,
  sanitizeProductPhotoUrl,
} from '../lib/clinical';
import { db } from '../lib/firebase';
import {
  INDUSTRY_OPTIONS,
  type IndustryId,
  resolveIndustryDefinition,
} from '../lib/industryRegistry';
import { isRootLegacyBusiness, scopedDoc } from '../lib/tenantScope';
import {
  adminManageTenantSubscriptionApi,
  adminRegisterPharmacyTenantApi,
  adminResolveBillingPaymentApi,
  adminUpdatePlatformPricingApi,
  downgradeSubscriptionApi,
  fetchSuperAdminOverviewApi,
  fetchTenantEntitlementsApi,
  initializeSubscriptionPaystackApi,
  initiateSubscriptionMpesaStkApi,
  submitManualMpesaReferenceApi,
  submitPrioritySupportTicketApi,
  type TenantBillingSnapshot,
  verifySubscriptionMpesaStkApi,
  verifySubscriptionPaystackApi,
} from '../lib/billingApi';
import { useSessionState } from '../lib/sessionProgress';
import { wipeSuperAdminWorkspaceData } from '../lib/workspaceReset';
import {
  computeDaysRemaining,
  computeSubscriptionStatus,
  CYCLE_LABELS,
  DEFAULT_FREE_TRIAL_REF,
  DEFAULT_PLATFORM_PRICING,
  getCycleDurationDays,
  getPlanCyclePriceKes,
  getPlanSpec,
  hasFeatureAccess,
  isLifetimeExpiry,
  isLifetimeOwnerEmail,
  normalizeBillingCycle,
  normalizePlanId,
  OWNER_BILLING_MPESA,
  PLAN_CATALOG,
  PLAN_COMPARISON_MATRIX,
  SUPER_ADMIN_EMAIL,
  type SubscriptionPlanId,
} from '../lib/subscriptionPolicy';
import { PlanUpgradeGate } from '../components/PlanUpgradeGate';
import {
  BillingCycleId,
  BillingInvoice,
  BusinessAccount,
  PlatformPricingConfig,
  StaffMember,
  StoreSettings,
  SubscriptionLifecycleStatus,
  SubscriptionPaymentRecord,
  SubscriptionPlan,
  SuperAdminBillingOverview,
  TenantAccount,
} from '../types/pharmacy';

interface BillingViewProps {
  staff: StaffMember;
  settings: StoreSettings;
  subscription: SubscriptionPlan | null;
  billingSnapshot: TenantBillingSnapshot | null;
  invoices: BillingInvoice[];
  activeBusinessId?: string;
  activeIndustryId?: IndustryId;
  pricingConfig?: PlatformPricingConfig;
  businesses?: BusinessAccount[];
  isOffline?: boolean;
  onSnapshotUpdated: (snapshot: TenantBillingSnapshot) => void;
  onPricingUpdated?: (pricing: PlatformPricingConfig) => void;
  onWorkspaceReset?: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

type BillingTab = 'plans' | 'invoices' | 'super_admin';
type PayChannel = 'mpesa_stk' | 'mpesa_manual' | 'paystack';

interface DisplayInvoiceRow {
  id: string;
  invoiceNumber: string;
  plan: SubscriptionPlanId;
  billingCycle: BillingCycleId;
  amountKes: number;
  method: string;
  reference: string;
  billingEmail: string;
  periodLabel: string;
  status: 'paid' | 'pending' | 'pending_verification' | 'failed' | 'rejected';
  failureReason?: string;
  createdAt: string;
}

function getStatusDisplay(
  status: SubscriptionLifecycleStatus | DisplayInvoiceRow['status'],
  suspended?: boolean
) {
  if (suspended) {
    return {
      label: 'Suspended',
      cls: 'text-[#E5484D] bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-800',
      Icon: PauseCircle,
    };
  }
  switch (status) {
    case 'active':
    case 'paid':
      return {
        label: status === 'paid' ? 'Paid' : 'Active',
        cls: 'text-[#16A36A] bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800',
        Icon: CheckCircle2,
      };
    case 'expiring_soon':
      return {
        label: 'Expiring Soon',
        cls: 'text-[#B45309] dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800',
        Icon: AlertTriangle,
      };
    case 'pending_payment':
    case 'pending_verification':
    case 'pending':
      return {
        label: status === 'pending_verification' ? 'Pending Verification' : 'Pending Payment',
        cls: 'text-[#1565C0] dark:text-blue-300 bg-blue-50 dark:bg-blue-950/50 border-blue-200 dark:border-blue-800',
        Icon: Clock,
      };
    case 'failed':
    case 'rejected':
    case 'expired':
    case 'cancelled':
      return {
        label:
          status === 'failed'
            ? 'Failed'
            : status === 'rejected'
            ? 'Rejected'
            : status === 'cancelled'
            ? 'Cancelled'
            : 'Expired',
        cls: 'text-[#E5484D] bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-800',
        Icon: XCircle,
      };
  }
}

export const BillingView: React.FC<BillingViewProps> = ({
  staff,
  settings,
  subscription,
  billingSnapshot,
  invoices,
  activeBusinessId,
  activeIndustryId = 'pharmacy',
  pricingConfig = DEFAULT_PLATFORM_PRICING,
  businesses = [],
  isOffline = false,
  onSnapshotUpdated,
  onPricingUpdated,
  onWorkspaceReset,
  onNotify,
}) => {
  const isSuperAdmin = staff.email.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase();
  const isAdmin = staff.role === 'admin' || isSuperAdmin;
  const activePricing = billingSnapshot?.pricingConfig || pricingConfig;
  const activeTenantId =
    activeBusinessId && !isRootLegacyBusiness(activeBusinessId)
      ? `biz_${activeBusinessId}`
      : undefined;
  const activeIndustry = resolveIndustryDefinition(settings.industryId || activeIndustryId);

  const [activeTab, setActiveTab] = useSessionState<BillingTab>('bill_active_tab', 'plans');
  const [selectedCycle, setSelectedCycle] = useSessionState<BillingCycleId>(
    'bill_selected_cycle',
    activePricing.defaultCycle || 'monthly'
  );

  // Checkout Modal State
  const [checkoutPlan, setCheckoutPlan] = useSessionState<SubscriptionPlanId | null>(
    'bill_checkout_plan',
    null
  );
  const [payChannel, setPayChannel] = useSessionState<PayChannel>('bill_pay_channel', 'mpesa_stk');
  const [mpesaPhone, setMpesaPhone] = useSessionState<string>('bill_mpesa_phone', settings.phone || '');
  const [mpesaCode, setMpesaCode] = useSessionState<string>('bill_mpesa_code', '');
  const [billingEmail, setBillingEmail] = useSessionState<string>(
    'bill_email',
    () => subscription?.billingEmail || staff.email
  );
  const [stkCheckoutId, setStkCheckoutId] = useState<string | null>(null);
  const [stkMessage, setStkMessage] = useState<string | null>(null);
  const [stkSending, setStkSending] = useState(false);
  const [stkVerifying, setStkVerifying] = useState(false);
  const [manualSubmitting, setManualSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  // Paystack State
  const [paystackConfigured, setPaystackConfigured] = useState(false);
  const [paystackSession, setPaystackSession] = useSessionState<{
    authorizationUrl: string;
    reference: string;
  } | null>('bill_paystack_session', null);
  const [paystackLoading, setPaystackLoading] = useState(false);

  // Downgrade confirm state
  const [confirmDowngradeOpen, setConfirmDowngradeOpen] = useState(false);
  const [downgrading, setDowngrading] = useState(false);

  // Invoice filters & preview
  const [invoiceSearch, setInvoiceSearch] = useSessionState<string>('bill_invoice_search', '');
  const [invoiceStatusFilter, setInvoiceStatusFilter] = useSessionState<'all' | DisplayInvoiceRow['status']>(
    'bill_invoice_status',
    'all'
  );
  const [previewInvoice, setPreviewInvoice] = useSessionState<DisplayInvoiceRow | null>(
    'bill_preview_invoice',
    null
  );

  // Priority Support State (Premium Plan)
  const [supportSubject, setSupportSubject] = useState('');
  const [supportMessage, setSupportMessage] = useState('');
  const [supportPriority, setSupportPriority] = useState<'normal' | 'urgent'>('urgent');
  const [supportSending, setSupportSending] = useState(false);

  // Super Admin Billing Console State
  const [adminOverview, setAdminOverview] = useState<SuperAdminBillingOverview | null>(null);
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [adminPricingDraft, setAdminPricingDraft] = useState<PlatformPricingConfig>(activePricing);
  const [adminPricingText, setAdminPricingText] = useState<Record<
    | 'standardMonthlyKes'
    | 'standardAnnualKes'
    | 'premiumMonthlyKes'
    | 'premiumAnnualKes'
    | 'standard3yKes'
    | 'standard4yKes'
    | 'standard5yKes'
    | 'premium3yKes'
    | 'premium4yKes'
    | 'premium5yKes'
    | 'gracePeriodDays',
    string
  >>(() => ({
    standardMonthlyKes: String(activePricing.standardMonthlyKes),
    standardAnnualKes: String(activePricing.standardAnnualKes),
    premiumMonthlyKes: String(activePricing.premiumMonthlyKes),
    premiumAnnualKes: String(activePricing.premiumAnnualKes),
    standard3yKes: String(activePricing.standard3yKes),
    standard4yKes: String(activePricing.standard4yKes),
    standard5yKes: String(activePricing.standard5yKes),
    premium3yKes: String(activePricing.premium3yKes),
    premium4yKes: String(activePricing.premium4yKes),
    premium5yKes: String(activePricing.premium5yKes),
    gracePeriodDays: String(activePricing.gracePeriodDays),
  }));
  const [pricingDirty, setPricingDirty] = useState(false);
  const pricingDirtyRef = useRef(false);
  const onSnapshotUpdatedRef = useRef(onSnapshotUpdated);
  const onPricingUpdatedRef = useRef(onPricingUpdated);
  onSnapshotUpdatedRef.current = onSnapshotUpdated;
  onPricingUpdatedRef.current = onPricingUpdated;

  const syncPricingDraft = useCallback((cfg: PlatformPricingConfig) => {
    setAdminPricingDraft(cfg);
    setAdminPricingText({
      standardMonthlyKes: String(cfg.standardMonthlyKes),
      standardAnnualKes: String(cfg.standardAnnualKes),
      premiumMonthlyKes: String(cfg.premiumMonthlyKes),
      premiumAnnualKes: String(cfg.premiumAnnualKes),
      standard3yKes: String(cfg.standard3yKes),
      standard4yKes: String(cfg.standard4yKes),
      standard5yKes: String(cfg.standard5yKes),
      premium3yKes: String(cfg.premium3yKes),
      premium4yKes: String(cfg.premium4yKes),
      premium5yKes: String(cfg.premium5yKes),
      gracePeriodDays: String(cfg.gracePeriodDays),
    });
    pricingDirtyRef.current = false;
    setPricingDirty(false);
  }, []);

  const updatePricingNumberField = useCallback(
    (
      key: keyof typeof adminPricingText,
      rawValue: string
    ) => {
      const cleaned = rawValue.replace(/[^\d]/g, '');
      pricingDirtyRef.current = true;
      setPricingDirty(true);
      setAdminPricingText((prev) => ({ ...prev, [key]: cleaned }));
      setAdminPricingDraft((prev) => ({
        ...prev,
        [key]: cleaned === '' ? 0 : Math.floor(Number(cleaned)),
      }));
    },
    []
  );
  const [savingPricing, setSavingPricing] = useState(false);
  const [tenantSearch, setTenantSearch] = useState('');
  const [tenantFilter, setTenantFilter] = useState<
    'all' | 'active' | 'expiring_soon' | 'expired' | 'pending_payment' | 'suspended'
  >('all');
  const [managedTenant, setManagedTenant] = useState<TenantAccount | null>(null);
  const [manageOp, setManageOp] = useState<
    | 'activate'
    | 'renew'
    | 'upgrade'
    | 'downgrade'
    | 'mark_expired'
    | 'suspend'
    | 'unsuspend'
    | 'grant_lifetime'
    | 'revoke_lifetime'
    | 'extend_days'
    | 'grant_online'
    | 'extend_online'
    | 'grant_online_lifetime'
    | 'revoke_online'
  >('renew');
  const [managePlan, setManagePlan] = useState<SubscriptionPlanId>('standard');
  const [manageCycle, setManageCycle] = useState<BillingCycleId>('monthly');
  const [manageCustomDays, setManageCustomDays] = useState('30');
  const [manageNotes, setManageNotes] = useState('');
  const [managingTenant, setManagingTenant] = useState(false);

  const [registerModalOpen, setRegisterModalOpen] = useState(false);
  const [regPharmacyName, setRegPharmacyName] = useState('');
  const [regIndustryId, setRegIndustryId] = useState<IndustryId>('pharmacy');
  const [regOwnerName, setRegOwnerName] = useState('');
  const [regOwnerEmail, setRegOwnerEmail] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regPlan, setRegPlan] = useState<SubscriptionPlanId>('standard');
  const [regCycle, setRegCycle] = useState<BillingCycleId>('monthly');
  const [registeringTenant, setRegisteringTenant] = useState(false);

  const [rejectingPaymentId, setRejectingPaymentId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [resolvingPaymentId, setResolvingPaymentId] = useState<string | null>(null);

  const [copiedMpesa, setCopiedMpesa] = useState(false);
  const [wipeModalOpen, setWipeModalOpen] = useState(false);
  const [wipeConfirmText, setWipeConfirmText] = useState('');
  const [wipingData, setWipingData] = useState(false);

  useEffect(() => {
    if (!activePricing.multiYearEnabled && (selectedCycle === '3y' || selectedCycle === '4y' || selectedCycle === '5y')) {
      setSelectedCycle('monthly');
    }
  }, [activePricing.multiYearEnabled, selectedCycle, setSelectedCycle]);

  // Guard activeTab if non-Super-Admin
  useEffect(() => {
    if (activeTab === 'super_admin' && !isSuperAdmin) {
      setActiveTab('plans');
    }
  }, [activeTab, isSuperAdmin, setActiveTab]);

  useEffect(() => {
    fetch('/api/paystack/config')
      .then((r) => r.json())
      .then((d: { configured?: boolean }) => {
        setPaystackConfigured(Boolean(d.configured));
      })
      .catch(() => setPaystackConfigured(false));
  }, []);

  const refreshEntitlements = useCallback(async () => {
    if (isOffline) return;
    try {
      const snap = await fetchTenantEntitlementsApi(activeTenantId);
      onSnapshotUpdatedRef.current(snap);
    } catch {
      // Handled silently on background sync
    }
  }, [activeTenantId, isOffline]);

  const loadSuperAdminOverview = useCallback(async () => {
    if (!isSuperAdmin || isOffline) return;
    setAdminLoading(true);
    setAdminError(null);
    try {
      const data = await fetchSuperAdminOverviewApi();
      setAdminOverview(data);
      if (data.pricingConfig) {
        if (!pricingDirtyRef.current) {
          syncPricingDraft(data.pricingConfig);
        }
        onPricingUpdatedRef.current?.(data.pricingConfig);
      }
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'Unable to load Super Admin billing overview.');
    } finally {
      setAdminLoading(false);
    }
  }, [isSuperAdmin, isOffline, syncPricingDraft]);

  useEffect(() => {
    if (activeTab === 'super_admin' && isSuperAdmin && !isOffline) {
      void loadSuperAdminOverview();
    }
  }, [activeTab, isSuperAdmin, isOffline, loadSuperAdminOverview]);

  const sendBillingEmail = useCallback(
    async (subject: string, text: string, toEmail: string) => {
      try {
        await fetch('/api/email/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            to: toEmail,
            subject,
            text,
            brandName: settings.pharmacyName,
            brandSubtitle: settings.branchName,
            logoUrl: sanitizeProductPhotoUrl(settings.logoUrl),
          }),
        });
      } catch {
        // Non-blocking notification email
      }
    },
    [settings.branchName, settings.logoUrl, settings.pharmacyName]
  );

  const mirrorVerifiedInvoiceToFirestore = useCallback(
    async (payment: SubscriptionPaymentRecord) => {
      if (isOffline || !isAdmin) return;
      try {
        await setDoc(scopedDoc(db, 'billingInvoices', payment.id, activeBusinessId), {
          invoiceNumber: payment.invoiceNumber,
          plan: payment.plan,
          billingCycle: normalizeBillingCycle(payment.billingCycle),
          amountKes: payment.amountKes,
          paymentMethod: payment.paymentMethod === 'admin' ? 'bank' : payment.paymentMethod,
          mpesaRef: payment.paymentReference,
          phone: payment.phone || OWNER_BILLING_MPESA,
          billingEmail: payment.ownerEmail,
          billingPeriodStart: payment.billingPeriodStart || '',
          billingPeriodEnd: payment.billingPeriodEnd || '',
          status: payment.status,
          ...(payment.failureReason ? { failureReason: payment.failureReason } : {}),
          createdByUid: staff.uid,
          createdAt: serverTimestamp(),
        });
      } catch {
        // Backend ledger remains authoritative even if Firestore mirror fails
      }
    },
    [activeBusinessId, isOffline, isAdmin, staff.uid]
  );

  // Paystack redirect auto-verify (?reference= or ?trxref=)
  const verifyPaystackPayment = useCallback(
    async (reference: string) => {
      setPaystackLoading(true);
      setCheckoutError(null);
      try {
        const res = await verifySubscriptionPaystackApi(reference, activeTenantId);
        if (res.verified && res.tenant) {
          onSnapshotUpdated(res);
          await mirrorVerifiedInvoiceToFirestore(res.payment);
          const cycleLabel = CYCLE_LABELS[normalizeBillingCycle(res.billingCycle || res.tenant.billingCycle)];
          void logAuditEvent({
            action: 'subscription_paystack_verified',
            category: 'billing',
            summary: `Paystack verified ${res.plan.toUpperCase()} (${cycleLabel}) (${formatKES(res.amountKes)})`,
            entityId: res.payment.invoiceNumber,
            staff,
          });
          void sendBillingEmail(
            `${settings.pharmacyName} Subscription Confirmed (${res.payment.invoiceNumber})`,
            `Your ${getPlanSpec(res.plan).name} (${cycleLabel}) subscription for ${settings.pharmacyName} is active through ${res.tenant.expiryDate}.\n\nInvoice: ${res.payment.invoiceNumber}\nAmount: ${formatKES(res.amountKes)}\nReference: ${res.reference}`,
            res.tenant.ownerEmail
          );
          onNotify(
            `Payment verified. ${getPlanSpec(res.plan).name} active until ${res.tenant.expiryDate}.`,
            'success'
          );
          setCheckoutPlan(null);
          setPaystackSession(null);
        }
      } catch (err) {
        setCheckoutError(err instanceof Error ? err.message : 'Paystack verification failed.');
      } finally {
        setPaystackLoading(false);
      }
    },
    [
      activeTenantId,
      mirrorVerifiedInvoiceToFirestore,
      onNotify,
      onSnapshotUpdated,
      sendBillingEmail,
      setCheckoutPlan,
      setPaystackSession,
      settings.pharmacyName,
      staff,
    ]
  );

  useEffect(() => {
    if (!isAdmin) return;
    const params = new URLSearchParams(window.location.search);
    const ref = params.get('reference') || params.get('trxref');
    if (ref) {
      window.history.replaceState({}, document.title, window.location.pathname);
      void verifyPaystackPayment(ref);
    }
  }, [isAdmin, verifyPaystackPayment]);

  // Automatic polling for pending STK push
  useEffect(() => {
    if (!stkCheckoutId || isOffline) return;
    let cancelled = false;
    let attempts = 0;

    const timer = window.setInterval(async () => {
      attempts++;
      if (attempts > 15 || cancelled) {
        window.clearInterval(timer);
        return;
      }
      try {
        const res = await verifySubscriptionMpesaStkApi({
          tenantId: activeTenantId,
          checkoutRequestId: stkCheckoutId,
        });
        if (cancelled) return;
        if (res.verified && res.tenant && res.payment) {
          window.clearInterval(timer);
          onSnapshotUpdated(res as TenantBillingSnapshot);
          await mirrorVerifiedInvoiceToFirestore(res.payment);
          void sendBillingEmail(
            `${settings.pharmacyName} M-Pesa Subscription Activated (${res.payment.invoiceNumber})`,
            `Your ${getPlanSpec(res.tenant.plan).name} subscription is active until ${res.tenant.expiryDate}.\n\nReference: ${res.payment.paymentReference}`,
            res.tenant.ownerEmail
          );
          onNotify(
            `M-Pesa confirmed! ${getPlanSpec(res.tenant.plan).name} active until ${res.tenant.expiryDate}.`,
            'success'
          );
          setStkCheckoutId(null);
          setCheckoutPlan(null);
        } else if (res.status === 'failed') {
          window.clearInterval(timer);
          setStkCheckoutId(null);
          setCheckoutError(res.resultDesc || 'M-Pesa STK payment was cancelled or failed.');
        }
      } catch (err) {
        if (!cancelled && err instanceof Error && err.message.toLowerCase().includes('cancelled')) {
          window.clearInterval(timer);
          setStkCheckoutId(null);
          setCheckoutError(err.message);
        }
      }
    }, 4000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    activeTenantId,
    stkCheckoutId,
    isOffline,
    mirrorVerifiedInvoiceToFirestore,
    onNotify,
    onSnapshotUpdated,
    sendBillingEmail,
    setCheckoutPlan,
    settings.pharmacyName,
  ]);

  const currentPlanId: SubscriptionPlanId = normalizePlanId(
    billingSnapshot?.tenant.plan || subscription?.plan
  );
  const currentCycle: BillingCycleId = normalizeBillingCycle(
    billingSnapshot?.tenant.billingCycle || subscription?.billingCycle
  );
  const currentSpec = PLAN_CATALOG[currentPlanId];
  const currentCyclePriceKes = getPlanCyclePriceKes(currentPlanId, currentCycle, activePricing);
  const isSuspended = Boolean(
    billingSnapshot?.tenant.suspended || subscription?.suspended
  );
  const expiryDate =
    billingSnapshot?.tenant.expiryDate ||
    subscription?.expiryDate ||
    subscription?.nextBillingDate ||
    '—';
  const startDate = billingSnapshot?.tenant.startDate || subscription?.startDate || '—';
  const daysRemaining =
    billingSnapshot?.tenant.daysRemaining !== undefined
      ? billingSnapshot.tenant.daysRemaining
      : computeDaysRemaining(expiryDate);
  const currentStatus: SubscriptionLifecycleStatus =
    billingSnapshot?.tenant.status ||
    computeSubscriptionStatus({
      expiryDate: expiryDate === '—' ? undefined : expiryDate,
      status: subscription?.status,
      gracePeriodDays: activePricing.gracePeriodDays,
      suspended: isSuspended,
    });
  const canUsePrioritySupport = subscription
    ? hasFeatureAccess(subscription, 'priority_support')
    : false;

  const statusMeta = getStatusDisplay(currentStatus, isSuspended);
  const totalCycleDays = Math.max(1, getCycleDurationDays(currentCycle));
  const progressPct = Math.max(
    0,
    Math.min(100, Math.round((Math.max(0, daysRemaining) / totalCycleDays) * 100))
  );

  // Combined invoice ledger (backend ledger + Firestore mirror deduplicated)
  const mergedInvoices = useMemo<DisplayInvoiceRow[]>(() => {
    const map = new Map<string, DisplayInvoiceRow>();

    for (const p of billingSnapshot?.payments || []) {
      const cycle = normalizeBillingCycle(p.billingCycle);
      map.set(p.invoiceNumber, {
        id: p.id,
        invoiceNumber: p.invoiceNumber,
        plan: normalizePlanId(p.plan),
        billingCycle: cycle,
        amountKes: p.amountKes,
        method: p.paymentMethod.toUpperCase(),
        reference: p.paymentReference,
        billingEmail: p.ownerEmail,
        periodLabel:
          p.billingPeriodStart && p.billingPeriodEnd
            ? `${p.billingPeriodStart} → ${p.billingPeriodEnd}`
            : CYCLE_LABELS[cycle],
        status: p.status,
        failureReason: p.failureReason,
        createdAt: p.createdAt,
      });
    }

    for (const inv of invoices) {
      if (!map.has(inv.invoiceNumber)) {
        const cycle = normalizeBillingCycle(inv.billingCycle);
        map.set(inv.invoiceNumber, {
          id: inv.id,
          invoiceNumber: inv.invoiceNumber,
          plan: normalizePlanId(inv.plan),
          billingCycle: cycle,
          amountKes: inv.amountKes,
          method: inv.paymentMethod.toUpperCase(),
          reference: inv.mpesaRef || '—',
          billingEmail: inv.billingEmail,
          periodLabel:
            inv.billingPeriodStart && inv.billingPeriodEnd
              ? `${inv.billingPeriodStart} → ${inv.billingPeriodEnd}`
              : CYCLE_LABELS[cycle],
          status: inv.status,
          failureReason: inv.failureReason,
          createdAt: formatTimestamp(inv.createdAt),
        });
      }
    }

    return Array.from(map.values()).sort((a, b) =>
      String(b.createdAt).localeCompare(String(a.createdAt))
    );
  }, [billingSnapshot?.payments, invoices]);

  const filteredInvoices = useMemo(() => {
    const q = invoiceSearch.trim().toLowerCase();
    return mergedInvoices.filter((row) => {
      if (invoiceStatusFilter !== 'all' && row.status !== invoiceStatusFilter) return false;
      if (!q) return true;
      return (
        row.invoiceNumber.toLowerCase().includes(q) ||
        row.reference.toLowerCase().includes(q) ||
        row.billingEmail.toLowerCase().includes(q) ||
        row.plan.toLowerCase().includes(q) ||
        row.billingCycle.toLowerCase().includes(q)
      );
    });
  }, [mergedInvoices, invoiceSearch, invoiceStatusFilter]);

  const openCheckoutModal = (planId: SubscriptionPlanId) => {
    setCheckoutPlan(planId);
    setPayChannel(paystackConfigured ? 'paystack' : 'mpesa_stk');
    setMpesaPhone(subscription?.mpesaPhone || settings.phone || '');
    setMpesaCode('');
    setStkCheckoutId(null);
    setStkMessage(null);
    setCheckoutError(null);
    setPaystackSession(null);
  };

  const handleCopyOwnerMpesa = async () => {
    await navigator.clipboard.writeText('0713289710');
    setCopiedMpesa(true);
    window.setTimeout(() => setCopiedMpesa(false), 2000);
    onNotify('M-Pesa billing number copied.', 'success');
  };

  const handleInitiateStk = async () => {
    if (!checkoutPlan || !isAdmin || isOffline) return;
    setStkSending(true);
    setCheckoutError(null);
    setStkMessage(null);
    try {
      const res = await initiateSubscriptionMpesaStkApi({
        tenantId: activeTenantId,
        plan: checkoutPlan,
        billingCycle: selectedCycle,
        phone: mpesaPhone,
      });
      if (res.mode === 'daraja_stk' && res.checkoutRequestId) {
        setStkCheckoutId(res.checkoutRequestId);
        setStkMessage(res.message);
      } else {
        setPayChannel('mpesa_manual');
        setStkMessage(res.message);
      }
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : 'Unable to send M-Pesa STK Push.');
    } finally {
      setStkSending(false);
    }
  };

  const handleVerifyStkNow = async () => {
    if (!stkCheckoutId || isOffline) return;
    setStkVerifying(true);
    setCheckoutError(null);
    try {
      const res = await verifySubscriptionMpesaStkApi({
        tenantId: activeTenantId,
        checkoutRequestId: stkCheckoutId,
      });
      if (res.verified && res.tenant && res.payment) {
        onSnapshotUpdated(res as TenantBillingSnapshot);
        await mirrorVerifiedInvoiceToFirestore(res.payment);
        onNotify(
          `Payment verified. ${getPlanSpec(res.tenant.plan).name} active until ${res.tenant.expiryDate}.`,
          'success'
        );
        setStkCheckoutId(null);
        setCheckoutPlan(null);
      } else {
        setStkMessage(res.resultDesc || 'Still awaiting M-Pesa confirmation on phone.');
      }
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : 'Verification check failed.');
    } finally {
      setStkVerifying(false);
    }
  };

  const handleSubmitManualMpesa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkoutPlan || !isAdmin || isOffline) return;
    setManualSubmitting(true);
    setCheckoutError(null);
    try {
      const res = await submitManualMpesaReferenceApi({
        tenantId: activeTenantId,
        plan: checkoutPlan,
        billingCycle: selectedCycle,
        paymentReference: mpesaCode.trim().toUpperCase(),
        phone: mpesaPhone.trim() || OWNER_BILLING_MPESA,
        billingEmail: billingEmail.trim() || staff.email,
      });
      onSnapshotUpdated(res);
      await mirrorVerifiedInvoiceToFirestore(res.payment);
      void logAuditEvent({
        action: 'subscription_manual_ref_submitted',
        category: 'billing',
        summary: `Submitted M-Pesa receipt ${res.payment.paymentReference} for ${PLAN_CATALOG[checkoutPlan].name} (${CYCLE_LABELS[selectedCycle]}, pending verification)`,
        entityId: res.payment.invoiceNumber,
        staff,
      });
      onNotify(res.message, 'info');
      setCheckoutPlan(null);
      setMpesaCode('');
      setActiveTab('invoices');
    } catch (err) {
      setCheckoutError(
        err instanceof Error ? err.message : 'Could not submit M-Pesa reference.'
      );
    } finally {
      setManualSubmitting(false);
    }
  };

  const handleInitPaystack = async () => {
    if (!checkoutPlan || !isAdmin || isOffline) return;
    setPaystackLoading(true);
    setCheckoutError(null);
    try {
      const res = await initializeSubscriptionPaystackApi({
        tenantId: activeTenantId,
        email: billingEmail.trim() || staff.email,
        plan: checkoutPlan,
        billingCycle: selectedCycle,
        callbackUrl: window.location.origin,
      });
      setPaystackSession({
        authorizationUrl: res.authorizationUrl,
        reference: res.reference,
      });
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : 'Could not initialize Paystack.');
    } finally {
      setPaystackLoading(false);
    }
  };

  const handleDowngradeToStandard = async () => {
    if (!isAdmin || isOffline) return;
    setDowngrading(true);
    try {
      const snap = await downgradeSubscriptionApi(activeTenantId);
      onSnapshotUpdated(snap);
      void logAuditEvent({
        action: 'subscription_downgraded',
        category: 'billing',
        summary: `Downgraded subscription to Standard Plan (${formatKES(activePricing.standardMonthlyKes)}/mo)`,
        staff,
      });
      setConfirmDowngradeOpen(false);
      onNotify(
        `Plan switched to Standard Plan (${formatKES(activePricing.standardMonthlyKes)}/month).`,
        'info'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Downgrade failed.', 'error');
    } finally {
      setDowngrading(false);
    }
  };

  const handleSendSupportTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canUsePrioritySupport || isOffline) return;
    setSupportSending(true);
    try {
      const res = await submitPrioritySupportTicketApi({
        tenantId: activeTenantId,
        subject: supportSubject.trim(),
        message: supportMessage.trim(),
        priority: supportPriority,
      });
      setSupportSubject('');
      setSupportMessage('');
      onNotify(`Priority support ticket logged (#${res.ticket.id}).`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to log support ticket.', 'error');
    } finally {
      setSupportSending(false);
    }
  };

  const handleExportInvoicesCsv = () => {
    const totalPaid = filteredInvoices
      .filter((r) => r.status === 'paid')
      .reduce((sum, i) => sum + i.amountKes, 0);
    downloadExcelCsv({
      filename: `insight-pos-subscription-invoices-${new Date().toISOString().slice(0, 10)}.csv`,
      reportTitle: 'INSIGHT POS SUBSCRIPTION INVOICES',
      pharmacyName: settings.pharmacyName,
      branchName: settings.branchName,
      filterLabel: `Status: ${invoiceStatusFilter}`,
      summaryRows: [
        ['Records Exported', filteredInvoices.length],
        ['Verified Paid Total (KES)', totalPaid.toFixed(2)],
      ],
      headers: [
        'Invoice #',
        'Plan',
        'Billing Cycle',
        'Amount (KES)',
        'Method',
        'Reference',
        'Billing Email',
        'Period',
        'Status',
        'Date',
      ],
      rows: filteredInvoices.map((i) => [
        i.invoiceNumber,
        PLAN_CATALOG[i.plan].name,
        CYCLE_LABELS[i.billingCycle],
        i.amountKes.toFixed(2),
        i.method,
        i.reference,
        i.billingEmail,
        i.periodLabel,
        i.status.toUpperCase(),
        i.createdAt,
      ]),
      totalsRow: ['TOTAL PAID', '', '', totalPaid.toFixed(2), '', '', '', '', '', ''],
    });
  };

  // Super Admin actions
  const handleSavePlatformPricing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin || isOffline) return;

    const priceFields: Array<{ key: keyof typeof adminPricingText; label: string }> = [
      { key: 'standardMonthlyKes', label: 'Standard Monthly' },
      { key: 'standardAnnualKes', label: 'Standard Annual' },
      { key: 'premiumMonthlyKes', label: 'Premium Monthly' },
      { key: 'premiumAnnualKes', label: 'Premium Annual' },
      ...(adminPricingDraft.multiYearEnabled
        ? ([
            { key: 'standard3yKes', label: 'Standard 3Y' },
            { key: 'standard4yKes', label: 'Standard 4Y' },
            { key: 'standard5yKes', label: 'Standard 5Y' },
            { key: 'premium3yKes', label: 'Premium 3Y' },
            { key: 'premium4yKes', label: 'Premium 4Y' },
            { key: 'premium5yKes', label: 'Premium 5Y' },
          ] as Array<{ key: keyof typeof adminPricingText; label: string }>)
        : []),
    ];

    const parsedPayload: PlatformPricingConfig = { ...adminPricingDraft };
    for (const { key, label } of priceFields) {
      const raw = adminPricingText[key].trim();
      const num = Math.round(Number(raw));
      if (!raw || !Number.isFinite(num) || num < 100 || num > 500000) {
        onNotify(`${label} price must be between KSh 100 and KSh 500,000.`, 'error');
        return;
      }
      parsedPayload[key] = num;
    }

    const graceRaw = adminPricingText.gracePeriodDays.trim();
    const graceNum = graceRaw === '' ? 0 : Math.floor(Number(graceRaw));
    if (!Number.isFinite(graceNum) || graceNum < 0 || graceNum > 90) {
      onNotify('Grace Period must be between 0 and 90 days.', 'error');
      return;
    }
    parsedPayload.gracePeriodDays = graceNum;

    setSavingPricing(true);
    try {
      const res = await adminUpdatePlatformPricingApi(parsedPayload);
      setAdminOverview(res.overview);
      syncPricingDraft(res.pricingConfig);
      onPricingUpdatedRef.current?.(res.pricingConfig);
      try {
        await setDoc(doc(db, 'platformConfig', 'pricing'), {
          ...res.pricingConfig,
          updatedByEmail: staff.email,
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Backend pricing ledger remains authoritative
      }
      onNotify('Global platform pricing & grace period saved.', 'success');
      void refreshEntitlements();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to save platform pricing.', 'error');
    } finally {
      setSavingPricing(false);
    }
  };

  const handleManageTenantSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!managedTenant || !isSuperAdmin || isOffline) return;
    setManagingTenant(true);
    try {
      const parsedDays = Math.max(1, Math.min(3650, Math.floor(Number(manageCustomDays) || 30)));
      const res = await adminManageTenantSubscriptionApi(managedTenant.tenantId, {
        operation: manageOp,
        plan: managePlan,
        billingCycle: manageCycle,
        customDays:
          manageOp === 'extend_days' || manageOp === 'grant_online' || manageOp === 'extend_online'
            ? parsedDays
            : undefined,
        notes: manageNotes.trim() || undefined,
      });
      if ((manageOp === 'suspend' || manageOp === 'unsuspend') && managedTenant.tenantId.startsWith('biz_')) {
        const bizDocId = managedTenant.tenantId.slice(4);
        try {
          await updateDoc(doc(db, 'businesses', bizDocId), {
            status: manageOp === 'suspend' ? 'suspended' : 'active',
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Non-blocking Firestore business status mirror
        }
      }
      if (
        (manageOp === 'grant_online' ||
          manageOp === 'extend_online' ||
          manageOp === 'grant_online_lifetime' ||
          manageOp === 'revoke_online') &&
        managedTenant.tenantId.startsWith('biz_')
      ) {
        const bizDocId = managedTenant.tenantId.slice(4);
        try {
          await setDoc(
            scopedDoc(db, 'onlineSubscriptions', 'current', bizDocId),
            {
              businessId: bizDocId,
              businessName: res.tenant.pharmacyName,
              monthlyPriceKes: res.tenant.insightOnlineLifetime ? 0 : 3000,
              status:
                manageOp === 'revoke_online'
                  ? 'suspended'
                  : 'active',
              expiryDate: res.tenant.insightOnlineExpiryDate || undefined,
              lastPaymentRef:
                manageOp === 'grant_online_lifetime'
                  ? 'LIFETIME-ADMIN-GRANT'
                  : manageOp === 'revoke_online'
                  ? 'ADMIN-REVOKED'
                  : 'ADMIN-GRANT',
              updatedAtIso: new Date().toISOString(),
              updatedByUid: staff.uid,
            },
            { merge: true }
          );
        } catch {
          // Non-blocking Firestore Insight Online subscription mirror
        }
      }
      setAdminOverview(res.overview);
      setManagedTenant(null);
      setManageNotes('');
      setManageCustomDays('30');
      const summaryStatus = res.tenant.suspended
        ? 'SUSPENDED'
        : res.tenant.isLifetime || isLifetimeExpiry(res.tenant.expiryDate)
        ? 'LIFETIME'
        : `expires ${res.tenant.expiryDate}`;
      onNotify(
        `Updated ${res.tenant.pharmacyName} (${PLAN_CATALOG[res.tenant.plan].name}, ${summaryStatus}).`,
        'success'
      );
      void refreshEntitlements();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Tenant update failed.', 'error');
    } finally {
      setManagingTenant(false);
    }
  };

  const handleRegisterTenantSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin || isOffline) return;
    setRegisteringTenant(true);
    try {
      const res = await adminRegisterPharmacyTenantApi({
        pharmacyName: regPharmacyName.trim(),
        industryId: regIndustryId,
        ownerName: regOwnerName.trim(),
        ownerEmail: regOwnerEmail.trim().toLowerCase(),
        phone: regPhone.trim() || undefined,
        plan: regPlan,
        billingCycle: regCycle,
      });
      setAdminOverview(res.overview);
      setRegisterModalOpen(false);
      setRegPharmacyName('');
      setRegOwnerName('');
      setRegOwnerEmail('');
      setRegPhone('');
      onNotify(
        `Registered ${res.tenant.pharmacyName} on ${PLAN_CATALOG[res.tenant.plan].name} (${CYCLE_LABELS[regCycle]}).`,
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not register business.', 'error');
    } finally {
      setRegisteringTenant(false);
    }
  };

  const handleApprovePendingPayment = async (paymentId: string) => {
    if (!isSuperAdmin || isOffline) return;
    setResolvingPaymentId(paymentId);
    try {
      const res = await adminResolveBillingPaymentApi(paymentId, { resolution: 'approve' });
      setAdminOverview(res.overview);
      onNotify(`Payment ${res.payment.paymentReference} approved & subscription cycle activated.`, 'success');
      void refreshEntitlements();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Approval failed.', 'error');
    } finally {
      setResolvingPaymentId(null);
    }
  };

  const handleRejectPendingPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectingPaymentId || !isSuperAdmin || isOffline) return;
    setResolvingPaymentId(rejectingPaymentId);
    try {
      const res = await adminResolveBillingPaymentApi(rejectingPaymentId, {
        resolution: 'reject',
        reason: rejectReason.trim() || 'M-Pesa reference could not be verified.',
      });
      setAdminOverview(res.overview);
      setRejectingPaymentId(null);
      setRejectReason('');
      onNotify(`Payment ${res.payment.paymentReference} marked rejected.`, 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Rejection failed.', 'error');
    } finally {
      setResolvingPaymentId(null);
    }
  };

  const filteredAdminTenants = useMemo(() => {
    if (!adminOverview) return [];
    const q = tenantSearch.trim().toLowerCase();
    return adminOverview.tenants.filter((t) => {
      if (tenantFilter === 'suspended' && !t.suspended) return false;
      if (tenantFilter !== 'all' && tenantFilter !== 'suspended' && t.status !== tenantFilter) return false;
      if (!q) return true;
      return (
        t.pharmacyName.toLowerCase().includes(q) ||
        t.ownerEmail.toLowerCase().includes(q) ||
        t.ownerName.toLowerCase().includes(q) ||
        t.tenantId.toLowerCase().includes(q) ||
        String(t.industryId || '').toLowerCase().includes(q)
      );
    });
  }, [adminOverview, tenantSearch, tenantFilter]);

  const availableCycles: BillingCycleId[] = activePricing.multiYearEnabled
    ? ['monthly', 'annual', '3y', '4y', '5y']
    : ['monthly', 'annual'];

  return (
    <div className="space-y-6">
      {/* Header & Workspace Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#102A43] dark:text-white tracking-tight">
            Subscription &amp; Billing
          </h1>
          <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1">
            {activeIndustry.productIdentity} · Standard ({formatKES(activePricing.standardMonthlyKes)}/mo or {formatKES(activePricing.standardAnnualKes)}/yr) · Premium ({formatKES(activePricing.premiumMonthlyKes)}/mo or {formatKES(activePricing.premiumAnnualKes)}/yr)
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-xl">
          <button
            type="button"
            onClick={() => setActiveTab('plans')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'plans'
                ? 'bg-[#1565C0] text-white'
                : 'text-[#64748B] dark:text-slate-400 hover:text-[#102A43] dark:hover:text-white'
            }`}
          >
            Subscription &amp; Plans
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('invoices')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'invoices'
                ? 'bg-[#1565C0] text-white'
                : 'text-[#64748B] dark:text-slate-400 hover:text-[#102A43] dark:hover:text-white'
            }`}
          >
            Invoices &amp; History ({mergedInvoices.length})
          </button>
          {isSuperAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('super_admin')}
              className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'super_admin'
                  ? 'bg-[#102A43] dark:bg-[#1565C0] text-white'
                  : 'text-[#64748B] dark:text-slate-400 hover:text-[#102A43] dark:hover:text-white'
              }`}
            >
              Super Admin Console
            </button>
          )}
        </div>
      </div>

      {/* TAB 1: SUBSCRIPTION OVERVIEW, MULTI-CYCLE PRICING & PRIORITY SUPPORT */}
      {activeTab === 'plans' && (
        <div className="space-y-6">
          {/* Current Subscription Status Card */}
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-4">
                <div className="w-12 h-12 rounded-xl bg-[#EFF6FF] dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 flex items-center justify-center text-[#1565C0] dark:text-blue-400 shrink-0">
                  <ShieldCheck className="w-6 h-6" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h2 className="text-lg font-bold text-[#102A43] dark:text-white">
                      {settings.pharmacyName} · {currentSpec.name}
                    </h2>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 text-[11px] font-semibold border rounded-md ${statusMeta.cls}`}
                    >
                      <statusMeta.Icon className="w-3.5 h-3.5" />
                      {billingSnapshot?.tenant.isLifetime || isLifetimeOwnerEmail(subscription?.billingEmail || staff.email)
                        ? 'Lifetime Access'
                        : statusMeta.label}
                    </span>
                    {(billingSnapshot?.tenant.lastPaymentRef === DEFAULT_FREE_TRIAL_REF ||
                      subscription?.lastPaymentRef === DEFAULT_FREE_TRIAL_REF) &&
                      currentStatus !== 'expired' && (
                        <span className="inline-flex items-center px-2 py-0.5 text-[11px] font-bold rounded-md bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300">
                          8-Day Free Trial
                        </span>
                      )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#64748B] dark:text-slate-400">
                    <span className="font-mono-num font-bold text-[#102A43] dark:text-slate-200">
                      {formatKES(currentCyclePriceKes)} / {currentCycle === 'monthly' ? 'month' : currentCycle === 'annual' ? 'year' : currentCycle}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{CYCLE_LABELS[currentCycle]}</span>
                    <span aria-hidden="true">·</span>
                    <span>{activeIndustry.productIdentity}</span>
                    <span aria-hidden="true">·</span>
                    <span>{subscription?.billingEmail || staff.email}</span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyOwnerMpesa}
                  className="inline-flex items-center gap-2 px-3 py-2 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 rounded-xl text-xs font-semibold text-emerald-800 dark:text-emerald-300 cursor-pointer"
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span className="font-mono-num">Billing M-Pesa: {OWNER_BILLING_MPESA}</span>
                  {copiedMpesa ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
                {isAdmin && !isOffline && (
                  <button
                    type="button"
                    onClick={() => openCheckoutModal(currentPlanId)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    {currentStatus === 'expired' ? 'Renew Subscription' : `Renew (+${getCycleDurationDays(selectedCycle)}d)`}
                  </button>
                )}
              </div>
            </div>

            {/* Billing Dates & Days Remaining Bar */}
            <div className="mt-6 pt-5 border-t border-[#E5EAF0] dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
              <div>
                <div className="text-[#64748B] dark:text-slate-400">Cycle Start Date</div>
                <div className="mt-1 font-mono-num font-bold text-[#102A43] dark:text-slate-100">
                  {startDate}
                </div>
              </div>
              <div>
                <div className="text-[#64748B] dark:text-slate-400">Expiry / Next Renewal</div>
                <div className="mt-1 font-mono-num font-bold text-[#102A43] dark:text-slate-100">
                  {expiryDate}
                </div>
              </div>
              <div>
                <div className="text-[#64748B] dark:text-slate-400">Last Payment Reference</div>
                <div className="mt-1 font-mono-num font-semibold text-[#102A43] dark:text-slate-100 truncate">
                  {subscription?.lastPaymentRef || billingSnapshot?.tenant.lastPaymentRef || '—'}
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between text-[#64748B] dark:text-slate-400">
                  <span>Cycle Remaining</span>
                  <span className="font-mono-num font-bold text-[#102A43] dark:text-slate-100">
                    {isSuspended ? 'Suspended' : daysRemaining < 0 ? 'Expired' : `${daysRemaining} day(s)`}
                  </span>
                </div>
                <div className="mt-2 h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      isSuspended || daysRemaining < 0
                        ? 'bg-[#E5484D]'
                        : daysRemaining <= 7
                        ? 'bg-[#F5A623]'
                        : 'bg-[#16A36A]'
                    }`}
                    style={{ width: `${isSuspended || daysRemaining < 0 ? 100 : progressPct}%` }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Billing Cycle Selector */}
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-xs font-bold text-[#102A43] dark:text-white">
                Choose Billing Cycle
              </div>
              <div className="text-[11px] text-[#64748B] dark:text-slate-400 mt-0.5">
                Save up to{' '}
                <span className="font-mono-num font-semibold text-[#16A36A]">
                  {formatKES(activePricing.premiumMonthlyKes * 12 - activePricing.premiumAnnualKes)}/yr
                </span>{' '}
                when paying annually on Premium.
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 p-1 bg-[#F4F7FB] dark:bg-slate-800 rounded-xl">
              {availableCycles.map((cyc) => {
                const active = selectedCycle === cyc;
                const shortLabel =
                  cyc === 'monthly'
                    ? 'Monthly'
                    : cyc === 'annual'
                    ? 'Annual · Best Value'
                    : cyc === '3y'
                    ? '3 Years'
                    : cyc === '4y'
                    ? '4 Years'
                    : '5 Years';
                return (
                  <button
                    key={cyc}
                    type="button"
                    onClick={() => setSelectedCycle(cyc)}
                    className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-[#1565C0] text-white'
                        : 'text-[#64748B] dark:text-slate-300 hover:text-[#102A43] dark:hover:text-white'
                    }`}
                  >
                    {shortLabel}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Two Universal Pricing Cards: Standard & Premium */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {(['standard', 'premium'] as const).map((planId) => {
              const plan = PLAN_CATALOG[planId];
              const isCurrent = currentPlanId === planId;
              const isPro = planId === 'premium';
              const cyclePrice = getPlanCyclePriceKes(planId, selectedCycle, activePricing);
              const monthlyRate = getPlanCyclePriceKes(planId, 'monthly', activePricing);
              const annualSavings =
                selectedCycle === 'annual'
                  ? Math.max(0, monthlyRate * 12 - cyclePrice)
                  : 0;

              return (
                <div
                  key={plan.id}
                  className={`rounded-2xl p-6 border flex flex-col justify-between bg-white dark:bg-slate-900 ${
                    isPro
                      ? 'border-[#1565C0] dark:border-blue-600'
                      : 'border-[#E5EAF0] dark:border-slate-800'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400">
                          {isPro ? 'Recommended for Multi-Branch Growth' : 'For Single-Branch Businesses'}
                        </div>
                        <h3 className="text-xl font-bold text-[#102A43] dark:text-white mt-0.5">
                          {plan.name}
                        </h3>
                      </div>
                      {isCurrent && (
                        <span className="text-xs font-bold text-[#16A36A] dark:text-emerald-400">
                          Current Plan
                        </span>
                      )}
                    </div>

                    <p className="text-xs text-[#64748B] dark:text-slate-400 mt-2 leading-relaxed">
                      {plan.tagline}
                    </p>

                    <div className="mt-4 flex flex-wrap items-baseline justify-between gap-2 pb-4 border-b border-[#E5EAF0] dark:border-slate-800">
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono-num text-3xl font-bold text-[#1565C0] dark:text-blue-400">
                          {formatKES(cyclePrice)}
                        </span>
                        <span className="text-xs font-medium text-[#64748B] dark:text-slate-400">
                          / {CYCLE_LABELS[selectedCycle]}
                        </span>
                      </div>
                      {annualSavings > 0 && (
                        <span className="font-mono-num text-[11px] font-bold text-[#16A36A] dark:text-emerald-400">
                          Save {formatKES(annualSavings)} vs monthly
                        </span>
                      )}
                    </div>

                    <ul className="mt-5 space-y-2.5 text-xs text-[#102A43] dark:text-slate-200">
                      {plan.features.map((feat) => (
                        <li key={feat} className="flex items-start gap-2.5">
                          <CheckCircle2 className="w-4 h-4 text-[#16A36A] shrink-0 mt-0.5" />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="mt-6 pt-5 border-t border-[#E5EAF0] dark:border-slate-800 flex flex-wrap gap-2.5">
                    {isCurrent ? (
                      <button
                        type="button"
                        disabled={!isAdmin || isOffline}
                        onClick={() => openCheckoutModal(planId)}
                        className="flex-1 py-2.5 px-4 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer"
                      >
                        {isOffline
                          ? 'Unavailable Offline'
                          : !isAdmin
                          ? 'Admin Required'
                          : currentStatus === 'expired'
                          ? `Renew ${plan.shortName} (${formatKES(cyclePrice)})`
                          : `Extend +${getCycleDurationDays(selectedCycle)}d (${formatKES(cyclePrice)})`}
                      </button>
                    ) : isPro ? (
                      <button
                        type="button"
                        disabled={!isAdmin || isOffline}
                        onClick={() => openCheckoutModal('premium')}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 px-4 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer"
                      >
                        <ArrowUpRight className="w-4 h-4" />
                        {isOffline
                          ? 'Unavailable Offline'
                          : !isAdmin
                          ? 'Admin Required'
                          : `Upgrade to Premium (${formatKES(cyclePrice)})`}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={!isAdmin || isOffline}
                        onClick={() => setConfirmDowngradeOpen(true)}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 px-4 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 text-[#102A43] dark:text-slate-100 border border-[#E5EAF0] dark:border-slate-700 text-xs font-semibold rounded-xl transition-colors cursor-pointer"
                      >
                        <ArrowDownRight className="w-4 h-4" />
                        {isOffline
                          ? 'Unavailable Offline'
                          : !isAdmin
                          ? 'Admin Required'
                          : `Downgrade to Standard (${formatKES(monthlyRate)}/mo)`}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Plan Feature Comparison Table */}
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-[#102A43] dark:text-white">
                  Plan Capability Comparison
                </h3>
                <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
                  Every listed capability is live in Insight POS and enforced server-side.
                </p>
              </div>
              <span className="text-xs font-mono-num text-[#64748B] dark:text-slate-400">
                {CYCLE_LABELS[selectedCycle]}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#F4F7FB] dark:bg-slate-950 border-b border-[#E5EAF0] dark:border-slate-800 text-[#64748B] dark:text-slate-400 font-semibold">
                    <th className="py-3 px-5">Feature / Module</th>
                    <th className="py-3 px-4 text-center font-mono-num">
                      Standard ({formatKES(getPlanCyclePriceKes('standard', selectedCycle, activePricing))})
                    </th>
                    <th className="py-3 px-4 text-center font-mono-num text-[#1565C0] dark:text-blue-400">
                      Premium ({formatKES(getPlanCyclePriceKes('premium', selectedCycle, activePricing))})
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                  {PLAN_COMPARISON_MATRIX.map((row) => (
                    <tr key={row.label} className="hover:bg-[#F4F7FB]/50 dark:hover:bg-slate-800/40">
                      <td className="py-3 px-5 font-medium text-[#102A43] dark:text-slate-200">
                        {row.label}
                      </td>
                      <td className="py-3 px-4 text-center">
                        {row.standardIncluded ? (
                          <CheckCircle2 className="w-4 h-4 text-[#16A36A] inline" />
                        ) : (
                          <span className="text-[#64748B] dark:text-slate-500">—</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-center">
                        {row.premiumIncluded ? (
                          <CheckCircle2 className="w-4 h-4 text-[#1565C0] dark:text-blue-400 inline" />
                        ) : (
                          <span className="text-[#64748B] dark:text-slate-500">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Priority Support Section (Premium Plan Feature) */}
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-6">
            <div className="flex items-center justify-between gap-4 mb-4">
              <div className="flex items-center gap-2.5">
                <Headphones className="w-5 h-5 text-[#1565C0] dark:text-blue-400" />
                <div>
                  <h3 className="text-sm font-bold text-[#102A43] dark:text-white">
                    Priority Business Support
                  </h3>
                  <p className="text-xs text-[#64748B] dark:text-slate-400">
                    Direct ticket escalation for Premium Plan subscribers.
                  </p>
                </div>
              </div>
              <span className="text-xs font-mono-num text-[#64748B] dark:text-slate-400">
                Desk: {OWNER_BILLING_MPESA}
              </span>
            </div>

            {!canUsePrioritySupport ? (
              <PlanUpgradeGate
                mode={currentStatus === 'expired' ? 'expired' : 'upgrade'}
                featureKey="priority_support"
                compact
                onOpenBilling={() => openCheckoutModal('premium')}
              />
            ) : (
              <form onSubmit={handleSendSupportTicket} className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
                <input
                  type="text"
                  required
                  value={supportSubject}
                  onChange={(e) => setSupportSubject(e.target.value)}
                  placeholder="Subject (e.g. M-Pesa Till reconciliation or printer setup)"
                  className="md:col-span-2 px-3 py-2.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
                />
                <select
                  value={supportPriority}
                  onChange={(e) => setSupportPriority(e.target.value as 'normal' | 'urgent')}
                  className="px-3 py-2.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
                >
                  <option value="urgent">Urgent Counter Issue</option>
                  <option value="normal">Standard Priority</option>
                </select>
                <button
                  type="submit"
                  disabled={supportSending || isOffline}
                  className="px-4 py-2.5 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white font-semibold rounded-xl cursor-pointer"
                >
                  {supportSending ? 'Sending…' : 'Submit Priority Ticket'}
                </button>
                <textarea
                  required
                  rows={2}
                  value={supportMessage}
                  onChange={(e) => setSupportMessage(e.target.value)}
                  placeholder="Describe the issue or request for our support team…"
                  className="md:col-span-4 px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
                />
              </form>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: INVOICES & PAYMENT HISTORY */}
      {activeTab === 'invoices' && (
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <FileText className="w-4 h-4 text-[#1565C0] dark:text-blue-400" />
              <h3 className="text-sm font-bold text-[#102A43] dark:text-white">
                Subscription Invoices &amp; Payment History
              </h3>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={invoiceSearch}
                  onChange={(e) => setInvoiceSearch(e.target.value)}
                  placeholder="Search invoice # or ref…"
                  className="pl-8 pr-3 py-1.5 text-xs bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-white"
                />
              </div>
              <select
                value={invoiceStatusFilter}
                onChange={(e) =>
                  setInvoiceStatusFilter(e.target.value as 'all' | DisplayInvoiceRow['status'])
                }
                className="px-2.5 py-1.5 text-xs bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-white"
              >
                <option value="all">All Statuses</option>
                <option value="paid">Paid</option>
                <option value="pending_verification">Pending Verification</option>
                <option value="failed">Failed</option>
                <option value="rejected">Rejected</option>
              </select>
              {filteredInvoices.length > 0 && (
                <button
                  type="button"
                  onClick={handleExportInvoicesCsv}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#102A43] dark:text-slate-200 border border-[#E5EAF0] dark:border-slate-700 rounded-lg hover:bg-[#F4F7FB] dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  CSV
                </button>
              )}
            </div>
          </div>

          {filteredInvoices.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-xs text-[#64748B] dark:text-slate-400">
                No subscription invoices match the current filter.
              </p>
              {isAdmin && !isOffline && (
                <button
                  type="button"
                  onClick={() => openCheckoutModal(currentPlanId)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-semibold rounded-xl cursor-pointer"
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  Make Monthly Payment
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-semibold text-[#64748B] dark:text-slate-400">
                    <th className="py-3 px-4">Invoice #</th>
                    <th className="py-3 px-4">Plan &amp; Period</th>
                    <th className="py-3 px-4">Method &amp; Ref</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Amount</th>
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                  {filteredInvoices.map((inv) => {
                    const st = getStatusDisplay(inv.status);
                    return (
                      <tr key={inv.id} className="hover:bg-[#F4F7FB]/50 dark:hover:bg-slate-800/40">
                        <td className="py-3 px-4 font-mono-num font-bold text-[#1565C0] dark:text-blue-400">
                          {inv.invoiceNumber}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-[#102A43] dark:text-white">
                            {PLAN_CATALOG[inv.plan].name}
                          </div>
                          <div className="text-[11px] text-[#64748B] dark:text-slate-400 font-mono-num">
                            {inv.periodLabel}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-[#102A43] dark:text-slate-200">
                            {inv.method}
                          </div>
                          <div className="text-[11px] font-mono-num text-[#64748B] dark:text-slate-400">
                            {inv.reference}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold border rounded-md ${st.cls}`}
                          >
                            <st.Icon className="w-3 h-3" />
                            {st.label}
                          </span>
                          {inv.failureReason && (
                            <div className="text-[11px] text-[#E5484D] mt-1 max-w-xs">
                              {inv.failureReason}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-num font-bold text-[#102A43] dark:text-white">
                          {formatKES(inv.amountKes)}
                        </td>
                        <td className="py-3 px-4 font-mono-num text-[#64748B] dark:text-slate-400 whitespace-nowrap">
                          {inv.createdAt.slice(0, 16).replace('T', ' ')}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setPreviewInvoice(inv)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-[#102A43] dark:text-slate-200 border border-[#E5EAF0] dark:border-slate-700 rounded-lg hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <Printer className="w-3 h-3" />
                              Invoice
                            </button>
                            {(inv.status === 'failed' || inv.status === 'rejected') && isAdmin && !isOffline && (
                              <button
                                type="button"
                                onClick={() => openCheckoutModal(inv.plan)}
                                className="px-2.5 py-1 text-[11px] font-semibold bg-[#1565C0] text-white rounded-lg cursor-pointer"
                              >
                                Retry
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: SUPER ADMIN BILLING DASHBOARD (revivalthuranira@gmail.com ONLY) */}
      {activeTab === 'super_admin' && isSuperAdmin && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5">
            <div>
              <h2 className="text-base font-bold text-[#102A43] dark:text-white">
                Platform Revenue, Pricing &amp; Business Billing Console
              </h2>
              <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
                Signed in as Super Admin ({SUPER_ADMIN_EMAIL}) · Multi-industry subscription &amp; pricing control ({businesses.length} workspace(s) cached)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={adminLoading || isOffline}
                onClick={() => void loadSuperAdminOverview()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#102A43] dark:text-slate-200 border border-[#E5EAF0] dark:border-slate-700 rounded-xl hover:bg-[#F4F7FB] dark:hover:bg-slate-800 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${adminLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
              <button
                type="button"
                disabled={isOffline}
                onClick={() => {
                  setWipeConfirmText('');
                  setWipeModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#E5484D] hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear All Data
              </button>
              <button
                type="button"
                disabled={isOffline}
                onClick={() => setRegisterModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white text-xs font-semibold rounded-xl cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Register Business
              </button>
            </div>
          </div>

          {adminError && (
            <div className="p-4 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-xs text-red-800 dark:text-red-200">
              {adminError}
            </div>
          )}

          {adminOverview && (
            <>
              {/* Super Admin KPI Strip */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4">
                  <div className="flex items-center justify-between text-xs text-[#64748B] dark:text-slate-400">
                    <span>Total Businesses</span>
                    <Building2 className="w-4 h-4 text-[#1565C0]" />
                  </div>
                  <div className="mt-2 font-mono-num text-2xl font-bold text-[#102A43] dark:text-white">
                    {adminOverview.metrics.totalBusinesses}
                  </div>
                  <div className="mt-1 text-[11px] text-[#64748B] dark:text-slate-400 font-mono-num">
                    {adminOverview.metrics.activeSubscribers} active · {adminOverview.metrics.suspendedBusinesses} suspended · {adminOverview.metrics.expiredSubscriptions} expired
                  </div>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4">
                  <div className="flex items-center justify-between text-xs text-[#64748B] dark:text-slate-400">
                    <span>Recurring Revenue (MRR / ARR)</span>
                    <Sparkles className="w-4 h-4 text-[#16A36A]" />
                  </div>
                  <div className="mt-2 font-mono-num text-2xl font-bold text-[#16A36A]">
                    {formatKES(adminOverview.metrics.monthlyRecurringRevenueKes)}
                  </div>
                  <div className="mt-1 text-[11px] text-[#64748B] dark:text-slate-400 font-mono-num">
                    ARR: {formatKES(adminOverview.metrics.annualRecurringValueKes)} · Total: {formatKES(adminOverview.metrics.totalCollectedKes)}
                  </div>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4">
                  <div className="flex items-center justify-between text-xs text-[#64748B] dark:text-slate-400">
                    <span>Plan Mix (Active)</span>
                    <Users className="w-4 h-4 text-[#1565C0]" />
                  </div>
                  <div className="mt-2 font-mono-num text-2xl font-bold text-[#102A43] dark:text-white">
                    {adminOverview.metrics.standardSubscribers} / {adminOverview.metrics.premiumSubscribers}
                  </div>
                  <div className="mt-1 text-[11px] text-[#64748B] dark:text-slate-400 font-mono-num">
                    Standard ({adminPricingDraft.standardMonthlyKes}) · Premium ({adminPricingDraft.premiumMonthlyKes})
                  </div>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4">
                  <div className="flex items-center justify-between text-xs text-[#64748B] dark:text-slate-400">
                    <span>Action Queue</span>
                    <AlertTriangle className="w-4 h-4 text-[#F5A623]" />
                  </div>
                  <div className="mt-2 font-mono-num text-2xl font-bold text-[#102A43] dark:text-white">
                    {adminOverview.metrics.pendingVerificationCount + adminOverview.metrics.failedPaymentsCount}
                  </div>
                  <div className="mt-1 text-[11px] text-[#64748B] dark:text-slate-400 font-mono-num">
                    {adminOverview.metrics.pendingVerificationCount} pending · {adminOverview.metrics.expiringSoonCount} expiring ≤7d
                  </div>
                </div>
              </div>

              {/* Super Admin Global Pricing, Multi-Year & Grace Period Configuration */}
              <form
                onSubmit={handleSavePlatformPricing}
                noValidate
                className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <Sliders className="w-4 h-4 text-[#1565C0]" />
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-bold text-[#102A43] dark:text-white">
                          Universal Platform Pricing &amp; Grace Period Control
                        </h3>
                        {pricingDirty && (
                          <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 px-2 py-0.5 rounded-md">
                            Unsaved changes
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[#64748B] dark:text-slate-400">
                        Update Standard and Premium cycle rates (KSh 100 – 500,000) across all businesses in real time.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {pricingDirty && (
                      <button
                        type="button"
                        onClick={() => syncPricingDraft(adminOverview.pricingConfig || activePricing)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#F4F7FB] hover:bg-[#E5EAF0] dark:bg-slate-800 dark:hover:bg-slate-700 text-[#475569] dark:text-slate-200 text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap"
                      >
                        Reset
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={savingPricing || isOffline}
                      className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {savingPricing ? 'Saving…' : 'Save Platform Pricing'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
                  <div>
                    <label
                      htmlFor="sa-std-monthly"
                      className="block font-semibold text-[#64748B] dark:text-slate-400 mb-1"
                    >
                      Standard Monthly
                    </label>
                    <input
                      id="sa-std-monthly"
                      type="text"
                      inputMode="numeric"
                      value={adminPricingText.standardMonthlyKes}
                      onChange={(e) => updatePricingNumberField('standardMonthlyKes', e.target.value)}
                      placeholder="e.g. 950"
                      className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none rounded-xl font-mono-num text-[#102A43] dark:text-white"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="sa-std-annual"
                      className="block font-semibold text-[#64748B] dark:text-slate-400 mb-1"
                    >
                      Standard Annual
                    </label>
                    <input
                      id="sa-std-annual"
                      type="text"
                      inputMode="numeric"
                      value={adminPricingText.standardAnnualKes}
                      onChange={(e) => updatePricingNumberField('standardAnnualKes', e.target.value)}
                      placeholder="e.g. 8000"
                      className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none rounded-xl font-mono-num text-[#102A43] dark:text-white"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="sa-prem-monthly"
                      className="block font-semibold text-[#64748B] dark:text-slate-400 mb-1"
                    >
                      Premium Monthly
                    </label>
                    <input
                      id="sa-prem-monthly"
                      type="text"
                      inputMode="numeric"
                      value={adminPricingText.premiumMonthlyKes}
                      onChange={(e) => updatePricingNumberField('premiumMonthlyKes', e.target.value)}
                      placeholder="e.g. 1350"
                      className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none rounded-xl font-mono-num text-[#102A43] dark:text-white"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="sa-prem-annual"
                      className="block font-semibold text-[#64748B] dark:text-slate-400 mb-1"
                    >
                      Premium Annual
                    </label>
                    <input
                      id="sa-prem-annual"
                      type="text"
                      inputMode="numeric"
                      value={adminPricingText.premiumAnnualKes}
                      onChange={(e) => updatePricingNumberField('premiumAnnualKes', e.target.value)}
                      placeholder="e.g. 10000"
                      className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none rounded-xl font-mono-num text-[#102A43] dark:text-white"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="sa-grace-days"
                      className="block font-semibold text-[#64748B] dark:text-slate-400 mb-1"
                    >
                      Grace Period (Days)
                    </label>
                    <input
                      id="sa-grace-days"
                      type="text"
                      inputMode="numeric"
                      value={adminPricingText.gracePeriodDays}
                      onChange={(e) => updatePricingNumberField('gracePeriodDays', e.target.value)}
                      placeholder="0 – 90"
                      className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none rounded-xl font-mono-num text-[#102A43] dark:text-white"
                    />
                  </div>
                  <div className="flex flex-col justify-end">
                    <label className="inline-flex items-center gap-2 px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl cursor-pointer">
                      <input
                        type="checkbox"
                        checked={adminPricingDraft.multiYearEnabled}
                        onChange={(e) => {
                          pricingDirtyRef.current = true;
                          setPricingDirty(true);
                          setAdminPricingDraft((p) => ({ ...p, multiYearEnabled: e.target.checked }));
                        }}
                      />
                      <span className="font-semibold text-[#102A43] dark:text-slate-200 whitespace-nowrap">
                        3–5 Yr Cycles
                      </span>
                    </label>
                  </div>
                </div>

                {adminPricingDraft.multiYearEnabled && (
                  <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 pt-3 border-t border-[#E5EAF0] dark:border-slate-800 text-xs">
                    <div>
                      <label htmlFor="sa-std-3y" className="block font-semibold text-[#64748B] dark:text-slate-400 mb-1">Std 3Y</label>
                      <input
                        id="sa-std-3y"
                        type="text"
                        inputMode="numeric"
                        value={adminPricingText.standard3yKes}
                        onChange={(e) => updatePricingNumberField('standard3yKes', e.target.value)}
                        className="w-full px-3 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none rounded-lg font-mono-num text-[#102A43] dark:text-white"
                      />
                    </div>
                    <div>
                      <label htmlFor="sa-std-4y" className="block font-semibold text-[#64748B] dark:text-slate-400 mb-1">Std 4Y</label>
                      <input
                        id="sa-std-4y"
                        type="text"
                        inputMode="numeric"
                        value={adminPricingText.standard4yKes}
                        onChange={(e) => updatePricingNumberField('standard4yKes', e.target.value)}
                        className="w-full px-3 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none rounded-lg font-mono-num text-[#102A43] dark:text-white"
                      />
                    </div>
                    <div>
                      <label htmlFor="sa-std-5y" className="block font-semibold text-[#64748B] dark:text-slate-400 mb-1">Std 5Y</label>
                      <input
                        id="sa-std-5y"
                        type="text"
                        inputMode="numeric"
                        value={adminPricingText.standard5yKes}
                        onChange={(e) => updatePricingNumberField('standard5yKes', e.target.value)}
                        className="w-full px-3 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none rounded-lg font-mono-num text-[#102A43] dark:text-white"
                      />
                    </div>
                    <div>
                      <label htmlFor="sa-prem-3y" className="block font-semibold text-[#64748B] dark:text-slate-400 mb-1">Prem 3Y</label>
                      <input
                        id="sa-prem-3y"
                        type="text"
                        inputMode="numeric"
                        value={adminPricingText.premium3yKes}
                        onChange={(e) => updatePricingNumberField('premium3yKes', e.target.value)}
                        className="w-full px-3 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none rounded-lg font-mono-num text-[#102A43] dark:text-white"
                      />
                    </div>
                    <div>
                      <label htmlFor="sa-prem-4y" className="block font-semibold text-[#64748B] dark:text-slate-400 mb-1">Prem 4Y</label>
                      <input
                        id="sa-prem-4y"
                        type="text"
                        inputMode="numeric"
                        value={adminPricingText.premium4yKes}
                        onChange={(e) => updatePricingNumberField('premium4yKes', e.target.value)}
                        className="w-full px-3 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none rounded-lg font-mono-num text-[#102A43] dark:text-white"
                      />
                    </div>
                    <div>
                      <label htmlFor="sa-prem-5y" className="block font-semibold text-[#64748B] dark:text-slate-400 mb-1">Prem 5Y</label>
                      <input
                        id="sa-prem-5y"
                        type="text"
                        inputMode="numeric"
                        value={adminPricingText.premium5yKes}
                        onChange={(e) => updatePricingNumberField('premium5yKes', e.target.value)}
                        className="w-full px-3 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 focus:border-[#1565C0] focus:ring-2 focus:ring-[#1565C0]/20 outline-none rounded-lg font-mono-num text-[#102A43] dark:text-white"
                      />
                    </div>
                  </div>
                )}
              </form>

              {/* MRR & Plan Growth Chart + Upcoming Renewals */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5">
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <h3 className="text-sm font-bold text-[#102A43] dark:text-white">
                        Subscription Growth &amp; Monthly Recurring Revenue
                      </h3>
                      <p className="text-xs text-[#64748B] dark:text-slate-400">
                        Active Standard vs Premium business subscriptions over the last 6 months
                      </p>
                    </div>
                  </div>
                  <div className="h-60 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={adminOverview.growthSeries}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#E5EAF0" vertical={false} />
                        <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#64748B' }} />
                        <YAxis tick={{ fontSize: 11, fill: '#64748B' }} allowDecimals={false} />
                        <Tooltip
                          formatter={(value, name) => [
                            name === 'mrrKes' ? formatKES(Number(value || 0)) : Number(value || 0),
                            name === 'standardCount'
                              ? 'Standard Plan'
                              : name === 'premiumCount'
                              ? 'Premium Plan'
                              : 'MRR',
                          ]}
                        />
                        <Bar dataKey="standardCount" name="Standard Plan" stackId="plans" fill="#64748B" radius={[0, 0, 0, 0]} />
                        <Bar dataKey="premiumCount" name="Premium Plan" stackId="plans" fill="var(--brand-primary)" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 flex flex-col">
                  <div className="flex items-center gap-2 mb-3">
                    <Calendar className="w-4 h-4 text-[#F5A623]" />
                    <h3 className="text-sm font-bold text-[#102A43] dark:text-white">
                      Upcoming Renewals (14 Days)
                    </h3>
                  </div>
                  {adminOverview.upcomingRenewals.length === 0 ? (
                    <p className="text-xs text-[#64748B] dark:text-slate-400 my-auto text-center py-8">
                      No renewals falling due in the next 14 days.
                    </p>
                  ) : (
                    <div className="divide-y divide-[#E5EAF0] dark:divide-slate-800 text-xs overflow-y-auto max-h-60">
                      {adminOverview.upcomingRenewals.map((t) => (
                        <div key={t.tenantId} className="py-2.5 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-semibold text-[#102A43] dark:text-white truncate">
                              {t.pharmacyName}
                            </div>
                            <div className="text-[11px] text-[#64748B] dark:text-slate-400 truncate">
                              {PLAN_CATALOG[t.plan].shortName} · {t.expiryDate}
                            </div>
                          </div>
                          <span className="font-mono-num font-bold text-[#B45309] dark:text-amber-300 shrink-0">
                            {t.daysRemaining === 0 ? 'Today' : `${t.daysRemaining}d`}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Pending Verification & Failed Payments Queue */}
              {adminOverview.failedOrPendingPayments.length > 0 && (
                <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden">
                  <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800">
                    <h3 className="text-sm font-bold text-[#102A43] dark:text-white">
                      Pending M-Pesa Verifications &amp; Failed Payments ({adminOverview.failedOrPendingPayments.length})
                    </h3>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-[#F4F7FB] dark:bg-slate-950 border-b border-[#E5EAF0] dark:border-slate-800 text-[11px] font-semibold text-[#64748B] dark:text-slate-400">
                          <th className="py-3 px-4">Business</th>
                          <th className="py-3 px-4">Plan &amp; Cycle</th>
                          <th className="py-3 px-4">Reference</th>
                          <th className="py-3 px-4">Status / Notes</th>
                          <th className="py-3 px-4 text-right">Resolution</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                        {adminOverview.failedOrPendingPayments.map((p) => {
                          const st = getStatusDisplay(p.status);
                          const cyc = normalizeBillingCycle(p.billingCycle);
                          return (
                            <tr key={p.id}>
                              <td className="py-3 px-4">
                                <div className="font-semibold text-[#102A43] dark:text-white">
                                  {p.pharmacyName}
                                </div>
                                <div className="text-[11px] text-[#64748B] dark:text-slate-400">
                                  {p.ownerEmail}
                                </div>
                              </td>
                              <td className="py-3 px-4 font-mono-num">
                                {PLAN_CATALOG[p.plan].shortName} ({cyc}) · {formatKES(p.amountKes)}
                              </td>
                              <td className="py-3 px-4 font-mono-num font-bold text-[#102A43] dark:text-white">
                                {p.paymentReference}
                              </td>
                              <td className="py-3 px-4">
                                <span
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold border rounded-md ${st.cls}`}
                                >
                                  <st.Icon className="w-3 h-3" />
                                  {st.label}
                                </span>
                                {p.failureReason && (
                                  <div className="text-[11px] text-[#E5484D] mt-1">{p.failureReason}</div>
                                )}
                              </td>
                              <td className="py-3 px-4 text-right">
                                {p.status === 'pending_verification' && (
                                  <div className="inline-flex items-center gap-2">
                                    <button
                                      type="button"
                                      disabled={resolvingPaymentId === p.id}
                                      onClick={() => void handleApprovePendingPayment(p.id)}
                                      className="px-3 py-1.5 bg-[#16A36A] hover:bg-[#128758] text-white font-semibold rounded-lg cursor-pointer"
                                    >
                                      Approve (+{getCycleDurationDays(cyc)}d)
                                    </button>
                                    <button
                                      type="button"
                                      disabled={resolvingPaymentId === p.id}
                                      onClick={() => {
                                        setRejectingPaymentId(p.id);
                                        setRejectReason('');
                                      }}
                                      className="px-3 py-1.5 bg-red-50 dark:bg-red-950/50 text-[#E5484D] border border-red-200 dark:border-red-800 font-semibold rounded-lg cursor-pointer"
                                    >
                                      Reject
                                    </button>
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Registered Business Tenants Table */}
              <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden">
                <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                  <h3 className="text-sm font-bold text-[#102A43] dark:text-white">
                    Registered Business Subscriptions ({filteredAdminTenants.length})
                  </h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={tenantSearch}
                        onChange={(e) => setTenantSearch(e.target.value)}
                        placeholder="Search business, industry or email…"
                        className="pl-8 pr-3 py-1.5 text-xs bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-white"
                      />
                    </div>
                    <select
                      value={tenantFilter}
                      onChange={(e) =>
                        setTenantFilter(
                          e.target.value as
                            | 'all'
                            | 'active'
                            | 'expiring_soon'
                            | 'expired'
                            | 'pending_payment'
                            | 'suspended'
                        )
                      }
                      className="px-2.5 py-1.5 text-xs bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-white"
                    >
                      <option value="all">All Businesses</option>
                      <option value="active">Active</option>
                      <option value="expiring_soon">Expiring Soon</option>
                      <option value="expired">Expired</option>
                      <option value="pending_payment">Pending Payment</option>
                      <option value="suspended">Suspended</option>
                    </select>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-[#F4F7FB] dark:bg-slate-950 border-b border-[#E5EAF0] dark:border-slate-800 text-[11px] font-semibold text-[#64748B] dark:text-slate-400">
                        <th className="py-3 px-4">Business &amp; Industry</th>
                        <th className="py-3 px-4">Plan &amp; Cycle</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4">Insight Online</th>
                        <th className="py-3 px-4">Start → Expiry</th>
                        <th className="py-3 px-4">Remaining</th>
                        <th className="py-3 px-4 text-right">Manage</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                      {filteredAdminTenants.map((t) => {
                        const isTenantLifetime =
                          Boolean(t.isLifetime) ||
                          isLifetimeOwnerEmail(t.ownerEmail) ||
                          isLifetimeExpiry(t.expiryDate);
                        const isOnlineLifetime =
                          Boolean(t.insightOnlineLifetime) ||
                          isLifetimeOwnerEmail(t.ownerEmail) ||
                          isLifetimeExpiry(t.insightOnlineExpiryDate);
                        const isFreeRetailTrial = t.lastPaymentRef === 'PROMO-FREE-2M-RETAIL';
                        const isFree8DayTrial = t.lastPaymentRef === DEFAULT_FREE_TRIAL_REF;
                        const st = getStatusDisplay(t.status, Boolean(t.suspended));
                        const tIndustry = resolveIndustryDefinition(t.industryId || 'pharmacy');
                        const tCycle = normalizeBillingCycle(t.billingCycle);
                        const tPrice = t.cyclePriceKes || getPlanCyclePriceKes(t.plan, tCycle, activePricing);
                        return (
                          <tr key={t.tenantId} className="hover:bg-[#F4F7FB]/50 dark:hover:bg-slate-800/40">
                            <td className="py-3 px-4">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-bold text-[#102A43] dark:text-white">
                                  {t.pharmacyName}
                                </span>
                                <span className="text-[10px] font-mono-num font-bold uppercase text-[#1565C0] dark:text-blue-400">
                                  {tIndustry.productIdentity}
                                </span>
                                {isFreeRetailTrial && (
                                  <span className="px-1.5 py-0.5 rounded bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300 text-[10px] font-bold">
                                    Free 2m Trial
                                  </span>
                                )}
                                {isFree8DayTrial && (
                                  <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300 text-[10px] font-bold">
                                    8d Free Trial
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-[#64748B] dark:text-slate-400">
                                {t.ownerName} · {t.ownerEmail}
                              </div>
                            </td>
                            <td className="py-3 px-4 font-mono-num font-semibold text-[#102A43] dark:text-slate-200">
                              {isTenantLifetime
                                ? 'Premium · Lifetime'
                                : `${PLAN_CATALOG[t.plan].shortName} · ${tCycle} · ${formatKES(tPrice)}`}
                            </td>
                            <td className="py-3 px-4">
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold border rounded-md ${st.cls}`}
                              >
                                <st.Icon className="w-3 h-3" />
                                {isTenantLifetime ? 'Lifetime' : st.label}
                              </span>
                            </td>
                            <td className="py-3 px-4">
                              {isOnlineLifetime ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 text-[11px] font-bold">
                                  Lifetime
                                </span>
                              ) : t.insightOnlineStatus === 'active' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300 text-[11px] font-semibold font-mono-num">
                                  Active · {t.insightOnlineExpiryDate || '—'}
                                </span>
                              ) : t.insightOnlineStatus === 'suspended' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 text-[11px] font-semibold">
                                  Suspended
                                </span>
                              ) : t.insightOnlineStatus === 'expired' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 text-[11px] font-semibold">
                                  Expired
                                </span>
                              ) : (
                                <span className="text-[11px] text-slate-400">Inactive</span>
                              )}
                            </td>
                            <td className="py-3 px-4 font-mono-num text-[#64748B] dark:text-slate-400">
                              {isTenantLifetime ? `${t.startDate} → Lifetime` : `${t.startDate} → ${t.expiryDate}`}
                            </td>
                            <td className="py-3 px-4 font-mono-num font-bold">
                              {t.suspended ? (
                                <span className="text-[#E5484D]">Suspended</span>
                              ) : isTenantLifetime ? (
                                <span className="text-emerald-700 dark:text-emerald-400">Lifetime</span>
                              ) : t.daysRemaining < 0 ? (
                                <span className="text-[#E5484D]">Expired</span>
                              ) : (
                                <span className="text-[#102A43] dark:text-white">{t.daysRemaining}d</span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-right">
                              <button
                                type="button"
                                onClick={() => {
                                  setManagedTenant(t);
                                  setManagePlan(t.plan);
                                  setManageCycle(tCycle);
                                  setManageCustomDays('30');
                                  setManageOp(
                                    t.suspended ? 'unsuspend' : t.status === 'expired' ? 'activate' : 'extend_days'
                                  );
                                  setManageNotes('');
                                }}
                                className="px-3 py-1.5 bg-[#1565C0] hover:bg-[#104E96] text-white font-semibold rounded-lg cursor-pointer"
                              >
                                Manage
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Super Admin Billing Audit Log */}
              <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden">
                <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800">
                  <h3 className="text-sm font-bold text-[#102A43] dark:text-white">
                    Billing &amp; Subscription Audit Log
                  </h3>
                </div>
                {adminOverview.auditLogs.length === 0 ? (
                  <div className="p-6 text-center text-xs text-[#64748B] dark:text-slate-400">
                    No billing audit actions recorded yet.
                  </div>
                ) : (
                  <div className="divide-y divide-[#E5EAF0] dark:divide-slate-800 max-h-72 overflow-y-auto text-xs">
                    {adminOverview.auditLogs.slice(0, 30).map((log) => (
                      <div key={log.id} className="px-6 py-3 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-semibold text-[#102A43] dark:text-white">
                            {log.pharmacyName}
                          </span>{' '}
                          <span className="text-[#64748B] dark:text-slate-400">— {log.details}</span>
                        </div>
                        <div className="text-[11px] font-mono-num text-[#64748B] dark:text-slate-400">
                          {log.actorEmail} · {log.createdAt.slice(0, 16).replace('T', ' ')}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* SUBSCRIPTION CHECKOUT MODAL (M-Pesa STK / Manual Verification / Paystack) */}
      {checkoutPlan && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-xl">
            <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-[#102A43] dark:text-white">
                  Plan Checkout
                </h3>
                <p className="text-xs text-[#64748B] dark:text-slate-400 font-mono-num">
                  {PLAN_CATALOG[checkoutPlan].name} · {CYCLE_LABELS[selectedCycle]} ·{' '}
                  {formatKES(getPlanCyclePriceKes(checkoutPlan, selectedCycle, activePricing))}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCheckoutPlan(null);
                  setStkCheckoutId(null);
                }}
                className="p-1.5 text-[#64748B] hover:text-[#102A43] dark:hover:text-white cursor-pointer"
                aria-label="Close checkout"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Cycle Switcher inside Checkout Modal */}
            <div className="px-6 pt-3 flex items-center gap-1.5 overflow-x-auto">
              {availableCycles.map((cyc) => (
                <button
                  key={cyc}
                  type="button"
                  onClick={() => setSelectedCycle(cyc)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap cursor-pointer ${
                    selectedCycle === cyc
                      ? 'bg-[#1565C0] text-white'
                      : 'bg-[#F4F7FB] dark:bg-slate-800 text-[#64748B] dark:text-slate-300'
                  }`}
                >
                  {cyc === 'monthly' ? 'Monthly' : cyc === 'annual' ? 'Annual' : cyc.toUpperCase()} ·{' '}
                  {formatKES(getPlanCyclePriceKes(checkoutPlan, cyc, activePricing))}
                </button>
              ))}
            </div>

            {/* Payment Method Tabs */}
            <div className="px-6 pt-3">
              <div className="grid grid-cols-3 gap-1 bg-[#F4F7FB] dark:bg-slate-800 p-1 rounded-xl text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    setPayChannel('mpesa_stk');
                    setCheckoutError(null);
                  }}
                  className={`py-2 px-1.5 font-semibold rounded-lg transition-colors cursor-pointer ${
                    payChannel === 'mpesa_stk'
                      ? 'bg-white dark:bg-slate-900 text-[#16A36A] shadow-xs'
                      : 'text-[#64748B] dark:text-slate-400'
                  }`}
                >
                  M-Pesa STK
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPayChannel('mpesa_manual');
                    setCheckoutError(null);
                  }}
                  className={`py-2 px-1.5 font-semibold rounded-lg transition-colors cursor-pointer ${
                    payChannel === 'mpesa_manual'
                      ? 'bg-white dark:bg-slate-900 text-[#1565C0] dark:text-blue-400 shadow-xs'
                      : 'text-[#64748B] dark:text-slate-400'
                  }`}
                >
                  Manual M-Pesa
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPayChannel('paystack');
                    setCheckoutError(null);
                  }}
                  className={`py-2 px-1.5 font-semibold rounded-lg transition-colors cursor-pointer ${
                    payChannel === 'paystack'
                      ? 'bg-white dark:bg-slate-900 text-[#1565C0] dark:text-blue-400 shadow-xs'
                      : 'text-[#64748B] dark:text-slate-400'
                  }`}
                >
                  Paystack
                </button>
              </div>
            </div>

            <div className="p-6 space-y-4 text-xs">
              {checkoutError && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-[#E5484D]">
                  {checkoutError}
                </div>
              )}

              {payChannel === 'mpesa_stk' && (
                <div className="space-y-3.5">
                  <div>
                    <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                      Safaricom M-Pesa Phone *
                    </label>
                    <input
                      type="tel"
                      value={mpesaPhone}
                      onChange={(e) => setMpesaPhone(e.target.value)}
                      placeholder="0712 345 678"
                      className="w-full px-3 py-2.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl font-mono-num text-[#102A43] dark:text-white"
                    />
                  </div>

                  {stkMessage && (
                    <div className="p-3 rounded-xl bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 text-blue-900 dark:text-blue-200">
                      {stkMessage}
                    </div>
                  )}

                  {stkCheckoutId ? (
                    <div className="space-y-2.5">
                      <button
                        type="button"
                        disabled={stkVerifying}
                        onClick={() => void handleVerifyStkNow()}
                        className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-[#16A36A] hover:bg-[#128758] text-white font-semibold rounded-xl cursor-pointer"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${stkVerifying ? 'animate-spin' : ''}`} />
                        {stkVerifying ? 'Checking Safaricom…' : 'Check Payment Status Now'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setStkCheckoutId(null);
                          setPayChannel('mpesa_manual');
                        }}
                        className="w-full py-2 text-[#64748B] dark:text-slate-400 hover:underline cursor-pointer"
                      >
                        Submit M-Pesa confirmation code manually instead
                      </button>
                    </div>
                  ) : (
                    <div className="flex justify-end gap-2.5 pt-2">
                      <button
                        type="button"
                        onClick={() => setCheckoutPlan(null)}
                        className="px-4 py-2 text-[#64748B] dark:text-slate-300 border border-[#E5EAF0] dark:border-slate-700 rounded-xl cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={stkSending || isOffline}
                        onClick={() => void handleInitiateStk()}
                        className="inline-flex items-center gap-1.5 px-5 py-2 bg-[#16A36A] hover:bg-[#128758] disabled:opacity-50 text-white font-semibold rounded-xl cursor-pointer"
                      >
                        <Smartphone className="w-3.5 h-3.5" />
                        {stkSending
                          ? 'Sending STK…'
                          : `Pay ${formatKES(getPlanCyclePriceKes(checkoutPlan, selectedCycle, activePricing))} via M-Pesa`}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {payChannel === 'mpesa_manual' && (
                <form onSubmit={handleSubmitManualMpesa} className="space-y-3.5">
                  <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-emerald-900 dark:text-emerald-200">
                        Send {formatKES(getPlanCyclePriceKes(checkoutPlan, selectedCycle, activePricing))} via M-Pesa
                      </div>
                      <div className="font-mono-num text-sm font-bold text-emerald-700 dark:text-emerald-300 mt-0.5">
                        {OWNER_BILLING_MPESA}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleCopyOwnerMpesa}
                      className="inline-flex items-center gap-1 px-3 py-1.5 bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-700 rounded-lg font-semibold text-emerald-800 dark:text-emerald-300 cursor-pointer"
                    >
                      {copiedMpesa ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedMpesa ? 'Copied' : 'Copy'}
                    </button>
                  </div>

                  <div>
                    <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                      Billing Email *
                    </label>
                    <input
                      type="email"
                      required
                      value={billingEmail}
                      onChange={(e) => setBillingEmail(e.target.value)}
                      className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                      M-Pesa Phone Used *
                    </label>
                    <input
                      type="tel"
                      required
                      value={mpesaPhone}
                      onChange={(e) => setMpesaPhone(e.target.value)}
                      placeholder="0712 345 678"
                      className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl font-mono-num text-[#102A43] dark:text-white"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                      M-Pesa Confirmation Code *
                    </label>
                    <input
                      type="text"
                      required
                      minLength={6}
                      value={mpesaCode}
                      onChange={(e) => setMpesaCode(e.target.value)}
                      placeholder="e.g. UBK74H91P2"
                      className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl font-mono-num uppercase text-[#102A43] dark:text-white"
                    />
                    <p className="text-[11px] text-[#64748B] dark:text-slate-400 mt-1">
                      Submitted receipts enter Pending Verification until confirmed by billing admin (duplicate codes are rejected).
                    </p>
                  </div>

                  <div className="flex justify-end gap-2.5 pt-2">
                    <button
                      type="button"
                      onClick={() => setCheckoutPlan(null)}
                      className="px-4 py-2 text-[#64748B] dark:text-slate-300 border border-[#E5EAF0] dark:border-slate-700 rounded-xl cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={manualSubmitting || isOffline}
                      className="px-5 py-2 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white font-semibold rounded-xl cursor-pointer"
                    >
                      {manualSubmitting ? 'Submitting…' : 'Submit for Verification'}
                    </button>
                  </div>
                </form>
              )}

              {payChannel === 'paystack' && (
                <div className="space-y-3.5">
                  <div>
                    <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                      Billing Email *
                    </label>
                    <input
                      type="email"
                      required
                      value={billingEmail}
                      onChange={(e) => setBillingEmail(e.target.value)}
                      className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
                    />
                  </div>

                  {!paystackConfigured && (
                    <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200">
                      Paystack gateway is not configured on this server. Use M-Pesa ({OWNER_BILLING_MPESA}) instead.
                    </div>
                  )}

                  {paystackSession ? (
                    <div className="space-y-2.5 p-4 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800">
                      <div className="text-[11px] font-mono-num text-blue-900 dark:text-blue-200">
                        Reference: {paystackSession.reference}
                      </div>
                      <a
                        href={paystackSession.authorizationUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#1565C0] hover:bg-[#104E96] text-white font-semibold rounded-xl"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Complete Payment on Paystack
                      </a>
                      <button
                        type="button"
                        disabled={paystackLoading}
                        onClick={() => void verifyPaystackPayment(paystackSession.reference)}
                        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-[#16A36A] hover:bg-[#128758] disabled:opacity-60 text-white font-semibold rounded-xl cursor-pointer"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${paystackLoading ? 'animate-spin' : ''}`} />
                        {paystackLoading ? 'Verifying…' : 'Verify & Activate Plan'}
                      </button>
                    </div>
                  ) : (
                    <div className="flex justify-end gap-2.5 pt-2">
                      <button
                        type="button"
                        onClick={() => setCheckoutPlan(null)}
                        className="px-4 py-2 text-[#64748B] dark:text-slate-300 border border-[#E5EAF0] dark:border-slate-700 rounded-xl cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={paystackLoading || !paystackConfigured || isOffline}
                        onClick={() => void handleInitPaystack()}
                        className="px-5 py-2 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white font-semibold rounded-xl cursor-pointer"
                      >
                        {paystackLoading
                          ? 'Starting…'
                          : `Pay ${formatKES(getPlanCyclePriceKes(checkoutPlan, selectedCycle, activePricing))} via Paystack`}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* DOWNGRADE CONFIRMATION MODAL */}
      {confirmDowngradeOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl w-full max-w-md p-6 space-y-4 text-xs shadow-xl">
            <h3 className="text-base font-bold text-[#102A43] dark:text-white">
              Downgrade to Standard Plan ({formatKES(activePricing.standardMonthlyKes)}/month)?
            </h3>
            <p className="text-[#64748B] dark:text-slate-300 leading-relaxed">
              Your remaining paid cycle date ({expiryDate}) and all business data remain intact. Premium features (P&amp;L analysis, Shift cash-up, Automated restock suggestions, Loyalty points{activeIndustryId === 'pharmacy' ? ', Clinical Rx queue' : ''}, Multi-branch, and PDF/Excel exports) will be locked until you upgrade again.
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDowngradeOpen(false)}
                className="px-4 py-2 border border-[#E5EAF0] dark:border-slate-700 rounded-xl font-semibold text-[#64748B] dark:text-slate-300 cursor-pointer"
              >
                Keep Premium
              </button>
              <button
                type="button"
                disabled={downgrading}
                onClick={() => void handleDowngradeToStandard()}
                className="px-4 py-2 bg-[#102A43] hover:bg-slate-800 text-white font-semibold rounded-xl cursor-pointer"
              >
                {downgrading ? 'Updating…' : 'Confirm Downgrade'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PRINTABLE SUBSCRIPTION INVOICE MODAL */}
      {previewInvoice && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl w-full max-w-lg overflow-hidden shadow-xl">
            <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between print:hidden">
              <h3 className="text-sm font-bold text-[#102A43] dark:text-white">
                Subscription Invoice {previewInvoice.invoiceNumber}
              </h3>
              <button
                type="button"
                onClick={() => setPreviewInvoice(null)}
                className="p-1.5 text-[#64748B] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-xs text-[#102A43] dark:text-slate-100">
              <div className="flex items-start justify-between border-b border-[#E5EAF0] dark:border-slate-800 pb-4">
                <div>
                  <div className="text-base font-bold">Insight POS Billing</div>
                  <div className="text-[#64748B] dark:text-slate-400">Business SaaS Subscription</div>
                </div>
                <div className="text-right font-mono-num">
                  <div className="font-bold">{previewInvoice.invoiceNumber}</div>
                  <div className="text-[#64748B] dark:text-slate-400">{previewInvoice.createdAt.slice(0, 10)}</div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <div className="text-[#64748B] dark:text-slate-400">Billed To</div>
                  <div className="font-semibold mt-0.5">{settings.pharmacyName}</div>
                  <div className="text-[#64748B] dark:text-slate-400">{previewInvoice.billingEmail}</div>
                </div>
                <div className="text-right">
                  <div className="text-[#64748B] dark:text-slate-400">Payment Status</div>
                  <div className="font-bold uppercase mt-0.5">{previewInvoice.status.replace(/_/g, ' ')}</div>
                  <div className="font-mono-num text-[#64748B] dark:text-slate-400">
                    {previewInvoice.method} · {previewInvoice.reference}
                  </div>
                </div>
              </div>
              <div className="p-4 rounded-xl bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 flex items-center justify-between">
                <div>
                  <div className="font-bold">
                    {PLAN_CATALOG[previewInvoice.plan].name} — {CYCLE_LABELS[previewInvoice.billingCycle]}
                  </div>
                  <div className="text-[#64748B] dark:text-slate-400 font-mono-num mt-0.5">
                    Coverage Period: {previewInvoice.periodLabel}
                  </div>
                </div>
                <div className="font-mono-num text-lg font-bold">
                  {formatKES(previewInvoice.amountKes)}
                </div>
              </div>
            </div>
            <div className="px-6 py-4 bg-[#F4F7FB] dark:bg-slate-950 border-t border-[#E5EAF0] dark:border-slate-800 flex justify-end gap-2 print:hidden">
              <button
                type="button"
                onClick={() => setPreviewInvoice(null)}
                className="px-4 py-2 border border-[#E5EAF0] dark:border-slate-700 rounded-xl font-semibold text-[#64748B] dark:text-slate-300 cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1565C0] text-white font-semibold rounded-xl cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                Print / Save PDF
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SUPER ADMIN: MANAGE TENANT MODAL */}
      {managedTenant && isSuperAdmin && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleManageTenantSubmit}
            className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-xl"
          >
            <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-[#102A43] dark:text-white">
                  Manage Subscription
                </h3>
                <p className="text-xs text-[#64748B] dark:text-slate-400">
                  {managedTenant.pharmacyName} · {managedTenant.ownerEmail}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setManagedTenant(null)}
                className="p-1.5 text-[#64748B] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3.5 text-xs">
              <div>
                <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                  Subscription Action *
                </label>
                <select
                  value={manageOp}
                  onChange={(e) =>
                    setManageOp(
                      e.target.value as
                        | 'activate'
                        | 'renew'
                        | 'upgrade'
                        | 'downgrade'
                        | 'mark_expired'
                        | 'suspend'
                        | 'unsuspend'
                        | 'grant_lifetime'
                        | 'revoke_lifetime'
                        | 'extend_days'
                        | 'grant_online'
                        | 'extend_online'
                        | 'grant_online_lifetime'
                        | 'revoke_online'
                    )
                  }
                  className="w-full px-3 py-2.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
                >
                  <optgroup label="Insight POS Subscription">
                    <option value="extend_days">Extend Subscription by Custom Days</option>
                    <option value="activate">Activate Cycle</option>
                    <option value="renew">Extend / Renew Cycle</option>
                    <option value="upgrade">Upgrade to Premium</option>
                    <option value="downgrade">Downgrade to Standard</option>
                    <option value="grant_lifetime">Grant Lifetime POS Access</option>
                    <option value="revoke_lifetime">Revoke Lifetime POS Access</option>
                    <option value="mark_expired">Expire Subscription Immediately</option>
                    <option value="suspend">Suspend Business Workspace</option>
                    <option value="unsuspend">Unsuspend Business Workspace</option>
                  </optgroup>
                  <optgroup label="Insight Online Add-On">
                    <option value="grant_online">Grant Insight Online (Custom Days)</option>
                    <option value="extend_online">Extend Insight Online (Custom Days)</option>
                    <option value="grant_online_lifetime">Grant Lifetime Insight Online</option>
                    <option value="revoke_online">Revoke / Suspend Insight Online</option>
                  </optgroup>
                </select>
              </div>
              {(manageOp === 'extend_days' || manageOp === 'grant_online' || manageOp === 'extend_online') && (
                <div>
                  <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                    Days to Add *
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={3650}
                      required
                      value={manageCustomDays}
                      onChange={(e) => setManageCustomDays(e.target.value)}
                      className="flex-1 px-3 py-2.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl font-mono-num text-[#102A43] dark:text-white"
                    />
                    {[8, 30, 60, 90, 365].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setManageCustomDays(String(preset))}
                        className="px-2.5 py-2 rounded-lg border border-[#E5EAF0] dark:border-slate-700 bg-white dark:bg-slate-800 text-[11px] font-mono-num font-semibold text-[#102A43] dark:text-slate-200 hover:bg-[#F4F7FB] cursor-pointer"
                      >
                        +{preset}d
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {(manageOp === 'activate' || manageOp === 'renew' || manageOp === 'upgrade' || manageOp === 'downgrade' || manageOp === 'extend_days') && (
                <div className={`grid ${manageOp === 'extend_days' ? 'grid-cols-1' : 'grid-cols-2'} gap-3`}>
                  <div>
                    <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                      Plan Tier *
                    </label>
                    <select
                      value={managePlan}
                      onChange={(e) => setManagePlan(e.target.value as SubscriptionPlanId)}
                      className="w-full px-3 py-2.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
                    >
                      <option value="standard">Standard</option>
                      <option value="premium">Premium</option>
                    </select>
                  </div>
                  {manageOp !== 'extend_days' && (
                    <div>
                      <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                        Billing Cycle *
                      </label>
                      <select
                        value={manageCycle}
                        onChange={(e) => setManageCycle(e.target.value as BillingCycleId)}
                        className="w-full px-3 py-2.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
                      >
                        <option value="monthly">Monthly (30d)</option>
                        <option value="annual">Annual (365d)</option>
                        <option value="3y">3 Years</option>
                        <option value="4y">4 Years</option>
                        <option value="5y">5 Years</option>
                      </select>
                    </div>
                  )}
                </div>
              )}
              <div>
                <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                  Admin Audit Note
                </label>
                <input
                  type="text"
                  value={manageNotes}
                  onChange={(e) => setManageNotes(e.target.value)}
                  placeholder="Optional payment receipt or adjustment reason"
                  className="w-full px-3 py-2.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
                />
              </div>
            </div>
            <div className="px-6 py-4 bg-[#F4F7FB] dark:bg-slate-950 border-t border-[#E5EAF0] dark:border-slate-800 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setManagedTenant(null)}
                className="px-4 py-2 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-xs font-semibold text-[#64748B] dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={managingTenant}
                className={`px-5 py-2 text-white text-xs font-semibold rounded-xl cursor-pointer ${
                  manageOp === 'suspend' || manageOp === 'revoke_online' || manageOp === 'revoke_lifetime' || manageOp === 'mark_expired'
                    ? 'bg-[#E5484D] hover:bg-red-700'
                    : manageOp === 'unsuspend' || manageOp === 'grant_lifetime' || manageOp === 'grant_online_lifetime'
                    ? 'bg-[#16A36A] hover:bg-[#128758]'
                    : 'bg-[#1565C0] hover:bg-[#104E96]'
                }`}
              >
                {managingTenant ? 'Saving…' : 'Apply Update'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* SUPER ADMIN: REGISTER BUSINESS MODAL */}
      {registerModalOpen && isSuperAdmin && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleRegisterTenantSubmit}
            className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-xl"
          >
            <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-[#102A43] dark:text-white">
                Register Business Tenant
              </h3>
              <button
                type="button"
                onClick={() => setRegisterModalOpen(false)}
                className="p-1.5 text-[#64748B] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                    Business Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={regPharmacyName}
                    onChange={(e) => setRegPharmacyName(e.target.value)}
                    placeholder="e.g. Revival Hardware"
                    className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                    Industry Identity *
                  </label>
                  <select
                    value={regIndustryId}
                    onChange={(e) => setRegIndustryId(e.target.value as IndustryId)}
                    className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
                  >
                    {INDUSTRY_OPTIONS.map((ind) => (
                      <option key={ind.id} value={ind.id}>
                        {ind.productIdentity} ({ind.label})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                  Owner Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={regOwnerName}
                  onChange={(e) => setRegOwnerName(e.target.value)}
                  className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                  Owner Email *
                </label>
                <input
                  type="email"
                  required
                  value={regOwnerEmail}
                  onChange={(e) => setRegOwnerEmail(e.target.value)}
                  className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
                />
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                    Phone
                  </label>
                  <input
                    type="tel"
                    value={regPhone}
                    onChange={(e) => setRegPhone(e.target.value)}
                    placeholder="+254 7..."
                    className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                    Plan *
                  </label>
                  <select
                    value={regPlan}
                    onChange={(e) => setRegPlan(e.target.value as SubscriptionPlanId)}
                    className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
                  >
                    <option value="standard">Standard</option>
                    <option value="premium">Premium</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                    Cycle *
                  </label>
                  <select
                    value={regCycle}
                    onChange={(e) => setRegCycle(e.target.value as BillingCycleId)}
                    className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
                  >
                    <option value="monthly">Monthly</option>
                    <option value="annual">Annual</option>
                    <option value="3y">3 Years</option>
                    <option value="4y">4 Years</option>
                    <option value="5y">5 Years</option>
                  </select>
                </div>
              </div>
            </div>
            <div className="px-6 py-4 bg-[#F4F7FB] dark:bg-slate-950 border-t border-[#E5EAF0] dark:border-slate-800 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setRegisterModalOpen(false)}
                className="px-4 py-2 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-xs font-semibold text-[#64748B] dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={registeringTenant}
                className="px-5 py-2 bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-semibold rounded-xl cursor-pointer"
              >
                {registeringTenant ? 'Creating…' : `Create (${CYCLE_LABELS[regCycle]})`}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* SUPER ADMIN: REJECT PAYMENT REASON MODAL */}
      {rejectingPaymentId && isSuperAdmin && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleRejectPendingPayment}
            className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl w-full max-w-sm p-6 space-y-3 text-xs shadow-xl"
          >
            <h3 className="text-base font-bold text-[#102A43] dark:text-white">
              Reject Submitted M-Pesa Payment
            </h3>
            <textarea
              required
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Explain why the reference could not be verified (e.g. code not found in M-Pesa statement)"
              className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRejectingPaymentId(null)}
                className="px-3.5 py-2 border border-[#E5EAF0] dark:border-slate-700 rounded-xl font-semibold text-[#64748B] dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 bg-[#E5484D] hover:bg-red-700 text-white font-semibold rounded-xl cursor-pointer"
              >
                Confirm Rejection
              </button>
            </div>
          </form>
        </div>
      )}
      {/* SUPER ADMIN: CLEAR ALL DATA CONFIRMATION MODAL */}
      {wipeModalOpen && isSuperAdmin && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900 rounded-2xl w-full max-w-md overflow-hidden shadow-xl">
            <div className="px-6 py-4 border-b border-red-100 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/40 flex items-center justify-between">
              <div className="flex items-center gap-2 text-red-700 dark:text-red-300">
                <Trash2 className="w-4 h-4" />
                <h3 className="text-sm font-bold">Clear All Workspace Data</h3>
              </div>
              <button
                type="button"
                disabled={wipingData}
                onClick={() => setWipeModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 text-xs text-slate-600 dark:text-slate-300">
              <p>
                This will permanently clear all sales, shifts, inventory products/batches, patients, prescriptions, suppliers, purchase orders, expenses, notifications, server billing tenants/invoices, and offline caches while keeping your Super Admin login (<strong>{SUPER_ADMIN_EMAIL}</strong>) active.
              </p>
              <div>
                <label className="block font-semibold text-slate-800 dark:text-slate-200 mb-1">
                  Type <span className="font-mono-num text-[#E5484D]">CLEAR</span> to confirm:
                </label>
                <input
                  type="text"
                  value={wipeConfirmText}
                  onChange={(e) => setWipeConfirmText(e.target.value)}
                  placeholder="CLEAR"
                  className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl font-mono-num uppercase text-[#102A43] dark:text-white"
                />
              </div>
            </div>
            <div className="px-6 py-4 bg-[#F4F7FB] dark:bg-slate-950 border-t border-[#E5EAF0] dark:border-slate-800 flex justify-end gap-2.5">
              <button
                type="button"
                disabled={wipingData}
                onClick={() => setWipeModalOpen(false)}
                className="px-4 py-2 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-xs font-semibold text-[#64748B] dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={wipingData || wipeConfirmText.trim().toUpperCase() !== 'CLEAR'}
                onClick={async () => {
                  setWipingData(true);
                  try {
                    const result = await wipeSuperAdminWorkspaceData(staff.uid);
                    onWorkspaceReset?.();
                    setAdminOverview(null);
                    setWipeModalOpen(false);
                    onNotify(
                      `Cleared ${result.deletedDocs} Firestore document(s), local offline cache${result.serverReset ? ', and billing ledger' : ''}.`,
                      result.warnings.length > 0 ? 'info' : 'success'
                    );
                    void loadSuperAdminOverview();
                  } catch (err) {
                    onNotify(
                      err instanceof Error ? err.message : 'Failed to clear workspace data.',
                      'error'
                    );
                  } finally {
                    setWipingData(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#E5484D] hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {wipingData ? 'Clearing All Data…' : 'Confirm Clear All Data'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
