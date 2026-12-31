import React, { useMemo, useState } from 'react';
import { serverTimestamp, writeBatch } from 'firebase/firestore';
import {
  Barcode,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Loader2,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { BarcodeAndPackageScannerModal } from './BarcodeAndPackageScannerModal';
import {
  formatKES,
  generateDocId,
  logAuditEvent,
  MAIN_BRANCH_ID,
  matchesBranchFilter,
  matchesMedicineQuery,
  resolveBranchId,
  sanitizeString,
} from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { formatQty, parseQtyInput, roundQty } from '../lib/quantity';
import { scopedDoc } from '../lib/tenantScope';
import {
  AdjustmentReason,
  BLUEPRINT_LIMITS,
  Branch,
  InventoryBatch,
  Product,
  StaffMember,
  StoreSettings,
} from '../types/pharmacy';

interface StocktakeModalProps {
  open: boolean;
  onClose: () => void;
  staff: StaffMember;
  settings: StoreSettings;
  products: Product[];
  batches: InventoryBatch[];
  branches: Branch[];
  activeBranchId: string;
  itemNoun: string;
  industryId: string;
  industryLabel: string;
  isOffline?: boolean;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

type FilterMode = 'all' | 'uncounted' | 'variance' | 'counted';

export const StocktakeModal: React.FC<StocktakeModalProps> = ({
  open,
  onClose,
  staff,
  settings,
  products,
  batches,
  branches,
  activeBranchId,
  itemNoun,
  industryId,
  industryLabel,
  isOffline = false,
  onNotify,
}) => {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [reason, setReason] = useState<AdjustmentReason>('recount');
  const [notes, setNotes] = useState('');
  // Stores raw text drafts per batchId so decimals/fractions like "1.5" or "1/2" type smoothly
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [scannerOpen, setScannerOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [confirmFillAll, setConfirmFillAll] = useState(false);

  const productById = useMemo(() => {
    const map = new Map<string, Product>();
    for (const p of products) map.set(p.id, p);
    return map;
  }, [products]);

  const branchLabel = useMemo(() => {
    if (!activeBranchId || activeBranchId === 'all') return 'All Branches';
    return branches.find((b) => b.id === activeBranchId)?.name || settings.branchName || 'Active Branch';
  }, [activeBranchId, branches, settings.branchName]);

  const stockRows = useMemo(() => {
    return batches
      .filter((b) => matchesBranchFilter(b.branchId, activeBranchId) && productById.has(b.productId))
      .map((b) => {
        const product = productById.get(b.productId)!;
        const rawDraft = drafts[b.id];
        const hasCount = rawDraft !== undefined && rawDraft.trim() !== '';
        const parsed = hasCount ? parseQtyInput(rawDraft) : null;
        const countedQty = parsed !== null && parsed >= 0 ? parsed : null;
        const isInvalid = hasCount && countedQty === null;
        const variance = countedQty !== null ? roundQty(countedQty - b.qtyRemaining) : null;
        return { batch: b, product, rawDraft: rawDraft ?? '', countedQty, isInvalid, variance };
      })
      .sort((a, b) => {
        const nameCmp = a.product.brandName.localeCompare(b.product.brandName);
        if (nameCmp !== 0) return nameCmp;
        return a.batch.expiryDate.localeCompare(b.batch.expiryDate);
      });
  }, [batches, activeBranchId, productById, drafts]);

  const filteredRows = useMemo(() => {
    const q = search.trim();
    return stockRows.filter((row) => {
      if (filter === 'uncounted' && row.countedQty !== null) return false;
      if (filter === 'counted' && row.countedQty === null) return false;
      if (filter === 'variance' && (row.variance === null || Math.abs(row.variance) < 0.0005)) return false;
      if (!q) return true;
      const lower = q.toLowerCase();
      return (
        matchesMedicineQuery(row.product, q) ||
        row.batch.batchNumber.toLowerCase().includes(lower) ||
        (row.product.barcode || '').toLowerCase().includes(lower)
      );
    });
  }, [stockRows, filter, search]);

  const summary = useMemo(() => {
    let counted = 0;
    let changed = 0;
    let invalid = 0;
    let netUnits = 0;
    let costImpact = 0;
    for (const r of stockRows) {
      if (r.isInvalid) invalid++;
      if (r.countedQty !== null) {
        counted++;
        if (r.variance !== null && Math.abs(r.variance) >= 0.0005) {
          changed++;
          netUnits += r.variance;
          costImpact += r.variance * (r.batch.costPrice || 0);
        }
      }
    }
    return {
      totalBatches: stockRows.length,
      counted,
      changed,
      invalid,
      netUnits: roundQty(netUnits),
      costImpact: Math.round(costImpact * 100) / 100,
    };
  }, [stockRows]);

  const setBatchCount = (batchId: string, val: string) => {
    setDrafts((prev) => ({ ...prev, [batchId]: val }));
  };

  const handleBarcodeDetected = (code: string) => {
    setScannerOpen(false);
    const trimmed = code.trim();
    if (!trimmed) return;
    setSearch(trimmed);
    setFilter('all');
    const hitCount = stockRows.filter(
      (r) =>
        (r.product.barcode || '').toLowerCase() === trimmed.toLowerCase() ||
        r.product.sku.toLowerCase() === trimmed.toLowerCase() ||
        r.batch.batchNumber.toLowerCase() === trimmed.toLowerCase()
    ).length;
    if (hitCount > 0) {
      onNotify(`Found ${hitCount} batch(es) for "${trimmed}". Enter your physical count.`, 'success');
    } else {
      onNotify(`No batches matched "${trimmed}".`, 'info');
    }
  };

  const handleFillUncountedMatch = () => {
    setDrafts((prev) => {
      const next = { ...prev };
      for (const r of stockRows) {
        if (next[r.batch.id] === undefined || next[r.batch.id].trim() === '') {
          next[r.batch.id] = formatQty(r.batch.qtyRemaining);
        }
      }
      return next;
    });
    setConfirmFillAll(false);
    onNotify('Pre-filled uncounted batches to match system quantities.', 'info');
  };

  const handleApplyStocktake = async () => {
    if (summary.invalid > 0) {
      onNotify('Fix invalid count entries before applying the stocktake.', 'error');
      return;
    }
    const changes = stockRows.filter(
      (r) => r.countedQty !== null && r.variance !== null && Math.abs(r.variance) >= 0.0005
    );
    if (changes.length === 0) {
      onNotify('No variance adjustments to apply.', 'info');
      return;
    }
    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      onNotify('Applying a stocktake requires an active internet connection.', 'error');
      return;
    }

    setApplying(true);
    const now = serverTimestamp();
    const cleanNote = sanitizeString(
      notes.trim() || `Physical stocktake (${branchLabel})`,
      BLUEPRINT_LIMITS.adjNotesMax
    );

    // 2 writes per changed batch (update batch + create stockAdjustment) -> chunk 75 batches (150 ops)
    const CHUNK = 75;
    try {
      for (let i = 0; i < changes.length; i += CHUNK) {
        const chunk = changes.slice(i, i + CHUNK);
        const wb = writeBatch(db);
        for (const r of chunk) {
          const b = r.batch;
          const counted = roundQty(r.countedQty!);
          const delta = roundQty(counted - b.qtyRemaining);
          const nextQtyReceived =
            counted > b.qtyReceived ? counted : b.qtyReceived;
          const nextStatus =
            reason === 'expired_writeoff' && counted === 0 ? 'expired' : b.status;

          const batchUpdate: Record<string, unknown> = {
            qtyRemaining: counted,
            status: nextStatus,
            updatedAt: now,
          };
          // Keep Firestore rule qtyRemaining <= qtyReceived satisfied on surplus recounts
          if (nextQtyReceived !== b.qtyReceived) {
            batchUpdate.qtyReceived = nextQtyReceived;
          }
          wb.update(scopedDoc(db, 'batches', b.id), batchUpdate);

          const batchBrId = resolveBranchId(b.branchId);
          const batchBrName =
            b.branchName || branches.find((br) => br.id === batchBrId)?.name || 'Main Branch';

          wb.set(scopedDoc(db, 'stockAdjustments', generateDocId('adj')), {
            productId: r.product.id,
            productName: sanitizeString(r.product.brandName, BLUEPRINT_LIMITS.productNameMax),
            batchId: b.id,
            batchNumber: b.batchNumber,
            branchId: batchBrId,
            branchName: sanitizeString(batchBrName, BLUEPRINT_LIMITS.branchNameMax),
            qtyDelta: Math.max(-100000, Math.min(100000, delta)),
            reason,
            notes: cleanNote,
            performedByUid: staff.uid,
            performedByName: sanitizeString(staff.displayName, BLUEPRINT_LIMITS.displayNameMax),
            createdAt: now,
          });
        }
        await wb.commit();
      }

      void logAuditEvent({
        action: 'stocktake_applied',
        category: 'inventory',
        summary: `Stocktake applied on ${changes.length} batch(es) (net ${summary.netUnits > 0 ? `+${summary.netUnits}` : summary.netUnits} units)`,
        details: `Branch: ${branchLabel} · Reason: ${reason} · Cost impact: ${formatKES(summary.costImpact)}`,
        staff,
        branchId: activeBranchId !== 'all' ? activeBranchId : MAIN_BRANCH_ID,
      });

      onNotify(
        `Applied stocktake adjustments to ${changes.length} batch(es) (net ${
          summary.netUnits > 0 ? `+${summary.netUnits}` : summary.netUnits
        } units).`,
        'success'
      );
      setDrafts({});
      setNotes('');
      setSearch('');
      onClose();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'stocktake_apply');
      onNotify('Failed to apply stocktake changes. Please retry.', 'error');
    } finally {
      setApplying(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-5xl max-h-[94vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 flex items-center justify-center text-blue-700 dark:text-blue-300 shrink-0">
              <ClipboardCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                Live Physical Stocktake ({branchLabel})
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Count shelves using decimals or fractions (e.g. 2.5, 1/2). Only changed batches are adjusted on apply.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={applying}
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Summary KPI Strip */}
        <div className="px-5 py-2.5 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-3 text-xs shrink-0">
          <span className="text-slate-600 dark:text-slate-300">
            Counted: <strong className="font-mono-num text-slate-900 dark:text-white">{summary.counted}</strong> /{' '}
            <span className="font-mono-num">{summary.totalBatches}</span> batches
          </span>
          <span className="text-slate-300 dark:text-slate-700">·</span>
          <span className="text-slate-600 dark:text-slate-300">
            Variances: <strong className="font-mono-num text-amber-600 dark:text-amber-400">{summary.changed}</strong>
          </span>
          <span className="text-slate-300 dark:text-slate-700">·</span>
          <span className="text-slate-600 dark:text-slate-300">
            Net Units:{' '}
            <strong
              className={`font-mono-num ${
                summary.netUnits > 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : summary.netUnits < 0
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-slate-900 dark:text-white'
              }`}
            >
              {summary.netUnits > 0 ? `+${formatQty(summary.netUnits)}` : formatQty(summary.netUnits)}
            </strong>
          </span>
          <span className="text-slate-300 dark:text-slate-700">·</span>
          <span className="text-slate-600 dark:text-slate-300">
            Cost Impact:{' '}
            <strong
              className={`font-mono-num ${
                summary.costImpact > 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : summary.costImpact < 0
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-slate-900 dark:text-white'
              }`}
            >
              {summary.costImpact > 0 ? `+${formatKES(summary.costImpact)}` : formatKES(summary.costImpact)}
            </strong>
          </span>
        </div>

        {/* Search + Filter Controls */}
        <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2.5 shrink-0">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`Search ${itemNoun.toLowerCase()}, SKU, barcode, or batch…`}
              className="w-full pl-9 pr-20 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-[4.6rem] top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 px-2 py-1 rounded-md bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 text-blue-700 dark:text-blue-300 text-[11px] font-semibold cursor-pointer"
            >
              <Barcode className="w-3 h-3" />
              Scan
            </button>
          </div>

          <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px]">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'uncounted', label: 'Uncounted' },
                { id: 'counted', label: 'Counted' },
                { id: 'variance', label: 'Variance' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilter(opt.id)}
                className={`px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer ${
                  filter === opt.id
                    ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {!confirmFillAll ? (
            <button
              type="button"
              onClick={() => setConfirmFillAll(true)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              Fill Uncounted = System
            </button>
          ) : (
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleFillUncountedMatch}
                className="px-2.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-semibold cursor-pointer"
              >
                Confirm Fill
              </button>
              <button
                type="button"
                onClick={() => setConfirmFillAll(false)}
                className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}

          {summary.counted > 0 && (
            <button
              type="button"
              onClick={() => setDrafts({})}
              title="Clear all entered counts"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-slate-500 hover:text-red-600 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Reset
            </button>
          )}
        </div>

        {/* Batch Count Table */}
        <div className="flex-1 overflow-auto">
          {filteredRows.length === 0 ? (
            <div className="py-14 text-center text-xs text-slate-500 dark:text-slate-400">
              No batches match the current search or filter.
            </div>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800/95 text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 z-10">
                <tr>
                  <th className="py-2.5 px-4">{itemNoun} / Batch</th>
                  <th className="py-2.5 px-3 text-right">System</th>
                  <th className="py-2.5 px-3 text-center w-44">Physical Count</th>
                  <th className="py-2.5 px-3 text-right">Variance</th>
                  <th className="py-2.5 px-4 text-right hidden sm:table-cell">Cost Impact</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredRows.map(({ batch: b, product: p, rawDraft, countedQty, isInvalid, variance }) => {
                  const hasVariance = variance !== null && Math.abs(variance) >= 0.0005;
                  const rowImpact = hasVariance ? Math.round(variance * (b.costPrice || 0) * 100) / 100 : 0;
                  return (
                    <tr
                      key={b.id}
                      className={
                        isInvalid
                          ? 'bg-red-50/50 dark:bg-red-950/20'
                          : hasVariance
                          ? 'bg-amber-50/40 dark:bg-amber-950/15'
                          : countedQty !== null
                          ? 'bg-emerald-50/30 dark:bg-emerald-950/10'
                          : ''
                      }
                    >
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {p.brandName}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
                          Batch {b.batchNumber} · Exp {b.expiryDate}
                          {p.barcode ? ` · ${p.barcode}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {formatQty(b.qtyRemaining)}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center justify-center gap-1.5">
                          <input
                            type="text"
                            inputMode="decimal"
                            value={rawDraft}
                            onChange={(e) => setBatchCount(b.id, e.target.value)}
                            placeholder="e.g. 12.5"
                            aria-label={`Count for ${p.brandName} batch ${b.batchNumber}`}
                            className={`w-24 px-2.5 py-1.5 rounded-lg border text-right font-mono-num text-xs bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 ${
                              isInvalid
                                ? 'border-red-400 focus:ring-red-400/30'
                                : hasVariance
                                ? 'border-amber-400 focus:ring-amber-400/30'
                                : countedQty !== null
                                ? 'border-emerald-400 focus:ring-emerald-400/30'
                                : 'border-slate-200 dark:border-slate-700 focus:ring-blue-500/30'
                            }`}
                          />
                          <button
                            type="button"
                            onClick={() => setBatchCount(b.id, formatQty(b.qtyRemaining))}
                            title="Matches system quantity"
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 text-slate-500 hover:text-emerald-700 dark:hover:text-emerald-400 cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num font-bold whitespace-nowrap">
                        {isInvalid ? (
                          <span className="text-red-600 dark:text-red-400 text-[11px]">Invalid</span>
                        ) : variance === null ? (
                          <span className="text-slate-300 dark:text-slate-600">—</span>
                        ) : !hasVariance ? (
                          <span className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400 text-[11px]">
                            <CheckCircle2 className="w-3 h-3" /> 0
                          </span>
                        ) : (
                          <span
                            className={
                              variance > 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                            }
                          >
                            {variance > 0 ? `+${formatQty(variance)}` : formatQty(variance)}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-num text-[11px] hidden sm:table-cell whitespace-nowrap">
                        {hasVariance ? (
                          <span
                            className={
                              rowImpact > 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                            }
                          >
                            {rowImpact > 0 ? `+${formatKES(rowImpact)}` : formatKES(rowImpact)}
                          </span>
                        ) : (
                          <span className="text-slate-300 dark:text-slate-600">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Footer / Apply Bar */}
        <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={reason}
              onChange={(e) => setReason(e.target.value as AdjustmentReason)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-800 dark:text-slate-100"
            >
              <option value="recount">Physical Stock Recount</option>
              <option value="damaged">Damaged / Breakage</option>
              <option value="expired_writeoff">Expired Write-Off</option>
            </select>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Audit note (optional)…"
              className="w-48 sm:w-64 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-100"
            />
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={applying}
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={applying || summary.changed === 0 || summary.invalid > 0}
              onClick={() => void handleApplyStocktake()}
              className="inline-flex items-center gap-1.5 px-5 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
            >
              {applying ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Applying…
                </>
              ) : (
                <>
                  <ClipboardCheck className="w-3.5 h-3.5" />
                  Apply {summary.changed > 0 ? `${summary.changed} ` : ''}Adjustment{summary.changed === 1 ? '' : 's'}
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      <BarcodeAndPackageScannerModal
        open={scannerOpen}
        initialMode="barcode"
        allowModeSwitch={false}
        allowPackageScan={false}
        industryId={industryId}
        industryLabel={industryLabel}
        itemNoun={itemNoun}
        onClose={() => setScannerOpen(false)}
        onBarcodeDetected={handleBarcodeDetected}
        onNotify={onNotify}
      />
    </div>
  );
};
