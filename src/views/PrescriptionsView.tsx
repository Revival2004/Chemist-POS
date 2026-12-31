import React, { useMemo, useState } from 'react';
import { serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Plus,
  Search,
  ShoppingCart,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { evaluateClinicalSafety, formatTimestamp, generateDocId, logAuditEvent, sanitizeString } from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { useSessionState } from '../lib/sessionProgress';
import { scopedDoc } from '../lib/tenantScope';
import { hasFeatureAccess, isSubscriptionOperational } from '../lib/subscriptionPolicy';
import { PlanUpgradeGate } from '../components/PlanUpgradeGate';
import {
  BLUEPRINT_LIMITS,
  Patient,
  Prescription,
  PrescriptionItem,
  Product,
  RxStatus,
  StaffMember,
  SubscriptionPlan,
} from '../types/pharmacy';

interface PrescriptionsViewProps {
  staff: StaffMember;
  prescriptions: Prescription[];
  patients: Patient[];
  products: Product[];
  subscription?: SubscriptionPlan | null;
  onOpenBilling?: () => void;
  onSendToPos: (rx: Prescription) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

export const PrescriptionsView: React.FC<PrescriptionsViewProps> = ({
  staff,
  prescriptions,
  patients,
  products,
  subscription,
  onOpenBilling,
  onSendToPos,
  onNotify,
}) => {
  const [statusFilter, setStatusFilter] = useSessionState<'all' | RxStatus>('rx_status_filter', 'all');
  const [search, setSearch] = useSessionState<string>('rx_search', '');
  const [newRxOpen, setNewRxOpen] = useSessionState<boolean>('rx_new_open', false);
  const [inspectRx, setInspectRx] = useSessionState<Prescription | null>('rx_inspect', null);
  const [saving, setSaving] = useState(false);

  // New Rx form state
  const [patientId, setPatientId] = useSessionState<string>('rx_patient_id', '');
  const [prescriberName, setPrescriberName] = useSessionState<string>('rx_prescriber', '');
  const [prescriberLicense, setPrescriberLicense] = useSessionState<string>('rx_license', '');
  const [clinicalNotes, setClinicalNotes] = useSessionState<string>('rx_notes', '');
  const [rxItems, setRxItems] = useSessionState<PrescriptionItem[]>('rx_items', []);

  const isPharmacistOrAdmin = staff.role === 'admin' || staff.role === 'pharmacist';

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return prescriptions
      .filter((rx) => (statusFilter === 'all' ? true : rx.status === statusFilter))
      .filter((rx) => {
        if (!q) return true;
        return (
          rx.rxNumber.toLowerCase().includes(q) ||
          rx.patientName.toLowerCase().includes(q) ||
          rx.prescriberName.toLowerCase().includes(q)
        );
      });
  }, [prescriptions, statusFilter, search]);

  const inspectAlerts = useMemo(() => {
    if (!inspectRx) return [];
    const patient = patients.find((p) => p.id === inspectRx.patientId) || null;
    const rxProducts = inspectRx.items
      .map((i) => products.find((p) => p.id === i.productId))
      .filter((p): p is Product => Boolean(p));
    return evaluateClinicalSafety(rxProducts, patient);
  }, [inspectRx, patients, products]);

  const isSubActive = subscription ? isSubscriptionOperational(subscription) : true;
  const canUsePrescriptions = subscription ? hasFeatureAccess(subscription, 'prescriptions') : true;

  const openNewRxModal = () => {
    if (!isSubActive || !canUsePrescriptions) {
      onNotify(
        !isSubActive
          ? 'Subscription inactive. Renew your monthly plan to create prescriptions.'
          : 'Prescription management is included in the Professional Plan (KSh 1,500/month).',
        'info'
      );
      onOpenBilling?.();
      return;
    }
    setPatientId(patients[0]?.id || '');
    setPrescriberName('');
    setPrescriberLicense('');
    setClinicalNotes('');
    const firstProd = products.find((p) => p.isRxRequired && p.active) || products[0];
    setRxItems(
      firstProd
        ? [
            {
              productId: firstProd.id,
              drugName: firstProd.brandName,
              dosageInstructions: '1 tab BD after meals',
              durationDays: 5,
              qtyPrescribed: 1,
            },
          ]
        : []
    );
    setNewRxOpen(true);
  };

  if ((!isSubActive || !canUsePrescriptions) && onOpenBilling) {
    return (
      <PlanUpgradeGate
        mode={!isSubActive ? 'expired' : 'upgrade'}
        featureKey="prescriptions"
        onOpenBilling={onOpenBilling}
      />
    );
  }

  const handleCreateRx = async (e: React.FormEvent) => {
    e.preventDefault();
    const pat = patients.find((p) => p.id === patientId);
    if (!pat) {
      onNotify('Select a registered patient profile first.', 'error');
      return;
    }
    if (!prescriberName.trim() || rxItems.length === 0) {
      onNotify('Prescriber name and at least one medicine are required.', 'error');
      return;
    }

    setSaving(true);
    const rxId = generateDocId('rx');
    const rxNumber = `RX-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const now = serverTimestamp();
    const initialStatus: RxStatus = isPharmacistOrAdmin ? 'verified' : 'pending';

    const payload: Record<string, unknown> = {
      rxNumber,
      patientId: pat.id,
      patientName: sanitizeString(pat.fullName, BLUEPRINT_LIMITS.productNameMax),
      prescriberName: sanitizeString(prescriberName, BLUEPRINT_LIMITS.displayNameMax),
      prescriberLicense: sanitizeString(prescriberLicense, BLUEPRINT_LIMITS.ppbLicenseMax),
      items: rxItems,
      clinicalNotes: sanitizeString(clinicalNotes, BLUEPRINT_LIMITS.rxClinicalNotesMax),
      status: initialStatus,
      createdByUid: staff.uid,
      createdAt: now,
      updatedAt: now,
    };

    if (initialStatus === 'verified') {
      payload.verifiedByUid = staff.uid;
      payload.verifiedByName = staff.displayName;
    }

    try {
      await setDoc(scopedDoc(db, 'prescriptions', rxId), payload);
      setNewRxOpen(false);
      onNotify(`Prescription ${rxNumber} logged (${initialStatus}).`, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `prescriptions/${rxId}`);
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateRxStatus = async (rx: Prescription, nextStatus: 'verified' | 'cancelled') => {
    if (!isPharmacistOrAdmin) {
      onNotify('Only a licensed Pharmacist or Admin can verify or cancel prescriptions.', 'error');
      return;
    }
    setSaving(true);
    try {
      await updateDoc(scopedDoc(db, 'prescriptions', rx.id), {
        items: rx.items,
        clinicalNotes: rx.clinicalNotes || '',
        status: nextStatus,
        verifiedByUid: staff.uid,
        verifiedByName: staff.displayName,
        updatedAt: serverTimestamp(),
      });
      void logAuditEvent({
        action: `rx_${nextStatus}`,
        category: 'prescription',
        summary: `Prescription ${rx.rxNumber} for ${rx.patientName} marked ${nextStatus}`,
        entityId: rx.id,
        staff,
      });
      setInspectRx(null);
      onNotify(`Prescription ${rx.rxNumber} marked ${nextStatus}.`, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `prescriptions/${rx.id}`);
    } finally {
      setSaving(false);
    }
  };

  const inputCls =
    'w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600';

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search Rx #, patient, or prescriber…"
              className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg overflow-x-auto">
            {(['all', 'pending', 'verified', 'dispensed', 'cancelled'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  statusFilter === st
                    ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={openNewRxModal}
          className="inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          New Prescription
        </button>
      </div>

      {/* Prescriptions Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          {filtered.length === 0 ? (
          <div className="p-12 text-center">
            <ClipboardCheck className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">No Prescriptions</h3>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                  <th className="py-3 px-4">Rx Number</th>
                  <th className="py-3 px-4">Patient</th>
                  <th className="py-3 px-4">Prescriber</th>
                  <th className="py-3 px-4">Items</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Logged</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {filtered.map((rx) => (
                  <tr key={rx.id} className="hover:bg-blue-50/40 dark:hover:bg-blue-950/30 transition-colors">
                    <td className="py-3 px-4 font-mono-num font-semibold text-blue-700 dark:text-blue-400">{rx.rxNumber}</td>
                    <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100">{rx.patientName}</td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-400">
                      {rx.prescriberName}
                      {rx.prescriberLicense ? ` · ${rx.prescriberLicense}` : ''}
                    </td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-400 font-mono-num">{rx.items.length} meds</td>
                    <td className="py-3 px-4">
                      <span
                        className={`font-semibold capitalize ${
                          rx.status === 'verified'
                            ? 'text-blue-700 dark:text-blue-400'
                            : rx.status === 'dispensed'
                            ? 'text-emerald-600'
                            : rx.status === 'pending'
                            ? 'text-amber-600'
                            : 'text-red-600'
                        }`}
                      >
                        {rx.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-slate-500 dark:text-slate-400 font-mono-num">{formatTimestamp(rx.createdAt)}</td>
                    <td className="py-3 px-4 text-right space-x-2">
                      <button
                        type="button"
                        onClick={() => setInspectRx(rx)}
                        className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors cursor-pointer"
                      >
                        Review
                      </button>
                      {rx.status === 'verified' && (
                        <button
                          type="button"
                          onClick={() => onSendToPos(rx)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors cursor-pointer"
                        >
                          <ShoppingCart className="w-3.5 h-3.5" />
                          Dispense at POS
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* New Prescription Modal */}
      {newRxOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateRx}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Log Patient Prescription</h3>
              <button
                type="button"
                onClick={() => setNewRxOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-1">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Patient *</label>
                  <select required value={patientId} onChange={(e) => setPatientId(e.target.value)} className={inputCls}>
                    <option value="">Select patient…</option>
                    {patients.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.fullName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Prescriber Name *</label>
                  <input
                    type="text"
                    required
                    value={prescriberName}
                    onChange={(e) => setPrescriberName(e.target.value)}
                    placeholder="Dr. Jane Wambui"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">KMPDC / Reg No.</label>
                  <input
                    type="text"
                    value={prescriberLicense}
                    onChange={(e) => setPrescriberLicense(e.target.value)}
                    placeholder="KMPDC-A10291"
                    className={inputCls}
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Prescribed Medicines</label>
                  <button
                    type="button"
                    onClick={() => {
                      const prod = products[0];
                      if (!prod) return;
                      setRxItems((prev) => [
                        ...prev,
                        {
                          productId: prod.id,
                          drugName: prod.brandName,
                          dosageInstructions: '1 tab BD x 5 days',
                          durationDays: 5,
                          qtyPrescribed: 1,
                        },
                      ]);
                    }}
                    className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    + Add Medicine
                  </button>
                </div>

                {rxItems.map((item, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5">
                    <select
                      value={item.productId}
                      onChange={(e) => {
                        const prod = products.find((p) => p.id === e.target.value);
                        if (!prod) return;
                        setRxItems((prev) =>
                          prev.map((it, i) =>
                            i === idx ? { ...it, productId: prod.id, drugName: prod.brandName } : it
                          )
                        );
                      }}
                      className="col-span-4 px-2 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
                    >
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.brandName}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={item.dosageInstructions}
                      onChange={(e) =>
                        setRxItems((prev) =>
                          prev.map((it, i) =>
                            i === idx ? { ...it, dosageInstructions: e.target.value } : it
                          )
                        )
                      }
                      placeholder="Sig / Dosage (e.g. 1 tab TDS)"
                      className="col-span-4 px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
                    />
                    <input
                      type="number"
                      min={1}
                      value={item.durationDays}
                      onChange={(e) =>
                        setRxItems((prev) =>
                          prev.map((it, i) =>
                            i === idx ? { ...it, durationDays: Number(e.target.value) || 1 } : it
                          )
                        )
                      }
                      title="Duration (days)"
                      className="col-span-1 px-2 py-1.5 text-xs font-mono-num bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md text-center text-slate-900 dark:text-slate-100"
                    />
                    <input
                      type="number"
                      min={1}
                      value={item.qtyPrescribed}
                      onChange={(e) =>
                        setRxItems((prev) =>
                          prev.map((it, i) =>
                            i === idx ? { ...it, qtyPrescribed: Number(e.target.value) || 1 } : it
                          )
                        )
                      }
                      title="Packs/Units"
                      className="col-span-2 px-2 py-1.5 text-xs font-mono-num bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md text-center text-slate-900 dark:text-slate-100"
                    />
                    <button
                      type="button"
                      onClick={() => setRxItems((prev) => prev.filter((_, i) => i !== idx))}
                      className="col-span-1 flex justify-center text-slate-400 hover:text-red-600 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Clinical Notes</label>
                <textarea
                  rows={2}
                  value={clinicalNotes}
                  onChange={(e) => setClinicalNotes(e.target.value)}
                  placeholder="Counseling instructions, substitution notes, or follow-up…"
                  className={inputCls}
                />
              </div>
            </div>

            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setNewRxOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                {saving ? 'Saving…' : isPharmacistOrAdmin ? 'Save & Verify Rx' : 'Queue for Pharmacist'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Clinical Review Drawer Modal */}
      {inspectRx && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 font-mono-num">{inspectRx.rxNumber}</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Patient: {inspectRx.patientName} · Prescriber: {inspectRx.prescriberName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectRx(null)}
                className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 max-h-[70vh] overflow-y-auto">
              {inspectAlerts.length > 0 && (
                <div className="space-y-2">
                  {inspectAlerts.map((alert, i) => (
                    <div
                      key={i}
                      className={`p-3 rounded-lg border text-xs flex items-start gap-2 ${
                        alert.severity === 'critical'
                          ? 'bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-800 text-red-900 dark:text-red-200'
                          : 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                      }`}
                    >
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-semibold">{alert.title}</div>
                        <div className="mt-0.5">{alert.detail}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-100 dark:divide-slate-800">
                {inspectRx.items.map((it, i) => (
                  <div key={i} className="p-3 flex items-center justify-between text-xs">
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">{it.drugName}</div>
                      <div className="text-slate-500 dark:text-slate-400 mt-0.5">{it.dosageInstructions}</div>
                      {it.dispensedAt && (
                        <div className="text-[11px] text-emerald-600 font-medium mt-0.5">
                          Dispensed {it.dispensedQty ?? it.qtyPrescribed} units · {formatTimestamp(it.dispensedAt)}
                        </div>
                      )}
                    </div>
                    <div className="font-mono-num text-right text-slate-700 dark:text-slate-300">
                      <div>Prescribed: {it.qtyPrescribed}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {it.durationDays} days
                        {typeof it.dispensedQty === 'number' ? ` · Dispensed ${it.dispensedQty}` : ''}
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {inspectRx.clinicalNotes && (
                <div className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg p-3 text-xs text-slate-700 dark:text-slate-300">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">Notes:</span> {inspectRx.clinicalNotes}
                </div>
              )}

              {inspectRx.verifiedByName && (
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Verified by <span className="font-medium text-slate-800 dark:text-slate-200">{inspectRx.verifiedByName}</span>
                </div>
              )}
            </div>

            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-end gap-2">
              {inspectRx.status === 'pending' && isPharmacistOrAdmin && (
                <>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleUpdateRxStatus(inspectRx, 'cancelled')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-red-700 dark:text-red-400 bg-white dark:bg-slate-900 border border-red-200 dark:border-red-800 hover:bg-red-50 rounded-lg cursor-pointer"
                  >
                    <XCircle className="w-4 h-4" />
                    Reject / Cancel
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleUpdateRxStatus(inspectRx, 'verified')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    Verify Clinical Safety
                  </button>
                </>
              )}
              {inspectRx.status === 'verified' && (
                <button
                  type="button"
                  onClick={() => {
                    onSendToPos(inspectRx);
                    setInspectRx(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer"
                >
                  <ShoppingCart className="w-4 h-4" />
                  Load into POS Counter
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
