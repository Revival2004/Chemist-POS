import * as XLSX from 'xlsx';
import {
  daysUntilExpiry,
  downloadExcelCsv,
  parseTimestamp,
} from './clinical';
import { roundQty } from './quantity';
import type {
  InventoryBatch,
  PriceHistoryEntry,
  Product,
  Sale,
  StockAdjustment,
  Supplier,
} from '../types/pharmacy';

export interface WeightedAveragePreview {
  prevQty: number;
  prevAvgCost: number;
  prevTotalValue: number;
  newQty: number;
  newUnitCost: number;
  newPurchaseValue: number;
  totalQty: number;
  totalValue: number;
  weightedAvgCost: number;
  latestBuyingPrice: number;
  priceChangePct: number | null;
}

export interface ProductCostingSummary {
  productId: string;
  availableQty: number;
  expiredQty: number;
  latestBuyingPrice: number;
  previousBuyingPrice: number | null;
  weightedAvgCost: number;
  currentSellingPrice: number;
  totalInventoryValue: number;
  potentialGrossProfitPerUnit: number;
  potentialGrossMarginPct: number;
  recentPriceChangePct: number | null;
  hasRecentPriceChange: boolean;
  lastPurchaseDate: string;
  lastPurchaseSupplier: string;
  batchCount: number;
  unitsSold: number;
  salesRevenue: number;
  salesCogs: number;
  realizedGrossProfit: number;
}

export interface PurchaseHistoryRow {
  id: string;
  dateStr: string;
  timestampDisplay: string;
  sortMs: number;
  productId: string;
  productName: string;
  qtyPurchased: number;
  buyingPrice: number;
  totalPurchaseCost: number;
  newWeightedAvgCost: number | null;
  supplier: string;
  reference: string;
  notes: string;
}

export interface SellingHistoryRow {
  id: string;
  dateStr: string;
  timestampDisplay: string;
  sortMs: number;
  productId: string;
  productName: string;
  oldPrice: number;
  newPrice: number;
  deltaKes: number;
  deltaPct: number | null;
  updatedBy: string;
  reference: string;
  notes: string;
}

export interface StockMovementRow {
  id: string;
  dateStr: string;
  timestampDisplay: string;
  sortMs: number;
  productId: string;
  productName: string;
  movementType: 'Purchase In' | 'Sale Out' | 'Refund In' | 'Adjustment';
  qtyDelta: number;
  unitCost: number | null;
  unitPrice: number | null;
  totalValue: number | null;
  reference: string;
  party: string;
  notes: string;
}

function roundMoney(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 100) / 100;
}

function formatDateTimeDisplay(val: unknown, fallbackDateStr?: string): { display: string; sortMs: number; dateStr: string } {
  const dt = parseTimestamp(val);
  if (dt) {
    const display = dt.toLocaleString('en-KE', {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return {
      display,
      sortMs: dt.getTime(),
      dateStr: fallbackDateStr && /^\d{4}-\d{2}-\d{2}$/.test(fallbackDateStr)
        ? fallbackDateStr
        : dt.toISOString().slice(0, 10),
    };
  }
  const safeDate = fallbackDateStr && /^\d{4}-\d{2}-\d{2}$/.test(fallbackDateStr)
    ? fallbackDateStr
    : '';
  const parsed = safeDate ? Date.parse(`${safeDate}T00:00:00Z`) : 0;
  return {
    display: safeDate || '—',
    sortMs: Number.isFinite(parsed) ? parsed : 0,
    dateStr: safeDate,
  };
}

/**
 * Exact weighted average buying price calculation:
 * WAC = (Total previous stock value + New purchase value) / (Previous stock quantity + New quantity received)
 */
export function calculateWeightedAverageCost(
  prevQty: number,
  prevAvgCost: number,
  newQty: number,
  newUnitCost: number
): WeightedAveragePreview {
  const safePrevQty = Math.max(0, roundQty(prevQty));
  const safePrevCost = Math.max(0, Number(prevAvgCost) || 0);
  const safeNewQty = Math.max(0, roundQty(newQty));
  const safeNewCost = Math.max(0, Number(newUnitCost) || 0);

  const prevTotalValue = roundMoney(safePrevQty * safePrevCost);
  const newPurchaseValue = roundMoney(safeNewQty * safeNewCost);
  const totalQty = roundQty(safePrevQty + safeNewQty);
  const totalValue = roundMoney(prevTotalValue + newPurchaseValue);

  const weightedAvgCost =
    totalQty > 0
      ? roundMoney(totalValue / totalQty)
      : safeNewCost > 0
      ? roundMoney(safeNewCost)
      : roundMoney(safePrevCost);

  const priceChangePct =
    safePrevCost > 0 && safeNewCost > 0
      ? roundMoney(((safeNewCost - safePrevCost) / safePrevCost) * 100)
      : null;

  return {
    prevQty: safePrevQty,
    prevAvgCost: roundMoney(safePrevCost),
    prevTotalValue,
    newQty: safeNewQty,
    newUnitCost: roundMoney(safeNewCost),
    newPurchaseValue,
    totalQty,
    totalValue,
    weightedAvgCost,
    latestBuyingPrice: roundMoney(safeNewCost),
    priceChangePct,
  };
}

/**
 * Computes authoritative weighted average costing, latest buying price, valuation,
 * potential gross profit, recent price change indicators, and realized sales profit
 * for a single product without altering any historical records.
 */
export function computeProductCosting(
  product: Product,
  allBatches: InventoryBatch[],
  allPriceHistory: PriceHistoryEntry[] = [],
  allSales: Sale[] = [],
  suppliers: Supplier[] = []
): ProductCostingSummary {
  const supplierMap = new Map<string, string>();
  for (const s of suppliers) supplierMap.set(s.id, s.name);

  const prodBatches = allBatches.filter((b) => b.productId === product.id);
  let availableQty = 0;
  let expiredQty = 0;
  let weightedCostNumerator = 0;
  let weightedQtyDenom = 0;

  for (const b of prodBatches) {
    const rem = Math.max(0, roundQty(Number(b.qtyRemaining || 0)));
    const daysLeft = daysUntilExpiry(b.expiryDate);
    if (b.status === 'expired' || daysLeft <= 0) {
      expiredQty = roundQty(expiredQty + rem);
    } else if (b.status === 'active') {
      availableQty = roundQty(availableQty + rem);
      if (rem > 0) {
        weightedCostNumerator += rem * Math.max(0, Number(b.costPrice || 0));
        weightedQtyDenom += rem;
      }
    }
  }

  // Merge purchase entries sorted newest-first to determine latest & previous buying prices
  const purchaseEvents: Array<{ sortMs: number; price: number; dateStr: string; supplier: string }> = [];
  for (const ph of allPriceHistory) {
    if (ph.productId !== product.id || ph.entryType !== 'purchase') continue;
    const price = Number(ph.buyingPrice || 0);
    if (price < 0) continue;
    const meta = formatDateTimeDisplay(ph.createdAt, ph.dateStr);
    purchaseEvents.push({
      sortMs: meta.sortMs,
      price,
      dateStr: meta.dateStr,
      supplier: ph.supplierName || (ph.supplierId ? supplierMap.get(ph.supplierId) || '' : ''),
    });
  }
  for (const b of prodBatches) {
    const meta = formatDateTimeDisplay(b.receivedAt, b.purchaseDate);
    // Skip duplicates already captured via priceHistory
    const alreadyLogged = allPriceHistory.some(
      (ph) => ph.productId === product.id && ph.entryType === 'purchase' && ph.batchId === b.id
    );
    if (alreadyLogged) continue;
    purchaseEvents.push({
      sortMs: meta.sortMs,
      price: Math.max(0, Number(b.costPrice || 0)),
      dateStr: meta.dateStr,
      supplier: b.supplierName || (b.supplierId ? supplierMap.get(b.supplierId) || '' : ''),
    });
  }
  purchaseEvents.sort((a, b) => b.sortMs - a.sortMs);

  const latestEvent = purchaseEvents[0];
  const latestBuyingPrice =
    latestEvent && latestEvent.price > 0
      ? roundMoney(latestEvent.price)
      : product.latestCostPrice !== undefined && product.latestCostPrice >= 0
      ? roundMoney(product.latestCostPrice)
      : 0;

  let previousBuyingPrice: number | null = null;
  if (purchaseEvents.length >= 2) {
    previousBuyingPrice = roundMoney(purchaseEvents[1].price);
  }

  // Weighted average buying price: prefer persisted product.weightedAvgCost if active batches agree or stock is 0;
  // derive directly from active batch remaining costs so existing legacy data is always exact.
  const batchWac =
    weightedQtyDenom > 0 ? roundMoney(weightedCostNumerator / weightedQtyDenom) : 0;
  const weightedAvgCost =
    weightedQtyDenom > 0
      ? batchWac > 0
        ? batchWac
        : roundMoney(product.weightedAvgCost || latestBuyingPrice)
      : roundMoney(product.weightedAvgCost || latestBuyingPrice);

  const currentSellingPrice = roundMoney(
    Number(product.defaultSellingPrice || prodBatches[0]?.sellingPrice || 0)
  );
  const totalInventoryValue = roundMoney(availableQty * weightedAvgCost);
  const potentialGrossProfitPerUnit = roundMoney(currentSellingPrice - weightedAvgCost);
  const potentialGrossMarginPct =
    currentSellingPrice > 0
      ? roundMoney((potentialGrossProfitPerUnit / currentSellingPrice) * 100)
      : 0;

  const recentPriceChangePct =
    previousBuyingPrice !== null && previousBuyingPrice > 0 && latestBuyingPrice !== previousBuyingPrice
      ? roundMoney(((latestBuyingPrice - previousBuyingPrice) / previousBuyingPrice) * 100)
      : null;

  const hasRecentPriceChange =
    previousBuyingPrice !== null && Math.abs(latestBuyingPrice - previousBuyingPrice) >= 0.01;

  // Realized sales metrics using preserved historical SaleItem prices and costs
  let unitsSold = 0;
  let salesRevenue = 0;
  let salesCogs = 0;
  for (const s of allSales) {
    if (s.status === 'refunded') continue;
    for (const item of s.items) {
      if (item.productId !== product.id) continue;
      const qty = Number(item.qty || 0);
      unitsSold = roundQty(unitsSold + qty);
      salesRevenue += Number(item.lineTotal || 0);
      salesCogs += Number(item.costPrice || 0) * qty;
    }
  }
  salesRevenue = roundMoney(salesRevenue);
  salesCogs = roundMoney(salesCogs);
  const realizedGrossProfit = roundMoney(salesRevenue - salesCogs);

  return {
    productId: product.id,
    availableQty,
    expiredQty,
    latestBuyingPrice,
    previousBuyingPrice,
    weightedAvgCost,
    currentSellingPrice,
    totalInventoryValue,
    potentialGrossProfitPerUnit,
    potentialGrossMarginPct,
    recentPriceChangePct,
    hasRecentPriceChange,
    lastPurchaseDate: latestEvent?.dateStr || product.lastPurchaseDate || '',
    lastPurchaseSupplier: latestEvent?.supplier || '',
    batchCount: prodBatches.length,
    unitsSold,
    salesRevenue,
    salesCogs,
    realizedGrossProfit,
  };
}

/**
 * Returns the weighted average unit cost to lock into a SaleItem at checkout
 * for General Retail, Hardware, Beauty, and Restaurant workspaces.
 */
export function getProductWeightedAvgCostForSale(
  product: Product,
  batches: InventoryBatch[]
): number {
  const costing = computeProductCosting(product, batches);
  if (costing.weightedAvgCost > 0) return costing.weightedAvgCost;
  if (costing.latestBuyingPrice > 0) return costing.latestBuyingPrice;
  return 0;
}

export function buildUnifiedPurchaseHistory(params: {
  productId?: string;
  products: Product[];
  batches: InventoryBatch[];
  priceHistory: PriceHistoryEntry[];
  suppliers: Supplier[];
}): PurchaseHistoryRow[] {
  const prodNameMap = new Map<string, string>();
  for (const p of params.products) prodNameMap.set(p.id, p.brandName);
  const supNameMap = new Map<string, string>();
  for (const s of params.suppliers) supNameMap.set(s.id, s.name);

  const rows: PurchaseHistoryRow[] = [];
  const loggedBatchIds = new Set<string>();

  for (const ph of params.priceHistory) {
    if (ph.entryType !== 'purchase') continue;
    if (params.productId && ph.productId !== params.productId) continue;
    if (ph.batchId) loggedBatchIds.add(ph.batchId);
    const meta = formatDateTimeDisplay(ph.createdAt, ph.dateStr);
    const qty = roundQty(Number(ph.qtyReceived || 0));
    const buy = roundMoney(Number(ph.buyingPrice || 0));
    rows.push({
      id: ph.id,
      dateStr: meta.dateStr,
      timestampDisplay: meta.display,
      sortMs: meta.sortMs,
      productId: ph.productId,
      productName: ph.productName || prodNameMap.get(ph.productId) || ph.productId,
      qtyPurchased: qty,
      buyingPrice: buy,
      totalPurchaseCost: roundMoney(ph.totalCost !== undefined ? ph.totalCost : qty * buy),
      newWeightedAvgCost: ph.newWeightedAvgCost !== undefined ? roundMoney(ph.newWeightedAvgCost) : null,
      supplier: ph.supplierName || (ph.supplierId ? supNameMap.get(ph.supplierId) || '—' : '—'),
      reference: ph.reference || '—',
      notes: ph.notes || '',
    });
  }

  for (const b of params.batches) {
    if (params.productId && b.productId !== params.productId) continue;
    if (loggedBatchIds.has(b.id)) continue;
    const meta = formatDateTimeDisplay(b.receivedAt, b.purchaseDate);
    const qty = roundQty(Number(b.qtyReceived || 0));
    const buy = roundMoney(Number(b.costPrice || 0));
    rows.push({
      id: `batch_${b.id}`,
      dateStr: meta.dateStr,
      timestampDisplay: meta.display,
      sortMs: meta.sortMs,
      productId: b.productId,
      productName: prodNameMap.get(b.productId) || b.productId,
      qtyPurchased: qty,
      buyingPrice: buy,
      totalPurchaseCost: roundMoney(qty * buy),
      newWeightedAvgCost: null,
      supplier: b.supplierName || (b.supplierId ? supNameMap.get(b.supplierId) || '—' : '—'),
      reference: b.batchNumber || b.id,
      notes: b.notes || '',
    });
  }

  return rows.sort((a, b) => b.sortMs - a.sortMs);
}

export function buildUnifiedSellingHistory(params: {
  productId?: string;
  products: Product[];
  priceHistory: PriceHistoryEntry[];
}): SellingHistoryRow[] {
  const prodNameMap = new Map<string, string>();
  for (const p of params.products) prodNameMap.set(p.id, p.brandName);

  const rows: SellingHistoryRow[] = [];
  for (const ph of params.priceHistory) {
    if (ph.entryType !== 'selling_price') continue;
    if (params.productId && ph.productId !== params.productId) continue;
    const meta = formatDateTimeDisplay(ph.createdAt, ph.dateStr);
    const oldP = roundMoney(Number(ph.oldSellingPrice || 0));
    const newP = roundMoney(Number(ph.newSellingPrice || 0));
    const delta = roundMoney(newP - oldP);
    const pct = oldP > 0 ? roundMoney((delta / oldP) * 100) : null;
    rows.push({
      id: ph.id,
      dateStr: meta.dateStr,
      timestampDisplay: meta.display,
      sortMs: meta.sortMs,
      productId: ph.productId,
      productName: ph.productName || prodNameMap.get(ph.productId) || ph.productId,
      oldPrice: oldP,
      newPrice: newP,
      deltaKes: delta,
      deltaPct: pct,
      updatedBy: ph.performedByName || 'Staff',
      reference: ph.reference || 'PRICE-UPD',
      notes: ph.notes || '',
    });
  }

  return rows.sort((a, b) => b.sortMs - a.sortMs);
}

export function buildStockMovementLedger(params: {
  productId?: string;
  products: Product[];
  batches: InventoryBatch[];
  sales: Sale[];
  adjustments: StockAdjustment[];
  suppliers?: Supplier[];
}): StockMovementRow[] {
  const prodNameMap = new Map<string, string>();
  for (const p of params.products) prodNameMap.set(p.id, p.brandName);
  const supNameMap = new Map<string, string>();
  for (const s of params.suppliers || []) supNameMap.set(s.id, s.name);

  const rows: StockMovementRow[] = [];

  for (const b of params.batches) {
    if (params.productId && b.productId !== params.productId) continue;
    const meta = formatDateTimeDisplay(b.receivedAt, b.purchaseDate);
    const qty = roundQty(Number(b.qtyReceived || 0));
    const cost = roundMoney(Number(b.costPrice || 0));
    rows.push({
      id: `in_${b.id}`,
      dateStr: meta.dateStr,
      timestampDisplay: meta.display,
      sortMs: meta.sortMs,
      productId: b.productId,
      productName: prodNameMap.get(b.productId) || b.productId,
      movementType: 'Purchase In',
      qtyDelta: qty,
      unitCost: cost,
      unitPrice: roundMoney(Number(b.sellingPrice || 0)),
      totalValue: roundMoney(qty * cost),
      reference: b.batchNumber || b.id,
      party: b.supplierName || (b.supplierId ? supNameMap.get(b.supplierId) || 'Supplier' : 'Stock Receipt'),
      notes: b.notes || '',
    });
  }

  for (const s of params.sales) {
    const meta = formatDateTimeDisplay(s.createdAt);
    const isRefund = s.status === 'refunded';
    for (let i = 0; i < s.items.length; i++) {
      const it = s.items[i];
      if (params.productId && it.productId !== params.productId) continue;
      const qty = roundQty(Number(it.qty || 0));
      rows.push({
        id: `sale_${s.id}_${i}`,
        dateStr: meta.dateStr,
        timestampDisplay: meta.display,
        sortMs: meta.sortMs,
        productId: it.productId,
        productName: it.name || prodNameMap.get(it.productId) || it.productId,
        movementType: isRefund ? 'Refund In' : 'Sale Out',
        qtyDelta: isRefund ? qty : -qty,
        unitCost: roundMoney(Number(it.costPrice || 0)),
        unitPrice: roundMoney(Number(it.unitPrice || 0)),
        totalValue: roundMoney(Number(it.lineTotal || 0)),
        reference: s.receiptNumber || s.id,
        party: s.patientName || s.cashierName || 'Walk-in Customer',
        notes: isRefund ? 'Refunded sale' : '',
      });
    }
  }

  for (const adj of params.adjustments) {
    if (params.productId && adj.productId !== params.productId) continue;
    const meta = formatDateTimeDisplay(adj.createdAt);
    rows.push({
      id: `adj_${adj.id}`,
      dateStr: meta.dateStr,
      timestampDisplay: meta.display,
      sortMs: meta.sortMs,
      productId: adj.productId,
      productName: adj.productName || prodNameMap.get(adj.productId) || adj.productId,
      movementType: 'Adjustment',
      qtyDelta: roundQty(Number(adj.qtyDelta || 0)),
      unitCost: null,
      unitPrice: null,
      totalValue: null,
      reference: adj.batchNumber || adj.reason,
      party: adj.performedByName || 'Staff',
      notes: `${adj.reason}${adj.notes ? ` · ${adj.notes}` : ''}`,
    });
  }

  return rows.sort((a, b) => b.sortMs - a.sortMs);
}

export function exportAdvancedInventoryCsv(params: {
  storeName: string;
  branchName: string;
  industrySlug: string;
  products: Product[];
  costingMap: Map<string, ProductCostingSummary>;
  filterLabel: string;
}): void {
  let totalQty = 0;
  let totalVal = 0;
  let totalRealizedProfit = 0;

  const rows = params.products.map((p) => {
    const c = params.costingMap.get(p.id);
    const qty = c?.availableQty ?? 0;
    const val = c?.totalInventoryValue ?? 0;
    const prof = c?.realizedGrossProfit ?? 0;
    totalQty += qty;
    totalVal += val;
    totalRealizedProfit += prof;
    return [
      p.sku,
      p.barcode || '',
      p.brandName,
      p.category,
      p.unitOfMeasure,
      qty,
      p.reorderLevel,
      (c?.latestBuyingPrice ?? 0).toFixed(2),
      (c?.weightedAvgCost ?? 0).toFixed(2),
      (c?.currentSellingPrice ?? p.defaultSellingPrice).toFixed(2),
      val.toFixed(2),
      (c?.potentialGrossProfitPerUnit ?? 0).toFixed(2),
      `${(c?.potentialGrossMarginPct ?? 0).toFixed(1)}%`,
      c?.recentPriceChangePct !== null && c?.recentPriceChangePct !== undefined
        ? `${c.recentPriceChangePct > 0 ? '+' : ''}${c.recentPriceChangePct.toFixed(1)}%`
        : '—',
      c?.lastPurchaseDate || '—',
      c?.lastPurchaseSupplier || '—',
    ];
  });

  downloadExcelCsv({
    filename: `${params.industrySlug}-inventory-valuation-${new Date().toISOString().slice(0, 10)}.csv`,
    reportTitle: 'INVENTORY VALUATION & COSTING REPORT',
    pharmacyName: params.storeName,
    branchName: params.branchName,
    filterLabel: params.filterLabel,
    summaryRows: [
      ['Total Listed Products', params.products.length],
      ['Total Units in Stock', roundQty(totalQty)],
      ['Total Inventory Valuation (KSh)', roundMoney(totalVal).toFixed(2)],
      ['Realized Gross Profit (KSh)', roundMoney(totalRealizedProfit).toFixed(2)],
    ],
    headers: [
      'SKU',
      'Barcode',
      'Product Name',
      'Category',
      'Unit',
      'Available Stock',
      'Reorder Level',
      'Latest Buy Price (KSh)',
      'Weighted Avg Cost (KSh)',
      'Selling Price (KSh)',
      'Total Inventory Value (KSh)',
      'Gross Profit / Unit (KSh)',
      'Margin %',
      'Last Price Change',
      'Last Purchase Date',
      'Supplier',
    ],
    rows,
    totalsRow: [
      'TOTAL',
      '',
      '',
      '',
      '',
      roundQty(totalQty),
      '',
      '',
      '',
      '',
      roundMoney(totalVal).toFixed(2),
      '',
      '',
      '',
      '',
      '',
    ],
  });
}

export function exportAdvancedInventoryExcel(params: {
  filename?: string;
  storeName: string;
  branchName: string;
  industryLabel: string;
  products: Product[];
  costingMap: Map<string, ProductCostingSummary>;
  purchaseHistory: PurchaseHistoryRow[];
  sellingHistory: SellingHistoryRow[];
  stockMovements: StockMovementRow[];
}): void {
  const wb = XLSX.utils.book_new();

  // Sheet 1: Stock Valuation
  const valuationRows = params.products.map((p) => {
    const c = params.costingMap.get(p.id);
    return {
      SKU: p.sku,
      Barcode: p.barcode || '',
      'Product Name': p.brandName,
      Category: p.category,
      Unit: p.unitOfMeasure,
      'Available Stock': c?.availableQty ?? 0,
      'Reorder Level': p.reorderLevel,
      'Latest Buy Price (KSh)': c?.latestBuyingPrice ?? 0,
      'Weighted Avg Cost (KSh)': c?.weightedAvgCost ?? 0,
      'Current Selling Price (KSh)': c?.currentSellingPrice ?? p.defaultSellingPrice,
      'Total Inventory Value (KSh)': c?.totalInventoryValue ?? 0,
      'Gross Profit / Unit (KSh)': c?.potentialGrossProfitPerUnit ?? 0,
      'Margin %': c?.potentialGrossMarginPct ?? 0,
      'Recent Price Change %': c?.recentPriceChangePct ?? '',
      'Last Purchase Date': c?.lastPurchaseDate || '',
      Supplier: c?.lastPurchaseSupplier || '',
    };
  });
  const wsVal = XLSX.utils.json_to_sheet(valuationRows.length ? valuationRows : [{ Note: 'No products found' }]);
  XLSX.utils.book_append_sheet(wb, wsVal, 'Stock Valuation');

  // Sheet 2: Purchase Price History
  const purchaseRows = params.purchaseHistory.map((r) => ({
    'Date & Time': r.timestampDisplay,
    Date: r.dateStr,
    Product: r.productName,
    'Qty Purchased': r.qtyPurchased,
    'Buying Price / Unit (KSh)': r.buyingPrice,
    'Total Purchase Cost (KSh)': r.totalPurchaseCost,
    'New Weighted Avg Cost (KSh)': r.newWeightedAvgCost ?? '',
    Supplier: r.supplier,
    Reference: r.reference,
    Notes: r.notes,
  }));
  const wsPur = XLSX.utils.json_to_sheet(
    purchaseRows.length ? purchaseRows : [{ Note: 'No purchase price history recorded yet' }]
  );
  XLSX.utils.book_append_sheet(wb, wsPur, 'Purchase History');

  // Sheet 3: Selling Price History
  const sellRows = params.sellingHistory.map((r) => ({
    'Date & Time': r.timestampDisplay,
    Product: r.productName,
    'Previous Price (KSh)': r.oldPrice,
    'New Price (KSh)': r.newPrice,
    'Change (KSh)': r.deltaKes,
    'Change %': r.deltaPct ?? '',
    'Updated By': r.updatedBy,
    Reference: r.reference,
    Notes: r.notes,
  }));
  const wsSell = XLSX.utils.json_to_sheet(
    sellRows.length ? sellRows : [{ Note: 'No selling price changes recorded yet' }]
  );
  XLSX.utils.book_append_sheet(wb, wsSell, 'Selling Price History');

  // Sheet 4: Stock Movement
  const movRows = params.stockMovements.map((r) => ({
    'Date & Time': r.timestampDisplay,
    Product: r.productName,
    Type: r.movementType,
    'Qty Change': r.qtyDelta,
    'Unit Cost (KSh)': r.unitCost ?? '',
    'Unit Price (KSh)': r.unitPrice ?? '',
    'Total Value (KSh)': r.totalValue ?? '',
    Reference: r.reference,
    Party: r.party,
    Notes: r.notes,
  }));
  const wsMov = XLSX.utils.json_to_sheet(
    movRows.length ? movRows : [{ Note: 'No stock movements recorded yet' }]
  );
  XLSX.utils.book_append_sheet(wb, wsMov, 'Stock Movement');

  // Sheet 5: Profit Performance
  const profitRows = params.products.map((p) => {
    const c = params.costingMap.get(p.id);
    const rev = c?.salesRevenue ?? 0;
    const gp = c?.realizedGrossProfit ?? 0;
    return {
      Product: p.brandName,
      SKU: p.sku,
      'Units Sold': c?.unitsSold ?? 0,
      'Sales Revenue (KSh)': rev,
      'Historical COGS (KSh)': c?.salesCogs ?? 0,
      'Realized Gross Profit (KSh)': gp,
      'Realized Margin %': rev > 0 ? roundMoney((gp / rev) * 100) : 0,
      'Current WAC (KSh)': c?.weightedAvgCost ?? 0,
      'Potential Profit / Unit (KSh)': c?.potentialGrossProfitPerUnit ?? 0,
    };
  });
  const wsProf = XLSX.utils.json_to_sheet(profitRows.length ? profitRows : [{ Note: 'No sales recorded yet' }]);
  XLSX.utils.book_append_sheet(wb, wsProf, 'Profit Performance');

  const safeSlug = (params.filename || `${params.storeName}-${params.industryLabel}-inventory-${new Date().toISOString().slice(0, 10)}`)
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-');
  const finalName = safeSlug.toLowerCase().endsWith('.xlsx') ? safeSlug : `${safeSlug}.xlsx`;
  XLSX.writeFile(wb, finalName);
}
