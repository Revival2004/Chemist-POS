import React, { useMemo, useState } from 'react';
import { doc, serverTimestamp, setDoc, writeBatch } from 'firebase/firestore';
import {
  AlertTriangle,
  Barcode,
  Building2,
  CheckCircle2,
  CreditCard,
  FileText,
  Layers,
  Minus,
  PauseCircle,
  Plus,
  Search,
  ShoppingBag,
  Smartphone,
  Trash2,
  UserPlus,
  Wallet,
  X,
} from 'lucide-react';
import {
  calculateLineTotals,
  daysUntilExpiry,
  evaluateClinicalSafety,
  formatKES,
  generateDocId,
  getFefoBatches,
  getStockCategoryGroup,
  sanitizeProductPhotoUrl,
  STOCK_CATEGORY_GROUPS,
} from '../lib/clinical';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { QueuedSaleOp } from '../lib/offlineCache';
import { useSessionState } from '../lib/sessionProgress';
import {
  CartItem,
  HeldCart,
  InventoryBatch,
  MpesaDarajaConfig,
  Patient,
  PaymentMethod,
  PaymentSplit,
  Prescription,
  Product,
  Sale,
  SaleItem,
  Shift,
  StaffMember,
  StoreSettings,
} from '../types/pharmacy';

interface PosTerminalViewProps {
  staff: StaffMember;
  settings: StoreSettings;
  mpesaConfig: MpesaDarajaConfig | null;
  products: Product[];
  batches: InventoryBatch[];
  patients: Patient[];
  prescriptions: Prescription[];
  activeShift: Shift | null;
  isOffline?: boolean;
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
  onSaleCompleted: (sale: Sale) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

export const PosTerminalView: React.FC<PosTerminalViewProps> = ({
  staff,
  settings,
  mpesaConfig,
  products,
  batches,
  patients,
  prescriptions,
  activeShift,
  isOffline = false,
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
  onSaleCompleted,
  onNotify,
}) => {
  const [search, setSearch] = useSessionState<string>('pos_search', '');
  const [categoryFilter, setCategoryFilter] = useSessionState<string>('pos_category_filter', 'All');
  const [batchPickerProduct, setBatchPickerProduct] = useSessionState<Product | null>(
    'pos_batch_picker_product',
    null
  );
  const [checkoutOpen, setCheckoutOpen] = useSessionState<boolean>('pos_checkout_open', false);
  const [submitting, setSubmitting] = useState(false);

  // Payment splits state
  const [payments, setPayments] = useSessionState<PaymentSplit[]>('pos_payments', [
    { method: 'cash', amount: 0, reference: '' },
  ]);
  const [cashTendered, setCashTendered] = useSessionState<string>('pos_cash_tendered', '');

  // M-Pesa STK Push state
  const [mpesaPhone, setMpesaPhone] = useSessionState<string>('pos_mpesa_phone', '');
  const [stkSending, setStkSending] = useState(false);
  const [stkFeedback, setStkFeedback] = useSessionState<{
    message: string;
    checkoutId?: string;
  } | null>('pos_stk_feedback', null);

  const categories = useMemo(() => {
    const presentGroups = new Set<string>();
    const presentSubCats = new Set<string>();
    products.forEach((p) => {
      if (!p.active) return;
      presentGroups.add(getStockCategoryGroup(p.category, p.dosageForm));
      presentSubCats.add(p.category);
    });
    const list: string[] = ['All'];
    for (const grp of STOCK_CATEGORY_GROUPS) {
      if (presentGroups.has(grp) || grp === 'Medicine' || grp === 'Medical Tools') {
        list.push(grp);
      }
    }
    list.push('Rx Only');
    presentSubCats.forEach((sub) => {
      if (!list.includes(sub)) list.push(sub);
    });
    return list;
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products
      .filter((p) => p.active)
      .filter((p) => {
        if (categoryFilter === 'Rx Only') return p.isRxRequired;
        if (categoryFilter !== 'All') {
          if ((STOCK_CATEGORY_GROUPS as string[]).includes(categoryFilter)) {
            return getStockCategoryGroup(p.category, p.dosageForm) === categoryFilter;
          }
          return p.category === categoryFilter;
        }
        return true;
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
  }, [products, search, categoryFilter]);

  const selectedPatient = useMemo(
    () => patients.find((p) => p.id === selectedPatientId) || null,
    [patients, selectedPatientId]
  );

  const verifiedPrescriptions = useMemo(
    () => prescriptions.filter((rx) => rx.status === 'verified'),
    [prescriptions]
  );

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
        item.discount,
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
  }, [cart, settings.defaultVatRate]);

  const clinicalAlerts = useMemo(
    () => evaluateClinicalSafety(cart.map((c) => c.product), selectedPatient),
    [cart, selectedPatient]
  );

  const addProductBatchToCart = (
    product: Product,
    chosenBatch?: InventoryBatch,
    requestedQty = 1,
    customUnitPrice?: number
  ) => {
    const fefo = getFefoBatches(product.id, batches);
    if (fefo.length === 0) {
      onNotify(`No sellable non-expired stock available for ${product.brandName}.`, 'error');
      return;
    }

    const addQty = Math.max(1, requestedQty);
    const orderedBatches = chosenBatch
      ? [chosenBatch, ...fefo.filter((b) => b.id !== chosenBatch.id)]
      : fefo;

    setCart((prev) => {
      let remainingToAdd = addQty;
      const next = [...prev];

      for (const targetBatch of orderedBatches) {
        if (remainingToAdd <= 0) break;
        const idx = next.findIndex(
          (c) => c.product.id === product.id && c.batch.id === targetBatch.id
        );
        const alreadyInCart = idx >= 0 ? next[idx].qty : 0;
        const availableInBatch = Math.max(0, targetBatch.qtyRemaining - alreadyInCart);
        if (availableInBatch <= 0) continue;

        const take = Math.min(remainingToAdd, availableInBatch);
        const unitPrice =
          customUnitPrice !== undefined && customUnitPrice >= 0
            ? customUnitPrice
            : targetBatch.sellingPrice || product.defaultSellingPrice;

        if (idx >= 0) {
          next[idx] = {
            ...next[idx],
            qty: Number((next[idx].qty + take).toFixed(2)),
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
        remainingToAdd -= take;
        if (chosenBatch && remainingToAdd > 0) {
          // Explicit batch chosen; spill remainder to next FEFO batch automatically
          continue;
        }
      }

      if (remainingToAdd > 0) {
        const added = addQty - remainingToAdd;
        onNotify(
          added > 0
            ? `Added ${added} unit(s) across active batches. Max stock reached for ${product.brandName}.`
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
      }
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
      const fefo = getFefoBatches(prod.id, batches);
      if (fefo.length === 0) {
        onNotify(`Out of sellable stock for ${prod.brandName}.`, 'error');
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

  const openCheckoutModal = () => {
    if (!activeShift) {
      onNotify('Open a register shift before settling a sale.', 'error');
      onOpenShiftModal();
      return;
    }
    if (cart.length === 0) return;
    setPayments([{ method: 'cash', amount: cartCalculations.grandTotal, reference: '' }]);
    setCashTendered(String(cartCalculations.grandTotal));
    setMpesaPhone(selectedPatient?.phone || '');
    setStkFeedback(null);
    setCheckoutOpen(true);
  };

  const totalPaid = payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  const remainingDue = Number((cartCalculations.grandTotal - totalPaid).toFixed(2));
  const cashPortion = payments.filter((p) => p.method === 'cash').reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const mpesaPortion = payments.filter((p) => p.method === 'mpesa').reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const cashChange = Math.max(0, Number(((Number(cashTendered) || 0) - cashPortion).toFixed(2)));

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
    try {
      const res = await fetch('/api/mpesa/stkpush', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
            consumerKey: mpesaConfig.consumerKey,
            consumerSecret: mpesaConfig.consumerSecret,
            passkey: mpesaConfig.passkey,
            callbackUrl: mpesaConfig.callbackUrl,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStkFeedback({ message: data.error || 'M-Pesa STK Push failed.' });
      } else {
        setStkFeedback({ message: data.message, checkoutId: data.checkoutRequestId });
      }
    } catch {
      setStkFeedback({
        message: 'Could not reach M-Pesa gateway. Enter M-Pesa code below.',
      });
    } finally {
      setStkSending(false);
    }
  };

  const handleCompleteSale = async () => {
    if (!activeShift) return;
    if (Math.abs(remainingDue) > 0.01) {
      onNotify(`Payments must equal ${formatKES(cartCalculations.grandTotal)}.`, 'error');
      return;
    }

    const batchDeductions = new Map<string, { batch: InventoryBatch; qtyToDeduct: number }>();
    for (const { item } of cartCalculations.lines) {
      if (item.qty <= 0) {
        onNotify(`Quantity for ${item.product.brandName} must be at least 1.`, 'error');
        return;
      }
      const current = batchDeductions.get(item.batch.id);
      const nextQty = (current?.qtyToDeduct || 0) + item.qty;
      if (nextQty > item.batch.qtyRemaining) {
        onNotify(`Insufficient stock in batch ${item.batch.batchNumber}.`, 'error');
        return;
      }
      batchDeductions.set(item.batch.id, { batch: item.batch, qtyToDeduct: nextQty });
    }

    setSubmitting(true);
    const saleId = generateDocId('sale');
    const receiptNumber = `RCP-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;
    const now = serverTimestamp();

    const saleItems: SaleItem[] = cartCalculations.lines.map(({ item, calc }) => ({
      productId: item.product.id,
      batchId: item.batch.id,
      batchNumber: item.batch.batchNumber,
      name: item.product.brandName,
      genericName: item.product.genericName,
      qty: item.qty,
      unitPrice: item.unitPrice,
      costPrice: item.batch.costPrice,
      discount: calc.discount,
      taxCategory: item.product.taxCategory,
      vatAmount: calc.vatAmount,
      lineTotal: calc.lineTotal,
      dosageLabel: item.dosageLabel || '',
    }));

    const cleanPayments: PaymentSplit[] = payments
      .filter((p) => p.amount > 0)
      .map((p) => ({
        method: p.method,
        amount: Number(p.amount.toFixed(2)),
        ...(p.reference?.trim() ? { reference: p.reference.trim().slice(0, 60) } : {}),
      }));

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

    const completedSale: Sale = {
      id: saleId,
      receiptNumber,
      shiftId: activeShift.id,
      cashierUid: staff.uid,
      cashierName: staff.displayName,
      patientId: selectedPatient?.id,
      patientName: selectedPatient?.fullName,
      rxId: linkedRxId || undefined,
      items: saleItems,
      subtotal: cartCalculations.subtotal,
      discountTotal: cartCalculations.discountTotal,
      vatTotal: cartCalculations.vatTotal,
      exemptTotal: cartCalculations.exemptTotal,
      grandTotal: cartCalculations.grandTotal,
      payments: cleanPayments,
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
        const currentTotal = getFefoBatches(prodId, batches).reduce((s, b) => s + b.qtyRemaining, 0);
        const remainingAfter = Math.max(0, Number((currentTotal - soldQty).toFixed(2)));
        if (remainingAfter <= prod.reorderLevel) {
          alerts.push(`${prod.brandName} (${remainingAfter} left)`);
        }
      });
      if (alerts.length > 0) {
        window.setTimeout(() => {
          onNotify(`Low stock alert: ${alerts.slice(0, 2).join(', ')}${alerts.length > 2 ? ` +${alerts.length - 2} more` : ''}`, 'info');
        }, 400);
      }
    };

    // Offline Mode or Cached-Auth Session: queue sale locally for instant speed + auto-sync later
    if (isOffline || !auth.currentUser || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      const queuedOp: QueuedSaleOp = {
        id: generateDocId('qop'),
        type: 'sale',
        createdAtIso: new Date().toISOString(),
        saleId,
        receiptNumber,
        shiftId: activeShift.id,
        cashierUid: staff.uid,
        cashierName: staff.displayName,
        patientId: selectedPatient?.id,
        patientName: selectedPatient?.fullName,
        rxId: linkedRxId || undefined,
        items: saleItems,
        subtotal: cartCalculations.subtotal,
        discountTotal: cartCalculations.discountTotal,
        vatTotal: cartCalculations.vatTotal,
        exemptTotal: cartCalculations.exemptTotal,
        grandTotal: cartCalculations.grandTotal,
        payments: cleanPayments,
        mpesaPhone: mpesaPhone.trim() || selectedPatient?.phone || undefined,
        mpesaRef: mpesaRef || undefined,
        stkCheckoutId: stkFeedback?.checkoutId,
        addCash,
        addMpesa,
        addCard,
        addInsurance,
        batchDeductions: Array.from(batchDeductions.entries()).map(([batchId, info]) => ({
          batchId,
          newQtyRemaining: Number((info.batch.qtyRemaining - info.qtyToDeduct).toFixed(2)),
        })),
      };
      onQueueOfflineSale(queuedOp, completedSale);
      setCheckoutOpen(false);
      setCart([]);
      setSelectedPatientId('');
      setLinkedRxId('');
      setPayments([{ method: 'cash', amount: 0, reference: '' }]);
      setCashTendered('');
      setMpesaPhone('');
      setStkFeedback(null);
      setSubmitting(false);
      emitLowStockAlerts();
      return;
    }

    const batchWrite = writeBatch(db);

    const salePayload: Record<string, unknown> = {
      receiptNumber,
      shiftId: activeShift.id,
      cashierUid: staff.uid,
      cashierName: staff.displayName,
      items: saleItems,
      subtotal: cartCalculations.subtotal,
      discountTotal: cartCalculations.discountTotal,
      vatTotal: cartCalculations.vatTotal,
      exemptTotal: cartCalculations.exemptTotal,
      grandTotal: cartCalculations.grandTotal,
      payments: cleanPayments,
      status: 'completed',
      createdAt: now,
      updatedAt: now,
    };

    if (selectedPatient) {
      salePayload.patientId = selectedPatient.id;
      salePayload.patientName = selectedPatient.fullName;
    }
    if (linkedRxId) {
      salePayload.rxId = linkedRxId;
    }

    batchWrite.set(doc(db, 'sales', saleId), salePayload);

    // Log M-Pesa transaction record if M-Pesa tender was used
    if (addMpesa > 0) {
      const mpesaTxId = generateDocId('mpx');
      batchWrite.set(doc(db, 'mpesaTransactions', mpesaTxId), {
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

    batchDeductions.forEach(({ batch: b, qtyToDeduct }, batchId) => {
      batchWrite.update(doc(db, 'batches', batchId), {
        qtyRemaining: Number((b.qtyRemaining - qtyToDeduct).toFixed(2)),
        updatedAt: now,
      });
    });

    batchWrite.update(doc(db, 'shifts', activeShift.id), {
      expectedCash: Number((activeShift.expectedCash + addCash).toFixed(2)),
      cashSales: Number((activeShift.cashSales + addCash).toFixed(2)),
      mpesaSales: Number((activeShift.mpesaSales + addMpesa).toFixed(2)),
      cardSales: Number((activeShift.cardSales + addCard).toFixed(2)),
      insuranceSales: Number((activeShift.insuranceSales + addInsurance).toFixed(2)),
      salesCount: activeShift.salesCount + 1,
      updatedAt: now,
    });

    if (linkedRxId) {
      const rx = prescriptions.find((r) => r.id === linkedRxId);
      if (rx && rx.status === 'verified') {
        batchWrite.update(doc(db, 'prescriptions', linkedRxId), {
          status: 'dispensed',
          saleId,
          updatedAt: now,
        });
      }
    }

    try {
      await batchWrite.commit();
      setCheckoutOpen(false);
      setCart([]);
      setSelectedPatientId('');
      setLinkedRxId('');
      setPayments([{ method: 'cash', amount: 0, reference: '' }]);
      setCashTendered('');
      setMpesaPhone('');
      setStkFeedback(null);
      onSaleCompleted(completedSale);
      emitLowStockAlerts();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `sales/${saleId}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Left 7 Columns: Search + Category Filter + Product Grid */}
      <div className="xl:col-span-7 space-y-4">
        {!activeShift && (
          <div className="bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs font-semibold text-blue-950 dark:text-blue-200">
              Shift Closed — Open a register shift to record sales.
            </div>
            <button
              type="button"
              onClick={onOpenShiftModal}
              className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Open Shift
            </button>
          </div>
        )}

        {/* Search & Barcode Bar */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder="Scan barcode, enter SKU, brand name, or generic molecule…"
                className="w-full pl-10 pr-10 py-2.5 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:bg-white dark:focus:bg-slate-800 transition-colors"
              />
              <Barcode className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2" />
            </div>
            {verifiedPrescriptions.length > 0 && (
              <div className="sm:w-64">
                <select
                  value={linkedRxId}
                  onChange={(e) => handlePullRxIntoCart(e.target.value)}
                  className="w-full px-3 py-2.5 text-xs font-medium bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-blue-900 dark:text-blue-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 cursor-pointer"
                >
                  <option value="">Dispense Verified Rx ({verifiedPrescriptions.length})</option>
                  {verifiedPrescriptions.map((rx) => (
                    <option key={rx.id} value={rx.id}>
                      {rx.rxNumber} — {rx.patientName}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Category Segmented Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  categoryFilter === cat
                    ? 'bg-blue-700 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {/* Held Carts Strip */}
        {heldCarts.length > 0 && (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 mr-1">Parked Carts:</span>
            {heldCarts.map((held) => (
              <button
                key={held.id}
                type="button"
                onClick={() => handleResumeHeldCart(held)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 border border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-300 text-xs font-medium rounded-lg transition-colors cursor-pointer"
              >
                <PauseCircle className="w-3.5 h-3.5" />
                {held.label} · {held.createdAt}
              </button>
            ))}
          </div>
        )}

        {/* Medicine Catalog Grid */}
        {filteredProducts.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center">
            <ShoppingBag className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">No Matching Products</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Adjust your search filter or add medicines from the Stock workspace.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-3 gap-3.5">
            {filteredProducts.map((product) => {
              const fefo = getFefoBatches(product.id, batches);
              const totalStock = fefo.reduce((s, b) => s + b.qtyRemaining, 0);
              const nextBatch = fefo[0];
              const expiryDays = nextBatch ? daysUntilExpiry(nextBatch.expiryDate) : 0;
              const photoSrc = sanitizeProductPhotoUrl(product.photoUrl);

              return (
                <div
                  key={product.id}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-col justify-between gap-3.5 hover:border-blue-400 dark:hover:border-blue-600 transition-colors min-w-0 overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => onInspectProduct(product)}
                    className="text-left w-full min-w-0 cursor-pointer group flex flex-col gap-2.5"
                    title="Click for New Sale or Add Stock options"
                  >
                    {/* Header: Photo + Bold Product Title + Non-overlapping Price Pill */}
                    <div className="flex items-start gap-3 min-w-0 w-full">
                      {photoSrc && (
                        <img
                          src={photoSrc}
                          alt={product.brandName}
                          className="w-11 h-11 rounded-lg object-cover border border-slate-200 dark:border-slate-700 shrink-0 bg-slate-50 dark:bg-slate-800"
                        />
                      )}
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <h3 className="font-display text-sm sm:text-[15px] font-extrabold text-slate-900 dark:text-slate-100 group-hover:text-blue-700 dark:group-hover:text-blue-400 leading-snug tracking-tight break-words">
                          {product.brandName}
                        </h3>
                        <div className="inline-flex items-center px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/70 border border-blue-200/80 dark:border-blue-800/80">
                          <span className="font-mono-num text-xs sm:text-sm font-bold text-blue-800 dark:text-blue-300 whitespace-nowrap">
                            {formatKES(nextBatch?.sellingPrice || product.defaultSellingPrice)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Product Description Section (Cleanly Separated & Wrappable) */}
                    <div className="min-w-0 w-full space-y-1.5 pt-0.5">
                      <p className="text-xs font-medium text-slate-600 dark:text-slate-300 leading-relaxed break-words">
                        {product.genericName}
                        {product.strength ? ` · ${product.strength}` : ''}
                      </p>

                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400 leading-normal">
                        <span className="font-semibold text-slate-700 dark:text-slate-200">
                          {getStockCategoryGroup(product.category, product.dosageForm)}
                        </span>
                        <span aria-hidden="true">·</span>
                        {product.isRxRequired ? (
                          <span className="font-bold text-blue-700 dark:text-blue-400">Rx Required</span>
                        ) : (
                          <span>OTC</span>
                        )}
                        {product.isControlled && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-bold text-red-700 dark:text-red-400">Controlled</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>{product.taxCategory === 'standard' ? `VAT ${settings.defaultVatRate}%` : 'Exempt'}</span>
                      </div>
                    </div>
                  </button>

                  {/* Footer: Stock Status & Batch / Add Actions (Wraps cleanly without collision) */}
                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5 min-w-0">
                    <div className="text-[11px] leading-relaxed min-w-0 flex-1 break-words">
                      {totalStock > 0 && nextBatch ? (
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span className={`font-bold ${totalStock <= product.reorderLevel ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                            {totalStock} in stock
                          </span>
                          <span className="text-slate-400">·</span>
                          <span className={`font-mono-num ${expiryDays <= 60 ? 'text-amber-600 dark:text-amber-400 font-semibold' : 'text-slate-500 dark:text-slate-400'}`}>
                            Exp {nextBatch.expiryDate}
                          </span>
                        </div>
                      ) : (
                        <span className="font-bold text-red-600 dark:text-red-400">Out of sellable stock</span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                      {fefo.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setBatchPickerProduct(product)}
                          title="Batch Sale / Choose FEFO batch"
                          className="p-2 text-slate-500 dark:text-slate-400 hover:text-blue-700 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/60 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors cursor-pointer"
                        >
                          <Layers className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={totalStock === 0}
                        onClick={() => addProductBatchToCart(product)}
                        className="px-3.5 py-1.5 bg-blue-700 hover:bg-blue-800 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 text-white text-xs font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
                      >
                        Add
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Right 5 Columns: Active Cart, Patient Clinical Link & Totals */}
      <div className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden sticky top-6">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50/70 dark:bg-slate-950">
          <div>
            <h2 className="font-display text-base sm:text-lg font-extrabold tracking-tight text-slate-900 dark:text-slate-100">Counter Cart</h2>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {cart.reduce((s, c) => s + c.qty, 0)} units
            </p>
          </div>
          <div className="flex items-center gap-2">
            {cart.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={handleHoldCart}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors cursor-pointer"
                >
                  <PauseCircle className="w-3.5 h-3.5" />
                  Park
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCart([]);
                    setLinkedRxId('');
                  }}
                  className="px-2.5 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 border border-red-200 dark:border-red-800 rounded-lg transition-colors cursor-pointer"
                >
                  Clear
                </button>
              </>
            )}
          </div>
        </div>

        {/* Patient Clinical Selector */}
        <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
          <UserPlus className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" />
          <select
            value={selectedPatientId}
            onChange={(e) => setSelectedPatientId(e.target.value)}
            className="flex-1 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-lg px-2.5 py-2 focus:outline-none focus:ring-2 focus:ring-blue-600 cursor-pointer"
          >
            <option value="">Walk-in Customer (No Clinical Profile)</option>
            {patients.map((pat) => (
              <option key={pat.id} value={pat.id}>
                {pat.fullName} · {pat.phone}
                {pat.allergies.length > 0 ? ` [Allergies: ${pat.allergies.join(', ')}]` : ''}
              </option>
            ))}
          </select>
        </div>

        {/* Real-Time Clinical Safety Alerts */}
        {clinicalAlerts.length > 0 && (
          <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 space-y-2 bg-red-50/60 dark:bg-red-950/30">
            {clinicalAlerts.map((alert, idx) => (
              <div
                key={idx}
                className={`p-2.5 rounded-lg border text-xs flex items-start gap-2 ${
                  alert.severity === 'critical'
                    ? 'bg-red-50 dark:bg-red-950/60 border-red-200 dark:border-red-800 text-red-900 dark:text-red-200'
                    : 'bg-amber-50 dark:bg-amber-950/60 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                }`}
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">{alert.title}</div>
                  <div className="opacity-90 mt-0.5">{alert.detail}</div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Cart Line Items */}
        <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[380px] overflow-y-auto">
          {cart.length === 0 ? (
            <div className="py-12 px-6 text-center text-slate-500 dark:text-slate-400">
              <FileText className="w-7 h-7 mx-auto text-slate-300 dark:text-slate-600 mb-2" />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">Cart is empty</p>
              <p className="text-xs mt-1">Select a product or recall a verified Rx.</p>
            </div>
          ) : (
            cartCalculations.lines.map(({ item, calc }, idx) => (
              <div key={`${item.product.id}-${item.batch.id}`} className="p-4 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="font-display text-sm font-bold text-slate-900 dark:text-slate-100 leading-snug break-words">
                      {item.product.brandName}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num leading-relaxed break-words mt-0.5">
                      Batch {item.batch.batchNumber} · Exp {item.batch.expiryDate} · {item.product.taxCategory === 'standard' ? `VAT ${settings.defaultVatRate}%` : 'Exempt'}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono-num text-sm font-bold text-slate-900 dark:text-slate-100">
                      {formatKES(calc.lineTotal)}
                    </div>
                    <div className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400">
                      @ {formatKES(item.unitPrice)}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        setCart((prev) =>
                          prev
                            .map((c, i) => (i === idx ? { ...c, qty: c.qty - 1 } : c))
                            .filter((c) => c.qty > 0)
                        )
                      }
                      className="w-7 h-7 rounded-md border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <input
                      type="number"
                      min={1}
                      max={item.batch.qtyRemaining}
                      value={item.qty}
                      onChange={(e) => {
                        const raw = Math.floor(Number(e.target.value) || 0);
                        if (raw <= 0) return;
                        if (raw <= item.batch.qtyRemaining) {
                          setCart((prev) => prev.map((c, i) => (i === idx ? { ...c, qty: raw } : c)));
                        } else {
                          const extra = raw - item.qty;
                          addProductBatchToCart(item.product, item.batch, extra);
                        }
                      }}
                      className="w-12 py-1 text-center font-mono-num text-xs font-semibold bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
                      aria-label="Quantity"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (item.qty + 1 <= item.batch.qtyRemaining) {
                          setCart((prev) =>
                            prev.map((c, i) => (i === idx ? { ...c, qty: c.qty + 1 } : c))
                          );
                        } else {
                          addProductBatchToCart(item.product, undefined, 1);
                        }
                      }}
                      className="w-7 h-7 rounded-md border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <label className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      Disc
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
                        className="w-16 px-2 py-1 text-right font-mono-num text-xs bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-600"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => setCart((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1.5 text-slate-400 hover:text-red-600 rounded-md transition-colors cursor-pointer"
                      aria-label="Remove item"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Totals & Checkout CTA */}
        <div className="p-5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400">
            <span>Gross Subtotal</span>
            <span className="font-mono-num">{formatKES(cartCalculations.subtotal)}</span>
          </div>
          {cartCalculations.discountTotal > 0 && (
            <div className="flex justify-between text-xs text-emerald-700 dark:text-emerald-400">
              <span>Line Discounts</span>
              <span className="font-mono-num">-{formatKES(cartCalculations.discountTotal)}</span>
            </div>
          )}
          <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400">
            <span>VAT Exempt Supply</span>
            <span className="font-mono-num">{formatKES(cartCalculations.exemptTotal)}</span>
          </div>
          <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400">
            <span>Included VAT ({settings.defaultVatRate}%)</span>
            <span className="font-mono-num">{formatKES(cartCalculations.vatTotal)}</span>
          </div>
          <div className="flex justify-between items-baseline pt-2.5 border-t border-slate-200 dark:border-slate-800 gap-2">
            <span className="font-display text-sm sm:text-base font-extrabold tracking-tight text-slate-900 dark:text-slate-100">Grand Total</span>
            <span className="font-mono-num text-xl sm:text-2xl font-extrabold text-blue-800 dark:text-blue-400">
              {formatKES(cartCalculations.grandTotal)}
            </span>
          </div>

          <button
            type="button"
            disabled={cart.length === 0}
            onClick={openCheckoutModal}
            className="w-full mt-2 py-3 px-4 bg-blue-700 hover:bg-blue-800 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 text-white text-sm font-display font-bold rounded-xl transition-colors cursor-pointer"
          >
            Proceed to Payment ({formatKES(cartCalculations.grandTotal)})
          </button>
        </div>
      </div>

      {/* Batch Sale & FEFO Batch Picker Modal */}
      {batchPickerProduct && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-lg overflow-hidden shadow-xl">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  Batch Sale &amp; FEFO Selection
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {batchPickerProduct.brandName} · {getStockCategoryGroup(batchPickerProduct.category, batchPickerProduct.dosageForm)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBatchPickerProduct(null)}
                className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 max-h-[70vh] overflow-y-auto">
              {getFefoBatches(batchPickerProduct.id, batches).map((b, idx) => (
                <div
                  key={b.id}
                  className="p-3.5 border border-slate-200 dark:border-slate-700 rounded-xl space-y-2.5 bg-slate-50/50 dark:bg-slate-950/60"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs font-bold text-slate-900 dark:text-slate-100 font-mono-num">
                        {b.batchNumber}{' '}
                        {idx === 0 && (
                          <span className="text-blue-700 dark:text-blue-400 font-sans font-semibold">
                            · FEFO First
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 font-mono-num">
                        Exp {b.expiryDate} · {b.qtyRemaining} left · Cost {formatKES(b.costPrice)}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="font-mono-num text-xs font-bold text-blue-800 dark:text-blue-400">
                        {formatKES(b.sellingPrice)}
                      </div>
                      <div className="font-mono-num text-[10px] text-emerald-700 dark:text-emerald-400">
                        +{formatKES(b.sellingPrice - b.costPrice)}/unit
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        addProductBatchToCart(batchPickerProduct, b, 1);
                        setBatchPickerProduct(null);
                      }}
                      className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-blue-500 text-slate-800 dark:text-slate-200 text-[11px] font-semibold rounded-lg cursor-pointer"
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
                        className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-blue-500 text-slate-800 dark:text-slate-200 text-[11px] font-semibold rounded-lg cursor-pointer"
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
                        className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-blue-500 text-slate-800 dark:text-slate-200 text-[11px] font-semibold rounded-lg cursor-pointer"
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
                      className="ml-auto px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-semibold rounded-lg cursor-pointer whitespace-nowrap"
                    >
                      Sell Whole Batch ({b.qtyRemaining})
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Multi-Method Split Payment Checkout Modal */}
      {checkoutOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Settle Payment (KES)</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Total Payable:{' '}
                  <span className="font-mono-num font-bold text-blue-800 dark:text-blue-400">
                    {formatKES(cartCalculations.grandTotal)}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCheckoutOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
              {/* Quick Single-Method Presets */}
              <div className="grid grid-cols-4 gap-2">
                {(
                  [
                    { id: 'cash', label: 'Cash', icon: Wallet },
                    { id: 'mpesa', label: 'M-Pesa', icon: Smartphone },
                    { id: 'card', label: 'Card', icon: CreditCard },
                    { id: 'insurance', label: 'SHA / Ins', icon: Building2 },
                  ] as const
                ).map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() =>
                      setPayments([{ method: id, amount: cartCalculations.grandTotal, reference: '' }])
                    }
                    className={`p-2.5 border rounded-lg flex flex-col items-center gap-1 text-xs font-medium transition-colors cursor-pointer ${
                      payments.length === 1 && payments[0].method === id
                        ? 'bg-blue-50 dark:bg-blue-950/60 border-blue-600 text-blue-800 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>

              {/* Payment Split Lines */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">Payment Lines</span>
                  <button
                    type="button"
                    onClick={() =>
                      setPayments((prev) => [
                        ...prev,
                        { method: 'mpesa', amount: Math.max(0, remainingDue), reference: '' },
                      ])
                    }
                    className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    + Add Split Line
                  </button>
                </div>

                {payments.map((pay, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-12 gap-2 items-center bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5"
                  >
                    <select
                      value={pay.method}
                      onChange={(e) =>
                        setPayments((prev) =>
                          prev.map((p, i) =>
                            i === idx ? { ...p, method: e.target.value as PaymentMethod } : p
                          )
                        )
                      }
                      className="col-span-4 px-2 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-600"
                    >
                      <option value="cash">Cash</option>
                      <option value="mpesa">M-Pesa</option>
                      <option value="card">Card</option>
                      <option value="insurance">Insurance / SHA</option>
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
                      className="col-span-3 px-2.5 py-2 text-xs font-mono-num text-right bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-600"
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
                          ? 'M-Pesa Code'
                          : pay.method === 'insurance'
                          ? 'Claim / Auth #'
                          : 'Reference (opt)'
                      }
                      className="col-span-4 px-2.5 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-600"
                    />
                    {payments.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setPayments((prev) => prev.filter((_, i) => i !== idx))}
                        className="col-span-1 flex justify-center text-slate-400 hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {/* Safaricom M-Pesa STK Push Assistant */}
              {mpesaPortion > 0 && (
                <div className="bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-lg p-3.5 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-emerald-900 dark:text-emerald-300 flex items-center gap-1.5">
                      <Smartphone className="w-3.5 h-3.5" />
                      M-Pesa STK ({formatKES(mpesaPortion)})
                    </span>
                    <div className="flex items-center gap-2">
                      {mpesaConfig?.shortCode && (
                        <span className="font-mono-num text-[11px] text-emerald-700 dark:text-emerald-400">
                          {mpesaConfig.shortCode}
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={isOffline}
                        title={isOffline ? 'Unavailable offline' : undefined}
                        onClick={handleToggleQuickStk}
                        className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer disabled:opacity-50 ${
                          stkActive
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {stkActive ? 'STK On' : 'STK Off'}
                      </button>
                    </div>
                  </div>

                  {!stkActive ? (
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">
                      <span>STK Push deactivated. Enter M-Pesa code above.</span>
                      <button
                        type="button"
                        onClick={() => {
                          setCheckoutOpen(false);
                          onOpenSettings();
                        }}
                        className="font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer shrink-0"
                      >
                        Daraja Settings
                      </button>
                    </div>
                  ) : !hasDarajaCreds ? (
                    <div className="flex items-center justify-between gap-2 text-[11px] text-amber-800 dark:text-amber-300">
                      <span>No Daraja credentials configured.</span>
                      <button
                        type="button"
                        onClick={() => {
                          setCheckoutOpen(false);
                          onOpenSettings();
                        }}
                        className="font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer shrink-0"
                      >
                        Add Credentials
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="flex gap-2">
                        <input
                          type="tel"
                          disabled={isOffline}
                          value={mpesaPhone}
                          onChange={(e) => setMpesaPhone(e.target.value)}
                          placeholder="0712 345 678"
                          className="flex-1 px-2.5 py-2 bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 rounded-md text-slate-900 dark:text-slate-100 font-mono-num disabled:opacity-50"
                        />
                        <button
                          type="button"
                          disabled={stkSending || isOffline}
                          title={isOffline ? 'Unavailable offline' : undefined}
                          onClick={handleSendPosMpesaStk}
                          className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 dark:disabled:bg-slate-800 disabled:text-slate-500 text-white font-semibold rounded-md cursor-pointer whitespace-nowrap"
                        >
                          {isOffline ? 'Offline' : stkSending ? 'Sending…' : 'Send STK Push'}
                        </button>
                      </div>
                      {stkFeedback && (
                        <div className="text-[11px] text-emerald-900 dark:text-emerald-200 bg-white/80 dark:bg-slate-900/80 border border-emerald-200 dark:border-emerald-800 rounded p-2">
                          {stkFeedback.message}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* Cash Change Helper */}
              {cashPortion > 0 && (
                <div className="bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 rounded-lg p-3.5 flex items-center justify-between gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-blue-950 dark:text-blue-200">
                      Cash Tendered (KSh)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={cashTendered}
                      onChange={(e) => setCashTendered(e.target.value)}
                      className="mt-1 w-36 px-2.5 py-1.5 text-sm font-mono-num bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                  <div className="text-right">
                    <div className="text-xs text-blue-800 dark:text-blue-300">Change Due</div>
                    <div className="font-mono-num text-lg font-bold text-blue-950 dark:text-blue-100">
                      {formatKES(cashChange)}
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-800 text-xs">
                <span className="text-slate-600 dark:text-slate-400">
                  Allocated:{' '}
                  <span className="font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                    {formatKES(totalPaid)}
                  </span>
                </span>
                <span
                  className={`font-mono-num font-semibold ${
                    Math.abs(remainingDue) <= 0.01 ? 'text-emerald-600' : 'text-red-600'
                  }`}
                >
                  {Math.abs(remainingDue) <= 0.01 ? 'Balanced' : `Remaining: ${formatKES(remainingDue)}`}
                </span>
              </div>
            </div>

            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setCheckoutOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting || Math.abs(remainingDue) > 0.01}
                onClick={handleCompleteSale}
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 dark:disabled:bg-slate-800 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                {submitting ? 'Finalizing Sale…' : 'Complete & Print Receipt'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
