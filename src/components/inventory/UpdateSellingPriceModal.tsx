import React, { useMemo, useState } from 'react';
import { runTransaction, serverTimestamp } from 'firebase/firestore';
import { Check, Tag, X } from 'lucide-react';
import { formatKES, generateDocId, logAuditEvent, sanitizeString } from '../../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../../lib/firebase';
import { resolveIndustryDefinition } from '../../lib/industryRegistry';
import { scopedDoc } from '../../lib/tenantScope';
import { computeProductCosting } from '../../lib/weightedCosting';
import type {
  InventoryBatch,
  PriceHistoryEntry,
  Product,
  StaffMember,
  StoreSettings,
} from '../../types/pharmacy';

interface UpdateSellingPriceModalProps {
  open: boolean;
  product: Product | null;
  batches: InventoryBatch[];
  priceHistory: PriceHistoryEntry[];
  settings: StoreSettings;
  staff: StaffMember;
  activeBranchId?: string;
  isOffline?: boolean;
  onClose: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

export const UpdateSellingPriceModal: React.FC<UpdateSellingPriceModalProps> = ({
  open,
  product,
  batches,
  priceHistory,
  settings,
  staff,
  activeBranchId,
  isOffline = false,
  onClose,
  onNotify,
}) => {
  const industry = useMemo(() => resolveIndustryDefinition(settings.industryId), [settings.industryId]);
  const costing = useMemo(
    () => (product ? computeProductCosting(product, batches, priceHistory) : null),
    [product, batches, priceHistory]
  );

  const [newPrice, setNewPrice] = useState(product ? String(product.defaultSellingPrice || '') : '');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  if (!open || !product || !costing) return null;

  const parsedNewPrice = Math.max(0, Math.round((Number(newPrice) || 0) * 100) / 100);
  const oldPrice = costing.currentSellingPrice;
  const projectedProfit = Math.round((parsedNewPrice - costing.weightedAvgCost) * 100) / 100;
  const projectedMargin = parsedNewPrice > 0 ? Math.round((projectedProfit / parsedNewPrice) * 1000) / 10 : 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      onNotify('Updating selling prices requires an internet connection.', 'error');
      return;
    }
    if (parsedNewPrice <= 0 || parsedNewPrice > 10_000_000) {
      onNotify('Enter a valid selling price greater than 0.', 'error');
      return;
    }
    if (Math.abs(parsedNewPrice - oldPrice) < 0.01) {
      onNotify('The new selling price matches the current selling price.', 'info');
      return;
    }

    setSaving(true);
    try {
      const today = new Date().toISOString().slice(0, 10);
      const refNo = `SP-${today.replace(/-/g, '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const histId = generateDocId('ph');

      await runTransaction(db, async (tx) => {
        const prodRef = scopedDoc(db, 'products', product.id);
        const snap = await tx.get(prodRef);
        if (!snap.exists()) throw new Error('Product no longer exists.');
        const liveOldPrice = Number((snap.data() as Product).defaultSellingPrice || 0);

        tx.update(prodRef, {
          defaultSellingPrice: parsedNewPrice,
          updatedAt: serverTimestamp(),
        });

        tx.set(scopedDoc(db, 'priceHistory', histId), {
          productId: product.id,
          productName: sanitizeString(product.brandName, 140),
          entryType: 'selling_price',
          dateStr: today,
          oldSellingPrice: liveOldPrice,
          newSellingPrice: parsedNewPrice,
          reference: refNo,
          ...(activeBranchId && activeBranchId !== 'all' ? { branchId: activeBranchId } : {}),
          ...(notes.trim() ? { notes: sanitizeString(notes.trim(), 500) } : {}),
          performedByUid: staff.uid,
          performedByName: sanitizeString(staff.displayName || staff.email || 'Staff', 120),
          createdAt: serverTimestamp(),
        });
      });

      void logAuditEvent({
        action: 'selling_price_updated',
        category: 'inventory',
        summary: `Updated selling price for ${product.brandName}: ${formatKES(oldPrice)} → ${formatKES(parsedNewPrice)}`,
        entityId: product.id,
        details: notes.trim() || `Ref: ${refNo}`,
        staff,
        branchId: activeBranchId && activeBranchId !== 'all' ? activeBranchId : undefined,
      });

      onNotify(
        `Updated selling price for ${product.brandName} to ${formatKES(parsedNewPrice)}. Historical sales remain unchanged.`,
        'success'
      );
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update selling price.';
      onNotify(msg, 'error');
      if (err && typeof err === 'object' && 'code' in err && String((err as { code?: unknown }).code).includes('permission')) {
        handleFirestoreError(err, OperationType.UPDATE, `products/${product.id}`);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Tag className="w-4 h-4 shrink-0" style={{ color: industry.primaryHex }} />
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                Update Selling Price
              </h3>
              <p className="text-[11px] text-slate-500 truncate">{product.brandName}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="p-5 space-y-4 text-xs">
            <div className="grid grid-cols-3 gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px]">
              <div>
                <div className="text-slate-500">Latest Buy</div>
                <div className="font-mono-num font-bold">{formatKES(costing.latestBuyingPrice)}</div>
              </div>
              <div>
                <div className="text-slate-500">Weighted Avg</div>
                <div className="font-mono-num font-bold">{formatKES(costing.weightedAvgCost)}</div>
              </div>
              <div>
                <div className="text-slate-500">Current Sell</div>
                <div className="font-mono-num font-bold">{formatKES(oldPrice)}</div>
              </div>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                New Selling Price per Unit (KSh) *
              </label>
              <input
                type="number"
                required
                min="0.01"
                step="0.01"
                value={newPrice}
                onChange={(e) => setNewPrice(e.target.value)}
                className="w-full px-3 py-2 font-mono-num text-sm bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </div>

            <div className="p-3 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 flex items-center justify-between">
              <div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400">Projected Gross Profit / Unit</div>
                <div
                  className={`font-mono-num font-extrabold text-sm ${
                    projectedProfit >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'
                  }`}
                >
                  {formatKES(projectedProfit)} ({projectedMargin}%)
                </div>
              </div>
              <span className="text-[10px] text-slate-500">Past sales stay locked</span>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Reason / Notes (Optional)
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Supplier price increase, promo price…"
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </div>
          </div>

          <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              style={{ backgroundColor: industry.primaryHex }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              {saving ? 'Saving…' : 'Save New Price'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
