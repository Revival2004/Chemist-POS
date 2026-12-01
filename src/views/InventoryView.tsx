import React, { useMemo, useState } from 'react';
import { doc, serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import {
  Camera,
  ChevronDown,
  ChevronRight,
  Download,
  Package,
  Plus,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { ProductCameraCapture } from '../components/ProductCameraCapture';
import {
  daysUntilExpiry,
  downloadExcelCsv,
  formatKES,
  formatTimestamp,
  generateDocId,
  getExpiryTier,
  getStockCategoryGroup,
  sanitizeProductPhotoUrl,
  sanitizeString,
  STOCK_CATEGORY_GROUPS,
  STOCK_CATEGORY_OPTIONS,
  StockCategoryGroup,
} from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { useSessionState } from '../lib/sessionProgress';
import {
  AdjustmentReason,
  BLUEPRINT_LIMITS,
  InventoryBatch,
  Product,
  StaffMember,
  StockAdjustment,
  StoreSettings,
  Supplier,
  TaxCategory,
} from '../types/pharmacy';

interface InventoryViewProps {
  staff: StaffMember;
  settings: StoreSettings;
  products: Product[];
  batches: InventoryBatch[];
  suppliers: Supplier[];
  adjustments: StockAdjustment[];
  onInspectProduct: (product: Product) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

export const InventoryView: React.FC<InventoryViewProps> = ({
  staff,
  settings,
  products,
  batches,
  suppliers,
  adjustments,
  onInspectProduct,
  onNotify,
}) => {
  const [tab, setTab] = useSessionState<'all' | 'low_stock' | 'expiring' | 'expired' | 'adjustments'>('inv_tab', 'all');
  const [groupFilter, setGroupFilter] = useSessionState<'All' | StockCategoryGroup>('inv_group_filter', 'All');
  const [search, setSearch] = useSessionState<string>('inv_search', '');
  const [expandedIds, setExpandedIds] = useSessionState<Record<string, boolean>>('inv_expanded_ids', {});

  // Modals
  const [productModalOpen, setProductModalOpen] = useSessionState<boolean>('inv_product_modal_open', false);
  const [editingProduct, setEditingProduct] = useSessionState<Product | null>('inv_editing_product', null);
  const [batchModalProduct, setBatchModalProduct] = useSessionState<Product | null>('inv_batch_modal_product', null);
  const [adjustModalBatch, setAdjustModalBatch] = useSessionState<{ batch: InventoryBatch; product: Product } | null>('inv_adjust_modal_batch', null);
  const [previewPhotoProduct, setPreviewPhotoProduct] = useSessionState<Product | null>('inv_preview_photo_product', null);
  const [saving, setSaving] = useState(false);

  // Product form
  const [sku, setSku] = useSessionState<string>('inv_sku', '');
  const [barcode, setBarcode] = useSessionState<string>('inv_barcode', '');
  const [brandName, setBrandName] = useSessionState<string>('inv_brand_name', '');
  const [genericName, setGenericName] = useSessionState<string>('inv_generic_name', '');
  const [category, setCategory] = useSessionState<string>('inv_category', 'OTC & Pain');
  const [dosageForm, setDosageForm] = useSessionState<string>('inv_dosage_form', 'Tablet');
  const [strength, setStrength] = useSessionState<string>('inv_strength', '');
  const [unitOfMeasure, setUnitOfMeasure] = useSessionState<string>('inv_uom', 'Strip (10s)');
  const [isRxRequired, setIsRxRequired] = useSessionState<boolean>('inv_rx_req', false);
  const [isControlled, setIsControlled] = useSessionState<boolean>('inv_controlled', false);
  const [drugClass, setDrugClass] = useSessionState<string>('inv_drug_class', '');
  const [tagsText, setTagsText] = useSessionState<string>('inv_tags', '');
  const [taxCategory, setTaxCategory] = useSessionState<TaxCategory>('inv_tax_cat', 'exempt');
  const [reorderLevel, setReorderLevel] = useSessionState<number>('inv_reorder', 20);
  const [defaultSellingPrice, setDefaultSellingPrice] = useSessionState<number>('inv_price', 100);
  const [photoUrl, setPhotoUrl] = useSessionState<string>('inv_photo', '');

  // Batch form
  const [batchNumber, setBatchNumber] = useSessionState<string>('inv_batch_no', '');
  const [expiryDate, setExpiryDate] = useSessionState<string>('inv_expiry', '');
  const [qtyReceived, setQtyReceived] = useSessionState<number>('inv_qty', 50);
  const [costPrice, setCostPrice] = useSessionState<number>('inv_cost', 50);
  const [sellingPrice, setSellingPrice] = useSessionState<number>('inv_sell', 100);
  const [supplierId, setSupplierId] = useSessionState<string>('inv_supplier', '');
  const [batchPhotoUrl, setBatchPhotoUrl] = useSessionState<string>('inv_batch_photo', '');

  // Adjustment form
  const [adjDelta, setAdjDelta] = useSessionState<number>('inv_adj_delta', -1);
  const [adjReason, setAdjReason] = useSessionState<AdjustmentReason>('inv_adj_reason', 'expired_writeoff');
  const [adjNotes, setAdjNotes] = useSessionState<string>('inv_adj_notes', '');

  const isPharmacistOrAdmin = staff.role === 'admin' || staff.role === 'pharmacist';

  const productMetrics = useMemo(() => {
    const map = new Map<
      string,
      {
        batches: InventoryBatch[];
        sellableQty: number;
        expiringSoonQty: number;
        expiredQty: number;
      }
    >();

    for (const p of products) {
      map.set(p.id, { batches: [], sellableQty: 0, expiringSoonQty: 0, expiredQty: 0 });
    }
    for (const b of batches) {
      const entry = map.get(b.productId);
      if (!entry) continue;
      entry.batches.push(b);
      const tier = getExpiryTier(b.expiryDate, settings.expiryAlertDays);
      if (tier === 'expired' || b.status === 'expired') {
        entry.expiredQty += b.qtyRemaining;
      } else if (b.status === 'active') {
        entry.sellableQty += b.qtyRemaining;
        if (tier === 'critical' || tier === 'warning') {
          entry.expiringSoonQty += b.qtyRemaining;
        }
      }
    }
    map.forEach((entry) => entry.batches.sort((a, b) => a.expiryDate.localeCompare(b.expiryDate)));
    return map;
  }, [products, batches, settings.expiryAlertDays]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products
      .filter((p) => {
        const m = productMetrics.get(p.id);
        if (!m) return false;
        if (tab === 'low_stock') return m.sellableQty <= p.reorderLevel;
        if (tab === 'expiring') return m.expiringSoonQty > 0;
        if (tab === 'expired') return m.expiredQty > 0;
        return true;
      })
      .filter((p) => {
        if (groupFilter === 'All') return true;
        return getStockCategoryGroup(p.category, p.dosageForm) === groupFilter;
      })
      .filter((p) => {
        if (!q) return true;
        return (
          p.brandName.toLowerCase().includes(q) ||
          p.genericName.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q) ||
          (p.barcode || '').toLowerCase().includes(q)
        );
      });
  }, [products, productMetrics, tab, groupFilter, search]);

  const handleExportStockCsv = () => {
    let totalSellable = 0;
    let totalExpiring = 0;
    let totalExpired = 0;
    const rows = filteredProducts.map((p) => {
      const m = productMetrics.get(p.id)!;
      totalSellable += m.sellableQty;
      totalExpiring += m.expiringSoonQty;
      totalExpired += m.expiredQty;
      return [
        p.sku,
        p.barcode || '',
        p.brandName,
        p.genericName,
        getStockCategoryGroup(p.category, p.dosageForm),
        p.category,
        m.sellableQty,
        p.reorderLevel,
        m.expiringSoonQty,
        m.expiredQty,
        p.defaultSellingPrice.toFixed(2),
      ];
    });

    downloadExcelCsv({
      filename: `bluecross-stock-${tab}-${new Date().toISOString().slice(0, 10)}.csv`,
      reportTitle: 'STOCK & EXPIRY INVENTORY REGISTER',
      pharmacyName: settings.pharmacyName,
      branchName: settings.branchName,
      filterLabel: `View: ${tab.replace('_', ' ').toUpperCase()} · Group: ${groupFilter}`,
      summaryRows: [
        ['Listed SKUs', filteredProducts.length],
        ['Total Sellable Units', totalSellable],
        ['Expiring Soon Units', totalExpiring],
        ['Expired Units', totalExpired],
      ],
      headers: [
        'SKU',
        'Barcode',
        'Brand Name',
        'Generic Name',
        'Stock Group',
        'Category',
        'Sellable Stock',
        'Reorder Level',
        'Expiring Soon Qty',
        'Expired Qty',
        'Selling Price (KES)',
      ],
      rows,
      totalsRow: ['TOTAL', '', '', '', '', '', totalSellable, '', totalExpiring, totalExpired, ''],
    });
  };

  const openProductModal = (prod?: Product) => {
    if (prod) {
      setEditingProduct(prod);
      setSku(prod.sku);
      setBarcode(prod.barcode || '');
      setBrandName(prod.brandName);
      setGenericName(prod.genericName);
      setCategory(prod.category);
      setDosageForm(prod.dosageForm);
      setStrength(prod.strength || '');
      setUnitOfMeasure(prod.unitOfMeasure);
      setIsRxRequired(prod.isRxRequired);
      setIsControlled(prod.isControlled);
      setDrugClass(prod.drugClass || '');
      setTagsText(prod.interactionTags.join(', '));
      setTaxCategory(prod.taxCategory);
      setReorderLevel(prod.reorderLevel);
      setDefaultSellingPrice(prod.defaultSellingPrice);
      setPhotoUrl(sanitizeProductPhotoUrl(prod.photoUrl));
    } else {
      setEditingProduct(null);
      setSku(`SKU-${Math.floor(1000 + Math.random() * 9000)}`);
      setBarcode('');
      setBrandName('');
      setGenericName('');
      setCategory('OTC & Pain');
      setDosageForm('Tablet');
      setStrength('');
      setUnitOfMeasure('Strip (10s)');
      setIsRxRequired(false);
      setIsControlled(false);
      setDrugClass('');
      setTagsText('');
      setTaxCategory('exempt');
      setReorderLevel(settings.lowStockDefaultThreshold);
      setDefaultSellingPrice(150);
      setPhotoUrl('');
    }
    setProductModalOpen(true);
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isPharmacistOrAdmin) {
      onNotify('Only Pharmacists or Admins can edit the master medicine catalog.', 'error');
      return;
    }
    setSaving(true);
    const interactionTags = tagsText
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
      .slice(0, BLUEPRINT_LIMITS.interactionTagsMax);

    const now = serverTimestamp();

    const safePhotoUrl = sanitizeProductPhotoUrl(photoUrl);

    try {
      if (editingProduct) {
        await updateDoc(doc(db, 'products', editingProduct.id), {
          sku: sanitizeString(sku, BLUEPRINT_LIMITS.skuMax),
          barcode: sanitizeString(barcode, BLUEPRINT_LIMITS.barcodeMax),
          brandName: sanitizeString(brandName, BLUEPRINT_LIMITS.productNameMax),
          genericName: sanitizeString(genericName, BLUEPRINT_LIMITS.productNameMax),
          category: sanitizeString(category, BLUEPRINT_LIMITS.categoryMax),
          dosageForm: sanitizeString(dosageForm, BLUEPRINT_LIMITS.dosageFormMax),
          strength: sanitizeString(strength, BLUEPRINT_LIMITS.strengthMax),
          unitOfMeasure: sanitizeString(unitOfMeasure, BLUEPRINT_LIMITS.unitMax),
          isRxRequired,
          isControlled,
          drugClass: sanitizeString(drugClass, BLUEPRINT_LIMITS.drugClassMax),
          interactionTags,
          taxCategory,
          reorderLevel: Math.max(0, Number(reorderLevel) || 0),
          defaultSellingPrice: Math.max(0, Number(defaultSellingPrice) || 0),
          photoUrl: safePhotoUrl,
          active: editingProduct.active,
          updatedAt: now,
        });
        onNotify(`Updated ${brandName}.`, 'success');
      } else {
        const prodId = generateDocId('prod');
        await setDoc(doc(db, 'products', prodId), {
          sku: sanitizeString(sku, BLUEPRINT_LIMITS.skuMax),
          barcode: sanitizeString(barcode, BLUEPRINT_LIMITS.barcodeMax),
          brandName: sanitizeString(brandName, BLUEPRINT_LIMITS.productNameMax),
          genericName: sanitizeString(genericName, BLUEPRINT_LIMITS.productNameMax),
          category: sanitizeString(category, BLUEPRINT_LIMITS.categoryMax),
          dosageForm: sanitizeString(dosageForm, BLUEPRINT_LIMITS.dosageFormMax),
          strength: sanitizeString(strength, BLUEPRINT_LIMITS.strengthMax),
          unitOfMeasure: sanitizeString(unitOfMeasure, BLUEPRINT_LIMITS.unitMax),
          isRxRequired,
          isControlled,
          drugClass: sanitizeString(drugClass, BLUEPRINT_LIMITS.drugClassMax),
          interactionTags,
          taxCategory,
          reorderLevel: Math.max(0, Number(reorderLevel) || 0),
          defaultSellingPrice: Math.max(0, Number(defaultSellingPrice) || 0),
          photoUrl: safePhotoUrl,
          active: true,
          createdByUid: staff.uid,
          createdAt: now,
          updatedAt: now,
        });
        onNotify(`Added ${brandName} to catalog.`, 'success');
      }
      setProductModalOpen(false);
    } catch (error) {
      handleFirestoreError(error, editingProduct ? OperationType.UPDATE : OperationType.CREATE, 'products');
    } finally {
      setSaving(false);
    }
  };

  const openBatchModal = (prod: Product) => {
    const nextYear = new Date();
    nextYear.setFullYear(nextYear.getFullYear() + 1);
    setBatchModalProduct(prod);
    setBatchNumber(`LOT-${Math.floor(10000 + Math.random() * 90000)}`);
    setExpiryDate(nextYear.toISOString().slice(0, 10));
    setQtyReceived(50);
    setCostPrice(Math.round(prod.defaultSellingPrice * 0.65));
    setSellingPrice(prod.defaultSellingPrice);
    setSupplierId(suppliers[0]?.id || '');
    setBatchPhotoUrl(sanitizeProductPhotoUrl(prod.photoUrl));
  };

  const handleAddBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!batchModalProduct || !isPharmacistOrAdmin) return;
    if (!BLUEPRINT_LIMITS.expiryPattern.test(expiryDate)) {
      onNotify('Expiry date must be YYYY-MM-DD.', 'error');
      return;
    }

    setSaving(true);
    const batchId = generateDocId('bat');
    const now = serverTimestamp();
    const initialStatus = daysUntilExpiry(expiryDate) <= 0 ? 'expired' : 'active';
    const safeNewPhoto = sanitizeProductPhotoUrl(batchPhotoUrl);
    const existingPhoto = sanitizeProductPhotoUrl(batchModalProduct.photoUrl);

    try {
      const wb = writeBatch(db);
      wb.set(doc(db, 'batches', batchId), {
        productId: batchModalProduct.id,
        batchNumber: sanitizeString(batchNumber, BLUEPRINT_LIMITS.batchNumberMax),
        expiryDate,
        qtyReceived: Math.max(1, Number(qtyReceived) || 1),
        qtyRemaining: Math.max(1, Number(qtyReceived) || 1),
        costPrice: Math.max(0, Number(costPrice) || 0),
        sellingPrice: Math.max(0, Number(sellingPrice) || 0),
        supplierId,
        status: initialStatus,
        createdByUid: staff.uid,
        receivedAt: now,
        updatedAt: now,
      });
      if (safeNewPhoto !== existingPhoto) {
        wb.update(doc(db, 'products', batchModalProduct.id), {
          photoUrl: safeNewPhoto,
          updatedAt: now,
        });
      }
      await wb.commit();
      setBatchModalProduct(null);
      onNotify(`Received batch ${batchNumber} for ${batchModalProduct.brandName}.`, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `batches/${batchId}`);
    } finally {
      setSaving(false);
    }
  };

  const handleAdjustStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustModalBatch || !isPharmacistOrAdmin) return;
    const { batch: b, product: p } = adjustModalBatch;
    const nextQty = Number((b.qtyRemaining + adjDelta).toFixed(2));
    if (nextQty < 0 || nextQty > b.qtyReceived) {
      onNotify(`Adjusted quantity must stay between 0 and ${b.qtyReceived}.`, 'error');
      return;
    }

    setSaving(true);
    const adjId = generateDocId('adj');
    const now = serverTimestamp();
    const nextStatus = adjReason === 'expired_writeoff' && nextQty === 0 ? 'expired' : b.status;

    const wb = writeBatch(db);
    wb.update(doc(db, 'batches', b.id), {
      qtyRemaining: nextQty,
      status: nextStatus,
      updatedAt: now,
    });
    wb.set(doc(db, 'stockAdjustments', adjId), {
      productId: p.id,
      productName: p.brandName,
      batchId: b.id,
      batchNumber: b.batchNumber,
      qtyDelta: Number(adjDelta),
      reason: adjReason,
      notes: sanitizeString(adjNotes, BLUEPRINT_LIMITS.adjNotesMax),
      performedByUid: staff.uid,
      performedByName: staff.displayName,
      createdAt: now,
    });

    try {
      await wb.commit();
      setAdjustModalBatch(null);
      onNotify(`Stock adjusted for batch ${b.batchNumber}.`, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `stockAdjustments/${adjId}`);
    } finally {
      setSaving(false);
    }
  };

  const inputCls =
    'w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600';

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative w-72">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search SKU, barcode, brand, category…"
                className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg overflow-x-auto">
              {(
                [
                  { id: 'all', label: 'All Stock' },
                  { id: 'low_stock', label: 'Low Stock' },
                  { id: 'expiring', label: `Expiring <= ${settings.expiryAlertDays}d` },
                  { id: 'expired', label: 'Expired' },
                  { id: 'adjustments', label: 'Adjustment Log' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    tab === t.id
                      ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {tab !== 'adjustments' && (
              <button
                type="button"
                onClick={handleExportStockCsv}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                Export CSV
              </button>
            )}
            {isPharmacistOrAdmin && (
              <button
                type="button"
                onClick={() => openProductModal()}
                className="inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" />
                Add Product / Tool
              </button>
            )}
          </div>
        </div>

        {/* Stock Category Group Filter */}
        {tab !== 'adjustments' && (
          <div className="flex items-center gap-1.5 overflow-x-auto pt-2 border-t border-slate-100 dark:border-slate-800">
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mr-1 whitespace-nowrap shrink-0">
              Stock Group:
            </span>
            {(['All', ...STOCK_CATEGORY_GROUPS] as const).map((grp) => (
              <button
                key={grp}
                type="button"
                onClick={() => setGroupFilter(grp)}
                className={`px-3 py-1 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  groupFilter === grp
                    ? 'bg-blue-700 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {grp}
              </button>
            ))}
          </div>
        )}
      </div>

      {tab === 'adjustments' ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          {adjustments.length === 0 ? (
            <div className="p-12 text-center text-xs text-slate-500 dark:text-slate-400">
              No stock adjustments logged yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-3 px-4">Product</th>
                    <th className="py-3 px-4">Batch</th>
                    <th className="py-3 px-4">Reason</th>
                    <th className="py-3 px-4 text-right">Qty Delta</th>
                    <th className="py-3 px-4">Performed By</th>
                    <th className="py-3 px-4">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {adjustments.map((adj) => (
                    <tr key={adj.id}>
                      <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100">{adj.productName}</td>
                      <td className="py-3 px-4 font-mono-num text-slate-700 dark:text-slate-300">{adj.batchNumber}</td>
                      <td className="py-3 px-4 capitalize text-slate-600 dark:text-slate-400">{adj.reason.replace('_', ' ')}</td>
                      <td className={`py-3 px-4 text-right font-mono-num font-bold ${adj.qtyDelta < 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                        {adj.qtyDelta > 0 ? `+${adj.qtyDelta}` : adj.qtyDelta}
                      </td>
                      <td className="py-3 px-4 text-slate-700 dark:text-slate-300">{adj.performedByName}</td>
                      <td className="py-3 px-4 font-mono-num text-slate-500 dark:text-slate-400">{formatTimestamp(adj.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          {filteredProducts.length === 0 ? (
            <div className="p-12 text-center">
              <Package className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">No Matching Stock</h3>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-3 px-4 w-8"></th>
                    <th className="py-3 px-4">Medicine / Generic</th>
                    <th className="py-3 px-4">SKU · Category</th>
                    <th className="py-3 px-4">Classification</th>
                    <th className="py-3 px-4 text-right">Sellable Stock</th>
                    <th className="py-3 px-4 text-right">Price (KES)</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {filteredProducts.map((prod) => {
                    const m = productMetrics.get(prod.id)!;
                    const expanded = Boolean(expandedIds[prod.id]);
                    return (
                      <React.Fragment key={prod.id}>
                        <tr
                          onClick={() => setExpandedIds((prev) => ({ ...prev, [prod.id]: !expanded }))}
                          className="hover:bg-blue-50/40 dark:hover:bg-blue-950/30 transition-colors cursor-pointer"
                        >
                          <td className="py-3 px-4 text-slate-400">
                            {expanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-3">
                              {sanitizeProductPhotoUrl(prod.photoUrl) ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setPreviewPhotoProduct(prod);
                                  }}
                                  className="w-10 h-10 rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 shrink-0 hover:ring-2 hover:ring-blue-600 transition-all cursor-pointer"
                                  title="View product photo"
                                >
                                  <img
                                    src={sanitizeProductPhotoUrl(prod.photoUrl)}
                                    alt={prod.brandName}
                                    className="w-full h-full object-cover"
                                  />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (isPharmacistOrAdmin) {
                                      openProductModal(prod);
                                    } else {
                                      onInspectProduct(prod);
                                    }
                                  }}
                                  className="w-10 h-10 rounded-lg border border-dashed border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 flex items-center justify-center text-slate-400 hover:text-blue-600 hover:border-blue-400 shrink-0 transition-colors cursor-pointer"
                                  title={isPharmacistOrAdmin ? 'Add product photo' : 'Inspect product'}
                                >
                                  {isPharmacistOrAdmin ? <Camera className="w-4 h-4" /> : <Package className="w-4 h-4" />}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onInspectProduct(prod);
                                }}
                                className="text-left group cursor-pointer min-w-0"
                              >
                                <div className="font-semibold text-slate-900 dark:text-slate-100 group-hover:text-blue-700 dark:group-hover:text-blue-400">
                                  {prod.brandName}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                  {prod.genericName}{prod.strength ? ` · ${prod.strength}` : ''} · {prod.unitOfMeasure}
                                </div>
                              </button>
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-mono-num text-slate-700 dark:text-slate-300">{prod.sku}</div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              <span className="font-semibold text-blue-700 dark:text-blue-400">
                                {getStockCategoryGroup(prod.category, prod.dosageForm)}
                              </span>
                              {prod.category !== getStockCategoryGroup(prod.category, prod.dosageForm) && (
                                <span> · {prod.category}</span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-[11px] text-slate-600 dark:text-slate-400">
                            {prod.isRxRequired ? 'Rx Only' : 'OTC'} · {prod.taxCategory === 'standard' ? `VAT ${settings.defaultVatRate}%` : 'Exempt'}
                            {m.expiringSoonQty > 0 && (
                              <div className="text-amber-600 font-semibold mt-0.5">
                                {m.expiringSoonQty} units expiring soon
                              </div>
                            )}
                            {m.expiredQty > 0 && (
                              <div className="text-red-600 font-semibold mt-0.5">
                                {m.expiredQty} expired units
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right font-mono-num">
                            <span
                              className={`font-bold ${
                                m.sellableQty === 0
                                  ? 'text-red-600'
                                  : m.sellableQty <= prod.reorderLevel
                                  ? 'text-amber-600'
                                  : 'text-emerald-600'
                              }`}
                            >
                              {m.sellableQty}
                            </span>
                            <div className="text-[11px] text-slate-400">Min {prod.reorderLevel}</div>
                          </td>
                          <td className="py-3 px-4 text-right font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                            {formatKES(prod.defaultSellingPrice)}
                          </td>
                          <td className="py-3 px-4 text-right space-x-2" onClick={(e) => e.stopPropagation()}>
                            {isPharmacistOrAdmin && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openBatchModal(prod)}
                                  className="px-2.5 py-1.5 text-xs font-semibold text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 border border-blue-200 dark:border-blue-800 rounded-lg cursor-pointer"
                                >
                                  + Batch
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openProductModal(prod)}
                                  className="px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
                                >
                                  Edit
                                </button>
                              </>
                            )}
                          </td>
                        </tr>

                        {expanded && (
                          <tr className="bg-slate-50/70 dark:bg-slate-950/60">
                            <td colSpan={7} className="px-8 py-3">
                              {m.batches.length === 0 ? (
                                <div className="text-xs text-slate-500 dark:text-slate-400 py-2">
                                  No batches recorded. Receive stock via Purchase Orders or click + Batch.
                                </div>
                              ) : (
                                <table className="w-full text-left text-[11px] border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 rounded-lg overflow-hidden">
                                  <thead>
                                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 font-semibold">
                                      <th className="py-2 px-3">Batch #</th>
                                      <th className="py-2 px-3">Expiry Date</th>
                                      <th className="py-2 px-3">Status</th>
                                      <th className="py-2 px-3 text-right">Remaining / Recv</th>
                                      <th className="py-2 px-3 text-right">Cost (KES)</th>
                                      <th className="py-2 px-3 text-right">Sell (KES)</th>
                                      <th className="py-2 px-3 text-right">Adjust</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                    {m.batches.map((b) => {
                                      const tier = getExpiryTier(b.expiryDate, settings.expiryAlertDays);
                                      return (
                                        <tr key={b.id}>
                                          <td className="py-2 px-3 font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                                            {b.batchNumber}
                                          </td>
                                          <td className="py-2 px-3 font-mono-num text-slate-700 dark:text-slate-300">{b.expiryDate}</td>
                                          <td className="py-2 px-3">
                                            <span
                                              className={`font-semibold ${
                                                tier === 'expired' || b.status === 'expired'
                                                  ? 'text-red-600'
                                                  : tier === 'critical'
                                                  ? 'text-red-500'
                                                  : tier === 'warning'
                                                  ? 'text-amber-600'
                                                  : 'text-emerald-600'
                                              }`}
                                            >
                                              {tier === 'expired' || b.status === 'expired'
                                                ? 'Expired'
                                                : tier === 'critical'
                                                ? 'Critical <= 30d'
                                                : tier === 'warning'
                                                ? 'Expiring Soon'
                                                : 'Active'}
                                            </span>
                                          </td>
                                          <td className="py-2 px-3 text-right font-mono-num text-slate-800 dark:text-slate-200">
                                            {b.qtyRemaining} / {b.qtyReceived}
                                          </td>
                                          <td className="py-2 px-3 text-right font-mono-num text-slate-600 dark:text-slate-400">
                                            {formatKES(b.costPrice)}
                                          </td>
                                          <td className="py-2 px-3 text-right font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                                            {formatKES(b.sellingPrice)}
                                          </td>
                                          <td className="py-2 px-3 text-right">
                                            {isPharmacistOrAdmin && (
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  setAdjustModalBatch({ batch: b, product: prod });
                                                  setAdjDelta(b.qtyRemaining > 0 ? -Math.min(b.qtyRemaining, 1) : 0);
                                                  setAdjReason(tier === 'expired' ? 'expired_writeoff' : 'recount');
                                                  setAdjNotes('');
                                                }}
                                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded cursor-pointer"
                                              >
                                                <SlidersHorizontal className="w-3 h-3" />
                                                Adjust
                                              </button>
                                            )}
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Add / Edit Product Modal */}
      {productModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveProduct}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-2xl overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                {editingProduct ? 'Edit Medicine SKU' : 'Add Medicine / Retail Product'}
              </h3>
              <button type="button" onClick={() => setProductModalOpen(false)} className="p-1.5 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[75vh] overflow-y-auto text-xs">
              <ProductCameraCapture
                value={photoUrl}
                onChange={setPhotoUrl}
                onNotify={onNotify}
              />
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Brand Name *</label>
                <input type="text" required value={brandName} onChange={(e) => setBrandName(e.target.value)} className={inputCls} />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Generic / INN Name *</label>
                <input type="text" required value={genericName} onChange={(e) => setGenericName(e.target.value)} className={inputCls} />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">SKU *</label>
                <input type="text" required value={sku} onChange={(e) => setSku(e.target.value)} className={`${inputCls} font-mono-num`} />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Barcode</label>
                <input type="text" value={barcode} onChange={(e) => setBarcode(e.target.value)} className={`${inputCls} font-mono-num`} />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Category *</label>
                <select value={category} onChange={(e) => setCategory(e.target.value)} className={inputCls}>
                  {STOCK_CATEGORY_OPTIONS.map((grp) => (
                    <optgroup key={grp.group} label={grp.group}>
                      {grp.options.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Dosage Form &amp; Strength</label>
                <div className="grid grid-cols-2 gap-2">
                  <input type="text" required value={dosageForm} onChange={(e) => setDosageForm(e.target.value)} placeholder="Tablet" className={inputCls} />
                  <input type="text" value={strength} onChange={(e) => setStrength(e.target.value)} placeholder="500mg" className={inputCls} />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Unit of Measure *</label>
                <input type="text" required value={unitOfMeasure} onChange={(e) => setUnitOfMeasure(e.target.value)} placeholder="Strip (10s)" className={inputCls} />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">VAT Classification *</label>
                <select value={taxCategory} onChange={(e) => setTaxCategory(e.target.value as TaxCategory)} className={inputCls}>
                  <option value="exempt">VAT Exempt (0% — Essential Meds)</option>
                  <option value="standard">Standard VAT ({settings.defaultVatRate}%)</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Default Selling Price (KES) *</label>
                <input type="number" min={0} step="0.01" required value={defaultSellingPrice} onChange={(e) => setDefaultSellingPrice(Number(e.target.value))} className={`${inputCls} font-mono-num`} />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Reorder Level *</label>
                <input type="number" min={0} required value={reorderLevel} onChange={(e) => setReorderLevel(Number(e.target.value))} className={`${inputCls} font-mono-num`} />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Drug Class</label>
                <input type="text" value={drugClass} onChange={(e) => setDrugClass(e.target.value)} placeholder="Penicillin, NSAID, PPI…" className={inputCls} />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Interaction Tags (comma-separated)</label>
                <input type="text" value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="penicillin, nsaid, antacid" className={inputCls} />
              </div>
              <div className="sm:col-span-2 flex items-center gap-6 pt-2">
                <label className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
                  <input type="checkbox" checked={isRxRequired} onChange={(e) => setIsRxRequired(e.target.checked)} className="rounded text-blue-700" />
                  Prescription Required (Rx)
                </label>
                <label className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
                  <input type="checkbox" checked={isControlled} onChange={(e) => setIsControlled(e.target.checked)} className="rounded text-blue-700" />
                  Controlled Substance Schedule
                </label>
              </div>
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
              <button type="button" onClick={() => setProductModalOpen(false)} className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer">
                {saving ? 'Saving…' : 'Save Medicine'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add Batch Modal */}
      {batchModalProduct && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleAddBatch} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-lg overflow-hidden shadow-xl">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Stock In — New Batch</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">{batchModalProduct.brandName}</p>
              </div>
              <button type="button" onClick={() => setBatchModalProduct(null)} className="p-1.5 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 text-xs max-h-[70vh] overflow-y-auto">
              <ProductCameraCapture
                value={batchPhotoUrl}
                onChange={setBatchPhotoUrl}
                onNotify={onNotify}
                title="Product Pack Photo (Stock-In Verification)"
                subtitle="Take a picture or upload a photo when adding stock"
              />
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Batch Number *</label>
                <input type="text" required value={batchNumber} onChange={(e) => setBatchNumber(e.target.value)} className={`${inputCls} font-mono-num`} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Expiry Date *</label>
                  <input type="date" required value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} className={`${inputCls} font-mono-num`} />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Quantity Received *</label>
                  <input type="number" min={1} required value={qtyReceived} onChange={(e) => setQtyReceived(Number(e.target.value))} className={`${inputCls} font-mono-num`} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Cost Price (KES) *</label>
                  <input type="number" min={0} step="0.01" required value={costPrice} onChange={(e) => setCostPrice(Number(e.target.value))} className={`${inputCls} font-mono-num`} />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Selling Price (KES) *</label>
                  <input type="number" min={0} step="0.01" required value={sellingPrice} onChange={(e) => setSellingPrice(Number(e.target.value))} className={`${inputCls} font-mono-num`} />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Supplier</label>
                <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={inputCls}>
                  <option value="">Direct / Unspecified</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
              <button type="button" onClick={() => setBatchModalProduct(null)} className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer">
                {saving ? 'Saving…' : 'Receive Batch'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Stock Adjustment / Write-off Modal */}
      {adjustModalBatch && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleAdjustStock} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-md overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Stock Adjustment / Write-Off</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {adjustModalBatch.product.brandName} · Batch {adjustModalBatch.batch.batchNumber} (Current: {adjustModalBatch.batch.qtyRemaining})
                </p>
              </div>
              <button type="button" onClick={() => setAdjustModalBatch(null)} className="p-1.5 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Reason *</label>
                <select value={adjReason} onChange={(e) => setAdjReason(e.target.value as AdjustmentReason)} className={inputCls}>
                  <option value="expired_writeoff">Expired Write-Off</option>
                  <option value="damaged">Damaged / Breakage</option>
                  <option value="recount">Physical Stock Recount</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Quantity Change (negative to deduct) *</label>
                <input
                  type="number"
                  required
                  value={adjDelta}
                  onChange={(e) => setAdjDelta(Number(e.target.value))}
                  className={`${inputCls} font-mono-num`}
                />
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  New batch balance: <span className="font-mono-num font-bold">{adjustModalBatch.batch.qtyRemaining + adjDelta}</span>
                </p>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Audit Notes</label>
                <textarea rows={2} value={adjNotes} onChange={(e) => setAdjNotes(e.target.value)} className={inputCls} />
              </div>
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
              <button type="button" onClick={() => setAdjustModalBatch(null)} className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer">
                {saving ? 'Logging…' : 'Commit Adjustment'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Product Photo Visual Identification Modal */}
      {previewPhotoProduct && sanitizeProductPhotoUrl(previewPhotoProduct.photoUrl) && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPreviewPhotoProduct(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                  {previewPhotoProduct.brandName}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {previewPhotoProduct.genericName}
                  {previewPhotoProduct.strength ? ` · ${previewPhotoProduct.strength}` : ''} · {previewPhotoProduct.sku}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewPhotoProduct(null)}
                className="p-1.5 text-slate-400 hover:text-slate-800 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 bg-slate-50 dark:bg-slate-950 flex items-center justify-center">
              <img
                src={sanitizeProductPhotoUrl(previewPhotoProduct.photoUrl)}
                alt={previewPhotoProduct.brandName}
                className="max-h-80 w-auto rounded-xl object-contain border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
              />
            </div>
            <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  const target = previewPhotoProduct;
                  setPreviewPhotoProduct(null);
                  onInspectProduct(target);
                }}
                className="px-3.5 py-2 bg-blue-700 hover:bg-blue-800 text-white font-semibold rounded-lg cursor-pointer"
              >
                New Sale / Add Stock
              </button>
              {isPharmacistOrAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    const target = previewPhotoProduct;
                    setPreviewPhotoProduct(null);
                    openProductModal(target);
                  }}
                  className="px-3.5 py-2 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium rounded-lg cursor-pointer"
                >
                  Retake / Edit
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
