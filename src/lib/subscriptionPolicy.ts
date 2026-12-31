import type { BillingCycleId, PlatformPricingConfig } from '../types/pharmacy';

export type SubscriptionPlanId = 'standard' | 'premium';
export type LegacyCompatiblePlanTier = SubscriptionPlanId | 'basic' | 'professional' | 'pro';
export type SubscriptionStatus =
  | 'active'
  | 'expiring_soon'
  | 'expired'
  | 'pending_payment'
  | 'cancelled';

export type ExpiryReminderStage = '7d' | '3d' | '2d' | '1d' | '0d' | 'expired' | null;

export type ProFeatureKey =
  | 'advanced_financial_reports'
  | 'profit_loss'
  | 'advanced_sales_analytics'
  | 'staff_performance'
  | 'shift_management'
  | 'restock_suggestions'
  | 'customer_loyalty'
  | 'prescriptions'
  | 'smart_insights'
  | 'ai_advisor'
  | 'multi_branch'
  | 'consolidated_branch_reports'
  | 'advanced_exports'
  | 'priority_support';

export interface PlanFeatureItem {
  label: string;
  standardIncluded: boolean;
  premiumIncluded: boolean;
  /** @deprecated Alias kept for backward compatibility */
  basicIncluded?: boolean;
  /** @deprecated Alias kept for backward compatibility */
  proIncluded?: boolean;
  featureKey?: ProFeatureKey;
}

export interface PlanCatalogEntry {
  id: SubscriptionPlanId;
  name: string;
  shortName: string;
  tagline: string;
  priceKes: number;
  annualPriceKes: number;
  billingCycle: BillingCycleId;
  cycleDays: number;
  maxBranches: number | null; // null = unlimited branches
  recommended?: boolean;
  features: string[];
}

export const SUPER_ADMIN_EMAIL = 'revivalthuranira@gmail.com';
export const LIFETIME_OWNER_EMAILS: readonly string[] = ['revivalthuranira@gmail.com'];
export const LIFETIME_EXPIRY_DATE = '2099-12-31';
export const DEFAULT_FREE_TRIAL_DAYS = 8;
export const DEFAULT_FREE_TRIAL_REF = 'FREE-TRIAL-8D';

export interface PromoFreeTrialRule {
  email: string;
  industryId: 'other';
  durationDays: number;
  refCode: string;
  label: string;
}

export const PROMOTIONAL_FREE_TRIALS: readonly PromoFreeTrialRule[] = [
  {
    email: 'mirurugitonga@gmail.com',
    industryId: 'other', // General Retail
    durationDays: 60, // 2 months free, then pays normally
    refCode: 'PROMO-FREE-2M-RETAIL',
    label: '2-Month Free General Retail Access',
  },
];

export function isLifetimeOwnerEmail(email?: string | null): boolean {
  if (!email) return false;
  const clean = String(email).trim().toLowerCase();
  return LIFETIME_OWNER_EMAILS.includes(clean);
}

export function isLifetimeExpiry(expiryDateStr?: string | null): boolean {
  return Boolean(expiryDateStr && String(expiryDateStr).startsWith('2099-'));
}

export function getPromoFreeTrialForEmail(
  email?: string | null,
  industryId?: string | null
): PromoFreeTrialRule | null {
  if (!email || !industryId) return null;
  const cleanEmail = String(email).trim().toLowerCase();
  const cleanIndustry = String(industryId).trim().toLowerCase();
  return (
    PROMOTIONAL_FREE_TRIALS.find(
      (r) => r.email === cleanEmail && r.industryId === cleanIndustry
    ) || null
  );
}

export const OWNER_BILLING_MPESA = '+254 713289710';
export const MONTHLY_CYCLE_DAYS = 30;
export const ANNUAL_CYCLE_DAYS = 365;
export const EXPIRING_SOON_WINDOW_DAYS = 7;

export const CYCLE_DURATION_DAYS: Record<BillingCycleId, number> = {
  monthly: 30,
  annual: 365,
  '3y': 1095,
  '4y': 1460,
  '5y': 1825,
};

export const CYCLE_LABELS: Record<BillingCycleId, string> = {
  monthly: 'Monthly (30 days)',
  annual: 'Annual (365 days)',
  '3y': '3 Years',
  '4y': '4 Years',
  '5y': '5 Years',
};

export const DEFAULT_PLATFORM_PRICING: PlatformPricingConfig = {
  standardMonthlyKes: 950,
  standardAnnualKes: 8000,
  premiumMonthlyKes: 1350,
  premiumAnnualKes: 10000,
  standard3yKes: 21600,
  standard4yKes: 27200,
  standard5yKes: 32000,
  premium3yKes: 27000,
  premium4yKes: 34000,
  premium5yKes: 40000,
  multiYearEnabled: false,
  gracePeriodDays: 0,
  defaultCycle: 'monthly',
};

export const PLAN_CATALOG: Record<SubscriptionPlanId, PlanCatalogEntry> = {
  standard: {
    id: 'standard',
    name: 'Standard Plan',
    shortName: 'Standard',
    tagline: 'Core POS counter, stock tracking, receipts, and daily sales control for single-branch businesses.',
    priceKes: 950,
    annualPriceKes: 8000,
    billingCycle: 'monthly',
    cycleDays: MONTHLY_CYCLE_DAYS,
    maxBranches: 1,
    features: [
      'POS sales & fast barcode/counter checkout',
      'Product & inventory management',
      'Batch / lot & expiry tracking',
      'Customer & supplier management',
      'Cash and M-Pesa payment recording',
      'Receipt generation & sales history',
      'Basic operational reports & low-stock alerts',
      'One business branch',
      'Basic staff accounts',
    ],
  },
  premium: {
    id: 'premium',
    name: 'Premium Plan',
    shortName: 'Premium',
    tagline: 'Complete multi-branch intelligence, P&L financial suite, loyalty, and advanced industry workflows.',
    priceKes: 1350,
    annualPriceKes: 10000,
    billingCycle: 'monthly',
    cycleDays: MONTHLY_CYCLE_DAYS,
    maxBranches: null,
    recommended: true,
    features: [
      'Everything in Standard Plan',
      'Advanced financial reports & Profit & Loss analysis',
      'Advanced sales analytics & margin tracking',
      'Staff performance & shift cash-up management',
      'Automated restocking suggestions',
      'Customer loyalty earn & redeem points',
      'Clinical Rx & industry specialist workflows',
      'Smart Business Insights engine',
      'AI Business Advisor (executive briefs, Q&A & smart restock analysis)',
      'Multi-branch & consolidated branch reports',
      'Advanced PDF, Excel and CSV exports',
      'Priority support',
    ],
  },
};

export const PLAN_COMPARISON_MATRIX: PlanFeatureItem[] = [
  { label: 'POS sales, Cash & M-Pesa recording, Receipts', standardIncluded: true, premiumIncluded: true, basicIncluded: true, proIncluded: true },
  { label: 'Products, Inventory, Batches & Expiry management', standardIncluded: true, premiumIncluded: true, basicIncluded: true, proIncluded: true },
  { label: 'Customers, Suppliers & Basic reports', standardIncluded: true, premiumIncluded: true, basicIncluded: true, proIncluded: true },
  { label: 'Sales history & Low-stock alerts', standardIncluded: true, premiumIncluded: true, basicIncluded: true, proIncluded: true },
  { label: 'One branch & Basic staff accounts', standardIncluded: true, premiumIncluded: true, basicIncluded: true, proIncluded: true },
  { label: 'Advanced financial reports & Profit & Loss analysis', standardIncluded: false, premiumIncluded: true, basicIncluded: false, proIncluded: true, featureKey: 'profit_loss' },
  { label: 'Advanced sales analytics & Staff performance', standardIncluded: false, premiumIncluded: true, basicIncluded: false, proIncluded: true, featureKey: 'advanced_sales_analytics' },
  { label: 'Shift cash-up management & variance audits', standardIncluded: false, premiumIncluded: true, basicIncluded: false, proIncluded: true, featureKey: 'shift_management' },
  { label: 'Automated restocking suggestions', standardIncluded: false, premiumIncluded: true, basicIncluded: false, proIncluded: true, featureKey: 'restock_suggestions' },
  { label: 'Customer loyalty points & Rx / Specialist queue', standardIncluded: false, premiumIncluded: true, basicIncluded: false, proIncluded: true, featureKey: 'prescriptions' },
  { label: 'Smart Business Insights', standardIncluded: false, premiumIncluded: true, basicIncluded: false, proIncluded: true, featureKey: 'smart_insights' },
  { label: 'AI Business Advisor (Executive Briefs & Q&A)', standardIncluded: false, premiumIncluded: true, basicIncluded: false, proIncluded: true, featureKey: 'ai_advisor' },
  { label: 'Multi-branch & Consolidated branch reports', standardIncluded: false, premiumIncluded: true, basicIncluded: false, proIncluded: true, featureKey: 'multi_branch' },
  { label: 'Advanced PDF, Excel & CSV exports', standardIncluded: false, premiumIncluded: true, basicIncluded: false, proIncluded: true, featureKey: 'advanced_exports' },
  { label: 'Priority support', standardIncluded: false, premiumIncluded: true, basicIncluded: false, proIncluded: true, featureKey: 'priority_support' },
];

export const PRO_FEATURE_LABELS: Record<ProFeatureKey, string> = {
  advanced_financial_reports: 'Advanced Financial Reports',
  profit_loss: 'Profit & Loss Analysis',
  advanced_sales_analytics: 'Advanced Sales Analytics',
  staff_performance: 'Staff Performance Reports',
  shift_management: 'Shift Management & Cash-Up',
  restock_suggestions: 'Automated Restocking Suggestions',
  customer_loyalty: 'Customer Loyalty Management',
  prescriptions: 'Prescription & Clinical Queue',
  smart_insights: 'Smart Business Insights',
  ai_advisor: 'AI Business Advisor',
  multi_branch: 'Multi-Branch Management',
  consolidated_branch_reports: 'Consolidated Branch Reports',
  advanced_exports: 'Advanced PDF, Excel & CSV Exports',
  priority_support: 'Priority Support',
};

export function normalizePlanId(plan?: string | null): SubscriptionPlanId {
  if (!plan) return 'standard';
  const cleaned = String(plan).trim().toLowerCase();
  if (cleaned === 'premium' || cleaned === 'professional' || cleaned === 'pro') {
    return 'premium';
  }
  return 'standard';
}

export function normalizeBillingCycle(cycle?: string | null): BillingCycleId {
  const cleaned = String(cycle || '').trim().toLowerCase();
  if (cleaned === 'annual' || cleaned === 'yearly') return 'annual';
  if (cleaned === '3y' || cleaned === '4y' || cleaned === '5y') return cleaned;
  return 'monthly';
}

export function getCycleDurationDays(cycle?: string | null): number {
  return CYCLE_DURATION_DAYS[normalizeBillingCycle(cycle)];
}

export function getPlanCyclePriceKes(
  plan?: string | null,
  cycle?: string | null,
  pricingConfig: PlatformPricingConfig = DEFAULT_PLATFORM_PRICING
): number {
  const normPlan = normalizePlanId(plan);
  const normCycle = normalizeBillingCycle(cycle);
  if (normPlan === 'premium') {
    switch (normCycle) {
      case 'annual':
        return pricingConfig.premiumAnnualKes;
      case '3y':
        return pricingConfig.premium3yKes;
      case '4y':
        return pricingConfig.premium4yKes;
      case '5y':
        return pricingConfig.premium5yKes;
      default:
        return pricingConfig.premiumMonthlyKes;
    }
  }
  switch (normCycle) {
    case 'annual':
      return pricingConfig.standardAnnualKes;
    case '3y':
      return pricingConfig.standard3yKes;
    case '4y':
      return pricingConfig.standard4yKes;
    case '5y':
      return pricingConfig.standard5yKes;
    default:
      return pricingConfig.standardMonthlyKes;
  }
}

export function getPlanSpec(plan?: string | null): PlanCatalogEntry {
  return PLAN_CATALOG[normalizePlanId(plan)];
}

export function toIsoDateStr(date: Date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function addDaysToDateStr(dateStr: string, days: number): string {
  const base = parseDateStrUtc(dateStr);
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString().slice(0, 10);
}

export function parseDateStrUtc(dateStr: string): Date {
  const safe = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : toIsoDateStr(new Date());
  const [y, m, d] = safe.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
}

export function computeDaysRemaining(
  expiryDateStr?: string | null,
  referenceDateStr: string = toIsoDateStr(new Date()),
  allowLifetime = false
): number {
  if (!expiryDateStr || !/^\d{4}-\d{2}-\d{2}$/.test(expiryDateStr)) return 0;
  if (expiryDateStr.startsWith('2099-')) return allowLifetime ? 99999 : 0;
  const expiryMs = parseDateStrUtc(expiryDateStr).getTime();
  const refMs = parseDateStrUtc(referenceDateStr).getTime();
  return Math.round((expiryMs - refMs) / 86_400_000);
}

export function computeSubscriptionStatus(params: {
  expiryDate?: string | null;
  status?: string | null;
  referenceDateStr?: string;
  gracePeriodDays?: number;
  suspended?: boolean;
  allowLifetime?: boolean;
}): SubscriptionStatus {
  if (params.suspended) return 'cancelled';
  if (params.allowLifetime && isLifetimeExpiry(params.expiryDate)) return 'active';
  const rawStatus = String(params.status || '').toLowerCase();
  if (rawStatus === 'cancelled') return 'cancelled';
  if (rawStatus === 'pending_payment') return 'pending_payment';

  const days = computeDaysRemaining(params.expiryDate, params.referenceDateStr, params.allowLifetime);
  const grace = Math.max(0, Math.floor(Number(params.gracePeriodDays || 0)));
  if (days < -grace || (rawStatus === 'expired' && days < 0 && grace === 0)) return 'expired';
  if (days <= EXPIRING_SOON_WINDOW_DAYS) return 'expiring_soon';
  return 'active';
}

export function getExpiryNotificationStage(params: {
  expiryDate?: string | null;
  status?: string | null;
  referenceDateStr?: string;
  gracePeriodDays?: number;
  suspended?: boolean;
  allowLifetime?: boolean;
}): ExpiryReminderStage {
  if (params.allowLifetime && isLifetimeExpiry(params.expiryDate)) return null;
  const status = computeSubscriptionStatus(params);
  if (status === 'cancelled' || status === 'pending_payment') return null;
  const days = computeDaysRemaining(params.expiryDate, params.referenceDateStr, params.allowLifetime);
  if (days < 0) return status === 'expired' ? 'expired' : '0d';
  if (days === 0) return '0d';
  if (days === 1) return '1d';
  if (days === 2) return '2d';
  if (days === 3) return '3d';
  if (days <= 7) return '7d';
  return null;
}

export function isSubscriptionOperational(params: {
  expiryDate?: string | null;
  status?: string | null;
  referenceDateStr?: string;
  gracePeriodDays?: number;
  suspended?: boolean;
  allowLifetime?: boolean;
}): boolean {
  const effective = computeSubscriptionStatus(params);
  return effective === 'active' || effective === 'expiring_soon';
}

export function hasFeatureAccess(
  subscription: {
    plan?: string | null;
    expiryDate?: string | null;
    nextBillingDate?: string | null;
    status?: string | null;
    gracePeriodDays?: number;
    suspended?: boolean;
    billingEmail?: string | null;
    isLifetime?: boolean;
  } | null | undefined,
  _featureKey: ProFeatureKey,
  referenceDateStr?: string
): boolean {
  if (!subscription || subscription.suspended) return false;
  if (subscription.isLifetime || isLifetimeOwnerEmail(subscription.billingEmail)) return true;
  const expiry = subscription.expiryDate || subscription.nextBillingDate;
  if (
    !isSubscriptionOperational({
      expiryDate: expiry,
      status: subscription.status,
      referenceDateStr,
      gracePeriodDays: subscription.gracePeriodDays,
      suspended: subscription.suspended,
    })
  ) {
    return false;
  }
  return normalizePlanId(subscription.plan) === 'premium';
}

export function getMaxBranchesForSubscription(
  subscription: {
    plan?: string | null;
    expiryDate?: string | null;
    nextBillingDate?: string | null;
    status?: string | null;
    gracePeriodDays?: number;
    suspended?: boolean;
    billingEmail?: string | null;
    isLifetime?: boolean;
  } | null | undefined,
  referenceDateStr?: string
): number {
  if (!subscription || subscription.suspended) return 1;
  if (subscription.isLifetime || isLifetimeOwnerEmail(subscription.billingEmail)) return 500;
  const expiry = subscription.expiryDate || subscription.nextBillingDate;
  if (
    !isSubscriptionOperational({
      expiryDate: expiry,
      status: subscription.status,
      referenceDateStr,
      gracePeriodDays: subscription.gracePeriodDays,
      suspended: subscription.suspended,
    })
  ) {
    return 1;
  }
  return normalizePlanId(subscription.plan) === 'premium' ? 500 : 1;
}
