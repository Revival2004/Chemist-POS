import {
  deleteDoc,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  daysUntilExpiry,
  formatKES,
  generateDocId,
  getFefoBatches,
  logAuditEvent,
  MAIN_BRANCH_ID,
  parseTimestamp,
  sanitizeString,
} from './clinical';
import { db } from './firebase';
import { roundQty } from './quantity';
import { scopedDoc } from './tenantScope';
import type {
  AdjustmentReason,
  Branch,
  CartItem,
  Expense,
  ExpenseCategory,
  HeldCart,
  InventoryBatch,
  Patient,
  PoStatus,
  Product,
  PurchaseOrder,
  RequestedItem,
  RequestedItemStatus,
  RequestedItemUrgency,
  Sale,
  Shift,
  StaffMember,
  StockAdjustment,
  StoreSettings,
  Supplier,
  TaxCategory,
} from '../types/pharmacy';
import type { SystemNavTarget } from './systemGuideKnowledge';

export type AiActionType =
  | 'add_product'
  | 'update_product'
  | 'delete_product'
  | 'archive_product'
  | 'receive_stock'
  | 'adjust_stock'
  | 'add_requested_item'
  | 'update_requested_item'
  | 'delete_requested_item'
  | 'add_customer'
  | 'update_customer'
  | 'delete_customer'
  | 'record_credit_payment'
  | 'add_expense'
  | 'delete_expense'
  | 'add_supplier'
  | 'delete_supplier'
  | 'create_purchase_order'
  | 'update_po_status'
  | 'hold_cart'
  | 'clear_cart'
  | 'toggle_theme'
  | 'open_shift'
  | 'update_store_setting';

export interface AiActionPayload {
  type: AiActionType;
  summary: string;
  params: Record<string, unknown>;
}

export interface AiActionExecutionResult {
  ok: boolean;
  message: string;
  entityId?: string;
  navTarget?: SystemNavTarget;
  navLabel?: string;
  blocked?: boolean;
}

export interface AiProductReportRequest {
  productId?: string;
  name?: string;
}

export interface AiProductReportActivityRow {
  timestampIso: string;
  timestampDisplay: string;
  sortMs: number;
  type: 'Sale' | 'Refund' | 'Batch In' | 'Adjustment' | 'Purchase Order' | 'Request';
  reference: string;
  qtyDelta: number | null;
  qtyLabel: string;
  unitAmountKes: number | null;
  totalAmountKes: number | null;
  party: string;
  status: string;
  notes: string;
}

export interface AiProductReportBatchRow {
  batchNumber: string;
  branchName: string;
  expiryDate: string;
  daysLeft: number;
  qtyReceived: number;
  qtyRemaining: number;
  costPriceKes: number;
  sellingPriceKes: number;
  status: string;
}

export interface AiStructuredProductReport {
  productId: string;
  name: string;
  genericName: string;
  sku: string;
  barcode: string;
  category: string;
  unitOfMeasure: string;
  active: boolean;
  sellableStock: number;
  nonSellableStock: number;
  sellingPriceKes: number;
  avgCostKes: number;
  unitMarginKes: number;
  unitMarginPct: number;
  stockRetailValueKes: number;
  stockCostValueKes: number;
  totalUnitsSold: number;
  totalRevenueKes: number;
  totalGrossProfitKes: number;
  refundedCount: number;
  refundedUnits: number;
  generatedAtDisplay: string;
  batches: AiProductReportBatchRow[];
  activity: AiProductReportActivityRow[];
}

export interface AiActionContextPayload {
  suppliers: Array<{ id: string; name: string; phone: string }>;
  customers: Array<{ id: string; name: string; phone: string; creditBalanceKes: number }>;
  requestedItems: Array<{ id: string; itemName: string; qtyRequested: number; status: string; urgency: string }>;
  recentExpenses: Array<{ id: string; title: string; amount: number; category: string; dateStr: string }>;
  openPurchaseOrders: Array<{ id: string; poNumber: string; supplierName: string; status: string; totalCost: number }>;
  branches: Array<{ id: string; name: string }>;
  activeProductMatches?: Array<{ id: string; name: string; sku: string; priceKes: number; stock: number; active: boolean }>;
}

export const SAFE_STORE_SETTING_KEYS = new Set([
  'pharmacyName',
  'phone',
  'address',
  'receiptFooter',
  'lowStockDefaultThreshold',
  'expiryAlertDays',
  'dailyRevenueGoal',
  'autoPrintMpesaReceipt',
  'businessDayEndTime',
]);

export const DESTRUCTIVE_OR_SENSITIVE_ACTIONS = new Set<AiActionType>([
  'delete_product',
  'delete_requested_item',
  'delete_customer',
  'delete_expense',
  'delete_supplier',
  'record_credit_payment',
  'clear_cart',
]);

const ACTION_INTENT_RE =
  /\b(add|create|new|register|save|insert|record|log|edit|update|change|rename|set|adjust|write ?off|damage|damaged|recount|restock|receive|delete|remove|archive|deactivate|drop|clear|hold|park|mark|ordered|stocked|notified|cancel|purchase order|\bpo\b|expense|spent|paid|repay|repayment|supplier|customer|patient|request|requested|unavailable|dark mode|light mode|theme|open shift|shift|report|table|timeline)\b/i;

const REPORT_INTENT_RE =
  /\b(report|table|tabled|tabular|ledger|statement|timeline|audit|history|activity|breakdown|timestamp|timestamps|export|csv|print)\b/i;

export function isActionIntentQuery(question: string): boolean {
  return ACTION_INTENT_RE.test(question.trim());
}

export function isProductReportIntentQuery(question: string): boolean {
  return REPORT_INTENT_RE.test(question.trim());
}

export function actionRequiresConfirmation(action: AiActionPayload): boolean {
  if (DESTRUCTIVE_OR_SENSITIVE_ACTIONS.has(action.type)) return true;
  if (action.type === 'update_po_status' && String(action.params.status || '').toLowerCase() === 'cancelled') {
    return true;
  }
  return false;
}

export function getActionButtonLabel(action: AiActionPayload): string {
  switch (action.type) {
    case 'delete_product':
      return 'Delete Product';
    case 'archive_product':
      return 'Archive Product';
    case 'delete_requested_item':
      return 'Delete Request';
    case 'delete_customer':
      return 'Delete Customer';
    case 'delete_expense':
      return 'Delete Expense';
    case 'delete_supplier':
      return 'Delete Supplier';
    case 'record_credit_payment':
      return 'Confirm Payment';
    case 'clear_cart':
      return 'Clear Cart';
    case 'update_po_status':
      return action.params.status === 'cancelled' ? 'Cancel PO' : 'Update PO';
    default:
      return 'Run Action';
  }
}

function normalizeStr(v: string): string {
  return v
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s./-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildAiActionContext(params: {
  question: string;
  products: Product[];
  batches: InventoryBatch[];
  patients: Patient[];
  suppliers: Supplier[];
  requestedItems: RequestedItem[];
  expenses: Expense[];
  purchaseOrders: PurchaseOrder[];
  branches: Branch[];
}): AiActionContextPayload | undefined {
  if (!isActionIntentQuery(params.question)) return undefined;
  const qNorm = normalizeStr(params.question);
  const qTokens = qNorm.split(' ').filter((t) => t.length >= 2);

  const matchedProducts = params.products
    .map((p) => {
      const brand = normalizeStr(p.brandName || '');
      const sku = normalizeStr(p.sku || '');
      let score = 0;
      if (brand && brand.length >= 3 && qNorm.includes(brand)) score += 100;
      if (sku && sku.length >= 3 && qNorm.includes(sku)) score += 120;
      for (const tok of qTokens) {
        if (brand.includes(tok)) score += 20;
      }
      const stock = roundQty(
        getFefoBatches(p.id, params.batches).reduce((s, b) => s + Number(b.qtyRemaining || 0), 0)
      );
      return {
        score,
        item: {
          id: p.id,
          name: p.brandName,
          sku: p.sku || '',
          priceKes: Number(p.defaultSellingPrice || 0),
          stock,
          active: p.active !== false,
        },
      };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)
    .map((x) => x.item);

  return {
    suppliers: params.suppliers.filter((s) => s.active !== false).slice(0, 20).map((s) => ({
      id: s.id,
      name: s.name,
      phone: s.phone,
    })),
    customers: params.patients.slice(0, 20).map((c) => ({
      id: c.id,
      name: c.fullName,
      phone: c.phone,
      creditBalanceKes: Number((c.creditBalance || 0).toFixed(2)),
    })),
    requestedItems: params.requestedItems.slice(0, 20).map((r) => ({
      id: r.id,
      itemName: r.itemName,
      qtyRequested: Number(r.qtyRequested || 1),
      status: r.status,
      urgency: r.urgency,
    })),
    recentExpenses: params.expenses.slice(0, 12).map((e) => ({
      id: e.id,
      title: e.title,
      amount: Number(e.amount || 0),
      category: e.category,
      dateStr: e.dateStr,
    })),
    openPurchaseOrders: params.purchaseOrders
      .filter((po) => po.status !== 'cancelled')
      .slice(0, 12)
      .map((po) => ({
        id: po.id,
        poNumber: po.poNumber,
        supplierName: po.supplierName,
        status: po.status,
        totalCost: Number(po.totalCost || 0),
      })),
    branches: params.branches.slice(0, 10).map((b) => ({ id: b.id, name: b.name })),
    ...(matchedProducts.length > 0 ? { activeProductMatches: matchedProducts } : {}),
  };
}

function formatFullTimestamp(raw: unknown): { iso: string; display: string; sortMs: number } {
  const date = parseTimestamp(raw);
  if (!date) {
    return { iso: '', display: 'Unknown time', sortMs: 0 };
  }
  const display = date.toLocaleString('en-KE', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return { iso: date.toISOString(), display, sortMs: date.getTime() };
}

function findProductByIdOrName(products: Product[], idOrName?: string, nameFallback?: string): Product | undefined {
  const targetId = String(idOrName || '').trim();
  if (targetId) {
    const exactId = products.find((p) => p.id === targetId);
    if (exactId) return exactId;
  }
  const targetNorm = normalizeStr(nameFallback || targetId);
  if (!targetNorm) return undefined;
  return (
    products.find(
      (p) =>
        normalizeStr(p.brandName || '') === targetNorm ||
        normalizeStr(p.sku || '') === targetNorm ||
        normalizeStr(p.barcode || '') === targetNorm
    ) ||
    products.find(
      (p) =>
        normalizeStr(p.brandName || '').includes(targetNorm) ||
        normalizeStr(p.genericName || '').includes(targetNorm)
    )
  );
}

/**
 * Generates an authoritative, completely accurate tabled product report directly
 * from live workspace records with clear date & time timestamps.
 */
export function buildProductReportData(
  product: Product,
  data: {
    batches: InventoryBatch[];
    sales: Sale[];
    adjustments: StockAdjustment[];
    purchaseOrders: PurchaseOrder[];
    requestedItems: RequestedItem[];
  }
): AiStructuredProductReport {
  const prodBatches = data.batches.filter((b) => b.productId === product.id);
  const fefo = getFefoBatches(product.id, prodBatches);
  const sellableStock = roundQty(fefo.reduce((s, b) => s + Number(b.qtyRemaining || 0), 0));
  const totalStock = roundQty(prodBatches.reduce((s, b) => s + Number(b.qtyRemaining || 0), 0));
  const nonSellableStock = roundQty(Math.max(0, totalStock - sellableStock));

  const costBasisDenom = prodBatches.reduce((s, b) => s + Math.max(0, Number(b.qtyRemaining || 0)), 0);
  const avgCostKes =
    costBasisDenom > 0
      ? prodBatches.reduce(
          (s, b) => s + Math.max(0, Number(b.qtyRemaining || 0)) * Number(b.costPrice || 0),
          0
        ) / costBasisDenom
      : prodBatches.length > 0
      ? prodBatches.reduce((s, b) => s + Number(b.costPrice || 0), 0) / prodBatches.length
      : 0;
  const sellingPriceKes = Number(fefo[0]?.sellingPrice || product.defaultSellingPrice || 0);
  const unitMarginKes = sellingPriceKes - avgCostKes;
  const unitMarginPct = sellingPriceKes > 0 ? (unitMarginKes / sellingPriceKes) * 100 : 0;

  const batchRows: AiProductReportBatchRow[] = prodBatches
    .map((b) => ({
      batchNumber: b.batchNumber,
      branchName: b.branchName || 'Main Branch',
      expiryDate: b.expiryDate,
      daysLeft: daysUntilExpiry(b.expiryDate),
      qtyReceived: Number(b.qtyReceived || 0),
      qtyRemaining: roundQty(Number(b.qtyRemaining || 0)),
      costPriceKes: Number(b.costPrice || 0),
      sellingPriceKes: Number(b.sellingPrice || 0),
      status: b.status,
    }))
    .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));

  const activity: AiProductReportActivityRow[] = [];
  let totalUnitsSold = 0;
  let totalRevenueKes = 0;
  let totalCogsKes = 0;
  let refundedCount = 0;
  let refundedUnits = 0;

  for (const sale of data.sales) {
    const ts = formatFullTimestamp(sale.createdAt);
    const matchingLines = (sale.items || []).filter((it) => it.productId === product.id);
    for (const line of matchingLines) {
      const qty = Number(line.qty || 0);
      const isRefund = sale.status === 'refunded';
      if (isRefund) {
        refundedCount += 1;
        refundedUnits = roundQty(refundedUnits + qty);
      } else {
        totalUnitsSold = roundQty(totalUnitsSold + qty);
        totalRevenueKes += Number(line.lineTotal || 0);
        totalCogsKes += Number(line.costPrice || 0) * qty;
      }
      const methods = (sale.payments || []).map((p) => p.method.toUpperCase()).join('+');
      activity.push({
        timestampIso: ts.iso,
        timestampDisplay: ts.display,
        sortMs: ts.sortMs,
        type: isRefund ? 'Refund' : 'Sale',
        reference: sale.receiptNumber || sale.id.slice(0, 8),
        qtyDelta: isRefund ? qty : -qty,
        qtyLabel: isRefund ? `+${qty}` : `-${qty}`,
        unitAmountKes: Number(line.unitPrice || 0),
        totalAmountKes: Number(line.lineTotal || 0),
        party: sale.patientName || sale.cashierName || 'Walk-in',
        status: `${sale.status}${methods ? ` · ${methods}` : ''}`,
        notes: line.batchNumber ? `Batch ${line.batchNumber}` : '',
      });
    }
  }

  for (const batch of prodBatches) {
    const ts = formatFullTimestamp(batch.receivedAt || batch.updatedAt);
    activity.push({
      timestampIso: ts.iso,
      timestampDisplay: ts.display,
      sortMs: ts.sortMs,
      type: 'Batch In',
      reference: batch.batchNumber,
      qtyDelta: Number(batch.qtyReceived || 0),
      qtyLabel: `+${Number(batch.qtyReceived || 0)}`,
      unitAmountKes: Number(batch.costPrice || 0),
      totalAmountKes: Number((Number(batch.qtyReceived || 0) * Number(batch.costPrice || 0)).toFixed(2)),
      party: batch.branchName || 'Main Branch',
      status: `${batch.status} · Exp ${batch.expiryDate}`,
      notes: `${batch.qtyRemaining} left @ ${formatKES(batch.sellingPrice)}`,
    });
  }

  for (const adj of data.adjustments) {
    if (adj.productId !== product.id) continue;
    const ts = formatFullTimestamp(adj.createdAt);
    const delta = Number(adj.qtyDelta || 0);
    activity.push({
      timestampIso: ts.iso,
      timestampDisplay: ts.display,
      sortMs: ts.sortMs,
      type: 'Adjustment',
      reference: adj.batchNumber || adj.id.slice(0, 8),
      qtyDelta: delta,
      qtyLabel: delta >= 0 ? `+${delta}` : `${delta}`,
      unitAmountKes: null,
      totalAmountKes: null,
      party: adj.performedByName || 'Staff',
      status: adj.reason.replace(/_/g, ' '),
      notes: adj.notes || '',
    });
  }

  for (const po of data.purchaseOrders) {
    const ts = formatFullTimestamp(po.receivedAt || po.createdAt);
    for (const item of po.items || []) {
      if (item.productId !== product.id) continue;
      activity.push({
        timestampIso: ts.iso,
        timestampDisplay: ts.display,
        sortMs: ts.sortMs,
        type: 'Purchase Order',
        reference: po.poNumber,
        qtyDelta: Number(item.qtyReceived || item.qtyOrdered || 0),
        qtyLabel: `${item.qtyReceived ?? 0}/${item.qtyOrdered}`,
        unitAmountKes: Number(item.unitCost || 0),
        totalAmountKes: Number(item.lineTotal || 0),
        party: po.supplierName || 'Supplier',
        status: po.status.replace(/_/g, ' '),
        notes: po.expectedDate ? `Expected ${po.expectedDate}` : '',
      });
    }
  }

  const brandLower = (product.brandName || '').toLowerCase();
  const genericLower = (product.genericName || '').toLowerCase();
  for (const req of data.requestedItems) {
    const itemLower = (req.itemName || '').toLowerCase();
    const matches =
      (brandLower.length >= 3 && (itemLower.includes(brandLower) || brandLower.includes(itemLower))) ||
      (genericLower.length >= 4 && itemLower.includes(genericLower));
    if (!matches) continue;
    const ts = formatFullTimestamp(req.createdAt || req.updatedAt);
    activity.push({
      timestampIso: ts.iso,
      timestampDisplay: ts.display,
      sortMs: ts.sortMs,
      type: 'Request',
      reference: `${req.requestCount}x req`,
      qtyDelta: Number(req.qtyRequested || 1),
      qtyLabel: `${req.qtyRequested}`,
      unitAmountKes: null,
      totalAmountKes: null,
      party: req.customerName || req.createdByName || 'Customer',
      status: `${req.status} · ${req.urgency}`,
      notes: req.notes || '',
    });
  }

  activity.sort((a, b) => b.sortMs - a.sortMs);

  return {
    productId: product.id,
    name: product.brandName,
    genericName: product.genericName || '',
    sku: product.sku || '',
    barcode: product.barcode || '',
    category: product.category || '',
    unitOfMeasure: product.unitOfMeasure || 'unit',
    active: product.active !== false,
    sellableStock,
    nonSellableStock,
    sellingPriceKes: Number(sellingPriceKes.toFixed(2)),
    avgCostKes: Number(avgCostKes.toFixed(2)),
    unitMarginKes: Number(unitMarginKes.toFixed(2)),
    unitMarginPct: Number(unitMarginPct.toFixed(1)),
    stockRetailValueKes: Number((sellableStock * sellingPriceKes).toFixed(2)),
    stockCostValueKes: Number((sellableStock * avgCostKes).toFixed(2)),
    totalUnitsSold,
    totalRevenueKes: Number(totalRevenueKes.toFixed(2)),
    totalGrossProfitKes: Number((totalRevenueKes - totalCogsKes).toFixed(2)),
    refundedCount,
    refundedUnits,
    generatedAtDisplay: new Date().toLocaleString('en-KE', {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }),
    batches: batchRows,
    activity,
  };
}

function csvCell(value: unknown): string {
  const s = String(value ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportProductReportCsv(report: AiStructuredProductReport): void {
  const lines: string[] = [
    ['Product Report', report.name, 'SKU', report.sku, 'Generated', report.generatedAtDisplay].map(csvCell).join(','),
    ['Sellable Stock', report.sellableStock, 'Selling Price (KSh)', report.sellingPriceKes, 'Avg Cost (KSh)', report.avgCostKes, 'Unit Margin (%)', report.unitMarginPct].map(csvCell).join(','),
    ['Total Units Sold', report.totalUnitsSold, 'Total Revenue (KSh)', report.totalRevenueKes, 'Gross Profit (KSh)', report.totalGrossProfitKes, 'Refunds', report.refundedCount].map(csvCell).join(','),
    '',
    ['Date & Time', 'Activity Type', 'Reference', 'Qty', 'Unit Amount (KSh)', 'Total (KSh)', 'Party / Branch', 'Status', 'Notes'].map(csvCell).join(','),
    ...report.activity.map((r) =>
      [
        r.timestampDisplay,
        r.type,
        r.reference,
        r.qtyLabel,
        r.unitAmountKes ?? '',
        r.totalAmountKes ?? '',
        r.party,
        r.status,
        r.notes,
      ]
        .map(csvCell)
        .join(',')
    ),
  ];
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeName = report.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'product';
  a.href = url;
  a.download = `${safeName}-activity-report.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeHtmlSafe(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function printProductReport(report: AiStructuredProductReport, storeName: string): void {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  const rowsHtml = report.activity
    .map(
      (r) => `<tr>
        <td>${escapeHtmlSafe(r.timestampDisplay)}</td>
        <td>${escapeHtmlSafe(r.type)}</td>
        <td>${escapeHtmlSafe(r.reference)}</td>
        <td style="text-align:right;font-weight:600">${escapeHtmlSafe(r.qtyLabel)}</td>
        <td style="text-align:right">${r.unitAmountKes != null ? escapeHtmlSafe(formatKES(r.unitAmountKes)) : '—'}</td>
        <td style="text-align:right">${r.totalAmountKes != null ? escapeHtmlSafe(formatKES(r.totalAmountKes)) : '—'}</td>
        <td>${escapeHtmlSafe(r.party)}</td>
        <td>${escapeHtmlSafe(r.status)}</td>
        <td>${escapeHtmlSafe(r.notes)}</td>
      </tr>`
    )
    .join('');

  const batchHtml = report.batches
    .map(
      (b) => `<tr>
        <td>${escapeHtmlSafe(b.batchNumber)}</td>
        <td>${escapeHtmlSafe(b.branchName)}</td>
        <td>${escapeHtmlSafe(b.expiryDate)}</td>
        <td style="text-align:right">${b.daysLeft}d</td>
        <td style="text-align:right">${b.qtyReceived}</td>
        <td style="text-align:right">${b.qtyRemaining}</td>
        <td style="text-align:right">${escapeHtmlSafe(formatKES(b.costPriceKes))}</td>
        <td style="text-align:right">${escapeHtmlSafe(formatKES(b.sellingPriceKes))}</td>
        <td>${escapeHtmlSafe(b.status)}</td>
      </tr>`
    )
    .join('');

  const doc = iframe.contentWindow?.document;
  if (!doc) {
    document.body.removeChild(iframe);
    return;
  }
  doc.open();
  doc.write(`<!doctype html><html><head><title>${escapeHtmlSafe(report.name)} Report</title>
  <style>
    body{font-family:system-ui,-apple-system,sans-serif;color:#0f172a;padding:24px;font-size:11px}
    h1{font-size:18px;margin:0 0 4px} .sub{color:#475569;margin-bottom:14px}
    .grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:16px}
    .card{border:1px solid #cbd5e1;border-radius:8px;padding:8px}
    .lbl{font-size:10px;color:#64748b;text-transform:uppercase} .val{font-size:14px;font-weight:700;margin-top:2px}
    table{width:100%;border-collapse:collapse;margin-bottom:18px}
    th,td{border:1px solid #cbd5e1;padding:5px 6px;text-align:left;vertical-align:top}
    th{background:#f1f5f9;font-size:10px;text-transform:uppercase}
  </style></head><body>
    <h1>${escapeHtmlSafe(storeName)} — Product Activity Report</h1>
    <div class="sub"><strong>${escapeHtmlSafe(report.name)}</strong> (${escapeHtmlSafe(report.sku || 'No SKU')}) · Generated ${escapeHtmlSafe(report.generatedAtDisplay)}</div>
    <div class="grid">
      <div class="card"><div class="lbl">Sellable Stock</div><div class="val">${report.sellableStock} ${escapeHtmlSafe(report.unitOfMeasure)}</div></div>
      <div class="card"><div class="lbl">Selling Price</div><div class="val">${escapeHtmlSafe(formatKES(report.sellingPriceKes))}</div></div>
      <div class="card"><div class="lbl">Units Sold / Revenue</div><div class="val">${report.totalUnitsSold} · ${escapeHtmlSafe(formatKES(report.totalRevenueKes))}</div></div>
      <div class="card"><div class="lbl">Gross Profit / Margin</div><div class="val">${escapeHtmlSafe(formatKES(report.totalGrossProfitKes))} (${report.unitMarginPct}%)</div></div>
    </div>
    <h3>Timestamped Activity Ledger (${report.activity.length} events)</h3>
    <table><thead><tr><th>Date &amp; Time</th><th>Type</th><th>Ref</th><th>Qty</th><th>Unit</th><th>Total</th><th>Party / Branch</th><th>Status</th><th>Notes</th></tr></thead>
    <tbody>${rowsHtml || '<tr><td colspan="9">No recorded activity yet.</td></tr>'}</tbody></table>
    <h3>Batches &amp; Expiry (${report.batches.length})</h3>
    <table><thead><tr><th>Batch #</th><th>Branch</th><th>Expiry</th><th>Days Left</th><th>Received</th><th>Remaining</th><th>Cost</th><th>Selling</th><th>Status</th></tr></thead>
    <tbody>${batchHtml || '<tr><td colspan="9">No batches recorded.</td></tr>'}</tbody></table>
  </body></html>`);
  doc.close();
  iframe.contentWindow?.focus();
  setTimeout(() => {
    iframe.contentWindow?.print();
    setTimeout(() => {
      if (iframe.parentNode) document.body.removeChild(iframe);
    }, 1500);
  }, 250);
}

export interface ExecuteAiActionRuntimeContext {
  staff: StaffMember;
  settings: StoreSettings;
  activeBranchId: string;
  activeBranchName: string;
  isOffline: boolean;
  products: Product[];
  batches: InventoryBatch[];
  patients: Patient[];
  suppliers: Supplier[];
  requestedItems: RequestedItem[];
  expenses: Expense[];
  purchaseOrders: PurchaseOrder[];
  cart: CartItem[];
  setCart: React.Dispatch<React.SetStateAction<CartItem[]>>;
  heldCarts: HeldCart[];
  setHeldCarts: React.Dispatch<React.SetStateAction<HeldCart[]>>;
  selectedPatientId: string;
  setSelectedPatientId: React.Dispatch<React.SetStateAction<string>>;
  activeShift: Shift | null;
  onOpenShiftModal: () => void;
  setTheme: (theme: 'light' | 'dark') => void;
}

function defaultExpiryDateTwoYears(): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 2);
  return d.toISOString().slice(0, 10);
}

function todayDateStr(): string {
  return new Date().toISOString().slice(0, 10);
}

function isValidIsoDate(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(val);
}

export async function executeAiAction(
  action: AiActionPayload,
  ctx: ExecuteAiActionRuntimeContext
): Promise<AiActionExecutionResult> {
  const role = ctx.staff.role;
  const isAdmin = role === 'admin';
  const isPharmacist = role === 'admin' || role === 'pharmacist';
  const isCashierOrAbove = isPharmacist || role === 'cashier';
  const p = action.params || {};

  // Local UI / Cart actions work even offline
  if (action.type === 'toggle_theme') {
    const mode = String(p.theme || '').toLowerCase() === 'dark' ? 'dark' : 'light';
    ctx.setTheme(mode);
    return { ok: true, message: `Switched display theme to ${mode} mode.` };
  }

  if (action.type === 'hold_cart') {
    if (ctx.cart.length === 0) {
      return { ok: false, message: 'Your POS cart is already empty.' };
    }
    const label = sanitizeString(String(p.label || ''), 60) || `Held cart (${ctx.cart.length} items)`;
    ctx.setHeldCarts((prev) => [
      {
        id: generateDocId('hold'),
        label,
        patientId: ctx.selectedPatientId || undefined,
        items: ctx.cart,
        createdAt: new Date().toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit' }),
      },
      ...prev,
    ]);
    ctx.setCart([]);
    ctx.setSelectedPatientId('');
    return { ok: true, message: `Parked "${label}" into Held Carts.`, navTarget: 'pos', navLabel: 'Open POS' };
  }

  if (action.type === 'clear_cart') {
    const count = ctx.cart.length;
    ctx.setCart([]);
    ctx.setSelectedPatientId('');
    return { ok: true, message: `Cleared ${count} item(s) from the POS cart.`, navTarget: 'pos', navLabel: 'Open POS' };
  }

  if (action.type === 'open_shift') {
    ctx.onOpenShiftModal();
    return { ok: true, message: 'Opened the Start Shift dialog so you can confirm your opening float.' };
  }

  if (ctx.isOffline) {
    return { ok: false, message: 'Connect to the internet before saving changes via the AI Assistant.' };
  }

  try {
    switch (action.type) {
      case 'add_product': {
        if (!isPharmacist) {
          return { ok: false, message: 'Adding products requires Manager/Pharmacist or Admin access.' };
        }
        const brandName = sanitizeString(String(p.brandName || p.name || ''), 140);
        if (!brandName) return { ok: false, message: 'Product name is required.' };
        const skuRaw = sanitizeString(String(p.sku || ''), 60);
        const sku = skuRaw || `SKU-${Date.now().toString(36).toUpperCase().slice(-6)}`;
        const sellingPrice = Math.max(0, Number(p.sellingPrice ?? p.defaultSellingPrice ?? p.priceKes ?? 0));
        const costPrice = Math.max(0, Number(p.costPrice ?? p.costKes ?? 0));
        const reorderLevel = Math.max(0, Math.min(100000, Math.round(Number(p.reorderLevel ?? ctx.settings.lowStockDefaultThreshold ?? 10))));
        const initialQty = roundQty(Math.max(0, Number(p.initialQty ?? p.qty ?? p.stock ?? 0)));
        const taxCategory: TaxCategory = String(p.taxCategory || '').toLowerCase() === 'standard' ? 'standard' : 'exempt';
        const productId = generateDocId('prod');
        const productDoc: Record<string, unknown> = {
          sku,
          ...(p.barcode ? { barcode: sanitizeString(String(p.barcode), 64) } : {}),
          brandName,
          genericName: sanitizeString(String(p.genericName || brandName), 140),
          ...(p.activeIngredient ? { activeIngredient: sanitizeString(String(p.activeIngredient), 140) } : {}),
          ...(p.manufacturer ? { manufacturer: sanitizeString(String(p.manufacturer), 120) } : {}),
          category: sanitizeString(String(p.category || 'General'), 60),
          dosageForm: sanitizeString(String(p.dosageForm || 'Standard'), 60),
          ...(p.strength ? { strength: sanitizeString(String(p.strength), 60) } : {}),
          unitOfMeasure: sanitizeString(String(p.unitOfMeasure || p.unit || 'unit'), 40),
          isRxRequired: Boolean(p.isRxRequired),
          isControlled: Boolean(p.isControlled),
          interactionTags: [],
          taxCategory,
          reorderLevel,
          defaultSellingPrice: Number(sellingPrice.toFixed(2)),
          branchId: ctx.activeBranchId || MAIN_BRANCH_ID,
          active: true,
          createdByUid: ctx.staff.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        await setDoc(scopedDoc(db, 'products', productId), productDoc);

        let batchNote = '';
        if (initialQty > 0) {
          const batchId = generateDocId('bat');
          const rawExpiry = String(p.expiryDate || '').trim();
          const expiryDate = isValidIsoDate(rawExpiry) ? rawExpiry : defaultExpiryDateTwoYears();
          const batchNumber =
            sanitizeString(String(p.batchNumber || ''), 60) ||
            `OPN-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}`;
          await setDoc(scopedDoc(db, 'batches', batchId), {
            productId,
            batchNumber,
            expiryDate,
            qtyReceived: initialQty,
            qtyRemaining: initialQty,
            costPrice: Number(costPrice.toFixed(2)),
            sellingPrice: Number(sellingPrice.toFixed(2)),
            branchId: ctx.activeBranchId || MAIN_BRANCH_ID,
            branchName: ctx.activeBranchName || 'Main Branch',
            status: 'active',
            createdByUid: ctx.staff.uid,
            receivedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          batchNote = ` with opening stock of ${initialQty} ${productDoc.unitOfMeasure} (batch ${batchNumber})`;
        }

        void logAuditEvent({
          action: 'AI_PRODUCT_CREATED',
          category: 'inventory',
          summary: `Added product ${brandName} via AI Assistant${batchNote}`,
          entityId: productId,
          staff: ctx.staff,
          branchId: ctx.activeBranchId,
        });

        return {
          ok: true,
          entityId: productId,
          message: `Added "${brandName}" (SKU ${sku}, ${formatKES(sellingPrice)})${batchNote}.`,
          navTarget: 'inventory',
          navLabel: 'Open Inventory',
        };
      }

      case 'update_product': {
        if (!isPharmacist) {
          return { ok: false, message: 'Editing products requires Manager/Pharmacist or Admin access.' };
        }
        const prod = findProductByIdOrName(ctx.products, String(p.productId || ''), String(p.name || p.brandName || ''));
        if (!prod) return { ok: false, message: 'Could not find that product in the inventory catalogue.' };
        const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
        if (typeof p.newBrandName === 'string' && p.newBrandName.trim()) {
          patch.brandName = sanitizeString(p.newBrandName, 140);
        }
        if (typeof p.genericName === 'string' && p.genericName.trim()) {
          patch.genericName = sanitizeString(p.genericName, 140);
        }
        if (typeof p.category === 'string' && p.category.trim()) {
          patch.category = sanitizeString(p.category, 60);
        }
        if (typeof p.sku === 'string' && p.sku.trim()) {
          patch.sku = sanitizeString(p.sku, 60);
        }
        if (typeof p.barcode === 'string') {
          patch.barcode = sanitizeString(p.barcode, 64);
        }
        if (typeof p.unitOfMeasure === 'string' && p.unitOfMeasure.trim()) {
          patch.unitOfMeasure = sanitizeString(p.unitOfMeasure, 40);
        }
        if (p.sellingPrice !== undefined && Number.isFinite(Number(p.sellingPrice)) && Number(p.sellingPrice) >= 0) {
          patch.defaultSellingPrice = Number(Number(p.sellingPrice).toFixed(2));
        }
        if (p.reorderLevel !== undefined && Number.isFinite(Number(p.reorderLevel)) && Number(p.reorderLevel) >= 0) {
          patch.reorderLevel = Math.min(100000, Math.round(Number(p.reorderLevel)));
        }
        if (p.taxCategory === 'exempt' || p.taxCategory === 'standard') {
          patch.taxCategory = p.taxCategory;
        }
        if (typeof p.active === 'boolean') {
          patch.active = p.active;
        }
        await updateDoc(scopedDoc(db, 'products', prod.id), patch);
        void logAuditEvent({
          action: 'AI_PRODUCT_UPDATED',
          category: 'inventory',
          summary: `Updated product ${prod.brandName} via AI Assistant`,
          entityId: prod.id,
          staff: ctx.staff,
          branchId: ctx.activeBranchId,
        });
        return {
          ok: true,
          entityId: prod.id,
          message: `Updated "${prod.brandName}" successfully.`,
          navTarget: 'inventory',
          navLabel: 'Open Inventory',
        };
      }

      case 'archive_product': {
        if (!isPharmacist) {
          return { ok: false, message: 'Archiving products requires Manager/Pharmacist or Admin access.' };
        }
        const prod = findProductByIdOrName(ctx.products, String(p.productId || ''), String(p.name || ''));
        if (!prod) return { ok: false, message: 'Could not find that product in the inventory catalogue.' };
        await updateDoc(scopedDoc(db, 'products', prod.id), {
          active: false,
          updatedAt: serverTimestamp(),
        });
        void logAuditEvent({
          action: 'AI_PRODUCT_ARCHIVED',
          category: 'inventory',
          summary: `Archived product ${prod.brandName} via AI Assistant`,
          entityId: prod.id,
          staff: ctx.staff,
          branchId: ctx.activeBranchId,
        });
        return {
          ok: true,
          entityId: prod.id,
          message: `Archived "${prod.brandName}" (hidden from POS, history preserved).`,
          navTarget: 'inventory',
          navLabel: 'Open Inventory',
        };
      }

      case 'delete_product': {
        if (!isAdmin) {
          return { ok: false, message: 'Deleting products permanently requires Admin access. You can archive it instead.' };
        }
        const prod = findProductByIdOrName(ctx.products, String(p.productId || ''), String(p.name || ''));
        if (!prod) return { ok: false, message: 'Could not find that product in the inventory catalogue.' };
        await deleteDoc(scopedDoc(db, 'products', prod.id));
        void logAuditEvent({
          action: 'AI_PRODUCT_DELETED',
          category: 'inventory',
          summary: `Deleted product ${prod.brandName} via AI Assistant`,
          entityId: prod.id,
          staff: ctx.staff,
          branchId: ctx.activeBranchId,
        });
        return {
          ok: true,
          entityId: prod.id,
          message: `Deleted "${prod.brandName}" from the inventory catalogue.`,
          navTarget: 'inventory',
          navLabel: 'Open Inventory',
        };
      }

      case 'receive_stock': {
        if (!isPharmacist) {
          return { ok: false, message: 'Receiving stock requires Manager/Pharmacist or Admin access.' };
        }
        const prod = findProductByIdOrName(ctx.products, String(p.productId || ''), String(p.name || ''));
        if (!prod) return { ok: false, message: 'Could not find that product to restock.' };
        const qty = roundQty(Number(p.qty ?? p.qtyReceived ?? 0));
        if (!Number.isFinite(qty) || qty <= 0) {
          return { ok: false, message: 'Please specify a positive quantity to receive.' };
        }
        const rawExpiry = String(p.expiryDate || '').trim();
        const expiryDate = isValidIsoDate(rawExpiry) ? rawExpiry : defaultExpiryDateTwoYears();
        const batchNumber =
          sanitizeString(String(p.batchNumber || ''), 60) ||
          `BAT-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${Math.floor(Math.random() * 90 + 10)}`;
        const costPrice = Math.max(0, Number(p.costPrice ?? 0));
        const sellingPrice = Math.max(0, Number(p.sellingPrice ?? prod.defaultSellingPrice ?? 0));
        const batchId = generateDocId('bat');
        await setDoc(scopedDoc(db, 'batches', batchId), {
          productId: prod.id,
          batchNumber,
          expiryDate,
          qtyReceived: qty,
          qtyRemaining: qty,
          costPrice: Number(costPrice.toFixed(2)),
          sellingPrice: Number(sellingPrice.toFixed(2)),
          branchId: ctx.activeBranchId || MAIN_BRANCH_ID,
          branchName: ctx.activeBranchName || 'Main Branch',
          status: 'active',
          createdByUid: ctx.staff.uid,
          receivedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        void logAuditEvent({
          action: 'AI_BATCH_RECEIVED',
          category: 'inventory',
          summary: `Received ${qty} ${prod.unitOfMeasure} of ${prod.brandName} (${batchNumber})`,
          entityId: batchId,
          staff: ctx.staff,
          branchId: ctx.activeBranchId,
        });
        return {
          ok: true,
          entityId: batchId,
          message: `Received ${qty} ${prod.unitOfMeasure} of "${prod.brandName}" (batch ${batchNumber}, exp ${expiryDate}).`,
          navTarget: 'inventory',
          navLabel: 'Open Inventory',
        };
      }

      case 'adjust_stock': {
        if (!isPharmacist) {
          return { ok: false, message: 'Stock adjustments require Manager/Pharmacist or Admin access.' };
        }
        const prod = findProductByIdOrName(ctx.products, String(p.productId || ''), String(p.name || ''));
        if (!prod) return { ok: false, message: 'Could not find that product to adjust.' };
        const qtyDelta = roundQty(Number(p.qtyDelta ?? 0));
        if (!Number.isFinite(qtyDelta) || qtyDelta === 0) {
          return { ok: false, message: 'Adjustment quantity delta must be a non-zero number.' };
        }
        const allowedReasons = new Set<AdjustmentReason>([
          'expired_writeoff',
          'damaged',
          'recount',
          'return_restock',
          'transfer_out',
          'transfer_in',
        ]);
        const rawReason = String(p.reason || 'recount').trim().toLowerCase() as AdjustmentReason;
        const reason: AdjustmentReason = allowedReasons.has(rawReason) ? rawReason : 'recount';
        const prodBatches = ctx.batches
          .filter((b) => b.productId === prod.id && b.status === 'active')
          .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
        const targetBatch = prodBatches[0] || ctx.batches.find((b) => b.productId === prod.id);
        if (!targetBatch) {
          return { ok: false, message: `No stock batch exists yet for "${prod.brandName}". Receive stock first.` };
        }
        const adjId = generateDocId('adj');
        await runTransaction(db, async (tx) => {
          const bRef = scopedDoc(db, 'batches', targetBatch.id);
          const snap = await tx.get(bRef);
          if (!snap.exists()) throw new Error('Batch no longer exists.');
          const cur = snap.data() as InventoryBatch;
          const nextRemaining = roundQty(Math.max(0, Number(cur.qtyRemaining || 0) + qtyDelta));
          const nextReceived = Math.max(Number(cur.qtyReceived || 0), nextRemaining);
          tx.update(bRef, {
            qtyRemaining: nextRemaining,
            qtyReceived: nextReceived,
            updatedAt: serverTimestamp(),
          });
          tx.set(scopedDoc(db, 'stockAdjustments', adjId), {
            productId: prod.id,
            productName: prod.brandName,
            batchId: targetBatch.id,
            batchNumber: targetBatch.batchNumber,
            branchId: ctx.activeBranchId || MAIN_BRANCH_ID,
            branchName: ctx.activeBranchName || 'Main Branch',
            qtyDelta,
            reason,
            notes: sanitizeString(String(p.notes || 'Adjusted via AI Assistant'), 300),
            performedByUid: ctx.staff.uid,
            performedByName: ctx.staff.displayName,
            createdAt: serverTimestamp(),
          });
        });
        return {
          ok: true,
          entityId: adjId,
          message: `Adjusted "${prod.brandName}" (${targetBatch.batchNumber}) by ${qtyDelta > 0 ? `+${qtyDelta}` : qtyDelta} (${reason.replace(/_/g, ' ')}).`,
          navTarget: 'inventory',
          navLabel: 'Open Inventory',
        };
      }

      case 'add_requested_item': {
        if (!isCashierOrAbove) {
          return { ok: false, message: 'Logging requested items requires active Cashier, Pharmacist/Manager, or Admin role.' };
        }
        const itemName = sanitizeString(String(p.itemName || p.name || ''), 140);
        if (!itemName) return { ok: false, message: 'Requested item name is required.' };
        const qtyRequested = Math.max(1, roundQty(Number(p.qtyRequested ?? p.qty ?? 1)));
        const rawUrgency = String(p.urgency || 'normal').toLowerCase();
        const urgency: RequestedItemUrgency =
          rawUrgency === 'high' || rawUrgency === 'low' ? rawUrgency : 'normal';
        const id = generateDocId('req');
        await setDoc(scopedDoc(db, 'requestedItems', id), {
          itemName,
          ...(p.category ? { category: sanitizeString(String(p.category), 60) } : {}),
          qtyRequested,
          requestCount: 1,
          ...(p.customerName ? { customerName: sanitizeString(String(p.customerName), 120) } : {}),
          ...(p.customerPhone ? { customerPhone: sanitizeString(String(p.customerPhone), 40) } : {}),
          ...(p.notes ? { notes: sanitizeString(String(p.notes), 400) } : {}),
          urgency,
          status: 'pending',
          branchId: ctx.activeBranchId || MAIN_BRANCH_ID,
          branchName: ctx.activeBranchName || 'Main Branch',
          createdByUid: ctx.staff.uid,
          createdByName: ctx.staff.displayName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return {
          ok: true,
          entityId: id,
          message: `Added "${itemName}" (qty ${qtyRequested}, ${urgency} urgency) to Requested Items.`,
          navTarget: 'requested',
          navLabel: 'Open Requested Items',
        };
      }

      case 'update_requested_item': {
        if (!isCashierOrAbove) return { ok: false, message: 'Insufficient role to update requested items.' };
        const targetId = String(p.requestId || p.id || '').trim();
        const targetName = normalizeStr(String(p.itemName || p.name || ''));
        const req =
          ctx.requestedItems.find((r) => r.id === targetId) ||
          (targetName
            ? ctx.requestedItems.find((r) => normalizeStr(r.itemName).includes(targetName))
            : undefined);
        if (!req) return { ok: false, message: 'Could not find that requested item.' };
        const allowedStatuses = new Set<RequestedItemStatus>(['pending', 'ordered', 'stocked', 'notified']);
        const rawStatus = String(p.status || '').toLowerCase() as RequestedItemStatus;
        const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
        if (allowedStatuses.has(rawStatus)) patch.status = rawStatus;
        if (p.urgency === 'low' || p.urgency === 'normal' || p.urgency === 'high') {
          patch.urgency = p.urgency;
        }
        if (p.qtyRequested !== undefined && Number(p.qtyRequested) > 0) {
          patch.qtyRequested = roundQty(Number(p.qtyRequested));
        }
        if (p.notes !== undefined) patch.notes = sanitizeString(String(p.notes), 400);
        await updateDoc(scopedDoc(db, 'requestedItems', req.id), patch);
        return {
          ok: true,
          entityId: req.id,
          message: `Updated requested item "${req.itemName}"${allowedStatuses.has(rawStatus) ? ` → ${rawStatus}` : ''}.`,
          navTarget: 'requested',
          navLabel: 'Open Requested Items',
        };
      }

      case 'delete_requested_item': {
        if (!isPharmacist) return { ok: false, message: 'Deleting requested items requires Manager/Pharmacist or Admin role.' };
        const targetId = String(p.requestId || p.id || '').trim();
        const targetName = normalizeStr(String(p.itemName || p.name || ''));
        const req =
          ctx.requestedItems.find((r) => r.id === targetId) ||
          (targetName
            ? ctx.requestedItems.find((r) => normalizeStr(r.itemName).includes(targetName))
            : undefined);
        if (!req) return { ok: false, message: 'Could not find that requested item.' };
        await deleteDoc(scopedDoc(db, 'requestedItems', req.id));
        return {
          ok: true,
          entityId: req.id,
          message: `Deleted requested item "${req.itemName}".`,
          navTarget: 'requested',
          navLabel: 'Open Requested Items',
        };
      }

      case 'add_customer': {
        if (!isCashierOrAbove) return { ok: false, message: 'Insufficient role to add customers.' };
        const fullName = sanitizeString(String(p.fullName || p.name || ''), 140);
        const phone = sanitizeString(String(p.phone || '0700000000'), 40);
        if (!fullName) return { ok: false, message: 'Customer full name is required.' };
        const rawGender = String(p.gender || 'Other');
        const gender = rawGender === 'Female' || rawGender === 'Male' ? rawGender : 'Other';
        const id = generateDocId('pat');
        await setDoc(scopedDoc(db, 'patients', id), {
          fullName,
          phone: phone.length >= 3 ? phone : '0700000000',
          ...(p.email ? { email: sanitizeString(String(p.email), 160) } : {}),
          gender,
          allergies: Array.isArray(p.allergies) ? p.allergies.slice(0, 10).map((a) => String(a)) : [],
          chronicConditions: [],
          ...(p.notes ? { notes: sanitizeString(String(p.notes), 500) } : {}),
          ...(p.creditLimit !== undefined && Number(p.creditLimit) >= 0
            ? { creditLimit: Number(p.creditLimit) }
            : {}),
          creditBalance: 0,
          loyaltyPoints: 0,
          lifetimeSpend: 0,
          loyaltyTier: 'Bronze',
          createdByUid: ctx.staff.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return {
          ok: true,
          entityId: id,
          message: `Added customer "${fullName}" (${phone}).`,
          navTarget: 'patients',
          navLabel: 'Open Customers',
        };
      }

      case 'update_customer': {
        if (!isPharmacist) return { ok: false, message: 'Updating customer profiles requires Manager/Pharmacist or Admin role.' };
        const cid = String(p.customerId || p.id || '').trim();
        const cname = normalizeStr(String(p.name || p.fullName || ''));
        const cust =
          ctx.patients.find((c) => c.id === cid) ||
          (cname ? ctx.patients.find((c) => normalizeStr(c.fullName).includes(cname)) : undefined);
        if (!cust) return { ok: false, message: 'Could not find that customer.' };
        const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
        if (typeof p.phone === 'string' && p.phone.trim().length >= 3) patch.phone = sanitizeString(p.phone, 40);
        if (typeof p.email === 'string') patch.email = sanitizeString(p.email, 160);
        if (typeof p.notes === 'string') patch.notes = sanitizeString(p.notes, 500);
        if (p.creditLimit !== undefined && Number(p.creditLimit) >= 0) {
          patch.creditLimit = Number(p.creditLimit);
        }
        await updateDoc(scopedDoc(db, 'patients', cust.id), patch);
        return {
          ok: true,
          entityId: cust.id,
          message: `Updated customer "${cust.fullName}".`,
          navTarget: 'patients',
          navLabel: 'Open Customers',
        };
      }

      case 'delete_customer': {
        if (!isAdmin) return { ok: false, message: 'Deleting customers requires Admin access.' };
        const cid = String(p.customerId || p.id || '').trim();
        const cname = normalizeStr(String(p.name || p.fullName || ''));
        const cust =
          ctx.patients.find((c) => c.id === cid) ||
          (cname ? ctx.patients.find((c) => normalizeStr(c.fullName).includes(cname)) : undefined);
        if (!cust) return { ok: false, message: 'Could not find that customer.' };
        await deleteDoc(scopedDoc(db, 'patients', cust.id));
        return {
          ok: true,
          entityId: cust.id,
          message: `Deleted customer "${cust.fullName}".`,
          navTarget: 'patients',
          navLabel: 'Open Customers',
        };
      }

      case 'record_credit_payment': {
        if (!isCashierOrAbove) return { ok: false, message: 'Insufficient role to record credit payments.' };
        const cid = String(p.customerId || p.id || '').trim();
        const cname = normalizeStr(String(p.customerName || p.name || ''));
        const cust =
          ctx.patients.find((c) => c.id === cid) ||
          (cname ? ctx.patients.find((c) => normalizeStr(c.fullName).includes(cname)) : undefined);
        if (!cust) return { ok: false, message: 'Could not find that customer on the debtor ledger.' };
        const amount = Number(Number(p.amount || 0).toFixed(2));
        if (!Number.isFinite(amount) || amount <= 0) {
          return { ok: false, message: 'Payment amount must be greater than zero.' };
        }
        const entryType: 'repayment' | 'charge' =
          String(p.paymentType || p.entryType || 'repayment').toLowerCase() === 'charge'
            ? 'charge'
            : 'repayment';
        const allowedMethods = new Set(['cash', 'mpesa', 'card', 'bank', 'credit']);
        const rawMethod = String(p.method || p.paymentMethod || 'cash').toLowerCase();
        const method = allowedMethods.has(rawMethod) ? rawMethod : 'cash';
        const payId = generateDocId('crd');
        let nextBalance = 0;

        await runTransaction(db, async (tx) => {
          const pRef = scopedDoc(db, 'patients', cust.id);
          const snap = await tx.get(pRef);
          if (!snap.exists()) throw new Error('Customer record not found.');
          const curBal = Math.max(0, Number((snap.data() as Patient).creditBalance || 0));
          nextBalance =
            entryType === 'repayment'
              ? Math.max(0, Number((curBal - amount).toFixed(2)))
              : Number((curBal + amount).toFixed(2));
          tx.update(pRef, { creditBalance: nextBalance, updatedAt: serverTimestamp() });
          tx.set(scopedDoc(db, 'creditPayments', payId), {
            patientId: cust.id,
            patientName: cust.fullName,
            type: entryType,
            amount,
            method,
            ...(p.reference ? { reference: sanitizeString(String(p.reference), 80) } : {}),
            notes: sanitizeString(String(p.notes || 'Recorded via AI Assistant'), 300),
            balanceBefore: curBal,
            balanceAfter: nextBalance,
            branchId: ctx.activeBranchId || MAIN_BRANCH_ID,
            branchName: ctx.activeBranchName || 'Main Branch',
            recordedByUid: ctx.staff.uid,
            recordedByName: ctx.staff.displayName,
            createdAt: serverTimestamp(),
          });
        });
        return {
          ok: true,
          entityId: payId,
          message: `Recorded ${entryType} of ${formatKES(amount)} (${method.toUpperCase()}) for ${cust.fullName}. New balance: ${formatKES(nextBalance)}.`,
          navTarget: 'patients',
          navLabel: 'Open Customers',
        };
      }

      case 'add_expense': {
        if (!isCashierOrAbove) return { ok: false, message: 'Insufficient role to record expenses.' };
        const title = sanitizeString(String(p.title || p.name || ''), 120);
        const amount = Number(Number(p.amount || 0).toFixed(2));
        if (!title || !Number.isFinite(amount) || amount < 0) {
          return { ok: false, message: 'Expense title and valid amount are required.' };
        }
        const allowedCats = new Set<ExpenseCategory>([
          'utilities',
          'logistics',
          'supplies',
          'payroll',
          'maintenance',
          'other',
        ]);
        const rawCat = String(p.category || 'other').toLowerCase() as ExpenseCategory;
        const category: ExpenseCategory = allowedCats.has(rawCat) ? rawCat : 'other';
        const rawMethod = String(p.paymentMethod || p.method || 'cash').toLowerCase();
        const paymentMethod: 'cash' | 'mpesa' | 'bank' =
          rawMethod === 'mpesa' || rawMethod === 'bank' ? rawMethod : 'cash';
        const rawDate = String(p.dateStr || '').trim();
        const dateStr = isValidIsoDate(rawDate) ? rawDate : todayDateStr();
        const id = generateDocId('exp');
        await setDoc(scopedDoc(db, 'expenses', id), {
          title,
          category,
          amount,
          paymentMethod,
          dateStr,
          ...(p.notes ? { notes: sanitizeString(String(p.notes), 300) } : {}),
          branchId: ctx.activeBranchId || MAIN_BRANCH_ID,
          branchName: ctx.activeBranchName || 'Main Branch',
          recordedByUid: ctx.staff.uid,
          recordedByName: ctx.staff.displayName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return {
          ok: true,
          entityId: id,
          message: `Recorded expense "${title}" (${formatKES(amount)}, ${category}, ${paymentMethod.toUpperCase()}).`,
          navTarget: 'shifts',
          navLabel: 'Open Shifts & Sales',
        };
      }

      case 'delete_expense': {
        if (!isAdmin) return { ok: false, message: 'Deleting expenses requires Admin access.' };
        const eid = String(p.expenseId || p.id || '').trim();
        const etitle = normalizeStr(String(p.title || p.name || ''));
        const exp =
          ctx.expenses.find((e) => e.id === eid) ||
          (etitle ? ctx.expenses.find((e) => normalizeStr(e.title).includes(etitle)) : undefined);
        if (!exp) return { ok: false, message: 'Could not find that expense record.' };
        await deleteDoc(scopedDoc(db, 'expenses', exp.id));
        return {
          ok: true,
          entityId: exp.id,
          message: `Deleted expense "${exp.title}" (${formatKES(exp.amount)}).`,
          navTarget: 'shifts',
          navLabel: 'Open Shifts & Sales',
        };
      }

      case 'add_supplier': {
        if (!isPharmacist) return { ok: false, message: 'Adding suppliers requires Manager/Pharmacist or Admin access.' };
        const name = sanitizeString(String(p.name || ''), 140);
        const phone = sanitizeString(String(p.phone || '0700000000'), 40);
        if (!name) return { ok: false, message: 'Supplier name is required.' };
        const id = generateDocId('sup');
        await setDoc(scopedDoc(db, 'suppliers', id), {
          name,
          phone: phone.length >= 3 ? phone : '0700000000',
          ...(p.contactPerson ? { contactPerson: sanitizeString(String(p.contactPerson), 120) } : {}),
          ...(p.email ? { email: sanitizeString(String(p.email), 160) } : {}),
          ...(p.paymentTerms ? { paymentTerms: sanitizeString(String(p.paymentTerms), 60) } : {}),
          leadTimeDays: Math.max(0, Math.min(365, Math.round(Number(p.leadTimeDays ?? 3)))),
          active: true,
          createdByUid: ctx.staff.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return {
          ok: true,
          entityId: id,
          message: `Added supplier "${name}" (${phone}).`,
          navTarget: 'suppliers',
          navLabel: 'Open Suppliers',
        };
      }

      case 'delete_supplier': {
        if (!isAdmin) return { ok: false, message: 'Deleting suppliers requires Admin access.' };
        const sid = String(p.supplierId || p.id || '').trim();
        const sname = normalizeStr(String(p.name || ''));
        const sup =
          ctx.suppliers.find((s) => s.id === sid) ||
          (sname ? ctx.suppliers.find((s) => normalizeStr(s.name).includes(sname)) : undefined);
        if (!sup) return { ok: false, message: 'Could not find that supplier.' };
        await deleteDoc(scopedDoc(db, 'suppliers', sup.id));
        return {
          ok: true,
          entityId: sup.id,
          message: `Deleted supplier "${sup.name}".`,
          navTarget: 'suppliers',
          navLabel: 'Open Suppliers',
        };
      }

      case 'create_purchase_order': {
        if (!isPharmacist) return { ok: false, message: 'Creating purchase orders requires Manager/Pharmacist or Admin access.' };
        const sid = String(p.supplierId || '').trim();
        const sname = normalizeStr(String(p.supplierName || ''));
        const supplier =
          ctx.suppliers.find((s) => s.id === sid) ||
          (sname ? ctx.suppliers.find((s) => normalizeStr(s.name).includes(sname)) : undefined) ||
          ctx.suppliers.find((s) => s.active !== false);
        if (!supplier) {
          return { ok: false, message: 'No supplier found. Add a supplier first before creating a PO.' };
        }
        const rawItems = Array.isArray(p.items) ? p.items : [];
        const items = rawItems
          .map((raw) => {
            const rec = (raw || {}) as Record<string, unknown>;
            const prod = findProductByIdOrName(ctx.products, String(rec.productId || ''), String(rec.name || rec.productName || ''));
            const qty = roundQty(Math.max(1, Number(rec.qty ?? rec.qtyOrdered ?? 1)));
            const unitCost = Math.max(0, Number(rec.unitCost ?? 0));
            return {
              productId: prod?.id || generateDocId('item'),
              productName: prod?.brandName || sanitizeString(String(rec.name || rec.productName || 'Item'), 120),
              qtyOrdered: qty,
              qtyReceived: 0,
              unitCost: Number(unitCost.toFixed(2)),
              lineTotal: Number((qty * unitCost).toFixed(2)),
            };
          })
          .slice(0, 40);
        if (items.length === 0) return { ok: false, message: 'Include at least one item in the purchase order.' };
        const totalCost = Number(items.reduce((s, i) => s + i.lineTotal, 0).toFixed(2));
        const poId = generateDocId('po');
        const poNumber = `PO-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${Math.floor(Math.random() * 900 + 100)}`;
        const status: PoStatus = p.status === 'ordered' ? 'ordered' : 'draft';
        await setDoc(scopedDoc(db, 'purchaseOrders', poId), {
          poNumber,
          supplierId: supplier.id,
          supplierName: supplier.name,
          branchId: ctx.activeBranchId || MAIN_BRANCH_ID,
          branchName: ctx.activeBranchName || 'Main Branch',
          items,
          totalCost,
          paidAmount: 0,
          paymentStatus: 'unpaid',
          ...(isValidIsoDate(String(p.expectedDate || '')) ? { expectedDate: String(p.expectedDate) } : {}),
          notes: sanitizeString(String(p.notes || 'Created via AI Assistant'), 400),
          status,
          createdByUid: ctx.staff.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return {
          ok: true,
          entityId: poId,
          message: `Created ${status.toUpperCase()} purchase order ${poNumber} for ${supplier.name} (${items.length} item(s), ${formatKES(totalCost)}).`,
          navTarget: 'suppliers',
          navLabel: 'Open Suppliers',
        };
      }

      case 'update_po_status': {
        if (!isPharmacist) return { ok: false, message: 'Updating purchase orders requires Manager/Pharmacist or Admin access.' };
        const targetId = String(p.poId || p.id || '').trim();
        const poNum = String(p.poNumber || '').trim().toLowerCase();
        const po =
          ctx.purchaseOrders.find((x) => x.id === targetId) ||
          (poNum ? ctx.purchaseOrders.find((x) => x.poNumber.toLowerCase() === poNum) : undefined);
        if (!po) return { ok: false, message: 'Could not find that purchase order.' };
        const rawStatus = String(p.status || '').toLowerCase() as PoStatus;
        if (!['draft', 'ordered', 'cancelled'].includes(rawStatus)) {
          return { ok: false, message: 'AI can set PO status to draft, ordered, or cancelled. Use Suppliers → Receive for goods receipt.' };
        }
        await updateDoc(scopedDoc(db, 'purchaseOrders', po.id), {
          status: rawStatus,
          updatedAt: serverTimestamp(),
        });
        return {
          ok: true,
          entityId: po.id,
          message: `Updated ${po.poNumber} status to ${rawStatus}.`,
          navTarget: 'suppliers',
          navLabel: 'Open Suppliers',
        };
      }

      case 'update_store_setting': {
        if (!isAdmin) return { ok: false, message: 'Updating store settings requires Admin access.' };
        const key = String(p.key || '').trim();
        if (!SAFE_STORE_SETTING_KEYS.has(key)) {
          return {
            ok: false,
            blocked: true,
            message: 'For security, credentials (M-Pesa Daraja, eTIMS, SMTP, Paystack), staff roles, and sensitive keys must be entered directly in Settings.',
            navTarget: 'settings',
            navLabel: 'Open Settings',
          };
        }
        const rawVal = p.value;
        const patch: Record<string, unknown> = {
          updatedByUid: ctx.staff.uid,
          updatedAt: serverTimestamp(),
        };
        if (key === 'autoPrintMpesaReceipt') {
          patch[key] = Boolean(rawVal === true || rawVal === 'true' || rawVal === 'on');
        } else if (
          key === 'lowStockDefaultThreshold' ||
          key === 'expiryAlertDays' ||
          key === 'dailyRevenueGoal'
        ) {
          const num = Number(rawVal);
          if (!Number.isFinite(num) || num < 0) return { ok: false, message: `Invalid numeric value for ${key}.` };
          patch[key] = key === 'dailyRevenueGoal' ? Math.min(100000000, num) : Math.round(num);
        } else {
          patch[key] = sanitizeString(String(rawVal ?? ''), key === 'receiptFooter' ? 240 : 120);
        }
        await updateDoc(scopedDoc(db, 'settings', 'store'), patch);
        return {
          ok: true,
          message: `Updated store setting "${key}".`,
          navTarget: 'settings',
          navLabel: 'Open Settings',
        };
      }

      default:
        return { ok: false, message: `Unsupported action type: ${action.type}.` };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Action failed.';
    return { ok: false, message: msg.slice(0, 180) };
  }
}
