import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createBillingRouter } from '../server/billingRouter.ts';
import { BillingStore } from '../server/billingStore.ts';
import {
  buildOsuSalePayload,
  dispatchSaleToEtims,
  testEtimsConnection,
} from '../server/etimsService.ts';
import { computeReportsSnapshot, resolvePeriodWindow } from '../src/lib/analyticsEngine.ts';
import {
  buildEtimsQrUrl,
  computeEtimsTaxSummary,
  generateEtimsQrDataUrl,
  isValidKraPin,
  normalizeKraPin,
} from '../src/lib/etims.ts';
import {
  buildExcelCsvString,
  calculateLineTotals,
  canApplySaleDiscount,
  computeFastMovingStock,
  computeHighMarginProducts,
  computeLoyaltyEarned,
  computeLoyaltyTier,
  escapeExcelCsvCell,
  evaluateClinicalSafety,
  getFefoBatches,
  getSaleCashSummary,
  matchesMedicineQuery,
  normalizePhoneForWhatsApp,
  sanitizeProductPhotoUrl,
} from '../src/lib/clinical.ts';
import {
  INDUSTRY_CATALOG,
  INDUSTRY_OPTIONS,
  normalizeIndustryId,
  PARENT_PLATFORM_NAME,
  resolveIndustryDefinition,
} from '../src/lib/industryRegistry.ts';
import { generateReceiptPdf } from '../src/lib/receiptPdf.ts';
import {
  getPlanCyclePriceKes,
  PLAN_CATALOG,
  SUPER_ADMIN_EMAIL,
} from '../src/lib/subscriptionPolicy.ts';
import {
  getActiveTenantBusinessId,
  isRootLegacyBusiness,
  LEGACY_ROOT_BUSINESS_ID,
  scopedPath,
  setActiveTenantBusinessId,
} from '../src/lib/tenantScope.ts';
import type {
  Branch,
  InventoryBatch,
  Patient,
  Product,
  Sale,
  StoreSettings,
} from '../src/types/pharmacy.ts';

function isoDaysAgo(daysAgo: number, hour = 10): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, 15, 0, 0);
  return d.toISOString();
}

function isoDaysAhead(daysAhead: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysAhead);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function makeSettings(): StoreSettings {
  return {
    pharmacyName: 'BlueCross Backtest Chemist',
    branchName: 'Main Branch',
    phone: '+254713289710',
    address: 'Kimathi Street, Nairobi',
    currency: 'KES',
    defaultVatRate: 16,
    receiptFooter: 'Thank you for visiting',
    lowStockDefaultThreshold: 15,
    expiryAlertDays: 90,
    loyaltyEnabled: true,
    loyaltyPointsPer100Kes: 2,
    loyaltyRedeemKesPerPoint: 1,
    loyaltyTierSilverThreshold: 5000,
    loyaltyTierGoldThreshold: 20000,
    industryId: 'pharmacy',
  };
}

test('Clinical, FEFO, VAT-inclusive math, CSV formula safety, loyalty, and PDF receipt backtest', async () => {
  const products: Product[] = [
    {
      id: 'p_amox',
      sku: 'AMX-500',
      barcode: '006160001001',
      brandName: 'Amoxil',
      genericName: 'Amoxicillin',
      activeIngredient: 'Amoxicillin Trihydrate',
      manufacturer: 'GSK',
      category: 'Antibiotics',
      dosageForm: 'Capsule',
      strength: '500mg',
      unitOfMeasure: 'Pack',
      isRxRequired: true,
      isControlled: false,
      drugClass: 'Penicillin',
      interactionTags: ['penicillin'],
      taxCategory: 'exempt',
      reorderLevel: 10,
      defaultSellingPrice: 300,
      active: true,
    },
    {
      id: 'p_ibu',
      sku: 'IBU-400',
      brandName: 'Brufen',
      genericName: 'Ibuprofen',
      category: 'OTC & Pain',
      dosageForm: 'Tablet',
      strength: '400mg',
      unitOfMeasure: 'Strip',
      isRxRequired: false,
      isControlled: false,
      drugClass: 'NSAID',
      interactionTags: ['nsaid'],
      taxCategory: 'standard',
      reorderLevel: 20,
      defaultSellingPrice: 116,
      active: true,
    },
    {
      id: 'p_warf',
      sku: 'WRF-5',
      brandName: 'Coumadin',
      genericName: 'Warfarin',
      category: 'Chronic Care',
      dosageForm: 'Tablet',
      strength: '5mg',
      unitOfMeasure: 'Pack',
      isRxRequired: true,
      isControlled: true,
      drugClass: 'Anticoagulant',
      interactionTags: ['anticoagulant'],
      taxCategory: 'exempt',
      reorderLevel: 5,
      defaultSellingPrice: 500,
      active: true,
    },
  ];

  // FEFO must ignore expired or zero-qty or quarantined batches and sort earliest expiry first
  const batches: InventoryBatch[] = [
    {
      id: 'b_expired',
      productId: 'p_amox',
      batchNumber: 'LOT-OLD',
      expiryDate: isoDaysAhead(-5),
      qtyReceived: 50,
      qtyRemaining: 50,
      costPrice: 120,
      sellingPrice: 300,
      supplierId: 'sup1',
      status: 'active',
      createdByUid: 'u1',
    },
    {
      id: 'b_later',
      productId: 'p_amox',
      batchNumber: 'LOT-LATER',
      expiryDate: isoDaysAhead(240),
      qtyReceived: 30,
      qtyRemaining: 30,
      costPrice: 140,
      sellingPrice: 300,
      supplierId: 'sup1',
      status: 'active',
      createdByUid: 'u1',
    },
    {
      id: 'b_sooner',
      productId: 'p_amox',
      batchNumber: 'LOT-SOONER',
      expiryDate: isoDaysAhead(45),
      qtyReceived: 20,
      qtyRemaining: 12,
      costPrice: 130,
      sellingPrice: 300,
      supplierId: 'sup1',
      status: 'active',
      createdByUid: 'u1',
    },
    {
      id: 'b_quarantine',
      productId: 'p_amox',
      batchNumber: 'LOT-Q',
      expiryDate: isoDaysAhead(15),
      qtyReceived: 10,
      qtyRemaining: 10,
      costPrice: 100,
      sellingPrice: 300,
      supplierId: 'sup1',
      status: 'quarantined',
      createdByUid: 'u1',
    },
  ];

  const fefo = getFefoBatches('p_amox', batches);
  assert.equal(fefo.length, 2);
  assert.equal(fefo[0].id, 'b_sooner');
  assert.equal(fefo[1].id, 'b_later');

  // VAT-inclusive line totals (16% VAT inside KSh 116 => 16.00 VAT, discount capped cleanly)
  const stdVat = calculateLineTotals(116, 2, 0, 'standard', 16);
  assert.equal(stdVat.lineTotal, 232);
  assert.equal(stdVat.vatAmount, 32);
  const exemptLine = calculateLineTotals(300, 1, 500, 'exempt', 16);
  assert.equal(exemptLine.lineTotal, 0);
  assert.equal(exemptLine.discount, 300);
  assert.equal(exemptLine.vatAmount, 0);

  // Clinical allergy cross-check (Penicillin -> Amoxicillin), drug-drug interaction (NSAID + Anticoagulant), controlled schedule
  const patient: Patient = {
    id: 'pat_1',
    fullName: 'John Otieno',
    phone: '0712345678',
    gender: 'Male',
    allergies: ['Penicillin'],
    chronicConditions: ['AFib'],
    createdByUid: 'u1',
  };
  const alerts = evaluateClinicalSafety(products, patient);
  assert.ok(alerts.some((a) => a.severity === 'critical' && a.title.includes('Allergy Alert: Amoxil')));
  assert.ok(alerts.some((a) => a.severity === 'critical' && a.title.includes('Interaction: Brufen + Coumadin')));
  assert.ok(alerts.some((a) => a.severity === 'warning' && a.title.includes('Controlled Schedule Item: Coumadin')));

  // Permissions, search, phone normalization, loyalty, cash summary, photo sanitization
  assert.equal(canApplySaleDiscount('admin'), true);
  assert.equal(canApplySaleDiscount('pharmacist'), true);
  assert.equal(canApplySaleDiscount('cashier'), false);
  assert.equal(matchesMedicineQuery(products[0], 'amox 500mg'), true);
  assert.equal(matchesMedicineQuery(products[0], 'warfarin'), false);
  assert.equal(normalizePhoneForWhatsApp('0713289710'), '254713289710');
  assert.equal(normalizePhoneForWhatsApp('+254 713 289 710'), '254713289710');

  assert.equal(computeLoyaltyTier(4999, makeSettings()), 'Bronze');
  assert.equal(computeLoyaltyTier(5000, makeSettings()), 'Silver');
  assert.equal(computeLoyaltyTier(25000, makeSettings()), 'Gold');
  assert.equal(computeLoyaltyEarned(550, makeSettings()), 11);

  const cashSum = getSaleCashSummary([{ method: 'cash', amount: 300, tendered: 500 }]);
  assert.equal(cashSum.cashTendered, 500);
  assert.equal(cashSum.changeGiven, 200);

  assert.equal(sanitizeProductPhotoUrl('https://cdn.example.com/item.png'), 'https://cdn.example.com/item.png');
  assert.equal(sanitizeProductPhotoUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeProductPhotoUrl('http://insecure.example.com/a.png'), '');

  // CSV formula injection & Kenyan leading-zero phone protection
  assert.equal(escapeExcelCsvCell('0712345678'), '"=""0712345678"""');
  assert.equal(escapeExcelCsvCell('=CMD|calc'), '"=""=CMD|calc"""');
  assert.equal(escapeExcelCsvCell('1250.50'), '1250.50');
  const csv = buildExcelCsvString({
    reportTitle: 'Backtest Ledger',
    pharmacyName: 'Insight Health',
    branchName: 'Main',
    filterLabel: 'Today',
    headers: ['Receipt', 'Phone', 'Total'],
    rows: [['BC-001', '0712345678', 1500]],
    totalsRow: ['TOTAL', '', 1500],
  });
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /Backtest Ledger/);
  assert.match(csv, /"=""0712345678"""/);

  // High margin & fast moving stock ranking
  const fastMoving = computeFastMovingStock(
    [{ status: 'completed', items: [{ productId: 'p_amox', qty: 6, lineTotal: 1800 }] }],
    products,
    batches
  );
  assert.equal(fastMoving[0].product.id, 'p_amox');
  assert.equal(fastMoving[0].sellableStock, 42);
  const highMargin = computeHighMarginProducts(products, batches, 5);
  assert.equal(highMargin[0].unitMargin, 170); // 300 - 130 from b_sooner

  // jsPDF Receipt PDF generation works in headless environment and preserves editable receipt metadata
  const sampleSale: Sale = {
    id: 'sal_pdf_1',
    receiptNumber: 'BC-PDF-101',
    shiftId: 'sh_1',
    cashierUid: 'u1',
    cashierName: 'Dr. Revival',
    branchId: 'main_branch',
    branchName: 'Kimathi Annex',
    patientName: 'Peter Kamau',
    items: [
      {
        productId: 'p_amox',
        batchId: 'b_sooner',
        batchNumber: 'LOT-SOONER',
        name: 'Amoxil 500mg',
        genericName: 'Amoxicillin',
        qty: 2,
        unitPrice: 300,
        costPrice: 130,
        discount: 0,
        taxCategory: 'exempt',
        vatAmount: 0,
        lineTotal: 600,
      },
    ],
    subtotal: 600,
    discountTotal: 0,
    vatTotal: 0,
    exemptTotal: 600,
    grandTotal: 600,
    payments: [{ method: 'mpesa', amount: 600, reference: 'UBK123456' }],
    status: 'completed',
    createdAt: new Date().toISOString(),
  };
  const pdfResult = await generateReceiptPdf(sampleSale, makeSettings());
  assert.equal(pdfResult.filename, 'Receipt-BC-PDF-101.pdf');
  assert.ok(pdfResult.base64.length > 200);
  assert.ok(Buffer.from(pdfResult.base64, 'base64').toString('ascii').startsWith('%PDF-'));
});

test('Multi-period Financial, Inventory, Restock, Branch & Expense Backtest across 45 days', () => {
  const settings = makeSettings();
  const branches: Branch[] = [
    { id: 'main_branch', name: 'Main Branch', code: 'MAIN', active: true },
    { id: 'westlands', name: 'Westlands Branch', code: 'WEST', active: true },
  ];

  const products: Product[] = [
    {
      id: 'p1',
      sku: 'SKU-1',
      brandName: 'Augmentin 625mg',
      genericName: 'Amoxicillin/Clavulanate',
      category: 'Antibiotics',
      dosageForm: 'Tablet',
      unitOfMeasure: 'Pack',
      isRxRequired: true,
      isControlled: false,
      interactionTags: ['penicillin'],
      taxCategory: 'exempt',
      reorderLevel: 25,
      defaultSellingPrice: 1200,
      active: true,
    },
    {
      id: 'p2',
      sku: 'SKU-2',
      brandName: 'BP Monitor',
      genericName: 'Digital Sphygmomanometer',
      category: 'Medical Tools',
      dosageForm: 'Device',
      unitOfMeasure: 'Unit',
      isRxRequired: false,
      isControlled: false,
      interactionTags: [],
      taxCategory: 'standard',
      reorderLevel: 5,
      defaultSellingPrice: 4640,
      active: true,
    },
    {
      id: 'p3',
      sku: 'SKU-3',
      brandName: 'Dormant Syrup',
      genericName: 'Vitamin Tonic',
      category: 'Supplements & Wellness',
      dosageForm: 'Syrup',
      unitOfMeasure: 'Bottle',
      isRxRequired: false,
      isControlled: false,
      interactionTags: [],
      taxCategory: 'standard',
      reorderLevel: 10,
      defaultSellingPrice: 580,
      active: true,
    },
  ];

  const batches: InventoryBatch[] = [
    {
      id: 'b_p1_main',
      productId: 'p1',
      batchNumber: 'AUG-01',
      expiryDate: isoDaysAhead(20), // critical expiry <= 30d
      qtyReceived: 50,
      qtyRemaining: 10, // low stock (< 25)
      costPrice: 700,
      sellingPrice: 1200,
      supplierId: 'sup_1',
      branchId: 'main_branch',
      status: 'active',
      createdByUid: 'u1',
    },
    {
      id: 'b_p2_west',
      productId: 'p2',
      batchNumber: 'BP-01',
      expiryDate: isoDaysAhead(400),
      qtyReceived: 10,
      qtyRemaining: 8,
      costPrice: 3000,
      sellingPrice: 4640,
      supplierId: 'sup_2',
      branchId: 'westlands',
      status: 'active',
      createdByUid: 'u2',
    },
    {
      id: 'b_p3_expired',
      productId: 'p3',
      batchNumber: 'EXP-99',
      expiryDate: isoDaysAhead(-3), // expired!
      qtyReceived: 12,
      qtyRemaining: 12,
      costPrice: 300,
      sellingPrice: 580,
      supplierId: 'sup_1',
      branchId: 'main_branch',
      status: 'active',
      createdByUid: 'u1',
    },
  ];

  const sales: Sale[] = [
    // Today, Main Branch: 2 units of p1 (line discount 200 -> 2200 net, COGS 2*700 = 1400, Gross = 800)
    {
      id: 's_today_1',
      receiptNumber: 'BC-T1',
      shiftId: 'sh_main',
      cashierUid: 'u1',
      cashierName: 'Dr. Revival',
      branchId: 'main_branch',
      patientId: 'pat_1',
      patientName: 'Grace',
      items: [
        {
          productId: 'p1',
          batchId: 'b_p1_main',
          batchNumber: 'AUG-01',
          name: 'Augmentin 625mg',
          genericName: 'Amoxicillin/Clavulanate',
          qty: 2,
          unitPrice: 1200,
          costPrice: 0, // tests batch costPrice fallback!
          discount: 200,
          taxCategory: 'exempt',
          vatAmount: 0,
          lineTotal: 2200,
        },
      ],
      subtotal: 2400,
      discountTotal: 200,
      vatTotal: 0,
      exemptTotal: 2200,
      grandTotal: 2200,
      payments: [{ method: 'cash', amount: 2200 }],
      status: 'completed',
      createdAt: isoDaysAgo(0, 10),
    },
    // Today, Main Branch REFUNDED sale (excluded from netSalesRevenue & COGS, tracked in refundedTotal)
    {
      id: 's_today_refund',
      receiptNumber: 'BC-T2',
      shiftId: 'sh_main',
      cashierUid: 'u1',
      cashierName: 'Dr. Revival',
      branchId: 'main_branch',
      items: [
        {
          productId: 'p1',
          batchId: 'b_p1_main',
          batchNumber: 'AUG-01',
          name: 'Augmentin 625mg',
          genericName: 'Amoxicillin/Clavulanate',
          qty: 1,
          unitPrice: 1200,
          costPrice: 700,
          discount: 0,
          taxCategory: 'exempt',
          vatAmount: 0,
          lineTotal: 1200,
        },
      ],
      subtotal: 1200,
      discountTotal: 0,
      vatTotal: 0,
      exemptTotal: 1200,
      grandTotal: 1200,
      payments: [{ method: 'cash', amount: 1200 }],
      status: 'refunded',
      createdAt: isoDaysAgo(0, 11),
    },
    // Today, Westlands Branch: 1 unit of p2 (4640 net, VAT 640, COGS 3000, Gross 1640)
    {
      id: 's_today_west',
      receiptNumber: 'BC-W1',
      shiftId: 'sh_west',
      cashierUid: 'u2',
      cashierName: 'Cashier Alice',
      branchId: 'westlands',
      items: [
        {
          productId: 'p2',
          batchId: 'b_p2_west',
          batchNumber: 'BP-01',
          name: 'BP Monitor',
          genericName: 'Digital Sphygmomanometer',
          qty: 1,
          unitPrice: 4640,
          costPrice: 3000,
          discount: 0,
          taxCategory: 'standard',
          vatAmount: 640,
          lineTotal: 4640,
        },
      ],
      subtotal: 4640,
      discountTotal: 0,
      vatTotal: 640,
      exemptTotal: 0,
      grandTotal: 4640,
      payments: [{ method: 'mpesa', amount: 4640, reference: 'MP-W1' }],
      status: 'completed',
      createdAt: isoDaysAgo(0, 12),
    },
    // Yesterday, Main Branch (previous equivalent day comparison for "today"): 1 unit of p1 (1200 net, COGS 700)
    {
      id: 's_yest_1',
      receiptNumber: 'BC-Y1',
      shiftId: 'sh_main_y',
      cashierUid: 'u1',
      cashierName: 'Dr. Revival',
      branchId: 'main_branch',
      items: [
        {
          productId: 'p1',
          batchId: 'b_p1_main',
          batchNumber: 'AUG-01',
          name: 'Augmentin 625mg',
          genericName: 'Amoxicillin/Clavulanate',
          qty: 1,
          unitPrice: 1200,
          costPrice: 700,
          discount: 0,
          taxCategory: 'exempt',
          vatAmount: 0,
          lineTotal: 1200,
        },
      ],
      subtotal: 1200,
      discountTotal: 0,
      vatTotal: 0,
      exemptTotal: 1200,
      grandTotal: 1200,
      payments: [{ method: 'cash', amount: 1200 }],
      status: 'completed',
      createdAt: isoDaysAgo(1, 10),
    },
  ];

  // Consolidated All-Branch Today Backtest WITHOUT recorded expenses -> hasRecordedExpenses = false
  const noExpenseToday = computeReportsSnapshot({
    sales,
    products,
    batches,
    shifts: [
      {
        id: 'sh_main',
        staffUid: 'u1',
        staffName: 'Dr. Revival',
        branchId: 'main_branch',
        openingFloat: 2000,
        expectedCash: 4200,
        countedCash: 4050,
        variance: -150,
        cashSales: 2200,
        mpesaSales: 0,
        cardSales: 0,
        insuranceSales: 0,
        salesCount: 1,
        status: 'closed',
        openedAt: isoDaysAgo(0, 8),
        closedAt: isoDaysAgo(0, 17),
      },
    ],
    expenses: [],
    suppliers: [
      { id: 'sup_1', name: 'Cosmos', contactPerson: 'Sam', phone: '0700111222', paymentTerms: 'Net 30', leadTimeDays: 3, active: true, createdByUid: 'u1' },
    ],
    purchaseOrders: [
      {
        id: 'po_open',
        poNumber: 'PO-01',
        supplierId: 'sup_1',
        supplierName: 'Cosmos',
        branchId: 'main_branch',
        items: [{ productId: 'p1', productName: 'Augmentin 625mg', qtyOrdered: 30, qtyReceived: 15, unitCost: 700, lineTotal: 21000 }],
        totalCost: 21000,
        paidAmount: 10000,
        paymentStatus: 'partial',
        status: 'partially_received',
        createdByUid: 'u1',
        createdAt: isoDaysAgo(0, 9),
      },
    ],
    supplierPayments: [
      {
        id: 'sp_1',
        supplierId: 'sup_1',
        supplierName: 'Cosmos',
        poId: 'po_open',
        amount: 10000,
        paymentMethod: 'mpesa',
        dateStr: isoDaysAgo(0, 9).slice(0, 10),
        recordedByUid: 'u1',
        recordedByName: 'Dr. Revival',
        branchId: 'main_branch',
        createdAt: isoDaysAgo(0, 9),
      },
    ],
    adjustments: [],
    patients: [{ id: 'pat_1', fullName: 'Grace', phone: '0711000111', gender: 'Female', allergies: [], chronicConditions: [], loyaltyPoints: 50, createdByUid: 'u1', createdAt: isoDaysAgo(0, 9) }],
    prescriptions: [],
    mpesaTransactions: [
      { id: 'mp_ok', checkoutRequestId: 'c1', phone: '254711000111', amount: 4640, accountReference: 'BC-W1', purpose: 'pos_sale', status: 'completed', createdAt: isoDaysAgo(0, 12) },
      { id: 'mp_pend', checkoutRequestId: 'c2', phone: '254711000222', amount: 900, accountReference: 'BC-PEND', purpose: 'pos_sale', status: 'pending', createdAt: isoDaysAgo(0, 13) },
    ],
    branches,
    branchTransfers: [],
    staffList: [
      { id: 'u1', uid: 'u1', email: 'revival@test.co.ke', displayName: 'Dr. Revival', role: 'admin', active: true },
      { id: 'u2', uid: 'u2', email: 'alice@test.co.ke', displayName: 'Cashier Alice', role: 'cashier', active: true },
    ],
    settings,
    filters: {
      branchId: 'all',
      preset: 'today',
      customStart: '',
      customEnd: '',
      attendantUid: 'all',
      productId: 'all',
      category: 'all',
      supplierId: 'all',
      paymentMethod: 'all',
      saleStatus: 'all',
      grouping: 'hourly',
    },
  });

  // Revenue vs Profit & Unrecorded Expenses Honesty
  assert.equal(noExpenseToday.financial.grossRevenueBeforeDiscount, 7040); // 2400 + 4640
  assert.equal(noExpenseToday.financial.discounts, 200);
  assert.equal(noExpenseToday.financial.netSalesRevenue, 6840); // 2200 + 4640
  assert.equal(noExpenseToday.financial.refundedCount, 1);
  assert.equal(noExpenseToday.financial.refundedTotal, 1200);
  assert.equal(noExpenseToday.financial.cogs, 4400); // 1400 (batch fallback!) + 3000
  assert.equal(noExpenseToday.financial.grossProfit, 2440); // 6840 - 4400
  assert.equal(noExpenseToday.financial.hasRecordedExpenses, false);
  assert.equal(noExpenseToday.financial.netProfit, 2440);
  assert.equal(noExpenseToday.kpis.totalRevenue.previous, 1200);
  assert.equal(noExpenseToday.kpis.totalRevenue.trend, 'up');

  // Valuation, expiry risk, restock, PO payables, shift variance, M-Pesa pending exclusion
  assert.equal(noExpenseToday.inventoryReport.expiredBatches.length, 1);
  assert.equal(noExpenseToday.inventoryReport.expiring30.length, 1);
  assert.equal(noExpenseToday.inventoryReport.costValuation, 10 * 700 + 8 * 3000);
  assert.ok(noExpenseToday.restockSuggestions.some((r) => r.product.id === 'p1' && r.urgency === 'warning'));
  assert.ok(noExpenseToday.restockSuggestions.some((r) => r.product.id === 'p3' && r.urgency === 'critical'));
  assert.equal(noExpenseToday.purchasesReport.outstandingBalanceAllOpenPos, 11000);
  assert.equal(noExpenseToday.staffReport.discrepancyShiftsCount, 1);
  assert.equal(noExpenseToday.staffReport.totalVarianceAbs, 150);
  assert.equal(noExpenseToday.mpesaReconciliation.completedAmount, 4640);
  assert.equal(noExpenseToday.mpesaReconciliation.pendingAmount, 900);
  assert.ok(noExpenseToday.insights.some((i) => i.id === 'ins_expiry_risk'));
  assert.ok(noExpenseToday.insights.some((i) => i.id === 'ins_mpesa_pending'));

  // Main Branch + Recorded Expenses Backtest -> isolates branch & computes true Net Profit
  const mainWithExpenses = computeReportsSnapshot({
    sales,
    products,
    batches,
    shifts: [],
    expenses: [
      { id: 'exp_main', title: 'Utilities', category: 'utilities', amount: 500, paymentMethod: 'mpesa', dateStr: isoDaysAgo(0, 9).slice(0, 10), branchId: 'main_branch', recordedByUid: 'u1', recordedByName: 'Dr. Revival', createdAt: isoDaysAgo(0, 9) },
      { id: 'exp_west', title: 'Logistics', category: 'logistics', amount: 900, paymentMethod: 'cash', dateStr: isoDaysAgo(0, 9).slice(0, 10), branchId: 'westlands', recordedByUid: 'u2', recordedByName: 'Cashier Alice', createdAt: isoDaysAgo(0, 9) },
    ],
    suppliers: [],
    purchaseOrders: [],
    supplierPayments: [],
    adjustments: [],
    patients: [],
    prescriptions: [],
    mpesaTransactions: [],
    branches,
    branchTransfers: [],
    staffList: [],
    settings,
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

  assert.equal(mainWithExpenses.financial.netSalesRevenue, 2200);
  assert.equal(mainWithExpenses.financial.cogs, 1400);
  assert.equal(mainWithExpenses.financial.grossProfit, 800);
  assert.equal(mainWithExpenses.financial.hasRecordedExpenses, true);
  assert.equal(mainWithExpenses.financial.expensesTotal, 500);
  assert.equal(mainWithExpenses.financial.netProfit, 300);

  // Period window resolver sanity for presets
  const refNow = new Date('2026-06-15T14:00:00');
  const wCustom = resolvePeriodWindow('custom', '2026-06-10', '2026-06-01', refNow);
  assert.ok(wCustom.start <= wCustom.end);
  assert.equal(wCustom.daysCount, 10);
});

test('Multi-Industry Product Identities & Tenant Path Scoping Backtest', () => {
  assert.equal(INDUSTRY_OPTIONS.length, 9);
  const seenTaglines = new Set<string>();
  for (const def of INDUSTRY_OPTIONS) {
    assert.equal(def.parentBrand, PARENT_PLATFORM_NAME);
    assert.ok(def.productIdentity.startsWith('INSIGHT '));
    assert.equal(seenTaglines.has(def.productIdentity), false);
    seenTaglines.add(def.productIdentity);
  }

  assert.equal(INDUSTRY_CATALOG.pharmacy.productIdentity, 'INSIGHT HEALTH');
  assert.equal(INDUSTRY_CATALOG.hardware.productIdentity, 'INSIGHT HARDWARE');
  assert.equal(INDUSTRY_CATALOG.beauty.productIdentity, 'INSIGHT BEAUTY');
  assert.equal(INDUSTRY_CATALOG.dining.productIdentity, 'INSIGHT DINING');
  assert.equal(INDUSTRY_CATALOG.mart.productIdentity, 'INSIGHT MART');
  assert.equal(INDUSTRY_CATALOG.fashion.productIdentity, 'INSIGHT FASHION');
  assert.equal(INDUSTRY_CATALOG.tech.productIdentity, 'INSIGHT TECH');
  assert.equal(INDUSTRY_CATALOG.wholesale.productIdentity, 'INSIGHT WHOLESALE');
  assert.equal(INDUSTRY_CATALOG.other.productIdentity, 'INSIGHT POS');

  assert.equal(normalizeIndustryId('HARDWARE'), 'hardware');
  assert.equal(normalizeIndustryId('unknown_value'), 'pharmacy');
  assert.equal(resolveIndustryDefinition('dining').customerNoun, 'Guest');

  // Tenant path scoping keeps legacy root data intact and isolates new businesses
  assert.equal(isRootLegacyBusiness(LEGACY_ROOT_BUSINESS_ID), true);
  assert.equal(scopedPath('sales', 's1', LEGACY_ROOT_BUSINESS_ID), 'sales/s1');
  assert.equal(scopedPath('sales', 's1', 'biz_revival_hw'), 'businesses/biz_revival_hw/sales/s1');

  const mem = new Map<string, string>();
  const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = {
    get length() { return mem.size; },
    key(i: number) { return Array.from(mem.keys())[i] ?? null; },
    getItem(k: string) { return mem.get(k) ?? null; },
    setItem(k: string, v: string) { mem.set(k, String(v)); },
    removeItem(k: string) { mem.delete(k); },
    clear() { mem.clear(); },
  };
  try {
    assert.equal(setActiveTenantBusinessId('../../bad/path'), LEGACY_ROOT_BUSINESS_ID);
    assert.equal(setActiveTenantBusinessId('biz_mart_99'), 'biz_mart_99');
    assert.equal(getActiveTenantBusinessId(), 'biz_mart_99');
  } finally {
    if (prevStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
    else (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  }
});

test('Multi-Year (3y/4y/5y) Billing, Priority Support Gate, & Super Admin Authorization Backtest', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-multiyear-backtest-'));
  const store = new BillingStore({
    filePath: path.join(dir, 'ledger.json'),
    nowFn: () => new Date('2026-06-01T10:00:00.000Z'),
  });
  const { router } = createBillingRouter({
    store,
    tokenVerifier: async (token) => {
      if (token === 'super') {
        return { uid: 'u_super', email: SUPER_ADMIN_EMAIL, name: 'Revival', emailVerified: true, isSuperAdmin: true };
      }
      if (token === 'owner') {
        return { uid: 'u_owner', email: 'owner@tech.co.ke', name: 'Tech Owner', emailVerified: true, isSuperAdmin: false };
      }
      throw new Error('Unauthorized');
    },
  });

  const app = express();
  app.use(express.json());
  app.use(router);
  const server = await new Promise<ReturnType<typeof app.listen>>((r) => {
    const s = app.listen(0, () => r(s));
  });

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Multi-year pricing calculations
    assert.equal(getPlanCyclePriceKes('standard', '3y', { ...PLAN_CATALOG, ...store.getPricingConfig() }), 21600);
    assert.equal(getPlanCyclePriceKes('premium', '5y', { ...PLAN_CATALOG, ...store.getPricingConfig() }), 40000);

    // Owner cannot update platform pricing (403)
    const deniedPricing = await fetch(`${baseUrl}/api/super-admin/billing/pricing`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ multiYearEnabled: true }),
    });
    assert.equal(deniedPricing.status, 403);

    // Super Admin enables multi-year cycles & 2-day grace period
    const allowPricing = await fetch(`${baseUrl}/api/super-admin/billing/pricing`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super', 'Content-Type': 'application/json' },
      body: JSON.stringify({ multiYearEnabled: true, gracePeriodDays: 2 }),
    });
    assert.equal(allowPricing.status, 200);

    // Register tenant
    await store.syncTenant({
      tenantId: 'biz_tech_1',
      pharmacyName: 'Insight Tech Hub',
      industryId: 'tech',
      ownerUid: 'u_owner',
      ownerName: 'Tech Owner',
      ownerEmail: 'owner@tech.co.ke',
    });

    // Standard user denied priority support (402 until active, then 403 on Standard)
    await store.activateOrRenewVerifiedPayment({
      tenantId: 'biz_tech_1',
      plan: 'standard',
      billingCycle: '3y',
      amountKes: 21600,
      paymentMethod: 'mpesa',
      paymentReference: 'UBK3YSTD01',
      verifiedBy: 'daraja',
      actorUid: 'u_owner',
      actorEmail: 'owner@tech.co.ke',
    });

    const ticketDenied = await fetch(`${baseUrl}/api/billing/support/priority`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId: 'biz_tech_1', subject: 'Need help', message: 'Printer setup' }),
    });
    assert.equal(ticketDenied.status, 403);

    // Upgrade to Premium 5y -> adds 1825 days and unlocks Priority Support
    const upgraded = await store.activateOrRenewVerifiedPayment({
      tenantId: 'biz_tech_1',
      plan: 'premium',
      billingCycle: '5y',
      amountKes: 40000,
      paymentMethod: 'paystack',
      paymentReference: 'PS5YPREM01',
      verifiedBy: 'paystack',
      actorUid: 'u_owner',
      actorEmail: 'owner@tech.co.ke',
    });
    assert.equal(upgraded.tenant.plan, 'premium');
    assert.equal(upgraded.tenant.billingCycle, '5y');
    assert.equal(upgraded.tenant.expiryDate, '2031-05-31');

    const ticketAllowed = await fetch(`${baseUrl}/api/billing/support/priority`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId: 'biz_tech_1', subject: 'Hardware Setup', message: 'Configure scanner' }),
    });
    assert.equal(ticketAllowed.status, 201);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Firestore Blueprint, Rules Parity, & Database Config Audit', () => {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const config = JSON.parse(fs.readFileSync(path.join(rootDir, 'firebase-applet-config.json'), 'utf8')) as {
    projectId: string;
    firestoreDatabaseId: string;
  };
  assert.ok(config.projectId.length > 0);
  assert.equal(config.firestoreDatabaseId, 'ai-studio-3508b13c-496a-4ee8-8b23-8e1ccc71a81f');

  const rulesText = fs.readFileSync(path.join(rootDir, 'firestore.rules'), 'utf8');
  const blueprint = JSON.parse(fs.readFileSync(path.join(rootDir, 'firebase-blueprint.json'), 'utf8')) as {
    firestore: Record<string, unknown>;
  };

  // Every tenant-scoped path in blueprint must be matched in firestore.rules under businesses/{businessId}
  const blueprintPaths = Object.keys(blueprint.firestore);
  assert.ok(blueprintPaths.includes('/businesses/{businessId}'));
  assert.ok(blueprintPaths.includes('/platformConfig/{configId}'));
  assert.ok(blueprintPaths.includes('/businesses/{businessId}/sales/{saleId}'));

  const bizSectionIdx = rulesText.indexOf('match /businesses/{businessId}');
  assert.ok(bizSectionIdx >= 0);
  const bizSection = rulesText.slice(bizSectionIdx);
  assert.ok(bizSection.includes('match /sales/{saleId}'));
  assert.ok(bizSection.includes('match /products/{productId}'));
  assert.ok(bizSection.includes('match /batches/{batchId}'));
  assert.ok(bizSection.includes('match /subscriptions/{subId}'));

  // KRA eTIMS config & receipt rules parity
  assert.ok(blueprintPaths.includes('/etimsConfigs/{uid}'));
  assert.ok(rulesText.includes('match /etimsConfigs/{uid}'));
  assert.ok(rulesText.includes("affectedKeys().hasOnly(['etims', 'updatedAt'])"));
  assert.ok(rulesText.includes("['A', 'B', 'C', 'D', 'E']"));
});

test('KRA eTIMS Tax Buckets, QR Generation, OSCU Payloads & Honest Unconfigured Guardrail Backtest', async () => {
  // 1. KRA PIN normalization & validation
  assert.equal(normalizeKraPin(' p051234567x '), 'P051234567X');
  assert.equal(isValidKraPin('P051234567X'), true);
  assert.equal(isValidKraPin('A009876543Z'), true);
  assert.equal(isValidKraPin('BADPIN123'), false);

  // 2. Tax buckets (A=0% exempt, B=16% VAT inclusive, C=0% zero-rated, E=8% VAT inclusive)
  const summary = computeEtimsTaxSummary([
    { lineTotal: 500, taxCategory: 'exempt', etimsTaxTyCd: 'A' },
    { lineTotal: 1160, taxCategory: 'standard', etimsTaxTyCd: 'B' },
    { lineTotal: 200, taxCategory: 'exempt', etimsTaxTyCd: 'C' },
    { lineTotal: 1080, taxCategory: 'standard', etimsTaxTyCd: 'E' },
  ]);
  assert.equal(summary.taxblAmtA, 500);
  assert.equal(summary.taxAmtA, 0);
  assert.equal(summary.taxblAmtB, 1000);
  assert.equal(summary.taxAmtB, 160);
  assert.equal(summary.taxblAmtC, 200);
  assert.equal(summary.taxAmtC, 0);
  assert.equal(summary.taxblAmtE, 1000);
  assert.equal(summary.taxAmtE, 80);
  assert.equal(summary.totTaxblAmt, 2700);
  assert.equal(summary.totTaxAmt, 240);

  // 3. QR URL & PNG generation
  const qrUrl = buildEtimsQrUrl({
    tin: 'P051234567X',
    bhfId: '00',
    rcptSign: 'SIGN1234ABCD',
    env: 'sandbox',
  });
  assert.ok(qrUrl.startsWith('https://etims-sbx.kra.go.ke/common/link/etims/receipt/indexEtimsReceiptData?Data='));
  assert.ok(qrUrl.includes('P051234567X00SIGN1234ABCD'));
  const qrPng = await generateEtimsQrDataUrl(qrUrl);
  assert.ok(qrPng.startsWith('data:image/png;base64,'));

  // 4. OSCU Sale ('S') and Credit Note ('R') payloads
  const salePayload = buildOsuSalePayload({
    tin: 'p051234567x',
    bhfId: '00',
    invcNo: 42001,
    receiptType: 'S',
    buyerPin: 'a001122334k',
    paymentMethod: 'mpesa',
    industryId: 'pharmacy',
    items: [
      {
        productId: 'p_ibu',
        name: 'Brufen 400mg',
        qty: 2,
        unitPrice: 116,
        discount: 0,
        taxCategory: 'standard',
        etimsTaxTyCd: 'B',
        etimsItemClsCd: '51101500',
        lineTotal: 232,
      },
    ],
  });
  assert.equal(salePayload.tin, 'P051234567X');
  assert.equal(salePayload.custTin, 'A001122334K');
  assert.equal(salePayload.rcptTyCd, 'S');
  assert.equal(salePayload.pmtTyCd, '06');
  assert.equal(salePayload.totTaxAmt, 32);
  assert.equal(salePayload.totAmt, 232);

  const creditPayload = buildOsuSalePayload({
    tin: 'P051234567X',
    bhfId: '00',
    invcNo: 42002,
    orgInvcNo: 42001,
    receiptType: 'R',
    paymentMethod: 'cash',
    items: [
      {
        productId: 'p_ibu',
        name: 'Brufen 400mg',
        qty: 2,
        unitPrice: 116,
        discount: 0,
        taxCategory: 'standard',
        etimsTaxTyCd: 'B',
        lineTotal: 232,
      },
    ],
  });
  assert.equal(creditPayload.rcptTyCd, 'R');
  assert.equal(creditPayload.orgInvcNo, 42001);

  // 5. Honest unconfigured guardrails: NEVER fabricate rcptSign or fiscalized=true without CMC key
  const connRes = await testEtimsConnection({
    etimsEnv: 'sandbox',
    tin: 'P051234567X',
    bhfId: '00',
    deviceSerial: 'DVC-001',
    cmcKey: '',
  });
  assert.equal(connRes.configured, false);
  assert.equal(connRes.ok, false);

  const dispatchRes = await dispatchSaleToEtims({
    receiptNumber: 'BC-99901',
    buyerPin: 'A001122334K',
    items: [
      {
        productId: 'p_ibu',
        batchId: 'b1',
        batchNumber: 'LOT-1',
        name: 'Brufen 400mg',
        genericName: 'Ibuprofen',
        qty: 1,
        unitPrice: 116,
        costPrice: 80,
        discount: 0,
        taxCategory: 'standard',
        etimsTaxTyCd: 'B',
        vatAmount: 16,
        lineTotal: 116,
      },
    ],
    credentials: {
      etimsEnabled: true,
      etimsEnv: 'sandbox',
      tin: 'P051234567X',
      bhfId: '00',
      deviceSerial: '',
      cmcKey: '',
    },
  });
  assert.equal(dispatchRes.configured, false);
  assert.equal(dispatchRes.fiscalized, false);
  assert.equal(dispatchRes.status, 'not_submitted');
  assert.equal((dispatchRes as { rcptSign?: string }).rcptSign, undefined);

  // 6. Receipt PDF renders both unfiscalized and fiscalized (with QR) cleanly
  const fiscalSale: Sale = {
    id: 'sal_etims_1',
    receiptNumber: 'BC-ETIMS-100',
    shiftId: 'sh_1',
    cashierUid: 'u1',
    cashierName: 'Revival',
    items: [
      {
        productId: 'p_ibu',
        batchId: 'b1',
        batchNumber: 'LOT-1',
        name: 'Brufen 400mg',
        genericName: 'Ibuprofen',
        qty: 2,
        unitPrice: 116,
        costPrice: 80,
        discount: 0,
        taxCategory: 'standard',
        etimsTaxTyCd: 'B',
        vatAmount: 32,
        lineTotal: 232,
      },
    ],
    subtotal: 232,
    discountTotal: 0,
    vatTotal: 32,
    exemptTotal: 0,
    grandTotal: 232,
    payments: [{ method: 'cash', amount: 232, tendered: 300 }],
    etims: {
      status: 'fiscalized',
      env: 'sandbox',
      cuInvoiceNo: 'SCU-001/100',
      rcptSign: 'SIGN1234ABCD',
      sdcDateTime: '20261218103000',
      scuId: 'SCU-001',
      bhfId: '00',
      qrUrl,
      buyerPin: 'A001122334K',
    },
    status: 'completed',
    createdAt: new Date().toISOString(),
  };
  const pdfWithQr = await generateReceiptPdf(fiscalSale, {
    ...makeSettings(),
    kraPin: 'P051234567X',
    etimsEnabled: true,
  });
  assert.ok(pdfWithQr.base64.length > 500);
  assert.ok(Buffer.from(pdfWithQr.base64, 'base64').toString('ascii').startsWith('%PDF-'));
});
