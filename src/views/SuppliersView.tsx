import React, { useEffect, useMemo, useState } from 'react';
import { serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import { CheckCircle2, ClipboardList, Plus, Trash2, Truck, Wallet, X } from 'lucide-react';
import {
  daysUntilExpiry,
  formatKES,
  formatTimestamp,
  generateDocId,
  logAuditEvent,
  MAIN_BRANCH_ID,
  pushSystemNotification,
  sanitizeString,
  toLocalDateKey,
} from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { isNetworkOrOfflineError, OfflineQueuedOp } from '../lib/offlineCache';
import { scopedDoc } from '../lib/tenantScope';
import { useSessionState } from '../lib/sessionProgress';
import { type IndustryId, resolveIndustryDefinition } from '../lib/industryRegistry';
import {
  BLUEPRINT_LIMITS,
  Branch,
  Product,
  PurchaseOrder,
  PurchaseOrderItem,
  StaffMember,
  Supplier,
  SupplierPayment,
} from '../types/pharmacy';

interface SuppliersViewProps {
  staff: StaffMember;
  industryId?: IndustryId;
  suppliers: Supplier[];
  purchaseOrders: PurchaseOrder[];
  supplierPayments?: SupplierPayment[];
  products: Product[];
  branches?: Branch[];
  activeBranchId?: string;
  activeBranchName?: string;
  pendingReorderDraft?: Array<{
    productId: string;
    productName: string;
    qtyOrdered: number;
    unitCost: number;
    supplierId?: string;
  }>;
  onConsumeReorderDraft?: () => void;
  isOffline?: boolean;
  onQueueOfflineOp?: (op: OfflineQueuedOp) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

interface GrnLine {
  productId: string;
  productName: string;
  orderedQty: number;
  priorReceived: number;
  batchNumber: string;
  expiryDate: string;
  qtyReceived: number;
  unitCost: number;
  sellingPrice: number;
}

export const SuppliersView: React.FC<SuppliersViewProps> = ({
  staff,
  industryId = 'pharmacy',
  suppliers,
  purchaseOrders,
  supplierPayments = [],
  products,
  branches = [],
  activeBranchId = MAIN_BRANCH_ID,
  activeBranchName = 'Main Branch',
  pendingReorderDraft = [],
  onConsumeReorderDraft,
  isOffline = false,
  onQueueOfflineOp,
  onNotify,
}) => {
  const [subTab, setSubTab] = useSessionState<'orders' | 'suppliers' | 'payments'>('sup_sub_tab', 'orders');
  const [supModalOpen, setSupModalOpen] = useSessionState<boolean>('sup_modal_open', false);
  const [poModalOpen, setPoModalOpen] = useSessionState<boolean>('sup_po_modal_open', false);
  const [grnOrder, setGrnOrder] = useSessionState<PurchaseOrder | null>('sup_grn_order', null);
  const [grnLines, setGrnLines] = useSessionState<GrnLine[]>('sup_grn_lines', []);
  const [saving, setSaving] = useState(false);

  // Supplier Payment Modal
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [paySupplierId, setPaySupplierId] = useState('');
  const [payPoId, setPayPoId] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<'cash' | 'mpesa' | 'bank'>('bank');
  const [payRef, setPayRef] = useState('');
  const [payDate, setPayDate] = useState(() => toLocalDateKey(new Date()));
  const [payNotes, setPayNotes] = useState('');

  // Supplier form
  const [supName, setSupName] = useSessionState<string>('sup_name', '');
  const [contactPerson, setContactPerson] = useSessionState<string>('sup_contact', '');
  const [supPhone, setSupPhone] = useSessionState<string>('sup_phone', '');
  const [supEmail, setSupEmail] = useSessionState<string>('sup_email', '');
  const [supKraPin, setSupKraPin] = useSessionState<string>('sup_kra', '');
  const [paymentTerms, setPaymentTerms] = useSessionState<string>('sup_terms', 'Net 30 Days');
  const [leadTimeDays, setLeadTimeDays] = useSessionState<number>('sup_lead_days', 2);

  // PO form
  const [poSupplierId, setPoSupplierId] = useSessionState<string>('sup_po_sup_id', '');
  const [poExpectedDate, setPoExpectedDate] = useSessionState<string>('sup_po_exp_date', '');
  const [poNotes, setPoNotes] = useSessionState<string>('sup_po_notes', '');
  const [poItems, setPoItems] = useSessionState<PurchaseOrderItem[]>('sup_po_items', []);

  const isPharmacistOrAdmin = staff.role === 'admin' || staff.role === 'pharmacist';

  // Auto-populate Purchase Order draft when triggered from Restocking Suggestions
  useEffect(() => {
    if (!pendingReorderDraft || pendingReorderDraft.length === 0) return;
    const preferredSup =
      pendingReorderDraft.find((d) => d.supplierId)?.supplierId || suppliers[0]?.id || '';
    const d = new Date();
    d.setDate(d.getDate() + 3);
    setSubTab('orders');
    setPoSupplierId(preferredSup);
    setPoExpectedDate(d.toISOString().slice(0, 10));
    setPoNotes('Auto-generated from low-stock restocking suggestion');
    setPoItems(
      pendingReorderDraft.map((dItem) => ({
        productId: dItem.productId,
        productName: dItem.productName,
        qtyOrdered: Math.max(1, dItem.qtyOrdered),
        qtyReceived: 0,
        unitCost: Math.max(0, dItem.unitCost),
        lineTotal: Number((Math.max(1, dItem.qtyOrdered) * Math.max(0, dItem.unitCost)).toFixed(2)),
      }))
    );
    setPoModalOpen(true);
    onConsumeReorderDraft?.();
  }, [pendingReorderDraft, suppliers, setSubTab, setPoSupplierId, setPoExpectedDate, setPoNotes, setPoItems, setPoModalOpen, onConsumeReorderDraft]);

  const supplierBalances = useMemo(() => {
    return suppliers.map((s) => {
      const orders = purchaseOrders.filter((po) => po.supplierId === s.id && po.status !== 'cancelled');
      const totalOrdered = orders.reduce((sum, po) => sum + Number(po.totalCost || 0), 0);
      const totalPaidFromPos = orders.reduce((sum, po) => sum + Number(po.paidAmount || 0), 0);
      const unlinkedPayments = supplierPayments
        .filter((p) => p.supplierId === s.id && !p.poId)
        .reduce((sum, p) => sum + Number(p.amount || 0), 0);
      const totalPaid = totalPaidFromPos + unlinkedPayments;
      const balance = Math.max(0, Number((totalOrdered - totalPaid).toFixed(2)));
      return {
        supplier: s,
        ordersCount: orders.length,
        totalOrdered: Number(totalOrdered.toFixed(2)),
        totalPaid: Number(totalPaid.toFixed(2)),
        balance,
      };
    });
  }, [suppliers, purchaseOrders, supplierPayments]);

  const handleSaveSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isPharmacistOrAdmin) return;
    setSaving(true);
    const supId = generateDocId('sup');
    const now = serverTimestamp();
    const cleanData = {
      name: sanitizeString(supName, BLUEPRINT_LIMITS.productNameMax),
      contactPerson: sanitizeString(contactPerson, BLUEPRINT_LIMITS.displayNameMax),
      phone: sanitizeString(supPhone, BLUEPRINT_LIMITS.phoneMax),
      email: sanitizeString(supEmail, BLUEPRINT_LIMITS.emailMax),
      kraPin: sanitizeString(supKraPin, BLUEPRINT_LIMITS.kraPinMax),
      paymentTerms: sanitizeString(paymentTerms, 60),
      leadTimeDays: Math.max(0, Number(leadTimeDays) || 1),
      active: true,
    };

    const resetSupplierModal = () => {
      setSupModalOpen(false);
      setSupName('');
      setContactPerson('');
      setSupPhone('');
      setSupEmail('');
      setSupKraPin('');
    };

    const queueSupplierOffline = () => {
      if (!onQueueOfflineOp) {
        onNotify('Offline supplier queueing is unavailable right now.', 'error');
        return;
      }
      onQueueOfflineOp({
        id: generateDocId('qop'),
        type: 'supplier_create',
        createdAtIso: new Date().toISOString(),
        supplierId: supId,
        createdByUid: staff.uid,
        data: cleanData,
      });
      resetSupplierModal();
      onNotify(`Offline Mode: Supplier "${cleanData.name}" queued locally for sync.`, 'info');
    };

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queueSupplierOffline();
      setSaving(false);
      return;
    }

    try {
      await setDoc(scopedDoc(db, 'suppliers', supId), {
        ...cleanData,
        createdByUid: staff.uid,
        createdAt: now,
        updatedAt: now,
      });
      void logAuditEvent({
        action: 'supplier_created',
        category: 'supplier',
        summary: `Registered supplier ${cleanData.name}`,
        entityId: supId,
        staff,
      });
      resetSupplierModal();
      onNotify(`Added supplier ${cleanData.name}.`, 'success');
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queueSupplierOffline();
      } else {
        handleFirestoreError(error, OperationType.CREATE, `suppliers/${supId}`);
      }
    } finally {
      setSaving(false);
    }
  };

  const openNewPoModal = () => {
    setPoSupplierId(suppliers[0]?.id || '');
    const d = new Date();
    d.setDate(d.getDate() + 3);
    setPoExpectedDate(d.toISOString().slice(0, 10));
    setPoNotes('');
    const firstProd = products[0];
    setPoItems(
      firstProd
        ? [
            {
              productId: firstProd.id,
              productName: firstProd.brandName,
              qtyOrdered: 25,
              qtyReceived: 0,
              unitCost: Math.round(firstProd.defaultSellingPrice * 0.65),
              lineTotal: 25 * Math.round(firstProd.defaultSellingPrice * 0.65),
            },
          ]
        : []
    );
    setPoModalOpen(true);
  };

  const handleCreatePo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isPharmacistOrAdmin) return;
    const sup = suppliers.find((s) => s.id === poSupplierId);
    if (!sup || poItems.length === 0) {
      onNotify('Select a supplier and at least one product.', 'error');
      return;
    }

    setSaving(true);
    const poId = generateDocId('po');
    const poNumber = `PO-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const totalCost = Number(poItems.reduce((s, i) => s + i.lineTotal, 0).toFixed(2));
    const now = serverTimestamp();
    const resolvedBranch =
      branches.find((b) => b.id === activeBranchId) || { id: MAIN_BRANCH_ID, name: activeBranchName };
    const cleanItems = poItems.map((it) => ({ ...it, qtyReceived: 0 }));
    const cleanNotes = sanitizeString(poNotes, BLUEPRINT_LIMITS.poNotesMax);

    const queuePoOffline = () => {
      if (!onQueueOfflineOp) {
        onNotify('Offline purchase order queueing is unavailable right now.', 'error');
        return;
      }
      onQueueOfflineOp({
        id: generateDocId('qop'),
        type: 'po_create',
        createdAtIso: new Date().toISOString(),
        poId,
        poNumber,
        supplierId: sup.id,
        supplierName: sup.name,
        branchId: resolvedBranch.id,
        branchName: resolvedBranch.name,
        items: cleanItems,
        totalCost,
        expectedDate: poExpectedDate,
        notes: cleanNotes,
        createdByUid: staff.uid,
      });
      setPoModalOpen(false);
      onNotify(`Offline Mode: Purchase Order ${poNumber} queued locally for sync.`, 'info');
    };

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queuePoOffline();
      setSaving(false);
      return;
    }

    try {
      await setDoc(scopedDoc(db, 'purchaseOrders', poId), {
        poNumber,
        supplierId: sup.id,
        supplierName: sup.name,
        branchId: resolvedBranch.id,
        branchName: resolvedBranch.name,
        items: cleanItems,
        totalCost,
        paidAmount: 0,
        paymentStatus: 'unpaid',
        expectedDate: poExpectedDate,
        notes: cleanNotes,
        status: 'ordered',
        createdByUid: staff.uid,
        createdAt: now,
        updatedAt: now,
      });
      void logAuditEvent({
        action: 'po_created',
        category: 'supplier',
        summary: `Issued ${poNumber} to ${sup.name} (${formatKES(totalCost)})`,
        entityId: poId,
        staff,
        branchId: resolvedBranch.id,
      });
      void pushSystemNotification({
        category: 'purchase_order',
        severity: 'info',
        title: `Purchase Order ${poNumber} Issued`,
        message: `${sup.name} · ${poItems.length} line(s) · ${formatKES(totalCost)}`,
        entityId: poId,
        branchId: resolvedBranch.id,
        staff,
      });
      setPoModalOpen(false);
      onNotify(`Purchase Order ${poNumber} created & sent.`, 'success');
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queuePoOffline();
      } else {
        handleFirestoreError(error, OperationType.CREATE, `purchaseOrders/${poId}`);
      }
    } finally {
      setSaving(false);
    }
  };

  const openGrnModal = (po: PurchaseOrder) => {
    const nextYear = new Date();
    nextYear.setFullYear(nextYear.getFullYear() + 2);
    const defaultExp = nextYear.toISOString().slice(0, 10);

    setGrnOrder(po);
    setGrnLines(
      po.items.map((it, idx) => {
        const prod = products.find((p) => p.id === it.productId);
        const prior = Number(it.qtyReceived || 0);
        const remaining = Math.max(0, it.qtyOrdered - prior);
        return {
          productId: it.productId,
          productName: it.productName,
          orderedQty: it.qtyOrdered,
          priorReceived: prior,
          batchNumber: `GRN-${po.poNumber.slice(-4)}-${idx + 1}`,
          expiryDate: defaultExp,
          qtyReceived: remaining,
          unitCost: it.unitCost,
          sellingPrice: prod?.defaultSellingPrice || Math.round(it.unitCost * 1.35),
        };
      })
    );
  };

  const handleReceiveGrn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!grnOrder || !isPharmacistOrAdmin) return;
    if (!grnLines.some((line) => line.qtyReceived > 0)) {
      onNotify('Enter at least 1 received unit to complete Goods Received Note.', 'error');
      return;
    }
    for (const line of grnLines) {
      if (line.qtyReceived > 0 && !BLUEPRINT_LIMITS.expiryPattern.test(line.expiryDate)) {
        onNotify(`Invalid expiry date on ${line.productName}.`, 'error');
        return;
      }
    }

    setSaving(true);
    const updatedItems = grnOrder.items.map((orig, idx) => {
      const line = grnLines[idx];
      const deltaRecv = line && line.productId === orig.productId ? Math.max(0, Number(line.qtyReceived) || 0) : 0;
      const cumulativeRecv = Number(((orig.qtyReceived || 0) + deltaRecv).toFixed(2));
      return {
        ...orig,
        qtyReceived: cumulativeRecv,
      };
    });

    const allFullyReceived = updatedItems.every((it) => (it.qtyReceived || 0) >= it.qtyOrdered);
    const nextStatus = allFullyReceived ? 'received' : 'partially_received';
    const poBranchId = grnOrder.branchId || activeBranchId || MAIN_BRANCH_ID;
    const poBranchName =
      grnOrder.branchName ||
      branches.find((b) => b.id === poBranchId)?.name ||
      activeBranchName ||
      'Main Branch';
    const resolvedNotes =
      grnOrder.notes ||
      (allFullyReceived ? 'Goods received into FEFO batch inventory.' : 'Partial delivery received into FEFO inventory.');

    const batchesToCreate = grnLines
      .map((line, idx) => {
        if (line.qtyReceived <= 0) return null;
        return {
          batchId: generateDocId('bat'),
          productId: line.productId,
          batchNumber:
            sanitizeString(line.batchNumber, BLUEPRINT_LIMITS.batchNumberMax) ||
            `GRN-${grnOrder.poNumber.slice(-4)}-${idx + 1}`,
          expiryDate: line.expiryDate,
          qtyReceived: Math.max(1, Number(line.qtyReceived)),
          costPrice: Math.max(0, Number(line.unitCost) || 0),
          sellingPrice: Math.max(0, Number(line.sellingPrice) || 0),
          status: (daysUntilExpiry(line.expiryDate) <= 0 ? 'expired' : 'active') as 'active' | 'expired',
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

    const queueGrnOffline = () => {
      if (!onQueueOfflineOp) {
        onNotify('Offline GRN queueing is unavailable right now.', 'error');
        return;
      }
      onQueueOfflineOp({
        id: generateDocId('qop'),
        type: 'po_receive_grn',
        createdAtIso: new Date().toISOString(),
        poId: grnOrder.id,
        poNumber: grnOrder.poNumber,
        supplierId: grnOrder.supplierId,
        branchId: poBranchId,
        branchName: poBranchName,
        nextItems: updatedItems,
        nextStatus,
        allFullyReceived,
        notes: resolvedNotes,
        createdByUid: staff.uid,
        batchesToCreate,
      });
      onNotify(
        `Offline Mode: GRN for ${grnOrder.poNumber} queued locally & stocked for sale.`,
        'info'
      );
      setGrnOrder(null);
    };

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queueGrnOffline();
      setSaving(false);
      return;
    }

    const wb = writeBatch(db);
    const now = serverTimestamp();

    const poPatch: Record<string, unknown> = {
      items: updatedItems,
      status: nextStatus,
      notes: resolvedNotes,
      updatedAt: now,
    };
    if (allFullyReceived) {
      poPatch.receivedAt = now;
    }

    wb.update(scopedDoc(db, 'purchaseOrders', grnOrder.id), poPatch);

    for (const b of batchesToCreate) {
      wb.set(scopedDoc(db, 'batches', b.batchId), {
        productId: b.productId,
        batchNumber: b.batchNumber,
        expiryDate: b.expiryDate,
        qtyReceived: b.qtyReceived,
        qtyRemaining: b.qtyReceived,
        costPrice: b.costPrice,
        sellingPrice: b.sellingPrice,
        supplierId: grnOrder.supplierId,
        poId: grnOrder.id,
        branchId: poBranchId,
        branchName: poBranchName,
        status: b.status,
        createdByUid: staff.uid,
        receivedAt: now,
        updatedAt: now,
      });
    }

    try {
      await wb.commit();
      void logAuditEvent({
        action: allFullyReceived ? 'grn_received_full' : 'grn_received_partial',
        category: 'supplier',
        summary: `Received ${allFullyReceived ? 'full' : 'partial'} GRN for ${grnOrder.poNumber}`,
        entityId: grnOrder.id,
        details: `Branch: ${poBranchName}`,
        staff,
        branchId: poBranchId,
      });
      onNotify(
        `Committed ${allFullyReceived ? 'full' : 'partial'} GRN for ${grnOrder.poNumber} into FEFO batches.`,
        'success'
      );
      setGrnOrder(null);
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queueGrnOffline();
      } else {
        handleFirestoreError(error, OperationType.WRITE, `purchaseOrders/${grnOrder.id}`);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleCancelPo = async (po: PurchaseOrder) => {
    if (!isPharmacistOrAdmin) return;
    const queueCancelOffline = () => {
      if (!onQueueOfflineOp) {
        onNotify('Offline PO cancellation queueing is unavailable right now.', 'error');
        return;
      }
      onQueueOfflineOp({
        id: generateDocId('qop'),
        type: 'po_cancel',
        createdAtIso: new Date().toISOString(),
        poId: po.id,
        items: po.items,
        totalCost: po.totalCost,
        expectedDate: po.expectedDate || '',
        notes: po.notes || '',
      });
      onNotify(`Offline Mode: Cancelled ${po.poNumber} locally & queued for sync.`, 'info');
    };

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queueCancelOffline();
      return;
    }

    try {
      await updateDoc(scopedDoc(db, 'purchaseOrders', po.id), {
        items: po.items,
        totalCost: po.totalCost,
        expectedDate: po.expectedDate || '',
        notes: po.notes || '',
        status: 'cancelled',
        updatedAt: serverTimestamp(),
      });
      void logAuditEvent({
        action: 'po_cancelled',
        category: 'supplier',
        summary: `Cancelled ${po.poNumber} (${po.supplierName})`,
        entityId: po.id,
        staff,
      });
      onNotify(`Cancelled ${po.poNumber}.`, 'info');
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queueCancelOffline();
      } else {
        handleFirestoreError(error, OperationType.UPDATE, `purchaseOrders/${po.id}`);
      }
    }
  };

  const openPaymentModal = (presetSupplierId = '', presetPo?: PurchaseOrder) => {
    const supId = presetPo?.supplierId || presetSupplierId || suppliers[0]?.id || '';
    const outstanding = presetPo
      ? Math.max(0, Number((presetPo.totalCost - (presetPo.paidAmount || 0)).toFixed(2)))
      : 0;
    setPaySupplierId(supId);
    setPayPoId(presetPo?.id || '');
    setPayAmount(outstanding > 0 ? String(outstanding) : '');
    setPayMethod('bank');
    setPayRef('');
    setPayDate(toLocalDateKey(new Date()));
    setPayNotes('');
    setPaymentModalOpen(true);
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isPharmacistOrAdmin) return;
    const sup = suppliers.find((s) => s.id === paySupplierId);
    const amt = Number(payAmount);
    if (!sup || !Number.isFinite(amt) || amt <= 0) {
      onNotify('Select a supplier and enter a valid payment amount.', 'error');
      return;
    }

    const linkedPo = payPoId ? purchaseOrders.find((p) => p.id === payPoId) : undefined;
    setSaving(true);
    const payId = generateDocId('spay');
    const now = serverTimestamp();
    const roundedAmt = Number(amt.toFixed(2));
    const cleanRef = sanitizeString(payRef, 80);
    const cleanDate = BLUEPRINT_LIMITS.expiryPattern.test(payDate) ? payDate : toLocalDateKey(new Date());
    const cleanNotes = sanitizeString(payNotes, 300);
    const resolvedBranchId = linkedPo?.branchId || activeBranchId || MAIN_BRANCH_ID;

    const queuePaymentOffline = () => {
      if (!onQueueOfflineOp) {
        onNotify('Offline supplier payment queueing is unavailable right now.', 'error');
        return;
      }
      onQueueOfflineOp({
        id: generateDocId('qop'),
        type: 'supplier_payment',
        createdAtIso: new Date().toISOString(),
        paymentId: payId,
        supplierId: sup.id,
        supplierName: sup.name,
        ...(linkedPo ? { poId: linkedPo.id, poNumber: linkedPo.poNumber } : {}),
        amount: roundedAmt,
        paymentMethod: payMethod,
        reference: cleanRef,
        dateStr: cleanDate,
        notes: cleanNotes,
        branchId: resolvedBranchId,
        recordedByUid: staff.uid,
        recordedByName: staff.displayName,
      });
      setPaymentModalOpen(false);
      onNotify(
        `Offline Mode: Payment of ${formatKES(roundedAmt)} to ${sup.name} queued locally for sync.`,
        'info'
      );
    };

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queuePaymentOffline();
      setSaving(false);
      return;
    }

    const wb = writeBatch(db);
    wb.set(scopedDoc(db, 'supplierPayments', payId), {
      supplierId: sup.id,
      supplierName: sup.name,
      ...(linkedPo ? { poId: linkedPo.id, poNumber: linkedPo.poNumber } : {}),
      amount: roundedAmt,
      paymentMethod: payMethod,
      reference: cleanRef,
      dateStr: cleanDate,
      notes: cleanNotes,
      branchId: resolvedBranchId,
      recordedByUid: staff.uid,
      recordedByName: staff.displayName,
      createdAt: now,
    });

    if (linkedPo && linkedPo.status !== 'cancelled') {
      const nextPaid = Number(((linkedPo.paidAmount || 0) + amt).toFixed(2));
      const nextPayStatus = nextPaid >= linkedPo.totalCost - 0.01 ? 'paid' : 'partial';
      wb.update(scopedDoc(db, 'purchaseOrders', linkedPo.id), {
        paidAmount: nextPaid,
        paymentStatus: nextPayStatus,
        updatedAt: now,
      });
    }

    try {
      await wb.commit();
      void logAuditEvent({
        action: 'supplier_payment_recorded',
        category: 'supplier',
        summary: `Paid ${formatKES(amt)} to ${sup.name}${linkedPo ? ` (${linkedPo.poNumber})` : ''}`,
        entityId: payId,
        details: `Method: ${payMethod.toUpperCase()}${payRef ? ` · Ref ${payRef}` : ''}`,
        staff,
        branchId: linkedPo?.branchId || activeBranchId,
      });
      setPaymentModalOpen(false);
      onNotify(`Recorded payment of ${formatKES(amt)} to ${sup.name}.`, 'success');
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queuePaymentOffline();
      } else {
        handleFirestoreError(error, OperationType.WRITE, `supplierPayments/${payId}`);
      }
    } finally {
      setSaving(false);
    }
  };

  const inputCls =
    'w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600';

  return (
    <div className="space-y-5">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg overflow-x-auto">
          <button
            type="button"
            onClick={() => setSubTab('orders')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'orders'
                ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <ClipboardList className="w-3.5 h-3.5" />
            Purchase Orders &amp; GRN ({purchaseOrders.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('suppliers')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'suppliers'
                ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Truck className="w-3.5 h-3.5" />
            Suppliers Directory ({suppliers.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('payments')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'payments'
                ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Wallet className="w-3.5 h-3.5" />
            Payments &amp; Balances ({supplierPayments.length})
          </button>
        </div>

        {isPharmacistOrAdmin && (
          <div className="flex items-center gap-2">
            {subTab === 'suppliers' ? (
              <button
                type="button"
                onClick={() => setSupModalOpen(true)}
                className="inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                Add Supplier
              </button>
            ) : subTab === 'payments' ? (
              <button
                type="button"
                onClick={() => openPaymentModal()}
                className="inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                Record Payment
              </button>
            ) : (
              <button
                type="button"
                onClick={openNewPoModal}
                className="inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                Create Purchase Order
              </button>
            )}
          </div>
        )}
      </div>

      {subTab === 'orders' ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          {purchaseOrders.length === 0 ? (
            <div className="p-12 text-center text-xs text-slate-500 dark:text-slate-400">
              No purchase orders yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-3 px-4">PO Number</th>
                    <th className="py-3 px-4">Supplier</th>
                    <th className="py-3 px-4">Progress</th>
                    <th className="py-3 px-4 text-right">Total Cost</th>
                    <th className="py-3 px-4 text-right">Paid / Balance</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {purchaseOrders.map((po) => {
                    const orderedSum = po.items.reduce((s, it) => s + it.qtyOrdered, 0);
                    const receivedSum = po.items.reduce((s, it) => s + Number(it.qtyReceived || 0), 0);
                    const paid = Number(po.paidAmount || 0);
                    const balance = Math.max(0, Number((po.totalCost - paid).toFixed(2)));
                    return (
                      <tr key={po.id} className="hover:bg-blue-50/40 dark:hover:bg-blue-950/30">
                        <td className="py-3 px-4">
                          <div className="font-mono-num font-semibold text-blue-700 dark:text-blue-400">{po.poNumber}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
                            {formatTimestamp(po.createdAt)}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-900 dark:text-slate-100">{po.supplierName}</div>
                          {po.branchName && (
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">{po.branchName}</div>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono-num text-slate-600 dark:text-slate-400">
                          {receivedSum} / {orderedSum} units
                        </td>
                        <td className="py-3 px-4 text-right font-mono-num font-bold text-slate-900 dark:text-slate-100">
                          {formatKES(po.totalCost)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-num">
                          <div className="text-emerald-700 dark:text-emerald-400 font-semibold">{formatKES(paid)}</div>
                          {balance > 0 && po.status !== 'cancelled' && (
                            <div className="text-[11px] text-amber-700 dark:text-amber-400">
                              Due: {formatKES(balance)}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`font-semibold capitalize ${
                              po.status === 'received'
                                ? 'text-emerald-600'
                                : po.status === 'partially_received'
                                ? 'text-amber-600'
                                : po.status === 'ordered'
                                ? 'text-blue-700 dark:text-blue-400'
                                : po.status === 'cancelled'
                                ? 'text-red-600'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            {po.status.replace('_', ' ')}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                          {isPharmacistOrAdmin && (po.status === 'ordered' || po.status === 'partially_received') && (
                            <button
                              type="button"
                              onClick={() => openGrnModal(po)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {po.status === 'partially_received' ? 'Receive Balance' : 'Receive GRN'}
                            </button>
                          )}
                          {isPharmacistOrAdmin && po.status !== 'cancelled' && balance > 0.01 && (
                            <button
                              type="button"
                              onClick={() => openPaymentModal(po.supplierId, po)}
                              className="px-2.5 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 rounded-lg cursor-pointer"
                            >
                              Pay
                            </button>
                          )}
                          {isPharmacistOrAdmin && po.status === 'ordered' && (
                            <button
                              type="button"
                              onClick={() => handleCancelPo(po)}
                              className="px-2.5 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 border border-red-200 dark:border-red-800 rounded-lg cursor-pointer"
                            >
                              Cancel
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : subTab === 'payments' ? (
        <div className="space-y-5">
          {/* Supplier Payables Summary */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Supplier Account Balances
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-3 px-4">Supplier</th>
                    <th className="py-3 px-4 text-right">POs</th>
                    <th className="py-3 px-4 text-right">Total Billed</th>
                    <th className="py-3 px-4 text-right">Total Paid</th>
                    <th className="py-3 px-4 text-right">Outstanding</th>
                    <th className="py-3 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {supplierBalances.map((row) => (
                    <tr key={row.supplier.id}>
                      <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100">
                        {row.supplier.name}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num text-slate-600 dark:text-slate-400">
                        {row.ordersCount}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num text-slate-900 dark:text-slate-100">
                        {formatKES(row.totalOrdered)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num text-emerald-700 dark:text-emerald-400">
                        {formatKES(row.totalPaid)}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono-num font-bold ${
                          row.balance > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-slate-500'
                        }`}
                      >
                        {formatKES(row.balance)}
                      </td>
                      <td className="py-3 px-4 text-right">
                        {isPharmacistOrAdmin && (
                          <button
                            type="button"
                            onClick={() => openPaymentModal(row.supplier.id)}
                            className="px-2.5 py-1 text-[11px] font-semibold text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 rounded-md cursor-pointer"
                          >
                            Record Payment
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Payments Audit Ledger */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Supplier Payment Ledger ({supplierPayments.length})
              </h3>
            </div>
            {supplierPayments.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-500 dark:text-slate-400">
                No supplier payments recorded yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                      <th className="py-3 px-4">Date</th>
                      <th className="py-3 px-4">Supplier &amp; PO</th>
                      <th className="py-3 px-4">Method &amp; Ref</th>
                      <th className="py-3 px-4">Recorded By</th>
                      <th className="py-3 px-4 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {supplierPayments.map((pay) => (
                      <tr key={pay.id}>
                        <td className="py-3 px-4 font-mono-num text-slate-600 dark:text-slate-400">{pay.dateStr}</td>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">{pay.supplierName}</div>
                          {pay.poNumber && (
                            <div className="text-[11px] font-mono-num text-blue-700 dark:text-blue-400">{pay.poNumber}</div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-700 dark:text-slate-300 uppercase">
                          {pay.paymentMethod} {pay.reference ? `· ${pay.reference}` : ''}
                        </td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-400">{pay.recordedByName}</td>
                        <td className="py-3 px-4 text-right font-mono-num font-bold text-emerald-700 dark:text-emerald-400">
                          {formatKES(pay.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          {suppliers.length === 0 ? (
            <div className="p-12 text-center text-xs text-slate-500 dark:text-slate-400">
              {resolveIndustryDefinition(industryId).id === 'pharmacy'
                ? 'No pharmaceutical suppliers registered.'
                : 'No suppliers registered yet.'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-3 px-4">Supplier Name</th>
                    <th className="py-3 px-4">Contact</th>
                    <th className="py-3 px-4">KRA PIN</th>
                    <th className="py-3 px-4">Terms</th>
                    <th className="py-3 px-4 text-right">Lead Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {suppliers.map((s) => (
                    <tr key={s.id} className="hover:bg-blue-50/40 dark:hover:bg-blue-950/30">
                      <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100">{s.name}</td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-400">
                        {s.contactPerson || '—'} · <span className="font-mono-num">{s.phone}</span>
                      </td>
                      <td className="py-3 px-4 font-mono-num text-slate-600 dark:text-slate-400">{s.kraPin || '—'}</td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-400">{s.paymentTerms || '—'}</td>
                      <td className="py-3 px-4 text-right font-mono-num text-slate-800 dark:text-slate-200">{s.leadTimeDays} days</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Add Supplier Modal */}
      {supModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleSaveSupplier} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-md overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Add Pharmaceutical Supplier</h3>
              <button type="button" onClick={() => setSupModalOpen(false)} className="p-1.5 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Supplier Company Name *</label>
                <input type="text" required value={supName} onChange={(e) => setSupName(e.target.value)} className={inputCls} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Contact Person</label>
                  <input type="text" value={contactPerson} onChange={(e) => setContactPerson(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Phone *</label>
                  <input type="text" required value={supPhone} onChange={(e) => setSupPhone(e.target.value)} className={inputCls} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Email</label>
                  <input type="email" value={supEmail} onChange={(e) => setSupEmail(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">KRA PIN</label>
                  <input type="text" value={supKraPin} onChange={(e) => setSupKraPin(e.target.value)} className={`${inputCls} font-mono-num`} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Payment Terms</label>
                  <input type="text" value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Lead Time (Days) *</label>
                  <input type="number" min={0} required value={leadTimeDays} onChange={(e) => setLeadTimeDays(Number(e.target.value))} className={`${inputCls} font-mono-num`} />
                </div>
              </div>
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
              <button type="button" onClick={() => setSupModalOpen(false)} className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer">
                {saving ? 'Saving…' : 'Save Supplier'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create PO Modal */}
      {poModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleCreatePo} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Create Supplier Purchase Order</h3>
              <button type="button" onClick={() => setPoModalOpen(false)} className="p-1.5 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 overflow-y-auto text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Supplier *</label>
                  <select required value={poSupplierId} onChange={(e) => setPoSupplierId(e.target.value)} className={inputCls}>
                    <option value="">Select supplier…</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Expected Delivery Date</label>
                  <input type="date" value={poExpectedDate} onChange={(e) => setPoExpectedDate(e.target.value)} className={`${inputCls} font-mono-num`} />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex justify-between items-center">
                  <label className="font-semibold text-slate-700 dark:text-slate-300">Order Lines</label>
                  <button
                    type="button"
                    onClick={() => {
                      const prod = products[0];
                      if (!prod) return;
                      const cost = Math.round(prod.defaultSellingPrice * 0.65);
                      setPoItems((prev) => [
                        ...prev,
                        { productId: prod.id, productName: prod.brandName, qtyOrdered: 20, qtyReceived: 0, unitCost: cost, lineTotal: 20 * cost },
                      ]);
                    }}
                    className="font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    + Add Line
                  </button>
                </div>

                {poItems.map((it, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5">
                    <select
                      value={it.productId}
                      onChange={(e) => {
                        const prod = products.find((p) => p.id === e.target.value);
                        if (!prod) return;
                        const cost = Math.round(prod.defaultSellingPrice * 0.65);
                        setPoItems((prev) =>
                          prev.map((line, i) =>
                            i === idx
                              ? { ...line, productId: prod.id, productName: prod.brandName, unitCost: cost, lineTotal: line.qtyOrdered * cost }
                              : line
                          )
                        );
                      }}
                      className="col-span-5 px-2 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
                    >
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>{p.brandName}</option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={1}
                      value={it.qtyOrdered}
                      onChange={(e) => {
                        const qty = Math.max(1, Number(e.target.value) || 1);
                        setPoItems((prev) =>
                          prev.map((line, i) => (i === idx ? { ...line, qtyOrdered: qty, lineTotal: qty * line.unitCost } : line))
                        );
                      }}
                      className="col-span-2 px-2 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md font-mono-num text-center text-slate-900 dark:text-slate-100"
                    />
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={it.unitCost}
                      onChange={(e) => {
                        const cost = Math.max(0, Number(e.target.value) || 0);
                        setPoItems((prev) =>
                          prev.map((line, i) => (i === idx ? { ...line, unitCost: cost, lineTotal: line.qtyOrdered * cost } : line))
                        );
                      }}
                      className="col-span-2 px-2 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md font-mono-num text-right text-slate-900 dark:text-slate-100"
                    />
                    <div className="col-span-2 text-right font-mono-num font-semibold text-slate-800 dark:text-slate-200">
                      {formatKES(it.lineTotal)}
                    </div>
                    <button
                      type="button"
                      onClick={() => setPoItems((prev) => prev.filter((_, i) => i !== idx))}
                      className="col-span-1 flex justify-center text-slate-400 hover:text-red-600 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Order Notes</label>
                <textarea rows={2} value={poNotes} onChange={(e) => setPoNotes(e.target.value)} className={inputCls} />
              </div>
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="text-xs font-bold text-slate-900 dark:text-slate-100 font-mono-num">
                Total Order: {formatKES(poItems.reduce((s, i) => s + i.lineTotal, 0))}
              </div>
              <div className="flex gap-3">
                <button type="button" onClick={() => setPoModalOpen(false)} className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer">
                  Cancel
                </button>
                <button type="submit" disabled={saving} className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer">
                  {saving ? 'Issuing…' : 'Issue Purchase Order'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Receive Goods (Partial or Full GRN) Modal */}
      {grnOrder && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleReceiveGrn} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Goods Received Note — {grnOrder.poNumber}</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">Supports partial or full delivery. Remaining ordered quantities stay open if partially received.</p>
              </div>
              <button type="button" onClick={() => setGrnOrder(null)} className="p-1.5 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 overflow-y-auto text-xs">
              {grnLines.map((line, idx) => (
                <div key={idx} className="border border-slate-200 dark:border-slate-700 rounded-lg p-3 space-y-2 bg-slate-50 dark:bg-slate-800">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">{line.productName}</div>
                    <div className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                      Ordered: {line.orderedQty} · Previously Recv: {line.priorReceived}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    <div>
                      <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-0.5">Batch # *</label>
                      <input
                        type="text"
                        required
                        value={line.batchNumber}
                        onChange={(e) =>
                          setGrnLines((prev) => prev.map((l, i) => (i === idx ? { ...l, batchNumber: e.target.value } : l)))
                        }
                        className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md font-mono-num text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-0.5">Expiry Date *</label>
                      <input
                        type="date"
                        required
                        value={line.expiryDate}
                        onChange={(e) =>
                          setGrnLines((prev) => prev.map((l, i) => (i === idx ? { ...l, expiryDate: e.target.value } : l)))
                        }
                        className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md font-mono-num text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-0.5">Qty Recv Now *</label>
                      <input
                        type="number"
                        min={0}
                        required
                        value={line.qtyReceived}
                        onChange={(e) =>
                          setGrnLines((prev) => prev.map((l, i) => (i === idx ? { ...l, qtyReceived: Number(e.target.value) || 0 } : l)))
                        }
                        className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md font-mono-num text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-0.5">Cost (KES)</label>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={line.unitCost}
                        onChange={(e) =>
                          setGrnLines((prev) => prev.map((l, i) => (i === idx ? { ...l, unitCost: Number(e.target.value) || 0 } : l)))
                        }
                        className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md font-mono-num text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-0.5">Retail (KES)</label>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={line.sellingPrice}
                        onChange={(e) =>
                          setGrnLines((prev) => prev.map((l, i) => (i === idx ? { ...l, sellingPrice: Number(e.target.value) || 0 } : l)))
                        }
                        className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md font-mono-num text-slate-900 dark:text-slate-100"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
              <button type="button" onClick={() => setGrnOrder(null)} className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer">
                {saving ? 'Receiving…' : 'Confirm GRN & Create Batches'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Record Supplier Payment Modal */}
      {paymentModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleRecordPayment} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-md overflow-hidden shadow-xl">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Record Supplier Payment</h3>
              <button type="button" onClick={() => setPaymentModalOpen(false)} className="p-1.5 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Supplier *</label>
                <select
                  required
                  value={paySupplierId}
                  onChange={(e) => {
                    setPaySupplierId(e.target.value);
                    setPayPoId('');
                  }}
                  className={inputCls}
                >
                  <option value="">Select supplier…</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Apply to Purchase Order (Optional)</label>
                <select value={payPoId} onChange={(e) => setPayPoId(e.target.value)} className={inputCls}>
                  <option value="">General Account Payment</option>
                  {purchaseOrders
                    .filter((po) => po.supplierId === paySupplierId && po.status !== 'cancelled')
                    .map((po) => (
                      <option key={po.id} value={po.id}>
                        {po.poNumber} · Due {formatKES(Math.max(0, po.totalCost - (po.paidAmount || 0)))}
                      </option>
                    ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Amount (KES) *</label>
                  <input
                    type="number"
                    min={1}
                    step="0.01"
                    required
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    className={`${inputCls} font-mono-num`}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Payment Method *</label>
                  <select value={payMethod} onChange={(e) => setPayMethod(e.target.value as 'cash' | 'mpesa' | 'bank')} className={inputCls}>
                    <option value="bank">Bank / EFT</option>
                    <option value="mpesa">M-Pesa Paybill</option>
                    <option value="cash">Cash</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Reference / Cheque #</label>
                  <input type="text" value={payRef} onChange={(e) => setPayRef(e.target.value)} className={`${inputCls} font-mono-num`} />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Payment Date *</label>
                  <input type="date" required value={payDate} onChange={(e) => setPayDate(e.target.value)} className={`${inputCls} font-mono-num`} />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Notes</label>
                <input type="text" value={payNotes} onChange={(e) => setPayNotes(e.target.value)} className={inputCls} />
              </div>
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
              <button type="button" onClick={() => setPaymentModalOpen(false)} className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer">
                {saving ? 'Recording…' : 'Confirm Payment'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
