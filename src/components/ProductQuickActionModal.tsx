import React, { useEffect, useState } from 'react';
import { serverTimestamp, writeBatch } from 'firebase/firestore';
import { PackagePlus, ShoppingCart, SlidersHorizontal, X } from 'lucide-react';
import { ProductCameraCapture } from './ProductCameraCapture';
import { ProductImage } from './ProductMedia';
import {
  daysUntilExpiry,
  formatKES,
  generateDocId,
  getFefoBatches,
  logAuditEvent,
  MAIN_BRANCH_ID,
  sanitizeProductPhotoUrl,
  sanitizeString,
} from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { isNetworkOrOfflineError, OfflineQueuedOp } from '../lib/offlineCache';
import { scopedDoc } from '../lib/tenantScope';
import { removeSessionProgress, useSessionState } from '../lib/sessionProgress';
import { getIndustryCatalogConfig, type IndustryId, resolveIndustryDefinition } from '../lib/industryRegistry';
import {
  BLUEPRINT_LIMITS,
  InventoryBatch,
  Product,
  StaffMember,
  Supplier,
} from '../types/pharmacy';

interface ProductQuickActionModalProps {
  product: Product;
  batches: InventoryBatch[];
  suppliers: Supplier[];
  staff: StaffMember;
  activeBranchId?: string;
  activeBranchName?: string;
  industryId?: IndustryId;
  isOffline?: boolean;
  onNewSale: (product: Product) => void;
  onGoToInventory: () => void;
  onQueueOfflineOp?: (op: OfflineQueuedOp) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  onClose: () => void;
}

const DEFAULT_EXPIRY = () => {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 1);
  return d.toISOString().slice(0, 10);
};

const QUICK_ACTION_KEYS = [
  'quick_action_pid',
  'quick_action_adding',
  'quick_action_batch',
  'quick_action_expiry',
  'quick_action_qty',
  'quick_action_cost',
  'quick_action_sell',
  'quick_action_sup',
  'quick_action_photo',
];

export const ProductQuickActionModal: React.FC<ProductQuickActionModalProps> = ({
  product,
  batches,
  suppliers,
  staff,
  activeBranchId = MAIN_BRANCH_ID,
  activeBranchName = 'Main Branch',
  industryId,
  isOffline = false,
  onNewSale,
  onGoToInventory,
  onQueueOfflineOp,
  onNotify,
  onClose,
}) => {
  const [sessionPid, setSessionPid] = useSessionState<string>('quick_action_pid', product.id);
  const [addingStock, setAddingStock] = useSessionState<boolean>('quick_action_adding', false);
  const [batchNumber, setBatchNumber] = useSessionState<string>(
    'quick_action_batch',
    () => `LOT-${Math.floor(10000 + Math.random() * 90000)}`
  );
  const [expiryDate, setExpiryDate] = useSessionState<string>('quick_action_expiry', DEFAULT_EXPIRY);
  const [qtyReceived, setQtyReceived] = useSessionState<number>('quick_action_qty', 30);
  const [costPrice, setCostPrice] = useSessionState<number>('quick_action_cost', () =>
    Math.round(product.defaultSellingPrice * 0.65)
  );
  const [sellingPrice, setSellingPrice] = useSessionState<number>(
    'quick_action_sell',
    product.defaultSellingPrice
  );
  const [supplierId, setSupplierId] = useSessionState<string>(
    'quick_action_sup',
    suppliers[0]?.id || ''
  );
  const [photoUrl, setPhotoUrl] = useSessionState<string>('quick_action_photo', () =>
    sanitizeProductPhotoUrl(product.photoUrl)
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (sessionPid !== product.id) {
      setSessionPid(product.id);
      setAddingStock(false);
      setBatchNumber(`LOT-${Math.floor(10000 + Math.random() * 90000)}`);
      setExpiryDate(DEFAULT_EXPIRY());
      setQtyReceived(30);
      setCostPrice(Math.round(product.defaultSellingPrice * 0.65));
      setSellingPrice(product.defaultSellingPrice);
      setSupplierId(suppliers[0]?.id || '');
      setPhotoUrl(sanitizeProductPhotoUrl(product.photoUrl));
    }
  }, [
    product.id,
    product.defaultSellingPrice,
    product.photoUrl,
    suppliers,
    sessionPid,
    setSessionPid,
    setAddingStock,
    setBatchNumber,
    setExpiryDate,
    setQtyReceived,
    setCostPrice,
    setSellingPrice,
    setSupplierId,
    setPhotoUrl,
  ]);

  const handleCloseClean = () => {
    QUICK_ACTION_KEYS.forEach(removeSessionProgress);
    onClose();
  };

  const activeIndustry = resolveIndustryDefinition(industryId);
  const catalogCfg = getIndustryCatalogConfig(activeIndustry.id);
  const isPharmacy = catalogCfg.isPharmacy;
  const managerNoun = catalogCfg.managerNoun;

  const isPharmacistOrAdmin = staff.role === 'admin' || staff.role === 'pharmacist';
  const fefoBatches = getFefoBatches(product.id, batches);
  const totalSellable = fefoBatches.reduce((s, b) => s + b.qtyRemaining, 0);
  const nextBatch = fefoBatches[0];

  const handleQuickAddBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isPharmacistOrAdmin) {
      onNotify(`Only ${managerNoun}s or Admins can receive new stock batches.`, 'error');
      return;
    }
    if (!BLUEPRINT_LIMITS.expiryPattern.test(expiryDate)) {
      onNotify('Expiry date must be YYYY-MM-DD.', 'error');
      return;
    }

    setSaving(true);
    const batchId = generateDocId('bat');
    const now = serverTimestamp();
    const safeNewPhoto = sanitizeProductPhotoUrl(photoUrl);
    const existingPhoto = sanitizeProductPhotoUrl(product.photoUrl);
    const cleanBatchNumber = sanitizeString(batchNumber, BLUEPRINT_LIMITS.batchNumberMax);
    const cleanBranchName = sanitizeString(activeBranchName, BLUEPRINT_LIMITS.branchNameMax);
    const safeQty = Math.max(1, Number(qtyReceived) || 1);
    const safeCost = Math.max(0, Number(costPrice) || 0);
    const safeSell = Math.max(0, Number(sellingPrice) || 0);
    const batchStatus: 'active' | 'expired' = daysUntilExpiry(expiryDate) <= 0 ? 'expired' : 'active';

    const queueBatchOffline = () => {
      if (!onQueueOfflineOp) {
        onNotify('Offline batch queueing is unavailable right now.', 'error');
        return;
      }
      onQueueOfflineOp({
        id: generateDocId('qop'),
        type: 'batch_receive',
        createdAtIso: new Date().toISOString(),
        batchId,
        productId: product.id,
        batchNumber: cleanBatchNumber,
        expiryDate,
        qtyReceived: safeQty,
        costPrice: safeCost,
        sellingPrice: safeSell,
        supplierId,
        branchId: activeBranchId,
        branchName: cleanBranchName,
        status: batchStatus,
        createdByUid: staff.uid,
        ...(safeNewPhoto !== existingPhoto ? { updatedProductPhotoUrl: safeNewPhoto } : {}),
      });
      onNotify(`Offline Mode: Batch ${cleanBatchNumber} (${safeQty} units) queued locally for sync.`, 'info');
      handleCloseClean();
    };

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queueBatchOffline();
      setSaving(false);
      return;
    }

    try {
      const wb = writeBatch(db);
      wb.set(scopedDoc(db, 'batches', batchId), {
        productId: product.id,
        batchNumber: cleanBatchNumber,
        expiryDate,
        qtyReceived: safeQty,
        qtyRemaining: safeQty,
        costPrice: safeCost,
        sellingPrice: safeSell,
        supplierId,
        branchId: activeBranchId,
        branchName: cleanBranchName,
        status: batchStatus,
        createdByUid: staff.uid,
        receivedAt: now,
        updatedAt: now,
      });

      if (safeNewPhoto !== existingPhoto) {
        wb.update(scopedDoc(db, 'products', product.id), {
          photoUrl: safeNewPhoto,
          updatedAt: now,
        });
      }

      await wb.commit();
      void logAuditEvent({
        action: 'receive_batch',
        category: 'inventory',
        summary: `Received ${safeQty} units of ${product.brandName} (Batch ${cleanBatchNumber}) at ${activeBranchName}`,
        entityId: batchId,
        staff,
        branchId: activeBranchId,
      });
      onNotify(`Added batch ${cleanBatchNumber} (${safeQty} units) to ${product.brandName}.`, 'success');
      handleCloseClean();
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queueBatchOffline();
      } else {
        handleFirestoreError(error, OperationType.CREATE, `batches/${batchId}`);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div
        className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full ${
          addingStock ? 'max-w-lg' : 'max-w-md'
        } overflow-hidden shadow-xl transition-all`}
      >
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <ProductImage
              product={{ ...product, photoUrl: addingStock ? photoUrl : product.photoUrl }}
              objectFit="contain"
              className="w-12 h-12 rounded-xl border border-slate-200 dark:border-slate-700 p-0.5 shrink-0"
            />
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-mono-num font-semibold text-blue-700 dark:text-blue-400 break-words">
                {product.sku} · {product.category}
              </div>
              <h3 className="text-base font-display font-extrabold text-slate-900 dark:text-slate-100 mt-0.5 leading-snug break-words">
                {product.brandName}
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed break-words">
                {product.genericName}{product.strength ? ` · ${product.strength}` : ''} · {product.unitOfMeasure}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleCloseClean}
            className="p-1.5 shrink-0 text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {!addingStock ? (
          <div className="p-6 space-y-5">
            {/* Live Clinical & Stock Snapshot */}
            <div className="grid grid-cols-3 gap-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 text-center">
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Retail Price</div>
                <div className="font-mono-num text-sm font-bold text-blue-700 dark:text-blue-400 mt-0.5">
                  {formatKES(nextBatch?.sellingPrice || product.defaultSellingPrice)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Sellable Qty</div>
                <div className={`font-mono-num text-sm font-bold mt-0.5 ${totalSellable <= product.reorderLevel ? 'text-amber-600' : 'text-emerald-600'}`}>
                  {totalSellable}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Next Expiry</div>
                <div className="font-mono-num text-xs font-semibold text-slate-800 dark:text-slate-200 mt-1">
                  {nextBatch ? nextBatch.expiryDate : 'None'}
                </div>
              </div>
            </div>

            <div className="text-xs text-slate-600 dark:text-slate-400 flex flex-wrap gap-2">
              {isPharmacy && (
                <>
                  <span>{product.isRxRequired ? 'Rx Required' : 'Over-the-Counter (OTC)'}</span>
                  <span>·</span>
                </>
              )}
              <span>{product.taxCategory === 'standard' ? 'Standard VAT 16%' : catalogCfg.exemptLabel}</span>
              {isPharmacy && product.isControlled && (
                <>
                  <span>·</span>
                  <span className="font-semibold text-red-600">Controlled Schedule</span>
                </>
              )}
            </div>

            {/* Direct Prompt Actions: New Sale & Add Stock */}
            <div className="space-y-2.5">
              <button
                type="button"
                disabled={totalSellable === 0}
                onClick={() => {
                  onNewSale(product);
                  handleCloseClean();
                }}
                className="w-full flex items-center justify-center gap-2 py-3 px-4 bg-blue-700 hover:bg-blue-800 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 text-white text-sm font-semibold rounded-xl transition-colors cursor-pointer"
              >
                <ShoppingCart className="w-4 h-4" />
                {totalSellable > 0 ? 'New Sale — Add to Counter Cart' : 'Out of Stock for Sale'}
              </button>

              {isPharmacistOrAdmin && (
                <button
                  type="button"
                  onClick={() => setAddingStock(true)}
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 border border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-300 text-xs font-semibold rounded-xl transition-colors cursor-pointer"
                >
                  <PackagePlus className="w-4 h-4" />
                  Add Stock (+ Receive New Batch)
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  onGoToInventory();
                  handleCloseClean();
                }}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-medium rounded-xl transition-colors cursor-pointer"
              >
                <SlidersHorizontal className="w-4 h-4" />
                Inspect All Batches in Stock View
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleQuickAddBatch} className="flex flex-col">
            <div className="p-6 space-y-3 text-xs max-h-[68vh] overflow-y-auto">
              <ProductCameraCapture
                value={photoUrl}
                onChange={setPhotoUrl}
                onNotify={onNotify}
                title={isPharmacy ? 'Product Pack Photo (Stock-In Verification)' : `${activeIndustry.itemNoun} Photo (Stock-In Verification)`}
                subtitle="Take a picture or attach a photo while receiving this stock lot"
              />
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isPharmacy ? 'Batch Number *' : 'Lot / Reference Number *'}
                </label>
                <input
                  type="text"
                  required
                  value={batchNumber}
                  onChange={(e) => setBatchNumber(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {isPharmacy ? 'Expiry Date *' : 'Expiry / Warranty Review Date *'}
                  </label>
                  <input
                    type="date"
                    required
                    value={expiryDate}
                    onChange={(e) => setExpiryDate(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Qty Received *</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={qtyReceived}
                    onChange={(e) => setQtyReceived(Number(e.target.value))}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Cost Price (KES)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    required
                    value={costPrice}
                    onChange={(e) => setCostPrice(Number(e.target.value))}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Selling Price (KES)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    required
                    value={sellingPrice}
                    onChange={(e) => setSellingPrice(Number(e.target.value))}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Supplier</label>
                <select
                  value={supplierId}
                  onChange={(e) => setSupplierId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
                >
                  <option value="">Direct / Unspecified</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddingStock(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                {saving ? 'Saving…' : 'Commit New Batch'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
