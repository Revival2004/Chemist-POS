import {
  Branch,
  BranchTransfer,
  Expense,
  InventoryBatch,
  MpesaTransaction,
  Patient,
  PaymentMethod,
  Prescription,
  Product,
  PurchaseOrder,
  Sale,
  Shift,
  StaffMember,
  StockAdjustment,
  StoreSettings,
  Supplier,
  SupplierPayment,
} from '../types/pharmacy';
import {
  daysUntilExpiry,
  isBatchSellable,
  MAIN_BRANCH_ID,
  matchesBranchFilter,
  parseTimestamp,
  resolveBranchId,
  toLocalDateKey,
} from './clinical';

export type ReportPeriodPreset =
  | 'today'
  | 'yesterday'
  | 'this_week'
  | 'last_week'
  | 'this_month'
  | 'last_month'
  | 'this_quarter'
  | 'this_year'
  | 'last_year'
  | 'custom';

export type SalesGrouping = 'hourly' | 'daily' | 'weekly' | 'monthly' | 'annual';

export interface ReportFilterState {
  branchId: string; // 'all' or branch id
  preset: ReportPeriodPreset;
  customStart: string; // YYYY-MM-DD
  customEnd: string; // YYYY-MM-DD
  attendantUid: string; // 'all' or staff uid
  productId: string; // 'all' or product id
  productQuery?: string; // free-text product name / SKU / generic search
  category: string; // 'all' or category
  supplierId: string; // 'all' or supplier id
  paymentMethod: 'all' | PaymentMethod;
  saleStatus: 'all' | 'completed' | 'partially_returned' | 'refunded';
  grouping: SalesGrouping;
}

export interface PeriodWindow {
  start: Date;
  end: Date;
  prevStart: Date;
  prevEnd: Date;
  label: string;
  prevLabel: string;
  daysCount: number;
}

export function resolvePeriodWindow(
  preset: ReportPeriodPreset,
  customStart?: string,
  customEnd?: string,
  now = new Date()
): PeriodWindow {
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
  const endOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);

  let start = startOfDay(now);
  let end = endOfDay(now);
  let label = 'Today';

  if (preset === 'yesterday') {
    const y = new Date(now);
    y.setDate(y.getDate() - 1);
    start = startOfDay(y);
    end = endOfDay(y);
    label = 'Yesterday';
  } else if (preset === 'this_week') {
    const d = new Date(now);
    const day = d.getDay();
    const diff = day === 0 ? -6 : 1 - day; // Monday start
    d.setDate(d.getDate() + diff);
    start = startOfDay(d);
    end = endOfDay(now);
    label = 'This Week';
  } else if (preset === 'last_week') {
    const d = new Date(now);
    const day = d.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + diff - 7);
    start = startOfDay(d);
    const e = new Date(start);
    e.setDate(e.getDate() + 6);
    end = endOfDay(e);
    label = 'Last Week';
  } else if (preset === 'this_month') {
    start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    end = endOfDay(now);
    label = 'This Month';
  } else if (preset === 'last_month') {
    start = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
    end = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
    label = 'Last Month';
  } else if (preset === 'this_quarter') {
    const qMonth = Math.floor(now.getMonth() / 3) * 3;
    start = new Date(now.getFullYear(), qMonth, 1, 0, 0, 0, 0);
    end = endOfDay(now);
    label = 'This Quarter';
  } else if (preset === 'this_year') {
    start = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
    end = endOfDay(now);
    label = 'This Year';
  } else if (preset === 'last_year') {
    start = new Date(now.getFullYear() - 1, 0, 1, 0, 0, 0, 0);
    end = new Date(now.getFullYear() - 1, 11, 31, 23, 59, 59, 999);
    label = 'Last Year';
  } else if (preset === 'custom' && customStart && customEnd) {
    const first = customStart <= customEnd ? customStart : customEnd;
    const second = customStart <= customEnd ? customEnd : customStart;
    const parsedStart = new Date(`${first}T00:00:00`);
    const parsedEnd = new Date(`${second}T23:59:59.999`);
    if (!Number.isNaN(parsedStart.getTime()) && !Number.isNaN(parsedEnd.getTime())) {
      start = parsedStart;
      end = parsedEnd;
    }
    label = `${toLocalDateKey(start)} to ${toLocalDateKey(end)}`;
  }

  const durationMs = Math.max(1000, end.getTime() - start.getTime());
  const prevEnd = new Date(start.getTime() - 1);
  const prevStart = new Date(prevEnd.getTime() - durationMs);
  const daysCount = Math.max(1, Math.round(durationMs / (1000 * 60 * 60 * 24)));

  return {
    start,
    end,
    prevStart,
    prevEnd,
    label,
    prevLabel: `Previous ${daysCount === 1 ? 'day' : `${daysCount} days`}`,
    daysCount,
  };
}

export interface PeriodKpiMetric {
  current: number;
  previous: number;
  pctChange: number | null;
  trend: 'up' | 'down' | 'flat';
}

function buildMetric(current: number, previous: number): PeriodKpiMetric {
  const c = Number(current.toFixed(2));
  const p = Number(previous.toFixed(2));
  if (p === 0) {
    return {
      current: c,
      previous: p,
      pctChange: c === 0 ? 0 : null,
      trend: c > 0 ? 'up' : c < 0 ? 'down' : 'flat',
    };
  }
  const pct = Number((((c - p) / Math.abs(p)) * 100).toFixed(1));
  return {
    current: c,
    previous: p,
    pctChange: pct,
    trend: pct > 0.2 ? 'up' : pct < -0.2 ? 'down' : 'flat',
  };
}

export interface ProductPerformanceRow {
  product: Product;
  unitsSold: number;
  prevUnitsSold: number;
  unitsDelta: number;
  revenue: number;
  cogs: number;
  grossProfit: number;
  marginPct: number;
  sellableStock: number;
  nextExpiry: string | null;
  avgDailySales: number;
  daysOfCover: number | null;
  missingCostCount: number;
}

export interface RestockSuggestionRow {
  product: Product;
  sellableStock: number;
  reorderLevel: number;
  avgDailySales: number;
  daysOfCover: number | null;
  leadTimeDays: number;
  preferredSupplierId?: string;
  preferredSupplierName: string;
  recommendedQty: number;
  estimatedUnitCost: number;
  estimatedOrderCost: number;
  urgency: 'critical' | 'warning';
}

export interface StockMovementRow {
  id: string;
  timestampMs: number;
  dateLabel: string;
  type: 'sale' | 'po_receipt' | 'adjustment' | 'transfer_in' | 'transfer_out';
  productId: string;
  productName: string;
  batchNumber: string;
  qtyDelta: number;
  actorName: string;
  branchId: string;
  reference: string;
  notes?: string;
}

export interface ExpiryBucketItem {
  batch: InventoryBatch;
  product?: Product;
  daysRemaining: number;
  costValue: number;
  retailValue: number;
}

export interface CustomerMetricRow {
  patient: Patient;
  transactionsCount: number;
  periodSpend: number;
  lifetimeOrders: number;
  lifetimeCalculatedSpend: number;
  lastPurchaseMs: number;
  avgBasket: number;
}

export interface StaffPerformanceRow {
  uid: string;
  name: string;
  role: string;
  transactionsCount: number;
  unitsSold: number;
  revenue: number;
  discountsGiven: number;
  refundsCount: number;
  refundsAmount: number;
  avgTransactionValue: number;
}

export interface ShiftAuditRow {
  shift: Shift;
  durationMinutes: number;
  hasDiscrepancy: boolean;
  absVariance: number;
}

export interface BranchSummaryRow {
  branchId: string;
  branchName: string;
  branchCode: string;
  transactionsCount: number;
  revenue: number;
  cogs: number;
  grossProfit: number;
  expenses: number;
  netProfit: number;
  marginPct: number;
  inventoryCostValue: number;
  inventoryRetailValue: number;
  sellableUnits: number;
}

export interface BusinessInsight {
  id: string;
  category: 'growth' | 'product' | 'expiry' | 'staff' | 'payment' | 'forecast';
  severity: 'info' | 'warning' | 'critical' | 'positive';
  isForecast: boolean;
  title: string;
  detail: string;
}

export interface ReportsSnapshot {
  period: PeriodWindow;
  kpis: {
    totalRevenue: PeriodKpiMetric;
    grossProfit: PeriodKpiMetric;
    netProfit: PeriodKpiMetric;
    totalTransactions: PeriodKpiMetric;
    totalProductsSold: PeriodKpiMetric;
    avgTransactionValue: PeriodKpiMetric;
    cogs: PeriodKpiMetric;
    totalDiscounts: PeriodKpiMetric;
  };
  financial: {
    grossRevenueBeforeDiscount: number;
    discounts: number;
    refundedCount: number;
    refundedTotal: number;
    netSalesRevenue: number;
    vatCollected: number;
    exemptTotal: number;
    cogs: number;
    grossProfit: number;
    grossMarginPct: number;
    expensesTotal: number;
    expensesCount: number;
    hasRecordedExpenses: boolean;
    netProfit: number;
    netMarginPct: number;
    missingCostLineCount: number;
  };
  salesFiltered: Sale[];
  completedSales: Sale[];
  refundedSales: Sale[];
  salesTimeSeries: Array<{
    bucketKey: string;
    label: string;
    revenue: number;
    grossProfit: number;
    cogs: number;
    transactions: number;
    units: number;
  }>;
  paymentBreakdown: Array<{
    method: PaymentMethod;
    label: string;
    collectedAmount: number;
    transactionCount: number;
    sharePct: number;
  }>;
  mpesaReconciliation: {
    completedCount: number;
    completedAmount: number;
    pendingCount: number;
    pendingAmount: number;
    failedCount: number;
    failedAmount: number;
    recentPendingOrFailed: MpesaTransaction[];
  };
  productPerformance: {
    all: ProductPerformanceRow[];
    top10ByUnits: ProductPerformanceRow[];
    top20ByUnits: ProductPerformanceRow[];
    leastSelling: ProductPerformanceRow[];
    highestRevenue: ProductPerformanceRow[];
    highestProfit: ProductPerformanceRow[];
    highestMargin: ProductPerformanceRow[];
    slowMoving: ProductPerformanceRow[];
    zeroSales: ProductPerformanceRow[];
    decliningSales: ProductPerformanceRow[];
  };
  inventoryReport: {
    totalSkus: number;
    activeSkus: number;
    sellableUnits: number;
    costValuation: number;
    retailValuation: number;
    potentialMargin: number;
    lowStockProducts: Array<{ product: Product; sellableStock: number }>;
    outOfStockProducts: Array<{ product: Product; sellableStock: number }>;
    expiring30: ExpiryBucketItem[];
    expiring60: ExpiryBucketItem[];
    expiring90: ExpiryBucketItem[];
    expiredBatches: ExpiryBucketItem[];
    movements: StockMovementRow[];
  };
  restockSuggestions: RestockSuggestionRow[];
  purchasesReport: {
    ordersInPeriod: PurchaseOrder[];
    totalPoSpend: number;
    totalPaidInPeriod: number;
    outstandingBalanceAllOpenPos: number;
    partialDeliveriesCount: number;
    paymentsInPeriod: SupplierPayment[];
    bySupplier: Array<{
      supplierId: string;
      supplierName: string;
      ordersCount: number;
      totalOrdered: number;
      paidTotal: number;
      outstandingBalance: number;
      leadTimeDays: number;
    }>;
    byProduct: Array<{
      productId: string;
      productName: string;
      qtyOrdered: number;
      qtyReceived: number;
      totalCost: number;
    }>;
  };
  customerReport: {
    totalCustomers: number;
    newCustomersInPeriod: number;
    returningCustomersInPeriod: number;
    totalLoyaltyPointsOutstanding: number;
    avgCustomerTransactionValue: number;
    topCustomers: CustomerMetricRow[];
  };
  staffReport: {
    staffRows: StaffPerformanceRow[];
    shiftRows: ShiftAuditRow[];
    discrepancyShiftsCount: number;
    totalVarianceAbs: number;
  };
  branchReport: {
    rows: BranchSummaryRow[];
    transfersInPeriod: BranchTransfer[];
  };
  insights: BusinessInsight[];
}

export function buildRestockingSuggestions(params: {
  products: Product[];
  batches: InventoryBatch[];
  sales: Sale[];
  purchaseOrders: PurchaseOrder[];
  suppliers: Supplier[];
  activeBranchId: string;
  lookbackDays?: number;
}): RestockSuggestionRow[] {
  const lookbackDays = params.lookbackDays || 30;
  const cutoffMs = Date.now() - lookbackDays * 24 * 60 * 60 * 1000;

  const branchBatches = params.batches.filter((b) =>
    matchesBranchFilter(b.branchId, params.activeBranchId)
  );
  const branchSales = params.sales.filter(
    (s) => s.status !== 'refunded' && matchesBranchFilter(s.branchId, params.activeBranchId)
  );

  const unitsByProduct = new Map<string, number>();
  for (const sale of branchSales) {
    const dt = parseTimestamp(sale.createdAt);
    if (!dt || dt.getTime() < cutoffMs) continue;
    for (const item of sale.items) {
      unitsByProduct.set(item.productId, (unitsByProduct.get(item.productId) || 0) + item.qty);
    }
  }

  // Last known supplier and unit cost per product
  const supplierById = new Map(params.suppliers.map((s) => [s.id, s]));
  const lastPoMetaByProduct = new Map<
    string,
    { supplierId: string; supplierName: string; unitCost: number; leadTimeDays: number }
  >();

  for (const po of params.purchaseOrders) {
    if (po.status === 'cancelled') continue;
    const sup = supplierById.get(po.supplierId);
    for (const item of po.items) {
      if (!lastPoMetaByProduct.has(item.productId)) {
        lastPoMetaByProduct.set(item.productId, {
          supplierId: po.supplierId,
          supplierName: po.supplierName,
          unitCost: Number(item.unitCost || 0),
          leadTimeDays: sup?.leadTimeDays || 5,
        });
      }
    }
  }

  const rows: RestockSuggestionRow[] = [];

  for (const product of params.products) {
    if (!product.active) continue;
    const sellable = branchBatches
      .filter((b) => b.productId === product.id && isBatchSellable(b))
      .reduce((sum, b) => sum + b.qtyRemaining, 0);

    const sold30 = unitsByProduct.get(product.id) || 0;
    const avgDaily = Number((sold30 / lookbackDays).toFixed(2));
    const daysOfCover = avgDaily > 0 ? Math.round(sellable / avgDaily) : null;

    const poMeta = lastPoMetaByProduct.get(product.id);
    const batchCostFallback = branchBatches.find((b) => b.productId === product.id)?.costPrice || 0;
    const batchSupId = branchBatches.find((b) => b.productId === product.id && b.supplierId)?.supplierId;
    const fallbackSup = batchSupId ? supplierById.get(batchSupId) : undefined;

    const leadTimeDays = poMeta?.leadTimeDays || fallbackSup?.leadTimeDays || 5;
    const safetyCoverDays = leadTimeDays + 14;
    const isLowThreshold = sellable <= product.reorderLevel;
    const isDepletingSoon = daysOfCover !== null && daysOfCover <= safetyCoverDays;

    if (!isLowThreshold && !isDepletingSoon) continue;

    const targetStock = Math.max(
      product.reorderLevel * 2,
      Math.ceil(avgDaily * (leadTimeDays + 21))
    );
    const recommendedQty = Math.max(1, targetStock - sellable);
    const estimatedUnitCost =
      poMeta?.unitCost || batchCostFallback || Number((product.defaultSellingPrice * 0.72).toFixed(2));

    rows.push({
      product,
      sellableStock: sellable,
      reorderLevel: product.reorderLevel,
      avgDailySales: avgDaily,
      daysOfCover,
      leadTimeDays,
      preferredSupplierId: poMeta?.supplierId || fallbackSup?.id,
      preferredSupplierName:
        poMeta?.supplierName || fallbackSup?.name || 'Select Supplier on PO',
      recommendedQty,
      estimatedUnitCost: Number(estimatedUnitCost.toFixed(2)),
      estimatedOrderCost: Number((recommendedQty * estimatedUnitCost).toFixed(2)),
      urgency: sellable === 0 || (daysOfCover !== null && daysOfCover <= leadTimeDays) ? 'critical' : 'warning',
    });
  }

  return rows.sort((a, b) => {
    if (a.urgency !== b.urgency) return a.urgency === 'critical' ? -1 : 1;
    const coverA = a.daysOfCover ?? 9999;
    const coverB = b.daysOfCover ?? 9999;
    if (coverA !== coverB) return coverA - coverB;
    return a.sellableStock - b.sellableStock;
  });
}

export function computeReportsSnapshot(input: {
  sales: Sale[];
  products: Product[];
  batches: InventoryBatch[];
  shifts: Shift[];
  expenses: Expense[];
  purchaseOrders: PurchaseOrder[];
  supplierPayments: SupplierPayment[];
  adjustments: StockAdjustment[];
  suppliers: Supplier[];
  patients: Patient[];
  prescriptions: Prescription[];
  mpesaTransactions: MpesaTransaction[];
  branches: Branch[];
  branchTransfers: BranchTransfer[];
  staffList: StaffMember[];
  settings: StoreSettings;
  filters: ReportFilterState;
}): ReportsSnapshot {
  const { filters, settings } = input;
  const period = resolvePeriodWindow(filters.preset, filters.customStart, filters.customEnd);

  const productById = new Map(input.products.map((p) => [p.id, p]));
  const supplierById = new Map(input.suppliers.map((s) => [s.id, s]));
  const batchCostMap = new Map(input.batches.map((b) => [b.id, Number(b.costPrice || 0)]));
  const resolveItemUnitCost = (item: Sale['items'][number]) => {
    const direct = Number(item.costPrice || 0);
    if (direct > 0) return direct;
    return batchCostMap.get(item.batchId) || 0;
  };

  // Map product -> known supplierIds (from batches or POs)
  const productSuppliersMap = new Map<string, Set<string>>();
  for (const b of input.batches) {
    if (!b.supplierId) continue;
    const set = productSuppliersMap.get(b.productId) || new Set<string>();
    set.add(b.supplierId);
    productSuppliersMap.set(b.productId, set);
  }
  for (const po of input.purchaseOrders) {
    for (const item of po.items) {
      const set = productSuppliersMap.get(item.productId) || new Set<string>();
      set.add(po.supplierId);
      productSuppliersMap.set(item.productId, set);
    }
  }

  const normalizedProductQuery = (filters.productQuery || '').trim().toLowerCase();
  const hasProductQuery = normalizedProductQuery.length > 0;

  const productMatchesQuery = (product: Product | undefined, fallbackName = '', fallbackGeneric = '') => {
    if (!hasProductQuery) return true;
    const haystack = [
      fallbackName,
      fallbackGeneric,
      product?.brandName,
      product?.genericName,
      product?.sku,
      product?.barcode,
      product?.category,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(normalizedProductQuery);
  };

  const itemMatchesEntityFilters = (item: Sale['items'][number]) => {
    if (filters.productId !== 'all' && item.productId !== filters.productId) return false;
    const product = productById.get(item.productId);
    if (!productMatchesQuery(product, item.name, item.genericName)) return false;
    if (filters.category !== 'all' && product?.category !== filters.category) return false;
    if (filters.supplierId !== 'all') {
      const supSet = productSuppliersMap.get(item.productId);
      if (!supSet || !supSet.has(filters.supplierId)) return false;
    }
    return true;
  };

  const filterSalesForRange = (rangeStart: Date, rangeEnd: Date) => {
    return input.sales.filter((sale) => {
      if (!matchesBranchFilter(sale.branchId, filters.branchId)) return false;
      const dt = parseTimestamp(sale.createdAt);
      if (!dt || dt < rangeStart || dt > rangeEnd) return false;
      if (filters.attendantUid !== 'all' && sale.cashierUid !== filters.attendantUid) return false;
      if (filters.saleStatus !== 'all' && sale.status !== filters.saleStatus) return false;
      if (
        filters.paymentMethod !== 'all' &&
        !sale.payments.some((p) => p.method === filters.paymentMethod)
      ) {
        return false;
      }
      if (
        filters.productId !== 'all' ||
        hasProductQuery ||
        filters.category !== 'all' ||
        filters.supplierId !== 'all'
      ) {
        if (!sale.items.some(itemMatchesEntityFilters)) return false;
      }
      return true;
    });
  };

  const currentSalesAll = filterSalesForRange(period.start, period.end);
  const prevSalesAll = filterSalesForRange(period.prevStart, period.prevEnd);

  const summarizeSales = (salesSubset: Sale[]) => {
    let grossRevenueBeforeDiscount = 0;
    let discounts = 0;
    let netSalesRevenue = 0;
    let vatCollected = 0;
    let exemptTotal = 0;
    let cogs = 0;
    let unitsSold = 0;
    let refundedCount = 0;
    let refundedTotal = 0;
    let completedCount = 0;
    let missingCostLineCount = 0;

    const productUnits = new Map<string, { units: number; revenue: number; cogs: number; missingCost: number }>();

    for (const sale of salesSubset) {
      if (sale.status === 'refunded') {
        refundedCount += 1;
        refundedTotal += Number(sale.grandTotal || 0);
        continue;
      }
      completedCount += 1;

      const hasItemSubset =
        filters.productId !== 'all' ||
        hasProductQuery ||
        filters.category !== 'all' ||
        filters.supplierId !== 'all';

      const relevantItems = hasItemSubset
        ? sale.items.filter(itemMatchesEntityFilters)
        : sale.items;

      // If filtering by payment method, apportion cleanly or count matching payment share
      const paymentScale =
        filters.paymentMethod !== 'all' && sale.grandTotal > 0
          ? Math.min(
              1,
              sale.payments
                .filter((p) => p.method === filters.paymentMethod)
                .reduce((sum, p) => sum + p.amount, 0) / sale.grandTotal
            )
          : 1;

      if (!hasItemSubset) {
        discounts += Number(sale.discountTotal || 0) * paymentScale;
        netSalesRevenue += Number(sale.grandTotal || 0) * paymentScale;
        vatCollected += Number(sale.vatTotal || 0) * paymentScale;
        exemptTotal += Number(sale.exemptTotal || 0) * paymentScale;
      }

      for (const item of relevantItems) {
        const lineGross = item.unitPrice * item.qty * paymentScale;
        const lineDiscount = item.discount * paymentScale;
        const lineNet = item.lineTotal * paymentScale;
        const lineCostUnit = resolveItemUnitCost(item);
        const lineCost = lineCostUnit * item.qty * paymentScale;
        if (lineCostUnit <= 0) missingCostLineCount += 1;

        grossRevenueBeforeDiscount += lineGross;
        if (hasItemSubset) {
          discounts += lineDiscount;
          netSalesRevenue += lineNet;
          vatCollected += item.vatAmount * paymentScale;
          if (item.taxCategory === 'exempt') exemptTotal += lineNet;
        }
        cogs += lineCost;
        unitsSold += item.qty;

        const prevP = productUnits.get(item.productId) || {
          units: 0,
          revenue: 0,
          cogs: 0,
          missingCost: 0,
        };
        prevP.units += item.qty;
        prevP.revenue += lineNet;
        prevP.cogs += lineCost;
        if (lineCostUnit <= 0) prevP.missingCost += 1;
        productUnits.set(item.productId, prevP);
      }

      if (!hasItemSubset && sale.loyaltyDiscountKes) {
        // Already included in discountTotal; ensure grossRevenue accounts accurately
        grossRevenueBeforeDiscount = Math.max(
          grossRevenueBeforeDiscount,
          netSalesRevenue + discounts
        );
      }
    }

    const grossProfit = netSalesRevenue - cogs;
    const atv = completedCount > 0 ? netSalesRevenue / completedCount : 0;

    return {
      grossRevenueBeforeDiscount: Number(grossRevenueBeforeDiscount.toFixed(2)),
      discounts: Number(discounts.toFixed(2)),
      refundedCount,
      refundedTotal: Number(refundedTotal.toFixed(2)),
      netSalesRevenue: Number(netSalesRevenue.toFixed(2)),
      vatCollected: Number(vatCollected.toFixed(2)),
      exemptTotal: Number(exemptTotal.toFixed(2)),
      cogs: Number(cogs.toFixed(2)),
      grossProfit: Number(grossProfit.toFixed(2)),
      unitsSold,
      completedCount,
      atv: Number(atv.toFixed(2)),
      missingCostLineCount,
      productUnits,
    };
  };

  const currFin = summarizeSales(currentSalesAll);
  const prevFin = summarizeSales(prevSalesAll);

  const filterExpensesForRange = (rangeStart: Date, rangeEnd: Date) => {
    const startKey = toLocalDateKey(rangeStart);
    const endKey = toLocalDateKey(rangeEnd);
    return input.expenses.filter((exp) => {
      if (!matchesBranchFilter(exp.branchId, filters.branchId)) return false;
      return exp.dateStr >= startKey && exp.dateStr <= endKey;
    });
  };

  const currExpenses = filterExpensesForRange(period.start, period.end);
  const prevExpenses = filterExpensesForRange(period.prevStart, period.prevEnd);
  const currExpensesTotal = currExpenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);
  const prevExpensesTotal = prevExpenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);

  const currNetProfit = currFin.grossProfit - currExpensesTotal;
  const prevNetProfit = prevFin.grossProfit - prevExpensesTotal;

  // Time series grouping
  const seriesBuckets = new Map<
    string,
    { label: string; revenue: number; cogs: number; transactions: number; units: number }
  >();

  const completedSales = currentSalesAll.filter((s) => s.status !== 'refunded');
  const refundedSales = currentSalesAll.filter((s) => s.status === 'refunded');

  const getBucketMeta = (dt: Date): { key: string; label: string } => {
    if (filters.grouping === 'hourly') {
      const hh = String(dt.getHours()).padStart(2, '0');
      return { key: hh, label: `${hh}:00` };
    }
    if (filters.grouping === 'weekly') {
      const d = new Date(dt);
      const day = d.getDay();
      const diff = day === 0 ? -6 : 1 - day;
      d.setDate(d.getDate() + diff);
      const key = toLocalDateKey(d);
      return {
        key,
        label: `Wk ${d.toLocaleDateString('en-KE', { day: '2-digit', month: 'short' })}`,
      };
    }
    if (filters.grouping === 'monthly') {
      const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
      return {
        key,
        label: dt.toLocaleDateString('en-KE', { month: 'short', year: 'numeric' }),
      };
    }
    if (filters.grouping === 'annual') {
      const key = String(dt.getFullYear());
      return { key, label: key };
    }
    const key = toLocalDateKey(dt);
    return {
      key,
      label: dt.toLocaleDateString('en-KE', { day: '2-digit', month: 'short' }),
    };
  };

  for (const sale of completedSales) {
    const dt = parseTimestamp(sale.createdAt);
    if (!dt) continue;
    const { key, label } = getBucketMeta(dt);
    const prev = seriesBuckets.get(key) || {
      label,
      revenue: 0,
      cogs: 0,
      transactions: 0,
      units: 0,
    };
    const saleCogs = sale.items.reduce((sum, item) => sum + resolveItemUnitCost(item) * item.qty, 0);
    const saleUnits = sale.items.reduce((sum, item) => sum + item.qty, 0);
    prev.revenue += Number(sale.grandTotal || 0);
    prev.cogs += saleCogs;
    prev.transactions += 1;
    prev.units += saleUnits;
    seriesBuckets.set(key, prev);
  }

  const salesTimeSeries = Array.from(seriesBuckets.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([bucketKey, row]) => ({
      bucketKey,
      label: row.label,
      revenue: Number(row.revenue.toFixed(2)),
      cogs: Number(row.cogs.toFixed(2)),
      grossProfit: Number((row.revenue - row.cogs).toFixed(2)),
      transactions: row.transactions,
      units: row.units,
    }));

  // Payment breakdown (collected revenue only from non-refunded sales)
  const paymentMap: Record<PaymentMethod, { amount: number; count: number }> = {
    cash: { amount: 0, count: 0 },
    mpesa: { amount: 0, count: 0 },
    card: { amount: 0, count: 0 },
    insurance: { amount: 0, count: 0 },
    credit: { amount: 0, count: 0 },
  };
  for (const sale of completedSales) {
    const seenMethods = new Set<PaymentMethod>();
    for (const p of sale.payments) {
      if (filters.paymentMethod !== 'all' && p.method !== filters.paymentMethod) continue;
      if (!paymentMap[p.method]) continue;
      paymentMap[p.method].amount += Number(p.amount || 0);
      if (!seenMethods.has(p.method)) {
        paymentMap[p.method].count += 1;
        seenMethods.add(p.method);
      }
    }
  }
  const totalPaymentCollected = Object.values(paymentMap).reduce((s, x) => s + x.amount, 0);
  const paymentLabels: Record<PaymentMethod, string> = {
    cash: 'Cash',
    mpesa: 'M-Pesa',
    card: 'Card / POS',
    insurance: 'Insurance',
    credit: 'Credit (Lipa Pole Pole)',
  };
  const paymentBreakdown = (Object.keys(paymentMap) as PaymentMethod[]).map((method) => ({
    method,
    label: paymentLabels[method],
    collectedAmount: Number(paymentMap[method].amount.toFixed(2)),
    transactionCount: paymentMap[method].count,
    sharePct:
      totalPaymentCollected > 0
        ? Number(((paymentMap[method].amount / totalPaymentCollected) * 100).toFixed(1))
        : 0,
  }));

  // M-Pesa STK reconciliation (never count pending/failed as collected)
  const otherBranchReceipts = new Set<string>();
  if (filters.branchId !== 'all') {
    for (const s of input.sales) {
      if (!matchesBranchFilter(s.branchId, filters.branchId) && s.receiptNumber) {
        otherBranchReceipts.add(s.receiptNumber);
      }
    }
  }
  const mpesaInPeriod = input.mpesaTransactions.filter((tx) => {
    if (tx.purpose !== 'pos_sale') return false;
    if (filters.branchId !== 'all' && tx.accountReference && otherBranchReceipts.has(tx.accountReference)) {
      return false;
    }
    const dt = parseTimestamp(tx.createdAt);
    return dt ? dt >= period.start && dt <= period.end : true;
  });
  let mpesaCompletedCount = 0;
  let mpesaCompletedAmount = 0;
  let mpesaPendingCount = 0;
  let mpesaPendingAmount = 0;
  let mpesaFailedCount = 0;
  let mpesaFailedAmount = 0;
  const recentPendingOrFailed: MpesaTransaction[] = [];

  for (const tx of mpesaInPeriod) {
    if (tx.status === 'completed') {
      mpesaCompletedCount += 1;
      mpesaCompletedAmount += Number(tx.amount || 0);
    } else if (tx.status === 'pending') {
      mpesaPendingCount += 1;
      mpesaPendingAmount += Number(tx.amount || 0);
      recentPendingOrFailed.push(tx);
    } else if (tx.status === 'failed') {
      mpesaFailedCount += 1;
      mpesaFailedAmount += Number(tx.amount || 0);
      recentPendingOrFailed.push(tx);
    }
  }

  // Branch-filtered inventory batches
  const branchBatches = input.batches.filter((b) =>
    matchesBranchFilter(b.branchId, filters.branchId)
  );

  // Product Performance
  const filteredCatalog = input.products.filter((p) => {
    if (filters.productId !== 'all' && p.id !== filters.productId) return false;
    if (!productMatchesQuery(p)) return false;
    if (filters.category !== 'all' && p.category !== filters.category) return false;
    if (filters.supplierId !== 'all') {
      const set = productSuppliersMap.get(p.id);
      if (!set || !set.has(filters.supplierId)) return false;
    }
    return true;
  });

  const allProductRows: ProductPerformanceRow[] = filteredCatalog
    .filter((p) => p.active)
    .map((product) => {
      const currStat = currFin.productUnits.get(product.id) || {
        units: 0,
        revenue: 0,
        cogs: 0,
        missingCost: 0,
      };
      const prevStat = prevFin.productUnits.get(product.id) || {
        units: 0,
        revenue: 0,
        cogs: 0,
        missingCost: 0,
      };
      const fefo = branchBatches
        .filter((b) => b.productId === product.id && isBatchSellable(b))
        .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
      const sellableStock = fefo.reduce((sum, b) => sum + b.qtyRemaining, 0);
      const grossProfit = currStat.revenue - currStat.cogs;
      const marginPct =
        currStat.revenue > 0 ? Number(((grossProfit / currStat.revenue) * 100).toFixed(1)) : 0;
      const avgDailySales = Number((currStat.units / period.daysCount).toFixed(2));
      const daysOfCover = avgDailySales > 0 ? Math.round(sellableStock / avgDailySales) : null;

      return {
        product,
        unitsSold: currStat.units,
        prevUnitsSold: prevStat.units,
        unitsDelta: currStat.units - prevStat.units,
        revenue: Number(currStat.revenue.toFixed(2)),
        cogs: Number(currStat.cogs.toFixed(2)),
        grossProfit: Number(grossProfit.toFixed(2)),
        marginPct,
        sellableStock,
        nextExpiry: fefo[0]?.expiryDate || null,
        avgDailySales,
        daysOfCover,
        missingCostCount: currStat.missingCost,
      };
    });

  const soldProducts = allProductRows.filter((r) => r.unitsSold > 0);
  const top20ByUnits = [...soldProducts]
    .sort((a, b) => b.unitsSold - a.unitsSold || b.revenue - a.revenue)
    .slice(0, 20);
  const top10ByUnits = top20ByUnits.slice(0, 10);
  const leastSelling = [...soldProducts]
    .sort((a, b) => a.unitsSold - b.unitsSold || a.revenue - b.revenue)
    .slice(0, 15);
  const highestRevenue = [...soldProducts].sort((a, b) => b.revenue - a.revenue).slice(0, 15);
  const highestProfit = [...soldProducts].sort((a, b) => b.grossProfit - a.grossProfit).slice(0, 15);
  const highestMargin = [...soldProducts]
    .filter((r) => r.revenue > 0)
    .sort((a, b) => b.marginPct - a.marginPct || b.grossProfit - a.grossProfit)
    .slice(0, 15);
  const slowMoving = allProductRows
    .filter((r) => r.sellableStock > 0 && r.unitsSold > 0 && r.unitsSold <= 3)
    .sort((a, b) => a.unitsSold - b.unitsSold || b.sellableStock - a.sellableStock)
    .slice(0, 20);
  const zeroSales = allProductRows
    .filter((r) => r.unitsSold === 0)
    .sort((a, b) => b.sellableStock - a.sellableStock);
  const decliningSales = allProductRows
    .filter((r) => r.prevUnitsSold > 0 && r.unitsSold < r.prevUnitsSold)
    .sort((a, b) => a.unitsDelta - b.unitsDelta);

  // Inventory & Expiry Valuation + Buckets
  let sellableUnits = 0;
  let costValuation = 0;
  let retailValuation = 0;
  const expiring30: ExpiryBucketItem[] = [];
  const expiring60: ExpiryBucketItem[] = [];
  const expiring90: ExpiryBucketItem[] = [];
  const expiredBatches: ExpiryBucketItem[] = [];

  for (const batch of branchBatches) {
    if (batch.qtyRemaining <= 0) continue;
    const product = productById.get(batch.productId);
    if (filters.category !== 'all' && product?.category !== filters.category) continue;

    const days = daysUntilExpiry(batch.expiryDate);
    const costVal = Number((batch.qtyRemaining * Number(batch.costPrice || 0)).toFixed(2));
    const retVal = Number(
      (
        batch.qtyRemaining *
        Number(batch.sellingPrice || product?.defaultSellingPrice || 0)
      ).toFixed(2)
    );

    if (days <= 0 || batch.status === 'expired') {
      expiredBatches.push({ batch, product, daysRemaining: days, costValue: costVal, retailValue: retVal });
      continue;
    }

    if (batch.status === 'active') {
      sellableUnits += batch.qtyRemaining;
      costValuation += costVal;
      retailValuation += retVal;
    }

    if (days <= 30) {
      expiring30.push({ batch, product, daysRemaining: days, costValue: costVal, retailValue: retVal });
    } else if (days <= 60) {
      expiring60.push({ batch, product, daysRemaining: days, costValue: costVal, retailValue: retVal });
    } else if (days <= 90) {
      expiring90.push({ batch, product, daysRemaining: days, costValue: costVal, retailValue: retVal });
    }
  }

  const lowStockProducts: Array<{ product: Product; sellableStock: number }> = [];
  const outOfStockProducts: Array<{ product: Product; sellableStock: number }> = [];
  for (const row of allProductRows) {
    if (row.sellableStock === 0) {
      outOfStockProducts.push({ product: row.product, sellableStock: 0 });
    } else if (row.sellableStock <= row.product.reorderLevel) {
      lowStockProducts.push({ product: row.product, sellableStock: row.sellableStock });
    }
  }

  // Stock Movement History (unified across Sales, POs, Adjustments, Branch Transfers)
  const movements: StockMovementRow[] = [];
  for (const sale of completedSales) {
    const dt = parseTimestamp(sale.createdAt);
    if (!dt) continue;
    for (const item of sale.items) {
      if (filters.productId !== 'all' && item.productId !== filters.productId) continue;
      if (!productMatchesQuery(productById.get(item.productId), item.name, item.genericName)) continue;
      movements.push({
        id: `m_sale_${sale.id}_${item.productId}_${item.batchId}`,
        timestampMs: dt.getTime(),
        dateLabel: dt.toLocaleString('en-KE', {
          day: '2-digit',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        }),
        type: 'sale',
        productId: item.productId,
        productName: item.name,
        batchNumber: item.batchNumber,
        qtyDelta: -item.qty,
        actorName: sale.cashierName,
        branchId: resolveBranchId(sale.branchId),
        reference: sale.receiptNumber,
      });
    }
  }
  for (const adj of input.adjustments) {
    if (!matchesBranchFilter(adj.branchId, filters.branchId)) continue;
    if (filters.productId !== 'all' && adj.productId !== filters.productId) continue;
    if (!productMatchesQuery(productById.get(adj.productId), adj.productName)) continue;
    const dt = parseTimestamp(adj.createdAt);
    if (!dt || dt < period.start || dt > period.end) continue;
    movements.push({
      id: `m_adj_${adj.id}`,
      timestampMs: dt.getTime(),
      dateLabel: dt.toLocaleString('en-KE', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      }),
      type:
        adj.reason === 'transfer_in'
          ? 'transfer_in'
          : adj.reason === 'transfer_out'
          ? 'transfer_out'
          : 'adjustment',
      productId: adj.productId,
      productName: adj.productName,
      batchNumber: adj.batchNumber,
      qtyDelta: adj.qtyDelta,
      actorName: adj.performedByName,
      branchId: resolveBranchId(adj.branchId),
      reference: adj.reason.replace(/_/g, ' ').toUpperCase(),
      notes: adj.notes,
    });
  }
  for (const b of branchBatches) {
    if (filters.productId !== 'all' && b.productId !== filters.productId) continue;
    const p = productById.get(b.productId);
    if (!productMatchesQuery(p, b.batchNumber)) continue;
    const dt = parseTimestamp(b.receivedAt);
    if (!dt || dt < period.start || dt > period.end) continue;
    movements.push({
      id: `m_rcvd_${b.id}`,
      timestampMs: dt.getTime(),
      dateLabel: dt.toLocaleString('en-KE', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      }),
      type: 'po_receipt',
      productId: b.productId,
      productName: p?.brandName || b.productId,
      batchNumber: b.batchNumber,
      qtyDelta: b.qtyReceived,
      actorName: b.poId ? `PO ${b.poId}` : 'Stock Receipt',
      branchId: resolveBranchId(b.branchId),
      reference: b.batchNumber,
    });
  }
  movements.sort((a, b) => b.timestampMs - a.timestampMs);

  // Restock Suggestions
  const restockSuggestions = buildRestockingSuggestions({
    products: input.products,
    batches: input.batches,
    sales: input.sales,
    purchaseOrders: input.purchaseOrders,
    suppliers: input.suppliers,
    activeBranchId: filters.branchId,
  });

  // Purchases & Suppliers
  const ordersInPeriod = input.purchaseOrders.filter((po) => {
    if (!matchesBranchFilter(po.branchId, filters.branchId)) return false;
    if (filters.supplierId !== 'all' && po.supplierId !== filters.supplierId) return false;
    const dt = parseTimestamp(po.createdAt);
    return dt ? dt >= period.start && dt <= period.end : true;
  });

  const paymentsInPeriod = input.supplierPayments.filter((sp) => {
    if (!matchesBranchFilter(sp.branchId, filters.branchId)) return false;
    if (filters.supplierId !== 'all' && sp.supplierId !== filters.supplierId) return false;
    const startKey = toLocalDateKey(period.start);
    const endKey = toLocalDateKey(period.end);
    return sp.dateStr >= startKey && sp.dateStr <= endKey;
  });

  const supplierAgg = new Map<
    string,
    { supplierName: string; ordersCount: number; totalOrdered: number; paidTotal: number; outstanding: number; leadTimeDays: number }
  >();
  for (const po of input.purchaseOrders) {
    if (po.status === 'cancelled') continue;
    if (!matchesBranchFilter(po.branchId, filters.branchId)) continue;
    if (filters.supplierId !== 'all' && po.supplierId !== filters.supplierId) continue;

    const sup = supplierById.get(po.supplierId);
    const dt = parseTimestamp(po.createdAt);
    const inPeriod = dt ? dt >= period.start && dt <= period.end : true;
    const paid = Number(po.paidAmount || 0);
    const bal = Math.max(0, Number(po.totalCost || 0) - paid);

    const prev = supplierAgg.get(po.supplierId) || {
      supplierName: po.supplierName,
      ordersCount: 0,
      totalOrdered: 0,
      paidTotal: 0,
      outstanding: 0,
      leadTimeDays: sup?.leadTimeDays || 5,
    };
    if (inPeriod) {
      prev.ordersCount += 1;
      prev.totalOrdered += Number(po.totalCost || 0);
      prev.paidTotal += paid;
    }
    prev.outstanding += bal;
    supplierAgg.set(po.supplierId, prev);
  }

  const poProductAgg = new Map<
    string,
    { productName: string; qtyOrdered: number; qtyReceived: number; totalCost: number }
  >();
  for (const po of ordersInPeriod) {
    if (po.status === 'cancelled') continue;
    for (const item of po.items) {
      const prev = poProductAgg.get(item.productId) || {
        productName: item.productName,
        qtyOrdered: 0,
        qtyReceived: 0,
        totalCost: 0,
      };
      prev.qtyOrdered += item.qtyOrdered;
      prev.qtyReceived +=
        typeof item.qtyReceived === 'number'
          ? item.qtyReceived
          : po.status === 'received'
          ? item.qtyOrdered
          : 0;
      prev.totalCost += Number(item.lineTotal || 0);
      poProductAgg.set(item.productId, prev);
    }
  }

  const outstandingBalanceAllOpenPos = Array.from(supplierAgg.values()).reduce(
    (s, x) => s + x.outstanding,
    0
  );

  // Customers
  const periodSalesByPatient = new Map<string, { txns: number; spend: number; lastMs: number }>();
  const allHistoryByPatient = new Map<string, { txns: number; spend: number }>();
  for (const sale of input.sales) {
    if (sale.status === 'refunded' || !sale.patientId) continue;
    const hist = allHistoryByPatient.get(sale.patientId) || { txns: 0, spend: 0 };
    hist.txns += 1;
    hist.spend += Number(sale.grandTotal || 0);
    allHistoryByPatient.set(sale.patientId, hist);
  }
  for (const sale of completedSales) {
    if (!sale.patientId) continue;
    const dt = parseTimestamp(sale.createdAt);
    const ms = dt ? dt.getTime() : 0;
    const prev = periodSalesByPatient.get(sale.patientId) || { txns: 0, spend: 0, lastMs: 0 };
    prev.txns += 1;
    prev.spend += Number(sale.grandTotal || 0);
    prev.lastMs = Math.max(prev.lastMs, ms);
    periodSalesByPatient.set(sale.patientId, prev);
  }

  let newCustomersInPeriod = 0;
  let returningCustomersInPeriod = 0;
  let totalLoyaltyPointsOutstanding = 0;
  const customerRows: CustomerMetricRow[] = [];

  for (const patient of input.patients) {
    totalLoyaltyPointsOutstanding += Number(patient.loyaltyPoints || 0);
    const dt = parseTimestamp(patient.createdAt);
    if (dt && dt >= period.start && dt <= period.end) {
      newCustomersInPeriod += 1;
    }
    const pPeriod = periodSalesByPatient.get(patient.id);
    const pAll = allHistoryByPatient.get(patient.id);
    if (pPeriod && (pAll?.txns || 0) > 1) {
      returningCustomersInPeriod += 1;
    }
    if (pPeriod || pAll) {
      customerRows.push({
        patient,
        transactionsCount: pPeriod?.txns || 0,
        periodSpend: Number((pPeriod?.spend || 0).toFixed(2)),
        lifetimeOrders: pAll?.txns || 0,
        lifetimeCalculatedSpend: Number(
          Math.max(Number(patient.lifetimeSpend || 0), pAll?.spend || 0).toFixed(2)
        ),
        lastPurchaseMs: pPeriod?.lastMs || 0,
        avgBasket:
          pPeriod && pPeriod.txns > 0 ? Number((pPeriod.spend / pPeriod.txns).toFixed(2)) : 0,
      });
    }
  }
  customerRows.sort((a, b) => b.periodSpend - a.periodSpend || b.lifetimeCalculatedSpend - a.lifetimeCalculatedSpend);

  const totalPatientSpendInPeriod = Array.from(periodSalesByPatient.values()).reduce((s, x) => s + x.spend, 0);
  const totalPatientTxnsInPeriod = Array.from(periodSalesByPatient.values()).reduce((s, x) => s + x.txns, 0);

  // Staff & Shifts
  const staffByUid = new Map(input.staffList.map((s) => [s.uid, s]));
  const staffPerfMap = new Map<string, StaffPerformanceRow>();
  for (const sale of currentSalesAll) {
    const member = staffByUid.get(sale.cashierUid);
    const row = staffPerfMap.get(sale.cashierUid) || {
      uid: sale.cashierUid,
      name: sale.cashierName || member?.displayName || 'Staff',
      role: member?.role || 'cashier',
      transactionsCount: 0,
      unitsSold: 0,
      revenue: 0,
      discountsGiven: 0,
      refundsCount: 0,
      refundsAmount: 0,
      avgTransactionValue: 0,
    };
    if (sale.status === 'refunded') {
      row.refundsCount += 1;
      row.refundsAmount += Number(sale.grandTotal || 0);
    } else {
      row.transactionsCount += 1;
      row.unitsSold += sale.items.reduce((s, i) => s + i.qty, 0);
      row.revenue += Number(sale.grandTotal || 0);
      row.discountsGiven += Number(sale.discountTotal || 0);
    }
    staffPerfMap.set(sale.cashierUid, row);
  }
  const staffRows = Array.from(staffPerfMap.values())
    .map((r) => ({
      ...r,
      revenue: Number(r.revenue.toFixed(2)),
      discountsGiven: Number(r.discountsGiven.toFixed(2)),
      refundsAmount: Number(r.refundsAmount.toFixed(2)),
      avgTransactionValue:
        r.transactionsCount > 0 ? Number((r.revenue / r.transactionsCount).toFixed(2)) : 0,
    }))
    .sort((a, b) => b.revenue - a.revenue);

  const shiftRows: ShiftAuditRow[] = input.shifts
    .filter((sh) => {
      if (!matchesBranchFilter(sh.branchId, filters.branchId)) return false;
      if (filters.attendantUid !== 'all' && sh.staffUid !== filters.attendantUid) return false;
      const opened = parseTimestamp(sh.openedAt);
      return opened ? opened >= period.start && opened <= period.end : true;
    })
    .map((shift) => {
      const opened = parseTimestamp(shift.openedAt);
      const closed = parseTimestamp(shift.closedAt);
      const endRef = closed || new Date();
      const durationMinutes = opened
        ? Math.max(0, Math.round((endRef.getTime() - opened.getTime()) / 60000))
        : 0;
      const absVariance = Math.abs(Number(shift.variance || 0));
      return {
        shift,
        durationMinutes,
        hasDiscrepancy: shift.status === 'closed' && absVariance >= 1,
        absVariance: Number(absVariance.toFixed(2)),
      };
    });

  // Multi-Branch Consolidated Rows
  const knownBranches = new Map<string, { name: string; code: string }>();
  knownBranches.set(MAIN_BRANCH_ID, {
    name: settings?.branchName || 'Main Branch',
    code: 'MAIN',
  });
  for (const br of input.branches) {
    knownBranches.set(br.id, { name: br.name, code: br.code });
  }
  for (const s of input.sales) {
    const bid = resolveBranchId(s.branchId);
    if (!knownBranches.has(bid)) {
      knownBranches.set(bid, { name: s.branchName || bid, code: bid.slice(0, 6).toUpperCase() });
    }
  }
  for (const b of input.batches) {
    const bid = resolveBranchId(b.branchId);
    if (!knownBranches.has(bid)) {
      knownBranches.set(bid, { name: b.branchName || bid, code: bid.slice(0, 6).toUpperCase() });
    }
  }

  const branchRows: BranchSummaryRow[] = Array.from(knownBranches.entries()).map(
    ([branchId, meta]) => {
      const bSales = input.sales.filter((s) => {
        if (s.status === 'refunded') return false;
        if (resolveBranchId(s.branchId) !== branchId) return false;
        const dt = parseTimestamp(s.createdAt);
        return dt ? dt >= period.start && dt <= period.end : false;
      });
      const bRev = bSales.reduce((sum, s) => sum + Number(s.grandTotal || 0), 0);
      const bCogs = bSales.reduce(
        (sum, s) => sum + s.items.reduce((iSum, item) => iSum + resolveItemUnitCost(item) * item.qty, 0),
        0
      );
      const startKey = toLocalDateKey(period.start);
      const endKey = toLocalDateKey(period.end);
      const bExp = input.expenses
        .filter((e) => resolveBranchId(e.branchId) === branchId && e.dateStr >= startKey && e.dateStr <= endKey)
        .reduce((sum, e) => sum + Number(e.amount || 0), 0);
      const bBatches = input.batches.filter(
        (b) => resolveBranchId(b.branchId) === branchId && isBatchSellable(b)
      );
      const bCostVal = bBatches.reduce((sum, b) => sum + b.qtyRemaining * Number(b.costPrice || 0), 0);
      const bRetVal = bBatches.reduce(
        (sum, b) =>
          sum +
          b.qtyRemaining *
            Number(b.sellingPrice || productById.get(b.productId)?.defaultSellingPrice || 0),
        0
      );
      const bUnits = bBatches.reduce((sum, b) => sum + b.qtyRemaining, 0);
      const bGross = bRev - bCogs;
      const bNet = bGross - bExp;
      return {
        branchId,
        branchName: meta.name,
        branchCode: meta.code,
        transactionsCount: bSales.length,
        revenue: Number(bRev.toFixed(2)),
        cogs: Number(bCogs.toFixed(2)),
        grossProfit: Number(bGross.toFixed(2)),
        expenses: Number(bExp.toFixed(2)),
        netProfit: Number(bNet.toFixed(2)),
        marginPct: bRev > 0 ? Number(((bGross / bRev) * 100).toFixed(1)) : 0,
        inventoryCostValue: Number(bCostVal.toFixed(2)),
        inventoryRetailValue: Number(bRetVal.toFixed(2)),
        sellableUnits: bUnits,
      };
    }
  ).sort((a, b) => b.revenue - a.revenue);

  const transfersInPeriod = input.branchTransfers.filter((tr) => {
    const dt = parseTimestamp(tr.createdAt);
    return dt ? dt >= period.start && dt <= period.end : true;
  });

  // Dynamic BlueCross Business Insights (Strictly factual + clearly labelled Forecasts)
  const insights: BusinessInsight[] = [];
  const revMetric = buildMetric(currFin.netSalesRevenue, prevFin.netSalesRevenue);

  if (currFin.completedCount > 0) {
    if (revMetric.pctChange !== null) {
      insights.push({
        id: 'ins_rev_trend',
        category: 'growth',
        severity: revMetric.pctChange >= 0 ? 'positive' : 'warning',
        isForecast: false,
        title:
          revMetric.pctChange >= 0
            ? `Revenue up ${revMetric.pctChange}% vs ${period.prevLabel.toLowerCase()}`
            : `Revenue down ${Math.abs(revMetric.pctChange)}% vs ${period.prevLabel.toLowerCase()}`,
        detail: `${currFin.completedCount} completed receipts generated KSh ${currFin.netSalesRevenue.toLocaleString('en-KE', { minimumFractionDigits: 2 })} compared to KSh ${prevFin.netSalesRevenue.toLocaleString('en-KE', { minimumFractionDigits: 2 })} previously.`,
      });
    }

    const topProduct = top10ByUnits[0];
    if (topProduct) {
      insights.push({
        id: 'ins_top_product',
        category: 'product',
        severity: 'info',
        isForecast: false,
        title: `Top mover: ${topProduct.product.brandName} (${topProduct.unitsSold} units)`,
        detail: `Contributed KSh ${topProduct.revenue.toLocaleString('en-KE', { minimumFractionDigits: 2 })} in revenue with a ${topProduct.marginPct}% gross margin.`,
      });
    }

    const topStaff = staffRows[0];
    if (topStaff) {
      insights.push({
        id: 'ins_top_staff',
        category: 'staff',
        severity: 'info',
        isForecast: false,
        title: `Leading attendant: ${topStaff.name}`,
        detail: `Processed ${topStaff.transactionsCount} transactions averaging KSh ${topStaff.avgTransactionValue.toLocaleString('en-KE', { minimumFractionDigits: 2 })} per basket.`,
      });
    }

    const topMethod = [...paymentBreakdown].sort((a, b) => b.collectedAmount - a.collectedAmount)[0];
    if (topMethod && topMethod.collectedAmount > 0) {
      insights.push({
        id: 'ins_pay_mix',
        category: 'payment',
        severity: 'info',
        isForecast: false,
        title: `Dominant tender: ${topMethod.label} (${topMethod.sharePct}% share)`,
        detail: `${topMethod.transactionCount} receipts settled via ${topMethod.label} totaling KSh ${topMethod.collectedAmount.toLocaleString('en-KE', { minimumFractionDigits: 2 })}.`,
      });
    }
  }

  if (expiring30.length > 0 || expiredBatches.length > 0) {
    const atRiskCost =
      expiring30.reduce((s, b) => s + b.costValue, 0) +
      expiredBatches.reduce((s, b) => s + b.costValue, 0);
    insights.push({
      id: 'ins_expiry_risk',
      category: 'expiry',
      severity: 'critical',
      isForecast: false,
      title: `${expiring30.length} batches expiring within 30 days (${expiredBatches.length} expired)`,
      detail: `Inventory cost value at immediate risk: KSh ${atRiskCost.toLocaleString('en-KE', { minimumFractionDigits: 2 })}. Prioritize first-expiry clearance or write-off.`,
    });
  }

  const criticalRestock = restockSuggestions.filter((r) => r.daysOfCover !== null && r.daysOfCover <= 7);
  if (criticalRestock.length > 0) {
    const first = criticalRestock[0];
    insights.push({
      id: 'ins_forecast_stockout',
      category: 'forecast',
      severity: 'warning',
      isForecast: true,
      title: `Estimated stock-out in ${first.daysOfCover}d: ${first.product.brandName}`,
      detail: `Based on recent ${first.avgDailySales} units/day velocity, ${criticalRestock.length} SKU(s) are projected to deplete within 7 days.`,
    });
  }

  if (mpesaPendingCount > 0 || mpesaFailedCount > 0) {
    insights.push({
      id: 'ins_mpesa_pending',
      category: 'payment',
      severity: 'warning',
      isForecast: false,
      title: `M-Pesa attention: ${mpesaPendingCount} pending, ${mpesaFailedCount} failed STK pushes`,
      detail: `Pending/failed STK pushes (KSh ${(mpesaPendingAmount + mpesaFailedAmount).toLocaleString('en-KE', { minimumFractionDigits: 2 })}) are excluded from collected revenue until confirmed.`,
    });
  }

  return {
    period,
    kpis: {
      totalRevenue: revMetric,
      grossProfit: buildMetric(currFin.grossProfit, prevFin.grossProfit),
      netProfit: buildMetric(currNetProfit, prevNetProfit),
      totalTransactions: buildMetric(currFin.completedCount, prevFin.completedCount),
      totalProductsSold: buildMetric(currFin.unitsSold, prevFin.unitsSold),
      avgTransactionValue: buildMetric(currFin.atv, prevFin.atv),
      cogs: buildMetric(currFin.cogs, prevFin.cogs),
      totalDiscounts: buildMetric(currFin.discounts, prevFin.discounts),
    },
    financial: {
      grossRevenueBeforeDiscount: currFin.grossRevenueBeforeDiscount,
      discounts: currFin.discounts,
      refundedCount: currFin.refundedCount,
      refundedTotal: currFin.refundedTotal,
      netSalesRevenue: currFin.netSalesRevenue,
      vatCollected: currFin.vatCollected,
      exemptTotal: currFin.exemptTotal,
      cogs: currFin.cogs,
      grossProfit: currFin.grossProfit,
      grossMarginPct:
        currFin.netSalesRevenue > 0
          ? Number(((currFin.grossProfit / currFin.netSalesRevenue) * 100).toFixed(1))
          : 0,
      expensesTotal: Number(currExpensesTotal.toFixed(2)),
      expensesCount: currExpenses.length,
      hasRecordedExpenses: currExpenses.length > 0,
      netProfit: Number(currNetProfit.toFixed(2)),
      netMarginPct:
        currFin.netSalesRevenue > 0
          ? Number(((currNetProfit / currFin.netSalesRevenue) * 100).toFixed(1))
          : 0,
      missingCostLineCount: currFin.missingCostLineCount,
    },
    salesFiltered: currentSalesAll,
    completedSales,
    refundedSales,
    salesTimeSeries,
    paymentBreakdown,
    mpesaReconciliation: {
      completedCount: mpesaCompletedCount,
      completedAmount: Number(mpesaCompletedAmount.toFixed(2)),
      pendingCount: mpesaPendingCount,
      pendingAmount: Number(mpesaPendingAmount.toFixed(2)),
      failedCount: mpesaFailedCount,
      failedAmount: Number(mpesaFailedAmount.toFixed(2)),
      recentPendingOrFailed: recentPendingOrFailed.slice(0, 15),
    },
    productPerformance: {
      all: allProductRows,
      top10ByUnits,
      top20ByUnits,
      leastSelling,
      highestRevenue,
      highestProfit,
      highestMargin,
      slowMoving,
      zeroSales,
      decliningSales,
    },
    inventoryReport: {
      totalSkus: filteredCatalog.length,
      activeSkus: filteredCatalog.filter((p) => p.active).length,
      sellableUnits,
      costValuation: Number(costValuation.toFixed(2)),
      retailValuation: Number(retailValuation.toFixed(2)),
      potentialMargin: Number((retailValuation - costValuation).toFixed(2)),
      lowStockProducts,
      outOfStockProducts,
      expiring30: expiring30.sort((a, b) => a.daysRemaining - b.daysRemaining),
      expiring60: expiring60.sort((a, b) => a.daysRemaining - b.daysRemaining),
      expiring90: expiring90.sort((a, b) => a.daysRemaining - b.daysRemaining),
      expiredBatches: expiredBatches.sort((a, b) => a.daysRemaining - b.daysRemaining),
      movements: movements.slice(0, 120),
    },
    restockSuggestions,
    purchasesReport: {
      ordersInPeriod,
      totalPoSpend: Number(
        ordersInPeriod
          .filter((p) => p.status !== 'cancelled')
          .reduce((s, p) => s + Number(p.totalCost || 0), 0)
          .toFixed(2)
      ),
      totalPaidInPeriod: Number(
        paymentsInPeriod.reduce((s, p) => s + Number(p.amount || 0), 0).toFixed(2)
      ),
      outstandingBalanceAllOpenPos: Number(outstandingBalanceAllOpenPos.toFixed(2)),
      partialDeliveriesCount: ordersInPeriod.filter((p) => p.status === 'partially_received').length,
      paymentsInPeriod,
      bySupplier: Array.from(supplierAgg.entries())
        .map(([supplierId, v]) => ({
          supplierId,
          supplierName: v.supplierName,
          ordersCount: v.ordersCount,
          totalOrdered: Number(v.totalOrdered.toFixed(2)),
          paidTotal: Number(v.paidTotal.toFixed(2)),
          outstandingBalance: Number(v.outstanding.toFixed(2)),
          leadTimeDays: v.leadTimeDays,
        }))
        .sort((a, b) => b.totalOrdered - a.totalOrdered),
      byProduct: Array.from(poProductAgg.entries())
        .map(([productId, v]) => ({
          productId,
          productName: v.productName,
          qtyOrdered: v.qtyOrdered,
          qtyReceived: v.qtyReceived,
          totalCost: Number(v.totalCost.toFixed(2)),
        }))
        .sort((a, b) => b.totalCost - a.totalCost),
    },
    customerReport: {
      totalCustomers: input.patients.length,
      newCustomersInPeriod,
      returningCustomersInPeriod,
      totalLoyaltyPointsOutstanding,
      avgCustomerTransactionValue:
        totalPatientTxnsInPeriod > 0
          ? Number((totalPatientSpendInPeriod / totalPatientTxnsInPeriod).toFixed(2))
          : 0,
      topCustomers: customerRows.slice(0, 30),
    },
    staffReport: {
      staffRows,
      shiftRows,
      discrepancyShiftsCount: shiftRows.filter((s) => s.hasDiscrepancy).length,
      totalVarianceAbs: Number(
        shiftRows.reduce((sum, s) => sum + s.absVariance, 0).toFixed(2)
      ),
    },
    branchReport: {
      rows: branchRows,
      transfersInPeriod,
    },
    insights,
  };
}
