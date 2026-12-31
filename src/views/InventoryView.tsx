import React, { useEffect, useMemo, useRef, useState } from 'react';
import { serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import {
  Archive,
  ArrowLeftRight,
  Barcode,
  Camera,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Download,
  Package,
  Pencil,
  Plus,
  Search,
  ShoppingCart,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  BarcodeAndPackageScannerModal,
  type ScannedProductDetails,
  type ScannerMode,
} from '../components/BarcodeAndPackageScannerModal';
import { BulkProductImportModal } from '../components/BulkProductImportModal';
import { ProductCameraCapture } from '../components/ProductCameraCapture';
import { ProductImage } from '../components/ProductMedia';
import { StocktakeModal } from '../components/StocktakeModal';
import { formatQty, roundQty } from '../lib/quantity';
import { buildRestockingSuggestions } from '../lib/analyticsEngine';
import { fetchAutoProductImage, isBrowserOnline } from '../lib/autoProductImage';
import {
  daysUntilExpiry,
  downloadExcelCsv,
  formatKES,
  formatTimestamp,
  generateDocId,
  getExpiryTier,
  getStockCategoryGroup,
  logAuditEvent,
  MAIN_BRANCH_ID,
  matchesBranchFilter,
  matchesMedicineQuery,
  pushSystemNotification,
  resolveBranchId,
  sanitizeProductPhotoUrl,
  sanitizeString,
  STOCK_CATEGORY_GROUPS,
  STOCK_CATEGORY_OPTIONS,
} from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { isNetworkOrOfflineError, OfflineQueuedOp } from '../lib/offlineCache';
import { scopedDoc } from '../lib/tenantScope';
import { useSessionState } from '../lib/sessionProgress';
import { hasFeatureAccess, isSubscriptionOperational } from '../lib/subscriptionPolicy';
import { PlanUpgradeGate } from '../components/PlanUpgradeGate';
import { ETIMS_TAX_LABELS, resolveItemEtimsTaxType, suggestEtimsItemClsCd } from '../lib/etims';
import {
  getIndustryCatalogConfig,
  getIndustryCategoryGroup,
  getIndustryCategoryGroups,
  resolveIndustryDefinition,
  supportsWeightedAvgInventoryPricing,
} from '../lib/industryRegistry';
import { AdvancedInventoryPanel } from '../components/inventory/AdvancedInventoryPanel';
import {
  AdjustmentReason,
  BatchStatus,
  BLUEPRINT_LIMITS,
  Branch,
  BranchTransfer,
  EtimsTaxType,
  InventoryBatch,
  PriceHistoryEntry,
  Product,
  PurchaseOrder,
  Sale,
  StaffMember,
  StockAdjustment,
  StoreSettings,
  SubscriptionPlan,
  Supplier,
  TaxCategory,
} from '../types/pharmacy';

export interface InventoryNavigationIntent {
  tab?: 'all' | 'low_stock' | 'expiring' | 'expired' | 'restock' | 'transfers' | 'adjustments';
  openAddProduct?: boolean;
  nonce: number;
}

interface InventoryViewProps {
  staff: StaffMember;
  settings: StoreSettings;
  products: Product[];
  batches: InventoryBatch[];
  priceHistory?: PriceHistoryEntry[];
  sales?: Sale[];
  purchaseOrders?: PurchaseOrder[];
  suppliers: Supplier[];
  adjustments: StockAdjustment[];
  branches?: Branch[];
  branchTransfers?: BranchTransfer[];
  activeBranchId?: string;
  subscription?: SubscriptionPlan | null;
  onOpenBilling?: () => void;
  navigationIntent?: InventoryNavigationIntent | null;
  onConsumeIntent?: () => void;
  onCreatePurchaseOrderFromRestock?: (
    draftItems: Array<{
      productId: string;
      productName: string;
      qtyOrdered: number;
      unitCost: number;
      supplierId?: string;
    }>
  ) => void;
  onInspectProduct: (product: Product) => void;
  isOffline?: boolean;
  onQueueOfflineOp?: (op: OfflineQueuedOp) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

export const InventoryView: React.FC<InventoryViewProps> = ({
  staff,
  settings,
  products,
  batches,
  priceHistory = [],
  sales = [],
  purchaseOrders = [],
  suppliers,
  adjustments,
  branches = [],
  branchTransfers = [],
  activeBranchId = 'all',
  subscription,
  onOpenBilling,
  navigationIntent,
  onConsumeIntent,
  onCreatePurchaseOrderFromRestock,
  onInspectProduct,
  isOffline = false,
  onQueueOfflineOp,
  onNotify,
}) => {
  const isSubActive = subscription ? isSubscriptionOperational(subscription) : true;
  const canUseRestock = subscription ? hasFeatureAccess(subscription, 'restock_suggestions') : true;
  const canUseTransfers = subscription ? hasFeatureAccess(subscription, 'multi_branch') : true;
  const [tab, setTab] = useSessionState<
    'all' | 'low_stock' | 'expiring' | 'expired' | 'restock' | 'transfers' | 'adjustments'
  >('inv_tab', 'all');
  const [expiryWindowFilter, setExpiryWindowFilter] = useSessionState<
    'all_exp' | '30d' | '60d' | '90d' | 'expired'
  >('inv_exp_window', 'all_exp');
  const [groupFilter, setGroupFilter] = useSessionState<string>('inv_group_filter', 'All');
  const [search, setSearch] = useSessionState<string>('inv_search', '');
  const [expandedIds, setExpandedIds] = useSessionState<Record<string, boolean>>('inv_expanded_ids', {});

  // Modals
  const [productModalOpen, setProductModalOpen] = useSessionState<boolean>('inv_product_modal_open', false);
  const [editingProduct, setEditingProduct] = useSessionState<Product | null>('inv_editing_product', null);
  const [batchModalProduct, setBatchModalProduct] = useSessionState<Product | null>('inv_batch_modal_product', null);
  const [batchModalMode, setBatchModalMode] = useState<'add' | 'edit'>('add');
  const [editingBatch, setEditingBatch] = useState<{ batch: InventoryBatch; product: Product } | null>(null);
  const [editBatchNumber, setEditBatchNumber] = useState('');
  const [editExpiryDate, setEditExpiryDate] = useState('');
  const [editQtyReceived, setEditQtyReceived] = useState(0);
  const [editQtyRemaining, setEditQtyRemaining] = useState(0);
  const [editCostPrice, setEditCostPrice] = useState(0);
  const [editSellingPrice, setEditSellingPrice] = useState(0);
  const [editBatchBranchId, setEditBatchBranchId] = useState(MAIN_BRANCH_ID);
  const [editBatchStatus, setEditBatchStatus] = useState<BatchStatus>('active');
  const [adjustModalBatch, setAdjustModalBatch] = useSessionState<{ batch: InventoryBatch; product: Product } | null>('inv_adjust_modal_batch', null);
  const [transferModalBatch, setTransferModalBatch] = useState<{ batch: InventoryBatch; product: Product } | null>(null);
  const [previewPhotoProduct, setPreviewPhotoProduct] = useSessionState<Product | null>('inv_preview_photo_product', null);
  const [deletingProduct, setDeletingProduct] = useState<Product | null>(null);
  const [saving, setSaving] = useState(false);
  const [autoFindingPhoto, setAutoFindingPhoto] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerMode, setScannerMode] = useState<ScannerMode>('barcode');
  const [scannerTarget, setScannerTarget] = useState<'toolbar' | 'form'>('toolbar');
  const [bulkImportOpen, setBulkImportOpen] = useState(false);
  const [stocktakeOpen, setStocktakeOpen] = useState(false);
  const [pendingBatchScan, setPendingBatchScan] = useState<{
    batchNumber?: string;
    expiryDate?: string;
  } | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Product form
  const [sku, setSku] = useSessionState<string>('inv_sku', '');
  const [barcode, setBarcode] = useSessionState<string>('inv_barcode', '');
  const [brandName, setBrandName] = useSessionState<string>('inv_brand_name', '');
  const [genericName, setGenericName] = useSessionState<string>('inv_generic_name', '');
  const [activeIngredient, setActiveIngredient] = useSessionState<string>('inv_active_ing', '');
  const [manufacturer, setManufacturer] = useSessionState<string>('inv_manufacturer', '');
  const [category, setCategory] = useSessionState<string>('inv_category', '');
  const [dosageForm, setDosageForm] = useSessionState<string>('inv_dosage_form', 'Tablet');
  const [strength, setStrength] = useSessionState<string>('inv_strength', '');
  const [unitOfMeasure, setUnitOfMeasure] = useSessionState<string>('inv_uom', 'Strip (10s)');
  const [isRxRequired, setIsRxRequired] = useSessionState<boolean>('inv_rx_req', false);
  const [isControlled, setIsControlled] = useSessionState<boolean>('inv_controlled', false);
  const [drugClass, setDrugClass] = useSessionState<string>('inv_drug_class', '');
  const [tagsText, setTagsText] = useSessionState<string>('inv_tags', '');
  const [taxCategory, setTaxCategory] = useSessionState<TaxCategory>('inv_tax_cat', 'exempt');
  const [etimsTaxTyCd, setEtimsTaxTyCd] = useSessionState<EtimsTaxType>('inv_etims_tax', 'A');
  const [etimsItemClsCd, setEtimsItemClsCd] = useSessionState<string>('inv_etims_cls', '');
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
  const [batchBranchId, setBatchBranchId] = useSessionState<string>('inv_batch_branch_id', MAIN_BRANCH_ID);
  const [batchPhotoUrl, setBatchPhotoUrl] = useSessionState<string>('inv_batch_photo', '');

  // Adjustment form
  const [adjDelta, setAdjDelta] = useSessionState<number>('inv_adj_delta', -1);
  const [adjReason, setAdjReason] = useSessionState<AdjustmentReason>('inv_adj_reason', 'expired_writeoff');
  const [adjNotes, setAdjNotes] = useSessionState<string>('inv_adj_notes', '');

  // Transfer form
  const [transferToBranchId, setTransferToBranchId] = useState<string>('');
  const [transferQty, setTransferQty] = useState<number>(1);
  const [transferNotes, setTransferNotes] = useState<string>('');

  // Restock selection
  const [selectedRestockIds, setSelectedRestockIds] = useState<Record<string, boolean>>({});

  const activeIndustry = useMemo(
    () => resolveIndustryDefinition(settings.industryId),
    [settings.industryId]
  );
  const catalogCfg = useMemo(
    () => getIndustryCatalogConfig(activeIndustry.id, STOCK_CATEGORY_OPTIONS),
    [activeIndustry.id]
  );
  const isPharmacy = catalogCfg.isPharmacy;
  const hasWeightedCosting = supportsWeightedAvgInventoryPricing(activeIndustry.id);
  const industryCategoryGroups = useMemo(
    () => getIndustryCategoryGroups(activeIndustry.id, STOCK_CATEGORY_GROUPS),
    [activeIndustry.id]
  );

  const customCatStorageKey = `insight_pos_custom_cats_${activeIndustry.id}`;
  const [storedCustomCategories, setStoredCustomCategories] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(customCatStorageKey);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
        : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      const raw = localStorage.getItem(customCatStorageKey);
      const parsed = raw ? JSON.parse(raw) : [];
      setStoredCustomCategories(
        Array.isArray(parsed)
          ? parsed.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
          : []
      );
    } catch {
      setStoredCustomCategories([]);
    }
  }, [customCatStorageKey]);

  const [addingCategoryInForm, setAddingCategoryInForm] = useState(false);
  const [addingCategoryInBar, setAddingCategoryInBar] = useState(false);
  const [newCategoryInput, setNewCategoryInput] = useState('');

  const builtInCategoryNamesLower = useMemo(() => {
    const set = new Set<string>();
    for (const grp of catalogCfg.categoryGroups) {
      for (const opt of grp.options) set.add(opt.trim().toLowerCase());
    }
    return set;
  }, [catalogCfg.categoryGroups]);

  const customCategories = useMemo(() => {
    const map = new Map<string, string>();
    const addCandidate = (raw?: string) => {
      const clean = (raw || '').trim();
      if (!clean) return;
      const lower = clean.toLowerCase();
      if (builtInCategoryNamesLower.has(lower)) return;
      if (!map.has(lower)) map.set(lower, clean);
    };
    storedCustomCategories.forEach(addCandidate);
    products.forEach((p) => addCandidate(p.category));
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b));
  }, [storedCustomCategories, products, builtInCategoryNamesLower]);

  const allCategoryGroups = useMemo(() => {
    const seen = new Set(industryCategoryGroups.map((g) => g.toLowerCase()));
    const extras = customCategories.filter((c) => !seen.has(c.toLowerCase()));
    return [...industryCategoryGroups, ...extras];
  }, [industryCategoryGroups, customCategories]);

  const handleAddCustomCategory = (rawName: string, selectInForm: boolean) => {
    const clean = sanitizeString(rawName.trim(), BLUEPRINT_LIMITS.categoryMax);
    if (!clean) {
      onNotify('Enter a category name.', 'error');
      return;
    }
    const lower = clean.toLowerCase();
    // Check if it already exists in built-in options
    for (const grp of catalogCfg.categoryGroups) {
      const match = grp.options.find((opt) => opt.toLowerCase() === lower);
      if (match) {
        if (selectInForm) setCategory(match);
        setNewCategoryInput('');
        setAddingCategoryInForm(false);
        setAddingCategoryInBar(false);
        onNotify(`Category "${match}" already exists.`, 'info');
        return;
      }
    }
    // Check if it already exists in custom categories
    const existingCustom = customCategories.find((c) => c.toLowerCase() === lower);
    if (existingCustom) {
      if (selectInForm) setCategory(existingCustom);
      else setGroupFilter(existingCustom);
      setNewCategoryInput('');
      setAddingCategoryInForm(false);
      setAddingCategoryInBar(false);
      onNotify(`Category "${existingCustom}" already exists.`, 'info');
      return;
    }
    const next = [...storedCustomCategories, clean];
    setStoredCustomCategories(next);
    try {
      localStorage.setItem(customCatStorageKey, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
    if (selectInForm) {
      setCategory(clean);
      setAddingCategoryInForm(false);
    } else {
      setAddingCategoryInBar(false);
      setGroupFilter(clean);
    }
    setNewCategoryInput('');
    onNotify(`Category "${clean}" added.`, 'success');
  };

  const resolveProductGroup = (cat?: string, form?: string) =>
    getIndustryCategoryGroup(cat, activeIndustry.id, (c) => getStockCategoryGroup(c, form));

  useEffect(() => {
    if (groupFilter !== 'All' && !allCategoryGroups.includes(groupFilter)) {
      setGroupFilter('All');
    }
  }, [activeIndustry.id, groupFilter, allCategoryGroups, setGroupFilter]);

  const isAdmin = staff.role === 'admin';
  const isPharmacistOrAdmin = staff.role === 'admin' || staff.role === 'pharmacist';

  useEffect(() => {
    if (!navigationIntent) return;
    if (navigationIntent.tab) {
      setTab(navigationIntent.tab);
    }
    if (navigationIntent.openAddProduct) {
      if (isPharmacistOrAdmin) {
        setEditingProduct(null);
        setSku(`SKU-${Math.floor(1000 + Math.random() * 9000)}`);
        setBarcode('');
        setBrandName('');
        setGenericName('');
        setActiveIngredient('');
        setManufacturer('');
        setCategory(catalogCfg.defaultCategory);
        setDosageForm(catalogCfg.defaultFormat);
        setStrength('');
        setUnitOfMeasure(catalogCfg.defaultUnit);
        setIsRxRequired(false);
        setIsControlled(false);
        setDrugClass('');
        setTagsText('');
        setTaxCategory(catalogCfg.defaultTaxCategory);
        setEtimsTaxTyCd(catalogCfg.defaultTaxCategory === 'standard' ? 'B' : 'A');
        setEtimsItemClsCd(suggestEtimsItemClsCd(catalogCfg.defaultCategory, settings.industryId));
        setReorderLevel(settings.lowStockDefaultThreshold);
        setDefaultSellingPrice(150);
        setPhotoUrl('');
        setProductModalOpen(true);
      } else {
        onNotify(`Only ${catalogCfg.managerNoun}s or Admins can register new ${activeIndustry.itemNounPlural.toLowerCase()}.`, 'info');
      }
    }
    onConsumeIntent?.();
  }, [navigationIntent?.nonce]);

  const branchBatches = useMemo(
    () => batches.filter((b) => matchesBranchFilter(b.branchId, activeBranchId)),
    [batches, activeBranchId]
  );

  const branchAdjustments = useMemo(
    () => adjustments.filter((a) => matchesBranchFilter(a.branchId, activeBranchId)),
    [adjustments, activeBranchId]
  );

  const restockSuggestions = useMemo(
    () =>
      buildRestockingSuggestions({
        products,
        batches: branchBatches,
        sales: sales.filter((s) => matchesBranchFilter(s.branchId, activeBranchId)),
        purchaseOrders: purchaseOrders.filter((p) => matchesBranchFilter(p.branchId, activeBranchId)),
        suppliers,
        activeBranchId,
        lookbackDays: 30,
      }),
    [products, branchBatches, sales, purchaseOrders, suppliers, activeBranchId]
  );

  const productMetrics = useMemo(() => {
    const map = new Map<
      string,
      {
        batches: InventoryBatch[];
        sellableQty: number;
        expiringSoonQty: number;
        exp30Qty: number;
        exp60Qty: number;
        exp90Qty: number;
        expiredQty: number;
      }
    >();

    for (const p of products) {
      map.set(p.id, {
        batches: [],
        sellableQty: 0,
        expiringSoonQty: 0,
        exp30Qty: 0,
        exp60Qty: 0,
        exp90Qty: 0,
        expiredQty: 0,
      });
    }
    for (const b of branchBatches) {
      const entry = map.get(b.productId);
      if (!entry) continue;
      entry.batches.push(b);
      const d = daysUntilExpiry(b.expiryDate);
      const tier = getExpiryTier(b.expiryDate, settings.expiryAlertDays);
      if (tier === 'expired' || b.status === 'expired' || d <= 0) {
        entry.expiredQty += b.qtyRemaining;
      } else if (b.status === 'active') {
        entry.sellableQty += b.qtyRemaining;
        if (d <= 30) entry.exp30Qty += b.qtyRemaining;
        if (d <= 60) entry.exp60Qty += b.qtyRemaining;
        if (d <= 90) entry.exp90Qty += b.qtyRemaining;
        if (tier === 'critical' || tier === 'warning') {
          entry.expiringSoonQty += b.qtyRemaining;
        }
      }
    }
    map.forEach((entry) => entry.batches.sort((a, b) => a.expiryDate.localeCompare(b.expiryDate)));
    return map;
  }, [products, branchBatches, settings.expiryAlertDays]);

  const filteredProducts = useMemo(() => {
    return products
      .filter((p) => {
        const m = productMetrics.get(p.id);
        if (!m) return false;
        if (tab === 'low_stock') return m.sellableQty <= p.reorderLevel;
        if (tab === 'expiring') {
          if (expiryWindowFilter === '30d') return m.exp30Qty > 0;
          if (expiryWindowFilter === '60d') return m.exp60Qty > 0;
          if (expiryWindowFilter === '90d') return m.exp90Qty > 0;
          if (expiryWindowFilter === 'expired') return m.expiredQty > 0;
          return m.expiringSoonQty > 0;
        }
        if (tab === 'expired') return m.expiredQty > 0;
        return true;
      })
      .filter((p) => {
        if (groupFilter === 'All') return true;
        return (
          resolveProductGroup(p.category, p.dosageForm) === groupFilter ||
          (p.category || '').trim().toLowerCase() === groupFilter.toLowerCase()
        );
      })
      .filter((p) => matchesMedicineQuery(p, search));
  }, [products, productMetrics, tab, expiryWindowFilter, groupFilter, search, activeIndustry.id]);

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
        resolveProductGroup(p.category, p.dosageForm),
        p.category,
        m.sellableQty,
        p.reorderLevel,
        m.expiringSoonQty,
        m.expiredQty,
        p.defaultSellingPrice.toFixed(2),
      ];
    });

    downloadExcelCsv({
      filename: `${isPharmacy ? 'pharmacy' : activeIndustry.id}-stock-${tab}-${new Date().toISOString().slice(0, 10)}.csv`,
      reportTitle: isPharmacy ? 'STOCK & EXPIRY INVENTORY REGISTER' : 'INVENTORY STOCK REGISTER',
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
        isPharmacy ? 'Brand Name' : 'Product Name',
        isPharmacy ? 'Generic Name' : 'Variant / Spec',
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
      setActiveIngredient(prod.activeIngredient || '');
      setManufacturer(prod.manufacturer || '');
      setCategory(prod.category);
      setDosageForm(prod.dosageForm);
      setStrength(prod.strength || '');
      setUnitOfMeasure(prod.unitOfMeasure);
      setIsRxRequired(prod.isRxRequired);
      setIsControlled(prod.isControlled);
      setDrugClass(prod.drugClass || '');
      setTagsText(prod.interactionTags.join(', '));
      setTaxCategory(prod.taxCategory);
      setEtimsTaxTyCd(resolveItemEtimsTaxType(prod));
      setEtimsItemClsCd(prod.etimsItemClsCd || suggestEtimsItemClsCd(prod.category, settings.industryId));
      setReorderLevel(prod.reorderLevel);
      setDefaultSellingPrice(prod.defaultSellingPrice);
      setPhotoUrl(sanitizeProductPhotoUrl(prod.photoUrl));
    } else {
      setEditingProduct(null);
      setSku(`SKU-${Math.floor(1000 + Math.random() * 9000)}`);
      setBarcode('');
      setBrandName('');
      setGenericName('');
      setActiveIngredient('');
      setManufacturer('');
      setCategory(catalogCfg.defaultCategory);
      setDosageForm(catalogCfg.defaultFormat);
      setStrength('');
      setUnitOfMeasure(catalogCfg.defaultUnit);
      setIsRxRequired(false);
      setIsControlled(false);
      setDrugClass('');
      setTagsText('');
      setTaxCategory(catalogCfg.defaultTaxCategory);
      setEtimsTaxTyCd(catalogCfg.defaultTaxCategory === 'standard' ? 'B' : 'A');
      setEtimsItemClsCd(suggestEtimsItemClsCd(catalogCfg.defaultCategory, settings.industryId));
      setReorderLevel(settings.lowStockDefaultThreshold);
      setDefaultSellingPrice(150);
      setPhotoUrl('');
    }
    setProductModalOpen(true);
  };

  const allCategoryOptionNames = useMemo(() => {
    const names: string[] = [];
    for (const grp of catalogCfg.categoryGroups) {
      for (const opt of grp.options) names.push(opt);
    }
    for (const c of customCategories) names.push(c);
    return Array.from(new Set(names));
  }, [catalogCfg.categoryGroups, customCategories]);

  const handleInventoryBarcodeDetected = (code: string) => {
    const cleaned = code.trim();
    if (!cleaned) return;
    if (scannerTarget === 'form' && productModalOpen) {
      setBarcode(cleaned);
      onNotify(`Barcode set to ${cleaned}.`, 'success');
      return;
    }
    const lower = cleaned.toLowerCase();
    const matched = products.find(
      (p) => (p.barcode && p.barcode.toLowerCase() === lower) || p.sku.toLowerCase() === lower
    );
    if (matched) {
      setSearch(cleaned);
      onNotify(`Found "${matched.brandName}" (${cleaned}).`, 'success');
      if (isPharmacistOrAdmin) {
        openProductModal(matched);
      }
    } else if (isPharmacistOrAdmin) {
      openProductModal();
      setBarcode(cleaned);
      onNotify(`New barcode ${cleaned} — fill in product details or scan package.`, 'info');
    } else {
      setSearch(cleaned);
      onNotify(`No item matched barcode ${cleaned}.`, 'info');
    }
  };

  const handlePackageScanned = (details: ScannedProductDetails) => {
    const shouldOpenNewForm = !productModalOpen;
    if (shouldOpenNewForm) {
      openProductModal();
    }
    if (details.brandName) setBrandName(sanitizeString(details.brandName, BLUEPRINT_LIMITS.productNameMax));
    if (details.genericName) {
      setGenericName(sanitizeString(details.genericName, BLUEPRINT_LIMITS.productNameMax));
    } else if (details.brandName) {
      setGenericName(sanitizeString(details.brandName, BLUEPRINT_LIMITS.productNameMax));
    }
    if (details.activeIngredient) {
      setActiveIngredient(sanitizeString(details.activeIngredient, BLUEPRINT_LIMITS.productNameMax));
    }
    if (details.manufacturer) {
      setManufacturer(sanitizeString(details.manufacturer, BLUEPRINT_LIMITS.displayNameMax));
    }
    if (details.barcode) {
      setBarcode(sanitizeString(details.barcode, BLUEPRINT_LIMITS.barcodeMax));
    }
    if (details.dosageForm) {
      setDosageForm(sanitizeString(details.dosageForm, BLUEPRINT_LIMITS.dosageFormMax));
    }
    if (details.strength) {
      setStrength(sanitizeString(details.strength, BLUEPRINT_LIMITS.strengthMax));
    }
    if (details.unitOfMeasure) {
      setUnitOfMeasure(sanitizeString(details.unitOfMeasure, BLUEPRINT_LIMITS.unitMax));
    }
    if (details.drugClass) {
      setDrugClass(sanitizeString(details.drugClass, BLUEPRINT_LIMITS.drugClassMax));
    }
    if (isPharmacy) {
      setIsRxRequired(Boolean(details.isRxRequired));
    }
    if (details.category) {
      const catClean = sanitizeString(details.category, BLUEPRINT_LIMITS.categoryMax);
      const lower = catClean.toLowerCase();
      let matchedCat = '';
      for (const opt of allCategoryOptionNames) {
        if (opt.toLowerCase() === lower) {
          matchedCat = opt;
          break;
        }
      }
      if (matchedCat) {
        setCategory(matchedCat);
        setEtimsItemClsCd(suggestEtimsItemClsCd(matchedCat, settings.industryId));
      } else {
        setCategory(catClean);
        setEtimsItemClsCd(suggestEtimsItemClsCd(catClean, settings.industryId));
      }
    }
    if (details.photoDataUrl) {
      setPhotoUrl(details.photoDataUrl);
    }
    if (details.batchNumber || details.expiryDate) {
      setPendingBatchScan({
        batchNumber: details.batchNumber || undefined,
        expiryDate: details.expiryDate || undefined,
      });
    }
    onNotify(
      `Auto-filled details for "${details.brandName || details.genericName || 'scanned item'}". Review and save.`,
      'success'
    );
  };

  const handleAutoFindProductPhoto = async () => {
    if (isOffline || !isBrowserOnline()) {
      onNotify('Connect to the internet to auto-find a matching product photo.', 'info');
      return;
    }
    const cleanBrand = brandName.trim();
    const cleanGeneric = genericName.trim();
    const cleanBarcode = barcode.trim();
    if (!cleanBrand && !cleanGeneric && !cleanBarcode) {
      onNotify(`Enter the ${activeIndustry.itemNoun.toLowerCase()} name or barcode first.`, 'info');
      return;
    }
    setAutoFindingPhoto(true);
    try {
      const found = await fetchAutoProductImage(
        {
          brandName: cleanBrand,
          genericName: cleanGeneric,
          category,
          barcode: cleanBarcode,
          industryId: activeIndustry.id,
          strength,
          dosageForm,
        },
        { bypassCache: true, timeoutMs: 6500 }
      );
      if (found) {
        setPhotoUrl(found);
        onNotify(`Matched photo found for ${cleanBrand || cleanGeneric}.`, 'success');
      } else {
        onNotify('No matching online photo found. You can snap or upload one.', 'info');
      }
    } finally {
      setAutoFindingPhoto(false);
    }
  };

  const handleAutoFindBatchPhoto = async () => {
    if (!batchModalProduct) return;
    if (isOffline || !isBrowserOnline()) {
      onNotify('Connect to the internet to auto-find a matching product photo.', 'info');
      return;
    }
    setAutoFindingPhoto(true);
    try {
      const found = await fetchAutoProductImage(
        {
          brandName: batchModalProduct.brandName,
          genericName: batchModalProduct.genericName,
          category: batchModalProduct.category,
          barcode: batchModalProduct.barcode,
          industryId: activeIndustry.id,
          strength: batchModalProduct.strength,
          dosageForm: batchModalProduct.dosageForm,
        },
        { bypassCache: true, timeoutMs: 6500 }
      );
      if (found) {
        setBatchPhotoUrl(found);
        onNotify(`Matched photo found for ${batchModalProduct.brandName}.`, 'success');
      } else {
        onNotify('No matching online photo found. You can snap or upload one.', 'info');
      }
    } finally {
      setAutoFindingPhoto(false);
    }
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isPharmacistOrAdmin) {
      onNotify(`Only ${catalogCfg.managerNoun}s or Admins can edit the master catalog.`, 'error');
      return;
    }
    setSaving(true);
    const interactionTags = tagsText
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
      .slice(0, BLUEPRINT_LIMITS.interactionTagsMax);

    const now = serverTimestamp();
    let safePhotoUrl = sanitizeProductPhotoUrl(photoUrl);
    const onlineNow = !isOffline && isBrowserOnline();
    if (!safePhotoUrl && onlineNow) {
      const autoUrl = await fetchAutoProductImage(
        {
          brandName: sanitizeString(brandName, BLUEPRINT_LIMITS.productNameMax),
          genericName: sanitizeString(genericName, BLUEPRINT_LIMITS.productNameMax),
          category: sanitizeString(category, BLUEPRINT_LIMITS.categoryMax),
          barcode: sanitizeString(barcode, BLUEPRINT_LIMITS.barcodeMax),
          industryId: activeIndustry.id,
          strength: sanitizeString(strength, BLUEPRINT_LIMITS.strengthMax),
          dosageForm: sanitizeString(dosageForm, BLUEPRINT_LIMITS.dosageFormMax),
        },
        { timeoutMs: 4500 }
      );
      if (autoUrl) {
        safePhotoUrl = sanitizeProductPhotoUrl(autoUrl);
      }
    }
    const productId = editingProduct ? editingProduct.id : generateDocId('prod');
    const cleanData = {
      sku: sanitizeString(sku, BLUEPRINT_LIMITS.skuMax),
      barcode: sanitizeString(barcode, BLUEPRINT_LIMITS.barcodeMax),
      brandName: sanitizeString(brandName, BLUEPRINT_LIMITS.productNameMax),
      genericName: sanitizeString(genericName, BLUEPRINT_LIMITS.productNameMax),
      activeIngredient: sanitizeString(activeIngredient, BLUEPRINT_LIMITS.productNameMax),
      manufacturer: sanitizeString(manufacturer, 120),
      category: sanitizeString(category, BLUEPRINT_LIMITS.categoryMax),
      dosageForm: sanitizeString(dosageForm, BLUEPRINT_LIMITS.dosageFormMax),
      strength: sanitizeString(strength, BLUEPRINT_LIMITS.strengthMax),
      unitOfMeasure: sanitizeString(unitOfMeasure, BLUEPRINT_LIMITS.unitMax),
      isRxRequired,
      isControlled,
      drugClass: sanitizeString(drugClass, BLUEPRINT_LIMITS.drugClassMax),
      interactionTags,
      taxCategory,
      etimsTaxTyCd,
      etimsItemClsCd: sanitizeString(etimsItemClsCd, BLUEPRINT_LIMITS.etimsCodeMax),
      reorderLevel: Math.max(0, Number(reorderLevel) || 0),
      defaultSellingPrice: Math.max(0, Number(defaultSellingPrice) || 0),
      photoUrl: safePhotoUrl,
      active: editingProduct ? editingProduct.active : true,
    };

    const queueProductOffline = () => {
      if (!onQueueOfflineOp) {
        onNotify('Offline catalog queueing is unavailable right now.', 'error');
        return;
      }
      onQueueOfflineOp({
        id: generateDocId('qop'),
        type: 'product_upsert',
        createdAtIso: new Date().toISOString(),
        mode: editingProduct ? 'update' : 'create',
        productId,
        createdByUid: staff.uid,
        data: cleanData,
      });
      setProductModalOpen(false);
      onNotify(
        `Offline Mode: ${editingProduct ? 'Updated' : 'Added'} ${cleanData.brandName} locally & queued for sync.`,
        'info'
      );
    };

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queueProductOffline();
      setSaving(false);
      return;
    }

    try {
      if (editingProduct) {
        await updateDoc(scopedDoc(db, 'products', productId), {
          ...cleanData,
          updatedAt: now,
        });
        void logAuditEvent({
          action: 'product_updated',
          category: 'inventory',
          summary: `Updated product ${cleanData.brandName}`,
          entityId: productId,
          staff,
        });
        onNotify(`Updated ${cleanData.brandName}.`, 'success');
      } else {
        await setDoc(scopedDoc(db, 'products', productId), {
          ...cleanData,
          createdByUid: staff.uid,
          createdAt: now,
          updatedAt: now,
        });
        void logAuditEvent({
          action: 'product_created',
          category: 'inventory',
          summary: `Added new product ${cleanData.brandName}`,
          entityId: productId,
          staff,
        });
        onNotify(`Added ${cleanData.brandName} to catalog.`, 'success');
      }
      setProductModalOpen(false);
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queueProductOffline();
      } else {
        handleFirestoreError(error, editingProduct ? OperationType.UPDATE : OperationType.CREATE, 'products');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleToggleArchiveProduct = async (prod: Product) => {
    if (!isPharmacistOrAdmin) return;
    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      onNotify('Archiving or restoring items requires an internet connection.', 'info');
      return;
    }
    const nextActive = !prod.active;
    setSaving(true);
    try {
      await updateDoc(scopedDoc(db, 'products', prod.id), {
        active: nextActive,
        updatedAt: serverTimestamp(),
      });
      void logAuditEvent({
        action: nextActive ? 'product_restored' : 'product_archived',
        category: 'inventory',
        summary: `${nextActive ? 'Restored' : 'Hidden'} ${prod.brandName} (${prod.sku})`,
        entityId: prod.id,
        staff,
      });
      if (editingProduct?.id === prod.id) {
        setEditingProduct({ ...prod, active: nextActive });
      }
      onNotify(
        nextActive
          ? `${prod.brandName} is now active in POS & reports.`
          : `${prod.brandName} is hidden from active POS checkout.`,
        'success'
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `products/${prod.id}`);
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDeleteProduct = async () => {
    if (!deletingProduct) return;
    if (!isAdmin) {
      onNotify('Only Admins can permanently delete items from stock.', 'error');
      setDeletingProduct(null);
      return;
    }
    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      onNotify('Deleting stock items requires an internet connection.', 'info');
      return;
    }

    const target = deletingProduct;
    const attachedBatches = batches.filter((b) => b.productId === target.id);
    setSaving(true);
    try {
      // Delete attached batches first in safe chunks (<500 ops per Firestore writeBatch)
      const CHUNK_SIZE = 400;
      for (let i = 0; i < attachedBatches.length; i += CHUNK_SIZE) {
        const wb = writeBatch(db);
        const slice = attachedBatches.slice(i, i + CHUNK_SIZE);
        for (const b of slice) {
          wb.delete(scopedDoc(db, 'batches', b.id));
        }
        await wb.commit();
      }
      const finalBatch = writeBatch(db);
      finalBatch.delete(scopedDoc(db, 'products', target.id));
      await finalBatch.commit();

      void logAuditEvent({
        action: 'product_deleted',
        category: 'inventory',
        summary: `Deleted ${target.brandName} (${target.sku}) and ${attachedBatches.length} stock batch(es)`,
        entityId: target.id,
        staff,
      });
      setDeletingProduct(null);
      if (editingProduct?.id === target.id) {
        setProductModalOpen(false);
        setEditingProduct(null);
      }
      onNotify(`Deleted ${target.brandName} from stock.`, 'success');
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        onNotify('Could not reach the server to delete this item. Please retry online.', 'error');
      } else {
        handleFirestoreError(error, OperationType.DELETE, `products/${target.id}`);
      }
    } finally {
      setSaving(false);
    }
  };

  const loadBatchIntoEditFields = (batch: InventoryBatch) => {
    setEditBatchNumber(batch.batchNumber);
    setEditExpiryDate(batch.expiryDate);
    setEditQtyReceived(batch.qtyReceived);
    setEditQtyRemaining(batch.qtyRemaining);
    setEditCostPrice(batch.costPrice);
    setEditSellingPrice(batch.sellingPrice);
    setEditBatchBranchId(resolveBranchId(batch.branchId));
    setEditBatchStatus(batch.status);
  };

  const openBatchModal = (prod: Product, mode: 'add' | 'edit' = 'add', targetBatch?: InventoryBatch) => {
    const nextYear = new Date();
    nextYear.setFullYear(nextYear.getFullYear() + 1);
    setBatchModalProduct(prod);
    setBatchNumber(pendingBatchScan?.batchNumber || `LOT-${Math.floor(10000 + Math.random() * 90000)}`);
    setExpiryDate(pendingBatchScan?.expiryDate || nextYear.toISOString().slice(0, 10));
    setPendingBatchScan(null);
    setQtyReceived(50);
    setCostPrice(Math.round(prod.defaultSellingPrice * 0.65));
    setSellingPrice(prod.defaultSellingPrice);
    setSupplierId(suppliers[0]?.id || '');
    const defaultBr = activeBranchId && activeBranchId !== 'all' ? activeBranchId : MAIN_BRANCH_ID;
    setBatchBranchId(defaultBr);
    setBatchPhotoUrl(sanitizeProductPhotoUrl(prod.photoUrl));

    const prodBatches = productMetrics.get(prod.id)?.batches || [];
    const chosenBatch = targetBatch || prodBatches[0] || null;
    if (chosenBatch) {
      setEditingBatch({ batch: chosenBatch, product: prod });
      loadBatchIntoEditFields(chosenBatch);
    } else {
      setEditingBatch(null);
    }
    setBatchModalMode(mode === 'edit' && chosenBatch ? 'edit' : 'add');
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
    const initialStatus: 'active' | 'expired' = daysUntilExpiry(expiryDate) <= 0 ? 'expired' : 'active';
    let safeNewPhoto = sanitizeProductPhotoUrl(batchPhotoUrl);
    const existingPhoto = sanitizeProductPhotoUrl(batchModalProduct.photoUrl);
    const onlineForBatch = !isOffline && isBrowserOnline();
    if (!safeNewPhoto && !existingPhoto && onlineForBatch) {
      const autoUrl = await fetchAutoProductImage(
        {
          brandName: batchModalProduct.brandName,
          genericName: batchModalProduct.genericName,
          category: batchModalProduct.category,
          barcode: batchModalProduct.barcode,
          industryId: activeIndustry.id,
          strength: batchModalProduct.strength,
          dosageForm: batchModalProduct.dosageForm,
        },
        { timeoutMs: 4000 }
      );
      if (autoUrl) {
        safeNewPhoto = sanitizeProductPhotoUrl(autoUrl);
      }
    }
    const resolvedBranch = branches.find((b) => b.id === batchBranchId);
    const targetBranchId = resolvedBranch?.id || MAIN_BRANCH_ID;
    const targetBranchName = resolvedBranch?.name || settings.branchName || 'Main Branch';
    const cleanBatchNum = sanitizeString(batchNumber, BLUEPRINT_LIMITS.batchNumberMax);
    const safeQty = roundQty(Number(qtyReceived) || 0);
    if (safeQty <= 0 || safeQty > 1000000) {
      onNotify('Quantity received must be greater than 0 (decimals allowed, e.g. 0.5, 12.5).', 'error');
      setSaving(false);
      return;
    }
    const safeCost = Math.max(0, Number(costPrice) || 0);
    const safeSell = Math.max(0, Number(sellingPrice) || 0);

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
        productId: batchModalProduct.id,
        batchNumber: cleanBatchNum,
        expiryDate,
        qtyReceived: safeQty,
        costPrice: safeCost,
        sellingPrice: safeSell,
        supplierId,
        branchId: targetBranchId,
        branchName: targetBranchName,
        status: initialStatus,
        createdByUid: staff.uid,
        ...(safeNewPhoto !== existingPhoto ? { updatedProductPhotoUrl: safeNewPhoto } : {}),
      });
      setBatchModalProduct(null);
      onNotify(
        `Offline Mode: Batch ${cleanBatchNum} (${safeQty} units) queued locally for sync.`,
        'info'
      );
    };

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queueBatchOffline();
      setSaving(false);
      return;
    }

    try {
      const wb = writeBatch(db);
      wb.set(scopedDoc(db, 'batches', batchId), {
        productId: batchModalProduct.id,
        batchNumber: cleanBatchNum,
        expiryDate,
        qtyReceived: safeQty,
        qtyRemaining: safeQty,
        costPrice: safeCost,
        sellingPrice: safeSell,
        supplierId,
        branchId: targetBranchId,
        branchName: targetBranchName,
        status: initialStatus,
        createdByUid: staff.uid,
        receivedAt: now,
        updatedAt: now,
      });
      if (safeNewPhoto !== existingPhoto) {
        wb.update(scopedDoc(db, 'products', batchModalProduct.id), {
          photoUrl: safeNewPhoto,
          updatedAt: now,
        });
      }
      await wb.commit();
      void logAuditEvent({
        action: 'batch_received',
        category: 'inventory',
        summary: `Added batch ${cleanBatchNum} (${safeQty} units) for ${batchModalProduct.brandName}`,
        entityId: batchId,
        details: `Branch: ${targetBranchName} · Exp: ${expiryDate}`,
        staff,
        branchId: targetBranchId,
      });
      setBatchModalProduct(null);
      onNotify(`Received batch ${cleanBatchNum} for ${batchModalProduct.brandName}.`, 'success');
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

  const openEditBatchModal = (batch: InventoryBatch, product: Product) => {
    openBatchModal(product, 'edit', batch);
  };

  const handleSaveEditedBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBatch || !isPharmacistOrAdmin) return;
    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      onNotify('Editing a saved batch requires an active internet connection.', 'error');
      return;
    }

    const { batch: b, product: p } = editingBatch;
    const cleanBatchNum = sanitizeString(editBatchNumber.trim(), BLUEPRINT_LIMITS.batchNumberMax);
    const cleanExpiry = editExpiryDate.trim();
    const safeRecv = roundQty(Number(editQtyReceived) || 0);
    const rawRem = roundQty(Number(editQtyRemaining) || 0);
    const safeCost = Math.max(0, Number(editCostPrice) || 0);
    const safeSell = Math.max(0, Number(editSellingPrice) || 0);

    if (!cleanBatchNum) {
      onNotify('Enter a valid batch number.', 'error');
      return;
    }
    if (!BLUEPRINT_LIMITS.expiryPattern.test(cleanExpiry)) {
      onNotify('Expiry date must be in YYYY-MM-DD format.', 'error');
      return;
    }
    if (safeRecv < 0 || safeRecv > 1000000) {
      onNotify('Quantity received must be between 0 and 1,000,000.', 'error');
      return;
    }
    if (rawRem < 0 || rawRem > safeRecv + 0.0001) {
      onNotify(`Remaining quantity must be between 0 and received quantity (${formatQty(safeRecv)}).`, 'error');
      return;
    }
    const safeRem = Math.min(rawRem, safeRecv);

    const resolvedBranch = branches.find((br) => br.id === editBatchBranchId);
    const resolvedBranchId = resolvedBranch?.id || MAIN_BRANCH_ID;
    const resolvedBranchName = resolvedBranch?.name || settings.branchName || 'Main Branch';

    setSaving(true);
    try {
      await updateDoc(scopedDoc(db, 'batches', b.id), {
        batchNumber: cleanBatchNum,
        expiryDate: cleanExpiry,
        qtyReceived: safeRecv,
        qtyRemaining: safeRem,
        costPrice: safeCost,
        sellingPrice: safeSell,
        branchId: resolvedBranchId,
        branchName: sanitizeString(resolvedBranchName, BLUEPRINT_LIMITS.branchNameMax),
        status: editBatchStatus,
        updatedAt: serverTimestamp(),
      });
      void logAuditEvent({
        action: 'batch_edited',
        category: 'inventory',
        summary: `Edited batch ${cleanBatchNum} for ${p.brandName} (Recv: ${b.qtyReceived}→${safeRecv}, Rem: ${b.qtyRemaining}→${safeRem})`,
        entityId: b.id,
        details: `Expiry ${b.expiryDate}→${cleanExpiry}, Cost ${formatKES(b.costPrice)}→${formatKES(safeCost)}, Sell ${formatKES(b.sellingPrice)}→${formatKES(safeSell)}`,
        staff,
        branchId: resolvedBranchId,
      });
      setEditingBatch(null);
      setBatchModalProduct(null);
      setBatchModalMode('add');
      onNotify(`Updated batch ${cleanBatchNum} for ${p.brandName}.`, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `batches/${b.id}`);
    } finally {
      setSaving(false);
    }
  };

  const handleAdjustStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustModalBatch || !isPharmacistOrAdmin) return;
    const { batch: b, product: p } = adjustModalBatch;
    const cleanDelta = roundQty(Number(adjDelta) || 0);
    if (cleanDelta === 0) {
      onNotify('Enter a non-zero quantity change (e.g. -0.5, -2, or +1.5).', 'error');
      return;
    }
    const rawNextQty = roundQty(b.qtyRemaining + cleanDelta);
    if (rawNextQty < -0.0001 || rawNextQty > b.qtyReceived + 0.0001) {
      onNotify(`Adjusted quantity must stay between 0 and ${formatQty(b.qtyReceived)}.`, 'error');
      return;
    }
    const nextQty = Math.min(Math.max(0, rawNextQty), b.qtyReceived);

    setSaving(true);
    const adjId = generateDocId('adj');
    const now = serverTimestamp();
    const nextStatus = adjReason === 'expired_writeoff' && nextQty === 0 ? 'expired' : b.status;
    const batchBrId = resolveBranchId(b.branchId);
    const batchBrName = b.branchName || branches.find((br) => br.id === batchBrId)?.name || 'Main Branch';
    const cleanNotes = sanitizeString(adjNotes, BLUEPRINT_LIMITS.adjNotesMax);

    const queueAdjustmentOffline = () => {
      if (!onQueueOfflineOp) {
        onNotify('Offline stock adjustment queueing is unavailable right now.', 'error');
        return;
      }
      onQueueOfflineOp({
        id: generateDocId('qop'),
        type: 'stock_adjustment',
        createdAtIso: new Date().toISOString(),
        adjId,
        productId: p.id,
        productName: p.brandName,
        batchId: b.id,
        batchNumber: b.batchNumber,
        branchId: batchBrId,
        branchName: batchBrName,
        qtyDelta: cleanDelta,
        nextQtyRemaining: nextQty,
        nextBatchStatus: nextStatus,
        reason: adjReason,
        notes: cleanNotes,
        performedByUid: staff.uid,
        performedByName: staff.displayName,
      });
      setAdjustModalBatch(null);
      onNotify(`Offline Mode: Stock adjustment for batch ${b.batchNumber} queued locally for sync.`, 'info');
    };

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queueAdjustmentOffline();
      setSaving(false);
      return;
    }

    const wb = writeBatch(db);
    wb.update(scopedDoc(db, 'batches', b.id), {
      qtyRemaining: nextQty,
      status: nextStatus,
      updatedAt: now,
    });
    wb.set(scopedDoc(db, 'stockAdjustments', adjId), {
      productId: p.id,
      productName: p.brandName,
      batchId: b.id,
      batchNumber: b.batchNumber,
      branchId: batchBrId,
      branchName: batchBrName,
      qtyDelta: cleanDelta,
      reason: adjReason,
      notes: cleanNotes,
      performedByUid: staff.uid,
      performedByName: staff.displayName,
      createdAt: now,
    });

    try {
      await wb.commit();
      void logAuditEvent({
        action: 'stock_adjusted',
        category: 'inventory',
        summary: `Adjusted ${p.brandName} [${b.batchNumber}] by ${cleanDelta > 0 ? `+${formatQty(cleanDelta)}` : formatQty(cleanDelta)}`,
        entityId: adjId,
        details: `Reason: ${adjReason}${adjNotes ? ` · ${adjNotes}` : ''}`,
        staff,
        branchId: batchBrId,
      });
      void pushSystemNotification({
        category: 'stock_adjustment',
        severity: cleanDelta < 0 ? 'warning' : 'info',
        title: `Stock Adjusted: ${p.brandName}`,
        message: `${staff.displayName} adjusted Batch ${b.batchNumber} by ${formatQty(cleanDelta)} (${adjReason.replace('_', ' ')}).`,
        entityId: b.id,
        branchId: batchBrId,
        staff,
      });
      setAdjustModalBatch(null);
      onNotify(`Stock adjusted for batch ${b.batchNumber}.`, 'success');
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queueAdjustmentOffline();
      } else {
        handleFirestoreError(error, OperationType.WRITE, `stockAdjustments/${adjId}`);
      }
    } finally {
      setSaving(false);
    }
  };

  const openTransferModal = (batch: InventoryBatch, product: Product) => {
    const srcBrId = resolveBranchId(batch.branchId);
    const otherBranch = branches.find((br) => br.active && br.id !== srcBrId);
    setTransferModalBatch({ batch, product });
    setTransferToBranchId(otherBranch?.id || '');
    setTransferQty(Math.min(batch.qtyRemaining, 1));
    setTransferNotes('');
  };

  const handleTransferBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferModalBatch || !isPharmacistOrAdmin) return;
    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      onNotify('Inter-branch batch transfers require an internet connection.', 'info');
      return;
    }
    const { batch: b, product: p } = transferModalBatch;
    const fromBrId = resolveBranchId(b.branchId);
    const fromBrName = b.branchName || branches.find((br) => br.id === fromBrId)?.name || 'Main Branch';
    const destBranch = branches.find((br) => br.id === transferToBranchId);
    if (!destBranch || destBranch.id === fromBrId) {
      onNotify('Select a different destination branch.', 'error');
      return;
    }
    const rawTransferQty = roundQty(Number(transferQty) || 0);
    if (rawTransferQty <= 0 || rawTransferQty > b.qtyRemaining + 0.0001) {
      onNotify(`Transfer quantity must be greater than 0 and at most ${formatQty(b.qtyRemaining)}.`, 'error');
      return;
    }
    const qty = Math.min(rawTransferQty, b.qtyRemaining);

    setSaving(true);
    const now = serverTimestamp();
    const destBatchId = generateDocId('bat');
    const transferId = generateDocId('trf');
    const adjOutId = generateDocId('adj');
    const adjInId = generateDocId('adj');
    const cleanNotes = sanitizeString(transferNotes, BLUEPRINT_LIMITS.adjNotesMax);

    const wb = writeBatch(db);
    wb.update(scopedDoc(db, 'batches', b.id), {
      qtyRemaining: Math.max(0, roundQty(b.qtyRemaining - qty)),
      updatedAt: now,
    });
    wb.set(scopedDoc(db, 'batches', destBatchId), {
      productId: p.id,
      batchNumber: b.batchNumber,
      expiryDate: b.expiryDate,
      qtyReceived: qty,
      qtyRemaining: qty,
      costPrice: b.costPrice,
      sellingPrice: b.sellingPrice,
      supplierId: b.supplierId || '',
      poId: b.poId || '',
      branchId: destBranch.id,
      branchName: destBranch.name,
      status: b.status,
      createdByUid: staff.uid,
      receivedAt: now,
      updatedAt: now,
    });
    wb.set(scopedDoc(db, 'branchTransfers', transferId), {
      fromBranchId: fromBrId,
      fromBranchName: fromBrName,
      toBranchId: destBranch.id,
      toBranchName: destBranch.name,
      productId: p.id,
      productName: p.brandName,
      batchId: b.id,
      batchNumber: b.batchNumber,
      qtyTransferred: qty,
      ...(cleanNotes ? { notes: cleanNotes } : {}),
      performedByUid: staff.uid,
      performedByName: staff.displayName,
      createdAt: now,
    });
    wb.set(scopedDoc(db, 'stockAdjustments', adjOutId), {
      productId: p.id,
      productName: p.brandName,
      batchId: b.id,
      batchNumber: b.batchNumber,
      branchId: fromBrId,
      branchName: fromBrName,
      qtyDelta: -qty,
      reason: 'transfer_out',
      notes: `Transferred to ${destBranch.name}${cleanNotes ? ` · ${cleanNotes}` : ''}`,
      performedByUid: staff.uid,
      performedByName: staff.displayName,
      createdAt: now,
    });
    wb.set(scopedDoc(db, 'stockAdjustments', adjInId), {
      productId: p.id,
      productName: p.brandName,
      batchId: destBatchId,
      batchNumber: b.batchNumber,
      branchId: destBranch.id,
      branchName: destBranch.name,
      qtyDelta: qty,
      reason: 'transfer_in',
      notes: `Transferred from ${fromBrName}${cleanNotes ? ` · ${cleanNotes}` : ''}`,
      performedByUid: staff.uid,
      performedByName: staff.displayName,
      createdAt: now,
    });

    try {
      await wb.commit();
      void logAuditEvent({
        action: 'branch_transfer',
        category: 'branch',
        summary: `Transferred ${qty} x ${p.brandName} (${b.batchNumber}) from ${fromBrName} to ${destBranch.name}`,
        entityId: transferId,
        staff,
        branchId: destBranch.id,
      });
      void pushSystemNotification({
        category: 'stock_adjustment',
        severity: 'info',
        title: `Stock Transfer: ${p.brandName}`,
        message: `${qty} unit(s) moved from ${fromBrName} to ${destBranch.name}.`,
        entityId: transferId,
        branchId: destBranch.id,
        staff,
      });
      setTransferModalBatch(null);
      onNotify(`Transferred ${qty} unit(s) of ${p.brandName} to ${destBranch.name}.`, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `branchTransfers/${transferId}`);
    } finally {
      setSaving(false);
    }
  };

  // Keyboard shortcuts for Inventory actions (Ctrl & Shift only — no F or Alt keys)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const inInput = Boolean(
        target &&
          (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      );

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === '/' && !inInput && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (!inInput && !e.ctrlKey && !e.metaKey && !e.altKey && e.shiftKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'n' && isPharmacistOrAdmin) {
          e.preventDefault();
          openProductModal();
        } else if (lower === 'e' && tab !== 'adjustments' && tab !== 'transfers' && tab !== 'restock') {
          e.preventDefault();
          handleExportStockCsv();
        }
      } else if (e.key === 'Escape') {
        if (deletingProduct) setDeletingProduct(null);
        else if (transferModalBatch) setTransferModalBatch(null);
        else if (adjustModalBatch) setAdjustModalBatch(null);
        else if (batchModalProduct) {
          setBatchModalProduct(null);
          setEditingBatch(null);
          setBatchModalMode('add');
        } else if (productModalOpen) setProductModalOpen(false);
        else if (previewPhotoProduct) setPreviewPhotoProduct(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const inputCls =
    'w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600';

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            {!(hasWeightedCosting && tab === 'all') && (
              <div className="relative w-full sm:w-72">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={
                    isPharmacy
                      ? 'Search SKU, barcode, brand, generic… (Ctrl+/)'
                      : `Search SKU, barcode, ${activeIndustry.itemNoun.toLowerCase()}… (Ctrl+/)`
                  }
                  className="w-full pl-9 pr-10 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
                <button
                  type="button"
                  onClick={() => {
                    setScannerTarget('toolbar');
                    setScannerMode('barcode');
                    setScannerOpen(true);
                  }}
                  title="Scan Barcode with Camera"
                  aria-label="Scan barcode with camera"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[#1565C0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/60 rounded-md cursor-pointer"
                >
                  <Barcode className="w-4 h-4" />
                </button>
              </div>
            )}
            <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg overflow-x-auto">
              {(
                [
                  { id: 'all', label: hasWeightedCosting ? 'Current Stock & Costing' : 'All Stock' },
                  { id: 'low_stock', label: 'Low Stock' },
                  { id: 'expiring', label: `Expiring <= ${settings.expiryAlertDays}d` },
                  { id: 'expired', label: 'Expired' },
                  { id: 'restock', label: `Restock (${restockSuggestions.length})${!canUseRestock ? ' · Pro' : ''}` },
                  ...(isPharmacistOrAdmin
                    ? [{ id: 'transfers' as const, label: `Transfers${!canUseTransfers ? ' · Pro' : ''}` }]
                    : []),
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

          <div className="flex flex-wrap items-center gap-2">
            {tab !== 'adjustments' && tab !== 'transfers' && tab !== 'restock' && !(hasWeightedCosting && tab === 'all') && (
              <button
                type="button"
                onClick={handleExportStockCsv}
                title="Export CSV (Shift+E)"
                className="group inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export CSV</span>
                <kbd className="hidden group-hover:inline-block group-focus-visible:inline-block px-1 py-0.5 text-[10px] font-mono-num bg-white/80 dark:bg-slate-900 text-slate-500 dark:text-slate-400 rounded border border-slate-200 dark:border-slate-700">
                  Shift+E
                </kbd>
              </button>
            )}
            {isPharmacistOrAdmin && (
              <>
                <button
                  type="button"
                  onClick={() => setBulkImportOpen(true)}
                  title="Bulk import products from CSV or Excel paste"
                  className="inline-flex items-center gap-1.5 px-3 py-2 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:hover:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Import CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStocktakeOpen(true)}
                  title="Run a live physical stocktake / cycle count"
                  className="inline-flex items-center gap-1.5 px-3 py-2 bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <ClipboardCheck className="w-3.5 h-3.5" />
                  <span>Stocktake</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setScannerTarget('toolbar');
                    setScannerMode('package');
                    setScannerOpen(true);
                  }}
                  title="Scan product package photo to auto-fill details"
                  className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#EFF6FF] hover:bg-blue-100 dark:bg-blue-950/60 dark:hover:bg-blue-900/60 text-[#1565C0] dark:text-blue-300 border border-blue-200 dark:border-blue-800 text-xs font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Scan Package</span>
                </button>
                <button
                  type="button"
                  onClick={() => openProductModal()}
                  title={`Add ${activeIndustry.itemNoun} (Shift+N)`}
                  className="group inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add {activeIndustry.itemNoun}</span>
                  <kbd className="hidden group-hover:inline-block group-focus-visible:inline-block px-1.5 py-0.5 text-[10px] font-mono-num font-bold bg-white/20 text-white rounded border border-white/25">
                    Shift+N
                  </kbd>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Expiry Horizon Sub-Filter */}
        {tab === 'expiring' && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mr-1">
              Expiry Window:
            </span>
            {(
              [
                { id: 'all_exp', label: `Alert <= ${settings.expiryAlertDays}d` },
                { id: '30d', label: 'Within 30 Days' },
                { id: '60d', label: 'Within 60 Days' },
                { id: '90d', label: 'Within 90 Days' },
                { id: 'expired', label: 'Already Expired' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setExpiryWindowFilter(opt.id)}
                className={`px-2.5 py-1 text-[11px] font-semibold rounded-lg cursor-pointer ${
                  expiryWindowFilter === opt.id
                    ? 'bg-amber-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}

        {/* Stock Category Group Filter */}
        {tab !== 'adjustments' && tab !== 'transfers' && tab !== 'restock' && !(hasWeightedCosting && tab === 'all') && (
          <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-1.5 overflow-x-auto">
              <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mr-1 whitespace-nowrap shrink-0">
                {isPharmacy ? 'Stock Group:' : 'Category Group:'}
              </span>
              {(['All', ...allCategoryGroups] as const).map((grp) => (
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
              {isPharmacistOrAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setAddingCategoryInBar((open) => !open);
                    setAddingCategoryInForm(false);
                    setNewCategoryInput('');
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg border border-dashed border-[#1565C0]/60 text-[#1565C0] dark:text-blue-400 hover:bg-[#EFF6FF] dark:hover:bg-blue-950/50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Category
                </button>
              )}
            </div>
            {addingCategoryInBar && isPharmacistOrAdmin && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  autoFocus
                  value={newCategoryInput}
                  maxLength={BLUEPRINT_LIMITS.categoryMax}
                  onChange={(e) => setNewCategoryInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddCustomCategory(newCategoryInput, false);
                    } else if (e.key === 'Escape') {
                      setAddingCategoryInBar(false);
                      setNewCategoryInput('');
                    }
                  }}
                  placeholder="Enter new goods category name…"
                  className="flex-1 min-w-[200px] max-w-xs px-3 py-1.5 text-xs bg-white dark:bg-slate-800 border border-[#CBD5E1] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-white"
                />
                <button
                  type="button"
                  onClick={() => handleAddCustomCategory(newCategoryInput, false)}
                  className="px-3 py-1.5 text-xs font-bold bg-[#1565C0] hover:bg-[#104E96] text-white rounded-lg cursor-pointer"
                >
                  Save Category
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAddingCategoryInBar(false);
                    setNewCategoryInput('');
                  }}
                  className="px-2.5 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {hasWeightedCosting && tab === 'all' ? (
        <AdvancedInventoryPanel
          products={products}
          batches={branchBatches}
          priceHistory={priceHistory}
          sales={sales}
          adjustments={branchAdjustments}
          suppliers={suppliers}
          branches={branches}
          activeBranchId={activeBranchId}
          settings={settings}
          staff={staff}
          isOffline={isOffline}
          onInspectProduct={onInspectProduct}
          onOpenLegacyAddProduct={() => openProductModal()}
          onNotify={onNotify}
        />
      ) : tab === 'restock' ? (
        !canUseRestock && onOpenBilling ? (
          <PlanUpgradeGate
            mode={!isSubActive ? 'expired' : 'upgrade'}
            featureKey="restock_suggestions"
            onOpenBilling={onOpenBilling}
          />
        ) : (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Automated Restocking Suggestions ({restockSuggestions.length})
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Calculated from live stock vs reorder thresholds and 30-day {isPharmacy ? 'dispensing' : 'sales'} velocity.
              </p>
            </div>
            {isPharmacistOrAdmin && onCreatePurchaseOrderFromRestock && restockSuggestions.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const chosen = restockSuggestions.filter((r) => selectedRestockIds[r.product.id]);
                  const sourceList = chosen.length > 0 ? chosen : restockSuggestions.slice(0, 10);
                  onCreatePurchaseOrderFromRestock(
                    sourceList.map((r) => ({
                      productId: r.product.id,
                      productName: r.product.brandName,
                      qtyOrdered: r.recommendedQty,
                      unitCost: r.estimatedUnitCost,
                      supplierId: r.preferredSupplierId,
                    }))
                  );
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
              >
                <ShoppingCart className="w-3.5 h-3.5" />
                Create Purchase Order
              </button>
            )}
          </div>
          {restockSuggestions.length === 0 ? (
            <div className="p-12 text-center text-xs text-slate-500 dark:text-slate-400">
              All active SKUs have healthy stock coverage above reorder levels.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-3 px-4 w-8">Select</th>
                    <th className="py-3 px-4">{activeIndustry.itemNoun}</th>
                    <th className="py-3 px-4 text-right">On Hand / Min</th>
                    <th className="py-3 px-4 text-right">Avg / Day</th>
                    <th className="py-3 px-4 text-right">Cover Days</th>
                    <th className="py-3 px-4 text-right">Suggested Order</th>
                    <th className="py-3 px-4 text-right">Est. PO Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {restockSuggestions.map((row) => (
                    <tr key={row.product.id} className="hover:bg-blue-50/40 dark:hover:bg-blue-950/30">
                      <td className="py-3 px-4">
                        <input
                          type="checkbox"
                          checked={Boolean(selectedRestockIds[row.product.id])}
                          onChange={(e) =>
                            setSelectedRestockIds((prev) => ({
                              ...prev,
                              [row.product.id]: e.target.checked,
                            }))
                          }
                        />
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {row.product.brandName}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {row.product.genericName} · {row.urgency === 'critical' ? 'Critical' : 'Low Stock'} · {row.preferredSupplierName}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num">
                        <span className={row.sellableStock === 0 ? 'text-red-600 font-bold' : 'text-amber-600 font-bold'}>
                          {row.sellableStock}
                        </span>{' '}
                        / {row.reorderLevel}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num text-slate-700 dark:text-slate-300">
                        {row.avgDailySales.toFixed(1)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num text-slate-700 dark:text-slate-300">
                        {row.daysOfCover !== null ? `${row.daysOfCover}d` : '—'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num font-bold text-blue-700 dark:text-blue-400">
                        {row.recommendedQty}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                        {formatKES(row.estimatedOrderCost)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        )
      ) : tab === 'transfers' ? (
        !canUseTransfers && onOpenBilling ? (
          <PlanUpgradeGate
            mode={!isSubActive ? 'expired' : 'upgrade'}
            featureKey="multi_branch"
            onOpenBilling={onOpenBilling}
          />
        ) : (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Inter-Branch Stock Transfers ({branchTransfers.length})
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Expand any {activeIndustry.itemNoun.toLowerCase()} in All Stock and click Transfer on a batch to move stock between {isPharmacy ? 'pharmacy' : 'store'} branches.
            </p>
          </div>
          {branchTransfers.length === 0 ? (
            <div className="p-12 text-center text-xs text-slate-500 dark:text-slate-400">
              No inter-branch stock transfers recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-3 px-4">Product &amp; Batch</th>
                    <th className="py-3 px-4">Route</th>
                    <th className="py-3 px-4 text-right">Qty Moved</th>
                    <th className="py-3 px-4">By</th>
                    <th className="py-3 px-4">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {branchTransfers.map((tr) => (
                    <tr key={tr.id}>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">{tr.productName}</div>
                        <div className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">{tr.batchNumber}</div>
                      </td>
                      <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                        {tr.fromBranchName} → <span className="font-semibold text-blue-700 dark:text-blue-400">{tr.toBranchName}</span>
                        {tr.notes ? <div className="text-[11px] text-slate-500 dark:text-slate-400">{tr.notes}</div> : null}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num font-bold text-slate-900 dark:text-slate-100">
                        {tr.qtyTransferred}
                      </td>
                      <td className="py-3 px-4 text-slate-700 dark:text-slate-300">{tr.performedByName}</td>
                      <td className="py-3 px-4 font-mono-num text-slate-500 dark:text-slate-400">{formatTimestamp(tr.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        )
      ) : tab === 'adjustments' ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          {branchAdjustments.length === 0 ? (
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
                  {branchAdjustments.map((adj) => (
                    <tr key={adj.id}>
                      <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100">{adj.productName}</td>
                      <td className="py-3 px-4 font-mono-num text-slate-700 dark:text-slate-300">
                        {adj.batchNumber}
                        {adj.branchName ? (
                          <div className="text-[10px] text-slate-400">{adj.branchName}</div>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 capitalize text-slate-600 dark:text-slate-400">{adj.reason.replace(/_/g, ' ')}</td>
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
                    <th className="py-3 px-4">{isPharmacy ? 'Medicine / Generic' : `${activeIndustry.itemNoun} / Variant`}</th>
                    <th className="py-3 px-4">SKU · Category</th>
                    <th className="py-3 px-4">{isPharmacy ? 'Classification' : 'Tax & Shelf Life'}</th>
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
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPreviewPhotoProduct(prod);
                                }}
                                className="w-10 h-10 rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 shrink-0 hover:ring-2 hover:ring-blue-600 transition-all cursor-pointer"
                                title={sanitizeProductPhotoUrl(prod.photoUrl) ? 'View product photo' : 'View or replace product photo'}
                              >
                                <ProductImage
                                  product={prod}
                                  industryId={activeIndustry.id}
                                  objectFit="cover"
                                  className="w-full h-full"
                                />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onInspectProduct(prod);
                                }}
                                className="text-left group cursor-pointer min-w-0"
                              >
                                <div className="font-semibold text-slate-900 dark:text-slate-100 group-hover:text-blue-700 dark:group-hover:text-blue-400 flex items-center gap-2">
                                  <span>{prod.brandName}</span>
                                  {!prod.active && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300">
                                      Hidden
                                    </span>
                                  )}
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
                                {resolveProductGroup(prod.category, prod.dosageForm)}
                              </span>
                              {prod.category !== resolveProductGroup(prod.category, prod.dosageForm) && (
                                <span> · {prod.category}</span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-[11px] text-slate-600 dark:text-slate-400">
                            {isPharmacy ? `${prod.isRxRequired ? 'Rx Only' : 'OTC'} · ` : ''}
                            {prod.taxCategory === 'standard' ? `VAT ${settings.defaultVatRate}%` : 'Exempt'}
                            {m.expiringSoonQty > 0 && (
                              <div className="text-amber-600 font-semibold mt-0.5">
                                {formatQty(m.expiringSoonQty)} units expiring soon
                              </div>
                            )}
                            {m.expiredQty > 0 && (
                              <div className="text-red-600 font-semibold mt-0.5">
                                {formatQty(m.expiredQty)} expired units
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
                              {formatQty(m.sellableQty)}
                            </span>
                            <div className="text-[11px] text-slate-400">Min {formatQty(prod.reorderLevel)}</div>
                          </td>
                          <td className="py-3 px-4 text-right font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                            {formatKES(prod.defaultSellingPrice)}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                            {isPharmacistOrAdmin && (
                              <div className="inline-flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openBatchModal(prod, 'add')}
                                  className="px-2.5 py-1.5 text-xs font-semibold text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 border border-blue-200 dark:border-blue-800 rounded-lg cursor-pointer"
                                >
                                  + Batch
                                </button>
                                {m.batches.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => openEditBatchModal(m.batches[0], prod)}
                                    title="Edit existing received batch"
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 border border-indigo-200 dark:border-indigo-800 rounded-lg cursor-pointer"
                                  >
                                    <Pencil className="w-3 h-3" />
                                    Edit Batch
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => openProductModal(prod)}
                                  title="Edit product details"
                                  className="px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
                                >
                                  Edit Item
                                </button>
                                {isAdmin && (
                                  <button
                                    type="button"
                                    onClick={() => setDeletingProduct(prod)}
                                    title={`Delete ${prod.brandName}`}
                                    className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 border border-red-200 dark:border-red-900/70 rounded-lg cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    <span className="hidden sm:inline">Delete</span>
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>

                        {expanded && (
                          <tr className="bg-slate-50/70 dark:bg-slate-950/60">
                            <td colSpan={7} className="px-6 sm:px-8 py-3">
                              {isPharmacistOrAdmin && (
                                <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                    Saved Batches ({m.batches.length})
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => openBatchModal(prod, 'add')}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 border border-blue-200 dark:border-blue-800 rounded-md cursor-pointer"
                                  >
                                    <Plus className="w-3 h-3" />
                                    Add New Batch
                                  </button>
                                </div>
                              )}
                              {m.batches.length === 0 ? (
                                <div className="text-xs text-slate-500 dark:text-slate-400 py-2">
                                  No batches recorded yet. Click <span className="font-semibold">+ Add New Batch</span> above to receive stock.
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
                                      <th className="py-2 px-3 text-right">Actions</th>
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
                                            {formatQty(b.qtyRemaining)} / {formatQty(b.qtyReceived)}
                                          </td>
                                          <td className="py-2 px-3 text-right font-mono-num text-slate-600 dark:text-slate-400">
                                            {formatKES(b.costPrice)}
                                          </td>
                                          <td className="py-2 px-3 text-right font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                                            {formatKES(b.sellingPrice)}
                                          </td>
                                          <td className="py-2 px-3 text-right space-x-1 whitespace-nowrap">
                                            {isPharmacistOrAdmin && (
                                              <>
                                                {branches.filter((br) => br.active).length > 1 &&
                                                  b.qtyRemaining > 0 &&
                                                  b.status === 'active' && (
                                                    <button
                                                      type="button"
                                                      onClick={() => openTransferModal(b, prod)}
                                                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/60 border border-blue-200 dark:border-blue-800 rounded cursor-pointer"
                                                    >
                                                      <ArrowLeftRight className="w-3 h-3" />
                                                      Transfer
                                                    </button>
                                                  )}
                                                <button
                                                  type="button"
                                                  onClick={() => openEditBatchModal(b, prod)}
                                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 border border-indigo-200 dark:border-indigo-800 rounded cursor-pointer"
                                                >
                                                  <Pencil className="w-3 h-3" />
                                                  Edit Batch
                                                </button>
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
                                              </>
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
                {editingProduct ? `Edit ${activeIndustry.itemNoun}` : `Add ${activeIndustry.itemNoun}`}
              </h3>
              <button type="button" onClick={() => setProductModalOpen(false)} className="p-1.5 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[75vh] overflow-y-auto text-xs">
              <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-[#EFF6FF] dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800">
                <div className="min-w-0">
                  <div className="font-bold text-[#102A43] dark:text-blue-100 flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-[#1565C0] dark:text-blue-400 shrink-0" />
                    Auto-fill from product package
                  </div>
                  <div className="text-[11px] text-[#64748B] dark:text-blue-200/80">
                    Scan the box or label to automatically fill name, manufacturer, barcode, size &amp; category.
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setScannerTarget('form');
                      setScannerMode('barcode');
                      setScannerOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 text-[#1565C0] dark:text-blue-300 font-bold rounded-lg cursor-pointer"
                  >
                    <Barcode className="w-3.5 h-3.5" />
                    Barcode
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setScannerTarget('form');
                      setScannerMode('package');
                      setScannerOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#1565C0] hover:bg-[#104E96] text-white font-bold rounded-lg cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    Scan Package
                  </button>
                </div>
              </div>
              <ProductCameraCapture
                value={photoUrl}
                onChange={setPhotoUrl}
                onNotify={onNotify}
                onAutoFind={handleAutoFindProductPhoto}
                autoFinding={autoFindingPhoto}
              />
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">{catalogCfg.brandLabel}</label>
                <input type="text" required value={brandName} onChange={(e) => setBrandName(e.target.value)} placeholder={catalogCfg.brandPlaceholder} className={inputCls} />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">{catalogCfg.genericLabel}</label>
                <input type="text" required value={genericName} onChange={(e) => setGenericName(e.target.value)} placeholder={catalogCfg.genericPlaceholder} className={inputCls} />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">{catalogCfg.specLabel}</label>
                <input type="text" value={activeIngredient} onChange={(e) => setActiveIngredient(e.target.value)} placeholder={catalogCfg.specPlaceholder} className={inputCls} />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">{catalogCfg.manufacturerLabel}</label>
                <input type="text" value={manufacturer} onChange={(e) => setManufacturer(e.target.value)} placeholder={catalogCfg.manufacturerPlaceholder} className={inputCls} />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">SKU *</label>
                <input type="text" required value={sku} onChange={(e) => setSku(e.target.value)} className={`${inputCls} font-mono-num`} />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Barcode</label>
                <div className="relative flex items-center">
                  <input
                    type="text"
                    value={barcode}
                    onChange={(e) => setBarcode(e.target.value)}
                    className={`${inputCls} font-mono-num pr-10`}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setScannerTarget('form');
                      setScannerMode('barcode');
                      setScannerOpen(true);
                    }}
                    title="Scan Barcode"
                    aria-label="Scan barcode into field"
                    className="absolute right-2 p-1 text-[#1565C0] dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/60 rounded-md cursor-pointer"
                  >
                    <Barcode className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block font-semibold text-slate-700 dark:text-slate-300">Category *</label>
                  <button
                    type="button"
                    onClick={() => {
                      setAddingCategoryInForm((open) => !open);
                      setAddingCategoryInBar(false);
                      setNewCategoryInput('');
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-[#1565C0] dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    Add Category
                  </button>
                </div>
                {addingCategoryInForm ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      autoFocus
                      value={newCategoryInput}
                      maxLength={BLUEPRINT_LIMITS.categoryMax}
                      onChange={(e) => setNewCategoryInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddCustomCategory(newCategoryInput, true);
                        } else if (e.key === 'Escape') {
                          setAddingCategoryInForm(false);
                          setNewCategoryInput('');
                        }
                      }}
                      placeholder="New category name…"
                      className={inputCls}
                    />
                    <button
                      type="button"
                      onClick={() => handleAddCustomCategory(newCategoryInput, true)}
                      className="px-3 py-2 text-xs font-bold bg-[#1565C0] hover:bg-[#104E96] text-white rounded-lg cursor-pointer shrink-0"
                    >
                      Add
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingCategoryInForm(false);
                        setNewCategoryInput('');
                      }}
                      className="p-2 text-slate-500 hover:text-slate-800 dark:hover:text-white bg-slate-100 dark:bg-slate-800 rounded-lg cursor-pointer shrink-0"
                      aria-label="Cancel adding category"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <select
                    value={category}
                    onChange={(e) => {
                      if (e.target.value === '__add_new_category__') {
                        setAddingCategoryInForm(true);
                        setNewCategoryInput('');
                        return;
                      }
                      setCategory(e.target.value);
                    }}
                    className={inputCls}
                  >
                    {catalogCfg.categoryGroups.map((grp) => (
                      <optgroup key={grp.group} label={grp.group}>
                        {grp.options.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                    {customCategories.length > 0 && (
                      <optgroup label="Custom Categories">
                        {customCategories.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {!catalogCfg.categoryGroups.some((g) => g.options.includes(category)) &&
                      !customCategories.includes(category) &&
                      category && <option value={category}>{category}</option>}
                    <option value="__add_new_category__">+ Add new category…</option>
                  </select>
                )}
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">{catalogCfg.formatLabel}</label>
                <div className="grid grid-cols-2 gap-2">
                  <input type="text" required value={dosageForm} onChange={(e) => setDosageForm(e.target.value)} placeholder={catalogCfg.formatPlaceholder} className={inputCls} />
                  <input type="text" value={strength} onChange={(e) => setStrength(e.target.value)} placeholder={catalogCfg.strengthPlaceholder} className={inputCls} />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Unit of Measure *</label>
                <input
                  type="text"
                  required
                  list={`unit-opts-${activeIndustry.id}`}
                  value={unitOfMeasure}
                  onChange={(e) => setUnitOfMeasure(e.target.value)}
                  placeholder={catalogCfg.unitPlaceholder}
                  className={inputCls}
                />
                <datalist id={`unit-opts-${activeIndustry.id}`}>
                  {activeIndustry.unitOptions.map((u) => (
                    <option key={u} value={u} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">VAT Classification *</label>
                <select
                  value={taxCategory}
                  onChange={(e) => {
                    const nextTax = e.target.value as TaxCategory;
                    setTaxCategory(nextTax);
                    setEtimsTaxTyCd((prev) =>
                      nextTax === 'standard' ? (prev === 'E' ? 'E' : 'B') : prev === 'C' || prev === 'D' ? prev : 'A'
                    );
                  }}
                  className={inputCls}
                >
                  <option value="exempt">{catalogCfg.exemptLabel}</option>
                  <option value="standard">Standard VAT ({settings.defaultVatRate}%)</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  KRA eTIMS Tax Type
                </label>
                <select
                  value={etimsTaxTyCd}
                  onChange={(e) => {
                    const code = e.target.value as EtimsTaxType;
                    setEtimsTaxTyCd(code);
                    setTaxCategory(code === 'B' || code === 'E' ? 'standard' : 'exempt');
                  }}
                  className={inputCls}
                >
                  {(['A', 'B', 'C', 'D', 'E'] as EtimsTaxType[]).map((code) => (
                    <option key={code} value={code}>
                      {ETIMS_TAX_LABELS[code]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  eTIMS Item Class Code (UNSPSC)
                </label>
                <input
                  type="text"
                  value={etimsItemClsCd}
                  onChange={(e) => setEtimsItemClsCd(e.target.value)}
                  placeholder={suggestEtimsItemClsCd(category, settings.industryId)}
                  className={`${inputCls} font-mono-num`}
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Default Selling Price (KES) *</label>
                <input type="number" min={0} step="0.01" required value={defaultSellingPrice} onChange={(e) => setDefaultSellingPrice(Number(e.target.value))} className={`${inputCls} font-mono-num`} />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Reorder Level *</label>
                <input type="number" min={0} required value={reorderLevel} onChange={(e) => setReorderLevel(Number(e.target.value))} className={`${inputCls} font-mono-num`} />
              </div>
              {isPharmacy && (
                <>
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
                </>
              )}
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                {editingProduct && isPharmacistOrAdmin && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleToggleArchiveProduct(editingProduct)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
                  >
                    <Archive className="w-3.5 h-3.5" />
                    {editingProduct.active ? 'Hide' : 'Restore'}
                  </button>
                )}
                {editingProduct && isAdmin && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setDeletingProduct(editingProduct)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/50 hover:bg-red-100 dark:hover:bg-red-900/50 border border-red-200 dark:border-red-900 rounded-lg cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete Item
                  </button>
                )}
              </div>
              <div className="flex items-center gap-3 ml-auto">
                <button type="button" onClick={() => setProductModalOpen(false)} className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer">
                  Cancel
                </button>
                <button type="submit" disabled={saving} className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer">
                  {saving ? 'Saving…' : `Save ${activeIndustry.itemNoun}`}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Add New Batch / Edit Existing Batch Modal */}
      {batchModalProduct && (() => {
        const modalBatches = productMetrics.get(batchModalProduct.id)?.batches || [];
        const activeEditBatch =
          editingBatch && editingBatch.product.id === batchModalProduct.id
            ? editingBatch.batch
            : modalBatches[0] || null;
        const closeBatchModal = () => {
          setBatchModalProduct(null);
          setEditingBatch(null);
          setBatchModalMode('add');
        };
        return (
          <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-lg overflow-hidden shadow-xl">
              <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    {batchModalMode === 'add'
                      ? isPharmacy
                        ? 'Stock In — Add New Batch'
                        : `Receive Stock — ${activeIndustry.itemNoun}`
                      : 'Edit Existing Batch'}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {batchModalProduct.brandName}
                  </p>
                </div>
                <button type="button" onClick={closeBatchModal} className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer shrink-0">
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Segmented Switcher: Add New Batch | Edit Existing Batch */}
              <div className="px-6 pt-3 pb-2 bg-slate-50/80 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800">
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-200/70 dark:bg-slate-800 rounded-lg text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setBatchModalMode('add')}
                    className={`py-2 px-3 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                      batchModalMode === 'add'
                        ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    + Add New Batch
                  </button>
                  <button
                    type="button"
                    disabled={modalBatches.length === 0}
                    onClick={() => {
                      if (!modalBatches.length) return;
                      const chosen = activeEditBatch || modalBatches[0];
                      setEditingBatch({ batch: chosen, product: batchModalProduct });
                      loadBatchIntoEditFields(chosen);
                      setBatchModalMode('edit');
                    }}
                    title={modalBatches.length === 0 ? 'No saved batches yet for this item' : 'Edit an existing received batch'}
                    className={`py-2 px-3 rounded-md transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap ${
                      batchModalMode === 'edit'
                        ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    Edit Existing Batch ({modalBatches.length})
                  </button>
                </div>
              </div>

              {batchModalMode === 'add' ? (
                <form onSubmit={handleAddBatch}>
                  <div className="p-6 space-y-3 text-xs max-h-[65vh] overflow-y-auto">
                    <ProductCameraCapture
                      value={batchPhotoUrl}
                      onChange={setBatchPhotoUrl}
                      onNotify={onNotify}
                      onAutoFind={handleAutoFindBatchPhoto}
                      autoFinding={autoFindingPhoto}
                      title={isPharmacy ? 'Product Pack Photo (Stock-In Verification)' : 'Item Photo (Stock-In Verification)'}
                      subtitle="Take a picture, upload a photo, or auto-match online when saved"
                    />
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        {isPharmacy ? 'Batch Number *' : 'Lot / Reference Number *'}
                      </label>
                      <input type="text" required value={batchNumber} onChange={(e) => setBatchNumber(e.target.value)} className={`${inputCls} font-mono-num`} />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          {isPharmacy ? 'Expiry Date *' : 'Expiry / Warranty Review Date *'}
                        </label>
                        <input type="date" required value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} className={`${inputCls} font-mono-num`} />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Quantity Received (decimals allowed) *</label>
                        <input type="number" min="0.001" step="any" inputMode="decimal" required value={qtyReceived} onChange={(e) => setQtyReceived(Number(e.target.value))} className={`${inputCls} font-mono-num`} />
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
                    {branches.length > 0 && (
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Destination Branch</label>
                        <select value={batchBranchId} onChange={(e) => setBatchBranchId(e.target.value)} className={inputCls}>
                          {branches.filter((b) => b.active).map((b) => (
                            <option key={b.id} value={b.id}>{b.name} ({b.code})</option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                  <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
                    <button type="button" onClick={closeBatchModal} className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer">
                      Cancel
                    </button>
                    <button type="submit" disabled={saving} className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer">
                      {saving ? 'Saving…' : 'Receive New Batch'}
                    </button>
                  </div>
                </form>
              ) : activeEditBatch ? (
                <form onSubmit={handleSaveEditedBatch}>
                  <div className="p-6 space-y-3 text-xs max-h-[65vh] overflow-y-auto">
                    {modalBatches.length > 1 && (
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Select Saved Batch to Edit
                        </label>
                        <select
                          value={activeEditBatch.id}
                          onChange={(e) => {
                            const found = modalBatches.find((b) => b.id === e.target.value);
                            if (!found) return;
                            setEditingBatch({ batch: found, product: batchModalProduct });
                            loadBatchIntoEditFields(found);
                          }}
                          className={`${inputCls} font-mono-num`}
                        >
                          {modalBatches.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.batchNumber} · Exp {b.expiryDate} · Rem {formatQty(b.qtyRemaining)}/{formatQty(b.qtyReceived)}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300">
                      Batch <span className="font-mono-num font-bold">{activeEditBatch.batchNumber}</span> · Previously received{' '}
                      <span className="font-mono-num font-semibold">{formatQty(activeEditBatch.qtyReceived)}</span> ({formatQty(Math.max(0, roundQty(activeEditBatch.qtyReceived - activeEditBatch.qtyRemaining)))} sold/adjusted)
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Batch / Lot # *</label>
                        <input
                          type="text"
                          required
                          value={editBatchNumber}
                          onChange={(e) => setEditBatchNumber(e.target.value)}
                          className={`${inputCls} font-mono-num`}
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Expiry Date *</label>
                        <input
                          type="date"
                          required
                          value={editExpiryDate}
                          onChange={(e) => setEditExpiryDate(e.target.value)}
                          className={`${inputCls} font-mono-num`}
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Qty Received *</label>
                        <input
                          type="number"
                          min={0}
                          max={1000000}
                          step="any"
                          inputMode="decimal"
                          required
                          value={editQtyReceived}
                          onChange={(e) => {
                            const nextRecv = Math.max(0, roundQty(Number(e.target.value) || 0));
                            const alreadyUsed = Math.max(0, roundQty(activeEditBatch.qtyReceived - activeEditBatch.qtyRemaining));
                            setEditQtyReceived(nextRecv);
                            setEditQtyRemaining(Math.max(0, roundQty(nextRecv - alreadyUsed)));
                          }}
                          className={`${inputCls} font-mono-num`}
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Qty Remaining *</label>
                        <input
                          type="number"
                          min={0}
                          max={Math.max(0, editQtyReceived)}
                          step="any"
                          inputMode="decimal"
                          required
                          value={editQtyRemaining}
                          onChange={(e) => setEditQtyRemaining(Math.max(0, roundQty(Number(e.target.value) || 0)))}
                          className={`${inputCls} font-mono-num`}
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Unit Cost (KES) *</label>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          required
                          value={editCostPrice}
                          onChange={(e) => setEditCostPrice(Number(e.target.value))}
                          className={`${inputCls} font-mono-num`}
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Selling Price (KES) *</label>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          required
                          value={editSellingPrice}
                          onChange={(e) => setEditSellingPrice(Number(e.target.value))}
                          className={`${inputCls} font-mono-num`}
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Status</label>
                        <select
                          value={editBatchStatus}
                          onChange={(e) => setEditBatchStatus(e.target.value as BatchStatus)}
                          className={inputCls}
                        >
                          <option value="active">Active</option>
                          <option value="quarantined">Quarantined</option>
                          <option value="expired">Expired</option>
                        </select>
                      </div>
                      {branches.filter((br) => br.active).length > 1 && (
                        <div>
                          <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Branch</label>
                          <select
                            value={editBatchBranchId}
                            onChange={(e) => setEditBatchBranchId(e.target.value)}
                            className={inputCls}
                          >
                            {branches
                              .filter((br) => br.active)
                              .map((br) => (
                                <option key={br.id} value={br.id}>
                                  {br.name}
                                </option>
                              ))}
                          </select>
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
                    <button type="button" onClick={closeBatchModal} className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer">
                      Cancel
                    </button>
                    <button type="submit" disabled={saving} className="px-5 py-2 bg-indigo-700 hover:bg-indigo-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg cursor-pointer">
                      {saving ? 'Saving…' : 'Save Batch Changes'}
                    </button>
                  </div>
                </form>
              ) : null}
            </div>
          </div>
        );
      })()}

      {/* Stock Adjustment / Write-off Modal */}
      {adjustModalBatch && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleAdjustStock} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-md overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Stock Adjustment / Write-Off</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {adjustModalBatch.product.brandName} · Batch {adjustModalBatch.batch.batchNumber} (Current: {formatQty(adjustModalBatch.batch.qtyRemaining)})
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
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Quantity Change (negative to deduct, decimals allowed) *</label>
                <input
                  type="number"
                  step="any"
                  inputMode="decimal"
                  required
                  value={adjDelta}
                  onChange={(e) => setAdjDelta(Number(e.target.value))}
                  className={`${inputCls} font-mono-num`}
                />
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  New batch balance: <span className="font-mono-num font-bold">{formatQty(roundQty(adjustModalBatch.batch.qtyRemaining + (Number(adjDelta) || 0)))}</span>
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

      {/* Inter-Branch Stock Transfer Modal */}
      {transferModalBatch && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleTransferBatch}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-md overflow-hidden shadow-xl"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  Transfer Batch Between Branches
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {transferModalBatch.product.brandName} · Batch {transferModalBatch.batch.batchNumber} ({formatQty(transferModalBatch.batch.qtyRemaining)} available)
                </p>
              </div>
              <button type="button" onClick={() => setTransferModalBatch(null)} className="p-1.5 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Destination Branch *</label>
                <select
                  required
                  value={transferToBranchId}
                  onChange={(e) => setTransferToBranchId(e.target.value)}
                  className={inputCls}
                >
                  <option value="">Select destination branch…</option>
                  {branches
                    .filter((br) => br.active && br.id !== resolveBranchId(transferModalBatch.batch.branchId))
                    .map((br) => (
                      <option key={br.id} value={br.id}>
                        {br.name} ({br.code})
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Quantity to Transfer (Max {formatQty(transferModalBatch.batch.qtyRemaining)}) *
                </label>
                <input
                  type="number"
                  min="0.001"
                  step="any"
                  inputMode="decimal"
                  max={transferModalBatch.batch.qtyRemaining}
                  required
                  value={transferQty}
                  onChange={(e) => setTransferQty(Number(e.target.value))}
                  className={`${inputCls} font-mono-num`}
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Transfer Notes</label>
                <textarea
                  rows={2}
                  value={transferNotes}
                  onChange={(e) => setTransferNotes(e.target.value)}
                  placeholder="Dispatch / courier note"
                  className={inputCls}
                />
              </div>
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
              <button type="button" onClick={() => setTransferModalBatch(null)} className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer">
                {saving ? 'Transferring…' : 'Confirm Transfer'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Product Photo Visual Identification Modal */}
      {previewPhotoProduct && (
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
              <ProductImage
                product={previewPhotoProduct}
                industryId={activeIndustry.id}
                objectFit="contain"
                className="w-full h-72 rounded-xl border border-slate-200 dark:border-slate-800"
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
      {/* Delete Stock Item Confirmation Modal */}
      {deletingProduct && (
        <div
          className="fixed inset-0 z-[60] bg-slate-900/65 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !saving && setDeletingProduct(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900 flex items-center justify-center text-red-600 dark:text-red-400 shrink-0">
                  <Trash2 className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Delete {activeIndustry.itemNoun} from Stock?
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    This action cannot be undone.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => setDeletingProduct(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 text-xs text-slate-600 dark:text-slate-300">
              <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3.5 space-y-1">
                <div className="text-sm font-bold text-slate-900 dark:text-white">
                  {deletingProduct.brandName}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {deletingProduct.genericName} · SKU: <span className="font-mono-num">{deletingProduct.sku}</span> · {deletingProduct.category}
                </div>
                <div className="pt-1.5 text-[11px] font-semibold text-red-600 dark:text-red-400">
                  {(() => {
                    const count = batches.filter((b) => b.productId === deletingProduct.id).length;
                    const units = batches
                      .filter((b) => b.productId === deletingProduct.id)
                      .reduce((sum, b) => sum + (b.qtyRemaining || 0), 0);
                    return count > 0
                      ? `${count} attached batch(es) (${units} units remaining) will also be removed.`
                      : 'No stock batches attached.';
                  })()}
                </div>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Past sales receipts and profit reports for this item remain safely preserved in your Reports ledger.
              </p>
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={saving}
                onClick={() => setDeletingProduct(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleConfirmDeleteProduct()}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {saving ? 'Deleting…' : 'Delete Permanently'}
              </button>
            </div>
          </div>
        </div>
      )}

      <BarcodeAndPackageScannerModal
        open={scannerOpen}
        initialMode={scannerMode}
        allowModeSwitch={scannerTarget === 'toolbar' ? isPharmacistOrAdmin : true}
        allowPackageScan={isPharmacistOrAdmin}
        industryId={activeIndustry.id}
        industryLabel={activeIndustry.label}
        itemNoun={activeIndustry.itemNoun}
        categoryOptions={allCategoryOptionNames}
        onClose={() => setScannerOpen(false)}
        onBarcodeDetected={handleInventoryBarcodeDetected}
        onPackageScanned={handlePackageScanned}
        onNotify={onNotify}
      />

      <BulkProductImportModal
        open={bulkImportOpen}
        onClose={() => setBulkImportOpen(false)}
        staff={staff}
        settings={settings}
        products={products}
        branches={branches}
        activeBranchId={activeBranchId}
        defaultCategory={catalogCfg.defaultCategory || allCategoryOptionNames[0] || 'General'}
        defaultDosageForm={catalogCfg.defaultFormat || 'Standard'}
        defaultUnit={catalogCfg.defaultUnit || 'Unit'}
        defaultTaxCategory={catalogCfg.defaultTaxCategory}
        itemNoun={activeIndustry.itemNoun}
        industryId={activeIndustry.id}
        isOffline={isOffline}
        onNotify={onNotify}
      />

      <StocktakeModal
        open={stocktakeOpen}
        onClose={() => setStocktakeOpen(false)}
        staff={staff}
        settings={settings}
        products={products}
        batches={batches}
        branches={branches}
        activeBranchId={activeBranchId}
        itemNoun={activeIndustry.itemNoun}
        industryId={activeIndustry.id}
        industryLabel={activeIndustry.label}
        isOffline={isOffline}
        onNotify={onNotify}
      />
    </div>
  );
};
