import React, { useEffect, useMemo, useRef, useState } from 'react';
import { doc, runTransaction, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  AlertTriangle,
  Barcode,
  Building2,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  FileText,
  HandCoins,
  Layers,
  Lock,
  Minus,
  PauseCircle,
  Percent,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShoppingBag,
  ShoppingCart,
  Smartphone,
  Trash2,
  UserPlus,
  Wallet,
  X,
} from 'lucide-react';
import { BarcodeAndPackageScannerModal } from '../components/BarcodeAndPackageScannerModal';
import { MpesaC2bFeedPanel } from '../components/MpesaC2bFeedPanel';
import { MpesaSandboxSimulator } from '../components/MpesaSandboxSimulator';
import { ProductImage } from '../components/ProductMedia';
import { scopedDoc } from '../lib/tenantScope';
import {
  calculateLineTotals,
  canApplySaleDiscount,
  computeLoyaltyEarned,
  computeLoyaltyTier,
  daysUntilExpiry,
  evaluateClinicalSafety,
  formatKES,
  generateDocId,
  getFefoBatches,
  getStockCategoryGroup,
  logAuditEvent,
  MAIN_BRANCH_ID,
  matchesBranchFilter,
  matchesMedicineQuery,
  sanitizeString,
  STOCK_CATEGORY_GROUPS,
} from '../lib/clinical';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { isNetworkOrOfflineError, OfflineQueuedOp, QueuedSaleOp } from '../lib/offlineCache';
import { useSessionState } from '../lib/sessionProgress';
import { hasFeatureAccess, isSubscriptionOperational } from '../lib/subscriptionPolicy';
import {
  computeEtimsTaxSummary,
  isValidKraPin,
  normalizeKraPin,
  resolveItemEtimsTaxType,
  suggestEtimsItemClsCd,
} from '../lib/etims';
import type { PendingAiCheckoutRequest } from '../lib/aiSaleDraft';
import {
  getIndustryCatalogConfig,
  resolveIndustryDefinition,
  supportsWeightedAvgInventoryPricing,
} from '../lib/industryRegistry';
import { getProductWeightedAvgCostForSale } from '../lib/weightedCosting';
import {
  BLUEPRINT_LIMITS,
  CartItem,
  EtimsConfig,
  HeldCart,
  InventoryBatch,
  MpesaDarajaConfig,
  Patient,
  PaymentMethod,
  PaymentSplit,
  Prescription,
  Product,
  Sale,
  SaleEtimsRecord,
  SaleItem,
  Shift,
  StaffMember,
  StoreSettings,
  SubscriptionPlan,
} from '../types/pharmacy';

interface PosTerminalViewProps {
  staff: StaffMember;
  settings: StoreSettings;
  mpesaConfig: MpesaDarajaConfig | null;
  etimsConfig?: EtimsConfig | null;
  products: Product[];
  batches: InventoryBatch[];
  patients: Patient[];
  prescriptions: Prescription[];
  activeShift: Shift | null;
  activeBranchId?: string;
  activeBranchName?: string;
  subscription?: SubscriptionPlan | null;
  onOpenBilling?: () => void;
  onEnsureRegisterShift?: () => Promise<Shift | null>;
  isOffline?: boolean;
  isLoading?: boolean;
  cart: CartItem[];
  setCart: React.Dispatch<React.SetStateAction<CartItem[]>>;
  selectedPatientId: string;
  setSelectedPatientId: React.Dispatch<React.SetStateAction<string>>;
  linkedRxId: string;
  setLinkedRxId: React.Dispatch<React.SetStateAction<string>>;
  heldCarts: HeldCart[];
  setHeldCarts: React.Dispatch<React.SetStateAction<HeldCart[]>>;
  onOpenShiftModal: () => void;
  onOpenSettings: () => void;
  onInspectProduct: (product: Product) => void;
  onQueueOfflineSale: (op: QueuedSaleOp, completedSale: Sale) => void;
  onQueueOfflineOp?: (op: OfflineQueuedOp, completedSale?: Sale) => void;
  onSaleCompleted: (sale: Sale) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  pendingAiCheckout?: PendingAiCheckoutRequest | null;
  onConsumePendingAiCheckout?: () => void;
}

type StkStatus = 'idle' | 'pending' | 'confirmed' | 'failed';
type CardGatewayStatus = 'idle' | 'pending' | 'verified' | 'failed';

export const PosTerminalView: React.FC<PosTerminalViewProps> = ({
  staff,
  settings,
  mpesaConfig,
  etimsConfig = null,
  products,
  batches,
  patients,
  prescriptions,
  activeShift,
  activeBranchId = MAIN_BRANCH_ID,
  activeBranchName = 'Main Branch',
  subscription,
  onOpenBilling,
  onEnsureRegisterShift,
  isOffline = false,
  isLoading = false,
  cart,
  setCart,
  selectedPatientId,
  setSelectedPatientId,
  linkedRxId,
  setLinkedRxId,
  heldCarts,
  setHeldCarts,
  onOpenShiftModal,
  onOpenSettings,
  onInspectProduct,
  onQueueOfflineSale,
  onQueueOfflineOp,
  onSaleCompleted,
  onNotify,
  pendingAiCheckout = null,
  onConsumePendingAiCheckout,
}) => {
  const activeIndustry = useMemo(
    () => resolveIndustryDefinition(settings.industryId),
    [settings.industryId]
  );
  const catalogCfg = useMemo(
    () => getIndustryCatalogConfig(activeIndustry.id),
    [activeIndustry.id]
  );
  const isPharmacy = catalogCfg.isPharmacy;
  const managerNoun = catalogCfg.managerNoun;
  const customerNoun = activeIndustry.customerNoun;

  const [search, setSearch] = useSessionState<string>('pos_search', '');
  const [posScannerOpen, setPosScannerOpen] = useState(false);
  const [categoryFilter, setCategoryFilter] = useSessionState<string>('pos_category_filter', 'All');
  const [batchPickerProduct, setBatchPickerProduct] = useSessionState<Product | null>(
    'pos_batch_picker_product',
    null
  );
  const [checkoutOpen, setCheckoutOpen] = useSessionState<boolean>('pos_checkout_open', false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const autoShiftRef = useRef<Shift | null>(null);
  const autoSettledCheckoutIdRef = useRef<string | null>(null);
  const handleCompleteSaleRef = useRef<
    ((overrides?: { mpesaRef?: string; mpesaPayerName?: string; stkConfirmed?: boolean; shiftOverride?: Shift | null }) => Promise<void>) | null
  >(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Inline Quick Add Customer Modal State
  const [quickCustomerOpen, setQuickCustomerOpen] = useState(false);
  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [custGender, setCustGender] = useState<'Female' | 'Male' | 'Other'>('Female');
  const [custAllergies, setCustAllergies] = useState('');
  const [custInsuranceProvider, setCustInsuranceProvider] = useState('');
  const [custInsuranceNo, setCustInsuranceNo] = useState('');
  const [savingCustomer, setSavingCustomer] = useState(false);

  // Cart-wide Discount & Loyalty Redemption Input
  const [customCartDiscount, setCustomCartDiscount] = useSessionState<string>('pos_custom_discount', '');
  const [redeemPointsInput, setRedeemPointsInput] = useSessionState<number>('pos_redeem_points', 0);

  // Payment splits & optional KRA eTIMS Buyer PIN state
  const [payments, setPayments] = useSessionState<PaymentSplit[]>('pos_payments', [
    { method: 'cash', amount: 0, reference: '' },
  ]);
  const [cashTendered, setCashTendered] = useSessionState<string>('pos_cash_tendered', '');
  const [buyerPin, setBuyerPin] = useSessionState<string>('pos_etims_buyer_pin', '');

  // M-Pesa STK Push state
  const [mpesaPhone, setMpesaPhone] = useSessionState<string>('pos_mpesa_phone', '');
  const [stkSending, setStkSending] = useState(false);
  const [stkVerifying, setStkVerifying] = useState(false);
  const [stkStatus, setStkStatus] = useState<StkStatus>('idle');
  const [stkFeedback, setStkFeedback] = useSessionState<{
    message: string;
    checkoutId?: string;
    simulated?: boolean;
    payerName?: string;
  } | null>('pos_stk_feedback', null);
  const [simAutoComplete, setSimAutoComplete] = useState(true);
  const [detectedMpesaPayerName, setDetectedMpesaPayerName] = useState('');
  const [matchedC2bTransId, setMatchedC2bTransId] = useState('');
  const [qtyDrafts, setQtyDrafts] = useState<Record<string, string>>({});

  const roundQty = (val: number): number => Math.round(val * 1000) / 1000;

  const parseQtyInput = (raw: string): number | null => {
    const trimmed = raw.trim().replace(/,/g, '.');
    if (!trimmed) return null;
    // Mixed number like "1 1/2"
    const mixedMatch = /^(\d+(?:\.\d+)?)\s+(\d+)\s*\/\s*(\d+)$/.exec(trimmed);
    if (mixedMatch) {
      const whole = Number(mixedMatch[1]);
      const num = Number(mixedMatch[2]);
      const den = Number(mixedMatch[3]);
      if (den > 0 && Number.isFinite(whole) && Number.isFinite(num)) {
        return roundQty(whole + num / den);
      }
      return null;
    }
    // Simple fraction like "1/2", "3/4", "1/4"
    const fracMatch = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(trimmed);
    if (fracMatch) {
      const num = Number(fracMatch[1]);
      const den = Number(fracMatch[2]);
      if (den > 0 && Number.isFinite(num)) {
        return roundQty(num / den);
      }
      return null;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return null;
    return roundQty(parsed);
  };

  const matchCustomerNameByPhone = (rawPhone: string): string => {
    const normalize = (val: string) => {
      const d = val.replace(/\D/g, '');
      if (d.startsWith('254') && d.length === 12) return d.slice(3);
      if (d.startsWith('0') && d.length === 10) return d.slice(1);
      return d.slice(-9);
    };
    const target = normalize(rawPhone);
    if (target.length < 9) return '';
    const match = patients.find((p) => p.phone && normalize(p.phone) === target);
    return match?.fullName?.trim() || '';
  };

  // Paystack POS Card Checkout state
  const [paystackConfigured, setPaystackConfigured] = useState(false);
  const [cardGatewayStatus, setCardGatewayStatus] = useState<CardGatewayStatus>('idle');
  const [cardPayRef, setCardPayRef] = useState('');
  const [cardAuthUrl, setCardAuthUrl] = useState('');
  const [cardGatewayBusy, setCardGatewayBusy] = useState(false);
  const [cardGatewayMsg, setCardGatewayMsg] = useState<string | null>(null);

  const canDiscount = canApplySaleDiscount(staff.role);

  useEffect(() => {
    let active = true;
    if (isOffline) return;
    fetch('/api/paystack/config')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { configured?: boolean } | null) => {
        if (active && data) {
          setPaystackConfigured(Boolean(data.configured));
        }
      })
      .catch(() => {
        // Paystack optional
      });
    return () => {
      active = false;
    };
  }, [isOffline]);

  const categories = useMemo(() => {
    const presentGroups = new Set<string>();
    const presentSubCats = new Set<string>();
    products.forEach((p) => {
      if (!p.active) return;
      if (isPharmacy) {
        presentGroups.add(getStockCategoryGroup(p.category, p.dosageForm));
      }
      presentSubCats.add(p.category);
    });
    const list: string[] = ['All'];
    if (isPharmacy) {
      for (const grp of STOCK_CATEGORY_GROUPS) {
        if (presentGroups.has(grp) || grp === 'Medicine' || grp === 'Medical Tools') {
          list.push(grp);
        }
      }
      list.push('Rx Only');
    }
    presentSubCats.forEach((sub) => {
      if (!list.includes(sub)) list.push(sub);
    });
    return list;
  }, [products, isPharmacy]);

  const filteredProducts = useMemo(() => {
    return products
      .filter((p) => p.active)
      .filter((p) => {
        if (isPharmacy && categoryFilter === 'Rx Only') return p.isRxRequired;
        if (categoryFilter !== 'All') {
          if (isPharmacy && (STOCK_CATEGORY_GROUPS as string[]).includes(categoryFilter)) {
            return getStockCategoryGroup(p.category, p.dosageForm) === categoryFilter;
          }
          return p.category === categoryFilter;
        }
        return true;
      })
      .filter((p) => matchesMedicineQuery(p, search));
  }, [products, search, categoryFilter, isPharmacy]);

  const branchBatches = useMemo(
    () => batches.filter((b) => matchesBranchFilter(b.branchId, activeBranchId)),
    [batches, activeBranchId]
  );

  const selectedPatient = useMemo(
    () => patients.find((p) => p.id === selectedPatientId) || null,
    [patients, selectedPatientId]
  );

  const verifiedPrescriptions = useMemo(
    () => prescriptions.filter((rx) => rx.status === 'verified'),
    [prescriptions]
  );

  const cartQtyByProduct = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of cart) {
      map.set(item.product.id, (map.get(item.product.id) || 0) + item.qty);
    }
    return map;
  }, [cart]);

  const cartCalculations = useMemo(() => {
    let subtotal = 0;
    let discountTotal = 0;
    let vatTotal = 0;
    let exemptTotal = 0;
    let grandTotal = 0;

    const lines = cart.map((item) => {
      const calc = calculateLineTotals(
        item.unitPrice,
        item.qty,
        canDiscount ? item.discount : 0,
        item.product.taxCategory,
        settings.defaultVatRate
      );
      subtotal += calc.gross;
      discountTotal += calc.discount;
      vatTotal += calc.vatAmount;
      if (item.product.taxCategory === 'exempt') {
        exemptTotal += calc.lineTotal;
      }
      grandTotal += calc.lineTotal;
      return { item, calc };
    });

    return {
      lines,
      subtotal: Number(subtotal.toFixed(2)),
      discountTotal: Number(discountTotal.toFixed(2)),
      vatTotal: Number(vatTotal.toFixed(2)),
      exemptTotal: Number(exemptTotal.toFixed(2)),
      grandTotal: Number(grandTotal.toFixed(2)),
    };
  }, [cart, settings.defaultVatRate, canDiscount]);

  const isSubActive = subscription ? isSubscriptionOperational(subscription) : true;
  const canUseLoyalty = subscription ? hasFeatureAccess(subscription, 'customer_loyalty') : true;
  const canManageShifts = subscription ? hasFeatureAccess(subscription, 'shift_management') : true;

  const loyaltyEnabled =
    canUseLoyalty && settings.loyaltyEnabled !== false && Boolean(selectedPatient);
  const availableLoyaltyPoints = Math.max(0, Math.floor(selectedPatient?.loyaltyPoints || 0));
  const redeemRateKes =
    settings.loyaltyRedeemKesPerPoint && settings.loyaltyRedeemKesPerPoint > 0
      ? settings.loyaltyRedeemKesPerPoint
      : 1;
  const maxRedeemablePoints = loyaltyEnabled
    ? Math.min(availableLoyaltyPoints, Math.floor(cartCalculations.grandTotal / redeemRateKes))
    : 0;
  const effectiveRedeemPoints = loyaltyEnabled
    ? Math.max(0, Math.min(maxRedeemablePoints, Math.floor(redeemPointsInput || 0)))
    : 0;
  const loyaltyDiscountKes = Number((effectiveRedeemPoints * redeemRateKes).toFixed(2));
  const netPayableAfterLoyalty = Math.max(
    0,
    Number((cartCalculations.grandTotal - loyaltyDiscountKes).toFixed(2))
  );
  const loyaltyPointsEarned =
    canUseLoyalty && settings.loyaltyEnabled !== false && selectedPatient
      ? computeLoyaltyEarned(netPayableAfterLoyalty, settings)
      : 0;

  const clinicalAlerts = useMemo(
    () => (isPharmacy ? evaluateClinicalSafety(cart.map((c) => c.product), selectedPatient) : []),
    [cart, selectedPatient, isPharmacy]
  );

  const totalUnitsInCart = useMemo(
    () => roundQty(cart.reduce((s, c) => s + c.qty, 0)),
    [cart]
  );

  const addProductBatchToCart = (
    product: Product,
    chosenBatch?: InventoryBatch,
    requestedQty = 1,
    customUnitPrice?: number
  ) => {
    const fefo = getFefoBatches(product.id, branchBatches);
    if (fefo.length === 0) {
      onNotify(`No sellable non-expired stock available in ${activeBranchName} for ${product.brandName}.`, 'error');
      return;
    }

    if (chosenBatch && (chosenBatch.status !== 'active' || daysUntilExpiry(chosenBatch.expiryDate) <= 0)) {
      onNotify(
        `Batch ${chosenBatch.batchNumber} is expired or quarantined and cannot be ${isPharmacy ? 'dispensed' : 'sold'}.`,
        'error'
      );
      return;
    }

    const safeRequested = Number.isFinite(requestedQty) ? roundQty(requestedQty) : 1;
    if (safeRequested <= 0) {
      onNotify('Quantity must be greater than 0.', 'error');
      return;
    }
    const addQty = Math.max(0.001, safeRequested);
    const orderedBatches = chosenBatch
      ? [chosenBatch, ...fefo.filter((b) => b.id !== chosenBatch.id)]
      : fefo;

    setCart((prev) => {
      let remainingToAdd = addQty;
      const next = [...prev];

      for (const targetBatch of orderedBatches) {
        if (remainingToAdd <= 0.0001) break;
        const idx = next.findIndex(
          (c) => c.product.id === product.id && c.batch.id === targetBatch.id
        );
        const alreadyInCart = idx >= 0 ? next[idx].qty : 0;
        const availableInBatch = roundQty(Math.max(0, targetBatch.qtyRemaining - alreadyInCart));
        if (availableInBatch <= 0) continue;

        const take = roundQty(Math.min(remainingToAdd, availableInBatch));
        const unitPrice =
          customUnitPrice !== undefined && customUnitPrice >= 0
            ? customUnitPrice
            : targetBatch.sellingPrice || product.defaultSellingPrice;

        if (idx >= 0) {
          next[idx] = {
            ...next[idx],
            qty: roundQty(next[idx].qty + take),
            unitPrice: customUnitPrice !== undefined ? unitPrice : next[idx].unitPrice,
          };
        } else {
          next.push({
            product,
            batch: targetBatch,
            qty: take,
            unitPrice,
            discount: 0,
          });
        }
        remainingToAdd = roundQty(remainingToAdd - take);
      }

      if (remainingToAdd > 0.0001) {
        const added = roundQty(addQty - remainingToAdd);
        onNotify(
          added > 0
            ? `Added ${added} unit(s). Max sellable stock reached for ${product.brandName}.`
            : `All sellable stock for ${product.brandName} is already in the cart.`,
          'info'
        );
      }
      return next;
    });
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && search.trim()) {
      const q = search.trim().toLowerCase();
      const exact = products.find(
        (p) =>
          p.active &&
          ((p.barcode && p.barcode.toLowerCase() === q) || p.sku.toLowerCase() === q)
      );
      if (exact) {
        addProductBatchToCart(exact);
        setSearch('');
      } else if (filteredProducts.length === 1) {
        addProductBatchToCart(filteredProducts[0]);
        setSearch('');
      }
    }
  };

  const handlePosBarcodeDetected = (code: string) => {
    const q = code.trim().toLowerCase();
    if (!q) return;
    const exact = products.find(
      (p) => p.active && ((p.barcode && p.barcode.toLowerCase() === q) || p.sku.toLowerCase() === q)
    );
    if (exact) {
      addProductBatchToCart(exact);
      setSearch('');
      onNotify(`Added "${exact.brandName}" (${code}) to cart.`, 'success');
    } else {
      setSearch(code.trim());
      onNotify(`No active ${activeIndustry.itemNoun.toLowerCase()} matched barcode "${code}".`, 'info');
    }
  };

  const handlePullRxIntoCart = (rxId: string) => {
    setLinkedRxId(rxId);
    if (!rxId) return;
    const rx = prescriptions.find((r) => r.id === rxId);
    if (!rx) return;
    setSelectedPatientId(rx.patientId);

    const addedItems: CartItem[] = [];
    for (const rxItem of rx.items) {
      const prod = products.find((p) => p.id === rxItem.productId);
      if (!prod) continue;
      const fefo = getFefoBatches(prod.id, branchBatches);
      if (fefo.length === 0) {
        onNotify(`Out of sellable stock in ${activeBranchName} for ${prod.brandName}.`, 'error');
        continue;
      }
      const batch = fefo[0];
      const qty = Math.min(rxItem.qtyPrescribed, batch.qtyRemaining);
      addedItems.push({
        product: prod,
        batch,
        qty,
        unitPrice: batch.sellingPrice || prod.defaultSellingPrice,
        discount: 0,
        dosageLabel: rxItem.dosageInstructions,
      });
    }
    if (addedItems.length > 0) {
      setCart(addedItems);
      onNotify(`Loaded verified Rx ${rx.rxNumber} for ${rx.patientName}.`, 'success');
    }
  };

  const applyCartDiscountAmount = (targetDiscountTotal: number) => {
    if (!canDiscount) {
      onNotify(`Only ${isPharmacy ? 'Pharmacists' : 'Managers'} or Admins can apply discounts.`, 'error');
      return;
    }
    if (cart.length === 0) return;

    const totalGross = cart.reduce((s, c) => s + Math.max(0, c.unitPrice * c.qty), 0);
    if (totalGross <= 0) return;
    const clampedTarget = Math.min(totalGross, Math.max(0, Number(targetDiscountTotal.toFixed(2))));

    let allocated = 0;
    setCart((prev) =>
      prev.map((item, idx) => {
        const lineGross = Math.max(0, item.unitPrice * item.qty);
        if (clampedTarget === 0) {
          return { ...item, discount: 0 };
        }
        let disc = 0;
        if (idx === prev.length - 1) {
          disc = Math.min(lineGross, Math.max(0, Number((clampedTarget - allocated).toFixed(2))));
        } else {
          disc = Math.min(
            lineGross,
            Number(((lineGross / totalGross) * clampedTarget).toFixed(2))
          );
          allocated += disc;
        }
        return { ...item, discount: disc };
      })
    );
  };

  const handleApplyCartPercentDiscount = (pct: number) => {
    const gross = cartCalculations.subtotal;
    applyCartDiscountAmount((gross * pct) / 100);
  };

  const handleHoldCart = () => {
    if (cart.length === 0) return;
    const label = selectedPatient
      ? `${selectedPatient.fullName} (${cart.length} items)`
      : `Walk-in #${heldCarts.length + 1} (${cart.length} items)`;
    setHeldCarts((prev) => [
      {
        id: generateDocId('hold'),
        label,
        patientId: selectedPatientId || undefined,
        rxId: linkedRxId || undefined,
        items: cart,
        createdAt: new Date().toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit' }),
      },
      ...prev,
    ]);
    setCart([]);
    setSelectedPatientId('');
    setLinkedRxId('');
    onNotify('Cart parked for recall.', 'info');
  };

  const handleResumeHeldCart = (held: HeldCart) => {
    setCart(held.items);
    setSelectedPatientId(held.patientId || '');
    setLinkedRxId(held.rxId || '');
    setHeldCarts((prev) => prev.filter((h) => h.id !== held.id));
  };

  const handleRequestClearCart = () => {
    if (cart.length === 0) return;
    if (cart.length > 1) {
      setConfirmClearOpen(true);
      return;
    }
    setCart([]);
    setLinkedRxId('');
  };

  const handleCreateQuickCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = sanitizeString(custName, BLUEPRINT_LIMITS.displayNameMax);
    const cleanPhone = sanitizeString(custPhone, BLUEPRINT_LIMITS.phoneMax);
    if (!cleanName || !cleanPhone) {
      onNotify('Customer full name and phone number are required.', 'error');
      return;
    }

    setSavingCustomer(true);
    const patientId = generateDocId('pat');
    const now = serverTimestamp();
    const allergies = custAllergies
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 15);
    const cleanProvider = custInsuranceProvider.trim()
      ? sanitizeString(custInsuranceProvider, 80)
      : undefined;
    const cleanMemberNo = custInsuranceNo.trim()
      ? sanitizeString(custInsuranceNo, 60)
      : undefined;

    const resetCustomerModal = () => {
      setSelectedPatientId(patientId);
      setQuickCustomerOpen(false);
      setCustName('');
      setCustPhone('');
      setCustAllergies('');
      setCustInsuranceProvider('');
      setCustInsuranceNo('');
    };

    const queueCustomerOffline = () => {
      if (!onQueueOfflineOp) {
        onNotify('Offline customer queueing is unavailable right now.', 'error');
        return;
      }
      onQueueOfflineOp({
        id: generateDocId('qop'),
        type: 'patient_upsert',
        createdAtIso: new Date().toISOString(),
        mode: 'create',
        patientId,
        isPharmacistOrAdmin: staff.role === 'admin' || staff.role === 'pharmacist',
        createdByUid: staff.uid,
        data: {
          fullName: cleanName,
          phone: cleanPhone,
          gender: custGender,
          allergies,
          chronicConditions: [],
          ...(cleanProvider ? { insuranceProvider: cleanProvider } : {}),
          ...(cleanMemberNo ? { insuranceMemberNo: cleanMemberNo } : {}),
        },
      });
      resetCustomerModal();
      onNotify(`Offline Mode: Customer "${cleanName}" saved locally & queued for sync.`, 'info');
    };

    if (isOffline || !auth.currentUser || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queueCustomerOffline();
      setSavingCustomer(false);
      return;
    }

    const payload: Record<string, unknown> = {
      fullName: cleanName,
      phone: cleanPhone,
      gender: custGender,
      allergies,
      chronicConditions: [],
      createdByUid: staff.uid,
      createdAt: now,
      updatedAt: now,
    };

    if (cleanProvider) {
      payload.insuranceProvider = cleanProvider;
    }
    if (cleanMemberNo) {
      payload.insuranceMemberNo = cleanMemberNo;
    }

    try {
      await setDoc(scopedDoc(db, 'patients', patientId), payload);
      resetCustomerModal();
      onNotify(`Customer "${cleanName}" created and selected.`, 'success');
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queueCustomerOffline();
      } else {
        handleFirestoreError(error, OperationType.CREATE, `patients/${patientId}`);
      }
    } finally {
      setSavingCustomer(false);
    }
  };

  const resetCheckoutPaymentState = (
    grandTotal: number,
    initialMethod: PaymentMethod = 'cash',
    initialCashTendered?: number
  ) => {
    const defaultRef =
      initialMethod === 'insurance' && selectedPatient?.insuranceMemberNo
        ? `${selectedPatient.insuranceProvider ? `${selectedPatient.insuranceProvider} ` : ''}${selectedPatient.insuranceMemberNo}`
        : '';
    setPayments([{ method: initialMethod, amount: grandTotal, reference: defaultRef }]);
    setCashTendered(
      initialMethod === 'cash'
        ? String(
            initialCashTendered && initialCashTendered > 0
              ? initialCashTendered
              : grandTotal
          )
        : ''
    );
    setMpesaPhone(selectedPatient?.phone || '');
    setStkStatus('idle');
    setStkFeedback(null);
    setDetectedMpesaPayerName('');
    setMatchedC2bTransId('');
    setCardGatewayStatus('idle');
    setCardPayRef('');
    setCardAuthUrl('');
    setCardGatewayMsg(null);
  };

  const handleChangeRedeemPoints = (rawPoints: number) => {
    const clamped = Math.max(0, Math.min(maxRedeemablePoints, Math.floor(rawPoints || 0)));
    setRedeemPointsInput(clamped);
    const nextNet = Math.max(0, Number((cartCalculations.grandTotal - clamped * redeemRateKes).toFixed(2)));
    if (payments.length === 1) {
      setPayments([{ ...payments[0], amount: nextNet }]);
      if (payments[0].method === 'cash') {
        setCashTendered(String(nextNet));
      }
    }
  };

  const openCheckoutModal = async (options?: {
    paymentMethod?: PaymentMethod;
    cashTendered?: number;
  }) => {
    if (!isSubActive) {
      onNotify('Monthly subscription inactive. Renew your plan to settle POS sales.', 'error');
      onOpenBilling?.();
      return;
    }
    if (!activeShift && !autoShiftRef.current && onEnsureRegisterShift) {
      const autoShift = await onEnsureRegisterShift();
      if (!autoShift) {
        onOpenShiftModal();
        return;
      }
      autoShiftRef.current = autoShift;
    }
    if (cart.length === 0) return;
    if (!canDiscount && cart.some((item) => item.discount > 0)) {
      onNotify(`Discounts require ${managerNoun} or Admin authorization.`, 'error');
      return;
    }
    setRedeemPointsInput(0);
    setBuyerPin(selectedPatient?.kraPin ? normalizeKraPin(selectedPatient.kraPin) : '');
    resetCheckoutPaymentState(
      cartCalculations.grandTotal,
      options?.paymentMethod || 'cash',
      options?.cashTendered
    );
    setCheckoutOpen(true);
  };

  const consumedAiCheckoutIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!pendingAiCheckout || consumedAiCheckoutIdRef.current === pendingAiCheckout.id) return;
    if (cart.length === 0) return;
    consumedAiCheckoutIdRef.current = pendingAiCheckout.id;
    const req = pendingAiCheckout;
    onConsumePendingAiCheckout?.();
    if (req.openCheckout) {
      void openCheckoutModal({
        paymentMethod: req.paymentMethod,
        cashTendered: req.cashTendered,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingAiCheckout, cart.length, cartCalculations.grandTotal, selectedPatientId]);

  // Keyboard shortcuts for fast POS counter speed (Ctrl & Shift only — no F or Alt keys)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput = Boolean(
        target &&
          (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      );

      // Inside Checkout modal, capture Ctrl+Shift+1..4 and Ctrl/Cmd+Enter before global nav shortcuts
      if (checkoutOpen) {
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey) {
          const codeMap: Record<string, PaymentMethod> = {
            Digit1: 'cash',
            Digit2: 'mpesa',
            Digit3: 'card',
            Digit4: 'insurance',
            Digit5: 'credit',
          };
          const chosenMethod = codeMap[e.code];
          if (chosenMethod) {
            e.preventDefault();
            e.stopPropagation();
            resetCheckoutPaymentState(netPayableAfterLoyalty, chosenMethod);
            return;
          }
        }
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          if (!submitting && !validatePaymentsBeforeSubmit()) {
            void handleCompleteSale();
          }
          return;
        }
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (!checkoutOpen && cart.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          openCheckoutModal();
        }
      } else if (!inInput && !e.ctrlKey && !e.metaKey && !e.altKey && e.shiftKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'u') {
          e.preventDefault();
          setQuickCustomerOpen(true);
        } else if (lower === 'h' && !checkoutOpen && cart.length > 0) {
          e.preventDefault();
          handleHoldCart();
        } else if (lower === 'x' && !checkoutOpen && cart.length > 0) {
          e.preventDefault();
          handleRequestClearCart();
        }
      } else if (e.key === '/' && !inInput && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape') {
        if (batchPickerProduct) setBatchPickerProduct(null);
        else if (quickCustomerOpen) setQuickCustomerOpen(false);
        else if (confirmClearOpen) setConfirmClearOpen(false);
        else if (checkoutOpen) setCheckoutOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  });

  const totalPaid = payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  const remainingDue = Number((netPayableAfterLoyalty - totalPaid).toFixed(2));
  const cashPortion = payments
    .filter((p) => p.method === 'cash')
    .reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const mpesaPortion = payments
    .filter((p) => p.method === 'mpesa')
    .reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const cardPortion = payments
    .filter((p) => p.method === 'card')
    .reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const creditPortion = Number(
    payments
      .filter((p) => p.method === 'credit')
      .reduce((s, p) => s + (Number(p.amount) || 0), 0)
      .toFixed(2)
  );

  const numericCashTendered = Number(cashTendered) || 0;
  const cashInsufficient = cashPortion > 0 && numericCashTendered + 0.01 < cashPortion;
  const cashChange = Math.max(0, Number((numericCashTendered - cashPortion).toFixed(2)));

  const hasDarajaCreds = Boolean(
    mpesaConfig?.consumerKey &&
      mpesaConfig?.consumerSecret &&
      mpesaConfig?.shortCode &&
      mpesaConfig?.passkey
  );
  const stkActive = Boolean(mpesaConfig?.stkEnabled);

  const handleToggleQuickStk = async () => {
    if (!mpesaConfig) {
      setCheckoutOpen(false);
      onOpenSettings();
      onNotify('Enter your Daraja credentials in Settings.', 'info');
      return;
    }
    try {
      await setDoc(doc(db, 'mpesaConfigs', staff.uid), {
        uid: staff.uid,
        stkEnabled: !mpesaConfig.stkEnabled,
        darajaEnv: mpesaConfig.darajaEnv || 'sandbox',
        transactionType: mpesaConfig.transactionType || 'CustomerPayBillOnline',
        shortCode: mpesaConfig.shortCode || '',
        tillNumber: mpesaConfig.tillNumber || '',
        consumerKey: mpesaConfig.consumerKey || '',
        consumerSecret: mpesaConfig.consumerSecret || '',
        passkey: mpesaConfig.passkey || '',
        callbackUrl: mpesaConfig.callbackUrl || '',
        updatedAt: serverTimestamp(),
      });
      onNotify(!mpesaConfig.stkEnabled ? 'M-Pesa STK Push activated.' : 'M-Pesa STK Push deactivated.', 'info');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `mpesaConfigs/${staff.uid}`);
    }
  };

  const handleSendPosMpesaStk = async () => {
    if (mpesaPortion <= 0 || !stkActive || !hasDarajaCreds || !mpesaConfig) return;
    setStkSending(true);
    setStkFeedback(null);
    setStkStatus('pending');
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 25000);
    try {
      const res = await fetch('/api/mpesa/stkpush', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          phone: mpesaPhone,
          amount: mpesaPortion,
          accountReference: selectedPatient ? selectedPatient.fullName.slice(0, 12) : 'POS-SALE',
          transactionDesc: settings.pharmacyName.slice(0, 13),
          daraja: {
            stkEnabled: mpesaConfig.stkEnabled,
            darajaEnv: mpesaConfig.darajaEnv,
            transactionType: mpesaConfig.transactionType,
            shortCode: mpesaConfig.shortCode,
            tillNumber: mpesaConfig.tillNumber || '',
            consumerKey: mpesaConfig.consumerKey,
            consumerSecret: mpesaConfig.consumerSecret,
            passkey: mpesaConfig.passkey,
            callbackUrl: mpesaConfig.callbackUrl,
          },
        }),
      });
      const rawText = await res.text();
      let data: { error?: string; message?: string; checkoutRequestId?: string } = {};
      if (rawText.trim()) {
        try {
          data = JSON.parse(rawText) as { error?: string; message?: string; checkoutRequestId?: string };
        } catch {
          setStkStatus('failed');
          setStkFeedback({
            message: `M-Pesa gateway returned an unexpected response (HTTP ${res.status}). Retry or enter a verified M-Pesa code above.`,
          });
          return;
        }
      }
      if (!res.ok) {
        setStkStatus('failed');
        setStkFeedback({
          message: data.error || `M-Pesa STK Push failed (HTTP ${res.status}).`,
        });
      } else {
        setStkStatus('pending');
        setStkFeedback({ message: data.message || 'STK Push sent. Check customer phone.', checkoutId: data.checkoutRequestId });
      }
    } catch (err) {
      setStkStatus('failed');
      const isTimeout = err instanceof DOMException && err.name === 'AbortError';
      setStkFeedback({
        message: isTimeout
          ? 'M-Pesa gateway timed out after 25s. Click Retry or enter the verified M-Pesa code above.'
          : 'Network error reaching M-Pesa gateway. Check your connection, click Retry, or enter the verified M-Pesa code above.',
      });
    } finally {
      window.clearTimeout(timeoutId);
      setStkSending(false);
    }
  };

  const queryAndApplyMpesaStatus = async (silent = false) => {
    const checkoutId = stkFeedback?.checkoutId;
    if (!checkoutId) return;
    const isSimulatedId = Boolean(stkFeedback?.simulated || checkoutId.startsWith('ws_CO_SIM_'));
    if (!mpesaConfig && !isSimulatedId) return;
    if (!silent) setStkVerifying(true);
    try {
      const res = await fetch('/api/mpesa/stkquery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          checkoutRequestId: checkoutId,
          ...(mpesaConfig
            ? {
                daraja: {
                  darajaEnv: mpesaConfig.darajaEnv,
                  shortCode: mpesaConfig.shortCode,
                  consumerKey: mpesaConfig.consumerKey,
                  consumerSecret: mpesaConfig.consumerSecret,
                  passkey: mpesaConfig.passkey,
                },
              }
            : {}),
        }),
      });
      const rawText = await res.text();
      let data: {
        status?: 'pending' | 'completed' | 'failed';
        mpesaReceiptNumber?: string;
        payerName?: string;
        resultDesc?: string;
        message?: string;
        error?: string;
      } = {};
      if (rawText.trim()) {
        try {
          data = JSON.parse(rawText) as typeof data;
        } catch {
          if (!silent) {
            setStkFeedback({
              checkoutId,
              simulated: isSimulatedId,
              message: `Could not verify M-Pesa status (HTTP ${res.status}). Retry shortly.`,
            });
          }
          return;
        }
      }

      if (!res.ok) {
        if (!silent) {
          setStkFeedback({
            checkoutId,
            simulated: isSimulatedId,
            message: data.error || 'Could not query M-Pesa STK status.',
          });
        }
        return;
      }

      if (data.status === 'completed') {
        const refCode = data.mpesaReceiptNumber || checkoutId.slice(-10).toUpperCase();
        const resolvedPayerName =
          data.payerName?.trim() ||
          stkFeedback?.payerName?.trim() ||
          matchCustomerNameByPhone(mpesaPhone);
        setStkStatus('confirmed');
        if (resolvedPayerName) {
          setDetectedMpesaPayerName(resolvedPayerName);
        }
        setPayments((prev) =>
          prev.map((p) =>
            p.method === 'mpesa'
              ? {
                  ...p,
                  ...(!p.reference ? { reference: refCode } : {}),
                  ...(resolvedPayerName ? { payerName: resolvedPayerName } : {}),
                }
              : p
          )
        );
        setStkFeedback({
          checkoutId,
          simulated: isSimulatedId,
          payerName: resolvedPayerName || undefined,
          message:
            isSimulatedId && !simAutoComplete
              ? `Sandbox payment received (${refCode}${resolvedPayerName ? ` · ${resolvedPayerName}` : ''}). Click Complete Sale to finish.`
              : `M-Pesa payment received (${refCode}${resolvedPayerName ? ` · ${resolvedPayerName}` : ''}) — completing sale & opening receipt…`,
        });
        onNotify(
          `M-Pesa payment received (${refCode}${resolvedPayerName ? ` · ${resolvedPayerName}` : ''})!`,
          'success'
        );
        if ((!isSimulatedId || simAutoComplete) && autoSettledCheckoutIdRef.current !== checkoutId) {
          autoSettledCheckoutIdRef.current = checkoutId;
          window.setTimeout(() => {
            void handleCompleteSaleRef.current?.({
              mpesaRef: refCode,
              mpesaPayerName: resolvedPayerName || undefined,
              stkConfirmed: true,
            });
          }, 550);
        }
      } else if (data.status === 'failed') {
        setStkStatus('failed');
        setStkFeedback({
          checkoutId,
          simulated: isSimulatedId,
          message: data.resultDesc || data.message || 'Customer cancelled or M-Pesa payment failed.',
        });
        onNotify(data.resultDesc || data.message || 'M-Pesa payment failed.', 'error');
      } else if (!silent) {
        setStkStatus('pending');
        setStkFeedback({
          checkoutId,
          simulated: isSimulatedId,
          message: data.resultDesc || data.message || 'Still awaiting customer M-Pesa PIN confirmation…',
        });
      }
    } catch {
      if (!silent) onNotify('Network error checking M-Pesa status.', 'error');
    } finally {
      if (!silent) setStkVerifying(false);
    }
  };

  const handleVerifyMpesaStkStatus = async () => {
    await queryAndApplyMpesaStatus(false);
  };

  // Automatically poll M-Pesa STK status so confirmed payments reflect immediately on the POS & open receipt print
  useEffect(() => {
    const isSimulatedId = Boolean(
      stkFeedback?.simulated || stkFeedback?.checkoutId?.startsWith('ws_CO_SIM_')
    );
    if (
      !checkoutOpen ||
      stkStatus !== 'pending' ||
      !stkFeedback?.checkoutId ||
      (!mpesaConfig && !isSimulatedId) ||
      isOffline
    ) {
      return;
    }
    let attempts = 0;
    const maxAttempts = 45; // ~3 minutes at 4s intervals
    const timer = window.setInterval(() => {
      attempts += 1;
      if (attempts > maxAttempts) {
        window.clearInterval(timer);
        return;
      }
      void queryAndApplyMpesaStatus(true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [checkoutOpen, stkStatus, stkFeedback?.checkoutId, stkFeedback?.simulated, mpesaConfig, isOffline, simAutoComplete]);

  const handleInitPaystackCard = async () => {
    if (cardPortion <= 0 || isOffline) return;
    setCardGatewayBusy(true);
    setCardGatewayMsg(null);
    try {
      const res = await fetch('/api/paystack/pos/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amountKes: cardPortion,
          email: staff.email,
          customerName: selectedPatient?.fullName || 'Walk-in Customer',
        }),
      });
      const data = (await res.json()) as {
        configured?: boolean;
        reference?: string;
        authorizationUrl?: string;
        error?: string;
      };
      if (!res.ok || !data.reference) {
        setCardGatewayStatus('failed');
        setCardGatewayMsg(data.error || 'Could not initialize card payment.');
        return;
      }
      setCardPayRef(data.reference);
      setCardAuthUrl(data.authorizationUrl || '');
      setCardGatewayStatus('pending');
      setPayments((prev) =>
        prev.map((p) => (p.method === 'card' ? { ...p, reference: data.reference } : p))
      );
      setCardGatewayMsg('Card link generated. Open link to pay, then click Verify Card Payment.');
    } catch {
      setCardGatewayStatus('failed');
      setCardGatewayMsg('Network error starting card checkout.');
    } finally {
      setCardGatewayBusy(false);
    }
  };

  const handleVerifyPaystackCard = async () => {
    if (!cardPayRef) return;
    setCardGatewayBusy(true);
    try {
      const res = await fetch(`/api/paystack/pos/verify/${encodeURIComponent(cardPayRef)}`);
      const data = (await res.json()) as {
        verified?: boolean;
        status?: string;
        reference?: string;
        channel?: string;
        error?: string;
      };
      if (data.verified) {
        setCardGatewayStatus('verified');
        setCardGatewayMsg(`Card payment verified via Paystack (${data.reference}).`);
        onNotify('Card payment verified.', 'success');
      } else {
        setCardGatewayStatus(data.status === 'failed' || data.status === 'abandoned' ? 'failed' : 'pending');
        setCardGatewayMsg(data.error || `Current Paystack status: ${data.status || 'pending'}.`);
      }
    } catch {
      setCardGatewayMsg('Unable to verify card payment right now.');
    } finally {
      setCardGatewayBusy(false);
    }
  };

  const validatePaymentsBeforeSubmit = (): string | null => {
    if (Math.abs(remainingDue) > 0.01) {
      return `Allocated payments must equal ${formatKES(netPayableAfterLoyalty)}.`;
    }
    if (cashInsufficient) {
      return `Cash received (${formatKES(numericCashTendered)}) is less than cash due (${formatKES(cashPortion)}).`;
    }
    if (mpesaPortion > 0) {
      if (stkStatus === 'pending') {
        return 'M-Pesa STK Push is still pending confirmation. Verify status or reset to enter a verified M-Pesa code.';
      }
      if (stkStatus === 'failed') {
        return 'M-Pesa STK Push failed. Retry STK Push or reset to enter a verified M-Pesa code.';
      }
      const mpesaLines = payments.filter((p) => p.method === 'mpesa' && p.amount > 0);
      const missingRef = mpesaLines.some((p) => (p.reference || '').trim().length < 6);
      if (stkStatus !== 'confirmed' && missingRef) {
        return 'Enter a valid M-Pesa transaction reference (min 6 characters) or confirm via STK Push.';
      }
    }
    if (cardPortion > 0) {
      if (cardGatewayStatus === 'pending') {
        return 'Paystack card checkout is still pending. Verify the card payment or reset to use a PDQ terminal code.';
      }
      if (cardGatewayStatus === 'failed') {
        return 'Card gateway payment failed. Retry or enter a confirmed PDQ terminal auth code.';
      }
      const cardLines = payments.filter((p) => p.method === 'card' && p.amount > 0);
      const missingCardRef = cardLines.some((p) => (p.reference || '').trim().length < 4);
      if (cardGatewayStatus !== 'verified' && missingCardRef) {
        return 'Enter PDQ terminal auth code (min 4 characters) or verify via Paystack card checkout.';
      }
    }
    const insLines = payments.filter((p) => p.method === 'insurance' && p.amount > 0);
    if (insLines.some((p) => (p.reference || '').trim().length < 3)) {
      return isPharmacy
        ? 'Enter Insurance / SHA member or claim authorization number.'
        : 'Enter account authorization or reference number.';
    }
    if (creditPortion > 0) {
      if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        return 'Credit (Lipa Pole Pole) sales require an active internet connection to update the customer debt ledger.';
      }
      if (!selectedPatient) {
        return `Select or add a ${customerNoun.toLowerCase()} to put ${formatKES(creditPortion)} on credit.`;
      }
      const currentBal = Math.max(0, Number(selectedPatient.creditBalance || 0));
      const limit = Number(selectedPatient.creditLimit || 0);
      if (limit > 0 && currentBal + creditPortion > limit + 0.01) {
        const available = Math.max(0, limit - currentBal);
        return `Credit limit exceeded. ${selectedPatient.fullName} has ${formatKES(available)} remaining (limit ${formatKES(limit)}).`;
      }
    }
    const trimmedBuyerPin = normalizeKraPin(buyerPin);
    if (trimmedBuyerPin && !isValidKraPin(trimmedBuyerPin)) {
      return 'Buyer KRA PIN must be 11 characters (e.g. A012345678Z or P051234567X).';
    }
    return null;
  };

  const handleCompleteSale = async (overrides?: {
    mpesaRef?: string;
    mpesaPayerName?: string;
    stkConfirmed?: boolean;
    shiftOverride?: Shift | null;
  }) => {
    if (submittingRef.current) return;
    let effectiveShift = overrides?.shiftOverride ?? activeShift ?? autoShiftRef.current;
    if (!effectiveShift && onEnsureRegisterShift) {
      effectiveShift = await onEnsureRegisterShift();
      if (effectiveShift) autoShiftRef.current = effectiveShift;
    }
    if (!effectiveShift) {
      onNotify('Could not start a register session. Please retry.', 'error');
      return;
    }

    if (!canDiscount && cart.some((c) => c.discount > 0)) {
      onNotify(`Discounts require ${managerNoun} or Admin authorization.`, 'error');
      return;
    }

    const validationError = overrides?.stkConfirmed ? null : validatePaymentsBeforeSubmit();
    if (validationError) {
      onNotify(validationError, 'error');
      return;
    }

    const batchDeductions = new Map<string, { batch: InventoryBatch; qtyToDeduct: number }>();
    for (const { item } of cartCalculations.lines) {
      if (item.qty <= 0) {
        onNotify(`Quantity for ${item.product.brandName} must be greater than 0.`, 'error');
        return;
      }
      if (item.batch.status !== 'active' || daysUntilExpiry(item.batch.expiryDate) <= 0) {
        onNotify(`Batch ${item.batch.batchNumber} is expired or quarantined and cannot be sold.`, 'error');
        return;
      }
      const current = batchDeductions.get(item.batch.id);
      const nextQty = roundQty((current?.qtyToDeduct || 0) + item.qty);
      if (nextQty > item.batch.qtyRemaining + 0.0001) {
        onNotify(`Insufficient stock in batch ${item.batch.batchNumber}.`, 'error');
        return;
      }
      batchDeductions.set(item.batch.id, { batch: item.batch, qtyToDeduct: nextQty });
    }

    submittingRef.current = true;
    setSubmitting(true);

    const saleId = generateDocId('sale');
    const receiptNumber = `RCP-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;
    const now = serverTimestamp();

    let remainingLoyaltyToAllocate = loyaltyDiscountKes;
    const totalPreLoyaltyNet = cartCalculations.lines.reduce((s, { calc }) => s + calc.lineTotal, 0);

    const saleItems: SaleItem[] = cartCalculations.lines.map(({ item, calc }, idx) => {
      let extraDisc = 0;
      if (loyaltyDiscountKes > 0 && totalPreLoyaltyNet > 0) {
        if (idx === cartCalculations.lines.length - 1) {
          extraDisc = Math.min(calc.lineTotal, Math.max(0, Number(remainingLoyaltyToAllocate.toFixed(2))));
        } else {
          extraDisc = Math.min(
            calc.lineTotal,
            Number(((calc.lineTotal / totalPreLoyaltyNet) * loyaltyDiscountKes).toFixed(2))
          );
          remainingLoyaltyToAllocate = Number((remainingLoyaltyToAllocate - extraDisc).toFixed(2));
        }
      }
      const adjustedCalc = calculateLineTotals(
        item.unitPrice,
        item.qty,
        calc.discount + extraDisc,
        item.product.taxCategory,
        settings.defaultVatRate
      );
      return {
        productId: item.product.id,
        batchId: item.batch.id,
        batchNumber: item.batch.batchNumber,
        name: item.product.brandName,
        genericName: item.product.genericName,
        qty: item.qty,
        unitPrice: item.unitPrice,
        costPrice: supportsWeightedAvgInventoryPricing(settings.industryId)
          ? getProductWeightedAvgCostForSale(item.product, batches) || item.batch.costPrice
          : item.batch.costPrice,
        discount: adjustedCalc.discount,
        taxCategory: item.product.taxCategory,
        etimsTaxTyCd: resolveItemEtimsTaxType(item.product),
        etimsItemClsCd:
          item.product.etimsItemClsCd ||
          suggestEtimsItemClsCd(item.product.category, settings.industryId),
        vatAmount: adjustedCalc.vatAmount,
        lineTotal: adjustedCalc.lineTotal,
        dosageLabel: item.dosageLabel || '',
      };
    });

    const etimsTaxSummary = computeEtimsTaxSummary(saleItems);
    const cleanBuyerPin = normalizeKraPin(buyerPin);
    const etimsEnabled = Boolean(etimsConfig?.etimsEnabled ?? settings.etimsEnabled);
    const etimsEnv: 'sandbox' | 'production' =
      etimsConfig?.etimsEnv || settings.etimsEnv || 'sandbox';
    const etimsAutoSubmit =
      etimsConfig !== null
        ? etimsConfig.autoSubmitOnSale !== false
        : settings.etimsAutoSubmit !== false;

    const finalDiscountTotal = Number(saleItems.reduce((s, i) => s + i.discount, 0).toFixed(2));
    const finalVatTotal = Number(saleItems.reduce((s, i) => s + i.vatAmount, 0).toFixed(2));
    const finalExemptTotal = Number(
      saleItems.filter((i) => i.taxCategory === 'exempt').reduce((s, i) => s + i.lineTotal, 0).toFixed(2)
    );
    const finalGrandTotal = Number(saleItems.reduce((s, i) => s + i.lineTotal, 0).toFixed(2));

    const resolvedMpesaPayerName = (
      overrides?.mpesaPayerName ||
      detectedMpesaPayerName ||
      stkFeedback?.payerName ||
      payments.find((p) => p.method === 'mpesa')?.payerName ||
      (mpesaPortion > 0 ? matchCustomerNameByPhone(mpesaPhone) : '')
    )
      .trim()
      .slice(0, 120);

    let attachedCashMeta = false;
    const cleanPayments: PaymentSplit[] = payments
      .filter((p) => p.amount > 0)
      .map((p) => {
        const effectiveRef =
          p.method === 'mpesa' && !p.reference?.trim() && overrides?.mpesaRef
            ? overrides.mpesaRef
            : p.reference;
        const effectivePayer =
          p.method === 'mpesa'
            ? (p.payerName?.trim() || resolvedMpesaPayerName || '').slice(0, 120)
            : '';
        const base: PaymentSplit = {
          method: p.method,
          amount: Number(p.amount.toFixed(2)),
          ...(effectiveRef?.trim() ? { reference: effectiveRef.trim().slice(0, 60) } : {}),
          ...(effectivePayer ? { payerName: effectivePayer } : {}),
        };
        if (p.method === 'cash' && !attachedCashMeta) {
          attachedCashMeta = true;
          const tenderedTotal = Math.max(cashPortion, numericCashTendered || cashPortion);
          base.tendered = Number(tenderedTotal.toFixed(2));
          base.change = Number(Math.max(0, tenderedTotal - cashPortion).toFixed(2));
        }
        return base;
      });

    const effectiveReceiptCustomerName =
      selectedPatient?.fullName || resolvedMpesaPayerName || undefined;

    let addCash = 0;
    let addMpesa = 0;
    let addCard = 0;
    let addInsurance = 0;
    let mpesaRef = '';
    for (const p of cleanPayments) {
      if (p.method === 'cash') addCash += p.amount;
      if (p.method === 'mpesa') {
        addMpesa += p.amount;
        if (p.reference) mpesaRef = p.reference;
      }
      if (p.method === 'card') addCard += p.amount;
      if (p.method === 'insurance') addInsurance += p.amount;
    }

    const offlineEtimsRecord: SaleEtimsRecord | undefined = etimsEnabled
      ? {
          status: 'queued_offline',
          env: etimsEnv,
          bhfId: etimsConfig?.bhfId || settings.etimsBhfId || '00',
          ...(cleanBuyerPin ? { buyerPin: cleanBuyerPin } : {}),
          totTaxblAmt: etimsTaxSummary.totTaxblAmt,
          totTaxAmt: etimsTaxSummary.totTaxAmt,
        }
      : undefined;

    const completedSale: Sale = {
      id: saleId,
      receiptNumber,
      shiftId: effectiveShift.id,
      cashierUid: staff.uid,
      cashierName: staff.displayName,
      patientId: selectedPatient?.id,
      patientName: effectiveReceiptCustomerName,
      rxId: linkedRxId || undefined,
      branchId: activeBranchId,
      branchName: activeBranchName,
      items: saleItems,
      subtotal: cartCalculations.subtotal,
      discountTotal: finalDiscountTotal,
      vatTotal: finalVatTotal,
      exemptTotal: finalExemptTotal,
      grandTotal: finalGrandTotal,
      payments: cleanPayments,
      ...(loyaltyPointsEarned > 0 ? { loyaltyPointsEarned } : {}),
      ...(effectiveRedeemPoints > 0 ? { loyaltyPointsRedeemed: effectiveRedeemPoints } : {}),
      ...(loyaltyDiscountKes > 0 ? { loyaltyDiscountKes } : {}),
      ...(offlineEtimsRecord ? { etims: offlineEtimsRecord } : {}),
      status: 'completed',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const emitLowStockAlerts = () => {
      const qtySoldByProduct = new Map<string, number>();
      for (const line of saleItems) {
        qtySoldByProduct.set(line.productId, (qtySoldByProduct.get(line.productId) || 0) + line.qty);
      }
      const alerts: string[] = [];
      qtySoldByProduct.forEach((soldQty, prodId) => {
        const prod = products.find((p) => p.id === prodId);
        if (!prod) return;
        const currentTotal = getFefoBatches(prodId, branchBatches).reduce((s, b) => s + b.qtyRemaining, 0);
        const remainingAfter = Math.max(0, Number((currentTotal - soldQty).toFixed(2)));
        if (remainingAfter <= prod.reorderLevel) {
          alerts.push(`${prod.brandName} (${remainingAfter} left)`);
        }
      });
      if (alerts.length > 0) {
        window.setTimeout(() => {
          onNotify(
            `Low stock alert: ${alerts.slice(0, 2).join(', ')}${alerts.length > 2 ? ` +${alerts.length - 2} more` : ''}`,
            'info'
          );
        }, 400);
      }
    };

    const clearCartAndCheckout = () => {
      setCheckoutOpen(false);
      setCart([]);
      setSelectedPatientId('');
      setLinkedRxId('');
      setCustomCartDiscount('');
      setRedeemPointsInput(0);
      setPayments([{ method: 'cash', amount: 0, reference: '' }]);
      setCashTendered('');
      setMpesaPhone('');
      setBuyerPin('');
      setStkStatus('idle');
      setStkFeedback(null);
      setDetectedMpesaPayerName('');
      setMatchedC2bTransId('');
      setCardGatewayStatus('idle');
      setCardPayRef('');
      setCardAuthUrl('');
      setCardGatewayMsg(null);
    };

    const buildQueuedSaleOp = (): QueuedSaleOp => ({
      id: generateDocId('qop'),
      type: 'sale',
      createdAtIso: new Date().toISOString(),
      saleId,
      receiptNumber,
      shiftId: effectiveShift.id,
      cashierUid: staff.uid,
      cashierName: staff.displayName,
      branchId: activeBranchId,
      branchName: activeBranchName,
      patientId: selectedPatient?.id,
      patientName: effectiveReceiptCustomerName,
      rxId: linkedRxId || undefined,
      items: saleItems,
      subtotal: cartCalculations.subtotal,
      discountTotal: finalDiscountTotal,
      vatTotal: finalVatTotal,
      exemptTotal: finalExemptTotal,
      grandTotal: finalGrandTotal,
      payments: cleanPayments,
      ...(loyaltyPointsEarned > 0 ? { loyaltyPointsEarned } : {}),
      ...(effectiveRedeemPoints > 0 ? { loyaltyPointsRedeemed: effectiveRedeemPoints } : {}),
      ...(loyaltyDiscountKes > 0 ? { loyaltyDiscountKes } : {}),
      ...(offlineEtimsRecord ? { etims: offlineEtimsRecord } : {}),
      mpesaPhone: mpesaPhone.trim() || selectedPatient?.phone || undefined,
      mpesaRef: mpesaRef || undefined,
      stkCheckoutId: stkFeedback?.checkoutId,
      addCash,
      addMpesa,
      addCard,
      addInsurance,
      batchDeductions: Array.from(batchDeductions.entries()).map(([batchId, info]) => ({
        batchId,
        newQtyRemaining: roundQty(Math.max(0, info.batch.qtyRemaining - info.qtyToDeduct)),
      })),
    });

    const queueSaleLocally = () => {
      const queuedOp = buildQueuedSaleOp();
      if (onQueueOfflineOp) {
        onQueueOfflineOp(queuedOp, completedSale);
      } else {
        onQueueOfflineSale(queuedOp, completedSale);
      }
      clearCartAndCheckout();
      emitLowStockAlerts();
    };

    // Offline Mode or Cached-Auth Session: queue sale locally for instant speed + auto-sync later
    if (isOffline || !auth.currentUser || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queueSaleLocally();
      submittingRef.current = false;
      setSubmitting(false);
      return;
    }

    const salePayload: Record<string, unknown> = {
      receiptNumber,
      shiftId: effectiveShift.id,
      cashierUid: staff.uid,
      cashierName: staff.displayName,
      branchId: activeBranchId,
      branchName: activeBranchName,
      items: saleItems,
      subtotal: cartCalculations.subtotal,
      discountTotal: finalDiscountTotal,
      vatTotal: finalVatTotal,
      exemptTotal: finalExemptTotal,
      grandTotal: finalGrandTotal,
      payments: cleanPayments,
      loyaltyPointsEarned,
      loyaltyPointsRedeemed: effectiveRedeemPoints,
      loyaltyDiscountKes,
      status: 'completed',
      createdAt: now,
      updatedAt: now,
    };

    if (selectedPatient) {
      salePayload.patientId = selectedPatient.id;
    }
    if (effectiveReceiptCustomerName) {
      salePayload.patientName = effectiveReceiptCustomerName;
    }
    if (linkedRxId) {
      salePayload.rxId = linkedRxId;
    }

    try {
      await runTransaction(db, async (tx) => {
        // 1. Parallelize ALL reads into a single network round-trip for sub-2s checkout
        const shiftRef = scopedDoc(db, 'shifts', effectiveShift.id);
        const batchEntries = Array.from(batchDeductions.entries());
        const patientRef = selectedPatient ? scopedDoc(db, 'patients', selectedPatient.id) : null;
        const rxRef = linkedRxId ? scopedDoc(db, 'prescriptions', linkedRxId) : null;

        const [shiftSnap, batchSnaps, patientSnap, rxSnap] = await Promise.all([
          tx.get(shiftRef),
          Promise.all(batchEntries.map(([batchId]) => tx.get(scopedDoc(db, 'batches', batchId)))),
          patientRef ? tx.get(patientRef) : Promise.resolve(null),
          rxRef ? tx.get(rxRef) : Promise.resolve(null),
        ]);

        if (!shiftSnap.exists()) {
          throw new Error('Active shift record no longer exists.');
        }
        const liveShift = shiftSnap.data() as Shift;
        if (liveShift.status !== 'open') {
          throw new Error('Your register shift has already been closed. Open a new shift to sell.');
        }

        // 2. Validate every batch to prevent overselling or selling expired batches
        const liveBatchPlans: Array<{ ref: ReturnType<typeof scopedDoc>; newQtyRemaining: number }> = [];
        for (let i = 0; i < batchEntries.length; i += 1) {
          const [batchId, info] = batchEntries[i];
          const bSnap = batchSnaps[i];
          if (!bSnap.exists()) {
            throw new Error(`Batch ${info.batch.batchNumber} was removed.`);
          }
          const liveBatch = bSnap.data() as InventoryBatch;
          if (liveBatch.status !== 'active' || daysUntilExpiry(liveBatch.expiryDate) <= 0) {
            throw new Error(`Batch ${liveBatch.batchNumber} is expired or quarantined.`);
          }
          if (liveBatch.qtyRemaining + 0.0001 < info.qtyToDeduct) {
            throw new Error(
              `Insufficient live stock in batch ${liveBatch.batchNumber} (${roundQty(liveBatch.qtyRemaining)} remaining).`
            );
          }
          liveBatchPlans.push({
            ref: scopedDoc(db, 'batches', batchId),
            newQtyRemaining: roundQty(Math.max(0, liveBatch.qtyRemaining - info.qtyToDeduct)),
          });
        }

        // 3. Prepare patient loyalty points & credit balance update
        let patientPlan: {
          ref: ReturnType<typeof scopedDoc>;
          loyaltyPoints: number;
          lifetimeSpend: number;
          loyaltyTier: 'Bronze' | 'Silver' | 'Gold';
          creditBalance?: number;
        } | null = null;
        let creditChargePayload: Record<string, unknown> | null = null;
        if (patientRef && patientSnap && patientSnap.exists()) {
          const pData = patientSnap.data() as Patient;
          const currentPts = Math.max(0, Math.floor(pData.loyaltyPoints || 0));
          const nextPts = Math.max(0, currentPts - effectiveRedeemPoints + loyaltyPointsEarned);
          const nextSpend = Number(((pData.lifetimeSpend || 0) + finalGrandTotal).toFixed(2));
          patientPlan = {
            ref: patientRef,
            loyaltyPoints: nextPts,
            lifetimeSpend: nextSpend,
            loyaltyTier: computeLoyaltyTier(nextSpend, settings),
          };
          if (creditPortion > 0) {
            const balanceBefore = Math.max(0, Number(pData.creditBalance || 0));
            const liveLimit = Number(pData.creditLimit || 0);
            const balanceAfter = Number((balanceBefore + creditPortion).toFixed(2));
            if (balanceAfter > 100000000) {
              throw new Error('Customer credit balance exceeds the maximum allowed amount (100,000,000).');
            }
            if (liveLimit > 0 && balanceAfter > liveLimit + 0.01) {
              throw new Error(
                `Credit limit exceeded for ${pData.fullName}. Available: ${formatKES(Math.max(0, liveLimit - balanceBefore))}.`
              );
            }
            patientPlan.creditBalance = balanceAfter;
            creditChargePayload = {
              patientId: patientSnap.id,
              patientName: sanitizeString(pData.fullName || selectedPatient?.fullName || 'Customer', 140),
              type: 'charge',
              amount: Number(creditPortion.toFixed(2)),
              method: 'credit',
              reference: sanitizeString(receiptNumber, 80),
              notes: 'POS credit sale (Lipa Pole Pole)',
              balanceBefore,
              balanceAfter,
              saleId,
              branchId: sanitizeString(activeBranchId, 128),
              branchName: sanitizeString(activeBranchName, 100),
              recordedByUid: staff.uid,
              recordedByName: sanitizeString(staff.displayName || 'Staff', 120),
              createdAt: now,
            };
          }
        } else if (creditPortion > 0) {
          throw new Error(`Select a valid ${customerNoun.toLowerCase()} record for credit sales.`);
        }

        // 4. Prepare linked Rx dispense update
        let rxRefToDispense: ReturnType<typeof scopedDoc> | null = null;
        let updatedRxItems: Prescription['items'] | null = null;
        if (rxRef && rxSnap && rxSnap.exists() && rxSnap.data()?.status === 'verified') {
          rxRefToDispense = rxRef;
          const rawItems = (rxSnap.data()?.items || []) as Prescription['items'];
          const soldIso = new Date().toISOString();
          updatedRxItems = rawItems.map((it) => {
            const soldQty = saleItems
              .filter((si) => si.productId === it.productId)
              .reduce((s, si) => s + si.qty, 0);
            return soldQty > 0
              ? {
                  ...it,
                  dispensedQty: Math.min(it.qtyPrescribed, (it.dispensedQty || 0) + soldQty),
                  dispensedAt: soldIso,
                }
              : it;
          });
        }

        // 5. Perform all atomic writes
        tx.set(scopedDoc(db, 'sales', saleId), salePayload);

        if (addMpesa > 0) {
          const mpesaTxId = generateDocId('mpx');
          tx.set(scopedDoc(db, 'mpesaTransactions', mpesaTxId), {
            checkoutRequestId: stkFeedback?.checkoutId || `POS-${receiptNumber}`,
            phone: mpesaPhone.trim() || selectedPatient?.phone || '254700000000',
            amount: Number(addMpesa.toFixed(2)),
            accountReference: receiptNumber,
            purpose: 'pos_sale',
            mpesaReceiptNumber: mpesaRef.slice(0, 60),
            status: 'completed',
            createdByUid: staff.uid,
            createdAt: now,
            updatedAt: now,
          });
        }

        for (const plan of liveBatchPlans) {
          tx.update(plan.ref, {
            qtyRemaining: plan.newQtyRemaining,
            updatedAt: now,
          });
        }

        tx.update(shiftRef, {
          expectedCash: Number(((liveShift.expectedCash || 0) + addCash).toFixed(2)),
          cashSales: Number(((liveShift.cashSales || 0) + addCash).toFixed(2)),
          mpesaSales: Number(((liveShift.mpesaSales || 0) + addMpesa).toFixed(2)),
          cardSales: Number(((liveShift.cardSales || 0) + addCard).toFixed(2)),
          insuranceSales: Number(((liveShift.insuranceSales || 0) + addInsurance).toFixed(2)),
          salesCount: Number(liveShift.salesCount || 0) + 1,
          updatedAt: now,
        });

        if (patientPlan) {
          const pUpdate: Record<string, unknown> = {
            loyaltyPoints: patientPlan.loyaltyPoints,
            lifetimeSpend: patientPlan.lifetimeSpend,
            loyaltyTier: patientPlan.loyaltyTier,
            updatedAt: now,
          };
          if (typeof patientPlan.creditBalance === 'number') {
            pUpdate.creditBalance = patientPlan.creditBalance;
          }
          tx.update(patientPlan.ref, pUpdate);
        }

        if (creditChargePayload) {
          const creditPayId = generateDocId('crd');
          tx.set(scopedDoc(db, 'creditPayments', creditPayId), creditChargePayload);
        }

        if (rxRefToDispense && updatedRxItems) {
          tx.update(rxRefToDispense, {
            items: updatedRxItems,
            status: 'dispensed',
            saleId,
            updatedAt: now,
          });
        }
      });

      const finalizedSaleForReceipt: Sale = {
        ...completedSale,
        ...(etimsEnabled
          ? {
              etims: {
                status: 'not_submitted',
                env: etimsEnv,
                bhfId: etimsConfig?.bhfId || settings.etimsBhfId || '00',
                ...(cleanBuyerPin ? { buyerPin: cleanBuyerPin } : {}),
                totTaxblAmt: etimsTaxSummary.totTaxblAmt,
                totTaxAmt: etimsTaxSummary.totTaxAmt,
              },
            }
          : {}),
      };

      // Claim matched C2B Paybill/Till payment in the background so it cannot be reused
      const c2bToClaim = matchedC2bTransId;
      if (c2bToClaim) {
        void fetch('/api/mpesa/c2b/claim', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            transId: c2bToClaim,
            receiptNumber,
            cashierName: staff.displayName,
          }),
        }).catch(() => {
          // Non-blocking reconciliation update
        });
      }

      // Complete checkout & show receipt immediately without waiting on external eTIMS HTTP
      clearCartAndCheckout();
      onSaleCompleted(finalizedSaleForReceipt);
      emitLowStockAlerts();
      void logAuditEvent({
        action: 'sale_completed',
        category: 'sale',
        summary: `Settled ${receiptNumber} (${formatKES(finalGrandTotal)})`,
        entityId: saleId,
        details: `${saleItems.length} line(s) · ${activeBranchName}${
          effectiveRedeemPoints > 0 ? ` · Redeemed ${effectiveRedeemPoints} pts` : ''
        }`,
        staff,
        branchId: activeBranchId,
      });

      // Submit KRA eTIMS asynchronously in the background (never blocks counter speed)
      if (etimsEnabled && etimsAutoSubmit) {
        const bgBuyerName = selectedPatient?.fullName || 'Walk-in Customer';
        const bgPayMethod = cleanPayments[0]?.method || 'cash';
        const bgCreds = etimsConfig
          ? {
              etimsEnabled: etimsConfig.etimsEnabled,
              etimsEnv: etimsConfig.etimsEnv,
              tin: etimsConfig.tin || settings.kraPin || '',
              bhfId: etimsConfig.bhfId || settings.etimsBhfId || '00',
              deviceSerial: etimsConfig.deviceSerial,
              scuId: etimsConfig.scuId || settings.etimsScuId || '',
              cmcKey: etimsConfig.cmcKey,
            }
          : {
              etimsEnabled: true,
              etimsEnv,
              tin: settings.kraPin || '',
              bhfId: settings.etimsBhfId || '00',
              scuId: settings.etimsScuId || '',
            };
        void (async () => {
          try {
            const etimsRes = await fetch('/api/etims/submit-sale', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                receiptNumber,
                buyerPin: cleanBuyerPin || undefined,
                buyerName: bgBuyerName,
                cashierName: staff.displayName,
                paymentMethod: bgPayMethod,
                industryId: settings.industryId,
                items: saleItems,
                credentials: bgCreds,
              }),
            });
            const eData = (await etimsRes.json().catch(() => null)) as
              | ({ configured?: boolean; fiscalized?: boolean } & Partial<SaleEtimsRecord>)
              | null;
            if (eData && eData.status) {
              const nextEtims: SaleEtimsRecord = {
                status: eData.status,
                env: eData.env || etimsEnv,
                invcNo: eData.invcNo,
                ...(eData.cuInvoiceNo ? { cuInvoiceNo: eData.cuInvoiceNo } : {}),
                ...(eData.rcptSign ? { rcptSign: eData.rcptSign } : {}),
                ...(eData.intrlData ? { intrlData: eData.intrlData } : {}),
                ...(eData.sdcDateTime ? { sdcDateTime: eData.sdcDateTime } : {}),
                ...(eData.scuId ? { scuId: eData.scuId } : {}),
                ...(eData.bhfId ? { bhfId: eData.bhfId } : {}),
                ...(eData.qrUrl ? { qrUrl: eData.qrUrl } : {}),
                ...(cleanBuyerPin ? { buyerPin: cleanBuyerPin } : {}),
                ...(eData.totTaxblAmt !== undefined ? { totTaxblAmt: eData.totTaxblAmt } : {}),
                ...(eData.totTaxAmt !== undefined ? { totTaxAmt: eData.totTaxAmt } : {}),
                ...(eData.errorMessage ? { errorMessage: eData.errorMessage } : {}),
                ...(eData.submittedAt ? { submittedAt: eData.submittedAt } : {}),
              };
              await setDoc(
                scopedDoc(db, 'sales', saleId),
                { etims: nextEtims, updatedAt: serverTimestamp() },
                { merge: true }
              ).catch(() => {});
            }
          } catch {
            // Sale already saved; keep eTIMS status pending for manual retry from Sales History
          }
        })();
      }
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queueSaleLocally();
      } else if (error instanceof Error && !error.message.includes('permission') && !error.message.includes('Missing')) {
        onNotify(error.message, 'error');
      } else {
        handleFirestoreError(error, OperationType.WRITE, `sales/${saleId}`);
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  handleCompleteSaleRef.current = handleCompleteSale;
  useEffect(() => {
    autoShiftRef.current = activeShift;
  }, [activeShift]);

  const batchModalLists = useMemo(() => {
    if (!batchPickerProduct) return { sellable: [] as InventoryBatch[], blocked: [] as InventoryBatch[] };
    const allProductBatches = branchBatches.filter((b) => b.productId === batchPickerProduct.id);
    const sellable = getFefoBatches(batchPickerProduct.id, allProductBatches);
    const sellableIds = new Set(sellable.map((b) => b.id));
    const blocked = allProductBatches
      .filter((b) => !sellableIds.has(b.id) && b.qtyRemaining > 0)
      .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
    return { sellable, blocked };
  }, [batchPickerProduct, branchBatches]);

  const paymentErrorPreview = checkoutOpen ? validatePaymentsBeforeSubmit() : null;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* BIG LEFT CARD (PC xl:col-span-7): LINEAR ACTIVE SALE CART WITH LARGER FONTS */}
      <div
        id="pos-active-cart-card"
        className="order-2 xl:order-1 xl:col-span-7 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden xl:sticky xl:top-20 flex flex-col xl:h-[calc(100vh-6rem)] xl:max-h-[calc(100vh-6rem)] shadow-xs"
      >
        <div className="shrink-0 px-5 sm:px-6 py-3.5 border-b border-[#E5EAF0] dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-[#F4F7FB]/80 dark:bg-slate-950">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#1565C0] text-white flex items-center justify-center shrink-0">
              <ShoppingCart className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-lg sm:text-xl font-extrabold tracking-tight text-[#102A43] dark:text-slate-100 leading-tight">
                Active Sale Cart
              </h2>
              <p className="text-xs sm:text-sm font-medium text-[#64748B] dark:text-slate-400 tabular-nums mt-0.5">
                {cart.length} {cart.length === 1 ? 'product' : 'products'} · {totalUnitsInCart} total {totalUnitsInCart === 1 ? 'unit' : 'units'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {cart.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={handleHoldCart}
                  title="Park sale cart (Shift+H)"
                  className="group inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#102A43] dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg transition-colors cursor-pointer"
                >
                  <PauseCircle className="w-4 h-4" />
                  <span>Park</span>
                  <kbd className="hidden group-hover:inline-block group-focus-visible:inline-block px-1.5 py-0.5 text-[10px] font-mono-num font-bold bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 rounded border border-slate-200 dark:border-slate-700">
                    Shift+H
                  </kbd>
                </button>
                <button
                  type="button"
                  onClick={handleRequestClearCart}
                  title="Clear active cart (Shift+X)"
                  className="group inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#E5484D] hover:bg-red-50 dark:hover:bg-red-950/40 border border-red-200 dark:border-red-800 rounded-lg transition-colors cursor-pointer"
                >
                  <span>Clear</span>
                  <kbd className="hidden group-hover:inline-block group-focus-visible:inline-block px-1.5 py-0.5 text-[10px] font-mono-num font-bold bg-red-50 dark:bg-red-950/60 text-red-600 dark:text-red-300 rounded border border-red-200 dark:border-red-800">
                    Shift+X
                  </kbd>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Select Customer + Quick Add Customer */}
        <div className="shrink-0 px-5 sm:px-6 py-3 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center gap-2.5">
          <select
            value={selectedPatientId}
            onChange={(e) => setSelectedPatientId(e.target.value)}
            aria-label="Select customer"
            className="flex-1 min-w-0 text-sm bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 text-[#102A43] dark:text-slate-100 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-[#1565C0] cursor-pointer"
          >
            <option value="">Walk-in {activeIndustry.customerNoun}</option>
            {patients.map((pat) => (
              <option key={pat.id} value={pat.id}>
                {pat.fullName} · {pat.phone}
                {isPharmacy && pat.allergies.length > 0 ? ` [Allergies: ${pat.allergies.join(', ')}]` : ''}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setQuickCustomerOpen(true)}
            title="Quick Add New Customer (Shift+U)"
            className="group inline-flex items-center gap-1.5 px-3 py-2.5 text-xs sm:text-sm font-semibold text-[#1565C0] dark:text-blue-400 bg-[#EFF6FF] dark:bg-blue-950/50 hover:bg-blue-100 border border-blue-200 dark:border-blue-800 rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <UserPlus className="w-4 h-4" />
            <span>New</span>
            <kbd className="hidden group-hover:inline-block group-focus-visible:inline-block px-1.5 py-0.5 text-[10px] font-mono-num font-bold bg-white/80 dark:bg-slate-900 text-[#1565C0] dark:text-blue-300 rounded border border-blue-200 dark:border-blue-800">
              Shift+U
            </kbd>
          </button>
        </div>

        {/* Clinical Safety Alerts */}
        {clinicalAlerts.length > 0 && (
          <div className="shrink-0 max-h-28 overflow-y-auto px-5 sm:px-6 py-2.5 border-b border-[#E5EAF0] dark:border-slate-800 space-y-2 bg-red-50/60 dark:bg-red-950/30">
            {clinicalAlerts.map((alert, idx) => (
              <div
                key={idx}
                className={`p-3 rounded-xl border text-xs flex items-start gap-2.5 ${
                  alert.severity === 'critical'
                    ? 'bg-red-50 dark:bg-red-950/60 border-red-200 dark:border-red-800 text-red-900 dark:text-red-200'
                    : 'bg-amber-50 dark:bg-amber-950/60 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                }`}
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold">{alert.title}</div>
                  <div className="opacity-90 mt-0.5">{alert.detail}</div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Cart List Header */}
        {cart.length > 0 && (
          <div className="shrink-0 px-5 sm:px-6 py-2 border-b border-[#E5EAF0] dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-[#64748B] dark:text-slate-400">
            <span>Line Items ({cart.length})</span>
            <span className="tabular-nums">{totalUnitsInCart} {totalUnitsInCart === 1 ? 'unit' : 'units'}</span>
          </div>
        )}

        {/* Cart Line Items — Spacious, Zero-Overlap Layout */}
        <div className="flex-1 min-h-0 divide-y divide-[#E5EAF0] dark:divide-slate-800 overflow-y-auto">
          {cart.length === 0 ? (
            <div className="py-16 px-6 text-center text-[#64748B] dark:text-slate-400">
              <FileText className="w-10 h-10 mx-auto text-slate-300 dark:text-slate-600 mb-3" />
              <p className="text-base sm:text-lg font-bold text-[#102A43] dark:text-slate-200">
                Your cart is ready
              </p>
              <p className="text-sm mt-1.5 max-w-md mx-auto leading-relaxed">
                {isPharmacy
                  ? 'Tap any medicine on the right, scan a barcode, or load a verified prescription to add multiple items here.'
                  : `Tap any ${activeIndustry.itemNoun.toLowerCase()} on the right or scan a barcode to add multiple items into this list.`}
              </p>
            </div>
          ) : (
            cartCalculations.lines.map(({ item, calc }, idx) => {
              const totalSellableForProduct = getFefoBatches(item.product.id, branchBatches).reduce(
                (sum, b) => sum + b.qtyRemaining,
                0
              );
              const totalInCartForProduct = cartQtyByProduct.get(item.product.id) || item.qty;
              const lineNum = String(idx + 1).padStart(2, '0');

              return (
                <div
                  key={`${item.product.id}-${item.batch.id}`}
                  className="px-5 sm:px-6 py-4 hover:bg-[#F4F7FB]/50 dark:hover:bg-slate-800/30 transition-colors space-y-3"
                >
                  {/* Row 1: Product Info + Remove Button */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <span className="hidden sm:inline-block w-5 shrink-0 font-mono-num text-xs font-bold text-slate-400 dark:text-slate-500">
                        {lineNum}
                      </span>
                      <ProductImage
                        product={item.product}
                        objectFit="contain"
                        className="w-11 h-11 rounded-xl border border-[#E5EAF0] dark:border-slate-700 bg-[#F4F7FB] dark:bg-slate-800 p-1 shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="font-display text-sm sm:text-base font-extrabold text-[#102A43] dark:text-white leading-snug break-words">
                          {item.product.brandName}
                        </div>
                        <div className="text-[11px] text-[#64748B] dark:text-slate-400 leading-snug break-words mt-0.5">
                          {item.product.genericName ? `${item.product.genericName} · ` : ''}
                          Batch {item.batch.batchNumber} · Exp {item.batch.expiryDate}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setCart((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1.5 text-slate-400 hover:text-[#E5484D] hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg transition-colors cursor-pointer shrink-0"
                      aria-label={`Remove ${item.product.brandName}`}
                      title={`Remove ${item.product.brandName}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Row 2: Qty Stepper + Separate Unit Price & Line Total */}
                  <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 sm:pl-8">
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          const rowKey = `${item.product.id}-${item.batch.id}`;
                          setQtyDrafts((prev) => {
                            const next = { ...prev };
                            delete next[rowKey];
                            return next;
                          });
                          const stepDown = item.qty > 1 ? 1 : item.qty > 0.5 ? 0.5 : item.qty > 0.25 ? 0.25 : item.qty;
                          const nextVal = roundQty(item.qty - stepDown);
                          setCart((prev) =>
                            prev
                              .map((c, i) => (i === idx ? { ...c, qty: nextVal } : c))
                              .filter((c) => c.qty > 0.0001)
                          );
                        }}
                        className="w-8 h-8 rounded-lg border border-[#E5EAF0] dark:border-slate-700 bg-white dark:bg-slate-800 flex items-center justify-center text-[#102A43] dark:text-slate-200 hover:bg-[#F4F7FB] dark:hover:bg-slate-700 cursor-pointer shrink-0"
                        aria-label="Decrease quantity"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={
                          qtyDrafts[`${item.product.id}-${item.batch.id}`] ??
                          String(roundQty(item.qty))
                        }
                        onChange={(e) => {
                          const rowKey = `${item.product.id}-${item.batch.id}`;
                          const text = e.target.value;
                          setQtyDrafts((prev) => ({ ...prev, [rowKey]: text }));
                          const parsed = parseQtyInput(text);
                          if (parsed === null || parsed <= 0) return;
                          if (parsed <= item.batch.qtyRemaining + 0.0001) {
                            const clamped = roundQty(Math.min(parsed, item.batch.qtyRemaining));
                            setCart((prev) => prev.map((c, i) => (i === idx ? { ...c, qty: clamped } : c)));
                          } else {
                            const extra = roundQty(parsed - item.qty);
                            if (extra > 0) addProductBatchToCart(item.product, item.batch, extra);
                          }
                        }}
                        onBlur={() => {
                          const rowKey = `${item.product.id}-${item.batch.id}`;
                          const draft = qtyDrafts[rowKey];
                          if (draft !== undefined) {
                            const parsed = parseQtyInput(draft);
                            if (parsed !== null && parsed > 0) {
                              const clamped = roundQty(Math.min(parsed, item.batch.qtyRemaining));
                              setCart((prev) => prev.map((c, i) => (i === idx ? { ...c, qty: clamped } : c)));
                            }
                            setQtyDrafts((prev) => {
                              const next = { ...prev };
                              delete next[rowKey];
                              return next;
                            });
                          }
                        }}
                        placeholder="0.5"
                        title="Supports decimals or fractions (e.g. 0.25, 0.5, 1.5, 1/2, 3/4)"
                        className="w-16 h-8 text-center font-mono-num tabular-nums text-sm sm:text-base font-extrabold bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-white shrink-0"
                        aria-label="Quantity (decimals or fractions allowed)"
                      />
                      <button
                        type="button"
                        disabled={totalInCartForProduct >= totalSellableForProduct - 0.0001}
                        onClick={() => {
                          const rowKey = `${item.product.id}-${item.batch.id}`;
                          setQtyDrafts((prev) => {
                            const next = { ...prev };
                            delete next[rowKey];
                            return next;
                          });
                          if (item.qty + 1 <= item.batch.qtyRemaining + 0.0001) {
                            const nextVal = roundQty(Math.min(item.qty + 1, item.batch.qtyRemaining));
                            setCart((prev) =>
                              prev.map((c, i) => (i === idx ? { ...c, qty: nextVal } : c))
                            );
                          } else {
                            const rem = roundQty(totalSellableForProduct - totalInCartForProduct);
                            if (rem > 0) addProductBatchToCart(item.product, undefined, Math.min(1, rem));
                          }
                        }}
                        className="w-8 h-8 rounded-lg border border-[#E5EAF0] dark:border-slate-700 bg-white dark:bg-slate-800 flex items-center justify-center text-[#102A43] dark:text-slate-200 hover:bg-[#F4F7FB] dark:hover:bg-slate-700 disabled:opacity-40 cursor-pointer shrink-0"
                        aria-label="Increase quantity"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <div className="flex items-center gap-1 ml-1">
                        {[
                          { label: '¼', val: 0.25 },
                          { label: '½', val: 0.5 },
                          { label: '¾', val: 0.75 },
                        ].map((frac) => (
                          <button
                            key={frac.label}
                            type="button"
                            disabled={frac.val > item.batch.qtyRemaining + 0.0001}
                            onClick={() => {
                              const rowKey = `${item.product.id}-${item.batch.id}`;
                              setQtyDrafts((prev) => {
                                const next = { ...prev };
                                delete next[rowKey];
                                return next;
                              });
                              setCart((prev) =>
                                prev.map((c, i) => (i === idx ? { ...c, qty: frac.val } : c))
                              );
                            }}
                            title={`Set quantity to ${frac.val}`}
                            className={`px-1.5 h-7 rounded-md border text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-35 ${
                              Math.abs(item.qty - frac.val) < 0.001
                                ? 'bg-[#1565C0] border-[#1565C0] text-white'
                                : 'bg-white dark:bg-slate-800 border-[#E5EAF0] dark:border-slate-700 text-[#475569] dark:text-slate-300 hover:border-[#1565C0]'
                            }`}
                          >
                            {frac.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-end gap-x-6 gap-y-1.5 ml-auto">
                      <div className="text-right shrink-0">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                          Unit Price
                        </div>
                        <div className="font-mono-num tabular-nums text-xs sm:text-sm font-semibold text-[#475569] dark:text-slate-300 whitespace-nowrap">
                          {formatKES(item.unitPrice)}
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[#1565C0]/80 dark:text-blue-400/80">
                          Line Total
                        </div>
                        <div className="font-mono-num tabular-nums text-sm sm:text-base font-extrabold text-[#1565C0] dark:text-blue-400 whitespace-nowrap">
                          {formatKES(calc.lineTotal)}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Row 3: Tax status & optional per-line discount */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs sm:pl-8">
                    <div className="flex flex-wrap items-center gap-3 text-[#64748B] dark:text-slate-400">
                      <span>
                        {item.product.taxCategory === 'standard'
                          ? `VAT ${settings.defaultVatRate}%`
                          : 'VAT Exempt'}
                      </span>
                      {canDiscount && (
                        <label className="inline-flex items-center gap-1.5">
                          <span>Discount</span>
                          <input
                            type="number"
                            min={0}
                            max={calc.gross}
                            value={item.discount || ''}
                            placeholder="0"
                            onChange={(e) => {
                              const val = Math.min(calc.gross, Math.max(0, Number(e.target.value) || 0));
                              setCart((prev) =>
                                prev.map((c, i) => (i === idx ? { ...c, discount: val } : c))
                              );
                            }}
                            className="w-20 px-2 py-1 text-right font-mono-num tabular-nums text-xs bg-white dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-[#1565C0]"
                          />
                        </label>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Cart-Wide Discount Bar (RBAC Protected) */}
        {cart.length > 0 && (
          <div className="shrink-0 px-5 sm:px-6 py-2.5 border-t border-[#E5EAF0] dark:border-slate-800 bg-white dark:bg-slate-900">
            {canDiscount ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[#102A43] dark:text-slate-200">
                  <Percent className="w-3.5 h-3.5 text-[#1565C0]" />
                  Cart Discount
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleApplyCartPercentDiscount(5)}
                    className="px-2.5 py-1.5 text-xs font-semibold bg-[#F4F7FB] dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-blue-950/60 border border-[#E5EAF0] dark:border-slate-700 text-[#102A43] dark:text-slate-200 rounded-md cursor-pointer"
                  >
                    5%
                  </button>
                  <button
                    type="button"
                    onClick={() => handleApplyCartPercentDiscount(10)}
                    className="px-2.5 py-1.5 text-xs font-semibold bg-[#F4F7FB] dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-blue-950/60 border border-[#E5EAF0] dark:border-slate-700 text-[#102A43] dark:text-slate-200 rounded-md cursor-pointer"
                  >
                    10%
                  </button>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={0}
                      max={cartCalculations.subtotal}
                      value={customCartDiscount}
                      onChange={(e) => setCustomCartDiscount(e.target.value)}
                      placeholder="KSh"
                      className="w-20 px-2.5 py-1.5 text-right font-mono-num text-xs bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-md text-[#102A43] dark:text-slate-100"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        applyCartDiscountAmount(Number(customCartDiscount) || 0);
                        setCustomCartDiscount('');
                      }}
                      className="px-3 py-1.5 text-xs font-semibold bg-[#1565C0] text-white rounded-md cursor-pointer"
                    >
                      Apply
                    </button>
                  </div>
                  {cartCalculations.discountTotal > 0 && (
                    <button
                      type="button"
                      onClick={() => applyCartDiscountAmount(0)}
                      className="text-xs font-semibold text-[#E5484D] hover:underline cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 text-xs text-[#64748B] dark:text-slate-400">
                <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>{managerNoun} or Admin role required to apply sale discounts.</span>
              </div>
            )}
          </div>
        )}

        {/* Totals & Prominent Checkout CTA (always pinned & fully visible) */}
        <div className="shrink-0 p-4 sm:p-5 bg-[#F4F7FB] dark:bg-slate-950 border-t border-[#E5EAF0] dark:border-slate-800 space-y-2.5">
          <div className="flex flex-col gap-1 text-xs sm:text-sm text-[#64748B] dark:text-slate-400">
            <div className="flex items-baseline justify-between gap-4">
              <span>Subtotal</span>
              <span className="font-mono-num tabular-nums font-semibold text-[#102A43] dark:text-slate-200 whitespace-nowrap shrink-0">
                {formatKES(cartCalculations.subtotal)}
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-4">
              <span>VAT ({settings.defaultVatRate}%)</span>
              <span className="font-mono-num tabular-nums whitespace-nowrap shrink-0">
                {formatKES(cartCalculations.vatTotal)}
              </span>
            </div>
            {cartCalculations.exemptTotal > 0 && (
              <div className="flex items-baseline justify-between gap-4">
                <span>Exempt</span>
                <span className="font-mono-num tabular-nums whitespace-nowrap shrink-0">
                  {formatKES(cartCalculations.exemptTotal)}
                </span>
              </div>
            )}
            {cartCalculations.discountTotal > 0 && (
              <div className="flex items-baseline justify-between gap-4 font-semibold text-[#16A36A] dark:text-emerald-400">
                <span>Discounts</span>
                <span className="font-mono-num tabular-nums whitespace-nowrap shrink-0">
                  -{formatKES(cartCalculations.discountTotal)}
                </span>
              </div>
            )}
          </div>

          <div className="px-4 py-3 rounded-xl bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 flex flex-wrap justify-between items-baseline gap-x-4 gap-y-1">
            <span className="font-display text-base sm:text-lg font-extrabold tracking-tight text-[#102A43] dark:text-slate-100 shrink-0">
              Total Payable
            </span>
            <span className="font-mono-num tabular-nums text-xl sm:text-2xl font-extrabold text-[#1565C0] dark:text-blue-400 whitespace-nowrap">
              {formatKES(cartCalculations.grandTotal)}
            </span>
          </div>

          <button
            type="button"
            disabled={cart.length === 0}
            onClick={() => void openCheckoutModal()}
            title="Proceed to Payment (Ctrl+Enter)"
            className="group w-full py-3.5 px-4 bg-[#1565C0] hover:bg-[#104E96] disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 text-white text-sm sm:text-base font-display font-bold rounded-xl transition-colors cursor-pointer flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 leading-snug text-center whitespace-normal"
          >
            <span>Proceed to Payment</span>
            <span className="font-mono-num tabular-nums whitespace-nowrap">
              ({formatKES(cartCalculations.grandTotal)})
            </span>
            <kbd className="hidden group-hover:inline-block group-focus-visible:inline-block px-1.5 py-0.5 text-[11px] font-mono-num font-bold bg-white/20 text-white rounded border border-white/25 whitespace-nowrap">
              Ctrl+↵
            </kbd>
          </button>
        </div>
      </div>

      {/* RIGHT COLUMN (PC xl:col-span-5): QUICK SEARCH & MULTI-PRODUCT CATALOGUE */}
      <div className="order-1 xl:order-2 xl:col-span-5 space-y-4">

        {/* Prominent Search, Barcode & Rx Toolbar */}
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 space-y-3 shadow-xs">
          <div className="flex flex-col gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#1565C0] dark:text-blue-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder={
                  isPharmacy
                    ? 'Scan barcode or search medicine… (Ctrl+/)'
                    : `Scan barcode or search ${activeIndustry.itemNoun.toLowerCase()}… (Ctrl+/)`
                }
                className="w-full pl-10 pr-20 py-2.5 text-sm bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-slate-100 placeholder:text-[#64748B] focus:outline-none focus:ring-2 focus:ring-[#1565C0] focus:bg-white dark:focus:bg-slate-900 transition-colors"
              />
              <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="p-1.5 text-[#64748B] hover:text-[#102A43] dark:hover:text-white cursor-pointer"
                    aria-label="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setPosScannerOpen(true)}
                  title="Scan barcode with camera"
                  aria-label="Scan barcode with camera"
                  className="inline-flex items-center gap-1 px-2 py-1 bg-[#EFF6FF] hover:bg-blue-100 dark:bg-blue-950/70 dark:hover:bg-blue-900/70 text-[#1565C0] dark:text-blue-300 border border-blue-200 dark:border-blue-800 rounded-lg text-[11px] font-bold cursor-pointer"
                >
                  <Barcode className="w-4 h-4" />
                  <span className="hidden sm:inline">Scan</span>
                </button>
              </div>
            </div>

            {isPharmacy && verifiedPrescriptions.length > 0 && (
              <select
                value={linkedRxId}
                onChange={(e) => handlePullRxIntoCart(e.target.value)}
                className="w-full px-3 py-2 text-xs font-semibold bg-[#EFF6FF] dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-[#1565C0] dark:text-blue-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1565C0] cursor-pointer"
              >
                <option value="">Dispense Verified Rx ({verifiedPrescriptions.length})</option>
                {verifiedPrescriptions.map((rx) => (
                  <option key={rx.id} value={rx.id}>
                    {rx.rxNumber} — {rx.patientName}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Category Filters */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  categoryFilter === cat
                    ? 'bg-[#1565C0] text-white'
                    : 'bg-[#F4F7FB] dark:bg-slate-800 text-[#64748B] dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-700 hover:text-[#102A43] dark:hover:text-white'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          {/* Mobile Quick Jump to Cart Pill */}
          {cart.length > 0 && (
            <button
              type="button"
              onClick={() => {
                document
                  .getElementById('pos-active-cart-card')
                  ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
              className="xl:hidden w-full py-2.5 px-4 rounded-xl bg-[#1565C0] text-white text-sm font-bold flex items-center justify-between gap-2 cursor-pointer"
            >
              <span>
                View Cart ({cart.length} {cart.length === 1 ? 'item' : 'items'})
              </span>
              <span className="font-mono-num tabular-nums">{formatKES(cartCalculations.grandTotal)}</span>
            </button>
          )}
        </div>

        {/* Parked Carts Strip */}
        {heldCarts.length > 0 && (
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-xl p-3 flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-[#102A43] dark:text-slate-300 mr-1">
              Parked:
            </span>
            {heldCarts.map((held) => (
              <button
                key={held.id}
                type="button"
                onClick={() => handleResumeHeldCart(held)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-[#EFF6FF] dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 border border-blue-200 dark:border-blue-800 text-[#1565C0] dark:text-blue-300 text-xs font-medium rounded-lg transition-colors cursor-pointer"
              >
                <PauseCircle className="w-3.5 h-3.5" />
                {held.label}
              </button>
            ))}
          </div>
        )}

        {/* Scannable 2-Column Product Catalogue */}
        {isLoading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <div
                key={n}
                className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 h-56 animate-pulse"
              />
            ))}
          </div>
        ) : filteredProducts.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-10 text-center">
            <ShoppingBag className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
            <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
              No Matching {activeIndustry.itemNounPlural}
            </h3>
            <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1">
              Adjust your search term or category filter.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 xl:max-h-[calc(100vh-17.5rem)] xl:overflow-y-auto xl:pr-1">
            {filteredProducts.map((product) => {
              const fefo = getFefoBatches(product.id, branchBatches);
              const totalStock = roundQty(fefo.reduce((s, b) => s + b.qtyRemaining, 0));
              const nextBatch = fefo[0];
              const expiryDays = nextBatch ? daysUntilExpiry(nextBatch.expiryDate) : 0;
              const inCartQty = cartQtyByProduct.get(product.id) || 0;
              const hasAnyProductBatches = branchBatches.some(
                (b) => b.productId === product.id && b.qtyRemaining > 0
              );
              const displayPrice = nextBatch?.sellingPrice || product.defaultSellingPrice;

              return (
                <div
                  key={product.id}
                  className={`bg-white dark:bg-slate-900 border rounded-2xl p-3 flex flex-col justify-between gap-2.5 transition-colors min-w-0 shadow-xs ${
                    inCartQty > 0
                      ? 'border-[#1565C0] ring-1 ring-[#1565C0]/20'
                      : 'border-[#E5EAF0] dark:border-slate-800 hover:border-[#1565C0]/60 dark:hover:border-blue-500'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onInspectProduct(product)}
                    className="text-left w-full min-w-0 cursor-pointer group flex items-start gap-2.5"
                    title={`Inspect ${activeIndustry.itemNoun.toLowerCase()} details or add stock`}
                  >
                    <ProductImage
                      product={product}
                      objectFit="contain"
                      className="w-14 h-14 rounded-xl border border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 p-1 shrink-0"
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <h3 className="font-display text-sm font-bold text-[#102A43] dark:text-slate-100 group-hover:text-[#1565C0] dark:group-hover:text-blue-400 leading-snug line-clamp-2">
                        {product.brandName}
                      </h3>
                      <p className="text-[11px] text-[#64748B] dark:text-slate-400 truncate">
                        {product.genericName}
                        {product.strength ? ` · ${product.strength}` : ''}
                      </p>
                      <div className="flex items-center gap-1.5 text-[11px]">
                        <span className="font-mono-num font-bold text-[#1565C0] dark:text-blue-400">
                          {formatKES(displayPrice)}
                        </span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        {totalStock > 0 && nextBatch ? (
                          <span
                            className={`font-semibold tabular-nums ${
                              totalStock <= product.reorderLevel
                                ? 'text-[#D97706] dark:text-amber-400'
                                : expiryDays <= 60
                                ? 'text-[#D97706] dark:text-amber-400'
                                : 'text-[#16A36A] dark:text-emerald-400'
                            }`}
                          >
                            {totalStock} left
                          </span>
                        ) : (
                          <span className="font-bold text-[#E5484D] dark:text-red-400">
                            {hasAnyProductBatches ? 'Blocked' : 'Out'}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>

                  <div className="flex items-center gap-1.5 pt-2 border-t border-[#E5EAF0] dark:border-slate-800">
                    {hasAnyProductBatches && (
                      <button
                        type="button"
                        onClick={() => setBatchPickerProduct(product)}
                        title="Select specific batch"
                        className="p-2 text-[#102A43] dark:text-slate-200 hover:bg-[#EFF6FF] dark:hover:bg-blue-950/60 border border-[#E5EAF0] dark:border-slate-700 rounded-lg transition-colors cursor-pointer shrink-0"
                      >
                        <Layers className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={totalStock === 0}
                      onClick={() => addProductBatchToCart(product)}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-[#1565C0] hover:bg-[#104E96] disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 text-white text-xs font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {inCartQty > 0 ? `Add More (${inCartQty})` : 'Add to Cart'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Clear Cart Confirmation Modal */}
      {confirmClearOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl w-full max-w-sm p-6 space-y-4 shadow-xl">
            <h3 className="font-display text-base font-bold text-[#102A43] dark:text-white">
              Clear Active Cart?
            </h3>
            <p className="text-xs text-[#64748B] dark:text-slate-400 leading-relaxed">
              This will remove all {cart.length} items ({totalUnitsInCart} units) from the current sale. Use
              &ldquo;Park&rdquo; instead if you want to resume this customer later.
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setConfirmClearOpen(false)}
                className="px-4 py-2 text-xs font-semibold text-[#102A43] dark:text-slate-200 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Keep Cart
              </button>
              <button
                type="button"
                onClick={() => {
                  setCart([]);
                  setLinkedRxId('');
                  setConfirmClearOpen(false);
                }}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#E5484D] hover:bg-red-700 rounded-lg cursor-pointer"
              >
                Clear Cart
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Inline Quick Add Customer Modal */}
      {quickCustomerOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateQuickCustomer}
            className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-xl"
          >
            <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-[#102A43] dark:text-white">
                Quick Add Customer
              </h3>
              <button
                type="button"
                onClick={() => setQuickCustomerOpen(false)}
                className="p-1.5 text-[#64748B] hover:text-[#102A43] dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={custName}
                  onChange={(e) => setCustName(e.target.value)}
                  placeholder="e.g. Grace Wanjiku"
                  className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                    Phone Number *
                  </label>
                  <input
                    type="tel"
                    required
                    value={custPhone}
                    onChange={(e) => setCustPhone(e.target.value)}
                    placeholder="0712 345 678"
                    className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg font-mono-num text-[#102A43] dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                    Gender *
                  </label>
                  <select
                    value={custGender}
                    onChange={(e) => setCustGender(e.target.value as 'Female' | 'Male' | 'Other')}
                    className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100"
                  >
                    <option value="Female">Female</option>
                    <option value="Male">Male</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
              </div>
              {isPharmacy && (
                <>
                  <div>
                    <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                      Known Drug Allergies (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={custAllergies}
                      onChange={(e) => setCustAllergies(e.target.value)}
                      placeholder="e.g. Penicillin, Sulfa"
                      className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                        Insurance / SHA Provider
                      </label>
                      <input
                        type="text"
                        value={custInsuranceProvider}
                        onChange={(e) => setCustInsuranceProvider(e.target.value)}
                        placeholder="SHA / Jubilee / AAR"
                        className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-[#102A43] dark:text-slate-200 mb-1">
                        Member / Policy #
                      </label>
                      <input
                        type="text"
                        value={custInsuranceNo}
                        onChange={(e) => setCustInsuranceNo(e.target.value)}
                        placeholder="Optional"
                        className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg font-mono-num text-[#102A43] dark:text-slate-100"
                      />
                    </div>
                  </div>
                </>
              )}
            </div>
            <div className="px-6 py-4 bg-[#F4F7FB] dark:bg-slate-950 border-t border-[#E5EAF0] dark:border-slate-800 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setQuickCustomerOpen(false)}
                className="px-4 py-2 text-xs font-semibold text-[#102A43] dark:text-slate-300 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingCustomer}
                className="px-5 py-2 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-60 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                {savingCustomer ? 'Saving…' : 'Save & Select'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* FEFO Batch Management & Selection Modal */}
      {batchPickerProduct && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl w-full max-w-lg overflow-hidden shadow-xl">
            <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-3 min-w-0">
                <ProductImage
                  product={batchPickerProduct}
                  objectFit="contain"
                  className="w-10 h-10 rounded-lg border border-[#E5EAF0] dark:border-slate-700 p-0.5 shrink-0"
                />
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100 truncate">
                    FEFO Batch Selection — {batchPickerProduct.brandName}
                  </h3>
                  <p className="text-xs text-[#64748B] dark:text-slate-400 truncate">
                    {batchPickerProduct.genericName}
                    {batchPickerProduct.strength ? ` · ${batchPickerProduct.strength}` : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setBatchPickerProduct(null)}
                className="p-1.5 text-[#64748B] hover:text-[#102A43] dark:hover:text-white rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3 max-h-[70vh] overflow-y-auto">
              {batchModalLists.sellable.length === 0 && (
                <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-xs text-red-800 dark:text-red-300 flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  No sellable non-expired batches available for {isPharmacy ? 'dispensing' : 'sale'}.
                </div>
              )}

              {batchModalLists.sellable.map((b, idx) => {
                const daysLeft = daysUntilExpiry(b.expiryDate);
                return (
                  <div
                    key={b.id}
                    className="p-3.5 border border-[#E5EAF0] dark:border-slate-700 rounded-xl space-y-2.5 bg-[#F4F7FB]/60 dark:bg-slate-950/60"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-bold text-[#102A43] dark:text-slate-100 font-mono-num">
                          Batch {b.batchNumber}{' '}
                          {idx === 0 && (
                            <span className="text-[#1565C0] dark:text-blue-400 font-sans font-bold">
                              · #1 FEFO Priority
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#64748B] dark:text-slate-400 mt-0.5 font-mono-num">
                          Exp {b.expiryDate} ({daysLeft}d left) · {b.qtyRemaining} available · Cost{' '}
                          {formatKES(b.costPrice)}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-mono-num tabular-nums text-xs font-extrabold text-[#1565C0] dark:text-blue-400">
                          {formatKES(b.sellingPrice)}
                        </div>
                        <div className="font-mono-num tabular-nums text-[10px] text-[#16A36A] dark:text-emerald-400">
                          +{formatKES(b.sellingPrice - b.costPrice)}/unit
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {[
                        { label: '+¼', val: 0.25 },
                        { label: '+½', val: 0.5 },
                        { label: '+¾', val: 0.75 },
                      ]
                        .filter((f) => b.qtyRemaining >= f.val - 0.0001)
                        .map((f) => (
                          <button
                            key={f.label}
                            type="button"
                            onClick={() => {
                              addProductBatchToCart(batchPickerProduct, b, f.val);
                              setBatchPickerProduct(null);
                            }}
                            className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 hover:border-[#1565C0] text-[#102A43] dark:text-slate-200 text-[11px] font-semibold rounded-lg cursor-pointer"
                            title={`Add ${f.val} unit`}
                          >
                            {f.label}
                          </button>
                        ))}
                      <button
                        type="button"
                        onClick={() => {
                          addProductBatchToCart(batchPickerProduct, b, 1);
                          setBatchPickerProduct(null);
                        }}
                        className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 hover:border-[#1565C0] text-[#102A43] dark:text-slate-200 text-[11px] font-semibold rounded-lg cursor-pointer"
                      >
                        +1 Unit
                      </button>
                      {b.qtyRemaining >= 5 && (
                        <button
                          type="button"
                          onClick={() => {
                            addProductBatchToCart(batchPickerProduct, b, 5);
                            setBatchPickerProduct(null);
                          }}
                          className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 hover:border-[#1565C0] text-[#102A43] dark:text-slate-200 text-[11px] font-semibold rounded-lg cursor-pointer"
                        >
                          +5 Pack
                        </button>
                      )}
                      {b.qtyRemaining >= 10 && (
                        <button
                          type="button"
                          onClick={() => {
                            addProductBatchToCart(batchPickerProduct, b, 10);
                            setBatchPickerProduct(null);
                          }}
                          className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 hover:border-[#1565C0] text-[#102A43] dark:text-slate-200 text-[11px] font-semibold rounded-lg cursor-pointer"
                        >
                          +10 Bulk
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          addProductBatchToCart(batchPickerProduct, b, b.qtyRemaining);
                          setBatchPickerProduct(null);
                        }}
                        className="ml-auto px-3 py-1.5 bg-[#1565C0] hover:bg-[#104E96] text-white text-[11px] font-semibold rounded-lg cursor-pointer whitespace-nowrap"
                      >
                        Sell Whole Batch ({b.qtyRemaining})
                      </button>
                    </div>
                  </div>
                );
              })}

              {batchModalLists.blocked.length > 0 && (
                <div className="pt-2 space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#E5484D]">
                    Blocked Batches (Cannot Be Sold)
                  </div>
                  {batchModalLists.blocked.map((b) => {
                    const isExpired = b.status === 'expired' || daysUntilExpiry(b.expiryDate) <= 0;
                    return (
                      <div
                        key={b.id}
                        className="p-3 border border-red-200 dark:border-red-900/60 rounded-xl bg-red-50/50 dark:bg-red-950/30 opacity-85 flex items-center justify-between gap-2 text-xs"
                      >
                        <div>
                          <div className="font-mono-num font-bold text-[#102A43] dark:text-slate-200">
                            Batch {b.batchNumber} ·{' '}
                            <span className="text-[#E5484D]">
                              {isExpired ? 'Expired — Blocked' : 'Quarantined — Blocked'}
                            </span>
                          </div>
                          <div className="text-[11px] text-[#64748B] dark:text-slate-400 font-mono-num">
                            Exp {b.expiryDate} · {b.qtyRemaining} units · Cost {formatKES(b.costPrice)} · Sell{' '}
                            {formatKES(b.sellingPrice)}
                          </div>
                        </div>
                        <span className="px-2 py-1 text-[10px] font-bold text-[#E5484D] bg-white dark:bg-slate-900 border border-red-200 dark:border-red-800 rounded-md shrink-0">
                          Blocked
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* PAYMENT CHECKOUT MODAL */}
      {checkoutOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl w-full max-w-lg overflow-hidden shadow-xl">
            <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-extrabold text-[#102A43] dark:text-slate-100">
                  Settle Payment (KES)
                </h3>
                <p className="text-xs text-[#64748B] dark:text-slate-400 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 mt-0.5">
                  <span>Total Payable:</span>
                  <span className="font-mono-num tabular-nums font-extrabold text-[#1565C0] dark:text-blue-400 whitespace-nowrap">
                    {formatKES(netPayableAfterLoyalty)}
                  </span>
                  {loyaltyDiscountKes > 0 && (
                    <span className="text-[#16A36A] font-semibold whitespace-nowrap">
                      (After -{formatKES(loyaltyDiscountKes)} loyalty)
                    </span>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCheckoutOpen(false)}
                className="p-1.5 text-[#64748B] hover:text-[#102A43] dark:hover:text-white rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
              {/* Customer Loyalty Points Earn & Redeem Panel (Professional Plan) */}
              {selectedPatient && canUseLoyalty && settings.loyaltyEnabled !== false && (
                <div className="p-3.5 rounded-xl bg-[#EFF6FF] dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-bold text-[#102A43] dark:text-slate-100">
                        {selectedPatient.fullName} · {selectedPatient.loyaltyTier || 'Bronze'} Loyalty
                      </div>
                      <div className="text-[11px] text-[#64748B] dark:text-slate-400 font-mono-num">
                        Balance: {availableLoyaltyPoints} pts · Earns +{loyaltyPointsEarned} pts on this sale
                      </div>
                    </div>
                    {maxRedeemablePoints > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          handleChangeRedeemPoints(
                            effectiveRedeemPoints > 0 ? 0 : maxRedeemablePoints
                          )
                        }
                        className="px-2.5 py-1 rounded-lg bg-[#1565C0] text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                      >
                        {effectiveRedeemPoints > 0 ? 'Clear Redeem' : `Redeem Max (${maxRedeemablePoints})`}
                      </button>
                    )}
                  </div>
                  {availableLoyaltyPoints > 0 && (
                    <div className="flex items-center justify-between gap-3 pt-1">
                      <label className="text-[11px] font-semibold text-[#102A43] dark:text-slate-200">
                        Redeem Points (1 pt = {formatKES(redeemRateKes)}):
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={maxRedeemablePoints}
                        value={effectiveRedeemPoints}
                        onChange={(e) => handleChangeRedeemPoints(Number(e.target.value) || 0)}
                        className="w-24 px-2.5 py-1 text-right font-mono-num bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded-lg text-[#102A43] dark:text-slate-100"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Quick Single-Method Presets */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {(
                  [
                    { id: 'cash', label: 'Cash', shortcut: 'Ctrl+Shift+1', icon: Wallet },
                    { id: 'mpesa', label: 'M-Pesa', shortcut: 'Ctrl+Shift+2', icon: Smartphone },
                    { id: 'card', label: 'Card', shortcut: 'Ctrl+Shift+3', icon: CreditCard },
                    { id: 'insurance', label: isPharmacy ? 'SHA / Ins' : 'Account', shortcut: 'Ctrl+Shift+4', icon: Building2 },
                    { id: 'credit', label: 'Credit', shortcut: 'Ctrl+Shift+5', icon: HandCoins },
                  ] as const
                ).map(({ id, label, shortcut, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => resetCheckoutPaymentState(netPayableAfterLoyalty, id)}
                    title={`${label} (${shortcut})`}
                    className={`group p-2.5 border rounded-xl flex flex-col items-center gap-1 text-xs font-semibold transition-colors cursor-pointer ${
                      payments.length === 1 && payments[0].method === id
                        ? 'bg-[#EFF6FF] dark:bg-blue-950/60 border-[#1565C0] text-[#1565C0] dark:text-blue-300'
                        : 'border-[#E5EAF0] dark:border-slate-700 text-[#64748B] dark:text-slate-300 hover:bg-[#F4F7FB] dark:hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{label}</span>
                    <kbd className="hidden group-hover:inline-block group-focus-visible:inline-block px-1 py-0.2 text-[9px] font-mono-num bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 rounded border border-slate-200 dark:border-slate-700 whitespace-nowrap">
                      {shortcut}
                    </kbd>
                  </button>
                ))}
              </div>

              {/* Payment Split Lines */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#102A43] dark:text-slate-200">
                    Payment Breakdown
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setPayments((prev) => [
                        ...prev,
                        { method: 'mpesa', amount: Math.max(0, remainingDue), reference: '' },
                      ])
                    }
                    className="text-xs font-semibold text-[#1565C0] dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    + Add Split Payment
                  </button>
                </div>

                {payments.map((pay, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-12 gap-2 items-center bg-[#F4F7FB] dark:bg-slate-800/80 border border-[#E5EAF0] dark:border-slate-700 rounded-xl p-2.5"
                  >
                    <select
                      value={pay.method}
                      onChange={(e) => {
                        const nextMethod = e.target.value as PaymentMethod;
                        setPayments((prev) =>
                          prev.map((p, i) => (i === idx ? { ...p, method: nextMethod, reference: '' } : p))
                        );
                        if (nextMethod === 'mpesa') setStkStatus('idle');
                        if (nextMethod === 'card') setCardGatewayStatus('idle');
                      }}
                      className="col-span-4 px-2 py-2 text-xs bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-[#1565C0]"
                    >
                      <option value="cash">Cash</option>
                      <option value="mpesa">M-Pesa</option>
                      <option value="card">Card</option>
                      <option value="insurance">{isPharmacy ? 'Insurance / SHA' : 'Account'}</option>
                      <option value="credit">Credit (Lipa Pole Pole)</option>
                    </select>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={pay.amount || ''}
                      onChange={(e) =>
                        setPayments((prev) =>
                          prev.map((p, i) =>
                            i === idx ? { ...p, amount: Number(e.target.value) || 0 } : p
                          )
                        )
                      }
                      placeholder="Amount"
                      className="col-span-3 px-2.5 py-2 text-xs font-mono-num tabular-nums text-right bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-[#1565C0]"
                    />
                    <input
                      type="text"
                      value={pay.reference || ''}
                      onChange={(e) =>
                        setPayments((prev) =>
                          prev.map((p, i) => (i === idx ? { ...p, reference: e.target.value } : p))
                        )
                      }
                      placeholder={
                        pay.method === 'mpesa'
                          ? 'M-Pesa Code *'
                          : pay.method === 'card'
                          ? 'PDQ Auth # *'
                          : pay.method === 'insurance'
                          ? 'Claim / Auth # *'
                          : pay.method === 'credit'
                          ? 'Due date / note (opt)'
                          : 'Note (opt)'
                      }
                      className="col-span-4 px-2.5 py-2 text-xs bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-[#1565C0]"
                    />
                    {payments.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setPayments((prev) => prev.filter((_, i) => i !== idx))}
                        className="col-span-1 flex justify-center text-slate-400 hover:text-[#E5484D] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {/* CASH TENDER + DENOMINATIONS + LIVE CHANGE */}
              {cashPortion > 0 && (
                <div className="bg-[#EFF6FF] dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <label className="block text-xs font-bold text-[#102A43] dark:text-blue-200">
                        Amount Received (KSh)
                      </label>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={cashTendered}
                        onChange={(e) => setCashTendered(e.target.value)}
                        className="mt-1 w-40 px-3 py-2 text-sm font-mono-num tabular-nums font-bold bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded-lg text-[#102A43] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1565C0]"
                      />
                    </div>
                    <div className="text-right">
                      <div className="text-xs font-semibold text-[#1565C0] dark:text-blue-300">
                        {cashInsufficient ? 'Shortfall' : 'Change Due'}
                      </div>
                      <div
                        className={`font-mono-num tabular-nums text-xl font-extrabold ${
                          cashInsufficient ? 'text-[#E5484D]' : 'text-[#16A36A] dark:text-emerald-400'
                        }`}
                      >
                        {cashInsufficient
                          ? formatKES(cashPortion - numericCashTendered)
                          : formatKES(cashChange)}
                      </div>
                    </div>
                  </div>

                  {/* Kenyan Shilling Quick Cash Note Presets */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCashTendered(String(cashPortion))}
                      className="px-2.5 py-1 text-[11px] font-semibold bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-700 hover:border-[#1565C0] text-[#1565C0] dark:text-blue-300 rounded-lg cursor-pointer"
                    >
                      Exact ({formatKES(cashPortion)})
                    </button>
                    {[500, 1000, 2000, 5000].map((note) => (
                      <button
                        key={note}
                        type="button"
                        onClick={() => setCashTendered(String(note))}
                        className="px-2.5 py-1 text-[11px] font-mono-num font-semibold bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-700 hover:border-[#1565C0] text-[#102A43] dark:text-slate-200 rounded-lg cursor-pointer"
                      >
                        {note.toLocaleString('en-KE')}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* M-PESA STK PUSH & LIVE VERIFICATION */}
              {mpesaPortion > 0 && (
                <div className="bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-xl p-4 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-emerald-900 dark:text-emerald-300 flex items-center gap-1.5">
                      <Smartphone className="w-3.5 h-3.5" />
                      M-Pesa Settlement ({formatKES(mpesaPortion)})
                    </span>
                    <div className="flex items-center gap-2">
                      {mpesaConfig?.shortCode && (
                        <span className="font-mono-num text-[11px] text-emerald-700 dark:text-emerald-400">
                          {mpesaConfig.transactionType === 'CustomerBuyGoodsOnline' && mpesaConfig.tillNumber
                            ? `Till ${mpesaConfig.tillNumber}`
                            : mpesaConfig.shortCode}
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={isOffline}
                        onClick={handleToggleQuickStk}
                        className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer disabled:opacity-50 ${
                          stkActive
                            ? 'bg-[#16A36A] text-white'
                            : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {stkActive ? 'STK On' : 'STK Off'}
                      </button>
                    </div>
                  </div>

                  {!stkActive ? (
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[#64748B] dark:text-slate-400">
                      <span>STK Push off — enter verified M-Pesa receipt code above.</span>
                      <button
                        type="button"
                        onClick={() => {
                          setCheckoutOpen(false);
                          onOpenSettings();
                        }}
                        className="font-semibold text-[#1565C0] dark:text-blue-400 hover:underline cursor-pointer shrink-0"
                      >
                        Daraja Settings
                      </button>
                    </div>
                  ) : !hasDarajaCreds ? (
                    <div className="flex items-center justify-between gap-2 text-[11px] text-amber-800 dark:text-amber-300">
                      <span>Daraja credentials not yet added. Enter manual M-Pesa code above or configure Daraja.</span>
                      <button
                        type="button"
                        onClick={() => {
                          setCheckoutOpen(false);
                          onOpenSettings();
                        }}
                        className="font-semibold text-[#1565C0] dark:text-blue-400 hover:underline cursor-pointer shrink-0"
                      >
                        Add Credentials
                      </button>
                    </div>
                  ) : (
                      <div className="flex gap-2">
                        <input
                          type="tel"
                          disabled={isOffline}
                          value={mpesaPhone}
                          onChange={(e) => setMpesaPhone(e.target.value)}
                          placeholder="0712 345 678"
                          className="flex-1 px-2.5 py-2 bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 rounded-lg text-[#102A43] dark:text-slate-100 font-mono-num disabled:opacity-50"
                        />
                        <button
                          type="button"
                          disabled={stkSending || isOffline}
                          onClick={handleSendPosMpesaStk}
                          className="px-3.5 py-2 bg-[#16A36A] hover:bg-[#15803D] disabled:bg-slate-300 dark:disabled:bg-slate-800 disabled:text-slate-500 text-white font-semibold rounded-lg cursor-pointer whitespace-nowrap"
                        >
                          {isOffline ? 'Offline' : stkSending ? 'Sending…' : 'Send STK Push'}
                        </button>
                      </div>
                  )}

                  {stkFeedback && (
                    <div
                      className={`p-2.5 rounded-lg border space-y-2 ${
                        stkStatus === 'confirmed'
                          ? 'bg-emerald-100/70 dark:bg-emerald-950/60 border-emerald-300 text-emerald-900 dark:text-emerald-200'
                          : stkStatus === 'failed'
                          ? 'bg-red-50 dark:bg-red-950/60 border-red-200 text-red-800 dark:text-red-200'
                          : 'bg-white/90 dark:bg-slate-900/90 border-emerald-200 text-[#102A43] dark:text-slate-200'
                      }`}
                    >
                      <div className="text-[11px] font-medium">
                        {stkFeedback.simulated && (
                          <span className="inline-block mr-1.5 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider rounded bg-indigo-100 dark:bg-indigo-900/80 text-indigo-800 dark:text-indigo-200">
                            Sandbox
                          </span>
                        )}
                        {stkFeedback.message}
                        {stkStatus === 'pending' && stkFeedback.checkoutId && (
                          <span className="ml-1.5 text-emerald-700 dark:text-emerald-400 font-normal">
                            (Auto-checking every 4s)
                          </span>
                        )}
                      </div>
                      {(stkFeedback.checkoutId || stkStatus === 'failed') && stkStatus !== 'confirmed' && (
                        <div className="flex flex-wrap items-center gap-2">
                          {stkFeedback.checkoutId ? (
                            <button
                              type="button"
                              disabled={stkVerifying}
                              onClick={handleVerifyMpesaStkStatus}
                              className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#1565C0] hover:bg-[#104E96] text-white text-[11px] font-semibold rounded-md cursor-pointer"
                            >
                              <RefreshCw className={`w-3 h-3 ${stkVerifying ? 'animate-spin' : ''}`} />
                              {stkVerifying ? 'Checking…' : 'Check Now'}
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={stkSending || isOffline || !stkActive || !hasDarajaCreds}
                              onClick={handleSendPosMpesaStk}
                              className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#16A36A] hover:bg-[#15803D] disabled:opacity-50 text-white text-[11px] font-semibold rounded-md cursor-pointer"
                            >
                              <RefreshCw className={`w-3 h-3 ${stkSending ? 'animate-spin' : ''}`} />
                              {stkSending ? 'Retrying…' : 'Retry STK Push'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setStkStatus('idle');
                              setStkFeedback(null);
                            }}
                            className="text-[11px] font-semibold text-[#64748B] hover:text-[#102A43] dark:hover:text-white underline cursor-pointer"
                          >
                            Reset / Use Manual Code
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Sandbox STK Push & Customer Handset PIN Simulator (hidden in live production mode) */}
                  {(mpesaConfig?.darajaEnv !== 'production' || !hasDarajaCreds) && (
                    <MpesaSandboxSimulator
                      amount={mpesaPortion}
                      businessName={settings.pharmacyName}
                      accountReference={selectedPatient ? selectedPatient.fullName.slice(0, 12) : 'POS-SALE'}
                      phone={mpesaPhone}
                      onPhoneChange={setMpesaPhone}
                      mpesaConfig={mpesaConfig}
                      hasDarajaCreds={hasDarajaCreds}
                      isOffline={isOffline}
                      activeCheckoutId={stkFeedback?.checkoutId}
                      stkStatus={stkStatus}
                      autoCompleteOnConfirm={simAutoComplete}
                      onAutoCompleteChange={setSimAutoComplete}
                      onPromptDispatched={({ checkoutId, message, simulated, phone }) => {
                        setMpesaPhone(phone);
                        setStkStatus('pending');
                        setStkFeedback({ checkoutId, message, simulated });
                      }}
                      onSimulationOutcome={({
                        checkoutId,
                        status,
                        receiptCode,
                        payerName,
                        message,
                        autoComplete,
                      }) => {
                        const resolvedPayer =
                          payerName?.trim() || matchCustomerNameByPhone(mpesaPhone);
                        setStkStatus(status);
                        setStkFeedback({
                          checkoutId,
                          message,
                          simulated: true,
                          payerName: resolvedPayer || undefined,
                        });
                        if (status === 'confirmed' && receiptCode) {
                          if (resolvedPayer) setDetectedMpesaPayerName(resolvedPayer);
                          setPayments((prev) =>
                            prev.map((p) =>
                              p.method === 'mpesa'
                                ? {
                                    ...p,
                                    reference: receiptCode,
                                    ...(resolvedPayer ? { payerName: resolvedPayer } : {}),
                                  }
                                : p
                            )
                          );
                          onNotify(
                            `Sandbox M-Pesa confirmed (${receiptCode}${resolvedPayer ? ` · ${resolvedPayer}` : ''})!`,
                            'success'
                          );
                          if (autoComplete && autoSettledCheckoutIdRef.current !== checkoutId) {
                            autoSettledCheckoutIdRef.current = checkoutId;
                            window.setTimeout(() => {
                              void handleCompleteSaleRef.current?.({
                                mpesaRef: receiptCode,
                                mpesaPayerName: resolvedPayer || undefined,
                                stkConfirmed: true,
                              });
                            }, 550);
                          }
                        } else {
                          onNotify(message, 'error');
                        }
                      }}
                      onVerifyStatus={handleVerifyMpesaStkStatus}
                      onNotify={onNotify}
                    />
                  )}

                  {/* Live M-Pesa C2B Paybill / Till Auto-Detection & Match Feed */}
                  <MpesaC2bFeedPanel
                    expectedAmount={mpesaPortion}
                    mpesaConfig={mpesaConfig}
                    hasDarajaCreds={hasDarajaCreds}
                    isOffline={isOffline}
                    selectedTransId={matchedC2bTransId}
                    onApplyPayment={(payment) => {
                      const resolvedName =
                        payment.payerName?.trim() ||
                        matchCustomerNameByPhone(payment.msisdn || '');
                      setMatchedC2bTransId(payment.transId);
                      if (resolvedName) setDetectedMpesaPayerName(resolvedName);
                      if (payment.msisdn) setMpesaPhone(payment.msisdn);
                      setPayments((prev) =>
                        prev.map((p) =>
                          p.method === 'mpesa'
                            ? {
                                ...p,
                                reference: payment.transId,
                                ...(resolvedName ? { payerName: resolvedName } : {}),
                              }
                            : p
                        )
                      );
                      setStkStatus('confirmed');
                      setStkFeedback({
                        checkoutId: payment.transId,
                        simulated: payment.simulated,
                        payerName: resolvedName || undefined,
                        message: `Matched ${payment.transId}${resolvedName ? ` from ${resolvedName}` : ''} (${formatKES(payment.amount)}). Ready to complete sale!`,
                      });
                      onNotify(
                        `Matched ${payment.transId}${resolvedName ? ` · ${resolvedName}` : ''}!`,
                        'success'
                      );
                    }}
                    onNotify={onNotify}
                  />
                </div>
              )}

              {/* CARD CHECKOUT ASSISTANT (Paystack API or PDQ Auth Code) */}
              {cardPortion > 0 && (
                <div className="bg-slate-50 dark:bg-slate-800/60 border border-[#E5EAF0] dark:border-slate-700 rounded-xl p-4 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[#102A43] dark:text-slate-100 flex items-center gap-1.5">
                      <CreditCard className="w-3.5 h-3.5 text-[#1565C0]" />
                      Card Settlement ({formatKES(cardPortion)})
                    </span>
                    {paystackConfigured && !isOffline && (
                      <button
                        type="button"
                        disabled={cardGatewayBusy}
                        onClick={handleInitPaystackCard}
                        className="px-3 py-1 bg-[#1565C0] hover:bg-[#104E96] text-white text-[11px] font-semibold rounded-lg cursor-pointer"
                      >
                        {cardGatewayBusy ? 'Starting…' : 'Paystack Card Link'}
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                    Enter your PDQ terminal approval code above{paystackConfigured ? ', or generate & verify a Paystack card link' : ''}.
                  </p>
                  {cardGatewayMsg && (
                    <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 space-y-2">
                      <div className="text-[11px] text-[#102A43] dark:text-slate-200">{cardGatewayMsg}</div>
                      <div className="flex flex-wrap items-center gap-2">
                        {cardAuthUrl && cardGatewayStatus === 'pending' && (
                          <a
                            href={cardAuthUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#1565C0] text-white text-[11px] font-semibold rounded-md"
                          >
                            Open Card Checkout
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                        {cardPayRef && cardGatewayStatus !== 'verified' && (
                          <button
                            type="button"
                            disabled={cardGatewayBusy}
                            onClick={handleVerifyPaystackCard}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#16A36A] text-white text-[11px] font-semibold rounded-md cursor-pointer"
                          >
                            Verify Card Payment
                          </button>
                        )}
                        {cardGatewayStatus !== 'idle' && cardGatewayStatus !== 'verified' && (
                          <button
                            type="button"
                            onClick={() => {
                              setCardGatewayStatus('idle');
                              setCardPayRef('');
                              setCardAuthUrl('');
                              setCardGatewayMsg(null);
                            }}
                            className="text-[11px] font-semibold text-[#64748B] underline cursor-pointer"
                          >
                            Use PDQ Terminal Instead
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* CREDIT / LIPA POLE POLE SUMMARY */}
              {creditPortion > 0 && (
                <div className="bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/70 rounded-xl p-4 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                      <HandCoins className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                      Credit / Lipa Pole Pole ({formatKES(creditPortion)})
                    </span>
                    <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                      Adds to customer balance
                    </span>
                  </div>
                  {selectedPatient ? (
                    (() => {
                      const curBal = Math.max(0, Number(selectedPatient.creditBalance || 0));
                      const limit = Number(selectedPatient.creditLimit || 0);
                      const nextBal = Number((curBal + creditPortion).toFixed(2));
                      const overLimit = limit > 0 && nextBal > limit + 0.01;
                      return (
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <span className="text-amber-900 dark:text-amber-100 font-semibold">
                              {customerNoun}: {selectedPatient.fullName}
                              {selectedPatient.phone ? ` (${selectedPatient.phone})` : ''}
                            </span>
                            {limit > 0 && (
                              <span className="font-mono-num text-amber-800 dark:text-amber-300">
                                Limit: {formatKES(limit)}
                              </span>
                            )}
                          </div>
                          <div className="grid grid-cols-3 gap-2 pt-1">
                            <div className="bg-white/80 dark:bg-slate-900/70 border border-amber-200/70 dark:border-amber-800/50 rounded-lg px-2.5 py-1.5">
                              <div className="text-[10px] text-[#64748B] dark:text-slate-400">Current Debt</div>
                              <div className="font-mono-num font-bold text-[#102A43] dark:text-slate-100">
                                {formatKES(curBal)}
                              </div>
                            </div>
                            <div className="bg-white/80 dark:bg-slate-900/70 border border-amber-200/70 dark:border-amber-800/50 rounded-lg px-2.5 py-1.5">
                              <div className="text-[10px] text-[#64748B] dark:text-slate-400">This Sale</div>
                              <div className="font-mono-num font-bold text-amber-700 dark:text-amber-300">
                                +{formatKES(creditPortion)}
                              </div>
                            </div>
                            <div
                              className={`bg-white/80 dark:bg-slate-900/70 border rounded-lg px-2.5 py-1.5 ${
                                overLimit
                                  ? 'border-red-300 dark:border-red-800'
                                  : 'border-amber-200/70 dark:border-amber-800/50'
                              }`}
                            >
                              <div className="text-[10px] text-[#64748B] dark:text-slate-400">New Balance</div>
                              <div
                                className={`font-mono-num font-bold ${
                                  overLimit ? 'text-[#E5484D]' : 'text-[#102A43] dark:text-slate-100'
                                }`}
                              >
                                {formatKES(nextBal)}
                              </div>
                            </div>
                          </div>
                          {overLimit && (
                            <p className="text-[11px] font-semibold text-[#E5484D] pt-0.5">
                              Exceeds credit limit ({formatKES(limit)}). Reduce credit amount or ask a {managerNoun.toLowerCase()} to raise the limit in {customerNoun}s.
                            </p>
                          )}
                        </div>
                      );
                    })()
                  ) : (
                    <p className="text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                      Please select or add a {customerNoun.toLowerCase()} above before completing a credit sale.
                    </p>
                  )}
                </div>
              )}

              {/* Optional KRA eTIMS Buyer PIN */}
              <div className="bg-[#F4F7FB] dark:bg-slate-800/60 border border-[#E5EAF0] dark:border-slate-700 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-bold text-[#102A43] dark:text-slate-100">
                    Customer KRA PIN (Optional — eTIMS Tax Invoice)
                  </div>
                  <div className="text-[11px] text-[#64748B] dark:text-slate-400">
                    Include buyer KRA PIN for business VAT claim invoices
                  </div>
                </div>
                <input
                  type="text"
                  value={buyerPin}
                  onChange={(e) => setBuyerPin(e.target.value.toUpperCase())}
                  placeholder="e.g. A012345678Z"
                  maxLength={15}
                  className="w-40 px-2.5 py-1.5 text-xs font-mono-num uppercase bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-[#1565C0]"
                />
              </div>

              {/* Allocation & Validation Bar */}
              <div className="pt-2 border-t border-[#E5EAF0] dark:border-slate-800 space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                  <span className="text-[#64748B] dark:text-slate-400 whitespace-nowrap">
                    Allocated:{' '}
                    <span className="font-mono-num font-bold text-[#102A43] dark:text-slate-100">
                      {formatKES(totalPaid)}
                    </span>
                  </span>
                  <span
                    className={`font-mono-num font-bold whitespace-nowrap ${
                      Math.abs(remainingDue) <= 0.01 ? 'text-[#16A36A]' : 'text-[#E5484D]'
                    }`}
                  >
                    {Math.abs(remainingDue) <= 0.01 ? 'Balanced' : `Remaining: ${formatKES(remainingDue)}`}
                  </span>
                </div>
                {paymentErrorPreview && (
                  <div className="text-[11px] text-[#E5484D] font-medium">{paymentErrorPreview}</div>
                )}
              </div>
            </div>

            <div className="px-6 py-4 bg-[#F4F7FB] dark:bg-slate-950 border-t border-[#E5EAF0] dark:border-slate-800 flex flex-wrap items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setCheckoutOpen(false)}
                title="Cancel (Esc)"
                className="group inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#102A43] dark:text-slate-300 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
              >
                <span>Cancel</span>
                <kbd className="hidden group-hover:inline-block group-focus-visible:inline-block px-1 py-0.5 text-[10px] font-mono-num bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 rounded border border-slate-200 dark:border-slate-700">
                  Esc
                </kbd>
              </button>
              <button
                type="button"
                disabled={submitting || Boolean(paymentErrorPreview)}
                onClick={() => void handleCompleteSale()}
                title="Complete Sale & Print Receipt (Ctrl+Enter)"
                className="group inline-flex items-center gap-2 px-5 py-2.5 bg-[#1565C0] hover:bg-[#104E96] disabled:bg-slate-300 dark:disabled:bg-slate-800 disabled:text-slate-500 text-white text-xs font-bold rounded-xl transition-colors cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{submitting ? 'Finalizing Sale…' : 'Complete Sale & Print Receipt'}</span>
                {!submitting && (
                  <kbd className="hidden group-hover:inline-block group-focus-visible:inline-block px-1.5 py-0.5 text-[10px] font-mono-num font-bold bg-white/20 text-white rounded border border-white/25 whitespace-nowrap">
                    Ctrl+↵
                  </kbd>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      <BarcodeAndPackageScannerModal
        open={posScannerOpen}
        initialMode="barcode"
        allowModeSwitch={false}
        allowPackageScan={false}
        industryId={activeIndustry.id}
        industryLabel={activeIndustry.label}
        itemNoun={activeIndustry.itemNoun}
        onClose={() => setPosScannerOpen(false)}
        onBarcodeDetected={handlePosBarcodeDetected}
        onNotify={onNotify}
      />
    </div>
  );
};
