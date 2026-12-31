import { serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { scopedDoc } from './tenantScope';
import {
  AuditLogCategory,
  BLUEPRINT_LIMITS,
  CartItem,
  ClinicalAlert,
  InventoryBatch,
  LoyaltyTier,
  NotificationCategory,
  Patient,
  Product,
  StaffMember,
  StoreSettings,
  TaxCategory,
} from '../types/pharmacy';

export type StockCategoryGroup =
  | 'Medicine'
  | 'Medical Tools'
  | 'First Aid & Consumables'
  | 'Supplements & Wellness'
  | 'Personal & Baby Care';

export const STOCK_CATEGORY_GROUPS: StockCategoryGroup[] = [
  'Medicine',
  'Medical Tools',
  'First Aid & Consumables',
  'Supplements & Wellness',
  'Personal & Baby Care',
];

export const STOCK_CATEGORY_OPTIONS: Array<{ group: StockCategoryGroup; options: string[] }> = [
  {
    group: 'Medicine',
    options: [
      'Medicine',
      'Prescription Medicine',
      'OTC & Pain',
      'Antibiotics',
      'Allergy & Cold',
      'Gastrointestinal',
      'Antimalarials',
      'Chronic Care',
      'Respiratory',
      'Pediatric Medicine',
    ],
  },
  {
    group: 'Medical Tools',
    options: ['Medical Tools', 'Diagnostic Devices', 'Monitoring Equipment'],
  },
  {
    group: 'First Aid & Consumables',
    options: ['First Aid & Consumables', 'Surgical & Dressings', 'Injectables & Syringes'],
  },
  {
    group: 'Supplements & Wellness',
    options: ['Supplements & Wellness', 'Vitamins & Minerals'],
  },
  {
    group: 'Personal & Baby Care',
    options: ['Personal & Baby Care', 'Mother & Baby', 'Dermatology & Skin'],
  },
];

export function getStockCategoryGroup(category?: string, dosageForm?: string): StockCategoryGroup {
  const cat = (category || '').trim().toLowerCase();
  const form = (dosageForm || '').trim().toLowerCase();

  if (
    cat.includes('tool') ||
    cat.includes('device') ||
    cat.includes('diagnostic') ||
    cat.includes('equipment') ||
    form.includes('device') ||
    form.includes('instrument')
  ) {
    return 'Medical Tools';
  }
  if (
    cat.includes('first aid') ||
    cat.includes('consumable') ||
    cat.includes('surgical') ||
    cat.includes('dressing') ||
    cat.includes('syringe')
  ) {
    return 'First Aid & Consumables';
  }
  if (cat.includes('supplement') || cat.includes('vitamin') || cat.includes('wellness')) {
    return 'Supplements & Wellness';
  }
  if (
    cat.includes('personal') ||
    cat.includes('baby') ||
    cat.includes('mother') ||
    cat.includes('derma') ||
    cat.includes('skin')
  ) {
    return 'Personal & Baby Care';
  }
  return 'Medicine';
}

export function formatKES(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `KSh ${safe.toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function parseTimestamp(ts: unknown): Date | null {
  if (!ts) return null;
  if (
    typeof ts === 'object' &&
    ts !== null &&
    'toDate' in ts &&
    typeof (ts as { toDate: () => Date }).toDate === 'function'
  ) {
    return (ts as { toDate: () => Date }).toDate();
  }
  if (
    typeof ts === 'object' &&
    ts !== null &&
    'seconds' in ts &&
    typeof (ts as { seconds: number }).seconds === 'number'
  ) {
    return new Date((ts as { seconds: number }).seconds * 1000);
  }
  if (ts instanceof Date) return Number.isNaN(ts.getTime()) ? null : ts;
  if (typeof ts === 'string' || typeof ts === 'number') {
    const d = new Date(ts);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function toLocalTimeHHMM(date: Date): string {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

export function normalizeBusinessDayEndTime(raw?: string): string {
  const trimmed = (raw || '').trim();
  const match = /^(\d{2}):(\d{2})$/.exec(trimmed);
  if (!match) return '23:59';
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return '23:59';
  }
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Returns the business-day key (YYYY-MM-DD) for a given timestamp using the owner's configured closing time.
 * - `23:59` or `00:00`: standard calendar day (00:00 -> 23:59:59).
 * - Evening/afternoon cutoff (12:00..23:58, e.g. `22:00`): sales before `22:00` belong to today; at `22:00` the new business day begins.
 * - Overnight cutoff (00:01..11:59, e.g. `02:00`): sales before `02:00` still belong to the previous day until `02:00`.
 */
export function getBusinessDayKey(date: Date, businessDayEndTime?: string): string {
  const cutoff = normalizeBusinessDayEndTime(businessDayEndTime);
  const [ch, cm] = cutoff.split(':').map(Number);
  const cutoffMins = ch * 60 + cm;
  if (cutoffMins === 0 || cutoffMins >= 1439) {
    return toLocalDateKey(date);
  }
  const adjusted = new Date(date);
  const dtMins = date.getHours() * 60 + date.getMinutes();
  if (cutoffMins < 720) {
    // Overnight closing time (e.g. 02:00): times before cutoff still belong to yesterday's business day
    if (dtMins < cutoffMins) {
      adjusted.setDate(adjusted.getDate() - 1);
    }
  } else {
    // Evening closing time (e.g. 22:00): times at/after cutoff begin tomorrow's business day
    if (dtMins >= cutoffMins) {
      adjusted.setDate(adjusted.getDate() + 1);
    }
  }
  return toLocalDateKey(adjusted);
}

export function getPreviousBusinessDayKey(now: Date, businessDayEndTime?: string): string {
  const currentKey = getBusinessDayKey(now, businessDayEndTime);
  const [y, m, d] = currentKey.split('-').map(Number);
  const prev = new Date(y, (m || 1) - 1, (d || 1) - 1);
  return toLocalDateKey(prev);
}

export function isBeforeBusinessDayEnd(now: Date, businessDayEndTime?: string): boolean {
  const cutoff = normalizeBusinessDayEndTime(businessDayEndTime);
  const [ch, cm] = cutoff.split(':').map(Number);
  const cutoffMins = ch * 60 + cm;
  if (cutoffMins === 0) return false;
  const nowMins = now.getHours() * 60 + now.getMinutes();
  return nowMins < cutoffMins;
}

export function formatTimestamp(ts: unknown): string {
  const date = parseTimestamp(ts);
  if (!date) return '—';
  return date.toLocaleString('en-KE', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function daysUntilExpiry(expiryDateStr: string): number {
  if (!expiryDateStr) return 9999;
  const target = new Date(`${expiryDateStr}T23:59:59`);
  const now = new Date();
  return Math.ceil((target.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
}

export function getExpiryTier(
  expiryDateStr: string,
  alertDays = 90
): 'expired' | 'critical' | 'warning' | 'healthy' {
  const days = daysUntilExpiry(expiryDateStr);
  if (days <= 0) return 'expired';
  if (days <= 30) return 'critical';
  if (days <= alertDays) return 'warning';
  return 'healthy';
}

export function isBatchSellable(batch: InventoryBatch): boolean {
  return batch.status === 'active' && batch.qtyRemaining > 0 && daysUntilExpiry(batch.expiryDate) > 0;
}

export function getFefoBatches(productId: string, batches: InventoryBatch[]): InventoryBatch[] {
  return batches
    .filter((b) => b.productId === productId && isBatchSellable(b))
    .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
}

export function calculateLineTotals(
  unitPrice: number,
  qty: number,
  discount: number,
  taxCategory: TaxCategory,
  vatRate: number
) {
  const gross = Math.max(0, unitPrice * qty);
  const safeDiscount = Math.min(gross, Math.max(0, discount));
  const lineTotal = Math.max(0, gross - safeDiscount);
  // Kenyan chemist pricing: retail selling price on standard-VAT goods is VAT-inclusive
  const vatAmount =
    taxCategory === 'standard' && vatRate > 0
      ? Number(((lineTotal * vatRate) / (100 + vatRate)).toFixed(2))
      : 0;
  return {
    gross: Number(gross.toFixed(2)),
    discount: Number(safeDiscount.toFixed(2)),
    lineTotal: Number(lineTotal.toFixed(2)),
    vatAmount,
  };
}

export function sanitizeString(val: string, maxLen: number): string {
  return val.trim().slice(0, maxLen);
}

export function generateDocId(prefix: string): string {
  const random = Math.random().toString(36).slice(2, 8);
  const raw = `${prefix}_${Date.now()}_${random}`;
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, BLUEPRINT_LIMITS.idMax);
}

const ALLERGY_CROSS_REACTIVITY: Record<string, string[]> = {
  penicillin: ['penicillin', 'amoxicillin', 'ampicillin', 'augmentin', 'cloxacillin', 'beta-lactam'],
  sulfa: ['sulfa', 'sulfamethoxazole', 'cotrimoxazole', 'septrin', 'sulfonamide'],
  nsaid: ['nsaid', 'ibuprofen', 'diclofenac', 'naproxen', 'aspirin', 'meloxicam'],
  aspirin: ['aspirin', 'nsaid', 'salicylate'],
  cephalosporin: ['cephalosporin', 'ceftriaxone', 'cefuroxime', 'cefixime'],
  macrolide: ['macrolide', 'azithromycin', 'erythromycin', 'clarithromycin'],
};

const DRUG_INTERACTION_PAIRS: Array<{
  tagA: string;
  tagB: string;
  severity: 'critical' | 'warning';
  message: string;
}> = [
  {
    tagA: 'nsaid',
    tagB: 'anticoagulant',
    severity: 'critical',
    message: 'NSAID + Anticoagulant significantly increases gastrointestinal bleeding risk.',
  },
  {
    tagA: 'nsaid',
    tagB: 'nsaid',
    severity: 'warning',
    message: 'Duplicate NSAID therapy detected — increased gastric & renal toxicity risk.',
  },
  {
    tagA: 'fluoroquinolone',
    tagB: 'antacid',
    severity: 'warning',
    message: 'Fluoroquinolone absorption drops sharply with calcium/magnesium antacids. Space doses by 2+ hours.',
  },
  {
    tagA: 'ace_inhibitor',
    tagB: 'nsaid',
    severity: 'warning',
    message: 'NSAIDs may blunt ACE-inhibitor antihypertensive efficacy and strain renal function.',
  },
  {
    tagA: 'nitrate',
    tagB: 'pde5',
    severity: 'critical',
    message: 'Contraindicated combination: Nitrates + PDE5 inhibitors risk severe hypotension.',
  },
  {
    tagA: 'macrolide',
    tagB: 'statin',
    severity: 'warning',
    message: 'Certain macrolides elevate statin plasma levels; monitor for myopathy.',
  },
];

export function evaluateClinicalSafety(
  productsInOrder: Product[],
  patient?: Patient | null
): ClinicalAlert[] {
  const alerts: ClinicalAlert[] = [];
  const seen = new Set<string>();

  const pushAlert = (alert: ClinicalAlert) => {
    const key = `${alert.severity}:${alert.title}:${alert.detail}`;
    if (!seen.has(key)) {
      seen.add(key);
      alerts.push(alert);
    }
  };

  // 1. Patient Allergy Cross-Checks
  if (patient && patient.allergies.length > 0) {
    for (const product of productsInOrder) {
      const searchable = [
        product.brandName,
        product.genericName,
        product.drugClass || '',
        ...product.interactionTags,
      ]
        .join(' ')
        .toLowerCase();

      for (const allergy of patient.allergies) {
        const normAllergy = allergy.trim().toLowerCase();
        if (!normAllergy) continue;
        const relatedTerms = ALLERGY_CROSS_REACTIVITY[normAllergy] || [normAllergy];
        const hit = relatedTerms.some((term) => searchable.includes(term));
        if (hit) {
          pushAlert({
            severity: 'critical',
            title: `Allergy Alert: ${product.brandName}`,
            detail: `Patient ${patient.fullName} has a recorded "${allergy}" allergy matching ${product.genericName}.`,
          });
        }
      }
    }
  }

  // 2. Drug-Drug Interaction Checks across items in cart / prescription
  for (let i = 0; i < productsInOrder.length; i++) {
    for (let j = i + 1; j < productsInOrder.length; j++) {
      const pA = productsInOrder[i];
      const pB = productsInOrder[j];
      const tagsA = new Set([
        ...pA.interactionTags.map((t) => t.toLowerCase()),
        (pA.drugClass || '').toLowerCase(),
      ]);
      const tagsB = new Set([
        ...pB.interactionTags.map((t) => t.toLowerCase()),
        (pB.drugClass || '').toLowerCase(),
      ]);

      for (const pair of DRUG_INTERACTION_PAIRS) {
        const matchForward = tagsA.has(pair.tagA) && tagsB.has(pair.tagB);
        const matchReverse = tagsA.has(pair.tagB) && tagsB.has(pair.tagA);
        if ((matchForward || matchReverse) && pA.id !== pB.id) {
          pushAlert({
            severity: pair.severity,
            title: `Interaction: ${pA.brandName} + ${pB.brandName}`,
            detail: pair.message,
          });
        }
      }
    }
  }

  // 3. Controlled Substance Reminder
  for (const product of productsInOrder) {
    if (product.isControlled) {
      pushAlert({
        severity: 'warning',
        title: `Controlled Schedule Item: ${product.brandName}`,
        detail: 'Verify original signed prescription and log patient ID in Controlled Drug Register.',
      });
    }
  }

  return alerts;
}

export function CartSignature(items: CartItem[]): string {
  return items.map((i) => `${i.product.id}:${i.batch.id}:${i.qty}`).join('|');
}

export function normalizePhoneForWhatsApp(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('254') && digits.length >= 12) return digits;
  if (digits.startsWith('0') && digits.length === 10) return `254${digits.slice(1)}`;
  if ((digits.startsWith('7') || digits.startsWith('1')) && digits.length === 9) return `254${digits}`;
  return digits;
}

export function buildWhatsAppReceiptText(
  sale: {
    receiptNumber: string;
    cashierName: string;
    patientName?: string;
    branchName?: string;
    items: Array<{ name: string; qty: number; unitPrice: number; lineTotal: number; batchNumber: string }>;
    subtotal: number;
    discountTotal: number;
    vatTotal: number;
    exemptTotal: number;
    grandTotal: number;
    payments: Array<{ method: string; amount: number; reference?: string; payerName?: string }>;
    etims?: {
      status?: string;
      cuInvoiceNo?: string;
      rcptSign?: string;
      sdcDateTime?: string;
      scuId?: string;
      bhfId?: string;
      qrUrl?: string;
      buyerPin?: string;
    };
  },
  settings: {
    pharmacyName: string;
    branchName: string;
    phone: string;
    ppbLicense?: string;
    kraPin?: string;
    defaultVatRate: number;
    receiptFooter?: string;
  }
): string {
  const displayBranch = sale.branchName || settings.branchName;
  const etimsLines: string[] = [];
  if (sale.etims?.status === 'fiscalized') {
    etimsLines.push(`--------------------------------`);
    etimsLines.push(`*KRA eTIMS FISCAL TAX INVOICE*`);
    if (sale.etims.buyerPin) etimsLines.push(`Buyer PIN: ${sale.etims.buyerPin}`);
    if (sale.etims.cuInvoiceNo) etimsLines.push(`CU Invoice No: ${sale.etims.cuInvoiceNo}`);
    if (sale.etims.scuId) etimsLines.push(`SCU ID: ${sale.etims.scuId}`);
    if (sale.etims.rcptSign) etimsLines.push(`Signature: ${sale.etims.rcptSign}`);
    if (sale.etims.sdcDateTime) etimsLines.push(`SDC Time: ${sale.etims.sdcDateTime}`);
    if (sale.etims.qrUrl) etimsLines.push(`Verify KRA: ${sale.etims.qrUrl}`);
  } else if (sale.etims?.status === 'queued_offline') {
    etimsLines.push(`eTIMS Status: Queued Offline (Pending Sync)`);
  } else if (sale.etims?.status === 'failed' || sale.etims?.status === 'not_submitted') {
    etimsLines.push(`eTIMS Status: Pending Submission`);
  }

  const lines: string[] = [
    `*${settings.pharmacyName}*`,
    `${displayBranch} · Tel: ${settings.phone}`,
    settings.ppbLicense ? `PPB: ${settings.ppbLicense}` : '',
    settings.kraPin ? `KRA PIN: ${settings.kraPin}` : '',
    `--------------------------------`,
    `Receipt: *${sale.receiptNumber}*`,
    sale.patientName ? `Customer: ${sale.patientName}` : '',
    `Served by: ${sale.cashierName}`,
    `--------------------------------`,
    ...sale.items.map(
      (i) => `• ${i.name} (${i.qty} x ${formatKES(i.unitPrice)}) = *${formatKES(i.lineTotal)}*`
    ),
    `--------------------------------`,
    `Subtotal: ${formatKES(sale.subtotal)}`,
    sale.discountTotal > 0 ? `Discounts: -${formatKES(sale.discountTotal)}` : '',
    `VAT Exempt (A): ${formatKES(sale.exemptTotal)}`,
    `Included VAT (${settings.defaultVatRate}%): ${formatKES(sale.vatTotal)}`,
    `*TOTAL PAID: ${formatKES(sale.grandTotal)}*`,
    `Payments: ${sale.payments.map((p) => `${p.method.toUpperCase()} ${formatKES(p.amount)}${p.reference ? ` (${p.reference})` : ''}${p.payerName ? ` — Paid by: ${p.payerName}` : ''}`).join(', ')}`,
    ...etimsLines,
    `--------------------------------`,
    settings.receiptFooter || 'Thank you for choosing Insight POS.',
  ];
  return lines.filter(Boolean).join('\n');
}

export function escapeExcelCsvCell(val: string | number): string {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : '';
  }

  // Flatten embedded newlines so multiline notes/addresses never fracture rows in Excel
  const normalized = String(val ?? '').replace(/\r?\n/g, ' ').trimEnd();
  if (!normalized) return '';

  // Keep clean numeric strings (integers/decimals, including negative numbers like -120.50)
  // unquoted so Excel SUM()/AVERAGE() formulas work natively.
  // Exclude leading-zero codes (e.g. "0712345678", "0042") or "+" prefixes ("+2547...") so Excel keeps them verbatim.
  if (/^-?\d+(\.\d+)?$/.test(normalized) && !/^-?0\d/.test(normalized)) {
    return normalized;
  }

  // Preserve phones (+254..., 07...), leading-zero barcodes/SKUs, and neutralize formula triggers (=, @, +, -, \t)
  // via Excel's native literal string formula ="..." which displays cleanly without visible apostrophes or #NAME?/2.54E+11 errors.
  if (/^0\d+$/.test(normalized) || /^[=+@\t]/.test(normalized) || /^-\D/.test(normalized)) {
    const safeInner = normalized.replace(/"/g, '""');
    return `"=""${safeInner}"""`;
  }

  if (/[",]/.test(normalized) || normalized.startsWith(' ')) {
    return `"${normalized.replace(/"/g, '""')}"`;
  }
  return normalized;
}

export function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>): void {
  const csvContent =
    '\uFEFF' +
    [headers.map(escapeExcelCsvCell).join(','), ...rows.map((r) => r.map(escapeExcelCsvCell).join(','))].join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function buildExcelCsvString(options: {
  reportTitle: string;
  pharmacyName: string;
  branchName: string;
  filterLabel: string;
  summaryRows?: Array<[string, string | number]>;
  headers: string[];
  rows: Array<Array<string | number>>;
  totalsRow?: Array<string | number>;
}): string {
  const toLine = (cells: Array<string | number>) => cells.map(escapeExcelCsvCell).join(',');

  const lines: string[] = [
    toLine([`${options.pharmacyName} — ${options.reportTitle}`]),
    toLine(['Branch', options.branchName, 'Report Period', options.filterLabel]),
    toLine(['Generated At', new Date().toLocaleString('en-KE'), 'Currency', 'KES']),
    '',
  ];

  if (options.summaryRows && options.summaryRows.length > 0) {
    lines.push(toLine(['EXECUTIVE SUMMARY', 'VALUE']));
    for (const [label, value] of options.summaryRows) {
      lines.push(toLine([label, value]));
    }
    lines.push('');
  }

  lines.push(toLine(options.headers));
  for (const row of options.rows) {
    lines.push(toLine(row));
  }
  if (options.totalsRow && options.totalsRow.length > 0) {
    lines.push(toLine(options.totalsRow));
  }

  return '\uFEFF' + lines.join('\r\n');
}

export function downloadExcelCsv(options: {
  filename: string;
  reportTitle: string;
  pharmacyName: string;
  branchName: string;
  filterLabel: string;
  summaryRows?: Array<[string, string | number]>;
  headers: string[];
  rows: Array<Array<string | number>>;
  totalsRow?: Array<string | number>;
}): void {
  const csvContent = buildExcelCsvString(options);
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', options.filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function computeFastMovingStock(
  sales: Array<{ status: string; items: Array<{ productId: string; qty: number; lineTotal: number }> }>,
  products: Product[],
  batches: InventoryBatch[]
) {
  const salesMap = new Map<string, { units: number; revenue: number }>();
  for (const s of sales) {
    if (s.status === 'refunded') continue;
    for (const item of s.items) {
      const prev = salesMap.get(item.productId) || { units: 0, revenue: 0 };
      prev.units += item.qty;
      prev.revenue += item.lineTotal;
      salesMap.set(item.productId, prev);
    }
  }

  return products
    .filter((p) => p.active)
    .map((p) => {
      const stat = salesMap.get(p.id) || { units: 0, revenue: 0 };
      const fefo = getFefoBatches(p.id, batches);
      const sellableStock = fefo.reduce((sum, b) => sum + b.qtyRemaining, 0);
      const nextExpiry = fefo[0]?.expiryDate || null;
      const dailyRate = stat.units > 0 ? Math.max(0.2, stat.units / 7) : 0;
      const daysOfCover = dailyRate > 0 ? Math.round(sellableStock / dailyRate) : null;
      return {
        product: p,
        unitsSold: stat.units,
        revenueKes: Number(stat.revenue.toFixed(2)),
        sellableStock,
        nextExpiry,
        daysOfCover,
      };
    })
    .sort((a, b) => b.unitsSold - a.unitsSold || b.revenueKes - a.revenueKes);
}

export interface HighMarginProductStat {
  product: Product;
  batchNumber: string;
  costPrice: number;
  sellingPrice: number;
  unitMargin: number;
  marginPct: number;
  sellableStock: number;
}

export function computeHighMarginProducts(
  products: Product[],
  batches: InventoryBatch[],
  limit = 5
): HighMarginProductStat[] {
  const results: HighMarginProductStat[] = [];

  for (const product of products) {
    if (!product.active) continue;
    const fefo = getFefoBatches(product.id, batches);
    const sellableStock = fefo.reduce((sum, b) => sum + b.qtyRemaining, 0);
    const fallbackBatches = batches
      .filter((b) => b.productId === product.id && b.status !== 'expired')
      .sort((a, b) => b.expiryDate.localeCompare(a.expiryDate));
    const currentBatch = fefo[0] || fallbackBatches[0];
    if (!currentBatch) continue;

    const costPrice = Number(currentBatch.costPrice || 0);
    const sellingPrice = Number(currentBatch.sellingPrice || product.defaultSellingPrice || 0);
    const unitMargin = Number((sellingPrice - costPrice).toFixed(2));
    const marginPct = sellingPrice > 0 ? Number(((unitMargin / sellingPrice) * 100).toFixed(1)) : 0;

    results.push({
      product,
      batchNumber: currentBatch.batchNumber,
      costPrice,
      sellingPrice,
      unitMargin,
      marginPct,
      sellableStock,
    });
  }

  return results
    .sort((a, b) => b.unitMargin - a.unitMargin || b.marginPct - a.marginPct)
    .slice(0, limit);
}

export function buildReportEmailPayload(params: {
  pharmacyName: string;
  branchName: string;
  periodLabel: string;
  dateSlug: string;
  salesCount: number;
  unitsSold: number;
  revenue: number;
  cogs: number;
  vat: number;
  grossProfit: number;
  expensesTotal: number;
  expensesCount: number;
  netProfit: number;
  dailyGoal?: number;
  topHighMargin?: HighMarginProductStat[];
  notes?: string;
}) {
  const goalLine =
    params.dailyGoal && params.dailyGoal > 0
      ? `Daily Sales Target: ${formatKES(params.revenue)} / ${formatKES(params.dailyGoal)} (${Math.min(
          999,
          Math.round((params.revenue / params.dailyGoal) * 100)
        )}%)`
      : '';

  const marginLines =
    params.topHighMargin && params.topHighMargin.length > 0
      ? [
          '',
          'Top High-Margin Products (Selling - Batch Cost):',
          ...params.topHighMargin.map(
            (m, i) =>
              `${i + 1}. ${m.product.brandName} [${m.batchNumber}] · +${formatKES(m.unitMargin)}/unit (${m.marginPct.toFixed(
                1
              )}%)`
          ),
        ]
      : [];

  const text = [
    `${params.pharmacyName} (${params.branchName}) — Financial Report`,
    `Period: ${params.periodLabel}`,
    `Generated: ${new Date().toLocaleString('en-KE')}`,
    '----------------------------------------',
    `Total Receipts: ${params.salesCount} (${params.unitsSold} units)`,
    `Total Revenue: ${formatKES(params.revenue)}`,
    `Included VAT: ${formatKES(params.vat)}`,
    `Batch Cost (COGS): ${formatKES(params.cogs)}`,
    `Gross Profit: ${formatKES(params.grossProfit)}`,
    `Operating Expenses (${params.expensesCount}): ${formatKES(params.expensesTotal)}`,
    `NET PROFIT: ${formatKES(params.netProfit)}`,
    goalLine,
    params.notes ? `Notes: ${params.notes}` : '',
    ...marginLines,
  ]
    .filter(Boolean)
    .join('\n');

  const csvContent = buildExcelCsvString({
    reportTitle: 'AUTO PROFIT & LOSS REPORT',
    pharmacyName: params.pharmacyName,
    branchName: params.branchName,
    filterLabel: params.periodLabel,
    summaryRows: [
      ['Total Receipts', params.salesCount],
      ['Total Units Sold', params.unitsSold],
      ['Gross Revenue (KES)', params.revenue.toFixed(2)],
      ['Batch Cost / COGS (KES)', params.cogs.toFixed(2)],
      ['Gross Profit (KES)', params.grossProfit.toFixed(2)],
      ['Operating Expenses (KES)', params.expensesTotal.toFixed(2)],
      ['Net Profit (KES)', params.netProfit.toFixed(2)],
    ],
    headers: ['Metric', 'Amount (KES)', 'Count / Margin'],
    rows: [
      ['Sales Revenue (VAT Inclusive)', params.revenue.toFixed(2), `${params.salesCount} receipts`],
      ['Output VAT Included', params.vat.toFixed(2), 'Tax'],
      ['Cost of Goods Sold (Batch Cost)', params.cogs.toFixed(2), `${params.unitsSold} units`],
      ['Gross Profit', params.grossProfit.toFixed(2), params.revenue > 0 ? `${((params.grossProfit / params.revenue) * 100).toFixed(1)}%` : '0.0%'],
      ['Operating Expenses', params.expensesTotal.toFixed(2), `${params.expensesCount} entries`],
      ['Net Profit', params.netProfit.toFixed(2), 'Gross - Expenses'],
    ],
  });

  return {
    subject: `${params.pharmacyName} Report (${params.periodLabel}) — Net ${formatKES(params.netProfit)}`,
    text,
    attachment: {
      filename: `bluecross-report-${params.dateSlug}.csv`,
      content: csvContent,
    },
  };
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const SAFE_HTTPS_IMAGE_RE = /^https:\/\/[^\s]+$/;

export function sanitizeProductPhotoUrl(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed.length > BLUEPRINT_LIMITS.photoUrlMax) return '';
  if (SAFE_DATA_IMAGE_RE.test(trimmed) || SAFE_HTTPS_IMAGE_RE.test(trimmed)) {
    return trimmed;
  }
  return '';
}

export function getTimeBasedGreeting(displayName?: string | null, now = new Date()): string {
  const hour = now.getHours();
  const salutation =
    hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const cleanName = String(displayName || '').trim();
  return cleanName ? `${salutation}, ${cleanName}` : salutation;
}

export function canApplySaleDiscount(role?: string | null): boolean {
  return role === 'admin' || role === 'pharmacist';
}

export function getSaleCashSummary(
  payments: Array<{ method: string; amount: number; tendered?: number; change?: number }>
): { cashTendered: number; changeGiven: number } {
  let cashTendered = 0;
  let changeGiven = 0;
  for (const p of payments) {
    if (p.method === 'cash') {
      const tendered = typeof p.tendered === 'number' && Number.isFinite(p.tendered) ? p.tendered : p.amount;
      const change =
        typeof p.change === 'number' && Number.isFinite(p.change)
          ? p.change
          : Math.max(0, Number((tendered - p.amount).toFixed(2)));
      cashTendered += tendered;
      changeGiven += change;
    }
  }
  return {
    cashTendered: Number(cashTendered.toFixed(2)),
    changeGiven: Number(changeGiven.toFixed(2)),
  };
}

export function computeShiftTotalsAfterRefund(
  shift: {
    openingFloat?: number;
    expectedCash: number;
    cashSales: number;
    mpesaSales: number;
    cardSales: number;
    insuranceSales: number;
    salesCount: number;
  },
  salePayments: Array<{ method: string; amount: number }>
) {
  let subCash = 0;
  let subMpesa = 0;
  let subCard = 0;
  let subInsurance = 0;
  for (const p of salePayments) {
    const amt = Math.max(0, Number(p.amount || 0));
    if (p.method === 'cash') subCash += amt;
    else if (p.method === 'mpesa') subMpesa += amt;
    else if (p.method === 'card') subCard += amt;
    else if (p.method === 'insurance') subInsurance += amt;
  }
  const minExpected = Math.max(0, Number(shift.openingFloat || 0));
  return {
    expectedCash: Math.max(minExpected, Number((Number(shift.expectedCash || 0) - subCash).toFixed(2))),
    cashSales: Math.max(0, Number((Number(shift.cashSales || 0) - subCash).toFixed(2))),
    mpesaSales: Math.max(0, Number((Number(shift.mpesaSales || 0) - subMpesa).toFixed(2))),
    cardSales: Math.max(0, Number((Number(shift.cardSales || 0) - subCard).toFixed(2))),
    insuranceSales: Math.max(0, Number((Number(shift.insuranceSales || 0) - subInsurance).toFixed(2))),
    salesCount: Math.max(0, Math.floor(Number(shift.salesCount || 0) - 1)),
  };
}

export const MAIN_BRANCH_ID = 'main_branch';

export function resolveBranchId(branchId?: string | null): string {
  const clean = String(branchId || '').trim();
  return clean || MAIN_BRANCH_ID;
}

export function matchesBranchFilter(
  docBranchId: string | undefined | null,
  activeBranchId: string
): boolean {
  if (!activeBranchId || activeBranchId === 'all') return true;
  return resolveBranchId(docBranchId) === activeBranchId;
}

export function matchesMedicineQuery(product: Product, rawQuery: string): boolean {
  const clean = rawQuery.trim().toLowerCase();
  if (!clean) return true;
  const tokens = clean.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;

  const searchable = [
    product.brandName,
    product.genericName,
    product.activeIngredient || '',
    product.strength || '',
    product.dosageForm,
    product.category,
    product.manufacturer || '',
    product.drugClass || '',
    product.sku,
    product.barcode || '',
    ...product.interactionTags,
  ]
    .join(' ')
    .toLowerCase();

  return tokens.every((token) => searchable.includes(token));
}

export function computeLoyaltyTier(
  lifetimeSpend: number,
  settings?: Partial<StoreSettings>
): LoyaltyTier {
  const silverMin =
    settings?.loyaltyTierSilverThreshold && settings.loyaltyTierSilverThreshold > 0
      ? settings.loyaltyTierSilverThreshold
      : 10000;
  const goldMin =
    settings?.loyaltyTierGoldThreshold && settings.loyaltyTierGoldThreshold > silverMin
      ? settings.loyaltyTierGoldThreshold
      : 50000;

  if (lifetimeSpend >= goldMin) return 'Gold';
  if (lifetimeSpend >= silverMin) return 'Silver';
  return 'Bronze';
}

export function computeLoyaltyEarned(
  grandTotal: number,
  settings?: Partial<StoreSettings>
): number {
  if (settings?.loyaltyEnabled === false) return 0;
  const rate =
    typeof settings?.loyaltyPointsPer100Kes === 'number' && settings.loyaltyPointsPer100Kes >= 0
      ? settings.loyaltyPointsPer100Kes
      : 1;
  if (rate <= 0 || grandTotal <= 0) return 0;
  return Math.max(0, Math.floor((grandTotal / 100) * rate));
}

export async function logAuditEvent(params: {
  action: string;
  category: AuditLogCategory;
  summary: string;
  entityId?: string;
  details?: string;
  staff: StaffMember;
  branchId?: string;
  businessId?: string;
}): Promise<void> {
  try {
    const id = generateDocId('log');
    await setDoc(scopedDoc(db, 'auditLogs', id, params.businessId), {
      action: sanitizeString(params.action, 80) || 'event',
      category: params.category,
      summary: sanitizeString(params.summary, 240) || 'Action recorded',
      ...(params.entityId ? { entityId: sanitizeString(params.entityId, 128) } : {}),
      ...(params.details ? { details: sanitizeString(params.details, 400) } : {}),
      actorUid: params.staff.uid,
      actorName: sanitizeString(params.staff.displayName || params.staff.email || 'Staff', 120),
      actorRole: params.staff.role,
      ...(params.branchId ? { branchId: sanitizeString(params.branchId, 128) } : {}),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Audit log write skipped:', err);
  }
}

export async function pushSystemNotification(params: {
  category: NotificationCategory;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  entityId?: string;
  branchId?: string;
  businessId?: string;
  staff: StaffMember;
}): Promise<void> {
  try {
    const id = generateDocId('ntf');
    await setDoc(scopedDoc(db, 'notifications', id, params.businessId), {
      category: params.category,
      severity: params.severity,
      title: sanitizeString(params.title, 140) || 'System Alert',
      message: sanitizeString(params.message, 400) || 'Operational alert triggered.',
      ...(params.entityId ? { entityId: sanitizeString(params.entityId, 128) } : {}),
      ...(params.branchId ? { branchId: sanitizeString(params.branchId, 128) } : {}),
      readByUids: [],
      createdByUid: params.staff.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Notification write skipped:', err);
  }
}

