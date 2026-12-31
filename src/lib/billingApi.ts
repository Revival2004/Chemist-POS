import { auth } from './firebase';
import type { IndustryId } from './industryRegistry';
import type { ProFeatureKey, ExpiryReminderStage, SubscriptionPlanId } from './subscriptionPolicy';
import type {
  BillingCycleId,
  PlatformPricingConfig,
  SubscriptionPaymentRecord,
  SuperAdminBillingOverview,
  TenantAccount,
} from '../types/pharmacy';

export interface TenantBillingSnapshot {
  tenant: TenantAccount;
  pricingConfig?: PlatformPricingConfig;
  reminderStage: ExpiryReminderStage;
  entitlements: Record<ProFeatureKey, boolean>;
  maxBranches: number;
  entitlementToken: string;
  payments: SubscriptionPaymentRecord[];
}

async function getBearerHeaders(forceRefresh = false): Promise<Record<string, string>> {
  if (typeof auth.authStateReady === 'function') {
    await Promise.race([
      auth.authStateReady().catch(() => {}),
      new Promise<void>((resolve) => setTimeout(resolve, 2500)),
    ]);
  }
  const token = await auth.currentUser?.getIdToken(forceRefresh).catch(() => '');
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = await getBearerHeaders(false);
  let res = await fetch(url, {
    ...init,
    headers: {
      ...headers,
      ...(init?.headers || {}),
    },
  });
  if (res.status === 401 && auth.currentUser) {
    const refreshedHeaders = await getBearerHeaders(true);
    if (refreshedHeaders.Authorization) {
      res = await fetch(url, {
        ...init,
        headers: {
          ...refreshedHeaders,
          ...(init?.headers || {}),
        },
      });
    }
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export async function fetchPlatformPricingApi(): Promise<{ pricingConfig: PlatformPricingConfig }> {
  return requestJson('/api/billing/pricing');
}

export async function syncTenantSubscriptionApi(payload: {
  tenantId?: string;
  pharmacyName?: string;
  industryId?: IndustryId;
  billingCycle?: BillingCycleId;
  phone?: string;
  legacySubscription?: {
    plan?: string;
    status?: string;
    startDate?: string;
    expiryDate?: string;
    nextBillingDate?: string;
    lastPaymentRef?: string;
    billingCycle?: string;
  };
}): Promise<TenantBillingSnapshot> {
  return requestJson<TenantBillingSnapshot>('/api/billing/tenant/sync', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchTenantEntitlementsApi(tenantId?: string): Promise<TenantBillingSnapshot> {
  const q = tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : '';
  return requestJson<TenantBillingSnapshot>(`/api/billing/entitlements${q}`);
}

export async function checkProtectedFeatureApi(
  featureKey: ProFeatureKey,
  tenantId?: string
): Promise<{ allowed: boolean; error?: string }> {
  return requestJson('/api/billing/protected/check-feature', {
    method: 'POST',
    body: JSON.stringify({ tenantId, featureKey }),
  });
}

export async function authorizeReportExportApi(
  format: 'csv' | 'pdf' | 'excel',
  tenantId?: string
): Promise<{ allowed: boolean; format: string }> {
  return requestJson('/api/reports/export-authorized', {
    method: 'POST',
    body: JSON.stringify({ tenantId, format }),
  });
}

export async function authorizeBranchCreationApi(
  currentBranchCount: number,
  tenantId?: string
): Promise<{ allowed: boolean; maxBranches: number }> {
  return requestJson('/api/branches/authorize', {
    method: 'POST',
    body: JSON.stringify({ tenantId, currentBranchCount }),
  });
}

export async function initiateSubscriptionMpesaStkApi(payload: {
  tenantId?: string;
  plan: SubscriptionPlanId;
  billingCycle?: BillingCycleId;
  phone: string;
}): Promise<{
  configured: boolean;
  mode: 'daraja_stk' | 'manual_till';
  checkoutRequestId?: string;
  plan: SubscriptionPlanId;
  billingCycle?: BillingCycleId;
  amountKes: number;
  ownerMpesa?: string;
  phone: string;
  message: string;
}> {
  return requestJson('/api/billing/subscription/mpesa/stkpush', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function verifySubscriptionMpesaStkApi(payload: {
  tenantId?: string;
  checkoutRequestId: string;
}): Promise<
  {
    status: 'pending' | 'completed' | 'failed';
    verified: boolean;
    resultDesc?: string;
    payment?: SubscriptionPaymentRecord;
  } & Partial<TenantBillingSnapshot>
> {
  return requestJson('/api/billing/subscription/mpesa/verify', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function submitManualMpesaReferenceApi(payload: {
  tenantId?: string;
  plan: SubscriptionPlanId;
  billingCycle?: BillingCycleId;
  paymentReference: string;
  phone: string;
  billingEmail: string;
}): Promise<
  {
    status: 'pending_verification';
    payment: SubscriptionPaymentRecord;
    message: string;
  } & TenantBillingSnapshot
> {
  return requestJson('/api/billing/subscription/mpesa/submit-reference', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function initializeSubscriptionPaystackApi(payload: {
  tenantId?: string;
  email: string;
  plan: SubscriptionPlanId;
  billingCycle?: BillingCycleId;
  callbackUrl?: string;
}): Promise<{
  configured: boolean;
  authorizationUrl: string;
  reference: string;
  amountKes: number;
  plan: SubscriptionPlanId;
  billingCycle?: BillingCycleId;
}> {
  return requestJson('/api/billing/subscription/paystack/initialize', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function verifySubscriptionPaystackApi(
  reference: string,
  tenantId?: string
): Promise<
  {
    verified: boolean;
    reference: string;
    plan: SubscriptionPlanId;
    billingCycle?: BillingCycleId;
    amountKes: number;
    channel: string;
    payment: SubscriptionPaymentRecord;
  } & TenantBillingSnapshot
> {
  const q = tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : '';
  return requestJson(
    `/api/billing/subscription/paystack/verify/${encodeURIComponent(reference)}${q}`
  );
}

export async function downgradeSubscriptionApi(
  tenantId?: string
): Promise<TenantBillingSnapshot> {
  return requestJson('/api/billing/subscription/downgrade', {
    method: 'POST',
    body: JSON.stringify({ tenantId }),
  });
}

export async function submitPrioritySupportTicketApi(payload: {
  tenantId?: string;
  subject: string;
  message: string;
  priority: 'urgent' | 'normal';
}): Promise<{ ticket: { id: string; subject: string; createdAt: string } }> {
  return requestJson('/api/billing/support/priority', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchSuperAdminOverviewApi(): Promise<SuperAdminBillingOverview> {
  return requestJson('/api/super-admin/billing/overview');
}

export async function adminUpdatePlatformPricingApi(
  payload: Partial<PlatformPricingConfig>
): Promise<{ pricingConfig: PlatformPricingConfig; overview: SuperAdminBillingOverview }> {
  return requestJson('/api/super-admin/billing/pricing', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function adminRegisterPharmacyTenantApi(payload: {
  pharmacyName: string;
  industryId?: IndustryId;
  ownerEmail: string;
  ownerName: string;
  phone?: string;
  plan: SubscriptionPlanId;
  billingCycle?: BillingCycleId;
}): Promise<{ tenant: TenantAccount; overview: SuperAdminBillingOverview }> {
  return requestJson('/api/super-admin/billing/tenants', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function adminManageTenantSubscriptionApi(
  tenantId: string,
  payload: {
    operation:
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
      | 'revoke_online';
    plan?: SubscriptionPlanId;
    billingCycle?: BillingCycleId;
    customDays?: number;
    notes?: string;
  }
): Promise<{ tenant: TenantAccount; overview: SuperAdminBillingOverview }> {
  return requestJson(`/api/super-admin/billing/tenants/${encodeURIComponent(tenantId)}/manage`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function adminResolveBillingPaymentApi(
  paymentId: string,
  payload: {
    resolution: 'approve' | 'reject';
    reason?: string;
  }
): Promise<{ payment: SubscriptionPaymentRecord; tenant?: TenantAccount; overview: SuperAdminBillingOverview }> {
  return requestJson(`/api/super-admin/billing/payments/${encodeURIComponent(paymentId)}/resolve`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
