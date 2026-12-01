import React, { useEffect, useState } from 'react';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { PackagePlus, ShoppingCart, SlidersHorizontal, X } from 'lucide-react';
import { ProductCameraCapture } from './ProductCameraCapture';
import {
  daysUntilExpiry,
  formatKES,
  generateDocId,
  getFefoBatches,
  sanitizeProductPhotoUrl,
  sanitizeString,
} from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { removeSessionProgress, useSessionState } from '../lib/sessionProgress';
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
  isOffline?: boolean;
  onNewSale: (product: Product) => void;
  onGoToInventory: () => void;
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
  isOffline = false,
  onNewSale,
  onGoToInventory,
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

  const isPharmacistOrAdmin = staff.role === 'admin' || staff.role === 'pharmacist';
  const fefoBatches = getFefoBatches(product.id, batches);
  const totalSellable = fefoBatches.reduce((s, b) => s + b.qtyRemaining, 0);
  const nextBatch = fefoBatches[0];

  const handleQuickAddBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isOffline) {
      onNotify('Adding new stock batches is unavailable while offline.', 'info');
      return;
    }
    if (!isPharmacistOrAdmin) {
      onNotify('Only Pharmacists or Admins can receive new stock batches.', 'error');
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

    try {
      const wb = writeBatch(db);
      wb.set(doc(db, 'batches', batchId), {
        productId: product.id,
        batchNumber: sanitizeString(batchNumber, BLUEPRINT_LIMITS.batchNumberMax),
        expiryDate,
        qtyReceived: Math.max(1, Number(qtyReceived) || 1),
        qtyRemaining: Math.max(1, Number(qtyReceived) || 1),
        costPrice: Math.max(0, Number(costPrice) || 0),
        sellingPrice: Math.max(0, Number(sellingPrice) || 0),
        supplierId,
        status: daysUntilExpiry(expiryDate) <= 0 ? 'expired' : 'active',
        createdByUid: staff.uid,
        receivedAt: now,
        updatedAt: now,
      });

      if (safeNewPhoto !== existingPhoto) {
        wb.update(doc(db, 'products', product.id), {
          photoUrl: safeNewPhoto,
          updatedAt: now,
        });
      }

      await wb.commit();
      onNotify(`Added batch ${batchNumber} (${qtyReceived} units) to ${product.brandName}.`, 'success');
      handleCloseClean();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `batches/${batchId}`);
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
            {sanitizeProductPhotoUrl(addingStock ? photoUrl : product.photoUrl) && (
              <img
                src={sanitizeProductPhotoUrl(addingStock ? photoUrl : product.photoUrl)}
                alt={product.brandName}
                className="w-12 h-12 rounded-xl object-cover border border-slate-200 dark:border-slate-700 shrink-0 bg-slate-50 dark:bg-slate-800"
              />
            )}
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
              <span>{product.isRxRequired ? 'Rx Required' : 'Over-the-Counter (OTC)'}</span>
              <span>·</span>
              <span>{product.taxCategory === 'standard' ? 'Standard VAT 16%' : 'VAT Exempt (0%)'}</span>
              {product.isControlled && (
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
                  disabled={isOffline}
                  title={isOffline ? 'Unavailable offline' : undefined}
                  onClick={() => setAddingStock(true)}
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 disabled:opacity-50 border border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-300 text-xs font-semibold rounded-xl transition-colors cursor-pointer"
                >
                  <PackagePlus className="w-4 h-4" />
                  {isOffline ? 'Add Stock (Unavailable Offline)' : 'Add Stock (+ Receive New Batch)'}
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
                title="Product Pack Photo (Stock-In Verification)"
                subtitle="Take a picture or attach a photo while receiving this stock batch"
              />
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Batch Number *</label>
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
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Expiry Date *</label>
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
                disabled={saving || isOffline}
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
