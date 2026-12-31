import { daysUntilExpiry, getFefoBatches, parseTimestamp } from './clinical';
import { roundQty } from './quantity';
import type {
  InventoryBatch,
  Product,
  PurchaseOrder,
  RequestedItem,
  Sale,
  StockAdjustment,
} from '../types/pharmacy';

export interface AiCatalogCategorySummary {
  category: string;
  skuCount: number;
  outOfStockCount: number;
  lowStockCount: number;
  stockRetailValueKes: number;
}

export interface AiCatalogProductSummary {
  name: string;
  generic?: string;
  sku: string;
  barcode?: string;
  category: string;
  unit: string;
  stock: number;
  priceKes: number;
  costKes?: number;
  reorder: number;
  status: 'out' | 'low' | 'ok';
  active: boolean;
}

export interface AiInventoryCatalogPayload {
  totalProducts: number;
  activeProducts: number;
  outOfStockCount: number;
  lowStockCount: number;
  truncated: boolean;
  categories: AiCatalogCategorySummary[];
  products: AiCatalogProductSummary[];
}

export interface AiProductActivityDossier {
  productId: string;
  name: string;
  genericName?: string;
  activeIngredient?: string;
  manufacturer?: string;
  sku: string;
  barcode?: string;
  category: string;
  dosageForm: string;
  strength?: string;
  unitOfMeasure: string;
  active: boolean;
  isRxRequired: boolean;
  reorderLevel: number;
  taxCategory: string;
  stockSummary: {
    sellableStock: number;
    nonSellableStock: number;
    batchCount: number;
    currentSellingPriceKes: number;
    avgCostPriceKes: number;
    unitMarginKes: number;
    unitMarginPct: number;
    stockRetailValueKes: number;
    stockCostValueKes: number;
    status: 'out' | 'low' | 'ok';
  };
  batches: Array<{
    batchNumber: string;
    branchName?: string;
    qtyReceived: number;
    qtyRemaining: number;
    costPriceKes: number;
    sellingPriceKes: number;
    expiryDate: string;
    daysLeft: number;
    status: string;
  }>;
  salesActivity: {
    completedTransactions: number;
    totalUnitsSold: number;
    totalRevenueKes: number;
    totalDiscountsKes: number;
    totalCogsKes: number;
    grossProfitKes: number;
    marginPct: number;
    refundedTransactions: number;
    refundedUnits: number;
    firstSoldDate?: string;
    lastSoldDate?: string;
    paymentBreakdown: Record<string, number>;
    recentSales: Array<{
      date: string;
      receiptNumber: string;
      status: string;
      qty: number;
      unitPriceKes: number;
      discountKes: number;
      lineTotalKes: number;
      customerName?: string;
      cashierName: string;
      branchName?: string;
      batchNumber: string;
      paymentMethod: string;
    }>;
  };
  stockAdjustments: {
    count: number;
    netDelta: number;
    recent: Array<{
      date: string;
      qtyDelta: number;
      reason: string;
      batchNumber: string;
      branchName?: string;
      notes?: string;
      performedBy: string;
    }>;
  };
  purchaseOrders: {
    count: number;
    totalQtyOrdered: number;
    totalQtyReceived: number;
    recent: Array<{
      date: string;
      poNumber: string;
      supplierName: string;
      status: string;
      qtyOrdered: number;
      qtyReceived: number;
      unitCostKes: number;
      lineTotalKes: number;
      expectedDate?: string;
    }>;
  };
  customerRequests: Array<{
    itemName: string;
    requestCount: number;
    status: string;
  }>;
}

const MAX_CATALOG_PRODUCTS = 250;
const MAX_MATCHED_PRODUCTS = 5;

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'about', 'what', 'when', 'where', 'which', 'who', 'whom',
  'how', 'why', 'many', 'much', 'more', 'most', 'some', 'any', 'all', 'are', 'was', 'were',
  'has', 'have', 'had', 'does', 'did', 'done', 'can', 'could', 'will', 'would', 'should',
  'this', 'that', 'these', 'those', 'from', 'into', 'over', 'under', 'show', 'tell', 'give',
  'find', 'check', 'list', 'view', 'get', 'see', 'me', 'my', 'our', 'your', 'its', 'his',
  'her', 'their', 'is', 'in', 'on', 'at', 'to', 'of', 'by', 'or', 'as', 'an', 'be', 'it',
  'product', 'products', 'item', 'items', 'stock', 'inventory', 'catalog', 'catalogue',
  'activity', 'history', 'report', 'sales', 'sale', 'sold', 'sell', 'selling', 'bought',
  'buy', 'price', 'cost', 'profit', 'margin', 'margins', 'revenue', 'batch', 'batches',
  'expiry', 'expiring', 'expired', 'reorder', 'restock', 'order', 'orders', 'purchase',
  'adjustment', 'adjustments', 'stocktake', 'summary', 'total', 'left', 'remaining',
  'available', 'today', 'yesterday', 'week', 'month', 'year', 'last', 'past', 'recent',
  'latest', 'compare', 'between', 'versus', 'vs', 'status', 'info', 'information', 'details',
  'detail', 'moved', 'moving', 'fast', 'slow', 'low', 'out', 'going', 'happened', 'doing',
  'store', 'shop', 'branch', 'business', 'customer', 'customers', 'cashier', 'supplier',
  'money', 'kes', 'ksh', 'shillings', 'units', 'unit', 'qty', 'quantity', 'much',
]);

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s./-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value: string): string[] {
  return normalizeText(value)
    .split(' ')
    .map((t) => t.replace(/^[./-]+|[./-]+$/g, ''))
    .filter((t) => t.length >= 2);
}

function isOneEditAway(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1 || a.length < 4 || b.length < 4) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  if (i < a.length || j < b.length) edits += 1;
  return edits <= 1;
}

function formatShortDate(ts: unknown): string {
  const d = parseTimestamp(ts);
  if (!d) return '';
  return d.toISOString().slice(0, 10);
}

function getStockStatus(stock: number, reorderLevel: number): 'out' | 'low' | 'ok' {
  if (stock <= 0) return 'out';
  if (stock <= reorderLevel) return 'low';
  return 'ok';
}

export function buildInventoryCatalogPayload(
  products: Product[],
  batches: InventoryBatch[],
  defaultReorderThreshold = 10
): AiInventoryCatalogPayload {
  const batchesByProduct = new Map<string, InventoryBatch[]>();
  for (const b of batches) {
    const list = batchesByProduct.get(b.productId) || [];
    list.push(b);
    batchesByProduct.set(b.productId, list);
  }

  const categoryMap = new Map<string, AiCatalogCategorySummary>();
  const rows: AiCatalogProductSummary[] = [];
  let activeCount = 0;
  let outOfStockCount = 0;
  let lowStockCount = 0;

  for (const p of products) {
    const isActive = p.active !== false;
    if (isActive) activeCount += 1;

    const pBatches = batchesByProduct.get(p.id) || [];
    const fefoBatches = getFefoBatches(p.id, pBatches);
    const sellableStock = roundQty(
      fefoBatches.reduce((sum, b) => sum + Number(b.qtyRemaining || 0), 0)
    );
    const reorder = Number(p.reorderLevel || defaultReorderThreshold || 10);
    const status = getStockStatus(sellableStock, reorder);
    const primaryBatch = fefoBatches[0] || pBatches[0];
    const priceKes = Number(primaryBatch?.sellingPrice || p.defaultSellingPrice || 0);
    const costKes = Number(primaryBatch?.costPrice || 0);

    if (isActive) {
      if (status === 'out') outOfStockCount += 1;
      else if (status === 'low') lowStockCount += 1;

      const catKey = (p.category || 'Uncategorized').trim() || 'Uncategorized';
      const cat = categoryMap.get(catKey) || {
        category: catKey,
        skuCount: 0,
        outOfStockCount: 0,
        lowStockCount: 0,
        stockRetailValueKes: 0,
      };
      cat.skuCount += 1;
      if (status === 'out') cat.outOfStockCount += 1;
      else if (status === 'low') cat.lowStockCount += 1;
      cat.stockRetailValueKes = Number((cat.stockRetailValueKes + sellableStock * priceKes).toFixed(2));
      categoryMap.set(catKey, cat);
    }

    const genericTrimmed = (p.genericName || '').trim();
    const includeGeneric =
      genericTrimmed.length > 0 &&
      normalizeText(genericTrimmed) !== normalizeText(p.brandName || '');
    const unitParts = [p.strength?.trim(), p.unitOfMeasure?.trim()].filter(Boolean);

    rows.push({
      name: p.brandName,
      ...(includeGeneric ? { generic: genericTrimmed } : {}),
      sku: p.sku || '',
      ...(p.barcode?.trim() ? { barcode: p.barcode.trim() } : {}),
      category: (p.category || 'Uncategorized').trim(),
      unit: unitParts.join(' · ') || 'Unit',
      stock: sellableStock,
      priceKes: Number(priceKes.toFixed(2)),
      ...(costKes > 0 ? { costKes: Number(costKes.toFixed(2)) } : {}),
      reorder,
      status,
      active: isActive,
    });
  }

  // Prioritize active items (out/low first, then alphabetical) so even huge stores keep key SKUs visible
  rows.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    const rank = (s: 'out' | 'low' | 'ok') => (s === 'out' ? 0 : s === 'low' ? 1 : 2);
    const diff = rank(a.status) - rank(b.status);
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name);
  });

  const categories = Array.from(categoryMap.values()).sort(
    (a, b) => b.stockRetailValueKes - a.stockRetailValueKes
  );

  return {
    totalProducts: products.length,
    activeProducts: activeCount,
    outOfStockCount,
    lowStockCount,
    truncated: rows.length > MAX_CATALOG_PRODUCTS,
    categories,
    products: rows.slice(0, MAX_CATALOG_PRODUCTS),
  };
}

function scoreProductMatch(
  product: Product,
  normQuery: string,
  meaningfulTokens: string[]
): number {
  const brand = normalizeText(product.brandName || '');
  const generic = normalizeText(product.genericName || '');
  const ingredient = normalizeText(product.activeIngredient || '');
  const sku = normalizeText(product.sku || '');
  const barcode = normalizeText(product.barcode || '');
  const manufacturer = normalizeText(product.manufacturer || '');
  const strength = normalizeText(product.strength || '');
  const combined = [brand, generic, ingredient, strength, manufacturer].filter(Boolean).join(' ');

  let score = 0;

  // Exact SKU / barcode hit is highest confidence
  if (sku && sku.length >= 2 && normQuery.includes(sku)) score += 120;
  if (barcode && barcode.length >= 4 && normQuery.includes(barcode)) score += 140;

  // Full brand / generic name appears in query
  if (brand && brand.length >= 2 && normQuery.includes(brand)) {
    score += 100 + Math.min(30, brand.length);
  }
  if (generic && generic.length >= 3 && generic !== brand && normQuery.includes(generic)) {
    score += 85 + Math.min(25, generic.length);
  }
  if (ingredient && ingredient.length >= 4 && normQuery.includes(ingredient)) {
    score += 65;
  }

  // Token-level overlap (handles partial names, sizes, and small typos)
  if (meaningfulTokens.length > 0) {
    const brandTokens = tokenize(brand);
    const genericTokens = tokenize(generic);
    const otherTokens = tokenize(`${ingredient} ${strength} ${manufacturer}`);
    const allProductTokens = new Set([...brandTokens, ...genericTokens, ...otherTokens]);
    const allTokenArr = Array.from(allProductTokens);

    let matchedBrandTokens = 0;
    let matchedAnyTokens = 0;
    for (const qTok of meaningfulTokens) {
      if (brandTokens.some((bt) => bt === qTok)) {
        matchedBrandTokens += 1;
        matchedAnyTokens += 1;
        score += 36;
      } else if (genericTokens.some((gt) => gt === qTok)) {
        matchedAnyTokens += 1;
        score += 28;
      } else if (otherTokens.some((ot) => ot === qTok)) {
        matchedAnyTokens += 1;
        score += 16;
      } else if (qTok.length >= 4 && allTokenArr.some((pt) => pt.startsWith(qTok) || qTok.startsWith(pt))) {
        matchedAnyTokens += 1;
        score += 20;
      } else if (qTok.length >= 4 && allTokenArr.some((pt) => isOneEditAway(qTok, pt))) {
        matchedAnyTokens += 1;
        score += 18;
      } else if (qTok.length >= 3 && combined.includes(qTok)) {
        matchedAnyTokens += 1;
        score += 14;
      }
    }

    if (brandTokens.length > 0 && matchedBrandTokens === brandTokens.length) {
      score += 45;
    } else if (matchedAnyTokens >= 2) {
      score += matchedAnyTokens * 12;
    }
  }

  return score;
}

export function buildProductActivityDossier(params: {
  product: Product;
  batches: InventoryBatch[];
  sales: Sale[];
  adjustments: StockAdjustment[];
  purchaseOrders: PurchaseOrder[];
  requestedItems: RequestedItem[];
  defaultReorderThreshold?: number;
}): AiProductActivityDossier {
  const {
    product,
    batches,
    sales,
    adjustments,
    purchaseOrders,
    requestedItems,
    defaultReorderThreshold = 10,
  } = params;

  const productBatches = batches.filter((b) => b.productId === product.id);
  const fefoBatches = getFefoBatches(product.id, productBatches);
  const sellableStock = roundQty(
    fefoBatches.reduce((sum, b) => sum + Number(b.qtyRemaining || 0), 0)
  );
  const totalRemainingAll = roundQty(
    productBatches.reduce((sum, b) => sum + Number(b.qtyRemaining || 0), 0)
  );
  const nonSellableStock = roundQty(Math.max(0, totalRemainingAll - sellableStock));

  let weightedCostNum = 0;
  let weightedCostDen = 0;
  let stockRetailValue = 0;
  for (const b of fefoBatches) {
    const qty = Number(b.qtyRemaining || 0);
    weightedCostNum += qty * Number(b.costPrice || 0);
    weightedCostDen += qty;
    stockRetailValue += qty * Number(b.sellingPrice || 0);
  }
  const latestBatch = fefoBatches[0] || productBatches[0];
  const avgCostPrice =
    weightedCostDen > 0 ? weightedCostNum / weightedCostDen : Number(latestBatch?.costPrice || 0);
  const currentSellingPrice = Number(
    latestBatch?.sellingPrice || product.defaultSellingPrice || 0
  );
  const unitMarginKes = currentSellingPrice - avgCostPrice;
  const unitMarginPct =
    currentSellingPrice > 0 ? (unitMarginKes / currentSellingPrice) * 100 : 0;
  const reorderLevel = Number(product.reorderLevel || defaultReorderThreshold || 10);

  const sortedBatches = [...productBatches]
    .sort((a, b) => (a.expiryDate || '').localeCompare(b.expiryDate || ''))
    .slice(0, 12)
    .map((b) => ({
      batchNumber: b.batchNumber,
      ...(b.branchName ? { branchName: b.branchName } : {}),
      qtyReceived: roundQty(Number(b.qtyReceived || 0)),
      qtyRemaining: roundQty(Number(b.qtyRemaining || 0)),
      costPriceKes: Number(Number(b.costPrice || 0).toFixed(2)),
      sellingPriceKes: Number(Number(b.sellingPrice || 0).toFixed(2)),
      expiryDate: b.expiryDate,
      daysLeft: daysUntilExpiry(b.expiryDate),
      status: b.status,
    }));

  // Sales activity scan (matches by productId, or exact fallback on brandName for legacy records)
  const normBrand = normalizeText(product.brandName || '');
  let completedTransactions = 0;
  let totalUnitsSold = 0;
  let totalRevenue = 0;
  let totalDiscounts = 0;
  let totalCogs = 0;
  let refundedTransactions = 0;
  let refundedUnits = 0;
  let firstSoldMs: number | null = null;
  let lastSoldMs: number | null = null;
  const paymentBreakdown: Record<string, number> = {};
  const saleEvents: Array<{
    sortMs: number;
    date: string;
    receiptNumber: string;
    status: string;
    qty: number;
    unitPriceKes: number;
    discountKes: number;
    lineTotalKes: number;
    customerName?: string;
    cashierName: string;
    branchName?: string;
    batchNumber: string;
    paymentMethod: string;
  }> = [];

  for (const s of sales) {
    const matchingItems = (s.items || []).filter(
      (it) =>
        it.productId === product.id ||
        (!it.productId && normBrand && normalizeText(it.name || '') === normBrand)
    );
    if (matchingItems.length === 0) continue;

    const dt = parseTimestamp(s.createdAt);
    const sortMs = dt ? dt.getTime() : 0;
    const dateStr = dt ? dt.toISOString().slice(0, 16).replace('T', ' ') : '';
    const primaryMethod =
      (s.payments || []).map((p) => p.method).join('+') || 'unknown';
    const isRefunded = s.status === 'refunded';

    if (isRefunded) {
      refundedTransactions += 1;
    } else {
      completedTransactions += 1;
      if (sortMs > 0) {
        if (firstSoldMs === null || sortMs < firstSoldMs) firstSoldMs = sortMs;
        if (lastSoldMs === null || sortMs > lastSoldMs) lastSoldMs = sortMs;
      }
    }

    for (const item of matchingItems) {
      const qty = Number(item.qty || 0);
      const lineTotal = Number(item.lineTotal || 0);
      const discount = Number(item.discount || 0);
      const lineCogs = Number(item.costPrice || 0) * qty;

      if (isRefunded) {
        refundedUnits += qty;
      } else {
        totalUnitsSold += qty;
        totalRevenue += lineTotal;
        totalDiscounts += discount;
        totalCogs += lineCogs;
        paymentBreakdown[primaryMethod] = Number(
          ((paymentBreakdown[primaryMethod] || 0) + lineTotal).toFixed(2)
        );
      }

      saleEvents.push({
        sortMs,
        date: dateStr,
        receiptNumber: s.receiptNumber,
        status: s.status,
        qty: roundQty(qty),
        unitPriceKes: Number(Number(item.unitPrice || 0).toFixed(2)),
        discountKes: Number(discount.toFixed(2)),
        lineTotalKes: Number(lineTotal.toFixed(2)),
        ...(s.patientName ? { customerName: s.patientName } : {}),
        cashierName: s.cashierName || 'Staff',
        ...(s.branchName ? { branchName: s.branchName } : {}),
        batchNumber: item.batchNumber || '',
        paymentMethod: primaryMethod,
      });
    }
  }

  saleEvents.sort((a, b) => b.sortMs - a.sortMs);
  const grossProfit = totalRevenue - totalCogs;
  const marginPct = totalRevenue > 0 ? (grossProfit / totalRevenue) * 100 : 0;

  // Stock adjustments & stocktakes
  const productAdjustments = adjustments
    .filter((a) => a.productId === product.id || (!a.productId && normBrand && normalizeText(a.productName || '') === normBrand))
    .map((a) => ({
      adj: a,
      sortMs: parseTimestamp(a.createdAt)?.getTime() || 0,
    }))
    .sort((a, b) => b.sortMs - a.sortMs);

  const netAdjDelta = roundQty(
    productAdjustments.reduce((sum, x) => sum + Number(x.adj.qtyDelta || 0), 0)
  );

  // Purchase orders
  const poEvents: Array<{
    sortMs: number;
    date: string;
    poNumber: string;
    supplierName: string;
    status: string;
    qtyOrdered: number;
    qtyReceived: number;
    unitCostKes: number;
    lineTotalKes: number;
    expectedDate?: string;
  }> = [];
  let totalQtyOrdered = 0;
  let totalQtyReceived = 0;
  let poCount = 0;

  for (const po of purchaseOrders) {
    const matchedItems = (po.items || []).filter(
      (it) =>
        it.productId === product.id ||
        (!it.productId && normBrand && normalizeText(it.productName || '') === normBrand)
    );
    if (matchedItems.length === 0) continue;
    poCount += 1;
    const sortMs = parseTimestamp(po.createdAt)?.getTime() || 0;
    const dateStr = formatShortDate(po.createdAt);
    for (const it of matchedItems) {
      const qOrd = Number(it.qtyOrdered || 0);
      const qRec = Number(it.qtyReceived || 0);
      totalQtyOrdered += qOrd;
      totalQtyReceived += qRec;
      poEvents.push({
        sortMs,
        date: dateStr,
        poNumber: po.poNumber,
        supplierName: po.supplierName,
        status: po.status,
        qtyOrdered: roundQty(qOrd),
        qtyReceived: roundQty(qRec),
        unitCostKes: Number(Number(it.unitCost || 0).toFixed(2)),
        lineTotalKes: Number(Number(it.lineTotal || 0).toFixed(2)),
        ...(po.expectedDate ? { expectedDate: po.expectedDate } : {}),
      });
    }
  }
  poEvents.sort((a, b) => b.sortMs - a.sortMs);

  // Customer unavailable item requests matching this product name
  const matchingRequests = requestedItems
    .filter((r) => {
      const reqNorm = normalizeText(r.itemName || '');
      return (
        reqNorm &&
        normBrand &&
        (reqNorm.includes(normBrand) || normBrand.includes(reqNorm))
      );
    })
    .slice(0, 5)
    .map((r) => ({
      itemName: r.itemName,
      requestCount: Number(r.requestCount || 1),
      status: r.status,
    }));

  return {
    productId: product.id,
    name: product.brandName,
    ...(product.genericName ? { genericName: product.genericName } : {}),
    ...(product.activeIngredient ? { activeIngredient: product.activeIngredient } : {}),
    ...(product.manufacturer ? { manufacturer: product.manufacturer } : {}),
    sku: product.sku || '',
    ...(product.barcode ? { barcode: product.barcode } : {}),
    category: product.category || 'Uncategorized',
    dosageForm: product.dosageForm || '',
    ...(product.strength ? { strength: product.strength } : {}),
    unitOfMeasure: product.unitOfMeasure || 'Unit',
    active: product.active !== false,
    isRxRequired: Boolean(product.isRxRequired),
    reorderLevel,
    taxCategory: product.taxCategory,
    stockSummary: {
      sellableStock,
      nonSellableStock,
      batchCount: productBatches.length,
      currentSellingPriceKes: Number(currentSellingPrice.toFixed(2)),
      avgCostPriceKes: Number(avgCostPrice.toFixed(2)),
      unitMarginKes: Number(unitMarginKes.toFixed(2)),
      unitMarginPct: Number(unitMarginPct.toFixed(1)),
      stockRetailValueKes: Number(stockRetailValue.toFixed(2)),
      stockCostValueKes: Number(weightedCostNum.toFixed(2)),
      status: getStockStatus(sellableStock, reorderLevel),
    },
    batches: sortedBatches,
    salesActivity: {
      completedTransactions,
      totalUnitsSold: roundQty(totalUnitsSold),
      totalRevenueKes: Number(totalRevenue.toFixed(2)),
      totalDiscountsKes: Number(totalDiscounts.toFixed(2)),
      totalCogsKes: Number(totalCogs.toFixed(2)),
      grossProfitKes: Number(grossProfit.toFixed(2)),
      marginPct: Number(marginPct.toFixed(1)),
      refundedTransactions,
      refundedUnits: roundQty(refundedUnits),
      ...(firstSoldMs ? { firstSoldDate: new Date(firstSoldMs).toISOString().slice(0, 10) } : {}),
      ...(lastSoldMs ? { lastSoldDate: new Date(lastSoldMs).toISOString().slice(0, 10) } : {}),
      paymentBreakdown,
      recentSales: saleEvents.slice(0, 15).map(({ sortMs: _ignored, ...rest }) => rest),
    },
    stockAdjustments: {
      count: productAdjustments.length,
      netDelta: netAdjDelta,
      recent: productAdjustments.slice(0, 15).map(({ adj }) => ({
        date: formatShortDate(adj.createdAt),
        qtyDelta: roundQty(Number(adj.qtyDelta || 0)),
        reason: adj.reason,
        batchNumber: adj.batchNumber,
        ...(adj.branchName ? { branchName: adj.branchName } : {}),
        ...(adj.notes ? { notes: adj.notes.slice(0, 140) } : {}),
        performedBy: adj.performedByName || 'Staff',
      })),
    },
    purchaseOrders: {
      count: poCount,
      totalQtyOrdered: roundQty(totalQtyOrdered),
      totalQtyReceived: roundQty(totalQtyReceived),
      recent: poEvents.slice(0, 10).map(({ sortMs: _ignored, ...rest }) => rest),
    },
    customerRequests: matchingRequests,
  };
}

export function findMatchedProductsActivity(params: {
  question: string;
  history?: Array<{ role: string; text: string }>;
  products: Product[];
  batches: InventoryBatch[];
  sales: Sale[];
  adjustments: StockAdjustment[];
  purchaseOrders: PurchaseOrder[];
  requestedItems: RequestedItem[];
  defaultReorderThreshold?: number;
}): AiProductActivityDossier[] {
  const {
    question,
    history = [],
    products,
    batches,
    sales,
    adjustments,
    purchaseOrders,
    requestedItems,
    defaultReorderThreshold = 10,
  } = params;

  const findForText = (text: string): Product[] => {
    const normQuery = normalizeText(text);
    if (!normQuery) return [];
    const tokens = tokenize(text).filter((t) => !STOP_WORDS.has(t));
    const scored = products
      .map((p) => ({ product: p, score: scoreProductMatch(p, normQuery, tokens) }))
      .filter((x) => x.score >= 32)
      .sort((a, b) => b.score - a.score);
    return scored.slice(0, MAX_MATCHED_PRODUCTS).map((x) => x.product);
  };

  let matched = findForText(question);

  // Follow-up support: if the user asks "what about its stock adjustments?" without repeating the name,
  // check the last 2 user turns for the product being discussed.
  if (matched.length === 0 && history.length > 0) {
    const recentUserText = history
      .filter((h) => h.role === 'user')
      .slice(-2)
      .map((h) => h.text)
      .join(' ');
    if (recentUserText.trim()) {
      matched = findForText(recentUserText);
    }
  }

  return matched.map((product) =>
    buildProductActivityDossier({
      product,
      batches,
      sales,
      adjustments,
      purchaseOrders,
      requestedItems,
      defaultReorderThreshold,
    })
  );
}
