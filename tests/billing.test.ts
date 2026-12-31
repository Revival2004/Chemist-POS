import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createBillingRouter } from '../server/billingRouter.ts';
import { BillingStore, DuplicatePaymentError } from '../server/billingStore.ts';
import {
  computeDaysRemaining,
  computeSubscriptionStatus,
  getExpiryNotificationStage,
  getPlanCyclePriceKes,
  hasFeatureAccess,
  normalizePlanId,
  PLAN_CATALOG,
  SUPER_ADMIN_EMAIL,
} from '../src/lib/subscriptionPolicy.ts';

function createTempStore(fixedDateIso = '2026-06-01T10:00:00.000Z') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-billing-test-'));
  const filePath = path.join(dir, 'ledger.json');
  let now = new Date(fixedDateIso);
  const store = new BillingStore({
    filePath,
    nowFn: () => now,
  });
  return {
    store,
    setNow: (iso: string) => {
      now = new Date(iso);
    },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('Universal Standard & Premium pricing catalog, legacy alias normalization, and zero lifetime dates', () => {
  assert.equal(PLAN_CATALOG.standard.priceKes, 950);
  assert.equal(PLAN_CATALOG.standard.annualPriceKes, 8000);
  assert.equal(PLAN_CATALOG.standard.billingCycle, 'monthly');
  assert.equal(PLAN_CATALOG.standard.cycleDays, 30);
  assert.equal(PLAN_CATALOG.standard.maxBranches, 1);

  assert.equal(PLAN_CATALOG.premium.priceKes, 1350);
  assert.equal(PLAN_CATALOG.premium.annualPriceKes, 10000);
  assert.equal(PLAN_CATALOG.premium.billingCycle, 'monthly');
  assert.equal(PLAN_CATALOG.premium.cycleDays, 30);
  assert.equal(PLAN_CATALOG.premium.maxBranches, null);

  assert.equal(normalizePlanId('basic'), 'standard');
  assert.equal(normalizePlanId('standard'), 'standard');
  assert.equal(normalizePlanId('pro'), 'premium');
  assert.equal(normalizePlanId('professional'), 'premium');
  assert.equal(normalizePlanId('premium'), 'premium');

  assert.equal(getPlanCyclePriceKes('standard', 'annual'), 8000);
  assert.equal(getPlanCyclePriceKes('premium', 'annual'), 10000);

  // Legacy 2099-12-31 lifetime date must never remain active indefinitely
  assert.equal(computeDaysRemaining('2099-12-31', '2026-06-01'), 0);
  assert.equal(getExpiryNotificationStage({ expiryDate: '2026-06-08', referenceDateStr: '2026-06-01' }), '7d');
  assert.equal(getExpiryNotificationStage({ expiryDate: '2026-06-04', referenceDateStr: '2026-06-01' }), '3d');
  assert.equal(getExpiryNotificationStage({ expiryDate: '2026-06-02', referenceDateStr: '2026-06-01' }), '1d');
  assert.equal(getExpiryNotificationStage({ expiryDate: '2026-06-01', referenceDateStr: '2026-06-01' }), '0d');
  assert.equal(getExpiryNotificationStage({ expiryDate: '2026-05-31', referenceDateStr: '2026-06-01' }), 'expired');
  assert.equal(computeSubscriptionStatus({ expiryDate: '2026-05-31', referenceDateStr: '2026-06-01' }), 'expired');
  // Grace period holds status operational up to -gracePeriodDays
  assert.equal(
    computeSubscriptionStatus({ expiryDate: '2026-05-30', referenceDateStr: '2026-06-01', gracePeriodDays: 3 }),
    'expiring_soon'
  );
  assert.equal(
    computeSubscriptionStatus({ expiryDate: '2026-05-27', referenceDateStr: '2026-06-01', gracePeriodDays: 3 }),
    'expired'
  );
});

test('Multi-cycle activation, early renewal, upgrade, downgrade, pricing updates, and suspension enforcement', async () => {
  const { store, setNow, cleanup } = createTempStore('2026-06-01T08:00:00.000Z');
  try {
    // Initial tenant sync strips any legacy 2099-12-31 lifetime payload and normalizes pro -> premium
    const synced = await store.syncTenant({
      tenantId: 'tenant_acme',
      pharmacyName: 'Acme Chemist',
      industryId: 'pharmacy',
      ownerUid: 'uid_owner_1',
      ownerName: 'Dr. Jane',
      ownerEmail: 'jane@acmepharmacy.co.ke',
      legacySubscription: {
        plan: 'pro',
        status: 'active',
        nextBillingDate: '2099-12-31',
        lastPaymentRef: 'LIFETIME-PRO-OWNER',
      },
    });
    assert.equal(synced.tenant.plan, 'premium');
    assert.equal(synced.tenant.monthlyPriceKes, 1350);
    assert.equal(synced.tenant.expiryDate, '2026-07-01');
    assert.notEqual(synced.tenant.expiryDate, '2099-12-31');

    // Activate Standard Plan (KSh 950/month) for a fresh hardware tenant
    await store.syncTenant({
      tenantId: 'tenant_std',
      pharmacyName: 'Revival Hardware',
      industryId: 'hardware',
      ownerUid: 'uid_owner_2',
      ownerName: 'Paul Kamau',
      ownerEmail: 'paul@revivalhardware.co.ke',
    });

    const activated = await store.activateOrRenewVerifiedPayment({
      tenantId: 'tenant_std',
      plan: 'standard',
      billingCycle: 'monthly',
      amountKes: 950,
      paymentMethod: 'mpesa',
      paymentReference: 'UBK100STD01',
      verifiedBy: 'daraja',
      actorUid: 'uid_owner_2',
      actorEmail: 'paul@revivalhardware.co.ke',
    });
    assert.equal(activated.tenant.plan, 'standard');
    assert.equal(activated.tenant.expiryDate, '2026-07-01');
    assert.equal(activated.payment.status, 'paid');

    // Duplicate payment reference must be rejected (409)
    await assert.rejects(
      () =>
        store.activateOrRenewVerifiedPayment({
          tenantId: 'tenant_std',
          plan: 'standard',
          billingCycle: 'monthly',
          amountKes: 950,
          paymentMethod: 'mpesa',
          paymentReference: 'ubk100std01',
          verifiedBy: 'daraja',
          actorUid: 'uid_owner_2',
          actorEmail: 'paul@revivalhardware.co.ke',
        }),
      DuplicatePaymentError
    );

    // Annual renewal extends +365 days from existing active expiry (2026-07-01 -> 2027-07-01)
    setNow('2026-06-28T09:00:00.000Z');
    const renewedAnnual = await store.activateOrRenewVerifiedPayment({
      tenantId: 'tenant_std',
      plan: 'standard',
      billingCycle: 'annual',
      amountKes: 8000,
      paymentMethod: 'paystack',
      paymentReference: 'PS-ANNUAL-002',
      verifiedBy: 'paystack',
      actorUid: 'uid_owner_2',
      actorEmail: 'paul@revivalhardware.co.ke',
    });
    assert.equal(renewedAnnual.tenant.expiryDate, '2027-07-01');
    assert.equal(renewedAnnual.tenant.billingCycle, 'annual');
    assert.equal(renewedAnnual.payment.actionType, 'renewal');

    // Upgrade Standard -> Premium Annual (KSh 10,000)
    const upgraded = await store.activateOrRenewVerifiedPayment({
      tenantId: 'tenant_std',
      plan: 'premium',
      billingCycle: 'annual',
      amountKes: 10000,
      paymentMethod: 'mpesa',
      paymentReference: 'UBK200PREMUPG',
      verifiedBy: 'daraja',
      actorUid: 'uid_owner_2',
      actorEmail: 'paul@revivalhardware.co.ke',
    });
    assert.equal(upgraded.tenant.plan, 'premium');
    assert.equal(upgraded.payment.actionType, 'upgrade');
    assert.equal(hasFeatureAccess(upgraded.tenant, 'profit_loss', '2026-06-28'), true);

    // Super Admin suspends and unsuspends business
    const suspended = await store.adminManageTenant({
      tenantId: 'tenant_std',
      operation: 'suspend',
      notes: 'Compliance hold',
      actorUid: 'uid_super',
      actorEmail: SUPER_ADMIN_EMAIL,
    });
    assert.equal(suspended.suspended, true);
    assert.equal(store.checkFeature('tenant_std', 'profit_loss').allowed, false);
    assert.equal(store.checkFeature('tenant_std', 'profit_loss').statusCode, 403);

    const restored = await store.adminManageTenant({
      tenantId: 'tenant_std',
      operation: 'unsuspend',
      actorUid: 'uid_super',
      actorEmail: SUPER_ADMIN_EMAIL,
    });
    assert.equal(restored.suspended, false);
    assert.equal(store.checkFeature('tenant_std', 'profit_loss').allowed, true);

    // Downgrade Premium -> Standard retains paid cycle & gates Premium features
    const downgraded = await store.downgradeTenantPlan({
      tenantId: 'tenant_std',
      actorUid: 'uid_owner_2',
      actorEmail: 'paul@revivalhardware.co.ke',
    });
    assert.equal(downgraded.plan, 'standard');
    assert.equal(downgraded.monthlyPriceKes, 950);
    assert.equal(hasFeatureAccess(downgraded, 'profit_loss', '2026-06-28'), false);
    assert.equal(hasFeatureAccess(downgraded, 'multi_branch', '2026-06-28'), false);

    // Super Admin updates pricing config (e.g., enable multi-year 3y/4y/5y & 5-day grace)
    const updatedPricing = await store.updatePricingConfig(
      { multiYearEnabled: true, gracePeriodDays: 5, standardMonthlyKes: 990 },
      'uid_super',
      SUPER_ADMIN_EMAIL
    );
    assert.equal(updatedPricing.multiYearEnabled, true);
    assert.equal(updatedPricing.gracePeriodDays, 5);
    assert.equal(updatedPricing.standardMonthlyKes, 990);

    // Advance past expiry + grace period -> expired status, tenant preserved, features locked
    setNow('2027-07-10T10:00:00.000Z');
    const expiredSnapshot = store.getTenantSnapshot('tenant_std');
    assert.equal(expiredSnapshot.tenant.status, 'expired');
    assert.equal(expiredSnapshot.reminderStage, 'expired');
    const featCheck = store.checkFeature('tenant_std', 'prescriptions');
    assert.equal(featCheck.allowed, false);
    assert.equal(featCheck.statusCode, 402);
  } finally {
    cleanup();
  }
});

test('Manual M-Pesa pending verification, Super Admin approval, pricing endpoint, and HTTP route enforcement', async () => {
  const { store, cleanup } = createTempStore('2026-06-01T10:00:00.000Z');
  const { router } = createBillingRouter({
    store,
    tokenVerifier: async (token) => {
      if (token === 'token_super') {
        return {
          uid: 'uid_super',
          email: SUPER_ADMIN_EMAIL,
          name: 'Revival Thuranira',
          emailVerified: true,
          isSuperAdmin: true,
        };
      }
      if (token === 'token_std') {
        return {
          uid: 'uid_std_user',
          email: 'owner@mart.co.ke',
          name: 'Mart Owner',
          emailVerified: true,
          isSuperAdmin: false,
        };
      }
      throw new Error('Invalid token');
    },
  });

  const app = express();
  app.use(express.json());
  app.use(router);

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 0. Public pricing endpoint works cleanly
    const pricingRes = await fetch(`${baseUrl}/api/billing/pricing`);
    assert.equal(pricingRes.status, 200);
    const pricingJson = (await pricingRes.json()) as {
      pricingConfig: { standardMonthlyKes: number; premiumMonthlyKes: number };
    };
    assert.equal(pricingJson.pricingConfig.standardMonthlyKes, 950);
    assert.equal(pricingJson.pricingConfig.premiumMonthlyKes, 1350);

    // 1. Unauthenticated request blocked (401)
    const unauthRes = await fetch(`${baseUrl}/api/billing/entitlements`);
    assert.equal(unauthRes.status, 401);

    // 2. Standard tenant sync -> defaults to pending_payment (402 until paid)
    const syncRes = await fetch(`${baseUrl}/api/billing/tenant/sync`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer token_std',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ pharmacyName: 'Insight Mart Westlands', industryId: 'supermarket' }),
    });
    assert.equal(syncRes.status, 200);
    const syncJson = (await syncRes.json()) as { tenant: { tenantId: string; plan: string; status: string } };
    assert.equal(syncJson.tenant.plan, 'standard');
    assert.equal(syncJson.tenant.status, 'pending_payment');
    const tenantId = syncJson.tenant.tenantId;

    const unpaidExport = await fetch(`${baseUrl}/api/reports/export-authorized`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token_std', 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId, format: 'pdf' }),
    });
    assert.equal(unpaidExport.status, 402);

    // Activate Standard Plan (KSh 950/month)
    await store.activateOrRenewVerifiedPayment({
      tenantId,
      plan: 'standard',
      billingCycle: 'monthly',
      amountKes: 950,
      paymentMethod: 'mpesa',
      paymentReference: 'UBK000INIT1',
      verifiedBy: 'daraja',
      actorUid: 'uid_std_user',
      actorEmail: 'owner@mart.co.ke',
    });

    // 3. Active Standard user denied Premium features (403)
    const exportDenied = await fetch(`${baseUrl}/api/reports/export-authorized`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token_std', 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId, format: 'pdf' }),
    });
    assert.equal(exportDenied.status, 403);

    const branchDenied = await fetch(`${baseUrl}/api/branches/authorize`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token_std', 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId, currentBranchCount: 1 }),
    });
    assert.equal(branchDenied.status, 403);

    const superDenied = await fetch(`${baseUrl}/api/super-admin/billing/overview`, {
      headers: { Authorization: 'Bearer token_std' },
    });
    assert.equal(superDenied.status, 403);

    // 4. Manual M-Pesa submission for Annual Premium stays pending_verification (KSh 10,000)
    const manualRes = await fetch(`${baseUrl}/api/billing/subscription/mpesa/submit-reference`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token_std', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId,
        plan: 'premium',
        billingCycle: 'annual',
        paymentReference: 'UBK999PEND1',
        phone: '0712345678',
        billingEmail: 'owner@mart.co.ke',
      }),
    });
    assert.equal(manualRes.status, 202);
    const manualJson = (await manualRes.json()) as {
      status: string;
      payment: { id: string; amountKes: number; billingCycle: string };
      tenant: { plan: string };
    };
    assert.equal(manualJson.status, 'pending_verification');
    assert.equal(manualJson.payment.amountKes, 10000);
    assert.equal(manualJson.payment.billingCycle, 'annual');
    assert.equal(manualJson.tenant.plan, 'standard'); // Still Standard until approved!

    // Duplicate manual ref rejected with 409
    const dupManualRes = await fetch(`${baseUrl}/api/billing/subscription/mpesa/submit-reference`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token_std', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId,
        plan: 'premium',
        billingCycle: 'annual',
        paymentReference: 'UBK999PEND1',
        phone: '0712345678',
        billingEmail: 'owner@mart.co.ke',
      }),
    });
    assert.equal(dupManualRes.status, 409);

    // 5. Super Admin approves pending M-Pesa payment -> activates Premium Annual (2026-07-01? Wait: upgrade from Standard on 2026-06-01 sets +365 days -> 2027-06-01)
    const approveRes = await fetch(
      `${baseUrl}/api/super-admin/billing/payments/${manualJson.payment.id}/resolve`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer token_super', 'Content-Type': 'application/json' },
        body: JSON.stringify({ resolution: 'approve' }),
      }
    );
    assert.equal(approveRes.status, 200);
    const approveJson = (await approveRes.json()) as {
      tenant: { plan: string; expiryDate: string; billingCycle: string };
    };
    assert.equal(approveJson.tenant.plan, 'premium');
    assert.equal(approveJson.tenant.billingCycle, 'annual');
    assert.equal(approveJson.tenant.expiryDate, '2027-06-01');

    // Now Premium endpoints succeed (200 / 201)
    const exportAllowed = await fetch(`${baseUrl}/api/reports/export-authorized`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token_std', 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId, format: 'pdf' }),
    });
    assert.equal(exportAllowed.status, 200);

    // 6. Super Admin can suspend business (403 on operational checks)
    const suspendRes = await fetch(`${baseUrl}/api/super-admin/billing/tenants/${tenantId}/manage`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token_super', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'suspend', notes: 'Suspended for verification' }),
    });
    assert.equal(suspendRes.status, 200);

    const suspendedBranchRes = await fetch(`${baseUrl}/api/branches/authorize`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token_std', 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId, currentBranchCount: 0 }),
    });
    assert.equal(suspendedBranchRes.status, 403);
  } finally {
    server.close();
    cleanup();
  }
});
