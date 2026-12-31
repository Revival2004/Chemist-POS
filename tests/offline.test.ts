import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BillingStore } from '../server/billingStore.ts';
import { computeReportsSnapshot } from '../src/lib/analyticsEngine.ts';
import { buildWhatsAppReceiptText, computeShiftTotalsAfterRefund } from '../src/lib/clinical.ts';
import {
  applyQueuedOpsToState,
  clearAllOfflineStorage,
  enqueueOfflineOp,
  getActiveBootStaffSession,
  getBusinessQueueKey,
  getBusinessSnapshotKey,
  getOfflineQueue,
  getValidOfflineAuthCache,
  isNetworkOrOfflineError,
  loadOfflineSnapshot,
  markStaffLoggedOut,
  OFFLINE_AUTH_TTL_MS,
  saveActiveStaffCache,
  saveOfflineSnapshot,
  type OfflineAppState,
  type OfflineQueuedOp,
} from '../src/lib/offlineCache.ts';
import { LEGACY_ROOT_BUSINESS_ID } from '../src/lib/tenantScope.ts';
import {
  clearAllSessionProgress,
  readSessionProgress,
  writeSessionProgress,
} from '../src/lib/sessionProgress.ts';
import type { StoreSettings } from '../src/types/pharmacy.ts';

function createBaseSettings(): StoreSettings {
  return {
    pharmacyName: 'BlueCross Test Pharmacy',
    branchName: 'Main Branch',
    phone: '+254 700 000 000',
    address: 'Nairobi, Kenya',
    currency: 'KES',
    defaultVatRate: 16,
    receiptFooter: 'Thank you',
    lowStockDefaultThreshold: 10,
    expiryAlertDays: 90,
    loyaltyEnabled: true,
    loyaltyPointsPer100Kes: 1,
    loyaltyRedeemKesPerPoint: 1,
    loyaltyTierSilverThreshold: 10000,
    loyaltyTierGoldThreshold: 50000,
  };
}

function createEmptyAppState(): OfflineAppState {
  return {
    settings: createBaseSettings(),
    products: [],
    batches: [],
    patients: [],
    prescriptions: [
      {
        id: 'rx_1',
        rxNumber: 'RX-2026-001',
        patientId: 'pat_1',
        patientName: 'Grace Wanjiku',
        prescriberName: 'Dr. Kamau',
        items: [
          {
            productId: 'prod_1',
            drugName: 'Amoxicillin 500mg',
            dosageInstructions: '1 cap TDS x5d',
            durationDays: 5,
            qtyPrescribed: 10,
            dispensedQty: 0,
          },
        ],
        status: 'verified',
        createdByUid: 'uid_admin',
        createdAt: '2026-06-01T08:00:00.000Z',
        updatedAt: '2026-06-01T08:00:00.000Z',
      },
    ],
    sales: [],
    shifts: [],
    expenses: [],
    dailyClosures: [],
    suppliers: [],
    purchaseOrders: [],
    supplierPayments: [],
    adjustments: [],
  };
}

test('OFFLINE_AUTH_TTL_MS spans 7 days and isNetworkOrOfflineError detects transient errors', () => {
  assert.equal(OFFLINE_AUTH_TTL_MS, 7 * 24 * 60 * 60 * 1000);
  assert.equal(isNetworkOrOfflineError({ code: 'unavailable', message: 'Backend unreachable' }), true);
  assert.equal(isNetworkOrOfflineError({ code: 'auth/network-request-failed' }), true);
  assert.equal(isNetworkOrOfflineError({ code: 'permission-denied', message: 'Missing permissions' }), false);
});

test('applyQueuedOpsToState replays all 15 offline operation types consistently', () => {
  const ops: OfflineQueuedOp[] = [
    {
      id: 'q1',
      type: 'patient_upsert',
      createdAtIso: '2026-06-01T08:01:00.000Z',
      mode: 'create',
      patientId: 'pat_1',
      isPharmacistOrAdmin: true,
      createdByUid: 'uid_admin',
      data: {
        fullName: 'Grace Wanjiku',
        phone: '+254711000111',
        gender: 'Female',
        allergies: ['Penicillin'],
        chronicConditions: [],
      },
    },
    {
      id: 'q2',
      type: 'patient_upsert',
      createdAtIso: '2026-06-01T08:02:00.000Z',
      mode: 'update',
      patientId: 'pat_1',
      isPharmacistOrAdmin: false,
      createdByUid: 'uid_cashier',
      data: {
        fullName: 'Grace Wanjiku',
        phone: '+254722000222',
        email: 'grace@example.com',
        gender: 'Female',
        allergies: [],
        chronicConditions: [],
      },
    },
    {
      id: 'q3',
      type: 'supplier_create',
      createdAtIso: '2026-06-01T08:03:00.000Z',
      supplierId: 'sup_1',
      createdByUid: 'uid_admin',
      data: {
        name: 'Cosmos Pharma',
        contactPerson: 'Peter Njoroge',
        phone: '+254733000333',
        email: 'orders@cosmos.co.ke',
        kraPin: 'P051111111A',
        paymentTerms: 'Net 30',
        leadTimeDays: 2,
        active: true,
      },
    },
    {
      id: 'q4',
      type: 'product_upsert',
      createdAtIso: '2026-06-01T08:04:00.000Z',
      mode: 'create',
      productId: 'prod_1',
      createdByUid: 'uid_admin',
      data: {
        sku: 'AMX-500',
        barcode: '6160001001',
        brandName: 'Amoxil',
        genericName: 'Amoxicillin',
        activeIngredient: 'Amoxicillin 500mg',
        manufacturer: 'Cosmos',
        category: 'Antibiotics',
        dosageForm: 'Capsule',
        strength: '500mg',
        unitOfMeasure: 'Pack (10s)',
        isRxRequired: true,
        isControlled: false,
        drugClass: 'Penicillin',
        interactionTags: ['penicillin'],
        taxCategory: 'exempt',
        reorderLevel: 10,
        defaultSellingPrice: 250,
        photoUrl: '',
        active: true,
      },
    },
    {
      id: 'q5',
      type: 'product_upsert',
      createdAtIso: '2026-06-01T08:04:30.000Z',
      mode: 'update',
      productId: 'prod_1',
      createdByUid: 'uid_admin',
      data: {
        sku: 'AMX-500',
        barcode: '6160001001',
        brandName: 'Amoxil 500mg',
        genericName: 'Amoxicillin',
        activeIngredient: 'Amoxicillin 500mg',
        manufacturer: 'Cosmos',
        category: 'Antibiotics',
        dosageForm: 'Capsule',
        strength: '500mg',
        unitOfMeasure: 'Pack (10s)',
        isRxRequired: true,
        isControlled: false,
        drugClass: 'Penicillin',
        interactionTags: ['penicillin'],
        taxCategory: 'exempt',
        reorderLevel: 10,
        defaultSellingPrice: 260,
        photoUrl: '',
        active: true,
      },
    },
    {
      id: 'q6',
      type: 'batch_receive',
      createdAtIso: '2026-06-01T08:05:00.000Z',
      batchId: 'bat_1',
      productId: 'prod_1',
      batchNumber: 'LOT-101',
      expiryDate: '2027-12-31',
      qtyReceived: 50,
      costPrice: 150,
      sellingPrice: 260,
      supplierId: 'sup_1',
      branchId: 'main',
      branchName: 'Main Branch',
      status: 'active',
      createdByUid: 'uid_admin',
      updatedProductPhotoUrl: 'data:image/png;base64,AAA',
    },
    {
      id: 'q7',
      type: 'stock_adjustment',
      createdAtIso: '2026-06-01T08:06:00.000Z',
      adjId: 'adj_1',
      productId: 'prod_1',
      productName: 'Amoxil 500mg',
      batchId: 'bat_1',
      batchNumber: 'LOT-101',
      branchId: 'main',
      branchName: 'Main Branch',
      qtyDelta: -2,
      nextQtyRemaining: 48,
      nextBatchStatus: 'active',
      reason: 'damaged',
      notes: 'Crushed blister packs',
      performedByUid: 'uid_admin',
      performedByName: 'Admin',
    },
    {
      id: 'q8',
      type: 'shift_open',
      createdAtIso: '2026-06-01T08:10:00.000Z',
      shiftId: 'shf_1',
      staffUid: 'uid_admin',
      staffName: 'Admin',
      branchId: 'main',
      branchName: 'Main Branch',
      openingFloat: 5000,
    },
    {
      id: 'q9',
      type: 'sale',
      createdAtIso: '2026-06-01T08:15:00.000Z',
      saleId: 'sal_1',
      receiptNumber: 'BC-1001',
      shiftId: 'shf_1',
      cashierUid: 'uid_admin',
      cashierName: 'Admin',
      branchId: 'main',
      branchName: 'Main Branch',
      patientId: 'pat_1',
      patientName: 'Grace Wanjiku',
      rxId: 'rx_1',
      items: [
        {
          productId: 'prod_1',
          batchId: 'bat_1',
          batchNumber: 'LOT-101',
          name: 'Amoxil 500mg',
          genericName: 'Amoxicillin',
          qty: 4,
          unitPrice: 260,
          costPrice: 150,
          discount: 0,
          taxCategory: 'exempt',
          vatAmount: 0,
          lineTotal: 1040,
        },
      ],
      subtotal: 1040,
      discountTotal: 0,
      vatTotal: 0,
      exemptTotal: 1040,
      grandTotal: 1040,
      payments: [{ method: 'cash', amount: 1040 }],
      loyaltyPointsEarned: 10,
      addCash: 1040,
      addMpesa: 0,
      addCard: 0,
      addInsurance: 0,
      batchDeductions: [{ batchId: 'bat_1', newQtyRemaining: 44 }],
    },
    {
      id: 'q10',
      type: 'sale_refund',
      createdAtIso: '2026-06-01T08:20:00.000Z',
      saleId: 'sal_1',
      receiptNumber: 'BC-1001',
      restockOnRefund: true,
      staffUid: 'uid_admin',
      staffName: 'Admin',
    },
    {
      id: 'q11',
      type: 'shift_close',
      createdAtIso: '2026-06-01T08:25:00.000Z',
      shiftId: 'shf_1',
      countedCash: 5000,
      variance: 0,
      notes: 'Balanced drawer',
      closedAtIso: '2026-06-01T08:25:00.000Z',
    },
    {
      id: 'q12',
      type: 'po_create',
      createdAtIso: '2026-06-01T08:30:00.000Z',
      poId: 'po_1',
      poNumber: 'PO-2026-1001',
      supplierId: 'sup_1',
      supplierName: 'Cosmos Pharma',
      branchId: 'main',
      branchName: 'Main Branch',
      items: [
        {
          productId: 'prod_1',
          productName: 'Amoxil 500mg',
          qtyOrdered: 20,
          qtyReceived: 0,
          unitCost: 150,
          lineTotal: 3000,
        },
      ],
      totalCost: 3000,
      expectedDate: '2026-06-05',
      notes: 'Urgent order',
      createdByUid: 'uid_admin',
    },
    {
      id: 'q13',
      type: 'po_receive_grn',
      createdAtIso: '2026-06-01T08:35:00.000Z',
      poId: 'po_1',
      poNumber: 'PO-2026-1001',
      supplierId: 'sup_1',
      branchId: 'main',
      branchName: 'Main Branch',
      nextItems: [
        {
          productId: 'prod_1',
          productName: 'Amoxil 500mg',
          qtyOrdered: 20,
          qtyReceived: 20,
          unitCost: 150,
          lineTotal: 3000,
        },
      ],
      nextStatus: 'received',
      allFullyReceived: true,
      notes: 'Goods received',
      createdByUid: 'uid_admin',
      batchesToCreate: [
        {
          batchId: 'bat_2',
          productId: 'prod_1',
          batchNumber: 'GRN-1001-1',
          expiryDate: '2028-01-31',
          qtyReceived: 20,
          costPrice: 150,
          sellingPrice: 260,
          status: 'active',
        },
      ],
    },
    {
      id: 'q14',
      type: 'supplier_payment',
      createdAtIso: '2026-06-01T08:40:00.000Z',
      paymentId: 'spay_1',
      supplierId: 'sup_1',
      supplierName: 'Cosmos Pharma',
      poId: 'po_1',
      poNumber: 'PO-2026-1001',
      amount: 3000,
      paymentMethod: 'mpesa',
      reference: 'UBK555999',
      dateStr: '2026-06-01',
      notes: 'Settled invoice',
      branchId: 'main',
      recordedByUid: 'uid_admin',
      recordedByName: 'Admin',
    },
    {
      id: 'q15',
      type: 'expense_create',
      createdAtIso: '2026-06-01T08:45:00.000Z',
      expenseId: 'exp_1',
      title: 'Electricity Token',
      category: 'utilities',
      amount: 1500,
      paymentMethod: 'cash',
      dateStr: '2026-06-01',
      notes: 'Prepaid meter',
      branchId: 'main',
      branchName: 'Main Branch',
      recordedByUid: 'uid_admin',
      recordedByName: 'Admin',
    },
    {
      id: 'q16',
      type: 'settings_update',
      createdAtIso: '2026-06-01T08:50:00.000Z',
      settings: {
        ...createBaseSettings(),
        pharmacyName: 'Updated Offline Care Chemist',
      },
      updatedByUid: 'uid_admin',
      personalDisplayName: 'Dr. Revival',
    },
  ];

  const finalState = applyQueuedOpsToState(createEmptyAppState(), ops);

  // Patient updated + loyalty accrued during sale
  assert.equal(finalState.patients.length, 1);
  assert.equal(finalState.patients[0].phone, '+254722000222');
  assert.equal(finalState.patients[0].loyaltyPoints, 10);
  assert.equal(finalState.patients[0].lifetimeSpend, 1040);

  // Product updated + photo carried from batch_receive
  assert.equal(finalState.products.length, 1);
  assert.equal(finalState.products[0].brandName, 'Amoxil 500mg');
  assert.equal(finalState.products[0].photoUrl, 'data:image/png;base64,AAA');

  // Batch 1: 50 - 2 (damage) - 4 (sale) + 4 (refund restock) = 48; Batch 2 from GRN = 20
  assert.equal(finalState.batches.length, 2);
  const bat1 = finalState.batches.find((b) => b.id === 'bat_1');
  const bat2 = finalState.batches.find((b) => b.id === 'bat_2');
  assert.equal(bat1?.qtyRemaining, 48);
  assert.equal(bat2?.qtyRemaining, 20);

  // Adjustments: 1 manual + 1 refund restock
  assert.equal(finalState.adjustments.length, 2);

  // Sale marked refunded, Rx dispensed, Shift closed with expectedCash reversed back to 5000 float
  assert.equal(finalState.sales[0].status, 'refunded');
  assert.equal(finalState.prescriptions[0].status, 'dispensed');
  assert.equal(finalState.shifts[0].status, 'closed');
  assert.equal(finalState.shifts[0].expectedCash, 5000);
  assert.equal(finalState.shifts[0].cashSales, 0);
  assert.equal(finalState.shifts[0].salesCount, 0);

  // Supplier, PO GRN & Payment
  assert.equal(finalState.suppliers[0].name, 'Cosmos Pharma');
  assert.equal(finalState.purchaseOrders[0].status, 'received');
  assert.equal(finalState.purchaseOrders[0].paymentStatus, 'paid');
  assert.equal(finalState.supplierPayments.length, 1);

  // Expense & Settings
  assert.equal(finalState.expenses[0].amount, 1500);
  assert.equal(finalState.settings.pharmacyName, 'Updated Offline Care Chemist');

  // Also check PO cancel separately
  const cancelResult = applyQueuedOpsToState(finalState, [
    {
      id: 'q17',
      type: 'po_cancel',
      createdAtIso: '2026-06-01T09:00:00.000Z',
      poId: 'po_1',
      items: finalState.purchaseOrders[0].items,
      totalCost: 3000,
      expectedDate: '2026-06-05',
      notes: 'Cancelled in test',
    },
  ]);
  assert.equal(cancelResult.purchaseOrders[0].status, 'cancelled');
});

test('clearAllOfflineStorage purges cached auth, snapshot, and pending queue', () => {
  const memLocal = new Map<string, string>();

  const makeStorage = (map: Map<string, string>) => ({
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      map.set(k, String(v));
    },
    removeItem(k: string) {
      map.delete(k);
    },
    clear() {
      map.clear();
    },
  });

  const prevLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = makeStorage(memLocal);

  try {
    saveActiveStaffCache({
      id: 'uid_super',
      uid: 'uid_super',
      email: 'revivalthuranira@gmail.com',
      displayName: 'Revival',
      role: 'admin',
      active: true,
    });
    assert.ok(getValidOfflineAuthCache());
    assert.equal(getOfflineQueue().length, 0);

    memLocal.set('bluecross_pos_tenant_sub_1', '{"plan":"standard"}');
    memLocal.set('insight_active_business_id', 'biz_hw_1');
    memLocal.set('insight_offline_queue_biz_hw_1', '[]');
    clearAllOfflineStorage();

    assert.equal(getValidOfflineAuthCache(), null);
    assert.equal(memLocal.size, 0);
  } finally {
    if (prevLocalStorage === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      (globalThis as { localStorage?: unknown }).localStorage = prevLocalStorage;
    }
  }
});

test('Offline snapshot and queue storage are isolated per businessId while preserving legacy root pharmacy keys', () => {
  const memLocal = new Map<string, string>();
  const prevLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = {
    get length() { return memLocal.size; },
    key(index: number) { return Array.from(memLocal.keys())[index] ?? null; },
    getItem(k: string) { return memLocal.get(k) ?? null; },
    setItem(k: string, v: string) { memLocal.set(k, String(v)); },
    removeItem(k: string) { memLocal.delete(k); },
    clear() { memLocal.clear(); },
  };

  try {
    assert.equal(getBusinessSnapshotKey(LEGACY_ROOT_BUSINESS_ID), 'bluecross_offline_snapshot_v1');
    assert.equal(getBusinessQueueKey(LEGACY_ROOT_BUSINESS_ID), 'bluecross_offline_queue_v1');
    assert.equal(getBusinessSnapshotKey('biz_hw_101'), 'insight_offline_snapshot_biz_hw_101');
    assert.equal(getBusinessQueueKey('biz_hw_101'), 'insight_offline_queue_biz_hw_101');

    saveOfflineSnapshot({
      settings: { ...createBaseSettings(), pharmacyName: 'Legacy Health Pharmacy' },
      products: [],
      batches: [],
      patients: [],
      prescriptions: [],
      sales: [],
      shifts: [],
    }, LEGACY_ROOT_BUSINESS_ID);

    saveOfflineSnapshot({
      settings: { ...createBaseSettings(), pharmacyName: 'Revival Hardware' },
      products: [],
      batches: [],
      patients: [],
      prescriptions: [],
      sales: [],
      shifts: [],
    }, 'biz_hw_101');

    enqueueOfflineOp({
      id: 'op_hw_1',
      type: 'shift_open',
      createdAtIso: '2026-06-01T08:00:00.000Z',
      shiftId: 'sh_hw_1',
      staffUid: 'uid_1',
      staffName: 'Revival',
      openingFloat: 1500,
    }, 'biz_hw_101');

    assert.equal(loadOfflineSnapshot(LEGACY_ROOT_BUSINESS_ID)?.settings.pharmacyName, 'Legacy Health Pharmacy');
    assert.equal(loadOfflineSnapshot('biz_hw_101')?.settings.pharmacyName, 'Revival Hardware');
    assert.equal(getOfflineQueue(LEGACY_ROOT_BUSINESS_ID).length, 0);
    assert.equal(getOfflineQueue('biz_hw_101').length, 1);
  } finally {
    if (prevLocalStorage === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      (globalThis as { localStorage?: unknown }).localStorage = prevLocalStorage;
    }
  }
});

test('BillingStore.resetAllData wipes tenant and payment records cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bluecross-reset-test-'));
  const filePath = path.join(dir, 'ledger.json');
  const store = new BillingStore({ filePath });
  try {
    await store.syncTenant({
      tenantId: 'tenant_wipe',
      pharmacyName: 'Wipe Test Pharmacy',
      ownerUid: 'uid_1',
      ownerName: 'Owner',
      ownerEmail: 'owner@test.co.ke',
    });
    await store.activateOrRenewVerifiedPayment({
      tenantId: 'tenant_wipe',
      plan: 'standard',
      billingCycle: 'monthly',
      amountKes: 950,
      paymentMethod: 'mpesa',
      paymentReference: 'WIPE1001',
      verifiedBy: 'daraja',
      actorUid: 'uid_1',
      actorEmail: 'owner@test.co.ke',
    });

    const summary = await store.resetAllData();
    assert.equal(summary.clearedTenants, 1);
    assert.equal(summary.clearedPayments, 1);

    const overview = store.getSuperAdminOverview();
    assert.equal(overview.tenants.length, 0);
    assert.equal(overview.payments.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('computeShiftTotalsAfterRefund reverses multi-tender shift totals safely without negative drift', () => {
  const reversed = computeShiftTotalsAfterRefund(
    {
      openingFloat: 2000,
      expectedCash: 2500,
      cashSales: 500,
      mpesaSales: 1200,
      cardSales: 300,
      insuranceSales: 0,
      salesCount: 2,
    },
    [
      { method: 'cash', amount: 500 },
      { method: 'mpesa', amount: 700 },
    ]
  );

  assert.equal(reversed.expectedCash, 2000);
  assert.equal(reversed.cashSales, 0);
  assert.equal(reversed.mpesaSales, 500);
  assert.equal(reversed.cardSales, 300);
  assert.equal(reversed.insuranceSales, 0);
  assert.equal(reversed.salesCount, 1);
});

test('buildWhatsAppReceiptText reflects editable metadata overrides while keeping goods and totals intact', () => {
  const text = buildWhatsAppReceiptText(
    {
      receiptNumber: 'BC-2040',
      branchName: 'Westlands Annex',
      cashierName: 'Dr. Jane Mwangi',
      patientName: 'Peter Kariuki',
      items: [{ name: 'Panadol Extra', qty: 2, unitPrice: 120, lineTotal: 240, batchNumber: 'B-11' }],
      subtotal: 240,
      discountTotal: 0,
      vatTotal: 0,
      exemptTotal: 240,
      grandTotal: 240,
      payments: [{ method: 'mpesa', amount: 240, reference: 'QWE12345' }],
    },
    {
      pharmacyName: 'CarePlus Chemist',
      branchName: 'Main Branch',
      phone: '+254 711 222 333',
      ppbLicense: 'PPB/9981',
      defaultVatRate: 16,
      receiptFooter: 'Get well soon!',
    }
  );

  assert.match(text, /\*CarePlus Chemist\*/);
  assert.match(text, /Westlands Annex · Tel: \+254 711 222 333/);
  assert.match(text, /Served by: Dr\. Jane Mwangi/);
  assert.match(text, /Customer: Peter Kariuki/);
  assert.match(text, /Panadol Extra \(2 x KSh 120\.00\) = \*KSh 240\.00\*/);
  assert.match(text, /\*TOTAL PAID: KSh 240\.00\*/);
  assert.match(text, /MPESA KSh 240\.00 \(QWE12345\)/);
  assert.match(text, /Get well soon!/);
});

test('sessionProgress and getActiveBootStaffSession persist across refreshes and clear cleanly on sign out', () => {
  const memLocal = new Map<string, string>();
  const makeStorage = (map: Map<string, string>) => ({
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      map.set(k, String(v));
    },
    removeItem(k: string) {
      map.delete(k);
    },
    clear() {
      map.clear();
    },
  });

  const prevLocal = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = makeStorage(memLocal);

  try {
    saveActiveStaffCache({
      id: 'uid_1',
      uid: 'uid_1',
      email: 'revivalthuranira@gmail.com',
      displayName: 'Revival',
      role: 'admin',
      active: true,
    });
    assert.equal(getActiveBootStaffSession()?.uid, 'uid_1');

    writeSessionProgress('app_active_nav', 'pos');
    assert.equal(readSessionProgress('app_active_nav', 'home'), 'pos');

    markStaffLoggedOut('uid_1');
    clearAllSessionProgress();

    assert.equal(getActiveBootStaffSession(), null);
    assert.equal(readSessionProgress('app_active_nav', 'home'), 'home');
  } finally {
    if (prevLocal === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      (globalThis as { localStorage?: unknown }).localStorage = prevLocal;
    }
  }
});

test('computeReportsSnapshot aligns revenue, COGS fallback, gross profit, and branch M-Pesa reconciliation', () => {
  const nowIso = new Date().toISOString();
  const snapshot = computeReportsSnapshot({
    sales: [
      {
        id: 's1',
        receiptNumber: 'BC-1',
        shiftId: 'shf_1',
        cashierUid: 'u1',
        cashierName: 'Alice',
        branchId: 'main_branch',
        items: [
          {
            productId: 'p1',
            batchId: 'b1',
            batchNumber: 'LOT-1',
            name: 'Drug A',
            genericName: 'Gen A',
            qty: 2,
            unitPrice: 500,
            costPrice: 0,
            discount: 0,
            taxCategory: 'exempt',
            vatAmount: 0,
            lineTotal: 1000,
          },
        ],
        subtotal: 1000,
        discountTotal: 0,
        vatTotal: 0,
        exemptTotal: 1000,
        grandTotal: 1000,
        payments: [{ method: 'mpesa', amount: 1000, reference: 'MP1' }],
        status: 'completed',
        createdAt: nowIso,
      },
      {
        id: 's2',
        receiptNumber: 'BC-2',
        shiftId: 'shf_2',
        cashierUid: 'u2',
        cashierName: 'Bob',
        branchId: 'branch_west',
        items: [
          {
            productId: 'p1',
            batchId: 'b2',
            batchNumber: 'LOT-2',
            name: 'Drug A',
            genericName: 'Gen A',
            qty: 1,
            unitPrice: 500,
            costPrice: 300,
            discount: 0,
            taxCategory: 'exempt',
            vatAmount: 0,
            lineTotal: 500,
          },
        ],
        subtotal: 500,
        discountTotal: 0,
        vatTotal: 0,
        exemptTotal: 500,
        grandTotal: 500,
        payments: [{ method: 'mpesa', amount: 500, reference: 'MP2' }],
        status: 'completed',
        createdAt: nowIso,
      },
    ],
    products: [],
    batches: [
      {
        id: 'b1',
        productId: 'p1',
        batchNumber: 'LOT-1',
        expiryDate: '2028-01-01',
        qtyReceived: 20,
        qtyRemaining: 18,
        costPrice: 300,
        sellingPrice: 500,
        supplierId: 'sup1',
        branchId: 'main_branch',
        status: 'active',
        createdByUid: 'u1',
      },
    ],
    shifts: [],
    expenses: [],
    suppliers: [],
    purchaseOrders: [],
    supplierPayments: [],
    adjustments: [],
    patients: [],
    prescriptions: [],
    mpesaTransactions: [
      {
        id: 'm1',
        checkoutRequestId: 'c1',
        phone: '254700000001',
        amount: 1000,
        accountReference: 'BC-1',
        purpose: 'pos_sale',
        status: 'completed',
        createdAt: nowIso,
      },
      {
        id: 'm2',
        checkoutRequestId: 'c2',
        phone: '254700000002',
        amount: 500,
        accountReference: 'BC-2',
        purpose: 'pos_sale',
        status: 'completed',
        createdAt: nowIso,
      },
    ],
    branches: [
      { id: 'main_branch', name: 'Main Branch', code: 'MAIN', active: true },
      { id: 'branch_west', name: 'Westlands', code: 'WEST', active: true },
    ],
    branchTransfers: [],
    staffList: [],
    settings: createBaseSettings(),
    filters: {
      branchId: 'main_branch',
      preset: 'today',
      customStart: '',
      customEnd: '',
      attendantUid: 'all',
      productId: 'all',
      category: 'all',
      supplierId: 'all',
      paymentMethod: 'all',
      saleStatus: 'all',
      grouping: 'daily',
    },
  });

  assert.equal(snapshot.financial.netSalesRevenue, 1000);
  assert.equal(snapshot.financial.cogs, 600);
  assert.equal(snapshot.financial.grossProfit, 400);
  assert.equal(snapshot.mpesaReconciliation.completedAmount, 1000);
  assert.equal(snapshot.mpesaReconciliation.completedCount, 1);
});
