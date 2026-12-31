import React, { useMemo, useState } from 'react';
import { runTransaction, serverTimestamp } from 'firebase/firestore';
import { ArrowRight, Calculator, Check, PackagePlus, Plus, TrendingDown, TrendingUp, X } from 'lucide-react';
import {
  formatKES,
  generateDocId,
  logAuditEvent,
  MAIN_BRANCH_ID,
  sanitizeString,
} from '../../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../../lib/firebase';
import {
  getIndustryCatalogConfig,
  resolveIndustryDefinition,
} from '../../lib/industryRegistry';
import { roundQty } from '../../lib/quantity';
import { scopedDoc } from '../../lib/tenantScope';
import {
  calculateWeightedAverageCost,
  computeProductCosting,
} from '../../lib/weightedCosting';
import type {
  Branch,
  InventoryBatch,
  PriceHistoryEntry,
  Product,
  StaffMember,
  StoreSettings,
  Supplier,
} from '../../types/pharmacy';

interface ReceiveStockCostingModalProps {
  open: boolean;
  initialProduct?: Product | null;
  products: Product[];
  batches: InventoryBatch[];
  priceHistory: PriceHistoryEntry[];
  suppliers: Supplier[];
  branches: Branch[];
  activeBranchId: string;
  settings: StoreSettings;
  staff: StaffMember;
  isOffline?: boolean;
  onClose: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

function defaultExpiryDate(yearsAhead = 2): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() + yearsAhead);
  return d.toISOString().slice(0, 10);
}

export const ReceiveStockCostingModal: React.FC<ReceiveStockCostingModalProps> = ({
  open,
  initialProduct = null,
  products,
  batches,
  priceHistory,
  suppliers,
  branches,
  activeBranchId,
  settings,
  staff,
  isOffline = false,
  onClose,
  onNotify,
}) => {
  const industry = useMemo(() => resolveIndustryDefinition(settings.industryId), [settings.industryId]);
  const catCfg = useMemo(() => getIndustryCatalogConfig(industry.id), [industry.id]);

  const [mode, setMode] = useState<'existing' | 'new'>(initialProduct ? 'existing' : products.length > 0 ? 'existing' : 'new');
  const [selectedProductId, setSelectedProductId] = useState<string>(initialProduct?.id || products[0]?.id || '');
  const [productSearch, setProductSearch] = useState('');

  // New product inline fields (only used when mode === 'new')
  const [newName, setNewName] = useState('');
  const [newVariant, setNewVariant] = useState('');
  const [newCategory, setNewCategory] = useState(catCfg.defaultCategory);
  const [newUnit, setNewUnit] = useState(catCfg.defaultUnit);
  const [newReorder, setNewReorder] = useState(Number(settings.lowStockDefaultThreshold || 10));

  // Receipt fields
  const [qtyReceived, setQtyReceived] = useState('');
  const [buyingPrice, setBuyingPrice] = useState(
    initialProduct
      ? String(computeProductCosting(initialProduct, batches, priceHistory, [], suppliers).latestBuyingPrice || '')
      : ''
  );
  const [updateSellingPriceFlag, setUpdateSellingPriceFlag] = useState(false);
  const [newSellingPrice, setNewSellingPrice] = useState(
    initialProduct ? String(initialProduct.defaultSellingPrice || '') : ''
  );
  const [supplierId, setSupplierId] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [expiryDate, setExpiryDate] = useState(() => defaultExpiryDate(2));
  const [branchId, setBranchId] = useState(
    activeBranchId && activeBranchId !== 'all' ? activeBranchId : branches[0]?.id || MAIN_BRANCH_ID
  );
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const selectedProduct = useMemo(
    () => (mode === 'existing' ? products.find((p) => p.id === selectedProductId) || null : null),
    [mode, products, selectedProductId]
  );

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    const list = products.filter((p) => p.active !== false);
    if (!q) return list.slice(0, 100);
    return list
      .filter(
        (p) =>
          p.brandName.toLowerCase().includes(q) ||
          (p.sku || '').toLowerCase().includes(q) ||
          (p.barcode || '').toLowerCase().includes(q)
      )
      .slice(0, 100);
  }, [products, productSearch]);

  const currentCosting = useMemo(() => {
    if (!selectedProduct) return null;
    return computeProductCosting(selectedProduct, batches, priceHistory, [], suppliers);
  }, [selectedProduct, batches, priceHistory, suppliers]);

  const preview = useMemo(() => {
    const qtyNum = Number(qtyReceived) || 0;
    const buyNum = Number(buyingPrice) || 0;
    return calculateWeightedAverageCost(
      currentCosting?.availableQty ?? 0,
      currentCosting?.weightedAvgCost ?? 0,
      qtyNum,
      buyNum
    );
  }, [currentCosting, qtyReceived, buyingPrice]);

  if (!open) return null;

  const handleSelectExisting = (prodId: string) => {
    setSelectedProductId(prodId);
    const prod = products.find((p) => p.id === prodId);
    if (prod) {
      const c = computeProductCosting(prod, batches, priceHistory, [], suppliers);
      if (!buyingPrice && c.latestBuyingPrice > 0) {
        setBuyingPrice(String(c.latestBuyingPrice));
      }
      setNewSellingPrice(String(prod.defaultSellingPrice || ''));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      onNotify('Receiving stock with weighted average costing requires an internet connection.', 'error');
      return;
    }

    const safeQty = roundQty(Number(qtyReceived) || 0);
    const safeBuy = Math.max(0, Math.round((Number(buyingPrice) || 0) * 100) / 100);
    if (safeQty <= 0 || safeQty > 1_000_000) {
      onNotify('Please enter a valid quantity received greater than 0.', 'error');
      return;
    }
    if (safeBuy < 0 || safeBuy > 10_000_000) {
      onNotify('Please enter a valid purchase price per unit.', 'error');
      return;
    }
    const cleanPurchaseDate = /^\d{4}-\d{2}-\d{2}$/.test(purchaseDate)
      ? purchaseDate
      : new Date().toISOString().slice(0, 10);
    const cleanExpiry = /^\d{4}-\d{2}-\d{2}$/.test(expiryDate) ? expiryDate : defaultExpiryDate(2);
    const chosenSup = suppliers.find((s) => s.id === supplierId);
    const finalSupplierName = sanitizeString(supplierName.trim() || chosenSup?.name || '', 140);
    const cleanNotes = sanitizeString(notes.trim(), 500);
    const resolvedBranch = branches.find((b) => b.id === branchId);
    const targetBranchId = resolvedBranch?.id || MAIN_BRANCH_ID;
    const targetBranchName = sanitizeString(resolvedBranch?.name || settings.branchName || 'Main Branch', 100);
    const refNo = `GRN-${cleanPurchaseDate.replace(/-/g, '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

    // Check duplicate guard when user tries "new" with an exact existing product name
    if (mode === 'new') {
      const cleanNewName = sanitizeString(newName.trim(), 140);
      if (!cleanNewName) {
        onNotify('Enter the product name.', 'error');
        return;
      }
      const dup = products.find((p) => p.brandName.trim().toLowerCase() === cleanNewName.toLowerCase());
      if (dup) {
        setMode('existing');
        setSelectedProductId(dup.id);
        setNewSellingPrice(String(dup.defaultSellingPrice || ''));
        onNotify(
          `"${dup.brandName}" already exists! Switched to receiving stock into the existing item to avoid duplicates.`,
          'info'
        );
        return;
      }
    } else if (!selectedProduct) {
      onNotify('Select an existing product to receive stock into.', 'error');
      return;
    }

    const safeSellOverride = Math.max(0, Math.round((Number(newSellingPrice) || 0) * 100) / 100);
    if (mode === 'new' && safeSellOverride <= 0) {
      onNotify('Please enter a selling price for the new product.', 'error');
      return;
    }

    setSaving(true);
    try {
      const batchId = generateDocId('bat');
      const priceHistId = generateDocId('ph');
      const sellHistId = generateDocId('ph');

      let finalProductId = selectedProduct?.id || '';
      let finalProductName = selectedProduct?.brandName || '';
      let finalWac = safeBuy;

      await runTransaction(db, async (tx) => {
        if (mode === 'existing' && selectedProduct) {
          const prodRef = scopedDoc(db, 'products', selectedProduct.id);
          const prodSnap = await tx.get(prodRef);
          if (!prodSnap.exists()) {
            throw new Error('Selected product no longer exists.');
          }
          const prodData = prodSnap.data() as Product;
          finalProductId = selectedProduct.id;
          finalProductName = prodData.brandName || selectedProduct.brandName;

          // Use live persisted weighted cost & current remaining active stock inside the transaction
          const liveBatches = batches.filter(
            (b) => b.productId === selectedProduct.id && b.status === 'active' && Number(b.qtyRemaining || 0) > 0
          );
          const livePrevQty = roundQty(
            liveBatches.reduce((sum, b) => sum + Number(b.qtyRemaining || 0), 0)
          );
          const livePrevWac =
            livePrevQty > 0
              ? liveBatches.reduce((sum, b) => sum + Number(b.qtyRemaining || 0) * Number(b.costPrice || 0), 0) /
                livePrevQty
              : Number(prodData.weightedAvgCost || prodData.latestCostPrice || safeBuy);

          const calc = calculateWeightedAverageCost(livePrevQty, livePrevWac, safeQty, safeBuy);
          finalWac = calc.weightedAvgCost;

          const sellingChanged =
            updateSellingPriceFlag &&
            safeSellOverride > 0 &&
            Math.abs(safeSellOverride - Number(prodData.defaultSellingPrice || 0)) >= 0.01;

          const finalSellingPrice = sellingChanged
            ? safeSellOverride
            : Number(prodData.defaultSellingPrice || safeSellOverride || safeBuy);

          const batchDocRef = scopedDoc(db, 'batches', batchId);
          tx.set(batchDocRef, {
            productId: finalProductId,
            batchNumber: refNo,
            expiryDate: cleanExpiry,
            qtyReceived: safeQty,
            qtyRemaining: safeQty,
            costPrice: safeBuy,
            sellingPrice: finalSellingPrice,
            ...(supplierId ? { supplierId } : {}),
            ...(finalSupplierName ? { supplierName: finalSupplierName } : {}),
            purchaseDate: cleanPurchaseDate,
            ...(cleanNotes ? { notes: cleanNotes } : {}),
            branchId: targetBranchId,
            branchName: targetBranchName,
            status: 'active',
            createdByUid: staff.uid,
            receivedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          tx.update(prodRef, {
            latestCostPrice: safeBuy,
            weightedAvgCost: calc.weightedAvgCost,
            lastPurchaseDate: cleanPurchaseDate,
            ...(sellingChanged ? { defaultSellingPrice: safeSellOverride } : {}),
            updatedAt: serverTimestamp(),
          });

          const histRef = scopedDoc(db, 'priceHistory', priceHistId);
          tx.set(histRef, {
            productId: finalProductId,
            productName: sanitizeString(finalProductName, 140),
            entryType: 'purchase',
            dateStr: cleanPurchaseDate,
            qtyReceived: safeQty,
            buyingPrice: safeBuy,
            totalCost: calc.newPurchaseValue,
            prevStockQty: calc.prevQty,
            prevWeightedAvgCost: calc.prevAvgCost,
            newWeightedAvgCost: calc.weightedAvgCost,
            ...(supplierId ? { supplierId } : {}),
            ...(finalSupplierName ? { supplierName: finalSupplierName } : {}),
            reference: refNo,
            batchId,
            branchId: targetBranchId,
            ...(cleanNotes ? { notes: cleanNotes } : {}),
            performedByUid: staff.uid,
            performedByName: sanitizeString(staff.displayName || staff.email || 'Staff', 120),
            createdAt: serverTimestamp(),
          });

          if (sellingChanged) {
            const sellRef = scopedDoc(db, 'priceHistory', sellHistId);
            tx.set(sellRef, {
              productId: finalProductId,
              productName: sanitizeString(finalProductName, 140),
              entryType: 'selling_price',
              dateStr: cleanPurchaseDate,
              oldSellingPrice: Number(prodData.defaultSellingPrice || 0),
              newSellingPrice: safeSellOverride,
              reference: `${refNo}-SP`,
              branchId: targetBranchId,
              notes: cleanNotes ? `Updated on stock receipt · ${cleanNotes}` : 'Updated on stock receipt',
              performedByUid: staff.uid,
              performedByName: sanitizeString(staff.displayName || staff.email || 'Staff', 120),
              createdAt: serverTimestamp(),
            });
          }
        } else {
          // Create new product + opening batch + purchase history entry atomically
          const cleanName = sanitizeString(newName.trim(), 140);
          finalProductId = generateDocId('prod');
          finalProductName = cleanName;
          const autoSku = `SKU-${cleanName.replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || 'ITM'}-${Math.floor(100 + Math.random() * 900)}`;

          const prodRef = scopedDoc(db, 'products', finalProductId);
          tx.set(prodRef, {
            sku: autoSku,
            brandName: cleanName,
            genericName: sanitizeString(newVariant.trim() || catCfg.defaultCategory, 140),
            category: sanitizeString(newCategory.trim() || catCfg.defaultCategory, 60),
            dosageForm: catCfg.defaultFormat,
            unitOfMeasure: sanitizeString(newUnit.trim() || catCfg.defaultUnit, 40),
            isRxRequired: false,
            isControlled: false,
            interactionTags: [],
            taxCategory: catCfg.defaultTaxCategory,
            reorderLevel: Math.max(0, Number(newReorder) || 10),
            defaultSellingPrice: safeSellOverride,
            latestCostPrice: safeBuy,
            weightedAvgCost: safeBuy,
            lastPurchaseDate: cleanPurchaseDate,
            branchId: targetBranchId,
            active: true,
            createdByUid: staff.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          const batchDocRef = scopedDoc(db, 'batches', batchId);
          tx.set(batchDocRef, {
            productId: finalProductId,
            batchNumber: refNo,
            expiryDate: cleanExpiry,
            qtyReceived: safeQty,
            qtyRemaining: safeQty,
            costPrice: safeBuy,
            sellingPrice: safeSellOverride,
            ...(supplierId ? { supplierId } : {}),
            ...(finalSupplierName ? { supplierName: finalSupplierName } : {}),
            purchaseDate: cleanPurchaseDate,
            ...(cleanNotes ? { notes: cleanNotes } : {}),
            branchId: targetBranchId,
            branchName: targetBranchName,
            status: 'active',
            createdByUid: staff.uid,
            receivedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          const histRef = scopedDoc(db, 'priceHistory', priceHistId);
          tx.set(histRef, {
            productId: finalProductId,
            productName: cleanName,
            entryType: 'purchase',
            dateStr: cleanPurchaseDate,
            qtyReceived: safeQty,
            buyingPrice: safeBuy,
            totalCost: Math.round(safeQty * safeBuy * 100) / 100,
            prevStockQty: 0,
            prevWeightedAvgCost: 0,
            newWeightedAvgCost: safeBuy,
            ...(supplierId ? { supplierId } : {}),
            ...(finalSupplierName ? { supplierName: finalSupplierName } : {}),
            reference: refNo,
            batchId,
            branchId: targetBranchId,
            ...(cleanNotes ? { notes: cleanNotes } : {}),
            performedByUid: staff.uid,
            performedByName: sanitizeString(staff.displayName || staff.email || 'Staff', 120),
            createdAt: serverTimestamp(),
          });
        }
      });

      void logAuditEvent({
        action: 'stock_received_wac',
        category: 'inventory',
        summary: `Received ${safeQty} units of ${finalProductName} @ ${formatKES(safeBuy)} (New WAC: ${formatKES(finalWac)})`,
        entityId: finalProductId,
        details: `Ref: ${refNo}${finalSupplierName ? ` · Supplier: ${finalSupplierName}` : ''} · Date: ${cleanPurchaseDate}`,
        staff,
        branchId: targetBranchId,
      });

      onNotify(
        `Received ${safeQty} units of ${finalProductName} at ${formatKES(safeBuy)}. Weighted Avg Cost is now ${formatKES(finalWac)}.`,
        'success'
      );
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to receive stock.';
      onNotify(msg, 'error');
      if (err && typeof err === 'object' && 'code' in err && String((err as { code?: unknown }).code).includes('permission')) {
        handleFirestoreError(err, OperationType.CREATE, 'priceHistory');
      }
    } finally {
      setSaving(false);
    }
  };

  const inputCls =
    'w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/40';

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center text-white shrink-0"
              style={{ backgroundColor: industry.primaryHex }}
            >
              <PackagePlus className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                Receive Stock &amp; Update Costing
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Automatically updates Weighted Average Buying Price &amp; preserves price history
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
            aria-label="Close receive stock modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <div className="p-5 space-y-4 overflow-y-auto text-xs flex-1">
            {/* Existing vs New Product Switcher */}
            {!initialProduct && (
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg font-semibold">
                <button
                  type="button"
                  onClick={() => setMode('existing')}
                  className={`py-2 px-3 rounded-md transition-colors cursor-pointer ${
                    mode === 'existing'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  Existing Product (No Duplicate)
                </button>
                <button
                  type="button"
                  onClick={() => setMode('new')}
                  className={`py-2 px-3 rounded-md transition-colors cursor-pointer inline-flex items-center justify-center gap-1 ${
                    mode === 'new'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" /> Create New Product
                </button>
              </div>
            )}

            {mode === 'existing' ? (
              <div className="space-y-2">
                <label className="block font-semibold text-slate-700 dark:text-slate-300">
                  Product Name *
                </label>
                {!initialProduct && (
                  <input
                    type="text"
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    placeholder="Filter products by name, SKU, or barcode…"
                    className={inputCls}
                  />
                )}
                <select
                  value={selectedProductId}
                  onChange={(e) => handleSelectExisting(e.target.value)}
                  disabled={Boolean(initialProduct)}
                  className={inputCls}
                  required
                >
                  {filteredProducts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.brandName} ({p.sku})
                    </option>
                  ))}
                </select>
                {selectedProduct && currentCosting && (
                  <div className="grid grid-cols-3 gap-2 p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px]">
                    <div>
                      <div className="text-slate-500">Current Stock</div>
                      <div className="font-mono-num font-bold text-slate-900 dark:text-slate-100">
                        {currentCosting.availableQty} {selectedProduct.unitOfMeasure}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Current WAC</div>
                      <div className="font-mono-num font-bold text-slate-900 dark:text-slate-100">
                        {formatKES(currentCosting.weightedAvgCost)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Selling Price</div>
                      <div className="font-mono-num font-bold text-emerald-600 dark:text-emerald-400">
                        {formatKES(currentCosting.currentSellingPrice)}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    New Product Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder={catCfg.brandPlaceholder}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Variant / Specification
                  </label>
                  <input
                    type="text"
                    value={newVariant}
                    onChange={(e) => setNewVariant(e.target.value)}
                    placeholder={catCfg.genericPlaceholder}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Category
                  </label>
                  <input
                    type="text"
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Unit
                  </label>
                  <input
                    type="text"
                    value={newUnit}
                    onChange={(e) => setNewUnit(e.target.value)}
                    placeholder="Piece, Bag, Bottle…"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Reorder Level
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={newReorder}
                    onChange={(e) => setNewReorder(Number(e.target.value))}
                    className={inputCls}
                  />
                </div>
              </div>
            )}

            {/* Quantity & Buying Price */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Quantity Received *
                </label>
                <input
                  type="number"
                  required
                  min="0.001"
                  step="any"
                  value={qtyReceived}
                  onChange={(e) => setQtyReceived(e.target.value)}
                  placeholder="e.g. 20"
                  className={`${inputCls} font-mono-num`}
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Purchase Price per Unit (KSh) *
                </label>
                <input
                  type="number"
                  required
                  min="0"
                  step="0.01"
                  value={buyingPrice}
                  onChange={(e) => setBuyingPrice(e.target.value)}
                  placeholder="e.g. 800"
                  className={`${inputCls} font-mono-num`}
                />
              </div>
            </div>

            {/* Live Weighted Average Preview */}
            {(Number(qtyReceived) > 0 || Number(buyingPrice) > 0) && (
              <div className="p-3.5 rounded-xl bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-blue-900 dark:text-blue-200">
                  <span className="inline-flex items-center gap-1.5">
                    <Calculator className="w-3.5 h-3.5" /> Live Weighted Average Calculation
                  </span>
                  {preview.priceChangePct !== null && Math.abs(preview.priceChangePct) >= 0.1 && (
                    <span
                      className={`inline-flex items-center gap-0.5 font-mono-num ${
                        preview.priceChangePct > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'
                      }`}
                    >
                      {preview.priceChangePct > 0 ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                      {preview.priceChangePct > 0 ? '+' : ''}
                      {preview.priceChangePct.toFixed(1)}% vs prev
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] font-mono-num">
                  <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-blue-100 dark:border-blue-900/60">
                    <div className="text-[10px] font-sans text-slate-500">Previous Stock</div>
                    <div className="font-bold">{preview.prevQty} × {formatKES(preview.prevAvgCost)}</div>
                    <div className="text-slate-500">= {formatKES(preview.prevTotalValue)}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-blue-100 dark:border-blue-900/60">
                    <div className="text-[10px] font-sans text-slate-500">New Purchase</div>
                    <div className="font-bold">+{preview.newQty} × {formatKES(preview.newUnitCost)}</div>
                    <div className="text-slate-500">= {formatKES(preview.newPurchaseValue)}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800">
                    <div className="text-[10px] font-sans text-blue-700 dark:text-blue-300 font-semibold">New Result</div>
                    <div className="font-extrabold text-blue-800 dark:text-blue-200">
                      {preview.totalQty} units · {formatKES(preview.totalValue)}
                    </div>
                    <div className="text-emerald-700 dark:text-emerald-400 font-bold flex items-center gap-1">
                      <ArrowRight className="w-3 h-3" /> WAC {formatKES(preview.weightedAvgCost)}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Selling price update (required for new product, optional for existing) */}
            {mode === 'new' ? (
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Selling Price per Unit (KSh) *
                </label>
                <input
                  type="number"
                  required
                  min="0.01"
                  step="0.01"
                  value={newSellingPrice}
                  onChange={(e) => setNewSellingPrice(e.target.value)}
                  placeholder="e.g. 950"
                  className={`${inputCls} font-mono-num`}
                />
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
                <label className="inline-flex items-center gap-2 font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={updateSellingPriceFlag}
                    onChange={(e) => {
                      setUpdateSellingPriceFlag(e.target.checked);
                      if (e.target.checked && selectedProduct) {
                        setNewSellingPrice(String(selectedProduct.defaultSellingPrice || ''));
                      }
                    }}
                  />
                  Also update selling price (logs selling price history)
                </label>
                {updateSellingPriceFlag && (
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={newSellingPrice}
                    onChange={(e) => setNewSellingPrice(e.target.value)}
                    placeholder="New selling price (KSh)"
                    className={`${inputCls} font-mono-num`}
                  />
                )}
              </div>
            )}

            {/* Supplier & Dates */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Supplier Name (Optional)
                </label>
                {suppliers.length > 0 && (
                  <select
                    value={supplierId}
                    onChange={(e) => {
                      setSupplierId(e.target.value);
                      const sup = suppliers.find((s) => s.id === e.target.value);
                      if (sup) setSupplierName(sup.name);
                    }}
                    className={`${inputCls} mb-1.5`}
                  >
                    <option value="">— Choose saved supplier or type below —</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                )}
                <input
                  type="text"
                  value={supplierName}
                  onChange={(e) => {
                    setSupplierName(e.target.value);
                    if (supplierId) setSupplierId('');
                  }}
                  placeholder="e.g. Bamburi Distributors"
                  className={inputCls}
                />
              </div>
              <div className="space-y-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Purchase Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={purchaseDate}
                    onChange={(e) => setPurchaseDate(e.target.value)}
                    className={inputCls}
                  />
                </div>
                {branches.length > 1 && (
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Branch
                    </label>
                    <select
                      value={branchId}
                      onChange={(e) => setBranchId(e.target.value)}
                      className={inputCls}
                    >
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Expiry / Shelf-Life Date
                </label>
                <input
                  type="date"
                  value={expiryDate}
                  onChange={(e) => setExpiryDate(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Additional Notes (Optional)
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Invoice #, delivery note, price reason…"
                  className={inputCls}
                />
              </div>
            </div>
          </div>

          <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              style={{ backgroundColor: industry.primaryHex }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-white text-xs font-semibold hover:opacity-95 disabled:opacity-50 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              {saving ? 'Saving…' : 'Save Stock Receipt'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
