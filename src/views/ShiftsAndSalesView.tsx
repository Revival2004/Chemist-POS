import React, { useMemo, useState } from 'react';
import { doc, serverTimestamp, updateDoc, writeBatch } from 'firebase/firestore';
import { Download, Printer, Receipt, RotateCcw, Search, ShieldCheck, Wallet, X } from 'lucide-react';
import { downloadExcelCsv, formatKES, formatTimestamp, generateDocId, isBatchSellable } from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { useSessionState } from '../lib/sessionProgress';
import { InventoryBatch, Product, Sale, Shift, StaffMember, StoreSettings } from '../types/pharmacy';

interface ShiftsAndSalesViewProps {
  staff: StaffMember;
  settings?: StoreSettings;
  shifts: Shift[];
  activeShift: Shift | null;
  sales: Sale[];
  batches: InventoryBatch[];
  products?: Product[];
  onOpenShiftModal: () => void;
  onPrintSale: (sale: Sale) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

export const ShiftsAndSalesView: React.FC<ShiftsAndSalesViewProps> = ({
  staff,
  settings,
  shifts,
  activeShift,
  sales,
  batches,
  products = [],
  onOpenShiftModal,
  onPrintSale,
  onNotify,
}) => {
  const [subTab, setSubTab] = useSessionState<'sales' | 'shifts' | 'controlled'>('shf_sub_tab', 'sales');
  const [search, setSearch] = useSessionState<string>('shf_search', '');
  const [inspectSale, setInspectSale] = useSessionState<Sale | null>('shf_inspect_sale', null);
  const [closeShiftOpen, setCloseShiftOpen] = useSessionState<boolean>('shf_close_open', false);
  const [countedCash, setCountedCash] = useSessionState<string>('shf_counted_cash', '');
  const [closeNotes, setCloseNotes] = useSessionState<string>('shf_close_notes', '');
  const [restockOnRefund, setRestockOnRefund] = useSessionState<boolean>('shf_restock_refund', true);
  const [submitting, setSubmitting] = useState(false);

  const isPharmacistOrAdmin = staff.role === 'admin' || staff.role === 'pharmacist';

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    products.forEach((p) => map.set(p.id, p));
    return map;
  }, [products]);

  const controlledEntries = useMemo(() => {
    const rows: Array<{
      sale: Sale;
      drugName: string;
      genericName: string;
      batchNumber: string;
      qty: number;
      lineTotal: number;
      isControlled: boolean;
      dosageLabel: string;
    }> = [];
    for (const s of sales) {
      if (s.status === 'refunded') continue;
      for (const item of s.items) {
        const prod = productMap.get(item.productId);
        const isCtrl = Boolean(prod?.isControlled);
        const isRx = Boolean(prod?.isRxRequired || s.rxId);
        if (isCtrl || isRx) {
          rows.push({
            sale: s,
            drugName: item.name,
            genericName: item.genericName,
            batchNumber: item.batchNumber,
            qty: item.qty,
            lineTotal: item.lineTotal,
            isControlled: isCtrl,
            dosageLabel: item.dosageLabel || 'Dispensed at counter',
          });
        }
      }
    }
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.drugName.toLowerCase().includes(q) ||
        r.batchNumber.toLowerCase().includes(q) ||
        r.sale.receiptNumber.toLowerCase().includes(q) ||
        (r.sale.patientName || '').toLowerCase().includes(q)
    );
  }, [sales, productMap, search]);

  const filteredSales = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sales;
    return sales.filter(
      (s) =>
        s.receiptNumber.toLowerCase().includes(q) ||
        (s.patientName || '').toLowerCase().includes(q) ||
        s.cashierName.toLowerCase().includes(q)
    );
  }, [sales, search]);

  const handleExportCsv = () => {
    const pharmacyName = settings?.pharmacyName || 'BlueCross POS';
    const branchName = settings?.branchName || 'Main Branch';
    const dateSlug = new Date().toISOString().slice(0, 10);

    if (subTab === 'sales') {
      let sumVat = 0;
      let sumGrand = 0;
      const rows = filteredSales.map((s) => {
        if (s.status !== 'refunded') {
          sumVat += s.vatTotal;
          sumGrand += s.grandTotal;
        }
        return [
          s.receiptNumber,
          formatTimestamp(s.createdAt),
          s.patientName || 'Walk-in',
          s.cashierName,
          s.payments.map((p) => `${p.method.toUpperCase()} ${p.amount.toFixed(2)}`).join(' | '),
          s.vatTotal.toFixed(2),
          s.grandTotal.toFixed(2),
          s.status.toUpperCase(),
        ];
      });
      downloadExcelCsv({
        filename: `bluecross-sales-ledger-${dateSlug}.csv`,
        reportTitle: 'COUNTER SALES LEDGER',
        pharmacyName,
        branchName,
        filterLabel: search.trim() ? `Search: ${search.trim()}` : 'All Recorded Sales',
        summaryRows: [
          ['Receipts Exported', filteredSales.length],
          ['Included VAT (KES)', sumVat.toFixed(2)],
          ['Net Sales Total (KES)', sumGrand.toFixed(2)],
        ],
        headers: ['Receipt #', 'Date', 'Patient', 'Cashier', 'Payment Methods', 'VAT (KES)', 'Total (KES)', 'Status'],
        rows,
        totalsRow: ['TOTAL', '', '', '', '', sumVat.toFixed(2), sumGrand.toFixed(2), ''],
      });
    } else if (subTab === 'controlled') {
      const totalUnits = controlledEntries.reduce((s, r) => s + r.qty, 0);
      downloadExcelCsv({
        filename: `bluecross-dispensing-register-${dateSlug}.csv`,
        reportTitle: 'RX & CONTROLLED MEDICINES DISPENSING REGISTER',
        pharmacyName,
        branchName,
        filterLabel: search.trim() ? `Search: ${search.trim()}` : 'All Dispensed Rx/Controlled Records',
        summaryRows: [
          ['Register Entries', controlledEntries.length],
          ['Total Units Dispensed', totalUnits],
        ],
        headers: ['Receipt #', 'Date & Time', 'Schedule', 'Medicine', 'Generic', 'Batch #', 'Qty', 'Patient', 'Dispensed By', 'Dosage'],
        rows: controlledEntries.map((r) => [
          r.sale.receiptNumber,
          formatTimestamp(r.sale.createdAt),
          r.isControlled ? 'CONTROLLED' : 'RX',
          r.drugName,
          r.genericName,
          r.batchNumber,
          r.qty,
          r.sale.patientName || 'Walk-in',
          r.sale.cashierName,
          r.dosageLabel,
        ]),
        totalsRow: ['TOTAL', '', '', '', '', '', totalUnits, '', '', ''],
      });
    } else {
      let sumFloat = 0;
      let sumExpected = 0;
      let sumCounted = 0;
      let sumVariance = 0;
      const rows = shifts.map((sh) => {
        sumFloat += sh.openingFloat;
        sumExpected += sh.expectedCash;
        sumCounted += sh.countedCash ?? 0;
        sumVariance += sh.variance ?? 0;
        return [
          sh.staffName,
          formatTimestamp(sh.openedAt),
          sh.openingFloat.toFixed(2),
          sh.expectedCash.toFixed(2),
          sh.countedCash !== undefined ? sh.countedCash.toFixed(2) : '',
          sh.variance !== undefined ? sh.variance.toFixed(2) : '',
          sh.status.toUpperCase(),
        ];
      });
      downloadExcelCsv({
        filename: `bluecross-shifts-${dateSlug}.csv`,
        reportTitle: 'REGISTER SHIFTS & CASH RECONCILIATION',
        pharmacyName,
        branchName,
        filterLabel: 'All Recorded Shifts',
        summaryRows: [
          ['Shifts Recorded', shifts.length],
          ['Total Expected Cash (KES)', sumExpected.toFixed(2)],
          ['Total Variance (KES)', sumVariance.toFixed(2)],
        ],
        headers: ['Staff', 'Opened', 'Opening Float (KES)', 'Expected Cash (KES)', 'Counted Cash (KES)', 'Variance (KES)', 'Status'],
        rows,
        totalsRow: ['TOTAL', '', sumFloat.toFixed(2), sumExpected.toFixed(2), sumCounted.toFixed(2), sumVariance.toFixed(2), ''],
      });
    }
  };

  const handleCloseShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeShift) return;
    const counted = Math.max(0, Number(countedCash) || 0);
    const variance = Number((counted - activeShift.expectedCash).toFixed(2));
    setSubmitting(true);

    try {
      await updateDoc(doc(db, 'shifts', activeShift.id), {
        countedCash: counted,
        variance,
        notes: closeNotes.trim().slice(0, 300),
        status: 'closed',
        closedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setCloseShiftOpen(false);
      setCountedCash('');
      setCloseNotes('');
      onNotify(`Shift closed. Variance: ${formatKES(variance)}.`, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `shifts/${activeShift.id}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRefundSale = async (sale: Sale) => {
    if (!isPharmacistOrAdmin || sale.status === 'refunded') return;
    setSubmitting(true);
    const wb = writeBatch(db);
    const now = serverTimestamp();

    wb.update(doc(db, 'sales', sale.id), {
      status: 'refunded',
      updatedAt: now,
    });

    if (restockOnRefund) {
      const batchRestockMap = new Map<string, { batch: InventoryBatch; qty: number; productName: string }>();
      for (const item of sale.items) {
        const batch = batches.find((b) => b.id === item.batchId);
        if (!batch) continue;
        if (batch.status === 'expired') continue;
        const expDays = new Date(`${batch.expiryDate}T23:59:59`).getTime() - Date.now();
        if (expDays <= 0 && !isBatchSellable(batch)) continue;
        const prev = batchRestockMap.get(batch.id);
        batchRestockMap.set(batch.id, {
          batch,
          qty: (prev?.qty || 0) + item.qty,
          productName: item.name,
        });
      }

      batchRestockMap.forEach(({ batch, qty, productName }, batchId) => {
        const nextQty = Math.min(batch.qtyReceived, Number((batch.qtyRemaining + qty).toFixed(2)));
        const actualDelta = Number((nextQty - batch.qtyRemaining).toFixed(2));
        if (actualDelta > 0) {
          wb.update(doc(db, 'batches', batchId), {
            qtyRemaining: nextQty,
            updatedAt: now,
          });
          const adjId = generateDocId('adj');
          wb.set(doc(db, 'stockAdjustments', adjId), {
            productId: batch.productId,
            productName,
            batchId,
            batchNumber: batch.batchNumber,
            qtyDelta: actualDelta,
            reason: 'return_restock',
            notes: `Refunded receipt ${sale.receiptNumber}`,
            performedByUid: staff.uid,
            performedByName: staff.displayName,
            createdAt: now,
          });
        }
      });
    }

    try {
      await wb.commit();
      setInspectSale(null);
      onNotify(`Receipt ${sale.receiptNumber} refunded.`, 'info');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `sales/${sale.id}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Active Shift Summary Strip */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        {activeShift ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-6 flex-1">
              <div>
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Active Shift Cashier</div>
                <div className="text-sm font-bold text-slate-900 dark:text-slate-100 mt-0.5">{activeShift.staffName}</div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">{activeShift.salesCount} sales</div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Opening Float</div>
                <div className="font-mono-num text-sm font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                  {formatKES(activeShift.openingFloat)}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Expected Drawer Cash</div>
                <div className="font-mono-num text-sm font-bold text-blue-700 dark:text-blue-400 mt-0.5">
                  {formatKES(activeShift.expectedCash)}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">M-Pesa / Card</div>
                <div className="font-mono-num text-sm font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                  {formatKES(activeShift.mpesaSales + activeShift.cardSales)}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Insurance / SHA</div>
                <div className="font-mono-num text-sm font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                  {formatKES(activeShift.insuranceSales)}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setCountedCash(String(activeShift.expectedCash));
                setCloseShiftOpen(true);
              }}
              className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Close &amp; Reconcile Shift
            </button>
          </>
        ) : (
          <div className="w-full flex items-center justify-between gap-4">
            <div className="text-sm font-bold text-slate-900 dark:text-slate-100">Shift Closed</div>
            <button
              type="button"
              onClick={onOpenShiftModal}
              className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
            >
              Open Shift
            </button>
          </div>
        )}
      </div>

      {/* Tabs + Search */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg overflow-x-auto">
          <button
            type="button"
            onClick={() => setSubTab('sales')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'sales'
                ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Receipt className="w-3.5 h-3.5" />
            Sales Ledger ({sales.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('controlled')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'controlled'
                ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Rx &amp; Controlled Register ({controlledEntries.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('shifts')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'shifts'
                ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Wallet className="w-3.5 h-3.5" />
            Shift Cash-Up ({shifts.length})
          </button>
        </div>

        <div className="flex items-center gap-2">
          {(subTab === 'sales' || subTab === 'controlled') && (
            <div className="relative w-64 sm:w-72">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={subTab === 'controlled' ? 'Search drug, batch, patient…' : 'Search receipt #, patient, cashier…'}
                className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          )}
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            CSV
          </button>
        </div>
      </div>

      {subTab === 'sales' ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          {filteredSales.length === 0 ? (
            <div className="p-12 text-center text-xs text-slate-500 dark:text-slate-400">
              No sales receipts recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-3 px-4">Receipt #</th>
                    <th className="py-3 px-4">Date &amp; Time</th>
                    <th className="py-3 px-4">Patient / Customer</th>
                    <th className="py-3 px-4">Cashier</th>
                    <th className="py-3 px-4">Payments</th>
                    <th className="py-3 px-4 text-right">VAT</th>
                    <th className="py-3 px-4 text-right">Total (KES)</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {filteredSales.map((s) => (
                    <tr key={s.id} className="hover:bg-blue-50/40 dark:hover:bg-blue-950/30">
                      <td className="py-3 px-4 font-mono-num font-semibold text-blue-700 dark:text-blue-400">{s.receiptNumber}</td>
                      <td className="py-3 px-4 font-mono-num text-slate-500 dark:text-slate-400">{formatTimestamp(s.createdAt)}</td>
                      <td className="py-3 px-4 text-slate-900 dark:text-slate-100">{s.patientName || 'Walk-in Customer'}</td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-400">{s.cashierName}</td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-400 uppercase text-[11px]">
                        {s.payments.map((p) => p.method).join(' + ')}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num text-slate-500 dark:text-slate-400">{formatKES(s.vatTotal)}</td>
                      <td className="py-3 px-4 text-right font-mono-num font-bold text-slate-900 dark:text-slate-100">{formatKES(s.grandTotal)}</td>
                      <td className="py-3 px-4">
                        <span className={`font-semibold capitalize ${s.status === 'completed' ? 'text-emerald-600' : 'text-red-600'}`}>
                          {s.status.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right space-x-1.5">
                        <button
                          type="button"
                          onClick={() => onPrintSale(s)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          Print / Share
                        </button>
                        <button
                          type="button"
                          onClick={() => setInspectSale(s)}
                          className="px-2.5 py-1.5 text-xs font-medium text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 border border-blue-200 dark:border-blue-800 rounded-lg cursor-pointer"
                        >
                          Details
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : subTab === 'controlled' ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          {controlledEntries.length === 0 ? (
            <div className="p-12 text-center text-xs text-slate-500 dark:text-slate-400">
              No Prescription or Controlled Schedule dispenses recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-3 px-4">Receipt &amp; Date</th>
                    <th className="py-3 px-4">Schedule</th>
                    <th className="py-3 px-4">Medicine &amp; Batch</th>
                    <th className="py-3 px-4">Patient</th>
                    <th className="py-3 px-4">Dispensed By</th>
                    <th className="py-3 px-4 text-right">Qty</th>
                    <th className="py-3 px-4 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {controlledEntries.map((r, i) => (
                    <tr key={`${r.sale.id}-${i}`} className="hover:bg-blue-50/40 dark:hover:bg-blue-950/30">
                      <td className="py-3 px-4">
                        <div className="font-mono-num font-semibold text-blue-700 dark:text-blue-400">
                          {r.sale.receiptNumber}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
                          {formatTimestamp(r.sale.createdAt)}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`font-semibold text-[11px] ${
                            r.isControlled ? 'text-red-600 dark:text-red-400' : 'text-blue-700 dark:text-blue-400'
                          }`}
                        >
                          {r.isControlled ? 'Controlled' : 'Rx Only'}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">{r.drugName}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
                          Batch {r.batchNumber} · {r.dosageLabel}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-800 dark:text-slate-200">
                        {r.sale.patientName || 'Walk-in'}
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-400">{r.sale.cashierName}</td>
                      <td className="py-3 px-4 text-right font-mono-num font-bold text-slate-900 dark:text-slate-100">
                        {r.qty}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                        {formatKES(r.lineTotal)}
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
          {shifts.length === 0 ? (
            <div className="p-12 text-center text-xs text-slate-500 dark:text-slate-400">
              No register shifts opened yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-3 px-4">Staff Member</th>
                    <th className="py-3 px-4">Opened</th>
                    <th className="py-3 px-4 text-right">Float</th>
                    <th className="py-3 px-4 text-right">Expected Cash</th>
                    <th className="py-3 px-4 text-right">Counted Cash</th>
                    <th className="py-3 px-4 text-right">Variance</th>
                    <th className="py-3 px-4 text-right">M-Pesa/Card/Ins</th>
                    <th className="py-3 px-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {shifts.map((sh) => (
                    <tr key={sh.id} className="hover:bg-blue-50/40 dark:hover:bg-blue-950/30">
                      <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100">{sh.staffName}</td>
                      <td className="py-3 px-4 font-mono-num text-slate-500 dark:text-slate-400">{formatTimestamp(sh.openedAt)}</td>
                      <td className="py-3 px-4 text-right font-mono-num text-slate-700 dark:text-slate-300">{formatKES(sh.openingFloat)}</td>
                      <td className="py-3 px-4 text-right font-mono-num font-semibold text-slate-900 dark:text-slate-100">{formatKES(sh.expectedCash)}</td>
                      <td className="py-3 px-4 text-right font-mono-num text-slate-700 dark:text-slate-300">
                        {sh.countedCash !== undefined ? formatKES(sh.countedCash) : '—'}
                      </td>
                      <td className={`py-3 px-4 text-right font-mono-num font-bold ${(sh.variance || 0) < 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                        {sh.variance !== undefined ? formatKES(sh.variance) : '—'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num text-slate-600 dark:text-slate-400">
                        {formatKES(sh.mpesaSales + sh.cardSales + sh.insuranceSales)}
                      </td>
                      <td className="py-3 px-4">
                        <span className={`font-semibold capitalize ${sh.status === 'open' ? 'text-blue-700 dark:text-blue-400' : 'text-slate-600 dark:text-slate-400'}`}>
                          {sh.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Sale Inspection & Refund Modal */}
      {inspectSale && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 font-mono-num">{inspectSale.receiptNumber}</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {formatTimestamp(inspectSale.createdAt)} · Cashier: {inspectSale.cashierName}
                </p>
              </div>
              <button type="button" onClick={() => setInspectSale(null)} className="p-1.5 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 max-h-[70vh] overflow-y-auto text-xs">
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-100 dark:divide-slate-800">
                {inspectSale.items.map((it, idx) => (
                  <div key={idx} className="p-3 flex justify-between">
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">{it.name}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
                        {it.qty} x {formatKES(it.unitPrice)} · Batch {it.batchNumber}
                      </div>
                    </div>
                    <div className="font-mono-num font-bold text-slate-900 dark:text-slate-100">{formatKES(it.lineTotal)}</div>
                  </div>
                ))}
              </div>
              <div className="flex justify-between font-bold text-sm pt-2 border-t border-slate-200 dark:border-slate-800">
                <span className="text-slate-900 dark:text-slate-100">Grand Total</span>
                <span className="font-mono-num text-blue-700 dark:text-blue-400">{formatKES(inspectSale.grandTotal)}</span>
              </div>

              {isPharmacistOrAdmin && inspectSale.status === 'completed' && (
                <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 rounded-lg p-3.5 space-y-2.5">
                  <div className="font-semibold text-red-900 dark:text-red-200">Return &amp; Refund Controls</div>
                  <label className="flex items-center gap-2 text-red-800 dark:text-red-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={restockOnRefund}
                      onChange={(e) => setRestockOnRefund(e.target.checked)}
                    />
                    Restock non-expired items back into original FEFO batches
                  </label>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleRefundSale(inspectSale)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-red-700 hover:bg-red-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    {submitting ? 'Processing Refund…' : 'Issue Full Refund'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Close Shift Cash-Up Modal */}
      {closeShiftOpen && activeShift && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleCloseShift} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-md overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Close &amp; Reconcile Shift</h3>
              <button type="button" onClick={() => setCloseShiftOpen(false)} className="p-1.5 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 text-xs">
              <div className="p-3 bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 rounded-lg flex justify-between">
                <span className="text-blue-900 dark:text-blue-200 font-medium">System Expected Cash</span>
                <span className="font-mono-num font-bold text-blue-950 dark:text-blue-100">{formatKES(activeShift.expectedCash)}</span>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Actual Counted Cash (KES) *</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  required
                  value={countedCash}
                  onChange={(e) => setCountedCash(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 font-mono-num text-sm"
                />
              </div>
              <div className="flex justify-between text-xs pt-1">
                <span className="text-slate-600 dark:text-slate-400">Calculated Variance</span>
                <span className={`font-mono-num font-bold ${(Number(countedCash || 0) - activeShift.expectedCash) < 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                  {formatKES(Number(countedCash || 0) - activeShift.expectedCash)}
                </span>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Handover Notes</label>
                <textarea rows={2} value={closeNotes} onChange={(e) => setCloseNotes(e.target.value)} className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100" />
              </div>
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
              <button type="button" onClick={() => setCloseShiftOpen(false)} className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={submitting} className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer">
                {submitting ? 'Closing…' : 'Lock & Close Shift'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
