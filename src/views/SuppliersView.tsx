import React, { useState } from 'react';
import { doc, serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import { CheckCircle2, ClipboardList, Plus, Trash2, Truck, X } from 'lucide-react';
import { daysUntilExpiry, formatKES, formatTimestamp, generateDocId, sanitizeString } from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { useSessionState } from '../lib/sessionProgress';
import {
  BLUEPRINT_LIMITS,
  Product,
  PurchaseOrder,
  PurchaseOrderItem,
  StaffMember,
  Supplier,
} from '../types/pharmacy';

interface SuppliersViewProps {
  staff: StaffMember;
  suppliers: Supplier[];
  purchaseOrders: PurchaseOrder[];
  products: Product[];
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

interface GrnLine {
  productId: string;
  productName: string;
  batchNumber: string;
  expiryDate: string;
  qtyReceived: number;
  unitCost: number;
  sellingPrice: number;
}

export const SuppliersView: React.FC<SuppliersViewProps> = ({
  staff,
  suppliers,
  purchaseOrders,
  products,
  onNotify,
}) => {
  const [subTab, setSubTab] = useSessionState<'orders' | 'suppliers'>('sup_sub_tab', 'orders');
  const [supModalOpen, setSupModalOpen] = useSessionState<boolean>('sup_modal_open', false);
  const [poModalOpen, setPoModalOpen] = useSessionState<boolean>('sup_po_modal_open', false);
  const [grnOrder, setGrnOrder] = useSessionState<PurchaseOrder | null>('sup_grn_order', null);
  const [grnLines, setGrnLines] = useSessionState<GrnLine[]>('sup_grn_lines', []);
  const [saving, setSaving] = useState(false);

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

  const handleSaveSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isPharmacistOrAdmin) return;
    setSaving(true);
    const supId = generateDocId('sup');
    const now = serverTimestamp();

    try {
      await setDoc(doc(db, 'suppliers', supId), {
        name: sanitizeString(supName, BLUEPRINT_LIMITS.productNameMax),
        contactPerson: sanitizeString(contactPerson, BLUEPRINT_LIMITS.displayNameMax),
        phone: sanitizeString(supPhone, BLUEPRINT_LIMITS.phoneMax),
        email: sanitizeString(supEmail, BLUEPRINT_LIMITS.emailMax),
        kraPin: sanitizeString(supKraPin, BLUEPRINT_LIMITS.kraPinMax),
        paymentTerms: sanitizeString(paymentTerms, 60),
        leadTimeDays: Math.max(0, Number(leadTimeDays) || 1),
        active: true,
        createdByUid: staff.uid,
        createdAt: now,
        updatedAt: now,
      });
      setSupModalOpen(false);
      setSupName('');
      setContactPerson('');
      setSupPhone('');
      setSupEmail('');
      setSupKraPin('');
      onNotify(`Added supplier ${supName}.`, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `suppliers/${supId}`);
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
    const totalCost = poItems.reduce((s, i) => s + i.lineTotal, 0);
    const now = serverTimestamp();

    try {
      await setDoc(doc(db, 'purchaseOrders', poId), {
        poNumber,
        supplierId: sup.id,
        supplierName: sup.name,
        items: poItems,
        totalCost: Number(totalCost.toFixed(2)),
        expectedDate: poExpectedDate,
        notes: sanitizeString(poNotes, BLUEPRINT_LIMITS.poNotesMax),
        status: 'ordered',
        createdByUid: staff.uid,
        createdAt: now,
        updatedAt: now,
      });
      setPoModalOpen(false);
      onNotify(`Purchase Order ${poNumber} created & sent.`, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `purchaseOrders/${poId}`);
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
        return {
          productId: it.productId,
          productName: it.productName,
          batchNumber: `GRN-${po.poNumber.slice(-4)}-${idx + 1}`,
          expiryDate: defaultExp,
          qtyReceived: it.qtyOrdered,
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
    const wb = writeBatch(db);
    const now = serverTimestamp();

    wb.update(doc(db, 'purchaseOrders', grnOrder.id), {
      status: 'received',
      receivedAt: now,
      notes: grnOrder.notes || 'Goods received into FEFO batch inventory.',
      updatedAt: now,
    });

    for (let idx = 0; idx < grnLines.length; idx += 1) {
      const line = grnLines[idx];
      if (line.qtyReceived <= 0) continue;
      const batId = generateDocId('bat');
      const cleanBatchNum =
        sanitizeString(line.batchNumber, BLUEPRINT_LIMITS.batchNumberMax) ||
        `GRN-${grnOrder.poNumber.slice(-4)}-${idx + 1}`;
      wb.set(doc(db, 'batches', batId), {
        productId: line.productId,
        batchNumber: cleanBatchNum,
        expiryDate: line.expiryDate,
        qtyReceived: Math.max(1, Number(line.qtyReceived)),
        qtyRemaining: Math.max(1, Number(line.qtyReceived)),
        costPrice: Math.max(0, Number(line.unitCost) || 0),
        sellingPrice: Math.max(0, Number(line.sellingPrice) || 0),
        supplierId: grnOrder.supplierId,
        poId: grnOrder.id,
        status: daysUntilExpiry(line.expiryDate) <= 0 ? 'expired' : 'active',
        createdByUid: staff.uid,
        receivedAt: now,
        updatedAt: now,
      });
    }

    try {
      await wb.commit();
      onNotify(`Received ${grnOrder.poNumber} into live FEFO batches.`, 'success');
      setGrnOrder(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `purchaseOrders/${grnOrder.id}`);
    } finally {
      setSaving(false);
    }
  };

  const handleCancelPo = async (po: PurchaseOrder) => {
    if (!isPharmacistOrAdmin) return;
    try {
      await updateDoc(doc(db, 'purchaseOrders', po.id), {
        items: po.items,
        totalCost: po.totalCost,
        expectedDate: po.expectedDate || '',
        notes: po.notes || '',
        status: 'cancelled',
        updatedAt: serverTimestamp(),
      });
      onNotify(`Cancelled ${po.poNumber}.`, 'info');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `purchaseOrders/${po.id}`);
    }
  };

  const inputCls =
    'w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600';

  return (
    <div className="space-y-5">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
          <button
            type="button"
            onClick={() => setSubTab('orders')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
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
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
              subTab === 'suppliers'
                ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Truck className="w-3.5 h-3.5" />
            Suppliers Directory ({suppliers.length})
          </button>
        </div>

        {isPharmacistOrAdmin && (
          <div className="flex items-center gap-2">
            {subTab === 'suppliers' ? (
              <button
                type="button"
                onClick={() => setSupModalOpen(true)}
                className="inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Add Supplier
              </button>
            ) : (
              <button
                type="button"
                onClick={openNewPoModal}
                className="inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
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
                    <th className="py-3 px-4">Items</th>
                    <th className="py-3 px-4 text-right">Total Cost (KES)</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Created</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {purchaseOrders.map((po) => (
                    <tr key={po.id} className="hover:bg-blue-50/40 dark:hover:bg-blue-950/30">
                      <td className="py-3 px-4 font-mono-num font-semibold text-blue-700 dark:text-blue-400">{po.poNumber}</td>
                      <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100">{po.supplierName}</td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-400">{po.items.length} line items</td>
                      <td className="py-3 px-4 text-right font-mono-num font-bold text-slate-900 dark:text-slate-100">
                        {formatKES(po.totalCost)}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`font-semibold capitalize ${
                            po.status === 'received'
                              ? 'text-emerald-600'
                              : po.status === 'ordered'
                              ? 'text-blue-700 dark:text-blue-400'
                              : po.status === 'cancelled'
                              ? 'text-red-600'
                              : 'text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {po.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono-num text-slate-500 dark:text-slate-400">{formatTimestamp(po.createdAt)}</td>
                      <td className="py-3 px-4 text-right space-x-2">
                        {isPharmacistOrAdmin && po.status === 'ordered' && (
                          <>
                            <button
                              type="button"
                              onClick={() => openGrnModal(po)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Receive Goods (GRN)
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCancelPo(po)}
                              className="px-2.5 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 border border-red-200 dark:border-red-800 rounded-lg cursor-pointer"
                            >
                              Cancel
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          {suppliers.length === 0 ? (
            <div className="p-12 text-center text-xs text-slate-500 dark:text-slate-400">
              No pharmaceutical suppliers registered.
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
                        { productId: prod.id, productName: prod.brandName, qtyOrdered: 20, unitCost: cost, lineTotal: 20 * cost },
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

      {/* Receive Goods (GRN) Modal */}
      {grnOrder && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleReceiveGrn} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Goods Received Note — {grnOrder.poNumber}</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">Confirm batch numbers and expiry dates to commit into FEFO stock.</p>
              </div>
              <button type="button" onClick={() => setGrnOrder(null)} className="p-1.5 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 overflow-y-auto text-xs">
              {grnLines.map((line, idx) => (
                <div key={idx} className="border border-slate-200 dark:border-slate-700 rounded-lg p-3 space-y-2 bg-slate-50 dark:bg-slate-800">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">{line.productName}</div>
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
                      <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-0.5">Qty Recv *</label>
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
    </div>
  );
};
