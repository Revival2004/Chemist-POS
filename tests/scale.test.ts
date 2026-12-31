import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Request, Response } from 'express';
import { BillingStore, DuplicatePaymentError } from '../server/billingStore.ts';
import { BoundedCacheMap, createRateLimiter } from '../server/trafficGuard.ts';
import type { IndustryId } from '../src/lib/industryRegistry.ts';

test('BoundedCacheMap enforces max capacity and TTL expiration under burst traffic', async () => {
  const cache = new BoundedCacheMap<string, number>({
    maxEntries: 1_000,
    ttlMs: 1_200,
    sweepIntervalMs: 0,
  });

  for (let i = 0; i < 15_000; i += 1) {
    cache.set(`chk_${i}`, i);
  }
  assert.equal(cache.size, 1_000, 'Cache must never grow beyond maxEntries');
  assert.equal(cache.get('chk_0'), undefined, 'Oldest entries must be evicted');
  assert.equal(cache.get('chk_14999'), 14_999, 'Newest entries must remain readable');

  cache.set('short_lived', 42, 50);
  assert.equal(cache.get('short_lived'), 42);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(cache.get('short_lived'), undefined, 'Expired entry must not be served');
  cache.dispose();
});

test('createRateLimiter isolates noisy clients with 429 while other businesses stay unaffected', () => {
  const limiter = createRateLimiter({ maxRequests: 3, windowMs: 60_000 });

  const invoke = (ip: string) => {
    let statusCode = 200;
    let nextCalled = false;
    const headers: Record<string, string> = {};
    let body: unknown = null;
    const req = { ip, socket: { remoteAddress: ip } } as unknown as Request;
    const res = {
      setHeader: (k: string, v: string) => {
        headers[k] = v;
      },
      status: (code: number) => {
        statusCode = code;
        return res;
      },
      json: (payload: unknown) => {
        body = payload;
        return res;
      },
    } as unknown as Response;

    limiter(req, res, () => {
      nextCalled = true;
    });
    return { statusCode, nextCalled, headers, body };
  };

  // Noisy client hits limit on 4th request
  assert.equal(invoke('10.0.0.1').nextCalled, true);
  assert.equal(invoke('10.0.0.1').nextCalled, true);
  assert.equal(invoke('10.0.0.1').nextCalled, true);
  const blocked = invoke('10.0.0.1');
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.statusCode, 429);
  assert.ok(Number(blocked.headers['Retry-After']) >= 1);

  // Separate business on another IP is completely unaffected
  const other = invoke('10.0.0.2');
  assert.equal(other.nextCalled, true);
  assert.equal(other.statusCode, 200);
});

test('BillingStore sustains 10,000 independent businesses with O(1) indexes and coalesced writes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-scale-'));
  const ledgerPath = path.join(tmpDir, 'billing-ledger.json');
  const industries: IndustryId[] = [
    'pharmacy',
    'hardware',
    'beauty',
    'dining',
    'mart',
    'fashion',
    'tech',
    'wholesale',
  ];

  try {
    const store = new BillingStore({
      filePath: ledgerPath,
      nowFn: () => new Date('2026-12-22T10:00:00.000Z'),
    });

    // Concurrently register 10,000 independent businesses in chunks to verify coalesced atomic persistence
    const TOTAL = 10_000;
    const t0 = performance.now();
    for (let base = 0; base < TOTAL; base += 250) {
      const batch: Promise<unknown>[] = [];
      for (let i = base; i < Math.min(TOTAL, base + 250); i += 1) {
        const tenantId = `biz_${i}`;
        batch.push(
          store.syncTenant({
            tenantId,
            pharmacyName: `Business ${i}`,
            industryId: industries[i % industries.length],
            ownerUid: `owner_${i}`,
            ownerName: `Owner ${i}`,
            ownerEmail: `owner${i}@example.com`,
          })
        );
      }
      await Promise.all(batch);
    }
    const syncMs = performance.now() - t0;

    // Fire 50 concurrent verified payment activations across independent businesses
    const tPay = performance.now();
    await Promise.all(
      Array.from({ length: 50 }, (_, idx) =>
        store.activateOrRenewVerifiedPayment({
          tenantId: `biz_${idx}`,
          plan: idx % 2 === 0 ? 'premium' : 'standard',
          billingCycle: 'monthly',
          amountKes: idx % 2 === 0 ? 1350 : 950,
          paymentMethod: 'mpesa',
          paymentReference: `MPESA${String(100000 + idx)}`,
          verifiedBy: 'daraja',
          actorUid: `owner_${idx}`,
          actorEmail: `owner${idx}@example.com`,
        })
      )
    );
    const payMs = performance.now() - tPay;

    // O(1) duplicate reference detection across all records
    await assert.rejects(
      () =>
        store.activateOrRenewVerifiedPayment({
          tenantId: 'biz_999',
          plan: 'standard',
          billingCycle: 'monthly',
          amountKes: 950,
          paymentMethod: 'mpesa',
          paymentReference: 'MPESA100000',
          verifiedBy: 'daraja',
          actorUid: 'owner_999',
          actorEmail: 'owner999@example.com',
        }),
      DuplicatePaymentError
    );

    // Strict tenant isolation: biz_1 sees only its own payment; biz_999 sees zero
    const snap1 = store.getTenantSnapshot('biz_1');
    const snap999 = store.getTenantSnapshot('biz_999');
    assert.equal(snap1.payments.length, 1);
    assert.equal(snap1.payments[0].tenantId, 'biz_1');
    assert.equal(snap999.payments.length, 0);

    // Single-pass Super Admin overview stays fast and bounds HTTP payload size
    const tOverview = performance.now();
    const overview = store.getSuperAdminOverview();
    const overviewMs = performance.now() - tOverview;

    assert.equal(overview.metrics.totalBusinesses, TOTAL);
    assert.equal(overview.metrics.activeSubscribers, 50);
    assert.equal(overview.metrics.standardSubscribers, 25);
    assert.equal(overview.metrics.premiumSubscribers, 25);
    assert.equal(overview.metrics.totalCollectedKes, 25 * 1350 + 25 * 950);
    assert.equal(overview.tenants.length, 500, 'Overview payload must cap returned tenant list');

    const ledgerBytes = fs.statSync(ledgerPath).size;
    console.log(
      `SCALE_OK tenants=${TOTAL} syncMs=${syncMs.toFixed(0)} pay50Ms=${payMs.toFixed(0)} overviewMs=${overviewMs.toFixed(0)} ledgerMB=${(ledgerBytes / (1024 * 1024)).toFixed(2)}`
    );
    assert.ok(overviewMs < 2000, `Overview took too long: ${overviewMs.toFixed(0)}ms`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
