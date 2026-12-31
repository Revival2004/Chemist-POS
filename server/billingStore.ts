import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { IndustryId } from '../src/lib/industryRegistry.ts';
import {
  addDaysToDateStr,
  computeDaysRemaining,
  computeSubscriptionStatus,
  DEFAULT_FREE_TRIAL_DAYS,
  DEFAULT_FREE_TRIAL_REF,
  DEFAULT_PLATFORM_PRICING,
  getCycleDurationDays,
  getExpiryNotificationStage,
  getMaxBranchesForSubscription,
  getPlanCyclePriceKes,
  getPromoFreeTrialForEmail,
  hasFeatureAccess,
  isLifetimeExpiry,
  isLifetimeOwnerEmail,
  isSubscriptionOperational,
  LIFETIME_EXPIRY_DATE,
  MONTHLY_CYCLE_DAYS,
  normalizeBillingCycle,
  normalizePlanId,
  PLAN_CATALOG,
  PRO_FEATURE_LABELS,
  SUPER_ADMIN_EMAIL,
  toIsoDateStr,
  type ExpiryReminderStage,
  type ProFeatureKey,
  type SubscriptionPlanId,
  type SubscriptionStatus,
} from '../src/lib/subscriptionPolicy.ts';
import type {
  AdminBillingAuditEntry,
  BillingCycleId,
  PlatformPricingConfig,
  SubscriptionPaymentRecord,
  SuperAdminBillingOverview,
  TenantAccount,
} from '../src/types/pharmacy.ts';

export interface PrioritySupportTicket {
  id: string;
  tenantId: string;
  pharmacyName: string;
  requesterUid: string;
  requesterEmail: string;
  subject: string;
  message: string;
  priority: 'urgent' | 'normal';
  status: 'open' | 'resolved';
  createdAt: string;
}

export interface BillingLedgerState {
  pricingConfig: PlatformPricingConfig;
  tenants: Record<string, TenantAccount>;
  payments: SubscriptionPaymentRecord[];
  auditLogs: AdminBillingAuditEntry[];
  priorityTickets: PrioritySupportTicket[];
}

export class DuplicatePaymentError extends Error {
  statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = 'DuplicatePaymentError';
  }
}

export class BillingValidationError extends Error {
  statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'BillingValidationError';
  }
}

export class BillingNotFoundError extends Error {
  statusCode = 404;
  constructor(message: string) {
    super(message);
    this.name = 'BillingNotFoundError';
  }
}

const EPHEMERAL_ENTITLEMENT_SECRET = crypto.randomBytes(32).toString('hex');

function getSigningSecret(): string {
  return process.env.BILLING_TOKEN_SECRET?.trim() || EPHEMERAL_ENTITLEMENT_SECRET;
}

function sanitizePriceKes(val: unknown, fallback: number): number {
  const num = Math.round(Number(val));
  if (!Number.isFinite(num) || num < 100 || num > 500000) return fallback;
  return num;
}

export class BillingStore {
  private filePath: string;
  private state: BillingLedgerState;
  private nowFn: () => Date;

  // O(1) lookup indexes for 10,000+ tenant scale
  private activeRefIndex = new Map<string, string>(); // uppercase ref -> invoiceNumber
  private activeCheckoutIndex = new Map<string, string>(); // uppercase checkoutRequestId -> invoiceNumber
  private paymentsByTenantIndex = new Map<string, SubscriptionPaymentRecord[]>();
  private paymentByIdIndex = new Map<string, SubscriptionPaymentRecord>();
  private paymentSeq = 1000;

  // Coalesced atomic write state (batches concurrent writes cleanly)
  private writeInFlight = false;
  private writeDirty = false;
  private persistWaiters: Array<{ resolve: () => void; reject: (err: unknown) => void }> = [];

  constructor(options?: { filePath?: string; nowFn?: () => Date }) {
    this.filePath =
      options?.filePath ||
      process.env.BILLING_LEDGER_PATH?.trim() ||
      path.resolve(process.cwd(), '.data', 'billing-ledger.json');
    this.nowFn = options?.nowFn || (() => new Date());
    this.state = this.loadState();
    this.rebuildIndexes();
  }

  private rebuildIndexes() {
    this.activeRefIndex.clear();
    this.activeCheckoutIndex.clear();
    this.paymentsByTenantIndex.clear();
    this.paymentByIdIndex.clear();
    this.paymentSeq = 1000 + this.state.payments.length;

    for (const p of this.state.payments) {
      this.paymentByIdIndex.set(p.id, p);
      let list = this.paymentsByTenantIndex.get(p.tenantId);
      if (!list) {
        list = [];
        this.paymentsByTenantIndex.set(p.tenantId, list);
      }
      list.push(p);
      this.syncPaymentActiveIndex(p);
    }
  }

  private syncPaymentActiveIndex(p: SubscriptionPaymentRecord) {
    const cleanRef = String(p.paymentReference || '').trim().toUpperCase();
    const cleanChk = String(p.checkoutRequestId || '').trim().toUpperCase();
    const isActive = p.status === 'paid' || p.status === 'pending_verification';

    if (isActive) {
      if (cleanRef) this.activeRefIndex.set(cleanRef, p.invoiceNumber);
      if (cleanChk) this.activeCheckoutIndex.set(cleanChk, p.invoiceNumber);
    } else {
      if (cleanRef && this.activeRefIndex.get(cleanRef) === p.invoiceNumber) {
        this.activeRefIndex.delete(cleanRef);
      }
      if (cleanChk && this.activeCheckoutIndex.get(cleanChk) === p.invoiceNumber) {
        this.activeCheckoutIndex.delete(cleanChk);
      }
    }
  }

  private recordPayment(payment: SubscriptionPaymentRecord) {
    this.state.payments.unshift(payment);
    this.paymentByIdIndex.set(payment.id, payment);
    let list = this.paymentsByTenantIndex.get(payment.tenantId);
    if (!list) {
      list = [];
      this.paymentsByTenantIndex.set(payment.tenantId, list);
    }
    list.unshift(payment);
    this.syncPaymentActiveIndex(payment);
  }

  private todayStr(): string {
    return toIsoDateStr(this.nowFn());
  }

  private nowIso(): string {
    return this.nowFn().toISOString();
  }

  private loadState(): BillingLedgerState {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<BillingLedgerState>;
        return {
          pricingConfig: {
            ...DEFAULT_PLATFORM_PRICING,
            ...(parsed.pricingConfig || {}),
          },
          tenants: parsed.tenants || {},
          payments: Array.isArray(parsed.payments) ? parsed.payments : [],
          auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
          priorityTickets: Array.isArray(parsed.priorityTickets) ? parsed.priorityTickets : [],
        };
      }
    } catch {
      // Recover cleanly with empty ledger if corrupt
    }
    return {
      pricingConfig: { ...DEFAULT_PLATFORM_PRICING },
      tenants: {},
      payments: [],
      auditLogs: [],
      priorityTickets: [],
    };
  }

  private persist(): Promise<void> {
    this.writeDirty = true;
    return new Promise<void>((resolve, reject) => {
      this.persistWaiters.push({ resolve, reject });
      if (!this.writeInFlight) {
        void this.drainPersistLoop();
      }
    });
  }

  private async drainPersistLoop(): Promise<void> {
    this.writeInFlight = true;
    const dir = path.dirname(this.filePath);
    while (this.writeDirty) {
      this.writeDirty = false;
      const batchWaiters = this.persistWaiters;
      this.persistWaiters = [];
      try {
        // Compact JSON cuts payload size ~45% and accelerates serialization under high load
        const snapshot = JSON.stringify(this.state);
        await fs.promises.mkdir(dir, { recursive: true });
        const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
        await fs.promises.writeFile(tmpPath, snapshot, 'utf8');
        await fs.promises.rename(tmpPath, this.filePath);
        for (const w of batchWaiters) w.resolve();
      } catch (err) {
        for (const w of batchWaiters) w.reject(err);
      }
    }
    this.writeInFlight = false;
  }

  async flush(): Promise<void> {
    if (this.writeDirty || this.writeInFlight) {
      await this.persist();
    }
  }

  getPricingConfig(): PlatformPricingConfig {
    return { ...this.state.pricingConfig };
  }

  async updatePricingConfig(
    input: Partial<PlatformPricingConfig>,
    actorUid: string,
    actorEmail: string
  ): Promise<PlatformPricingConfig> {
    const cur = this.state.pricingConfig;
    const next: PlatformPricingConfig = {
      standardMonthlyKes: sanitizePriceKes(input.standardMonthlyKes, cur.standardMonthlyKes),
      standardAnnualKes: sanitizePriceKes(input.standardAnnualKes, cur.standardAnnualKes),
      premiumMonthlyKes: sanitizePriceKes(input.premiumMonthlyKes, cur.premiumMonthlyKes),
      premiumAnnualKes: sanitizePriceKes(input.premiumAnnualKes, cur.premiumAnnualKes),
      standard3yKes: sanitizePriceKes(input.standard3yKes, cur.standard3yKes),
      standard4yKes: sanitizePriceKes(input.standard4yKes, cur.standard4yKes),
      standard5yKes: sanitizePriceKes(input.standard5yKes, cur.standard5yKes),
      premium3yKes: sanitizePriceKes(input.premium3yKes, cur.premium3yKes),
      premium4yKes: sanitizePriceKes(input.premium4yKes, cur.premium4yKes),
      premium5yKes: sanitizePriceKes(input.premium5yKes, cur.premium5yKes),
      multiYearEnabled:
        typeof input.multiYearEnabled === 'boolean'
          ? input.multiYearEnabled
          : cur.multiYearEnabled,
      gracePeriodDays:
        input.gracePeriodDays !== undefined
          ? Math.max(0, Math.min(90, Math.floor(Number(input.gracePeriodDays) || 0)))
          : cur.gracePeriodDays,
      defaultCycle: input.defaultCycle
        ? normalizeBillingCycle(input.defaultCycle)
        : cur.defaultCycle,
      updatedAt: this.nowIso(),
      updatedByEmail: actorEmail,
    };

    this.state.pricingConfig = next;
    this.appendAudit({
      tenantId: 'platform_pricing',
      pharmacyName: 'Insight POS Platform',
      action: 'platform_pricing_updated',
      details: `Standard KSh ${next.standardMonthlyKes}/mo · KSh ${next.standardAnnualKes}/yr | Premium KSh ${next.premiumMonthlyKes}/mo · KSh ${next.premiumAnnualKes}/yr | Grace ${next.gracePeriodDays}d`,
      actorUid,
      actorEmail,
    });
    await this.persist();
    return next;
  }

  private evaluateTenant(tenant: TenantAccount): TenantAccount {
    const today = this.todayStr();
    const isOwnerLifetime = isLifetimeOwnerEmail(tenant.ownerEmail);
    const isLifetime = isOwnerLifetime || Boolean(tenant.isLifetime);
    const normalizedPlan: SubscriptionPlanId = isLifetime ? 'premium' : normalizePlanId(tenant.plan);
    const normalizedCycle = normalizeBillingCycle(
      tenant.billingCycle || this.state.pricingConfig.defaultCycle
    );
    const monthlyPriceKes = getPlanCyclePriceKes(
      normalizedPlan,
      'monthly',
      this.state.pricingConfig
    );
    const cyclePriceKes = getPlanCyclePriceKes(
      normalizedPlan,
      normalizedCycle,
      this.state.pricingConfig
    );

    if (isLifetime) {
      return {
        ...tenant,
        plan: 'premium',
        billingCycle: normalizedCycle,
        monthlyPriceKes,
        cyclePriceKes,
        status: 'active',
        suspended: false,
        expiryDate: LIFETIME_EXPIRY_DATE,
        daysRemaining: 99999,
        isLifetime: true,
        insightOnlineStatus: isOwnerLifetime
          ? 'active'
          : tenant.insightOnlineLifetime
          ? 'active'
          : tenant.insightOnlineStatus === 'suspended'
          ? 'suspended'
          : tenant.insightOnlineExpiryDate
          ? tenant.insightOnlineExpiryDate >= today
            ? 'active'
            : 'expired'
          : 'inactive',
        insightOnlineExpiryDate:
          isOwnerLifetime || tenant.insightOnlineLifetime
            ? LIFETIME_EXPIRY_DATE
            : tenant.insightOnlineExpiryDate,
        insightOnlineLifetime: isOwnerLifetime || Boolean(tenant.insightOnlineLifetime),
      };
    }

    const cleanExpiry =
      tenant.expiryDate && !isLifetimeExpiry(tenant.expiryDate)
        ? tenant.expiryDate
        : today;
    const daysRemaining = computeDaysRemaining(cleanExpiry, today, false);
    const status = computeSubscriptionStatus({
      expiryDate: cleanExpiry,
      status: tenant.status,
      referenceDateStr: today,
      gracePeriodDays: this.state.pricingConfig.gracePeriodDays,
      suspended: Boolean(tenant.suspended),
      allowLifetime: false,
    });

    let insightOnlineStatus: TenantAccount['insightOnlineStatus'] =
      tenant.insightOnlineStatus || 'inactive';
    let insightOnlineExpiryDate = tenant.insightOnlineExpiryDate;
    const insightOnlineLifetime = Boolean(tenant.insightOnlineLifetime);

    if (insightOnlineLifetime) {
      insightOnlineStatus = 'active';
      insightOnlineExpiryDate = LIFETIME_EXPIRY_DATE;
    } else if (insightOnlineStatus === 'suspended') {
      // Keep explicit suspension until Super Admin re-grants or extends
    } else if (insightOnlineExpiryDate) {
      if (isLifetimeExpiry(insightOnlineExpiryDate)) {
        insightOnlineStatus = 'active';
      } else {
        insightOnlineStatus = insightOnlineExpiryDate >= today ? 'active' : 'expired';
      }
    }

    return {
      ...tenant,
      plan: normalizedPlan,
      billingCycle: normalizedCycle,
      monthlyPriceKes,
      cyclePriceKes,
      expiryDate: cleanExpiry,
      daysRemaining,
      status,
      isLifetime: false,
      insightOnlineStatus,
      insightOnlineExpiryDate,
      insightOnlineLifetime,
    };
  }

  private appendAudit(entry: Omit<AdminBillingAuditEntry, 'id' | 'createdAt'>): AdminBillingAuditEntry {
    const item: AdminBillingAuditEntry = {
      ...entry,
      id: `baud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      createdAt: this.nowIso(),
    };
    this.state.auditLogs.unshift(item);
    if (this.state.auditLogs.length > 500) {
      this.state.auditLogs = this.state.auditLogs.slice(0, 500);
    }
    return item;
  }

  private assertUniqueReference(paymentReference: string, checkoutRequestId?: string) {
    const cleanRef = String(paymentReference || '').trim().toUpperCase();
    if (!cleanRef) return;
    const conflictInvoice = this.activeRefIndex.get(cleanRef);
    if (conflictInvoice) {
      throw new DuplicatePaymentError(
        `Payment reference ${cleanRef} has already been recorded (${conflictInvoice}).`
      );
    }
    if (checkoutRequestId) {
      const cleanChk = String(checkoutRequestId).trim().toUpperCase();
      const chkInvoice = cleanChk ? this.activeCheckoutIndex.get(cleanChk) : undefined;
      if (chkInvoice) {
        throw new DuplicatePaymentError(
          `Payment reference ${cleanRef} has already been recorded (${chkInvoice}).`
        );
      }
    }
  }

  private nextInvoiceNumber(): string {
    this.paymentSeq += 1;
    const d = this.todayStr().replace(/-/g, '').slice(2);
    return `INV-IP-${d}-${this.paymentSeq}`;
  }

  async syncTenant(input: {
    tenantId?: string;
    pharmacyName?: string;
    industryId?: IndustryId;
    billingCycle?: BillingCycleId;
    ownerUid: string;
    ownerName: string;
    ownerEmail: string;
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
  }): Promise<{
    tenant: TenantAccount;
    pricingConfig: PlatformPricingConfig;
    reminderStage: ExpiryReminderStage;
    entitlements: Record<ProFeatureKey, boolean>;
    maxBranches: number;
    entitlementToken: string;
    payments: SubscriptionPaymentRecord[];
  }> {
    const cleanEmail = input.ownerEmail.trim().toLowerCase();
    const tenantId =
      String(input.tenantId || '').trim() ||
      `tenant_${input.ownerUid.slice(0, 16)}`;
    const today = this.todayStr();
    const nowIso = this.nowIso();

    let existing = this.state.tenants[tenantId];
    if (!existing) {
      const leg = input.legacySubscription;
      const isOwnerLifetime = isLifetimeOwnerEmail(cleanEmail);
      const promoTrial = !isOwnerLifetime
        ? getPromoFreeTrialForEmail(cleanEmail, input.industryId || 'pharmacy')
        : null;
      const isLifetimeLegacy =
        leg?.lastPaymentRef === 'LIFETIME-PRO-OWNER' ||
        String(leg?.nextBillingDate || '').startsWith('2099-') ||
        String(leg?.expiryDate || '').startsWith('2099-');

      let initialPlan: SubscriptionPlanId = 'standard';
      let initialCycle: BillingCycleId = normalizeBillingCycle(
        input.billingCycle || leg?.billingCycle || this.state.pricingConfig.defaultCycle
      );
      let initialStatus: SubscriptionStatus = 'pending_payment';
      let startDate = today;
      let expiryDate = today;
      let lastPaymentRef = leg?.lastPaymentRef || undefined;
      let isLifetime = false;
      let promoTrialGranted = false;
      let insightOnlineLifetime = false;
      let insightOnlineStatus: TenantAccount['insightOnlineStatus'] = 'inactive';
      let insightOnlineExpiryDate: string | undefined;

      if (isOwnerLifetime) {
        initialPlan = 'premium';
        initialCycle = 'annual';
        startDate = today;
        expiryDate = LIFETIME_EXPIRY_DATE;
        initialStatus = 'active';
        lastPaymentRef = 'LIFETIME-OWNER-ACCESS';
        isLifetime = true;
        insightOnlineLifetime = true;
        insightOnlineStatus = 'active';
        insightOnlineExpiryDate = LIFETIME_EXPIRY_DATE;
      } else if (promoTrial) {
        initialPlan = 'premium';
        initialCycle = 'monthly';
        startDate = today;
        expiryDate = addDaysToDateStr(today, promoTrial.durationDays);
        initialStatus = 'active';
        lastPaymentRef = promoTrial.refCode;
        promoTrialGranted = true;
      } else if (leg && !isLifetimeLegacy && String(leg.plan || '').toLowerCase() !== 'trial') {
        const candidateExpiry = leg.expiryDate || leg.nextBillingDate;
        if (candidateExpiry && /^\d{4}-\d{2}-\d{2}$/.test(candidateExpiry)) {
          initialPlan = normalizePlanId(leg.plan);
          startDate =
            leg.startDate && /^\d{4}-\d{2}-\d{2}$/.test(leg.startDate)
              ? leg.startDate
              : addDaysToDateStr(candidateExpiry, -MONTHLY_CYCLE_DAYS);
          expiryDate = candidateExpiry;
          initialStatus = computeSubscriptionStatus({
            expiryDate: candidateExpiry,
            status: leg.status,
            referenceDateStr: today,
            gracePeriodDays: this.state.pricingConfig.gracePeriodDays,
          });
        }
      } else if (isLifetimeLegacy || cleanEmail === SUPER_ADMIN_EMAIL.toLowerCase()) {
        initialPlan =
          isLifetimeLegacy && (leg?.plan === 'basic' || leg?.plan === 'standard')
            ? 'standard'
            : 'premium';
        initialCycle = 'monthly';
        startDate = today;
        expiryDate = addDaysToDateStr(today, MONTHLY_CYCLE_DAYS);
        initialStatus = 'active';
        lastPaymentRef = 'MONTHLY-INITIAL-30D';
      } else {
        // Every new business receives an automatic one-time 8-day free trial
        initialPlan = 'premium';
        initialCycle = 'monthly';
        startDate = today;
        expiryDate = addDaysToDateStr(today, DEFAULT_FREE_TRIAL_DAYS);
        initialStatus = 'active';
        lastPaymentRef = DEFAULT_FREE_TRIAL_REF;
        promoTrialGranted = true;
      }

      const monthlyPriceKes = getPlanCyclePriceKes(
        initialPlan,
        'monthly',
        this.state.pricingConfig
      );
      const cyclePriceKes = getPlanCyclePriceKes(
        initialPlan,
        initialCycle,
        this.state.pricingConfig
      );

      existing = {
        tenantId,
        pharmacyName:
          String(input.pharmacyName || '').trim() || 'Insight POS Business',
        industryId: input.industryId || 'pharmacy',
        ownerUid: input.ownerUid,
        ownerName: String(input.ownerName || '').trim() || cleanEmail,
        ownerEmail: cleanEmail,
        phone: String(input.phone || '').trim() || undefined,
        plan: initialPlan,
        billingCycle: initialCycle,
        monthlyPriceKes,
        cyclePriceKes,
        status: initialStatus,
        suspended: false,
        startDate,
        expiryDate,
        daysRemaining: computeDaysRemaining(expiryDate, today, isLifetime),
        lastPaymentRef,
        isLifetime,
        promoTrialGranted,
        insightOnlineStatus,
        insightOnlineExpiryDate,
        insightOnlineLifetime,
        autoCreatedAt: nowIso,
        updatedAt: nowIso,
      };
      this.state.tenants[tenantId] = existing;

      this.appendAudit({
        tenantId,
        pharmacyName: existing.pharmacyName,
        action: isOwnerLifetime
          ? 'owner_lifetime_granted'
          : promoTrial
          ? 'promo_free_trial_granted'
          : lastPaymentRef === DEFAULT_FREE_TRIAL_REF
          ? 'free_trial_8d_granted'
          : isLifetimeLegacy
          ? 'legacy_lifetime_migrated_to_monthly'
          : 'tenant_registered',
        details: isOwnerLifetime
          ? `${existing.pharmacyName} (${cleanEmail}) granted lifetime Premium + Insight Online access.`
          : promoTrial
          ? `${existing.pharmacyName} (${cleanEmail}) granted ${promoTrial.label} (${promoTrial.durationDays} days free until ${existing.expiryDate}, paid billing thereafter).`
          : lastPaymentRef === DEFAULT_FREE_TRIAL_REF
          ? `${existing.pharmacyName} (${cleanEmail}) granted ${DEFAULT_FREE_TRIAL_DAYS}-day free trial until ${existing.expiryDate} (paid billing thereafter).`
          : `${existing.pharmacyName} (${existing.industryId || 'pharmacy'}) registered on ${PLAN_CATALOG[existing.plan].name} (${existing.status}, expires ${existing.expiryDate})`,
        actorUid: input.ownerUid,
        actorEmail: cleanEmail,
      });
      await this.persist();
    } else {
      const nextName = String(input.pharmacyName || '').trim();
      let changed = false;
      if (nextName && nextName !== existing.pharmacyName) {
        existing.pharmacyName = nextName;
        changed = true;
      }
      if (input.industryId && input.industryId !== existing.industryId) {
        existing.industryId = input.industryId;
        changed = true;
      }
      if (input.phone && input.phone.trim() !== existing.phone) {
        existing.phone = input.phone.trim();
        changed = true;
      }

      // Ensure lifetime owner always retains lifetime POS + Insight Online access
      if (isLifetimeOwnerEmail(cleanEmail) && (!existing.isLifetime || !existing.insightOnlineLifetime)) {
        existing.isLifetime = true;
        existing.insightOnlineLifetime = true;
        existing.insightOnlineStatus = 'active';
        existing.insightOnlineExpiryDate = LIFETIME_EXPIRY_DATE;
        existing.plan = 'premium';
        existing.status = 'active';
        existing.suspended = false;
        existing.expiryDate = LIFETIME_EXPIRY_DATE;
        existing.lastPaymentRef = 'LIFETIME-OWNER-ACCESS';
        changed = true;
        this.appendAudit({
          tenantId,
          pharmacyName: existing.pharmacyName,
          action: 'owner_lifetime_granted',
          details: `Lifetime Premium + Insight Online access enabled for owner ${cleanEmail}.`,
          actorUid: input.ownerUid,
          actorEmail: cleanEmail,
        });
      }

      // One-time promotional 2-month free trial (e.g. mirurugitonga@gmail.com on General Retail)
      // or default 8-day free trial for unactivated pending_payment workspaces
      const effectiveIndustry = input.industryId || existing.industryId;
      if (!existing.isLifetime && !existing.promoTrialGranted) {
        const promoTrial = getPromoFreeTrialForEmail(cleanEmail, effectiveIndustry);
        if (promoTrial) {
          const targetExpiry = addDaysToDateStr(today, promoTrial.durationDays);
          existing.promoTrialGranted = true;
          if (!existing.expiryDate || existing.expiryDate < targetExpiry) {
            existing.plan = 'premium';
            existing.billingCycle = 'monthly';
            existing.status = 'active';
            existing.suspended = false;
            existing.startDate = today;
            existing.expiryDate = targetExpiry;
            existing.lastPaymentRef = promoTrial.refCode;
          }
          changed = true;
          this.appendAudit({
            tenantId,
            pharmacyName: existing.pharmacyName,
            action: 'promo_free_trial_granted',
            details: `Granted one-time ${promoTrial.label} (${promoTrial.durationDays} days free until ${existing.expiryDate}, paid billing thereafter).`,
            actorUid: input.ownerUid,
            actorEmail: cleanEmail,
          });
        } else if (
          existing.status === 'pending_payment' &&
          !existing.suspended &&
          !existing.lastPaymentRef
        ) {
          const targetExpiry = addDaysToDateStr(today, DEFAULT_FREE_TRIAL_DAYS);
          existing.promoTrialGranted = true;
          existing.plan = 'premium';
          existing.billingCycle = 'monthly';
          existing.status = 'active';
          existing.startDate = today;
          existing.expiryDate = targetExpiry;
          existing.lastPaymentRef = DEFAULT_FREE_TRIAL_REF;
          changed = true;
          this.appendAudit({
            tenantId,
            pharmacyName: existing.pharmacyName,
            action: 'free_trial_8d_granted',
            details: `Granted one-time ${DEFAULT_FREE_TRIAL_DAYS}-day free trial until ${targetExpiry} (paid billing thereafter).`,
            actorUid: input.ownerUid,
            actorEmail: cleanEmail,
          });
        }
      }

      const evaluated = this.evaluateTenant(existing);
      if (
        evaluated.status !== existing.status ||
        evaluated.daysRemaining !== existing.daysRemaining ||
        evaluated.monthlyPriceKes !== existing.monthlyPriceKes ||
        evaluated.isLifetime !== existing.isLifetime ||
        evaluated.insightOnlineStatus !== existing.insightOnlineStatus
      ) {
        this.state.tenants[tenantId] = evaluated;
        changed = true;
      }
      if (changed) {
        this.state.tenants[tenantId].updatedAt = nowIso;
        await this.persist();
      }
    }

    return this.getTenantSnapshot(tenantId);
  }

  getTenantSnapshot(tenantId: string) {
    const raw = this.state.tenants[tenantId];
    if (!raw) {
      throw new BillingNotFoundError(`Business tenant ${tenantId} not found.`);
    }
    const tenant = this.evaluateTenant(raw);
    this.state.tenants[tenantId] = tenant;

    const today = this.todayStr();
    const grace = this.state.pricingConfig.gracePeriodDays;
    const allowLifetime = Boolean(tenant.isLifetime || isLifetimeOwnerEmail(tenant.ownerEmail));
    const reminderStage = getExpiryNotificationStage({
      expiryDate: tenant.expiryDate,
      status: tenant.status,
      referenceDateStr: today,
      gracePeriodDays: grace,
      suspended: Boolean(tenant.suspended),
      allowLifetime,
    });

    const entitlements = {} as Record<ProFeatureKey, boolean>;
    (Object.keys(PRO_FEATURE_LABELS) as ProFeatureKey[]).forEach((key) => {
      entitlements[key] = hasFeatureAccess(
        {
          ...tenant,
          billingEmail: tenant.ownerEmail,
          isLifetime: allowLifetime,
          gracePeriodDays: grace,
          suspended: Boolean(tenant.suspended),
        },
        key,
        today
      );
    });

    const maxBranches = getMaxBranchesForSubscription(
      {
        ...tenant,
        billingEmail: tenant.ownerEmail,
        isLifetime: allowLifetime,
        gracePeriodDays: grace,
        suspended: Boolean(tenant.suspended),
      },
      today
    );
    const tokenPayload = JSON.stringify({
      tenantId: tenant.tenantId,
      plan: tenant.plan,
      billingCycle: tenant.billingCycle || 'monthly',
      status: tenant.status,
      suspended: Boolean(tenant.suspended),
      isLifetime: allowLifetime,
      expiryDate: tenant.expiryDate,
      iat: Math.floor(this.nowFn().getTime() / 1000),
    });
    const payloadB64 = Buffer.from(tokenPayload, 'utf8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', getSigningSecret())
      .update(payloadB64)
      .digest('base64url');

    const payments = (this.paymentsByTenantIndex.get(tenantId) || []).slice(0, 100);

    return {
      tenant,
      pricingConfig: this.getPricingConfig(),
      reminderStage,
      entitlements,
      maxBranches,
      entitlementToken: `${payloadB64}.${sig}`,
      payments,
    };
  }

  checkFeature(tenantId: string, featureKey: ProFeatureKey): {
    allowed: boolean;
    reason?: string;
    statusCode: number;
    tenant: TenantAccount;
  } {
    const { tenant } = this.getTenantSnapshot(tenantId);
    const allowLifetime = Boolean(tenant.isLifetime || isLifetimeOwnerEmail(tenant.ownerEmail));
    if (allowLifetime) {
      return { allowed: true, statusCode: 200, tenant };
    }
    if (tenant.suspended) {
      return {
        allowed: false,
        statusCode: 403,
        reason:
          'This business workspace has been suspended by the platform administrator.',
        tenant,
      };
    }

    const operational = isSubscriptionOperational({
      expiryDate: tenant.expiryDate,
      status: tenant.status,
      referenceDateStr: this.todayStr(),
      gracePeriodDays: this.state.pricingConfig.gracePeriodDays,
      suspended: Boolean(tenant.suspended),
      allowLifetime: false,
    });
    if (!operational) {
      const stdPrice = this.state.pricingConfig.standardMonthlyKes;
      const premPrice = this.state.pricingConfig.premiumMonthlyKes;
      return {
        allowed: false,
        statusCode: 402,
        reason:
          tenant.status === 'pending_payment'
            ? `Activate a Standard (KSh ${stdPrice.toLocaleString()}) or Premium (KSh ${premPrice.toLocaleString()}) subscription to continue.`
            : 'Your subscription has expired. Renew your plan to regain full access.',
        tenant,
      };
    }
    if (
      !hasFeatureAccess(
        {
          ...tenant,
          billingEmail: tenant.ownerEmail,
          isLifetime: false,
          gracePeriodDays: this.state.pricingConfig.gracePeriodDays,
          suspended: Boolean(tenant.suspended),
        },
        featureKey,
        this.todayStr()
      )
    ) {
      return {
        allowed: false,
        statusCode: 403,
        reason: `${PRO_FEATURE_LABELS[featureKey]} is included in the Premium Plan (KSh ${this.state.pricingConfig.premiumMonthlyKes.toLocaleString()}/month).`,
        tenant,
      };
    }
    return { allowed: true, statusCode: 200, tenant };
  }

  async activateOrRenewVerifiedPayment(params: {
    tenantId: string;
    plan: SubscriptionPlanId;
    billingCycle?: BillingCycleId;
    amountKes: number;
    paymentMethod: 'mpesa' | 'paystack' | 'card' | 'bank' | 'admin';
    paymentReference: string;
    checkoutRequestId?: string;
    phone?: string;
    ownerEmail?: string;
    verifiedBy: 'daraja' | 'paystack' | 'super_admin';
    actorUid: string;
    actorEmail: string;
    cycleDays?: number;
  }): Promise<{
    tenant: TenantAccount;
    payment: SubscriptionPaymentRecord;
  }> {
    const existingRaw = this.state.tenants[params.tenantId];
    if (!existingRaw) {
      throw new BillingNotFoundError(`Business tenant ${params.tenantId} not found.`);
    }
    const existing = this.evaluateTenant(existingRaw);
    const plan = normalizePlanId(params.plan);
    const billingCycle = normalizeBillingCycle(params.billingCycle || existing.billingCycle || 'monthly');
    const expectedPrice = getPlanCyclePriceKes(plan, billingCycle, this.state.pricingConfig);

    if (params.verifiedBy !== 'super_admin' && params.amountKes < expectedPrice) {
      throw new BillingValidationError(
        `Paid amount KSh ${params.amountKes} is below ${PLAN_CATALOG[plan].name} (${billingCycle}) price (KSh ${expectedPrice.toLocaleString()}).`
      );
    }

    const cleanRef = String(params.paymentReference || '').trim().toUpperCase();
    if (!cleanRef || cleanRef.length < 4) {
      throw new BillingValidationError('Valid payment reference is required.');
    }

    this.assertUniqueReference(cleanRef, params.checkoutRequestId);

    const today = this.todayStr();
    const cycleDays = Math.max(
      1,
      Math.min(2000, params.cycleDays ?? getCycleDurationDays(billingCycle))
    );

    const wasOperational = isSubscriptionOperational({
      expiryDate: existing.expiryDate,
      status: existing.status,
      referenceDateStr: today,
      gracePeriodDays: this.state.pricingConfig.gracePeriodDays,
      suspended: Boolean(existing.suspended),
    });
    const isSamePlanRenewal = wasOperational && existing.plan === plan;
    const isUpgrade =
      existing.plan === 'standard' && plan === 'premium' && existing.status !== 'pending_payment';
    const isDowngrade =
      existing.plan === 'premium' && plan === 'standard' && existing.status !== 'pending_payment';

    const actionType: SubscriptionPaymentRecord['actionType'] = isUpgrade
      ? 'upgrade'
      : isDowngrade
      ? 'downgrade'
      : isSamePlanRenewal
      ? 'renewal'
      : 'activation';

    let newStartDate = today;
    let newExpiryDate = addDaysToDateStr(today, cycleDays);
    if (isSamePlanRenewal && existing.expiryDate >= today) {
      newStartDate = existing.startDate || today;
      newExpiryDate = addDaysToDateStr(existing.expiryDate, cycleDays);
    }

    const updatedTenant: TenantAccount = this.evaluateTenant({
      ...existing,
      plan,
      billingCycle,
      monthlyPriceKes: getPlanCyclePriceKes(plan, 'monthly', this.state.pricingConfig),
      cyclePriceKes: expectedPrice,
      status: 'active',
      suspended: false,
      startDate: newStartDate,
      expiryDate: newExpiryDate,
      lastPaymentRef: cleanRef,
      lastPaymentMethod: params.paymentMethod,
      lastPaymentAmountKes: params.amountKes,
      phone: params.phone || existing.phone,
      ownerEmail: params.ownerEmail?.trim().toLowerCase() || existing.ownerEmail,
      updatedAt: this.nowIso(),
    });
    this.state.tenants[params.tenantId] = updatedTenant;

    const payment: SubscriptionPaymentRecord = {
      id: `pay_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      tenantId: params.tenantId,
      pharmacyName: updatedTenant.pharmacyName,
      industryId: updatedTenant.industryId,
      ownerEmail: updatedTenant.ownerEmail,
      invoiceNumber: this.nextInvoiceNumber(),
      plan,
      billingCycle,
      actionType,
      amountKes: params.amountKes,
      paymentMethod: params.paymentMethod,
      paymentReference: cleanRef,
      checkoutRequestId: params.checkoutRequestId,
      phone: params.phone,
      status: 'paid',
      verifiedBy: params.verifiedBy,
      billingPeriodStart: newStartDate,
      billingPeriodEnd: newExpiryDate,
      createdByUid: params.actorUid,
      createdAt: this.nowIso(),
      resolvedAt: this.nowIso(),
      resolvedByEmail: params.actorEmail,
    };
    this.recordPayment(payment);

    this.appendAudit({
      tenantId: params.tenantId,
      pharmacyName: updatedTenant.pharmacyName,
      action: `subscription_${actionType}`,
      details: `${PLAN_CATALOG[plan].name} · ${billingCycle} (${actionType}) verified via ${params.paymentMethod.toUpperCase()} Ref ${cleanRef} · KSh ${params.amountKes.toLocaleString()} · Expires ${newExpiryDate}`,
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
    });

    await this.persist();
    return { tenant: updatedTenant, payment };
  }

  async submitPendingManualPayment(params: {
    tenantId: string;
    plan: SubscriptionPlanId;
    billingCycle?: BillingCycleId;
    paymentReference: string;
    phone: string;
    ownerEmail: string;
    actorUid: string;
  }): Promise<SubscriptionPaymentRecord> {
    const existingRaw = this.state.tenants[params.tenantId];
    if (!existingRaw) {
      throw new BillingNotFoundError(`Business tenant ${params.tenantId} not found.`);
    }
    const plan = normalizePlanId(params.plan);
    const billingCycle = normalizeBillingCycle(params.billingCycle || existingRaw.billingCycle || 'monthly');
    const expectedPrice = getPlanCyclePriceKes(plan, billingCycle, this.state.pricingConfig);
    const cleanRef = String(params.paymentReference || '').trim().toUpperCase();
    if (!/^[A-Z0-9._-]{6,40}$/.test(cleanRef)) {
      throw new BillingValidationError(
        'Enter a valid M-Pesa confirmation code (e.g. SJK7H29P1A).'
      );
    }

    this.assertUniqueReference(cleanRef);

    const record: SubscriptionPaymentRecord = {
      id: `pay_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      tenantId: params.tenantId,
      pharmacyName: existingRaw.pharmacyName,
      industryId: existingRaw.industryId,
      ownerEmail: params.ownerEmail.trim().toLowerCase() || existingRaw.ownerEmail,
      invoiceNumber: this.nextInvoiceNumber(),
      plan,
      billingCycle,
      actionType: normalizePlanId(existingRaw.plan) === 'standard' && plan === 'premium' ? 'upgrade' : 'renewal',
      amountKes: expectedPrice,
      paymentMethod: 'mpesa',
      paymentReference: cleanRef,
      phone: params.phone.trim(),
      status: 'pending_verification',
      verifiedBy: 'manual_submission',
      createdByUid: params.actorUid,
      createdAt: this.nowIso(),
    };

    this.recordPayment(record);
    this.appendAudit({
      tenantId: params.tenantId,
      pharmacyName: existingRaw.pharmacyName,
      action: 'manual_mpesa_submitted',
      details: `Manual M-Pesa code ${cleanRef} submitted for ${PLAN_CATALOG[plan].name} (${billingCycle}, KSh ${expectedPrice.toLocaleString()}) — awaiting verification`,
      actorUid: params.actorUid,
      actorEmail: record.ownerEmail,
    });

    await this.persist();
    return record;
  }

  async recordFailedPayment(params: {
    tenantId: string;
    plan: SubscriptionPlanId;
    billingCycle?: BillingCycleId;
    amountKes: number;
    paymentMethod: 'mpesa' | 'paystack' | 'card' | 'bank';
    paymentReference: string;
    checkoutRequestId?: string;
    phone?: string;
    failureReason: string;
    actorUid: string;
    actorEmail: string;
  }): Promise<SubscriptionPaymentRecord> {
    const tenant = this.state.tenants[params.tenantId];
    const cleanRef =
      String(params.paymentReference || '').trim().toUpperCase() ||
      `FAIL-${Date.now()}`;
    const record: SubscriptionPaymentRecord = {
      id: `pay_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      tenantId: params.tenantId,
      pharmacyName: tenant?.pharmacyName || 'Insight POS Business',
      industryId: tenant?.industryId,
      ownerEmail: params.actorEmail.trim().toLowerCase(),
      invoiceNumber: this.nextInvoiceNumber(),
      plan: normalizePlanId(params.plan),
      billingCycle: params.billingCycle ? normalizeBillingCycle(params.billingCycle) : tenant?.billingCycle || 'monthly',
      actionType: 'renewal',
      amountKes: params.amountKes,
      paymentMethod: params.paymentMethod,
      paymentReference: cleanRef,
      checkoutRequestId: params.checkoutRequestId,
      phone: params.phone,
      status: 'failed',
      failureReason: params.failureReason.slice(0, 240),
      createdByUid: params.actorUid,
      createdAt: this.nowIso(),
    };
    this.recordPayment(record);
    this.appendAudit({
      tenantId: params.tenantId,
      pharmacyName: record.pharmacyName,
      action: 'payment_failed',
      details: `${params.paymentMethod.toUpperCase()} payment ${cleanRef} failed: ${record.failureReason}`,
      actorUid: params.actorUid,
      actorEmail: record.ownerEmail,
    });
    await this.persist();
    return record;
  }

  async downgradeTenantPlan(params: {
    tenantId: string;
    actorUid: string;
    actorEmail: string;
  }): Promise<TenantAccount> {
    const raw = this.state.tenants[params.tenantId];
    if (!raw) {
      throw new BillingNotFoundError(`Business tenant ${params.tenantId} not found.`);
    }
    const existing = this.evaluateTenant(raw);
    if (
      !isSubscriptionOperational({
        expiryDate: existing.expiryDate,
        status: existing.status,
        referenceDateStr: this.todayStr(),
        gracePeriodDays: this.state.pricingConfig.gracePeriodDays,
        suspended: Boolean(existing.suspended),
      })
    ) {
      throw new BillingValidationError(
        `Cannot downgrade an expired or inactive subscription. Activate the Standard Plan (KSh ${this.state.pricingConfig.standardMonthlyKes.toLocaleString()}/month) directly.`
      );
    }

    const updated = this.evaluateTenant({
      ...existing,
      plan: 'standard',
      monthlyPriceKes: this.state.pricingConfig.standardMonthlyKes,
      updatedAt: this.nowIso(),
    });
    this.state.tenants[params.tenantId] = updated;

    this.appendAudit({
      tenantId: params.tenantId,
      pharmacyName: updated.pharmacyName,
      action: 'subscription_downgraded',
      details: `Plan changed from Premium to Standard (KSh ${this.state.pricingConfig.standardMonthlyKes.toLocaleString()}/month). Current period valid until ${updated.expiryDate}.`,
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
    });
    await this.persist();
    return updated;
  }

  async adminManageTenant(params: {
    tenantId: string;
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
    actorUid: string;
    actorEmail: string;
  }): Promise<TenantAccount> {
    const raw = this.state.tenants[params.tenantId];
    if (!raw) {
      throw new BillingNotFoundError(`Business tenant ${params.tenantId} not found.`);
    }
    const existing = this.evaluateTenant(raw);
    const today = this.todayStr();
    const safeDays = Math.max(1, Math.min(3650, Math.floor(Number(params.customDays || 30))));

    if (
      isLifetimeOwnerEmail(existing.ownerEmail) &&
      (params.operation === 'suspend' ||
        params.operation === 'mark_expired' ||
        params.operation === 'revoke_lifetime' ||
        params.operation === 'revoke_online')
    ) {
      throw new BillingValidationError(
        `Lifetime platform owner (${existing.ownerEmail}) cannot be suspended, expired, or revoked.`
      );
    }

    if (params.operation === 'grant_lifetime') {
      const updated = this.evaluateTenant({
        ...existing,
        plan: 'premium',
        status: 'active',
        suspended: false,
        isLifetime: true,
        expiryDate: LIFETIME_EXPIRY_DATE,
        daysRemaining: 99999,
        lastPaymentRef: 'LIFETIME-ADMIN-GRANT',
        updatedAt: this.nowIso(),
      });
      this.state.tenants[params.tenantId] = updated;
      this.appendAudit({
        tenantId: params.tenantId,
        pharmacyName: updated.pharmacyName,
        action: 'admin_granted_lifetime',
        details: `Super Admin granted lifetime Premium POS access. ${params.notes || ''}`.trim(),
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
      });
      await this.persist();
      return updated;
    }

    if (params.operation === 'revoke_lifetime') {
      const nextExpiry = isLifetimeExpiry(existing.expiryDate) ? today : existing.expiryDate;
      const updated = this.evaluateTenant({
        ...existing,
        isLifetime: false,
        expiryDate: nextExpiry,
        status: nextExpiry < today ? 'expired' : 'expiring_soon',
        updatedAt: this.nowIso(),
      });
      this.state.tenants[params.tenantId] = updated;
      this.appendAudit({
        tenantId: params.tenantId,
        pharmacyName: updated.pharmacyName,
        action: 'admin_revoked_lifetime',
        details: `Super Admin revoked lifetime POS access (expiry set to ${nextExpiry}). ${params.notes || ''}`.trim(),
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
      });
      await this.persist();
      return updated;
    }

    if (params.operation === 'extend_days') {
      const baseDate =
        !isLifetimeExpiry(existing.expiryDate) && existing.expiryDate && existing.expiryDate >= today
          ? existing.expiryDate
          : today;
      const nextExpiry = addDaysToDateStr(baseDate, safeDays);
      const nextPlan = params.plan ? normalizePlanId(params.plan) : existing.plan;
      const updated = this.evaluateTenant({
        ...existing,
        plan: nextPlan,
        status: 'active',
        suspended: false,
        isLifetime: false,
        startDate: existing.startDate || today,
        expiryDate: nextExpiry,
        lastPaymentRef: `ADM-EXT-${safeDays}D-${Date.now().toString(36).toUpperCase()}`,
        updatedAt: this.nowIso(),
      });
      this.state.tenants[params.tenantId] = updated;
      this.appendAudit({
        tenantId: params.tenantId,
        pharmacyName: updated.pharmacyName,
        action: 'admin_extended_days',
        details: `Super Admin extended subscription by ${safeDays} day(s) to ${nextExpiry} (${PLAN_CATALOG[nextPlan].name}). ${params.notes || ''}`.trim(),
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
      });
      await this.persist();
      return updated;
    }

    if (params.operation === 'grant_online' || params.operation === 'extend_online') {
      const baseDate =
        params.operation === 'extend_online' &&
        existing.insightOnlineExpiryDate &&
        !isLifetimeExpiry(existing.insightOnlineExpiryDate) &&
        existing.insightOnlineExpiryDate >= today
          ? existing.insightOnlineExpiryDate
          : today;
      const nextExpiry = addDaysToDateStr(baseDate, safeDays);
      const updated = this.evaluateTenant({
        ...existing,
        insightOnlineStatus: 'active',
        insightOnlineLifetime: false,
        insightOnlineExpiryDate: nextExpiry,
        updatedAt: this.nowIso(),
      });
      this.state.tenants[params.tenantId] = updated;
      this.appendAudit({
        tenantId: params.tenantId,
        pharmacyName: updated.pharmacyName,
        action: params.operation === 'grant_online' ? 'admin_granted_online' : 'admin_extended_online',
        details: `Super Admin ${params.operation === 'grant_online' ? 'granted' : 'extended'} Insight Online by ${safeDays} day(s) until ${nextExpiry}. ${params.notes || ''}`.trim(),
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
      });
      await this.persist();
      return updated;
    }

    if (params.operation === 'grant_online_lifetime') {
      const updated = this.evaluateTenant({
        ...existing,
        insightOnlineStatus: 'active',
        insightOnlineLifetime: true,
        insightOnlineExpiryDate: LIFETIME_EXPIRY_DATE,
        updatedAt: this.nowIso(),
      });
      this.state.tenants[params.tenantId] = updated;
      this.appendAudit({
        tenantId: params.tenantId,
        pharmacyName: updated.pharmacyName,
        action: 'admin_granted_online_lifetime',
        details: `Super Admin granted lifetime Insight Online access. ${params.notes || ''}`.trim(),
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
      });
      await this.persist();
      return updated;
    }

    if (params.operation === 'revoke_online') {
      const yesterday = addDaysToDateStr(today, -1);
      const updated = this.evaluateTenant({
        ...existing,
        insightOnlineStatus: 'suspended',
        insightOnlineLifetime: false,
        insightOnlineExpiryDate: yesterday,
        updatedAt: this.nowIso(),
      });
      this.state.tenants[params.tenantId] = updated;
      this.appendAudit({
        tenantId: params.tenantId,
        pharmacyName: updated.pharmacyName,
        action: 'admin_revoked_online',
        details: `Super Admin revoked/suspended Insight Online access. ${params.notes || ''}`.trim(),
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
      });
      await this.persist();
      return updated;
    }

    if (params.operation === 'suspend') {
      const updated = this.evaluateTenant({
        ...existing,
        suspended: true,
        status: 'cancelled',
        updatedAt: this.nowIso(),
      });
      this.state.tenants[params.tenantId] = updated;
      this.appendAudit({
        tenantId: params.tenantId,
        pharmacyName: updated.pharmacyName,
        action: 'admin_suspended_business',
        details: `Super Admin suspended business workspace. ${params.notes || ''}`.trim(),
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
      });
      await this.persist();
      return updated;
    }

    if (params.operation === 'unsuspend') {
      const updated = this.evaluateTenant({
        ...existing,
        suspended: false,
        status: 'active',
        updatedAt: this.nowIso(),
      });
      this.state.tenants[params.tenantId] = updated;
      this.appendAudit({
        tenantId: params.tenantId,
        pharmacyName: updated.pharmacyName,
        action: 'admin_unsuspended_business',
        details: `Super Admin restored business workspace access. ${params.notes || ''}`.trim(),
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
      });
      await this.persist();
      return updated;
    }

    if (params.operation === 'mark_expired') {
      const yesterday = addDaysToDateStr(today, -1);
      const updated = this.evaluateTenant({
        ...existing,
        status: 'expired',
        isLifetime: false,
        expiryDate: yesterday,
        updatedAt: this.nowIso(),
      });
      this.state.tenants[params.tenantId] = updated;
      this.appendAudit({
        tenantId: params.tenantId,
        pharmacyName: updated.pharmacyName,
        action: 'admin_marked_expired',
        details: `Super Admin marked subscription expired (${yesterday}). ${params.notes || ''}`.trim(),
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
      });
      await this.persist();
      return updated;
    }

    if (params.operation === 'downgrade') {
      const updated = this.evaluateTenant({
        ...existing,
        plan: 'standard',
        isLifetime: false,
        monthlyPriceKes: this.state.pricingConfig.standardMonthlyKes,
        updatedAt: this.nowIso(),
      });
      this.state.tenants[params.tenantId] = updated;
      this.appendAudit({
        tenantId: params.tenantId,
        pharmacyName: updated.pharmacyName,
        action: 'admin_downgraded_plan',
        details: `Super Admin downgraded plan to Standard (KSh ${this.state.pricingConfig.standardMonthlyKes.toLocaleString()}/month). ${params.notes || ''}`.trim(),
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
      });
      await this.persist();
      return updated;
    }

    const targetPlan: SubscriptionPlanId =
      params.operation === 'upgrade'
        ? 'premium'
        : normalizePlanId(params.plan || existing.plan);
    const targetCycle = normalizeBillingCycle(
      params.billingCycle || existing.billingCycle || 'monthly'
    );
    const cycleAmount = getPlanCyclePriceKes(
      targetPlan,
      targetCycle,
      this.state.pricingConfig
    );
    const adminRef = `ADM-${Date.now().toString(36).toUpperCase()}`;

    const { tenant } = await this.activateOrRenewVerifiedPayment({
      tenantId: params.tenantId,
      plan: targetPlan,
      billingCycle: targetCycle,
      amountKes: cycleAmount,
      paymentMethod: 'admin',
      paymentReference: adminRef,
      verifiedBy: 'super_admin',
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
    });
    if (params.notes) {
      this.appendAudit({
        tenantId: params.tenantId,
        pharmacyName: tenant.pharmacyName,
        action: 'admin_note',
        details: params.notes.slice(0, 240),
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
      });
      await this.persist();
    }
    return tenant;
  }

  async adminResolvePayment(params: {
    paymentId: string;
    resolution: 'approve' | 'reject';
    reason?: string;
    actorUid: string;
    actorEmail: string;
  }): Promise<{ payment: SubscriptionPaymentRecord; tenant?: TenantAccount }> {
    const target = this.paymentByIdIndex.get(params.paymentId);
    if (!target) {
      throw new BillingNotFoundError('Payment record not found.');
    }
    if (target.status === 'paid') {
      throw new BillingValidationError('This payment has already been settled.');
    }

    if (params.resolution === 'reject') {
      target.status = 'rejected';
      target.failureReason =
        params.reason?.trim() || 'M-Pesa receipt could not be verified on statement.';
      target.resolvedAt = this.nowIso();
      target.resolvedByEmail = params.actorEmail;
      this.syncPaymentActiveIndex(target);

      this.appendAudit({
        tenantId: target.tenantId,
        pharmacyName: target.pharmacyName,
        action: 'admin_rejected_payment',
        details: `Rejected payment ${target.paymentReference}: ${target.failureReason}`,
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
      });
      await this.persist();
      return { payment: target };
    }

    const tenantRaw = this.state.tenants[target.tenantId];
    if (!tenantRaw) {
      throw new BillingNotFoundError(`Tenant ${target.tenantId} not found.`);
    }
    const existing = this.evaluateTenant(tenantRaw);
    const today = this.todayStr();
    const targetPlan = normalizePlanId(target.plan);
    const targetCycle = normalizeBillingCycle(target.billingCycle || existing.billingCycle || 'monthly');
    const cycleDays = getCycleDurationDays(targetCycle);
    const wasOperational = isSubscriptionOperational({
      expiryDate: existing.expiryDate,
      status: existing.status,
      referenceDateStr: today,
      gracePeriodDays: this.state.pricingConfig.gracePeriodDays,
      suspended: Boolean(existing.suspended),
    });
    const isSamePlanRenewal = wasOperational && existing.plan === targetPlan;
    const newStartDate =
      isSamePlanRenewal && existing.expiryDate >= today
        ? existing.startDate || today
        : today;
    const newExpiryDate =
      isSamePlanRenewal && existing.expiryDate >= today
        ? addDaysToDateStr(existing.expiryDate, cycleDays)
        : addDaysToDateStr(today, cycleDays);

    target.plan = targetPlan;
    target.billingCycle = targetCycle;
    target.status = 'paid';
    target.failureReason = undefined;
    target.verifiedBy = 'super_admin';
    target.billingPeriodStart = newStartDate;
    target.billingPeriodEnd = newExpiryDate;
    target.resolvedAt = this.nowIso();
    target.resolvedByEmail = params.actorEmail;
    this.syncPaymentActiveIndex(target);

    const updatedTenant = this.evaluateTenant({
      ...existing,
      plan: targetPlan,
      billingCycle: targetCycle,
      monthlyPriceKes: getPlanCyclePriceKes(targetPlan, 'monthly', this.state.pricingConfig),
      cyclePriceKes: getPlanCyclePriceKes(targetPlan, targetCycle, this.state.pricingConfig),
      status: 'active',
      suspended: false,
      startDate: newStartDate,
      expiryDate: newExpiryDate,
      lastPaymentRef: target.paymentReference,
      lastPaymentMethod: target.paymentMethod,
      lastPaymentAmountKes: target.amountKes,
      updatedAt: this.nowIso(),
    });
    this.state.tenants[target.tenantId] = updatedTenant;

    this.appendAudit({
      tenantId: target.tenantId,
      pharmacyName: updatedTenant.pharmacyName,
      action: 'admin_approved_payment',
      details: `Approved ${target.paymentReference} (KSh ${target.amountKes.toLocaleString()}) · Activated ${PLAN_CATALOG[targetPlan].name} (${targetCycle}) until ${newExpiryDate}`,
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
    });
    await this.persist();
    return { payment: target, tenant: updatedTenant };
  }

  async addPrioritySupportTicket(params: {
    tenantId: string;
    requesterUid: string;
    requesterEmail: string;
    subject: string;
    message: string;
    priority?: 'urgent' | 'normal';
  }): Promise<PrioritySupportTicket> {
    const check = this.checkFeature(params.tenantId, 'priority_support');
    if (!check.allowed) {
      throw new BillingValidationError(check.reason || 'Premium Plan required.');
    }
    const ticket: PrioritySupportTicket = {
      id: `sup_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      tenantId: params.tenantId,
      pharmacyName: check.tenant.pharmacyName,
      requesterUid: params.requesterUid,
      requesterEmail: params.requesterEmail,
      subject: params.subject.trim().slice(0, 140),
      message: params.message.trim().slice(0, 1000),
      priority: params.priority === 'urgent' ? 'urgent' : 'normal',
      status: 'open',
      createdAt: this.nowIso(),
    };
    this.state.priorityTickets.unshift(ticket);
    if (this.state.priorityTickets.length > 1000) {
      this.state.priorityTickets = this.state.priorityTickets.slice(0, 1000);
    }
    this.appendAudit({
      tenantId: params.tenantId,
      pharmacyName: check.tenant.pharmacyName,
      action: 'priority_support_ticket',
      details: `[${ticket.priority.toUpperCase()}] ${ticket.subject}`,
      actorUid: params.requesterUid,
      actorEmail: params.requesterEmail,
    });
    await this.persist();
    return ticket;
  }

  async registerTenantByAdmin(params: {
    pharmacyName: string;
    industryId?: IndustryId;
    ownerEmail: string;
    ownerName: string;
    phone?: string;
    plan: SubscriptionPlanId;
    billingCycle?: BillingCycleId;
    actorUid: string;
    actorEmail: string;
  }): Promise<TenantAccount> {
    const cleanEmail = params.ownerEmail.trim().toLowerCase();
    const tenantId = `tenant_${crypto
      .createHash('sha1')
      .update(cleanEmail)
      .digest('hex')
      .slice(0, 14)}`;
    const today = this.todayStr();
    const isOwnerLifetime = isLifetimeOwnerEmail(cleanEmail);
    const promoTrial = !isOwnerLifetime
      ? getPromoFreeTrialForEmail(cleanEmail, params.industryId || 'pharmacy')
      : null;
    const plan: SubscriptionPlanId = isOwnerLifetime || promoTrial ? 'premium' : normalizePlanId(params.plan);
    const billingCycle = normalizeBillingCycle(params.billingCycle || this.state.pricingConfig.defaultCycle);
    const cycleDays = promoTrial ? promoTrial.durationDays : getCycleDurationDays(billingCycle);
    const expiryDate = isOwnerLifetime ? LIFETIME_EXPIRY_DATE : addDaysToDateStr(today, cycleDays);
    const cycleAmount = isOwnerLifetime || promoTrial ? 0 : getPlanCyclePriceKes(plan, billingCycle, this.state.pricingConfig);
    const lastPaymentRef = isOwnerLifetime
      ? 'LIFETIME-OWNER-ACCESS'
      : promoTrial
      ? promoTrial.refCode
      : `ADM-REG-${Date.now().toString(36).toUpperCase()}`;

    const tenant: TenantAccount = this.evaluateTenant({
      tenantId,
      pharmacyName: params.pharmacyName.trim(),
      industryId: params.industryId || 'pharmacy',
      ownerUid: tenantId,
      ownerName: params.ownerName.trim() || cleanEmail,
      ownerEmail: cleanEmail,
      phone: params.phone?.trim() || undefined,
      plan,
      billingCycle,
      monthlyPriceKes: getPlanCyclePriceKes(plan, 'monthly', this.state.pricingConfig),
      cyclePriceKes: getPlanCyclePriceKes(plan, billingCycle, this.state.pricingConfig),
      status: 'active',
      suspended: false,
      startDate: today,
      expiryDate,
      daysRemaining: isOwnerLifetime ? 99999 : cycleDays,
      lastPaymentRef,
      lastPaymentMethod: 'admin',
      lastPaymentAmountKes: cycleAmount,
      isLifetime: isOwnerLifetime,
      promoTrialGranted: Boolean(promoTrial),
      insightOnlineStatus: isOwnerLifetime ? 'active' : 'inactive',
      insightOnlineExpiryDate: isOwnerLifetime ? LIFETIME_EXPIRY_DATE : undefined,
      insightOnlineLifetime: isOwnerLifetime,
      autoCreatedAt: this.nowIso(),
      updatedAt: this.nowIso(),
    });
    this.state.tenants[tenantId] = tenant;

    const payment: SubscriptionPaymentRecord = {
      id: `pay_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      tenantId,
      pharmacyName: tenant.pharmacyName,
      industryId: tenant.industryId,
      ownerEmail: cleanEmail,
      invoiceNumber: this.nextInvoiceNumber(),
      plan,
      billingCycle,
      actionType: 'activation',
      amountKes: cycleAmount,
      paymentMethod: 'admin',
      paymentReference: lastPaymentRef,
      phone: tenant.phone,
      status: 'paid',
      verifiedBy: 'super_admin',
      billingPeriodStart: today,
      billingPeriodEnd: expiryDate,
      createdByUid: params.actorUid,
      createdAt: this.nowIso(),
      resolvedAt: this.nowIso(),
      resolvedByEmail: params.actorEmail,
    };
    this.recordPayment(payment);

    this.appendAudit({
      tenantId,
      pharmacyName: tenant.pharmacyName,
      action: isOwnerLifetime
        ? 'owner_lifetime_granted'
        : promoTrial
        ? 'promo_free_trial_granted'
        : 'admin_registered_business',
      details: isOwnerLifetime
        ? `Registered lifetime owner ${tenant.pharmacyName} (${cleanEmail}) with Premium POS + Insight Online.`
        : promoTrial
        ? `Registered ${tenant.pharmacyName} (${cleanEmail}) with ${promoTrial.label} (${cycleDays}d free until ${expiryDate}).`
        : `Registered ${tenant.pharmacyName} (${cleanEmail}) on ${PLAN_CATALOG[plan].name} (${billingCycle}) until ${expiryDate}`,
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
    });
    await this.persist();
    return tenant;
  }

  getSuperAdminOverview(): SuperAdminBillingOverview {
    const baseNow = this.nowFn();
    const months = Array.from({ length: 6 }, (_, idx) => {
      const i = 5 - idx;
      const d = new Date(Date.UTC(baseNow.getUTCFullYear(), baseNow.getUTCMonth() - i, 1));
      const monthKey = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      const label = d.toLocaleDateString('en-KE', {
        month: 'short',
        year: '2-digit',
        timeZone: 'UTC',
      });
      const monthEndIso = new Date(
        Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 23, 59, 59)
      ).toISOString();
      return {
        monthKey,
        label,
        monthEndIso,
        totalTenants: 0,
        standardCount: 0,
        premiumCount: 0,
        revenue: 0,
      };
    });
    const monthIndexByKey = new Map(months.map((m, idx) => [m.monthKey, idx]));

    const tenants: TenantAccount[] = [];
    const upcomingRenewals: TenantAccount[] = [];
    let activeSubscribers = 0;
    let expiringSoonCount = 0;
    let expiredSubscriptions = 0;
    let pendingPaymentCount = 0;
    let cancelledCount = 0;
    let suspendedBusinesses = 0;
    let standardSubscribers = 0;
    let premiumSubscribers = 0;
    let monthlyRecurringRevenueKes = 0;

    // Single pass over all tenants (fast even at 10,000+ businesses)
    const rawTenants = Object.values(this.state.tenants);
    for (let idx = 0; idx < rawTenants.length; idx += 1) {
      const evaluated = this.evaluateTenant(rawTenants[idx]);
      this.state.tenants[evaluated.tenantId] = evaluated;
      tenants.push(evaluated);

      const normPlan = normalizePlanId(evaluated.plan);
      const isActive =
        !evaluated.suspended &&
        (evaluated.status === 'active' || evaluated.status === 'expiring_soon');

      if (evaluated.suspended) {
        suspendedBusinesses += 1;
      } else if (evaluated.status === 'active') {
        activeSubscribers += 1;
      } else if (evaluated.status === 'expiring_soon') {
        activeSubscribers += 1;
        expiringSoonCount += 1;
      } else if (evaluated.status === 'expired') {
        expiredSubscriptions += 1;
      } else if (evaluated.status === 'pending_payment') {
        pendingPaymentCount += 1;
      } else if (evaluated.status === 'cancelled') {
        cancelledCount += 1;
      }

      if (isActive) {
        if (normPlan === 'premium') premiumSubscribers += 1;
        else standardSubscribers += 1;
        monthlyRecurringRevenueKes += getPlanCyclePriceKes(
          evaluated.plan,
          'monthly',
          this.state.pricingConfig
        );
        if (evaluated.daysRemaining >= 0 && evaluated.daysRemaining <= 14) {
          upcomingRenewals.push(evaluated);
        }
      }

      const createdAtKey = evaluated.autoCreatedAt || evaluated.startDate;
      for (const m of months) {
        if (createdAtKey <= m.monthEndIso) {
          m.totalTenants += 1;
          if (normPlan === 'premium') m.premiumCount += 1;
          else m.standardCount += 1;
        }
      }
    }

    const annualRecurringValueKes = monthlyRecurringRevenueKes * 12;

    // Single pass over all payments
    let totalCollectedKes = 0;
    let failedPaymentsCount = 0;
    let pendingVerificationCount = 0;
    const failedOrPendingPayments: SubscriptionPaymentRecord[] = [];
    for (let idx = 0; idx < this.state.payments.length; idx += 1) {
      const p = this.state.payments[idx];
      if (p.status === 'paid') {
        totalCollectedKes += Number(p.amountKes || 0);
        const mIdx = monthIndexByKey.get(p.createdAt.slice(0, 7));
        if (mIdx !== undefined) {
          months[mIdx].revenue += Number(p.amountKes || 0);
        }
      } else if (p.status === 'failed' || p.status === 'rejected') {
        failedPaymentsCount += 1;
        if (failedOrPendingPayments.length < 100) failedOrPendingPayments.push(p);
      } else if (p.status === 'pending_verification') {
        pendingVerificationCount += 1;
        if (failedOrPendingPayments.length < 100) failedOrPendingPayments.push(p);
      }
    }

    upcomingRenewals.sort((a, b) => a.daysRemaining - b.daysRemaining);
    tenants.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    const growthSeries: SuperAdminBillingOverview['growthSeries'] = months.map((m, idx) => ({
      month: m.label,
      totalTenants: m.totalTenants,
      standardCount: m.standardCount,
      premiumCount: m.premiumCount,
      basicCount: m.standardCount,
      professionalCount: m.premiumCount,
      mrrKes: idx === 5 ? Math.max(monthlyRecurringRevenueKes, m.revenue) : m.revenue,
    }));

    return {
      pricingConfig: this.getPricingConfig(),
      metrics: {
        totalBusinesses: tenants.length,
        totalPharmacies: tenants.length,
        activeSubscribers,
        expiringSoonCount,
        expiredSubscriptions,
        pendingPaymentCount,
        cancelledCount,
        suspendedBusinesses,
        standardSubscribers,
        premiumSubscribers,
        basicSubscribers: standardSubscribers,
        professionalSubscribers: premiumSubscribers,
        monthlyRecurringRevenueKes,
        annualRecurringValueKes,
        totalCollectedKes,
        failedPaymentsCount,
        pendingVerificationCount,
      },
      growthSeries,
      // Bound payload size sent over HTTP so Super Admin dashboard stays fast even at 10,000+ tenants
      tenants: tenants.slice(0, 500),
      payments: this.state.payments.slice(0, 200),
      failedOrPendingPayments,
      upcomingRenewals: upcomingRenewals.slice(0, 200),
      auditLogs: this.state.auditLogs.slice(0, 150),
    };
  }

  async resetAllData(): Promise<{ clearedTenants: number; clearedPayments: number }> {
    const clearedTenants = Object.keys(this.state.tenants).length;
    const clearedPayments = this.state.payments.length;
    this.state = {
      pricingConfig: { ...DEFAULT_PLATFORM_PRICING },
      tenants: {},
      payments: [],
      auditLogs: [],
      priorityTickets: [],
    };
    this.rebuildIndexes();
    await this.persist();
    return { clearedTenants, clearedPayments };
  }
}
