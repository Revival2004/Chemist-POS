import express from 'express';
import type { IndustryId } from '../src/lib/industryRegistry.ts';
import {
  getPlanCyclePriceKes,
  normalizeBillingCycle,
  normalizePlanId,
  OWNER_BILLING_MPESA,
  PLAN_CATALOG,
  type ProFeatureKey,
  PRO_FEATURE_LABELS,
  type SubscriptionPlanId,
} from '../src/lib/subscriptionPolicy.ts';
import type { BillingCycleId, PlatformPricingConfig } from '../src/types/pharmacy.ts';
import {
  BillingNotFoundError,
  BillingStore,
  BillingValidationError,
  DuplicatePaymentError,
} from './billingStore.ts';
import {
  createFirebaseAuthMiddleware,
  requireSuperAdmin,
  type AuthedRequest,
  type TokenVerifier,
} from './firebaseAuth.ts';
import { BoundedCacheMap } from './trafficGuard.ts';

export interface PendingSubscriptionStk {
  checkoutRequestId: string;
  tenantId: string;
  plan: SubscriptionPlanId;
  billingCycle: BillingCycleId;
  phone: string;
  amountKes: number;
  actorUid: string;
  actorEmail: string;
  status: 'pending' | 'completed' | 'failed';
  mpesaReceiptNumber?: string;
  resultDesc?: string;
  updatedAt: number;
}

export interface PendingPaystackSession {
  reference: string;
  tenantId: string;
  plan: SubscriptionPlanId;
  billingCycle: BillingCycleId;
  billingEmail: string;
  actorUid: string;
  actorEmail: string;
  createdAt: number;
}

export const PLAN_PRICING_KOBO: Record<SubscriptionPlanId, number> = {
  standard: PLAN_CATALOG.standard.priceKes * 100,
  premium: PLAN_CATALOG.premium.priceKes * 100,
};

function normalizeKenyanPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('254') && digits.length === 12) return digits;
  if (digits.startsWith('0') && digits.length === 10) return `254${digits.slice(1)}`;
  if ((digits.startsWith('7') || digits.startsWith('1')) && digits.length === 9) {
    return `254${digits}`;
  }
  return digits;
}

function getDarajaBaseUrl(env: string): string {
  return env === 'production'
    ? 'https://api.safaricom.co.ke'
    : 'https://sandbox.safaricom.co.ke';
}

function isValidEmail(email: string): boolean {
  return email.length >= 3 && email.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function resolveSafePaystackCallback(rawUrl: string | undefined): string | undefined {
  const candidate = String(rawUrl || process.env.APP_URL || '').trim();
  if (!candidate) return undefined;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function resolveSafeCallbackUrl(rawUrl: string | undefined): string {
  const fallback = `${process.env.APP_URL || 'https://example.com'}/api/mpesa/callback`;
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (
      parsed.protocol !== 'https:' ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '169.254.169.254' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return fallback;
    }
    return parsed.toString();
  } catch {
    return fallback;
  }
}

function handleBillingError(res: express.Response, err: unknown) {
  if (err instanceof DuplicatePaymentError) {
    res.status(409).json({ error: err.message });
    return;
  }
  if (err instanceof BillingValidationError) {
    res.status(400).json({ error: err.message });
    return;
  }
  if (err instanceof BillingNotFoundError) {
    res.status(404).json({ error: err.message });
    return;
  }
  res.status(500).json({
    error: err instanceof Error ? err.message : 'Billing operation failed.',
  });
}

export function createBillingRouter(options?: {
  store?: BillingStore;
  tokenVerifier?: TokenVerifier;
  fetchImpl?: typeof fetch;
}) {
  const store = options?.store || new BillingStore();
  const requireAuth = createFirebaseAuthMiddleware(options?.tokenVerifier);
  const fetchFn = options?.fetchImpl || fetch;

  const pendingSubStkMap = new BoundedCacheMap<string, PendingSubscriptionStk>({
    maxEntries: 10_000,
    ttlMs: 30 * 60 * 1000,
  });
  const pendingPaystackMap = new BoundedCacheMap<string, PendingPaystackSession>({
    maxEntries: 10_000,
    ttlMs: 30 * 60 * 1000,
  });

  const router = express.Router();

  function resolveTenantId(req: AuthedRequest, bodyTenantId?: string): string {
    const candidate = String(bodyTenantId || req.query.tenantId || '').trim();
    if (candidate) return candidate;
    return `tenant_${req.firebaseUser!.uid.slice(0, 16)}`;
  }

  // Public platform pricing schedule & cycle rules
  router.get('/api/billing/pricing', (_req, res) => {
    try {
      res.json({ pricingConfig: store.getPricingConfig() });
    } catch (err) {
      handleBillingError(res, err);
    }
  });

  // Sync current business tenant & evaluate expiry / entitlements
  router.post('/api/billing/tenant/sync', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const user = req.firebaseUser!;
      const body = (req.body || {}) as {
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
      };
      const snapshot = await store.syncTenant({
        tenantId: body.tenantId,
        pharmacyName: body.pharmacyName,
        industryId: body.industryId,
        billingCycle: body.billingCycle,
        ownerUid: user.uid,
        ownerName: user.name,
        ownerEmail: user.email,
        phone: body.phone,
        legacySubscription: body.legacySubscription,
      });
      res.json(snapshot);
    } catch (err) {
      handleBillingError(res, err);
    }
  });

  // Get live tenant entitlements & invoices
  router.get('/api/billing/entitlements', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const user = req.firebaseUser!;
      const tenantId = resolveTenantId(req);
      let snapshot;
      try {
        snapshot = store.getTenantSnapshot(tenantId);
      } catch (err) {
        if (err instanceof BillingNotFoundError) {
          snapshot = await store.syncTenant({
            tenantId,
            ownerUid: user.uid,
            ownerName: user.name,
            ownerEmail: user.email,
          });
        } else {
          throw err;
        }
      }
      res.json(snapshot);
    } catch (err) {
      handleBillingError(res, err);
    }
  });

  // Protected backend entitlement check
  router.post('/api/billing/protected/check-feature', requireAuth, (req: AuthedRequest, res) => {
    try {
      const { tenantId: rawTid, featureKey } = (req.body || {}) as {
        tenantId?: string;
        featureKey?: ProFeatureKey;
      };
      if (!featureKey || !(featureKey in PRO_FEATURE_LABELS)) {
        res.status(400).json({ error: 'Invalid feature key.' });
        return;
      }
      const tenantId = resolveTenantId(req, rawTid);
      const result = store.checkFeature(tenantId, featureKey);
      if (!result.allowed) {
        res.status(result.statusCode).json({
          allowed: false,
          error: result.reason,
          plan: result.tenant.plan,
          status: result.tenant.status,
        });
        return;
      }
      res.json({ allowed: true, plan: result.tenant.plan, status: result.tenant.status });
    } catch (err) {
      handleBillingError(res, err);
    }
  });

  // Protected report export authorization
  router.post('/api/reports/export-authorized', requireAuth, (req: AuthedRequest, res) => {
    try {
      const { tenantId: rawTid, format } = (req.body || {}) as {
        tenantId?: string;
        format?: string;
      };
      const tenantId = resolveTenantId(req, rawTid);
      const cleanFmt = String(format || 'csv').toLowerCase();
      if (cleanFmt === 'pdf' || cleanFmt === 'excel' || cleanFmt === 'xls' || cleanFmt === 'xlsx') {
        const result = store.checkFeature(tenantId, 'advanced_exports');
        if (!result.allowed) {
          res.status(result.statusCode).json({ allowed: false, error: result.reason });
          return;
        }
        res.json({ allowed: true, format: cleanFmt });
        return;
      }

      const { tenant } = store.getTenantSnapshot(tenantId);
      if (tenant.suspended) {
        res.status(403).json({
          allowed: false,
          error: 'This business workspace has been suspended by the platform administrator.',
        });
        return;
      }
      if (tenant.status === 'expired' || tenant.status === 'pending_payment' || tenant.status === 'cancelled') {
        res.status(402).json({
          allowed: false,
          error: 'Subscription inactive. Renew your plan to export reports.',
        });
        return;
      }
      res.json({ allowed: true, format: cleanFmt });
    } catch (err) {
      handleBillingError(res, err);
    }
  });

  // Protected branch limit enforcement (Standard = 1 branch max, Premium = multi-branch)
  router.post('/api/branches/authorize', requireAuth, (req: AuthedRequest, res) => {
    try {
      const { tenantId: rawTid, currentBranchCount } = (req.body || {}) as {
        tenantId?: string;
        currentBranchCount?: number;
      };
      const tenantId = resolveTenantId(req, rawTid);
      const { tenant, maxBranches, pricingConfig } = store.getTenantSnapshot(tenantId);

      if (tenant.suspended) {
        res.status(403).json({
          allowed: false,
          error: 'This business workspace has been suspended by the platform administrator.',
        });
        return;
      }
      if (tenant.status === 'expired' || tenant.status === 'pending_payment' || tenant.status === 'cancelled') {
        res.status(402).json({
          allowed: false,
          error: 'Subscription expired. Renew your plan to manage branches.',
        });
        return;
      }

      const count = Math.max(0, Number(currentBranchCount || 0));
      if (count >= maxBranches) {
        res.status(403).json({
          allowed: false,
          error: `Standard Plan includes 1 business branch. Upgrade to Premium Plan (KSh ${pricingConfig.premiumMonthlyKes.toLocaleString()}/month) for multi-branch management.`,
        });
        return;
      }
      res.json({ allowed: true, maxBranches });
    } catch (err) {
      handleBillingError(res, err);
    }
  });

  // Protected Priority Support ticket creation (Premium Plan only)
  router.post('/api/billing/support/priority', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const user = req.firebaseUser!;
      const { tenantId: rawTid, subject, message, priority } = (req.body || {}) as {
        tenantId?: string;
        subject?: string;
        message?: string;
        priority?: 'urgent' | 'normal';
      };
      const tenantId = resolveTenantId(req, rawTid);
      const check = store.checkFeature(tenantId, 'priority_support');
      if (!check.allowed) {
        res.status(check.statusCode).json({ error: check.reason });
        return;
      }
      if (!subject?.trim() || !message?.trim()) {
        res.status(400).json({ error: 'Support subject and message are required.' });
        return;
      }
      const ticket = await store.addPrioritySupportTicket({
        tenantId,
        requesterUid: user.uid,
        requesterEmail: user.email,
        subject,
        message,
        priority,
      });
      res.status(201).json({ ticket });
    } catch (err) {
      handleBillingError(res, err);
    }
  });

  // Tenant Downgrade (Premium -> Standard)
  router.post('/api/billing/subscription/downgrade', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const user = req.firebaseUser!;
      const { tenantId: rawTid } = (req.body || {}) as { tenantId?: string };
      const tenantId = resolveTenantId(req, rawTid);
      const tenant = await store.downgradeTenantPlan({
        tenantId,
        actorUid: user.uid,
        actorEmail: user.email,
      });
      const snapshot = store.getTenantSnapshot(tenantId);
      res.json({ ...snapshot, tenant });
    } catch (err) {
      handleBillingError(res, err);
    }
  });

  // Initiate Platform M-Pesa STK Push for Subscription (uses server MPESA_* secrets ONLY)
  router.post(
    '/api/billing/subscription/mpesa/stkpush',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const user = req.firebaseUser!;
        const { tenantId: rawTid, plan: rawPlan, billingCycle: rawCycle, phone } = (req.body || {}) as {
          tenantId?: string;
          plan?: string;
          billingCycle?: BillingCycleId;
          phone?: string;
        };
        const tenantId = resolveTenantId(req, rawTid);
        const plan = normalizePlanId(rawPlan);
        const pricing = store.getPricingConfig();
        const billingCycle = normalizeBillingCycle(rawCycle || pricing.defaultCycle);
        const amountKes = getPlanCyclePriceKes(plan, billingCycle, pricing);
        const normalizedPhone = normalizeKenyanPhone(String(phone || ''));
        if (!/^254[17]\d{8}$/.test(normalizedPhone)) {
          res.status(400).json({ error: 'Enter a valid M-Pesa phone number (e.g. 0712345678).' });
          return;
        }

        const consumerKey = process.env.MPESA_CONSUMER_KEY?.trim() || '';
        const consumerSecret = process.env.MPESA_CONSUMER_SECRET?.trim() || '';
        const shortCode = process.env.MPESA_SHORTCODE?.trim() || '';
        const platformTill = process.env.MPESA_TILL_NUMBER?.trim() || '9220781';
        const txType =
          process.env.MPESA_TRANSACTION_TYPE === 'CustomerPayBillOnline'
            ? 'CustomerPayBillOnline'
            : 'CustomerBuyGoodsOnline';
        const partyB = txType === 'CustomerBuyGoodsOnline' ? platformTill : shortCode;
        const passkey = process.env.MPESA_PASSKEY?.trim() || '';
        const env = process.env.MPESA_ENV === 'production' ? 'production' : 'sandbox';

        if (!consumerKey || !consumerSecret || !shortCode || !passkey) {
          res.json({
            configured: false,
            mode: 'manual_till',
            plan,
            billingCycle,
            amountKes,
            phone: normalizedPhone,
            message: `M-Pesa STK Push is awaiting Daraja credentials on the server. Pay via Paystack or submit your M-Pesa confirmation code below after payment.`,
          });
          return;
        }

        const baseUrl = getDarajaBaseUrl(env);
        const authToken = Buffer.from(`${consumerKey}:${consumerSecret}`).toString('base64');
        const tokenRes = await fetchFn(
          `${baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
          { headers: { Authorization: `Basic ${authToken}` }, signal: AbortSignal.timeout(12000) }
        );
        if (!tokenRes.ok) {
          res.status(502).json({ error: 'Platform Daraja authentication failed.' });
          return;
        }
        const tokenJson = (await tokenRes.json()) as { access_token: string };
        const timestamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
        const password = Buffer.from(`${shortCode}${passkey}${timestamp}`).toString('base64');
        const callbackUrl = resolveSafeCallbackUrl(process.env.MPESA_CALLBACK_URL);

        const stkRes = await fetchFn(`${baseUrl}/mpesa/stkpush/v1/processrequest`, {
          method: 'POST',
          signal: AbortSignal.timeout(15000),
          headers: {
            Authorization: `Bearer ${tokenJson.access_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            BusinessShortCode: shortCode,
            Password: password,
            Timestamp: timestamp,
            TransactionType: txType,
            Amount: amountKes,
            PartyA: normalizedPhone,
            PartyB: partyB,
            PhoneNumber: normalizedPhone,
            CallBackURL: callbackUrl,
            AccountReference: `IP-${plan.slice(0, 4).toUpperCase()}`,
            TransactionDesc: `Insight POS ${billingCycle}`,
          }),
        });

        const stkData = (await stkRes.json()) as {
          CheckoutRequestID?: string;
          ResponseCode?: string;
          CustomerMessage?: string;
          errorMessage?: string;
        };

        if (!stkRes.ok || stkData.ResponseCode !== '0' || !stkData.CheckoutRequestID) {
          await store.recordFailedPayment({
            tenantId,
            plan,
            billingCycle,
            amountKes,
            paymentMethod: 'mpesa',
            paymentReference: `STK-ERR-${Date.now().toString(36).toUpperCase()}`,
            phone: normalizedPhone,
            failureReason:
              stkData.errorMessage || stkData.CustomerMessage || 'Safaricom STK Push rejected.',
            actorUid: user.uid,
            actorEmail: user.email,
          });
          res.status(502).json({
            error: stkData.errorMessage || stkData.CustomerMessage || 'Safaricom STK Push rejected.',
          });
          return;
        }

        pendingSubStkMap.set(stkData.CheckoutRequestID, {
          checkoutRequestId: stkData.CheckoutRequestID,
          tenantId,
          plan,
          billingCycle,
          phone: normalizedPhone,
          amountKes,
          actorUid: user.uid,
          actorEmail: user.email,
          status: 'pending',
          resultDesc: 'Awaiting M-Pesa PIN confirmation on customer phone.',
          updatedAt: Date.now(),
        });

        res.json({
          configured: true,
          mode: 'daraja_stk',
          checkoutRequestId: stkData.CheckoutRequestID,
          plan,
          billingCycle,
          amountKes,
          phone: normalizedPhone,
          message: stkData.CustomerMessage || 'Enter M-Pesa PIN on your phone to complete subscription payment.',
        });
      } catch (err) {
        handleBillingError(res, err);
      }
    }
  );

  // Verify M-Pesa STK Push Payment via Daraja Query or Callback Cache (NEVER client self-trust)
  router.post(
    '/api/billing/subscription/mpesa/verify',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const user = req.firebaseUser!;
        const { tenantId: rawTid, checkoutRequestId } = (req.body || {}) as {
          tenantId?: string;
          checkoutRequestId?: string;
        };
        const cleanId = String(checkoutRequestId || '').trim();
        if (!cleanId) {
          res.status(400).json({ error: 'CheckoutRequestID is required.' });
          return;
        }

        const session = pendingSubStkMap.get(cleanId);
        if (!session || session.tenantId !== resolveTenantId(req, rawTid)) {
          res.status(404).json({ error: 'STK session not found for this business tenant.' });
          return;
        }

        if (session.status === 'completed') {
          const receiptRef = session.mpesaReceiptNumber || cleanId;
          const activated = await store.activateOrRenewVerifiedPayment({
            tenantId: session.tenantId,
            plan: session.plan,
            billingCycle: session.billingCycle,
            amountKes: session.amountKes,
            paymentMethod: 'mpesa',
            paymentReference: receiptRef,
            checkoutRequestId: cleanId,
            phone: session.phone,
            verifiedBy: 'daraja',
            actorUid: user.uid,
            actorEmail: user.email,
          });
          res.json({
            status: 'completed',
            verified: true,
            payment: activated.payment,
            ...store.getTenantSnapshot(session.tenantId),
          });
          return;
        }

        if (session.status === 'failed') {
          res.status(400).json({
            status: 'failed',
            verified: false,
            error: session.resultDesc || 'M-Pesa payment was cancelled or failed.',
          });
          return;
        }

        const consumerKey = process.env.MPESA_CONSUMER_KEY?.trim() || '';
        const consumerSecret = process.env.MPESA_CONSUMER_SECRET?.trim() || '';
        const shortCode = process.env.MPESA_SHORTCODE?.trim() || '';
        const passkey = process.env.MPESA_PASSKEY?.trim() || '';
        const env = process.env.MPESA_ENV === 'production' ? 'production' : 'sandbox';

        if (!consumerKey || !consumerSecret || !shortCode || !passkey) {
          res.json({
            status: 'pending',
            verified: false,
            resultDesc: 'Platform Daraja API not configured — submit your manual M-Pesa code instead.',
          });
          return;
        }

        const baseUrl = getDarajaBaseUrl(env);
        const authToken = Buffer.from(`${consumerKey}:${consumerSecret}`).toString('base64');
        const tokenRes = await fetchFn(
          `${baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
          { headers: { Authorization: `Basic ${authToken}` }, signal: AbortSignal.timeout(12000) }
        );
        if (!tokenRes.ok) {
          res.status(502).json({ status: 'pending', verified: false, error: 'Daraja auth failed.' });
          return;
        }
        const tokenJson = (await tokenRes.json()) as { access_token: string };
        const timestamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
        const password = Buffer.from(`${shortCode}${passkey}${timestamp}`).toString('base64');

        const qRes = await fetchFn(`${baseUrl}/mpesa/stkpushquery/v1/query`, {
          method: 'POST',
          signal: AbortSignal.timeout(15000),
          headers: {
            Authorization: `Bearer ${tokenJson.access_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            BusinessShortCode: shortCode,
            Password: password,
            Timestamp: timestamp,
            CheckoutRequestID: cleanId,
          }),
        });

        const qJson = (await qRes.json()) as {
          ResultCode?: string | number;
          ResultDesc?: string;
          errorCode?: string;
          errorMessage?: string;
        };

        if (qJson.errorCode === '500.001.1001' || qJson.ResultCode === undefined) {
          res.json({
            status: 'pending',
            verified: false,
            resultDesc: qJson.errorMessage || 'Customer still entering M-Pesa PIN.',
          });
          return;
        }

        if (String(qJson.ResultCode) === '0') {
          session.status = 'completed';
          session.resultDesc = qJson.ResultDesc || 'Payment confirmed by Safaricom M-Pesa.';
          session.updatedAt = Date.now();
          const receiptRef = session.mpesaReceiptNumber || cleanId;
          const activated = await store.activateOrRenewVerifiedPayment({
            tenantId: session.tenantId,
            plan: session.plan,
            billingCycle: session.billingCycle,
            amountKes: session.amountKes,
            paymentMethod: 'mpesa',
            paymentReference: receiptRef,
            checkoutRequestId: cleanId,
            phone: session.phone,
            verifiedBy: 'daraja',
            actorUid: user.uid,
            actorEmail: user.email,
          });
          res.json({
            status: 'completed',
            verified: true,
            payment: activated.payment,
            ...store.getTenantSnapshot(session.tenantId),
          });
          return;
        }

        session.status = 'failed';
        session.resultDesc = qJson.ResultDesc || 'M-Pesa payment cancelled or failed.';
        session.updatedAt = Date.now();
        await store.recordFailedPayment({
          tenantId: session.tenantId,
          plan: session.plan,
          billingCycle: session.billingCycle,
          amountKes: session.amountKes,
          paymentMethod: 'mpesa',
          paymentReference: cleanId,
          checkoutRequestId: cleanId,
          phone: session.phone,
          failureReason: session.resultDesc,
          actorUid: user.uid,
          actorEmail: user.email,
        });
        res.status(400).json({
          status: 'failed',
          verified: false,
          error: session.resultDesc,
        });
      } catch (err) {
        handleBillingError(res, err);
      }
    }
  );

  // Manual M-Pesa confirmation code submission -> recorded as pending_verification (NEVER auto-activates)
  router.post(
    '/api/billing/subscription/mpesa/submit-reference',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const user = req.firebaseUser!;
        const {
          tenantId: rawTid,
          plan: rawPlan,
          billingCycle: rawCycle,
          paymentReference,
          phone,
          billingEmail,
        } = (req.body || {}) as {
          tenantId?: string;
          plan?: string;
          billingCycle?: BillingCycleId;
          paymentReference?: string;
          phone?: string;
          billingEmail?: string;
        };
        const tenantId = resolveTenantId(req, rawTid);
        const plan = normalizePlanId(rawPlan);
        const billingCycle = normalizeBillingCycle(rawCycle || store.getPricingConfig().defaultCycle);
        const cleanEmail = String(billingEmail || user.email).trim().toLowerCase();
        const payment = await store.submitPendingManualPayment({
          tenantId,
          plan,
          billingCycle,
          paymentReference: String(paymentReference || ''),
          phone: String(phone || OWNER_BILLING_MPESA),
          ownerEmail: cleanEmail,
          actorUid: user.uid,
        });
        res.status(202).json({
          status: 'pending_verification',
          payment,
          message: `Receipt ${payment.paymentReference} submitted and queued for verification. Your subscription activates as soon as the M-Pesa code is verified.`,
          ...store.getTenantSnapshot(tenantId),
        });
      } catch (err) {
        handleBillingError(res, err);
      }
    }
  );

  // Initialize Paystack Multi-Cycle Subscription Checkout
  router.post(
    '/api/billing/subscription/paystack/initialize',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const user = req.firebaseUser!;
        const {
          tenantId: rawTid,
          email,
          plan: rawPlan,
          billingCycle: rawCycle,
          callbackUrl,
        } = (req.body || {}) as {
          tenantId?: string;
          email?: string;
          plan?: string;
          billingCycle?: BillingCycleId;
          callbackUrl?: string;
        };
        const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
        if (!secretKey) {
          res.status(400).json({
            configured: false,
            error: 'Paystack gateway is not configured on this server. Use M-Pesa STK Push instead.',
          });
          return;
        }
        const cleanEmail = String(email || user.email).trim().toLowerCase();
        if (!isValidEmail(cleanEmail)) {
          res.status(400).json({ error: 'Enter a valid billing email address.' });
          return;
        }
        const plan = normalizePlanId(rawPlan);
        const pricing = store.getPricingConfig();
        const billingCycle = normalizeBillingCycle(rawCycle || pricing.defaultCycle);
        const amountKes = getPlanCyclePriceKes(plan, billingCycle, pricing);
        const amountKobo = amountKes * 100;
        const tenantId = resolveTenantId(req, rawTid);
        const safeCallback = resolveSafePaystackCallback(callbackUrl);

        const initRes = await fetchFn('https://api.paystack.co/transaction/initialize', {
          method: 'POST',
          signal: AbortSignal.timeout(12000),
          headers: {
            Authorization: `Bearer ${secretKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email: cleanEmail,
            amount: amountKobo,
            currency: 'KES',
            channels: ['card', 'mobile_money', 'bank'],
            ...(safeCallback ? { callback_url: safeCallback } : {}),
            metadata: {
              plan,
              billingCycle,
              tenantId,
              product: 'Insight POS',
            },
          }),
        });

        const initJson = (await initRes.json()) as {
          status?: boolean;
          message?: string;
          data?: { authorization_url?: string; reference?: string };
        };

        if (!initRes.ok || !initJson.status || !initJson.data?.authorization_url || !initJson.data?.reference) {
          res.status(502).json({
            error: initJson.message || 'Paystack checkout initialization failed.',
          });
          return;
        }

        pendingPaystackMap.set(initJson.data.reference, {
          reference: initJson.data.reference,
          tenantId,
          plan,
          billingCycle,
          billingEmail: cleanEmail,
          actorUid: user.uid,
          actorEmail: user.email,
          createdAt: Date.now(),
        });

        res.json({
          configured: true,
          authorizationUrl: initJson.data.authorization_url,
          reference: initJson.data.reference,
          amountKes,
          plan,
          billingCycle,
        });
      } catch (err) {
        handleBillingError(res, err);
      }
    }
  );

  // Verify Paystack Subscription Payment & Activate/Renew Cycle
  router.get(
    '/api/billing/subscription/paystack/verify/:reference',
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const user = req.firebaseUser!;
        const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
        if (!secretKey) {
          res.status(400).json({ verified: false, error: 'PAYSTACK_SECRET_KEY is not configured.' });
          return;
        }
        const reference = String(req.params.reference || '').trim();
        if (!/^[a-zA-Z0-9._-]{4,120}$/.test(reference)) {
          res.status(400).json({ verified: false, error: 'Invalid Paystack transaction reference.' });
          return;
        }
        const tenantId = resolveTenantId(req);

        const verifyRes = await fetchFn(
          `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
          {
            signal: AbortSignal.timeout(12000),
            headers: { Authorization: `Bearer ${secretKey}` },
          }
        );

        const verifyJson = (await verifyRes.json()) as {
          status?: boolean;
          message?: string;
          data?: {
            status?: string;
            reference?: string;
            amount?: number;
            currency?: string;
            channel?: string;
            paid_at?: string;
            metadata?: { plan?: string; billingCycle?: string; tenantId?: string };
            customer?: { email?: string };
          };
        };

        const data = verifyJson.data;
        const pendingSession = pendingPaystackMap.get(reference);
        const pricing = store.getPricingConfig();
        const targetCycle = normalizeBillingCycle(
          data?.metadata?.billingCycle || pendingSession?.billingCycle || pricing.defaultCycle
        );
        const targetPlan = normalizePlanId(
          data?.metadata?.plan ||
            pendingSession?.plan ||
            (Number(data?.amount || 0) >= pricing.premiumMonthlyKes * 100 ? 'premium' : 'standard')
        );

        if (!verifyRes.ok || !verifyJson.status || !data || data.status !== 'success') {
          const failureReason = data?.status
            ? `Payment status is "${data.status}".`
            : verifyJson.message || 'Paystack verification failed.';
          await store.recordFailedPayment({
            tenantId,
            plan: targetPlan,
            billingCycle: targetCycle,
            amountKes: getPlanCyclePriceKes(targetPlan, targetCycle, pricing),
            paymentMethod: 'paystack',
            paymentReference: reference,
            failureReason,
            actorUid: user.uid,
            actorEmail: user.email,
          });
          res.status(400).json({ verified: false, error: failureReason });
          return;
        }

        if (data.currency !== 'KES') {
          res.status(400).json({ verified: false, error: 'Invalid payment currency.' });
          return;
        }

        const amountPaidKes = Math.round(Number(data.amount || 0) / 100);
        const activated = await store.activateOrRenewVerifiedPayment({
          tenantId: pendingSession?.tenantId || tenantId,
          plan: targetPlan,
          billingCycle: targetCycle,
          amountKes: amountPaidKes,
          paymentMethod: 'paystack',
          paymentReference: data.reference || reference,
          ownerEmail: data.customer?.email || pendingSession?.billingEmail || user.email,
          verifiedBy: 'paystack',
          actorUid: user.uid,
          actorEmail: user.email,
        });
        pendingPaystackMap.delete(reference);

        res.json({
          verified: true,
          reference: activated.payment.paymentReference,
          plan: activated.tenant.plan,
          billingCycle: activated.tenant.billingCycle,
          amountKes: amountPaidKes,
          channel: data.channel || 'paystack',
          payment: activated.payment,
          ...store.getTenantSnapshot(activated.tenant.tenantId),
        });
      } catch (err) {
        handleBillingError(res, err);
      }
    }
  );

  // --- Super Admin Billing Management Endpoints (revivalthuranira@gmail.com ONLY) ---
  router.get(
    '/api/super-admin/billing/overview',
    requireAuth,
    requireSuperAdmin,
    (_req, res) => {
      try {
        res.json(store.getSuperAdminOverview());
      } catch (err) {
        handleBillingError(res, err);
      }
    }
  );

  router.post(
    '/api/super-admin/billing/pricing',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res) => {
      try {
        const user = req.firebaseUser!;
        const body = (req.body || {}) as Partial<PlatformPricingConfig>;
        const pricingConfig = await store.updatePricingConfig(body, user.uid, user.email);
        res.json({ pricingConfig, overview: store.getSuperAdminOverview() });
      } catch (err) {
        handleBillingError(res, err);
      }
    }
  );

  router.post(
    '/api/super-admin/billing/tenants',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res) => {
      try {
        const user = req.firebaseUser!;
        const { pharmacyName, industryId, ownerEmail, ownerName, phone, plan, billingCycle } =
          (req.body || {}) as {
            pharmacyName?: string;
            industryId?: IndustryId;
            ownerEmail?: string;
            ownerName?: string;
            phone?: string;
            plan?: string;
            billingCycle?: BillingCycleId;
          };
        if (!pharmacyName?.trim() || !ownerEmail || !isValidEmail(ownerEmail.trim())) {
          res.status(400).json({ error: 'Valid business name and owner email are required.' });
          return;
        }
        const tenant = await store.registerTenantByAdmin({
          pharmacyName,
          industryId,
          ownerEmail,
          ownerName: ownerName || pharmacyName,
          phone,
          plan: normalizePlanId(plan),
          billingCycle: billingCycle ? normalizeBillingCycle(billingCycle) : undefined,
          actorUid: user.uid,
          actorEmail: user.email,
        });
        res.status(201).json({ tenant, overview: store.getSuperAdminOverview() });
      } catch (err) {
        handleBillingError(res, err);
      }
    }
  );

  router.post(
    '/api/super-admin/billing/tenants/:tenantId/manage',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res) => {
      try {
        const user = req.firebaseUser!;
        const tenantId = String(req.params.tenantId || '').trim();
        const { operation, plan, billingCycle, customDays, notes } = (req.body || {}) as {
          operation?:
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
          plan?: string;
          billingCycle?: BillingCycleId;
          customDays?: number;
          notes?: string;
        };
        const validOps = [
          'activate',
          'renew',
          'upgrade',
          'downgrade',
          'mark_expired',
          'suspend',
          'unsuspend',
          'grant_lifetime',
          'revoke_lifetime',
          'extend_days',
          'grant_online',
          'extend_online',
          'grant_online_lifetime',
          'revoke_online',
        ];
        if (!operation || !validOps.includes(operation)) {
          res.status(400).json({ error: 'Invalid subscription management operation.' });
          return;
        }
        const tenant = await store.adminManageTenant({
          tenantId,
          operation,
          plan: plan ? normalizePlanId(plan) : undefined,
          billingCycle: billingCycle ? normalizeBillingCycle(billingCycle) : undefined,
          customDays: customDays !== undefined ? Number(customDays) : undefined,
          notes,
          actorUid: user.uid,
          actorEmail: user.email,
        });
        res.json({ tenant, overview: store.getSuperAdminOverview() });
      } catch (err) {
        handleBillingError(res, err);
      }
    }
  );

  router.post(
    '/api/super-admin/billing/payments/:paymentId/resolve',
    requireAuth,
    requireSuperAdmin,
    async (req: AuthedRequest, res) => {
      try {
        const user = req.firebaseUser!;
        const paymentId = String(req.params.paymentId || '').trim();
        const { resolution, reason } = (req.body || {}) as {
          resolution?: 'approve' | 'reject';
          reason?: string;
        };
        if (resolution !== 'approve' && resolution !== 'reject') {
          res.status(400).json({ error: 'Resolution must be "approve" or "reject".' });
          return;
        }
        const result = await store.adminResolvePayment({
          paymentId,
          resolution,
          reason,
          actorUid: user.uid,
          actorEmail: user.email,
        });
        res.json({ ...result, overview: store.getSuperAdminOverview() });
      } catch (err) {
        handleBillingError(res, err);
      }
    }
  );

  router.post(
    '/api/super-admin/workspace/reset',
    requireAuth,
    requireSuperAdmin,
    async (_req, res) => {
      try {
        pendingSubStkMap.clear();
        pendingPaystackMap.clear();
        const stats = await store.resetAllData();
        res.json({
          reset: true,
          ...stats,
          overview: store.getSuperAdminOverview(),
        });
      } catch (err) {
        handleBillingError(res, err);
      }
    }
  );

  async function processSubscriptionMpesaCallback(cb: {
    CheckoutRequestID?: string;
    ResultCode?: number;
    ResultDesc?: string;
    receiptCode?: string;
  }) {
    if (!cb.CheckoutRequestID) return;
    const session = pendingSubStkMap.get(cb.CheckoutRequestID);
    if (!session) return;

    if (Number(cb.ResultCode) === 0) {
      session.status = 'completed';
      session.mpesaReceiptNumber = cb.receiptCode;
      session.resultDesc = cb.ResultDesc || 'Payment confirmed.';
      session.updatedAt = Date.now();
      try {
        await store.activateOrRenewVerifiedPayment({
          tenantId: session.tenantId,
          plan: session.plan,
          billingCycle: session.billingCycle,
          amountKes: session.amountKes,
          paymentMethod: 'mpesa',
          paymentReference: cb.receiptCode || cb.CheckoutRequestID,
          checkoutRequestId: cb.CheckoutRequestID,
          phone: session.phone,
          verifiedBy: 'daraja',
          actorUid: session.actorUid,
          actorEmail: session.actorEmail,
        });
      } catch {
        // Ignore duplicate if verify endpoint already settled it
      }
    } else {
      session.status = 'failed';
      session.resultDesc = cb.ResultDesc || 'M-Pesa transaction failed.';
      session.updatedAt = Date.now();
      await store.recordFailedPayment({
        tenantId: session.tenantId,
        plan: session.plan,
        billingCycle: session.billingCycle,
        amountKes: session.amountKes,
        paymentMethod: 'mpesa',
        paymentReference: cb.CheckoutRequestID,
        checkoutRequestId: cb.CheckoutRequestID,
        phone: session.phone,
        failureReason: session.resultDesc,
        actorUid: session.actorUid,
        actorEmail: session.actorEmail,
      });
    }
  }

  return {
    router,
    store,
    requireAuth,
    resolveTenantId,
    processSubscriptionMpesaCallback,
  };
}
