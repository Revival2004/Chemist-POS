import React, { useMemo, useState } from 'react';
import { runTransaction, serverTimestamp, updateDoc } from 'firebase/firestore';
import {
  Calendar,
  Download,
  Filter,
  Printer,
  Receipt,
  RotateCcw,
  Search,
  ShieldCheck,
  Wallet,
  X,
} from 'lucide-react';
import {
  computeShiftTotalsAfterRefund,
  daysUntilExpiry,
  downloadExcelCsv,
  formatKES,
  formatTimestamp,
  generateDocId,
  getBusinessDayKey,
  getSaleCashSummary,
  isBeforeBusinessDayEnd,
  logAuditEvent,
  matchesBranchFilter,
  normalizeBusinessDayEndTime,
  parseTimestamp,
  toLocalDateKey,
} from '../lib/clinical';
import { getEtimsStatusBadgeInfo } from '../lib/etims';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { isNetworkOrOfflineError, OfflineQueuedOp } from '../lib/offlineCache';
import { useSessionState } from '../lib/sessionProgress';
import { scopedDoc } from '../lib/tenantScope';
import { hasFeatureAccess } from '../lib/subscriptionPolicy';
import { resolveIndustryDefinition } from '../lib/industryRegistry';
import { PlanUpgradeGate } from '../components/PlanUpgradeGate';
import {
  EtimsConfig,
  InventoryBatch,
  PaymentMethod,
  Product,
  Sale,
  SaleEtimsRecord,
  SaleStatus,
  Shift,
  StaffMember,
  StoreSettings,
  SubscriptionPlan,
} from '../types/pharmacy';

interface ShiftsAndSalesViewProps {
  staff: StaffMember;
  settings?: StoreSettings;
  etimsConfig?: EtimsConfig | null;
  shifts: Shift[];
  activeShift: Shift | null;
  sales: Sale[];
  batches: InventoryBatch[];
  products?: Product[];
  activeBranchId?: string;
  subscription?: SubscriptionPlan | null;
  onOpenBilling?: () => void;
  isOffline?: boolean;
  onQueueOfflineOp?: (op: OfflineQueuedOp) => void;
  onOpenShiftModal: () => void;
  onPrintSale: (sale: Sale) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

type DateFilterPreset = 'all' | 'today' | '7d' | 'month' | 'custom';

export const ShiftsAndSalesView: React.FC<ShiftsAndSalesViewProps> = ({
  staff,
  settings,
  etimsConfig,
  shifts,
  activeShift,
  sales,
  batches,
  products = [],
  activeBranchId = 'all',
  subscription,
  onOpenBilling,
  isOffline = false,
  onQueueOfflineOp,
  onOpenShiftModal,
  onPrintSale,
  onNotify,
}) => {
  const isPharmacy = resolveIndustryDefinition(settings?.industryId).id === 'pharmacy';
  const canManageShifts = subscription ? hasFeatureAccess(subscription, 'shift_management') : true;
  const businessDayEndTime = normalizeBusinessDayEndTime(settings?.businessDayEndTime);
  const todayKey = getBusinessDayKey(new Date(), businessDayEndTime);
  const beforeDayEnd = isBeforeBusinessDayEnd(new Date(), businessDayEndTime);

  const [subTab, setSubTab] = useSessionState<'sales' | 'shifts' | 'controlled'>('shf_sub_tab', 'sales');
  const effectiveSubTab = !isPharmacy && subTab === 'controlled' ? 'sales' : subTab;
  const [search, setSearch] = useSessionState<string>('shf_search', '');
  const [datePreset, setDatePreset] = useSessionState<DateFilterPreset>('shf_date_preset', 'all');
  const [customFromDate, setCustomFromDate] = useSessionState<string>('shf_from_date', todayKey);
  const [customToDate, setCustomToDate] = useSessionState<string>('shf_to_date', todayKey);
  const [methodFilter, setMethodFilter] = useSessionState<'all' | PaymentMethod>('shf_method_filter', 'all');
  const [statusFilter, setStatusFilter] = useSessionState<'all' | SaleStatus>('shf_status_filter', 'all');

  const [inspectSale, setInspectSale] = useSessionState<Sale | null>('shf_inspect_sale', null);
  const [confirmRefundOpen, setConfirmRefundOpen] = useState(false);
  const [closeShiftOpen, setCloseShiftOpen] = useSessionState<boolean>('shf_close_open', false);
  const [countedCash, setCountedCash] = useSessionState<string>('shf_counted_cash', '');
  const [closeNotes, setCloseNotes] = useSessionState<string>('shf_close_notes', '');
  const [restockOnRefund, setRestockOnRefund] = useSessionState<boolean>('shf_restock_refund', true);
  const [submitting, setSubmitting] = useState(false);
  const [fiscalizingSaleId, setFiscalizingSaleId] = useState<string | null>(null);

  const isPharmacistOrAdmin = staff.role === 'admin' || staff.role === 'pharmacist';

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    products.forEach((p) => map.set(p.id, p));
    return map;
  }, [products]);

  const branchSales = useMemo(
    () => sales.filter((s) => matchesBranchFilter(s.branchId, activeBranchId)),
    [sales, activeBranchId]
  );

  const branchShifts = useMemo(
    () => shifts.filter((sh) => matchesBranchFilter(sh.branchId, activeBranchId)),
    [shifts, activeBranchId]
  );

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
    for (const s of branchSales) {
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
        r.sale.id.toLowerCase().includes(q) ||
        (r.sale.patientName || '').toLowerCase().includes(q)
    );
  }, [branchSales, productMap, search]);

  const filteredSales = useMemo(() => {
    const now = new Date();
    const sevenDaysAgo = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6, 0, 0, 0, 0);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    const q = search.trim().toLowerCase();

    return branchSales.filter((s) => {
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      if (methodFilter !== 'all' && !s.payments.some((p) => p.method === methodFilter)) return false;

      if (datePreset !== 'all') {
        const dt = parseTimestamp(s.createdAt);
        if (!dt) return false;
        const dateKey = getBusinessDayKey(dt, businessDayEndTime);
        if (datePreset === 'today' && dateKey !== todayKey) return false;
        if (datePreset === '7d' && dt < sevenDaysAgo) return false;
        if (datePreset === 'month' && dt < monthStart) return false;
        if (datePreset === 'custom') {
          if (customFromDate && dateKey < customFromDate) return false;
          if (customToDate && dateKey > customToDate) return false;
        }
      }

      if (!q) return true;
      return (
        s.receiptNumber.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        (s.patientName || '').toLowerCase().includes(q) ||
        s.cashierName.toLowerCase().includes(q) ||
        s.payments.some((p) => (p.reference || '').toLowerCase().includes(q))
      );
    });
  }, [branchSales, search, statusFilter, methodFilter, datePreset, todayKey, customFromDate, customToDate, businessDayEndTime]);

  const filteredSalesSummary = useMemo(() => {
    let totalAmount = 0;
    let count = 0;
    for (const s of filteredSales) {
      if (s.status !== 'refunded') {
        totalAmount += s.grandTotal;
        count += 1;
      }
    }
    return {
      count,
      totalAmount: Number(totalAmount.toFixed(2)),
    };
  }, [filteredSales]);

  const handleExportCsv = () => {
    const pharmacyName = settings?.pharmacyName || 'Insight POS';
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
          s.id,
          s.receiptNumber,
          formatTimestamp(s.createdAt),
          s.patientName || 'Walk-in',
          s.cashierName,
          s.payments
            .map((p) => `${p.method.toUpperCase()} ${p.amount.toFixed(2)}${p.reference ? ` (${p.reference})` : ''}`)
            .join(' | '),
          s.vatTotal.toFixed(2),
          s.grandTotal.toFixed(2),
          s.status.toUpperCase(),
        ];
      });
      downloadExcelCsv({
        filename: `bluecross-sales-history-${dateSlug}.csv`,
        reportTitle: 'COUNTER SALES HISTORY LEDGER',
        pharmacyName,
        branchName,
        filterLabel: `${datePreset.toUpperCase()}${methodFilter !== 'all' ? ` · ${methodFilter.toUpperCase()}` : ''}${statusFilter !== 'all' ? ` · ${statusFilter.toUpperCase()}` : ''}`,
        summaryRows: [
          ['Transactions Exported', filteredSales.length],
          ['Included VAT (KES)', sumVat.toFixed(2)],
          ['Net Sales Total (KES)', sumGrand.toFixed(2)],
        ],
        headers: [
          'Transaction ID',
          'Receipt #',
          'Date',
          'Customer',
          'Attendant',
          'Payment Methods',
          'VAT (KES)',
          'Total (KES)',
          'Status',
        ],
        rows,
        totalsRow: ['TOTAL', '', '', '', '', '', sumVat.toFixed(2), sumGrand.toFixed(2), ''],
      });
    } else if (isPharmacy && effectiveSubTab === 'controlled') {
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
        headers: [
          'Receipt #',
          'Date & Time',
          'Schedule',
          'Medicine',
          'Generic',
          'Batch #',
          'Qty',
          'Patient',
          'Dispensed By',
          'Dosage',
        ],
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
      const rows = branchShifts.map((sh) => {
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
          ['Shifts Recorded', branchShifts.length],
          ['Total Expected Cash (KES)', sumExpected.toFixed(2)],
          ['Total Variance (KES)', sumVariance.toFixed(2)],
        ],
        headers: [
          'Staff',
          'Opened',
          'Opening Float (KES)',
          'Expected Cash (KES)',
          'Counted Cash (KES)',
          'Variance (KES)',
          'Status',
        ],
        rows,
        totalsRow: [
          'TOTAL',
          '',
          sumFloat.toFixed(2),
          sumExpected.toFixed(2),
          sumCounted.toFixed(2),
          sumVariance.toFixed(2),
          '',
        ],
      });
    }
  };

  const handleCloseShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeShift) return;
    if (staff.role !== 'admin') {
      onNotify('Only the Business Owner can close a shift or end the day.', 'error');
      return;
    }
    const counted = Math.max(0, Number(countedCash) || 0);
    const variance = Number((counted - activeShift.expectedCash).toFixed(2));
    const notesText = closeNotes.trim().slice(0, 300);
    setSubmitting(true);

    const queueCloseShiftOffline = () => {
      if (!onQueueOfflineOp) {
        onNotify('Offline shift close queueing is unavailable right now.', 'error');
        return;
      }
      onQueueOfflineOp({
        id: generateDocId('qop'),
        type: 'shift_close',
        createdAtIso: new Date().toISOString(),
        shiftId: activeShift.id,
        countedCash: counted,
        variance,
        notes: notesText,
        closedAtIso: new Date().toISOString(),
      });
      setCloseShiftOpen(false);
      setCountedCash('');
      setCloseNotes('');
      onNotify(`Offline Mode: Shift closed locally (variance ${formatKES(variance)}) & queued for sync.`, 'info');
    };

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queueCloseShiftOffline();
      setSubmitting(false);
      return;
    }

    try {
      await updateDoc(scopedDoc(db, 'shifts', activeShift.id), {
        countedCash: counted,
        variance,
        notes: notesText,
        status: 'closed',
        closedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      void logAuditEvent({
        action: 'close_shift',
        category: 'sale',
        summary: `Closed register shift with variance ${formatKES(variance)}`,
        entityId: activeShift.id,
        details: `Expected ${formatKES(activeShift.expectedCash)}, Counted ${formatKES(counted)}`,
        staff,
        branchId: activeShift.branchId,
      });
      setCloseShiftOpen(false);
      setCountedCash('');
      setCloseNotes('');
      onNotify(`Shift closed. Variance: ${formatKES(variance)}.`, 'success');
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queueCloseShiftOffline();
      } else {
        handleFirestoreError(error, OperationType.UPDATE, `shifts/${activeShift.id}`);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRefundSale = async (sale: Sale) => {
    if (!isPharmacistOrAdmin || sale.status === 'refunded' || submitting) return;
    setSubmitting(true);
    const now = serverTimestamp();

    const queueRefundOffline = () => {
      if (!onQueueOfflineOp) {
        onNotify('Offline refund queueing is unavailable right now.', 'error');
        return;
      }
      onQueueOfflineOp({
        id: generateDocId('qop'),
        type: 'sale_refund',
        createdAtIso: new Date().toISOString(),
        saleId: sale.id,
        receiptNumber: sale.receiptNumber,
        restockOnRefund,
        staffUid: staff.uid,
        staffName: staff.displayName,
      });
      setConfirmRefundOpen(false);
      setInspectSale(null);
      onNotify(`Offline Mode: Refund for ${sale.receiptNumber} queued locally for sync.`, 'info');
    };

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queueRefundOffline();
      setSubmitting(false);
      return;
    }

    const batchRestockMap = new Map<string, { qty: number; productName: string }>();
    if (restockOnRefund) {
      for (const item of sale.items) {
        const prev = batchRestockMap.get(item.batchId);
        batchRestockMap.set(item.batchId, {
          qty: (prev?.qty || 0) + item.qty,
          productName: item.name,
        });
      }
    }

    try {
      await runTransaction(db, async (tx) => {
        const saleRef = scopedDoc(db, 'sales', sale.id);
        const saleSnap = await tx.get(saleRef);
        if (!saleSnap.exists()) {
          throw new Error('Sale record no longer exists.');
        }
        const liveSale = saleSnap.data() as Sale;
        if (liveSale.status === 'refunded') {
          throw new Error(`Receipt ${sale.receiptNumber} has already been refunded.`);
        }

        const shiftRef = liveSale.shiftId ? scopedDoc(db, 'shifts', liveSale.shiftId) : null;
        const shiftSnap = shiftRef ? await tx.get(shiftRef) : null;

        // Read all candidate batches before performing any writes
        const restockPlans: Array<{
          batchRef: ReturnType<typeof scopedDoc>;
          batch: InventoryBatch;
          nextQty: number;
          actualDelta: number;
          productName: string;
        }> = [];

        if (restockOnRefund) {
          for (const [batchId, info] of batchRestockMap.entries()) {
            const bRef = scopedDoc(db, 'batches', batchId);
            const bSnap = await tx.get(bRef);
            if (!bSnap.exists()) continue;
            const liveBatch = bSnap.data() as InventoryBatch;
            if (liveBatch.status === 'expired' || daysUntilExpiry(liveBatch.expiryDate) <= 0) {
              continue;
            }
            const nextQty = Math.min(
              liveBatch.qtyReceived,
              Number((liveBatch.qtyRemaining + info.qty).toFixed(2))
            );
            const actualDelta = Number((nextQty - liveBatch.qtyRemaining).toFixed(2));
            if (actualDelta > 0) {
              restockPlans.push({
                batchRef: bRef,
                batch: liveBatch,
                nextQty,
                actualDelta,
                productName: info.productName,
              });
            }
          }
        }

        // Atomic writes
        tx.update(saleRef, {
          status: 'refunded',
          updatedAt: now,
        });

        if (shiftRef && shiftSnap?.exists() && shiftSnap.data()?.status === 'open') {
          const liveShift = shiftSnap.data() as Shift;
          const reversedTotals = computeShiftTotalsAfterRefund(liveShift, liveSale.payments || []);
          tx.update(shiftRef, {
            ...reversedTotals,
            updatedAt: now,
          });
        }

        for (const plan of restockPlans) {
          tx.update(plan.batchRef, {
            qtyRemaining: plan.nextQty,
            updatedAt: now,
          });
          const adjId = generateDocId('adj');
          tx.set(scopedDoc(db, 'stockAdjustments', adjId), {
            productId: plan.batch.productId,
            productName: plan.productName,
            batchId: plan.batchRef.id,
            batchNumber: plan.batch.batchNumber,
            qtyDelta: plan.actualDelta,
            reason: 'return_restock',
            notes: `Refunded receipt ${sale.receiptNumber}`,
            performedByUid: staff.uid,
            performedByName: staff.displayName,
            createdAt: now,
          });
        }
      });

      if (sale.etims?.status === 'fiscalized') {
        try {
          const cnRes = await fetch('/api/etims/credit-note', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              creditReceiptNumber: `CR-${sale.receiptNumber}`,
              originalReceiptNumber: sale.receiptNumber,
              buyerPin: sale.etims.buyerPin,
              buyerName: sale.patientName || 'Walk-in Customer',
              cashierName: staff.displayName,
              paymentMethod: sale.payments?.[0]?.method || 'cash',
              industryId: settings?.industryId,
              items: sale.items,
              credentials: {
                etimsEnabled: Boolean(etimsConfig?.etimsEnabled ?? settings?.etimsEnabled),
                etimsEnv: etimsConfig?.etimsEnv || settings?.etimsEnv || 'sandbox',
                tin: etimsConfig?.tin || settings?.kraPin || '',
                bhfId: etimsConfig?.bhfId || settings?.etimsBhfId || '00',
                deviceSerial: etimsConfig?.deviceSerial || '',
                cmcKey: etimsConfig?.cmcKey || '',
                scuId: etimsConfig?.scuId || settings?.etimsScuId || '',
              },
            }),
          });
          const cnData = (await cnRes.json().catch(() => null)) as
            | {
                fiscalized?: boolean;
                cuInvoiceNo?: string;
                rcptSign?: string;
                errorMessage?: string;
              }
            | null;
          if (cnData) {
            await updateDoc(scopedDoc(db, 'sales', sale.id), {
              etims: {
                ...sale.etims,
                ...(cnData.cuInvoiceNo ? { creditNoteNo: cnData.cuInvoiceNo } : {}),
                ...(cnData.rcptSign ? { creditNoteSign: cnData.rcptSign } : {}),
                ...(cnData.errorMessage && !cnData.fiscalized
                  ? { errorMessage: cnData.errorMessage }
                  : {}),
              },
              updatedAt: serverTimestamp(),
            });
          }
        } catch {
          // Non-blocking: refund stays committed cleanly
        }
      }

      void logAuditEvent({
        action: 'refund_sale',
        category: 'sale',
        summary: `Refunded receipt ${sale.receiptNumber} (${formatKES(sale.grandTotal)})`,
        entityId: sale.id,
        details: restockOnRefund ? 'Non-expired batches restocked' : 'No stock restocked',
        staff,
        branchId: sale.branchId,
      });
      setConfirmRefundOpen(false);
      setInspectSale(null);
      onNotify(`Receipt ${sale.receiptNumber} refunded successfully.`, 'info');
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queueRefundOffline();
      } else if (error instanceof Error && !error.message.includes('permission')) {
        onNotify(error.message, 'error');
      } else {
        handleFirestoreError(error, OperationType.WRITE, `sales/${sale.id}`);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleFiscalizeSale = async (sale: Sale) => {
    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      onNotify('Internet connection is required to submit to KRA eTIMS.', 'error');
      return;
    }
    if (fiscalizingSaleId) return;
    setFiscalizingSaleId(sale.id);
    try {
      const res = await fetch('/api/etims/submit-sale', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          receiptNumber: sale.receiptNumber,
          buyerPin: sale.etims?.buyerPin,
          buyerName: sale.patientName || 'Walk-in Customer',
          cashierName: sale.cashierName,
          paymentMethod: sale.payments?.[0]?.method || 'cash',
          industryId: settings?.industryId,
          items: sale.items,
          credentials: {
            etimsEnabled: Boolean(etimsConfig?.etimsEnabled ?? settings?.etimsEnabled),
            etimsEnv: etimsConfig?.etimsEnv || settings?.etimsEnv || 'sandbox',
            tin: etimsConfig?.tin || settings?.kraPin || '',
            bhfId: etimsConfig?.bhfId || settings?.etimsBhfId || '00',
            deviceSerial: etimsConfig?.deviceSerial || '',
            cmcKey: etimsConfig?.cmcKey || '',
            scuId: etimsConfig?.scuId || settings?.etimsScuId || '',
          },
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | ({ configured?: boolean; fiscalized?: boolean } & Partial<SaleEtimsRecord>)
        | null;
      if (!data || !data.status) {
        onNotify('Invalid response from KRA eTIMS service.', 'error');
        return;
      }
      const nextEtims: SaleEtimsRecord = {
        status: data.status,
        env: data.env || 'sandbox',
        ...(data.invcNo !== undefined ? { invcNo: data.invcNo } : {}),
        ...(data.cuInvoiceNo ? { cuInvoiceNo: data.cuInvoiceNo } : {}),
        ...(data.rcptSign ? { rcptSign: data.rcptSign } : {}),
        ...(data.intrlData ? { intrlData: data.intrlData } : {}),
        ...(data.sdcDateTime ? { sdcDateTime: data.sdcDateTime } : {}),
        ...(data.scuId ? { scuId: data.scuId } : {}),
        ...(data.bhfId ? { bhfId: data.bhfId } : {}),
        ...(data.qrUrl ? { qrUrl: data.qrUrl } : {}),
        ...(sale.etims?.buyerPin ? { buyerPin: sale.etims.buyerPin } : {}),
        ...(data.totTaxblAmt !== undefined ? { totTaxblAmt: data.totTaxblAmt } : {}),
        ...(data.totTaxAmt !== undefined ? { totTaxAmt: data.totTaxAmt } : {}),
        ...(data.errorMessage ? { errorMessage: data.errorMessage } : {}),
        ...(data.submittedAt ? { submittedAt: data.submittedAt } : {}),
      };
      await updateDoc(scopedDoc(db, 'sales', sale.id), {
        etims: nextEtims,
        updatedAt: serverTimestamp(),
      });
      setInspectSale((prev) => (prev && prev.id === sale.id ? { ...prev, etims: nextEtims } : prev));
      if (data.fiscalized) {
        onNotify(
          `KRA eTIMS Fiscalized: ${data.cuInvoiceNo || sale.receiptNumber}`,
          'success'
        );
      } else {
        onNotify(
          data.errorMessage || 'KRA eTIMS submission could not be fiscalized.',
          'info'
        );
      }
    } catch {
      onNotify('Could not reach local eTIMS dispatch endpoint.', 'error');
    } finally {
      setFiscalizingSaleId(null);
    }
  };

  const inspectCashSummary = inspectSale ? getSaleCashSummary(inspectSale.payments) : null;

  return (
    <div className="space-y-5">
      {/* Active Shift Summary Strip */}
      <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4 shadow-xs">
        {activeShift ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-6 flex-1">
              <div>
                <div className="text-[11px] font-medium text-[#64748B] dark:text-slate-400">
                  Active Shift Attendant
                </div>
                <div className="text-sm font-bold text-[#102A43] dark:text-slate-100 mt-0.5">
                  {activeShift.staffName}
                </div>
                <div className="text-[11px] text-[#64748B] dark:text-slate-400 font-mono-num">
                  {activeShift.salesCount} sales
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-[#64748B] dark:text-slate-400">Opening Float</div>
                <div className="font-mono-num tabular-nums text-sm font-bold text-[#102A43] dark:text-slate-100 mt-0.5">
                  {formatKES(activeShift.openingFloat)}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-[#64748B] dark:text-slate-400">
                  Expected Drawer Cash
                </div>
                <div className="font-mono-num tabular-nums text-sm font-bold text-[#1565C0] dark:text-blue-400 mt-0.5">
                  {formatKES(activeShift.expectedCash)}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-[#64748B] dark:text-slate-400">M-Pesa / Card</div>
                <div className="font-mono-num tabular-nums text-sm font-bold text-[#102A43] dark:text-slate-100 mt-0.5">
                  {formatKES(activeShift.mpesaSales + activeShift.cardSales)}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium text-[#64748B] dark:text-slate-400">
                  {isPharmacy ? 'Insurance / SHA' : 'Credit / Account'}
                </div>
                <div className="font-mono-num tabular-nums text-sm font-bold text-[#102A43] dark:text-slate-100 mt-0.5">
                  {formatKES(activeShift.insuranceSales)}
                </div>
              </div>
            </div>
            {staff.role === 'admin' ? (
              <button
                type="button"
                onClick={() => {
                  setCountedCash(String(activeShift.expectedCash));
                  setCloseShiftOpen(true);
                }}
                className="px-4 py-2 bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Close &amp; Reconcile Shift
              </button>
            ) : (
              <span className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 text-[#64748B] dark:text-slate-400 text-[11px] font-semibold rounded-xl whitespace-nowrap shrink-0">
                Owner closes shift
              </span>
            )}
          </>
        ) : (
          <div className="w-full flex items-center justify-between gap-4">
            <div className="text-sm font-bold text-[#102A43] dark:text-slate-100">Shift Closed</div>
            {staff.role !== 'accountant' && (
              <button
                type="button"
                onClick={onOpenShiftModal}
                className="px-4 py-2 bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-semibold rounded-xl cursor-pointer"
              >
                Open Shift
              </button>
            )}
          </div>
        )}
      </div>

      {/* Tabs, Search & Sales History Filters */}
      <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 space-y-3.5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-1 bg-[#F4F7FB] dark:bg-slate-800 p-1 rounded-xl overflow-x-auto">
            <button
              type="button"
              onClick={() => setSubTab('sales')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                subTab === 'sales'
                  ? 'bg-white dark:bg-slate-900 text-[#1565C0] dark:text-blue-400 shadow-xs'
                  : 'text-[#64748B] dark:text-slate-400 hover:text-[#102A43] dark:hover:text-white'
              }`}
            >
              <Receipt className="w-3.5 h-3.5" />
              Sales History ({branchSales.length})
            </button>
            {isPharmacy && (
              <button
                type="button"
                onClick={() => setSubTab('controlled')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  effectiveSubTab === 'controlled'
                    ? 'bg-white dark:bg-slate-900 text-[#1565C0] dark:text-blue-400 shadow-xs'
                    : 'text-[#64748B] dark:text-slate-400 hover:text-[#102A43] dark:hover:text-white'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Rx &amp; Controlled Register ({controlledEntries.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => setSubTab('shifts')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                subTab === 'shifts'
                  ? 'bg-white dark:bg-slate-900 text-[#1565C0] dark:text-blue-400 shadow-xs'
                  : 'text-[#64748B] dark:text-slate-400 hover:text-[#102A43] dark:hover:text-white'
              }`}
            >
              <Wallet className="w-3.5 h-3.5" />
              Shift Cash-Up ({branchShifts.length}){!canManageShifts ? ' · Pro' : ''}
            </button>
          </div>

          <div className="flex items-center gap-2">
            {(subTab === 'sales' || subTab === 'controlled') && (
              <div className="relative w-64 sm:w-72">
                <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={
                    subTab === 'controlled'
                      ? 'Search drug, batch, customer…'
                      : 'Search receipt #, Tx ID, customer, code…'
                  }
                  className="w-full pl-9 pr-3 py-2 text-xs bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1565C0]"
                />
              </div>
            )}
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-[#E5EAF0] dark:border-slate-700 text-[#102A43] dark:text-slate-200 text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              CSV
            </button>
          </div>
        </div>

        {/* Date Range, Payment Method & Status Filter Bar for Sales History */}
        {subTab === 'sales' && (
          <div className="pt-3 border-t border-[#E5EAF0] dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 font-semibold text-[#64748B] dark:text-slate-400">
                <Calendar className="w-3.5 h-3.5 text-[#1565C0]" />
                Date:
              </span>
              {(
                [
                  { id: 'all', label: 'All Time' },
                  { id: 'today', label: 'Today' },
                  { id: '7d', label: 'Last 7 Days' },
                  { id: 'month', label: 'This Month' },
                  { id: 'custom', label: 'Custom' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setDatePreset(opt.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                    datePreset === opt.id
                      ? 'bg-[#1565C0] text-white'
                      : 'bg-[#F4F7FB] dark:bg-slate-800 text-[#64748B] dark:text-slate-300 hover:text-[#102A43]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}

              {datePreset === 'custom' && (
                <div className="flex items-center gap-1.5">
                  <input
                    type="date"
                    value={customFromDate}
                    onChange={(e) => setCustomFromDate(e.target.value)}
                    className="px-2 py-1 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg font-mono-num text-[11px]"
                  />
                  <span className="text-[#64748B]">to</span>
                  <input
                    type="date"
                    value={customToDate}
                    onChange={(e) => setCustomToDate(e.target.value)}
                    className="px-2 py-1 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg font-mono-num text-[11px]"
                  />
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Filter className="w-3.5 h-3.5 text-[#64748B]" />
              <select
                value={methodFilter}
                onChange={(e) => setMethodFilter(e.target.value as 'all' | PaymentMethod)}
                aria-label="Filter by payment method"
                className="px-2.5 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[11px] font-semibold text-[#102A43] dark:text-slate-100 cursor-pointer"
              >
                <option value="all">All Payment Methods</option>
                <option value="cash">Cash</option>
                <option value="mpesa">M-Pesa</option>
                <option value="card">Card</option>
                <option value="insurance">{isPharmacy ? 'Insurance / SHA' : 'Account'}</option>
                <option value="credit">Credit (Lipa Pole Pole)</option>
              </select>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'all' | SaleStatus)}
                aria-label="Filter by transaction status"
                className="px-2.5 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[11px] font-semibold text-[#102A43] dark:text-slate-100 cursor-pointer"
              >
                <option value="all">All Statuses</option>
                <option value="completed">Completed</option>
                <option value="partially_returned">Partially Returned</option>
                <option value="refunded">Refunded</option>
              </select>

              <span className="font-mono-num tabular-nums text-[11px] font-bold text-[#1565C0] dark:text-blue-400 pl-1">
                {filteredSalesSummary.count} valid · {formatKES(filteredSalesSummary.totalAmount)}
              </span>
            </div>
          </div>
        )}
      </div>

      {subTab === 'sales' ? (
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
          {filteredSales.length === 0 ? (
            <div className="p-12 text-center text-xs text-[#64748B] dark:text-slate-400">
              No matching transactions found for the selected filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                    <th className="py-3 px-4">Transaction ID / Receipt #</th>
                    <th className="py-3 px-4">Date &amp; Time</th>
                    <th className="py-3 px-4">Customer</th>
                    <th className="py-3 px-4">Attendant</th>
                    <th className="py-3 px-4">Payment Method</th>
                    <th className="py-3 px-4 text-right">Total (KES)</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800 text-xs">
                  {filteredSales.map((s) => {
                    const etimsBadge = getEtimsStatusBadgeInfo(s.etims);
                    return (
                    <tr key={s.id} className="hover:bg-[#F4F7FB]/80 dark:hover:bg-blue-950/30">
                      <td className="py-3 px-4">
                        <div className="font-mono-num font-bold text-[#1565C0] dark:text-blue-400">
                          {s.receiptNumber}
                        </div>
                        <div className="font-mono-num text-[10px] text-[#64748B] dark:text-slate-400">
                          ID: {s.id}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono-num text-[#64748B] dark:text-slate-400 whitespace-nowrap">
                        {formatTimestamp(s.createdAt)}
                      </td>
                      <td className="py-3 px-4 font-medium text-[#102A43] dark:text-slate-100">
                        {s.patientName || 'Walk-in Customer'}
                      </td>
                      <td className="py-3 px-4 text-[#64748B] dark:text-slate-400">{s.cashierName}</td>
                      <td className="py-3 px-4 text-[#102A43] dark:text-slate-300">
                        <div className="uppercase text-[11px] font-semibold">
                          {s.payments.map((p) => p.method).join(' + ')}
                        </div>
                        {s.payments.some((p) => p.reference) && (
                          <div className="font-mono-num text-[10px] text-[#64748B] dark:text-slate-400 truncate max-w-[160px]">
                            {s.payments
                              .map((p) => p.reference)
                              .filter(Boolean)
                              .join(', ')}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num tabular-nums font-bold text-[#102A43] dark:text-slate-100">
                        {formatKES(s.grandTotal)}
                      </td>
                      <td className="py-3 px-4 space-y-1">
                        <span
                          className={`block font-bold capitalize ${
                            s.status === 'completed'
                              ? 'text-[#16A36A]'
                              : s.status === 'partially_returned'
                              ? 'text-[#F5A623]'
                              : 'text-[#E5484D]'
                          }`}
                        >
                          {s.status.replace('_', ' ')}
                        </span>
                        <span
                          className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                            etimsBadge.tone === 'emerald'
                              ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                              : etimsBadge.tone === 'amber'
                              ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                              : etimsBadge.tone === 'rose'
                              ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {etimsBadge.label}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                        {s.status !== 'refunded' && s.etims?.status !== 'fiscalized' && (
                          <button
                            type="button"
                            disabled={isOffline || fiscalizingSaleId === s.id}
                            onClick={() => handleFiscalizeSale(s)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 border border-emerald-200 dark:border-emerald-800 rounded-lg cursor-pointer disabled:opacity-50"
                          >
                            {fiscalizingSaleId === s.id
                              ? 'Sending…'
                              : s.etims?.status === 'failed'
                              ? 'Retry eTIMS'
                              : 'Fiscalize'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onPrintSale(s)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-[#102A43] dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          Receipt
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmRefundOpen(false);
                            setInspectSale(s);
                          }}
                          className="px-2.5 py-1.5 text-xs font-semibold text-[#1565C0] dark:text-blue-400 bg-[#EFF6FF] dark:bg-blue-950/60 hover:bg-blue-100 border border-blue-200 dark:border-blue-800 rounded-lg cursor-pointer"
                        >
                          Details
                        </button>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : effectiveSubTab === 'controlled' ? (
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
          {controlledEntries.length === 0 ? (
            <div className="p-12 text-center text-xs text-[#64748B] dark:text-slate-400">
              No Prescription or Controlled Schedule dispenses recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                    <th className="py-3 px-4">Receipt &amp; Date</th>
                    <th className="py-3 px-4">Schedule</th>
                    <th className="py-3 px-4">Medicine &amp; Batch</th>
                    <th className="py-3 px-4">Patient</th>
                    <th className="py-3 px-4">Dispensed By</th>
                    <th className="py-3 px-4 text-right">Qty</th>
                    <th className="py-3 px-4 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800 text-xs">
                  {controlledEntries.map((r, i) => (
                    <tr key={`${r.sale.id}-${i}`} className="hover:bg-[#F4F7FB]/80 dark:hover:bg-blue-950/30">
                      <td className="py-3 px-4">
                        <div className="font-mono-num font-bold text-[#1565C0] dark:text-blue-400">
                          {r.sale.receiptNumber}
                        </div>
                        <div className="text-[11px] text-[#64748B] dark:text-slate-400 font-mono-num">
                          {formatTimestamp(r.sale.createdAt)}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`font-bold text-[11px] ${
                            r.isControlled ? 'text-[#E5484D] dark:text-red-400' : 'text-[#1565C0] dark:text-blue-400'
                          }`}
                        >
                          {r.isControlled ? 'Controlled' : 'Rx Only'}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-[#102A43] dark:text-slate-100">{r.drugName}</div>
                        <div className="text-[11px] text-[#64748B] dark:text-slate-400 font-mono-num">
                          Batch {r.batchNumber} · {r.dosageLabel}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-[#102A43] dark:text-slate-200">
                        {r.sale.patientName || 'Walk-in'}
                      </td>
                      <td className="py-3 px-4 text-[#64748B] dark:text-slate-400">{r.sale.cashierName}</td>
                      <td className="py-3 px-4 text-right font-mono-num tabular-nums font-bold text-[#102A43] dark:text-slate-100">
                        {r.qty}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num tabular-nums font-semibold text-[#102A43] dark:text-slate-100">
                        {formatKES(r.lineTotal)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : !canManageShifts && onOpenBilling ? (
        <PlanUpgradeGate
          mode="upgrade"
          featureKey="shift_management"
          onOpenBilling={onOpenBilling}
        />
      ) : (
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
          {branchShifts.length === 0 ? (
            <div className="p-12 text-center text-xs text-[#64748B] dark:text-slate-400">
              No register shifts opened yet for this branch.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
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
                <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800 text-xs">
                  {branchShifts.map((sh) => (
                    <tr key={sh.id} className="hover:bg-[#F4F7FB]/80 dark:hover:bg-blue-950/30">
                      <td className="py-3 px-4">
                        <div className="font-semibold text-[#102A43] dark:text-slate-100">{sh.staffName}</div>
                        {sh.branchName && (
                          <div className="text-[11px] text-[#64748B] dark:text-slate-400">{sh.branchName}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono-num text-[#64748B] dark:text-slate-400">
                        {formatTimestamp(sh.openedAt)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num tabular-nums text-[#64748B] dark:text-slate-300">
                        {formatKES(sh.openingFloat)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num tabular-nums font-semibold text-[#102A43] dark:text-slate-100">
                        {formatKES(sh.expectedCash)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num tabular-nums text-[#64748B] dark:text-slate-300">
                        {sh.countedCash !== undefined ? formatKES(sh.countedCash) : '—'}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono-num tabular-nums font-bold ${
                          (sh.variance || 0) < 0 ? 'text-[#E5484D]' : 'text-[#16A36A]'
                        }`}
                      >
                        {sh.variance !== undefined ? formatKES(sh.variance) : '—'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num tabular-nums text-[#64748B] dark:text-slate-400">
                        {formatKES(sh.mpesaSales + sh.cardSales + sh.insuranceSales)}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`font-bold capitalize ${
                            sh.status === 'open' ? 'text-[#1565C0] dark:text-blue-400' : 'text-[#64748B] dark:text-slate-400'
                          }`}
                        >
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
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl w-full max-w-lg overflow-hidden shadow-xl">
            <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-extrabold text-[#102A43] dark:text-slate-100 font-mono-num">
                  {inspectSale.receiptNumber}
                </h3>
                <p className="text-xs text-[#64748B] dark:text-slate-400">
                  Tx ID: <span className="font-mono-num">{inspectSale.id}</span> ·{' '}
                  {formatTimestamp(inspectSale.createdAt)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setConfirmRefundOpen(false);
                  setInspectSale(null);
                }}
                className="p-1.5 text-[#64748B] hover:text-[#102A43] dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 max-h-[70vh] overflow-y-auto text-xs">
              <div className="grid grid-cols-2 gap-3 p-3 rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800">
                <div>
                  <div className="text-[11px] text-[#64748B] dark:text-slate-400">Customer</div>
                  <div className="font-bold text-[#102A43] dark:text-slate-100">
                    {inspectSale.patientName || 'Walk-in Customer'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[#64748B] dark:text-slate-400">Attendant</div>
                  <div className="font-bold text-[#102A43] dark:text-slate-100">{inspectSale.cashierName}</div>
                </div>
              </div>

              <div className="border border-[#E5EAF0] dark:border-slate-800 rounded-xl divide-y divide-[#E5EAF0] dark:divide-slate-800">
                {inspectSale.items.map((it, idx) => (
                  <div key={idx} className="p-3 flex justify-between gap-2">
                    <div>
                      <div className="font-semibold text-[#102A43] dark:text-slate-100">{it.name}</div>
                      <div className="text-[11px] text-[#64748B] dark:text-slate-400 font-mono-num">
                        {it.qty} x {formatKES(it.unitPrice)} · Batch {it.batchNumber}
                        {it.discount > 0 ? ` · Disc -${formatKES(it.discount)}` : ''}
                      </div>
                    </div>
                    <div className="font-mono-num tabular-nums font-bold text-[#102A43] dark:text-slate-100 shrink-0">
                      {formatKES(it.lineTotal)}
                    </div>
                  </div>
                ))}
              </div>

              {/* Financial Breakdown & Payment Splits */}
              <div className="space-y-1.5 p-3.5 rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800">
                <div className="flex justify-between text-[#64748B] dark:text-slate-400">
                  <span>Subtotal</span>
                  <span className="font-mono-num tabular-nums">{formatKES(inspectSale.subtotal)}</span>
                </div>
                {inspectSale.discountTotal > 0 && (
                  <div className="flex justify-between text-[#16A36A]">
                    <span>Discounts</span>
                    <span className="font-mono-num tabular-nums">-{formatKES(inspectSale.discountTotal)}</span>
                  </div>
                )}
                <div className="flex justify-between text-[#64748B] dark:text-slate-400">
                  <span>Included VAT</span>
                  <span className="font-mono-num tabular-nums">{formatKES(inspectSale.vatTotal)}</span>
                </div>
                <div className="flex justify-between font-extrabold text-sm pt-1.5 border-t border-[#E5EAF0] dark:border-slate-800">
                  <span className="text-[#102A43] dark:text-slate-100">Grand Total</span>
                  <span className="font-mono-num tabular-nums text-[#1565C0] dark:text-blue-400">
                    {formatKES(inspectSale.grandTotal)}
                  </span>
                </div>
                <div className="pt-2 border-t border-dashed border-[#E5EAF0] dark:border-slate-800 space-y-1">
                  {inspectSale.payments.map((p, idx) => (
                    <div key={idx} className="flex justify-between text-[11px] text-[#64748B] dark:text-slate-300">
                      <span>
                        {p.method.toUpperCase()}
                        {p.reference ? ` (${p.reference})` : ''}
                      </span>
                      <span className="font-mono-num tabular-nums font-semibold">{formatKES(p.amount)}</span>
                    </div>
                  ))}
                  {inspectCashSummary && inspectCashSummary.cashTendered > 0 && (
                    <div className="flex justify-between text-[11px] font-bold text-[#102A43] dark:text-slate-200 pt-1">
                      <span>Cash Tendered / Change Given</span>
                      <span className="font-mono-num tabular-nums">
                        {formatKES(inspectCashSummary.cashTendered)} / Change {formatKES(inspectCashSummary.changeGiven)}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* KRA eTIMS Fiscal Status & Controls */}
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#102A43] dark:text-slate-100">
                    KRA eTIMS Fiscal Status
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      getEtimsStatusBadgeInfo(inspectSale.etims).tone === 'emerald'
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                        : getEtimsStatusBadgeInfo(inspectSale.etims).tone === 'amber'
                        ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                        : getEtimsStatusBadgeInfo(inspectSale.etims).tone === 'rose'
                        ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-300'
                        : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    {getEtimsStatusBadgeInfo(inspectSale.etims).label}
                  </span>
                </div>
                {inspectSale.etims?.cuInvoiceNo && (
                  <div className="flex justify-between text-[11px] text-[#64748B] dark:text-slate-400">
                    <span>CU Invoice No</span>
                    <span className="font-mono-num font-bold text-[#102A43] dark:text-slate-100">
                      {inspectSale.etims.cuInvoiceNo}
                    </span>
                  </div>
                )}
                {inspectSale.etims?.rcptSign && (
                  <div className="flex justify-between text-[11px] text-[#64748B] dark:text-slate-400 gap-2">
                    <span>Receipt Signature</span>
                    <span className="font-mono-num font-semibold text-[#102A43] dark:text-slate-100 break-all text-right">
                      {inspectSale.etims.rcptSign}
                    </span>
                  </div>
                )}
                {inspectSale.etims?.buyerPin && (
                  <div className="flex justify-between text-[11px] text-[#64748B] dark:text-slate-400">
                    <span>Buyer PIN</span>
                    <span className="font-mono-num font-semibold">{inspectSale.etims.buyerPin}</span>
                  </div>
                )}
                {inspectSale.etims?.errorMessage && inspectSale.etims.status !== 'fiscalized' && (
                  <div className="text-[11px] text-rose-700 dark:text-rose-300">
                    {inspectSale.etims.errorMessage}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap justify-end gap-2">
                {inspectSale.status !== 'refunded' && inspectSale.etims?.status !== 'fiscalized' && (
                  <button
                    type="button"
                    disabled={isOffline || fiscalizingSaleId === inspectSale.id}
                    onClick={() => handleFiscalizeSale(inspectSale)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl cursor-pointer"
                  >
                    {fiscalizingSaleId === inspectSale.id
                      ? 'Submitting to KRA…'
                      : 'Fiscalize via eTIMS'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onPrintSale(inspectSale)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-semibold rounded-xl cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print / Download Receipt PDF
                </button>
              </div>

              {isPharmacistOrAdmin && inspectSale.status === 'completed' && (
                <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 rounded-xl p-3.5 space-y-2.5">
                  <div className="font-bold text-red-900 dark:text-red-200">Return &amp; Refund Controls</div>
                  <label className="flex items-center gap-2 text-red-800 dark:text-red-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={restockOnRefund}
                      onChange={(e) => setRestockOnRefund(e.target.checked)}
                    />
                    Restock non-expired items back into original FEFO batches
                  </label>
                  {!confirmRefundOpen ? (
                    <button
                      type="button"
                      onClick={() => setConfirmRefundOpen(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#E5484D] hover:bg-red-700 text-white text-xs font-semibold rounded-lg cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Issue Full Refund
                    </button>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <span className="text-[11px] font-bold text-red-900 dark:text-red-200">
                        Confirm refund of {formatKES(inspectSale.grandTotal)}?
                      </span>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleRefundSale(inspectSale)}
                        className="px-3 py-1.5 bg-[#E5484D] hover:bg-red-700 disabled:opacity-60 text-white text-[11px] font-bold rounded-lg cursor-pointer"
                      >
                        {submitting ? 'Refunding…' : 'Yes, Confirm Refund'}
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => setConfirmRefundOpen(false)}
                        className="px-3 py-1.5 bg-white dark:bg-slate-900 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-200 text-[11px] font-semibold rounded-lg cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Close Shift Cash-Up Modal */}
      {closeShiftOpen && activeShift && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleCloseShift}
            className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-xl"
          >
            <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-[#102A43] dark:text-slate-100">
                Close &amp; Reconcile Shift
              </h3>
              <button type="button" onClick={() => setCloseShiftOpen(false)} className="p-1.5 text-[#64748B] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 text-xs">
              {beforeDayEnd && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-[11px] leading-relaxed">
                  Your business day ends at <span className="font-mono-num font-bold">{businessDayEndTime}</span>. Closing this shift now will not reset the dashboard totals until <span className="font-mono-num font-bold">{businessDayEndTime}</span>.
                </div>
              )}
              <div className="p-3 bg-[#EFF6FF] dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 rounded-xl flex justify-between">
                <span className="text-[#1565C0] dark:text-blue-200 font-semibold">System Expected Cash</span>
                <span className="font-mono-num tabular-nums font-bold text-[#102A43] dark:text-blue-100">
                  {formatKES(activeShift.expectedCash)}
                </span>
              </div>
              <div>
                <label className="block font-semibold text-[#102A43] dark:text-slate-300 mb-1">
                  Actual Counted Cash (KES) *
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  required
                  value={countedCash}
                  onChange={(e) => setCountedCash(e.target.value)}
                  className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-slate-100 font-mono-num text-sm"
                />
              </div>
              <div className="flex justify-between text-xs pt-1">
                <span className="text-[#64748B] dark:text-slate-400">Calculated Variance</span>
                <span
                  className={`font-mono-num tabular-nums font-bold ${
                    Number(countedCash || 0) - activeShift.expectedCash < 0 ? 'text-[#E5484D]' : 'text-[#16A36A]'
                  }`}
                >
                  {formatKES(Number(countedCash || 0) - activeShift.expectedCash)}
                </span>
              </div>
              <div>
                <label className="block font-semibold text-[#102A43] dark:text-slate-300 mb-1">Handover Notes</label>
                <textarea
                  rows={2}
                  value={closeNotes}
                  onChange={(e) => setCloseNotes(e.target.value)}
                  className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-slate-100"
                />
              </div>
            </div>
            <div className="px-6 py-4 bg-[#F4F7FB] dark:bg-slate-950 border-t border-[#E5EAF0] dark:border-slate-800 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setCloseShiftOpen(false)}
                className="px-4 py-2 text-xs font-semibold text-[#102A43] dark:text-slate-300 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 rounded-xl cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2 bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-semibold rounded-xl cursor-pointer"
              >
                {submitting ? 'Closing…' : 'Lock & Close Shift'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
