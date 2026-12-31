import React, { useMemo, useRef, useState } from 'react';
import { serverTimestamp, writeBatch } from 'firebase/firestore';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardPaste,
  Download,
  FileSpreadsheet,
  Loader2,
  SkipForward,
  Upload,
  X,
} from 'lucide-react';
import {
  generateDocId,
  logAuditEvent,
  MAIN_BRANCH_ID,
  sanitizeString,
} from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { formatQty, parseQtyInput, roundQty } from '../lib/quantity';
import { scopedDoc } from '../lib/tenantScope';
import {
  BLUEPRINT_LIMITS,
  Branch,
  Product,
  StaffMember,
  StoreSettings,
} from '../types/pharmacy';

interface BulkProductImportModalProps {
  open: boolean;
  onClose: () => void;
  staff: StaffMember;
  settings: StoreSettings;
  products: Product[];
  branches: Branch[];
  activeBranchId: string;
  defaultCategory: string;
  defaultDosageForm: string;
  defaultUnit: string;
  defaultTaxCategory: 'exempt' | 'standard';
  itemNoun: string;
  industryId: string;
  isOffline?: boolean;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

type ImportMode = 'file' | 'paste';
type DuplicateAction = 'skip' | 'update';

interface ParsedRow {
  rowNumber: number;
  sku: string;
  barcode: string;
  brandName: string;
  genericName: string;
  category: string;
  dosageForm: string;
  strength: string;
  unitOfMeasure: string;
  manufacturer: string;
  taxCategory: 'exempt' | 'standard';
  reorderLevel: number;
  defaultSellingPrice: number;
  costPrice: number;
  openingQty: number;
  batchNumber: string;
  expiryDate: string;
  status: 'new' | 'update' | 'skip' | 'error';
  matchedProductId?: string;
  reason?: string;
}

/**
 * RFC-4180 delimiter-aware parser that handles quoted fields, escaped quotes,
 * CRLF/LF line endings, UTF-8 BOM, and tab-delimited Excel/Sheets pastes.
 */
function parseDelimitedText(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!clean.trim()) return [];

  // Detect tab vs comma using the first non-empty line
  const firstLine = clean.split('\n').find((l) => l.trim().length > 0) || '';
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const delimiter = tabCount > commaCount ? '\t' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) {
        rows.push(row);
      }
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((v) => v.length > 0)) {
    rows.push(row);
  }
  return rows;
}

function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const HEADER_ALIASES: Record<string, string[]> = {
  brandName: ['brandname', 'brand', 'productname', 'product', 'itemname', 'item', 'name', 'title'],
  genericName: ['genericname', 'generic', 'type', 'description', 'desc', 'variant', 'subtitle'],
  sku: ['sku', 'itemcode', 'code', 'productcode', 'ref'],
  barcode: ['barcode', 'ean', 'upc', 'gtin', 'barcodeno'],
  category: ['category', 'cat', 'group', 'department', 'class'],
  dosageForm: ['dosageform', 'form', 'packform', 'packtype', 'packaging', 'format'],
  strength: ['strength', 'size', 'weight', 'volume', 'spec', 'specification'],
  unitOfMeasure: ['unitofmeasure', 'unit', 'uom', 'measure', 'sellunit'],
  manufacturer: ['manufacturer', 'maker', 'supplier', 'vendor', 'company'],
  sellingPrice: ['defaultsellingprice', 'sellingprice', 'sellprice', 'retailprice', 'price', 'unitprice', 'ksp'],
  costPrice: ['costprice', 'cost', 'buyingprice', 'buyprice', 'wholesaleprice', 'unitcost'],
  openingQty: ['openingstock', 'openingqty', 'qty', 'quantity', 'stock', 'qtyreceived', 'count', 'initialstock'],
  batchNumber: ['batchnumber', 'batch', 'lotnumber', 'lot', 'lotno', 'batchno'],
  expiryDate: ['expirydate', 'expiry', 'expdate', 'exp', 'bestbefore', 'reviewdate'],
  reorderLevel: ['reorderlevel', 'reorder', 'minstock', 'minimumstock', 'alertlevel'],
  taxCategory: ['taxcategory', 'tax', 'vat', 'vattype'],
};

function findColumnIndex(headers: string[], field: keyof typeof HEADER_ALIASES): number {
  const normalized = headers.map(normalizeHeader);
  const aliases = HEADER_ALIASES[field];
  for (const alias of aliases) {
    const idx = normalized.indexOf(alias);
    if (idx >= 0) return idx;
  }
  return -1;
}

function normalizeExpiryDate(raw: string, fallback: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  // Support DD/MM/YYYY or MM/DD/YYYY (assume DD/MM/YYYY common in Kenya)
  const dmy = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) {
    const day = dmy[1].padStart(2, '0');
    const month = dmy[2].padStart(2, '0');
    const year = dmy[3];
    if (Number(month) >= 1 && Number(month) <= 12 && Number(day) >= 1 && Number(day) <= 31) {
      return `${year}-${month}-${day}`;
    }
  }
  // Support YYYY/MM/DD
  const ymd = trimmed.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (ymd) {
    return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
  }
  return fallback;
}

function defaultExpiryOneYear(): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

function parseMoney(raw: string): number {
  const cleaned = raw.replace(/[^0-9.-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
}

function generateAutoSku(index: number): string {
  const stamp = Date.now().toString(36).slice(-4).toUpperCase();
  return `IMP-${stamp}-${String(index).padStart(3, '0')}`;
}

export const BulkProductImportModal: React.FC<BulkProductImportModalProps> = ({
  open,
  onClose,
  staff,
  settings,
  products,
  branches,
  activeBranchId,
  defaultCategory,
  defaultDosageForm,
  defaultUnit,
  defaultTaxCategory,
  itemNoun,
  industryId,
  isOffline = false,
  onNotify,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<ImportMode>('file');
  const [rawText, setRawText] = useState('');
  const [fileName, setFileName] = useState('');
  const [duplicateAction, setDuplicateAction] = useState<DuplicateAction>('skip');
  const [createOpeningBatches, setCreateOpeningBatches] = useState(true);
  const [targetBranchId, setTargetBranchId] = useState(
    activeBranchId && activeBranchId !== 'all' ? activeBranchId : branches[0]?.id || MAIN_BRANCH_ID
  );
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{ done: number; total: number } | null>(null);
  const [resultSummary, setResultSummary] = useState<{
    createdProducts: number;
    updatedProducts: number;
    createdBatches: number;
    skipped: number;
    errors: number;
  } | null>(null);

  const fallbackExpiry = useMemo(() => defaultExpiryOneYear(), []);

  const parsedRows: ParsedRow[] = useMemo(() => {
    const matrix = parseDelimitedText(rawText);
    if (matrix.length < 2) return [];

    const headers = matrix[0];
    const col = {
      brandName: findColumnIndex(headers, 'brandName'),
      genericName: findColumnIndex(headers, 'genericName'),
      sku: findColumnIndex(headers, 'sku'),
      barcode: findColumnIndex(headers, 'barcode'),
      category: findColumnIndex(headers, 'category'),
      dosageForm: findColumnIndex(headers, 'dosageForm'),
      strength: findColumnIndex(headers, 'strength'),
      unitOfMeasure: findColumnIndex(headers, 'unitOfMeasure'),
      manufacturer: findColumnIndex(headers, 'manufacturer'),
      sellingPrice: findColumnIndex(headers, 'sellingPrice'),
      costPrice: findColumnIndex(headers, 'costPrice'),
      openingQty: findColumnIndex(headers, 'openingQty'),
      batchNumber: findColumnIndex(headers, 'batchNumber'),
      expiryDate: findColumnIndex(headers, 'expiryDate'),
      reorderLevel: findColumnIndex(headers, 'reorderLevel'),
      taxCategory: findColumnIndex(headers, 'taxCategory'),
    };

    const skuMap = new Map<string, Product>();
    const barcodeMap = new Map<string, Product>();
    const nameMap = new Map<string, Product>();
    for (const p of products) {
      if (p.sku) skuMap.set(p.sku.trim().toLowerCase(), p);
      if (p.barcode) barcodeMap.set(p.barcode.trim().toLowerCase(), p);
      if (p.brandName) nameMap.set(p.brandName.trim().toLowerCase(), p);
    }

    const get = (row: string[], idx: number): string => (idx >= 0 ? (row[idx] ?? '').trim() : '');

    return matrix.slice(1).map((row, idx): ParsedRow => {
      const rowNumber = idx + 2;
      const brandName = sanitizeString(get(row, col.brandName), BLUEPRINT_LIMITS.productNameMax);
      const rawGeneric = get(row, col.genericName);
      const genericName = sanitizeString(
        rawGeneric || brandName || 'General Item',
        BLUEPRINT_LIMITS.productNameMax
      );
      const rawSku = get(row, col.sku);
      const sku = sanitizeString(rawSku || generateAutoSku(idx + 1), BLUEPRINT_LIMITS.skuMax);
      const barcode = sanitizeString(get(row, col.barcode), BLUEPRINT_LIMITS.barcodeMax);
      const category = sanitizeString(
        get(row, col.category) || defaultCategory || 'General',
        BLUEPRINT_LIMITS.categoryMax
      );
      const dosageForm = sanitizeString(
        get(row, col.dosageForm) || defaultDosageForm || 'Standard',
        BLUEPRINT_LIMITS.dosageFormMax
      );
      const strength = sanitizeString(get(row, col.strength), BLUEPRINT_LIMITS.strengthMax);
      const unitOfMeasure = sanitizeString(
        get(row, col.unitOfMeasure) || defaultUnit || 'Unit',
        BLUEPRINT_LIMITS.unitMax
      );
      const manufacturer = sanitizeString(get(row, col.manufacturer), 120);

      const rawTax = get(row, col.taxCategory).toLowerCase();
      const taxCategory: 'exempt' | 'standard' =
        rawTax.includes('std') || rawTax.includes('standard') || rawTax.includes('vat') || rawTax === '16' || rawTax === '16%'
          ? 'standard'
          : rawTax.includes('exempt') || rawTax === '0' || rawTax === '0%'
          ? 'exempt'
          : defaultTaxCategory;

      const defaultSellingPrice = Math.min(10000000, parseMoney(get(row, col.sellingPrice)));
      const rawCost = get(row, col.costPrice);
      const costPrice = rawCost
        ? Math.min(10000000, parseMoney(rawCost))
        : Math.round(defaultSellingPrice * 0.65 * 100) / 100;

      const rawQty = get(row, col.openingQty);
      const parsedQty = rawQty ? parseQtyInput(rawQty) : 0;
      const openingQty =
        parsedQty !== null && parsedQty > 0 ? Math.min(1000000, roundQty(parsedQty)) : 0;

      const rawReorder = get(row, col.reorderLevel);
      const parsedReorder = rawReorder ? parseQtyInput(rawReorder) : 10;
      const reorderLevel =
        parsedReorder !== null && parsedReorder >= 0 ? Math.min(100000, roundQty(parsedReorder)) : 10;

      const batchNumber = sanitizeString(
        get(row, col.batchNumber) || `IMP-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${idx + 1}`,
        BLUEPRINT_LIMITS.batchNumberMax
      );
      const expiryDate = normalizeExpiryDate(get(row, col.expiryDate), fallbackExpiry);

      if (!brandName) {
        return {
          rowNumber,
          sku,
          barcode,
          brandName: '',
          genericName,
          category,
          dosageForm,
          strength,
          unitOfMeasure,
          manufacturer,
          taxCategory,
          reorderLevel,
          defaultSellingPrice,
          costPrice,
          openingQty,
          batchNumber,
          expiryDate,
          status: 'error',
          reason: 'Missing Product / Brand Name',
        };
      }

      if (rawQty && parsedQty === null) {
        return {
          rowNumber,
          sku,
          barcode,
          brandName,
          genericName,
          category,
          dosageForm,
          strength,
          unitOfMeasure,
          manufacturer,
          taxCategory,
          reorderLevel,
          defaultSellingPrice,
          costPrice,
          openingQty: 0,
          batchNumber,
          expiryDate,
          status: 'error',
          reason: `Invalid quantity "${rawQty}"`,
        };
      }

      const match =
        (rawSku ? skuMap.get(rawSku.trim().toLowerCase()) : undefined) ||
        (barcode ? barcodeMap.get(barcode.trim().toLowerCase()) : undefined) ||
        nameMap.get(brandName.trim().toLowerCase());

      if (match) {
        return {
          rowNumber,
          sku: match.sku,
          barcode: barcode || match.barcode || '',
          brandName,
          genericName,
          category,
          dosageForm,
          strength,
          unitOfMeasure,
          manufacturer,
          taxCategory,
          reorderLevel,
          defaultSellingPrice,
          costPrice,
          openingQty,
          batchNumber,
          expiryDate,
          status: duplicateAction === 'update' ? 'update' : 'skip',
          matchedProductId: match.id,
          reason:
            duplicateAction === 'update'
              ? `Updates existing "${match.brandName}"`
              : `Already exists (${match.sku})`,
        };
      }

      return {
        rowNumber,
        sku,
        barcode,
        brandName,
        genericName,
        category,
        dosageForm,
        strength,
        unitOfMeasure,
        manufacturer,
        taxCategory,
        reorderLevel,
        defaultSellingPrice,
        costPrice,
        openingQty,
        batchNumber,
        expiryDate,
        status: 'new',
      };
    });
  }, [
    rawText,
    products,
    duplicateAction,
    defaultCategory,
    defaultDosageForm,
    defaultUnit,
    defaultTaxCategory,
    fallbackExpiry,
  ]);

  const counts = useMemo(() => {
    let created = 0;
    let updated = 0;
    let skipped = 0;
    let errors = 0;
    let openingBatches = 0;
    for (const r of parsedRows) {
      if (r.status === 'new') {
        created++;
        if (createOpeningBatches && r.openingQty > 0) openingBatches++;
      } else if (r.status === 'update') {
        updated++;
        if (createOpeningBatches && r.openingQty > 0) openingBatches++;
      } else if (r.status === 'skip') {
        skipped++;
      } else {
        errors++;
      }
    }
    return { created, updated, skipped, errors, openingBatches, actionable: created + updated };
  }, [parsedRows, createOpeningBatches]);

  const handleDownloadTemplate = () => {
    const isPharm = industryId === 'pharmacy';
    const headers = [
      'Brand Name',
      'Generic Name',
      'SKU',
      'Barcode',
      'Category',
      'Form',
      'Strength',
      'Unit',
      'Selling Price',
      'Cost Price',
      'Opening Stock',
      'Batch Number',
      'Expiry Date',
      'Reorder Level',
      'Tax',
    ];
    const samples = isPharm
      ? [
          ['Panadol Extra', 'Paracetamol + Caffeine', 'SKU-PAN-100', '6001112223334', defaultCategory || 'Analgesic', 'Tablet', '500mg', 'Strip (10s)', '120', '78', '50', 'LOT-2026A', fallbackExpiry, '15', 'exempt'],
          ['Amoxil Syrup', 'Amoxicillin', 'SKU-AMX-200', '', defaultCategory || 'Antibiotic', 'Syrup', '125mg/5ml', 'Bottle (100ml)', '320', '210', '12.5', 'LOT-2026B', fallbackExpiry, '5', 'exempt'],
        ]
      : [
          [`Sample ${itemNoun} A`, 'Standard Variant', 'SKU-IMP-001', '6001234567890', defaultCategory || 'General', defaultDosageForm || 'Standard', '1kg', defaultUnit || 'Unit', '250', '175', '25.5', 'LOT-2026A', fallbackExpiry, '10', defaultTaxCategory],
          [`Sample ${itemNoun} B`, 'Economy Pack', 'SKU-IMP-002', '', defaultCategory || 'General', defaultDosageForm || 'Standard', '500g', defaultUnit || 'Unit', '140', '90', '40', 'LOT-2026B', fallbackExpiry, '8', defaultTaxCategory],
        ];
    const csv = [headers, ...samples]
      .map((line) => line.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bulk-import-template-${industryId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify('Downloaded CSV import template.', 'info');
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (/\.(xlsx|xls)$/i.test(file.name)) {
      onNotify(
        'Excel workbook (.xlsx/.xls) detected. Save it as CSV in Excel/Sheets (File → Save As → CSV) or copy & paste cells into the Paste tab.',
        'info'
      );
      e.target.value = '';
      return;
    }
    setFileName(file.name);
    setResultSummary(null);
    const reader = new FileReader();
    reader.onload = () => {
      setRawText(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.onerror = () => {
      onNotify('Could not read that file. Please try again.', 'error');
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleImport = async () => {
    if (counts.actionable === 0) return;
    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      onNotify('Bulk import requires an active internet connection.', 'error');
      return;
    }

    const actionableRows = parsedRows.filter((r) => r.status === 'new' || r.status === 'update');
    const resolvedBranch = branches.find((b) => b.id === targetBranchId);
    const branchId = resolvedBranch?.id || MAIN_BRANCH_ID;
    const branchName = resolvedBranch?.name || settings.branchName || 'Main Branch';

    setImporting(true);
    setResultSummary(null);

    // Build discrete write operations, then commit in safe chunks (< 200 ops per Firestore batch)
    type WriteOp =
      | { kind: 'create_product'; id: string; data: Record<string, unknown> }
      | { kind: 'update_product'; id: string; data: Record<string, unknown> }
      | { kind: 'create_batch'; id: string; data: Record<string, unknown> };

    const ops: WriteOp[] = [];
    const now = serverTimestamp();
    let createdProducts = 0;
    let updatedProducts = 0;
    let createdBatches = 0;

    for (const r of actionableRows) {
      let productId = r.matchedProductId || '';
      if (r.status === 'new') {
        productId = generateDocId('prod');
        createdProducts++;
        ops.push({
          kind: 'create_product',
          id: productId,
          data: {
            sku: r.sku,
            barcode: r.barcode,
            brandName: r.brandName,
            genericName: r.genericName,
            manufacturer: r.manufacturer,
            category: r.category,
            dosageForm: r.dosageForm,
            strength: r.strength,
            unitOfMeasure: r.unitOfMeasure,
            isRxRequired: false,
            isControlled: false,
            interactionTags: [],
            taxCategory: r.taxCategory,
            reorderLevel: r.reorderLevel,
            defaultSellingPrice: r.defaultSellingPrice,
            active: true,
            createdByUid: staff.uid,
            createdAt: now,
            updatedAt: now,
          },
        });
      } else if (r.status === 'update' && productId) {
        updatedProducts++;
        ops.push({
          kind: 'update_product',
          id: productId,
          data: {
            brandName: r.brandName,
            genericName: r.genericName,
            barcode: r.barcode,
            category: r.category,
            dosageForm: r.dosageForm,
            strength: r.strength,
            unitOfMeasure: r.unitOfMeasure,
            manufacturer: r.manufacturer,
            taxCategory: r.taxCategory,
            reorderLevel: r.reorderLevel,
            defaultSellingPrice: r.defaultSellingPrice,
            updatedAt: now,
          },
        });
      }

      if (createOpeningBatches && productId && r.openingQty > 0) {
        createdBatches++;
        ops.push({
          kind: 'create_batch',
          id: generateDocId('bat'),
          data: {
            productId,
            batchNumber: r.batchNumber,
            expiryDate: r.expiryDate,
            qtyReceived: r.openingQty,
            qtyRemaining: r.openingQty,
            costPrice: r.costPrice,
            sellingPrice: r.defaultSellingPrice,
            branchId,
            branchName: sanitizeString(branchName, BLUEPRINT_LIMITS.branchNameMax),
            status: 'active',
            createdByUid: staff.uid,
            receivedAt: now,
            updatedAt: now,
          },
        });
      }
    }

    const CHUNK_SIZE = 150;
    setImportProgress({ done: 0, total: ops.length });

    try {
      for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
        const chunk = ops.slice(i, i + CHUNK_SIZE);
        const wb = writeBatch(db);
        for (const op of chunk) {
          if (op.kind === 'create_product') {
            wb.set(scopedDoc(db, 'products', op.id), op.data);
          } else if (op.kind === 'update_product') {
            wb.update(scopedDoc(db, 'products', op.id), op.data);
          } else {
            wb.set(scopedDoc(db, 'batches', op.id), op.data);
          }
        }
        await wb.commit();
        setImportProgress({ done: Math.min(i + chunk.length, ops.length), total: ops.length });
      }

      void logAuditEvent({
        action: 'bulk_product_import',
        category: 'inventory',
        summary: `Bulk imported ${createdProducts} new, ${updatedProducts} updated ${itemNoun.toLowerCase()}(s), ${createdBatches} opening batch(es)`,
        details: `Branch: ${branchName} · Skipped: ${counts.skipped} · Errors: ${counts.errors}`,
        staff,
        branchId,
      });

      setResultSummary({
        createdProducts,
        updatedProducts,
        createdBatches,
        skipped: counts.skipped,
        errors: counts.errors,
      });
      onNotify(
        `Imported ${createdProducts} new & updated ${updatedProducts} ${itemNoun.toLowerCase()}(s) (${createdBatches} opening stock batches).`,
        'success'
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'products/bulk_import');
      onNotify('Bulk import failed before completing. Check your CSV format and try again.', 'error');
    } finally {
      setImporting(false);
    }
  };

  const resetAndClose = () => {
    setResultSummary(null);
    setImportProgress(null);
    onClose();
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center text-emerald-700 dark:text-emerald-300 shrink-0">
              <FileSpreadsheet className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                Bulk Import {itemNoun}s (CSV / Excel)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Upload a CSV file or paste rows straight from Excel or Google Sheets. Decimal opening stock supported.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Template CSV</span>
            </button>
            <button
              type="button"
              disabled={importing}
              onClick={resetAndClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1 text-xs">
          {/* Source Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex p-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setMode('file')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  mode === 'file'
                    ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Upload className="w-3.5 h-3.5" />
                Upload CSV File
              </button>
              <button
                type="button"
                onClick={() => setMode('paste')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  mode === 'paste'
                    ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                Paste from Excel / Sheets
              </button>
            </div>

            {branches.filter((b) => b.active).length > 1 && (
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                  Stock Branch:
                </span>
                <select
                  value={targetBranchId}
                  onChange={(e) => setTargetBranchId(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-800 dark:text-slate-100"
                >
                  {branches
                    .filter((b) => b.active)
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                </select>
              </div>
            )}
          </div>

          {mode === 'file' ? (
            <div
              onClick={() => fileInputRef.current?.click()}
              className="border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-blue-500 dark:hover:border-blue-400 rounded-xl p-6 text-center cursor-pointer transition-colors bg-slate-50/70 dark:bg-slate-950/50"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv,.tsv,.txt,.xlsx,.xls"
                onChange={handleFileChange}
                className="hidden"
              />
              <Upload className="w-7 h-7 mx-auto mb-2 text-blue-600 dark:text-blue-400" />
              <div className="font-semibold text-slate-800 dark:text-slate-100">
                {fileName ? `Loaded: ${fileName}` : 'Click to choose a CSV file'}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                In Excel or Google Sheets, use <span className="font-semibold">File → Save As / Download → CSV</span>, or switch to the Paste tab.
              </p>
            </div>
          ) : (
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Paste spreadsheet cells (include header row)
              </label>
              <textarea
                rows={5}
                value={rawText}
                onChange={(e) => {
                  setRawText(e.target.value);
                  setResultSummary(null);
                }}
                placeholder={'Brand Name\tSKU\tCategory\tSelling Price\tCost Price\tOpening Stock\nSample Item\tSKU-001\tGeneral\t250\t160\t12.5'}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono-num text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
              />
            </div>
          )}

          {/* Options */}
          <div className="flex flex-wrap items-center gap-4 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={createOpeningBatches}
                onChange={(e) => setCreateOpeningBatches(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <span className="font-medium text-slate-700 dark:text-slate-200">
                Create opening stock batches when Qty &gt; 0 (supports decimals like 12.5)
              </span>
            </label>
            <div className="flex items-center gap-2 ml-auto">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                Duplicates:
              </span>
              <select
                value={duplicateAction}
                onChange={(e) => setDuplicateAction(e.target.value as DuplicateAction)}
                className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-800 dark:text-slate-100"
              >
                <option value="skip">Skip existing items</option>
                <option value="update">Update existing items</option>
              </select>
            </div>
          </div>

          {/* Result Summary Banner */}
          {resultSummary && (
            <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="text-emerald-900 dark:text-emerald-200 space-y-0.5">
                <div className="font-bold">Import complete</div>
                <div className="text-[11px]">
                  Created <strong>{resultSummary.createdProducts}</strong> new, updated{' '}
                  <strong>{resultSummary.updatedProducts}</strong> existing, added{' '}
                  <strong>{resultSummary.createdBatches}</strong> opening stock batches
                  {resultSummary.skipped > 0 ? `, skipped ${resultSummary.skipped}` : ''}
                  {resultSummary.errors > 0 ? `, ${resultSummary.errors} invalid rows ignored` : ''}.
                </div>
              </div>
            </div>
          )}

          {/* Preview Summary & Table */}
          {parsedRows.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2.5 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 font-semibold">
                  {counts.created} new
                </span>
                {counts.updated > 0 && (
                  <span className="px-2.5 py-1 rounded-md bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 font-semibold">
                    {counts.updated} update
                  </span>
                )}
                {counts.openingBatches > 0 && (
                  <span className="px-2.5 py-1 rounded-md bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 font-semibold">
                    {counts.openingBatches} opening batches
                  </span>
                )}
                {counts.skipped > 0 && (
                  <span className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-semibold">
                    {counts.skipped} skipped
                  </span>
                )}
                {counts.errors > 0 && (
                  <span className="px-2.5 py-1 rounded-md bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 font-semibold">
                    {counts.errors} invalid
                  </span>
                )}
              </div>

              <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="max-h-64 overflow-auto">
                  <table className="w-full text-left border-collapse">
                    <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800/90 text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <tr>
                        <th className="py-2 px-3">Row</th>
                        <th className="py-2 px-3">Status</th>
                        <th className="py-2 px-3">Name</th>
                        <th className="py-2 px-3">SKU</th>
                        <th className="py-2 px-3">Category</th>
                        <th className="py-2 px-3 text-right">Sell</th>
                        <th className="py-2 px-3 text-right">Qty</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {parsedRows.slice(0, 100).map((r) => (
                        <tr
                          key={r.rowNumber}
                          className={
                            r.status === 'error'
                              ? 'bg-red-50/40 dark:bg-red-950/20'
                              : r.status === 'skip'
                              ? 'opacity-60'
                              : ''
                          }
                        >
                          <td className="py-2 px-3 font-mono-num text-slate-400">{r.rowNumber}</td>
                          <td className="py-2 px-3 whitespace-nowrap">
                            {r.status === 'new' && (
                              <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-semibold">
                                <CheckCircle2 className="w-3 h-3" /> New
                              </span>
                            )}
                            {r.status === 'update' && (
                              <span className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400 font-semibold">
                                <CheckCircle2 className="w-3 h-3" /> Update
                              </span>
                            )}
                            {r.status === 'skip' && (
                              <span className="inline-flex items-center gap-1 text-slate-500 font-semibold">
                                <SkipForward className="w-3 h-3" /> Skip
                              </span>
                            )}
                            {r.status === 'error' && (
                              <span
                                title={r.reason}
                                className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-semibold"
                              >
                                <AlertTriangle className="w-3 h-3" /> {r.reason || 'Error'}
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 font-semibold text-slate-900 dark:text-slate-100 max-w-[200px] truncate">
                            {r.brandName || '—'}
                          </td>
                          <td className="py-2 px-3 font-mono-num text-slate-600 dark:text-slate-300">
                            {r.sku}
                          </td>
                          <td className="py-2 px-3 text-slate-600 dark:text-slate-400 truncate max-w-[120px]">
                            {r.category}
                          </td>
                          <td className="py-2 px-3 text-right font-mono-num text-slate-800 dark:text-slate-200">
                            {r.defaultSellingPrice.toLocaleString()}
                          </td>
                          <td className="py-2 px-3 text-right font-mono-num text-slate-800 dark:text-slate-200">
                            {r.openingQty > 0 ? formatQty(r.openingQty) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {parsedRows.length > 100 && (
                  <div className="px-3 py-1.5 bg-slate-50 dark:bg-slate-800/60 text-[11px] text-slate-500 dark:text-slate-400 border-t border-slate-200 dark:border-slate-800">
                    Showing first 100 of {parsedRows.length} rows. All valid rows will be imported.
                  </div>
                )}
              </div>
            </div>
          )}

          {rawText.trim().length > 0 && parsedRows.length === 0 && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-[11px]">
              No data rows detected yet. Make sure row 1 is a header row (e.g. <code>Brand Name, SKU, Selling Price, Opening Stock</code>) followed by at least one product row.
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {importing && importProgress
              ? `Saving ${importProgress.done} / ${importProgress.total} records…`
              : counts.actionable > 0
              ? `Ready to import ${counts.actionable} ${itemNoun.toLowerCase()}(s)${
                  counts.openingBatches > 0 ? ` + ${counts.openingBatches} batches` : ''
                }.`
              : 'Load a CSV or paste rows to preview.'}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={importing}
              onClick={resetAndClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
            >
              {resultSummary ? 'Done' : 'Cancel'}
            </button>
            {!resultSummary && (
              <button
                type="button"
                disabled={importing || counts.actionable === 0}
                onClick={() => void handleImport()}
                className="inline-flex items-center gap-1.5 px-5 py-2 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                {importing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Importing…
                  </>
                ) : (
                  <>
                    <Upload className="w-3.5 h-3.5" />
                    Import {counts.actionable > 0 ? counts.actionable : ''} Items
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
