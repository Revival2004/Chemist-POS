import React, { useEffect, useMemo, useState } from 'react';
import {
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  AlertTriangle,
  BookOpen,
  Check,
  HandCoins,
  HeartPulse,
  MessageCircle,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  UserCheck,
  X,
} from 'lucide-react';
import { computeLoyaltyTier, formatKES, formatTimestamp, generateDocId, sanitizeString } from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { isNetworkOrOfflineError, OfflineQueuedOp } from '../lib/offlineCache';
import { useSessionState } from '../lib/sessionProgress';
import { scopedCollection, scopedDoc } from '../lib/tenantScope';
import { isValidKraPin, normalizeKraPin } from '../lib/etims';
import { resolveIndustryDefinition } from '../lib/industryRegistry';
import {
  BLUEPRINT_LIMITS,
  CreditPayment,
  Patient,
  Prescription,
  Sale,
  StaffMember,
  StoreSettings,
} from '../types/pharmacy';

interface PatientsViewProps {
  staff: StaffMember;
  settings?: StoreSettings;
  patients: Patient[];
  prescriptions: Prescription[];
  sales: Sale[];
  activeBranchId?: string;
  activeBranchName?: string;
  openAddNonce?: number;
  onConsumeAddNonce?: () => void;
  isOffline?: boolean;
  onQueueOfflineOp?: (op: OfflineQueuedOp) => void;
  onStartPosForPatient: (patientId: string) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

export const PatientsView: React.FC<PatientsViewProps> = ({
  staff,
  settings,
  patients,
  prescriptions,
  sales,
  activeBranchId,
  activeBranchName,
  openAddNonce,
  onConsumeAddNonce,
  isOffline = false,
  onQueueOfflineOp,
  onStartPosForPatient,
  onNotify,
}) => {
  const [search, setSearch] = useSessionState<string>('pat_search', '');
  const [modalOpen, setModalOpen] = useSessionState<boolean>('pat_modal_open', false);
  const [editing, setEditing] = useSessionState<Patient | null>('pat_editing', null);
  const [selectedPatient, setSelectedPatient] = useSessionState<Patient | null>('pat_selected', null);
  const [saving, setSaving] = useState(false);

  // Form fields
  const [fullName, setFullName] = useSessionState<string>('pat_full_name', '');
  const [phone, setPhone] = useSessionState<string>('pat_phone', '');
  const [email, setEmail] = useSessionState<string>('pat_email', '');
  const [customerRef, setCustomerRef] = useSessionState<string>('pat_cust_ref', '');
  const [dateOfBirth, setDateOfBirth] = useSessionState<string>('pat_dob', '');
  const [gender, setGender] = useSessionState<'Female' | 'Male' | 'Other'>('pat_gender', 'Female');
  const [insuranceProvider, setInsuranceProvider] = useSessionState<string>('pat_ins_prov', '');
  const [insuranceMemberNo, setInsuranceMemberNo] = useSessionState<string>('pat_ins_no', '');
  const [kraPin, setKraPin] = useSessionState<string>('pat_kra_pin', '');
  const [creditLimitInput, setCreditLimitInput] = useSessionState<string>('pat_credit_limit', '');
  const [debtFilter, setDebtFilter] = useSessionState<'all' | 'owing' | 'at_limit'>('pat_debt_filter', 'all');
  const [allergiesText, setAllergiesText] = useSessionState<string>('pat_allergies', '');
  const [conditionsText, setConditionsText] = useSessionState<string>('pat_conditions', '');
  const [notes, setNotes] = useSessionState<string>('pat_notes', '');

  // Credit Ledger / Lipa Pole Pole modal state
  const [ledgerPatient, setLedgerPatient] = useState<Patient | null>(null);
  const [ledgerEntries, setLedgerEntries] = useState<CreditPayment[]>([]);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerFormMode, setLedgerFormMode] = useState<'repayment' | 'charge'>('repayment');
  const [repayAmount, setRepayAmount] = useState('');
  const [repayMethod, setRepayMethod] = useState<'cash' | 'mpesa' | 'card' | 'bank'>('mpesa');
  const [repayRef, setRepayRef] = useState('');
  const [repayNotes, setRepayNotes] = useState('');
  const [repaySaving, setRepaySaving] = useState(false);
  const [chargeAmount, setChargeAmount] = useState('');
  const [chargeRef, setChargeRef] = useState('');
  const [chargeNotes, setChargeNotes] = useState('');
  const [editingLimitInline, setEditingLimitInline] = useState(false);
  const [inlineLimitDraft, setInlineLimitDraft] = useState('');
  const [inlineLimitSaving, setInlineLimitSaving] = useState(false);

  const activeIndustry = useMemo(
    () => resolveIndustryDefinition(settings?.industryId),
    [settings?.industryId]
  );
  const isPharmacy = activeIndustry.id === 'pharmacy';
  const customerNoun = activeIndustry.customerNoun;
  const isPharmacistOrAdmin = staff.role === 'admin' || staff.role === 'pharmacist';

  useEffect(() => {
    if (!openAddNonce) return;
    setEditing(null);
    setFullName('');
    setPhone('');
    setEmail('');
    setCustomerRef('');
    setDateOfBirth('');
    setGender('Female');
    setInsuranceProvider('');
    setInsuranceMemberNo('');
    setKraPin('');
    setCreditLimitInput('');
    setAllergiesText('');
    setConditionsText('');
    setNotes('');
    setModalOpen(true);
    onConsumeAddNonce?.();
  }, [openAddNonce]);

  const patientSpendMap = useMemo(() => {
    const map = new Map<string, { orders: number; totalSpend: number }>();
    for (const s of sales) {
      if (s.status === 'refunded' || !s.patientId) continue;
      const cur = map.get(s.patientId) || { orders: 0, totalSpend: 0 };
      cur.orders += 1;
      cur.totalSpend = Number((cur.totalSpend + s.grandTotal).toFixed(2));
      map.set(s.patientId, cur);
    }
    return map;
  }, [sales]);

  const getCreditUtilization = (pat: Patient) => {
    const bal = Math.max(0, Number(pat.creditBalance || 0));
    const lim = Math.max(0, Number(pat.creditLimit || 0));
    const pct = lim > 0 ? Math.min(100, (bal / lim) * 100) : 0;
    const isOver = lim > 0 && bal > lim + 0.01;
    const isNear = lim > 0 && !isOver && bal / lim >= 0.8;
    const avail = lim > 0 ? Math.max(0, Number((lim - bal).toFixed(2))) : null;
    return { bal, lim, pct, isOver, isNear, avail };
  };

  const creditSummary = useMemo(() => {
    let totalOwed = 0;
    let totalLimits = 0;
    let owingCount = 0;
    let atLimitCount = 0;
    for (const p of patients) {
      const bal = Math.max(0, Number(p.creditBalance || 0));
      const lim = Math.max(0, Number(p.creditLimit || 0));
      if (lim > 0) totalLimits += lim;
      if (bal > 0.009) {
        totalOwed += bal;
        owingCount += 1;
      }
      if (lim > 0 && bal / lim >= 0.8) {
        atLimitCount += 1;
      }
    }
    return {
      totalOwed: Number(totalOwed.toFixed(2)),
      totalLimits: Number(totalLimits.toFixed(2)),
      owingCount,
      atLimitCount,
    };
  }, [patients]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return patients.filter((p) => {
      const bal = Math.max(0, Number(p.creditBalance || 0));
      const lim = Math.max(0, Number(p.creditLimit || 0));
      if (debtFilter === 'owing' && bal <= 0.009) return false;
      if (debtFilter === 'at_limit' && !(lim > 0 && bal / lim >= 0.8)) return false;
      if (!q) return true;
      return (
        p.fullName.toLowerCase().includes(q) ||
        p.phone.toLowerCase().includes(q) ||
        (p.email || '').toLowerCase().includes(q) ||
        (p.customerRef || '').toLowerCase().includes(q) ||
        (p.insuranceMemberNo || '').toLowerCase().includes(q)
      );
    });
  }, [patients, search, debtFilter]);

  const ledgerTotals = useMemo(() => {
    let charged = 0;
    let repaid = 0;
    for (const entry of ledgerEntries) {
      if (entry.type === 'charge') charged += Number(entry.amount || 0);
      else repaid += Number(entry.amount || 0);
    }
    return {
      charged: Number(charged.toFixed(2)),
      repaid: Number(repaid.toFixed(2)),
    };
  }, [ledgerEntries]);

  const activeLedgerPatient = useMemo(() => {
    if (!ledgerPatient) return null;
    return patients.find((p) => p.id === ledgerPatient.id) || ledgerPatient;
  }, [ledgerPatient, patients]);

  const activeSelectedPatient = useMemo(() => {
    if (!selectedPatient) return null;
    return patients.find((p) => p.id === selectedPatient.id) || selectedPatient;
  }, [selectedPatient, patients]);

  const toTimestampMs = (val: unknown): number => {
    if (!val) return 0;
    if (typeof val === 'object' && val !== null && 'toMillis' in val && typeof (val as { toMillis: () => number }).toMillis === 'function') {
      return (val as { toMillis: () => number }).toMillis();
    }
    if (val instanceof Date) return val.getTime();
    if (typeof val === 'string' || typeof val === 'number') {
      const t = new Date(val).getTime();
      return Number.isFinite(t) ? t : 0;
    }
    return 0;
  };

  const fetchCreditLedger = async (patientId: string) => {
    setLedgerLoading(true);
    try {
      const q = query(
        scopedCollection(db, 'creditPayments'),
        where('patientId', '==', patientId),
        limit(50)
      );
      const snap = await getDocs(q);
      const rows: CreditPayment[] = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<CreditPayment, 'id'>),
      }));
      rows.sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));
      setLedgerEntries(rows);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'creditPayments');
    } finally {
      setLedgerLoading(false);
    }
  };

  const openCreditLedger = (pat: Patient) => {
    setLedgerPatient(pat);
    const bal = Math.max(0, Number(pat.creditBalance || 0));
    setLedgerFormMode(bal > 0 || !isPharmacistOrAdmin ? 'repayment' : 'charge');
    setRepayAmount(bal > 0 ? String(bal) : '');
    setRepayMethod('mpesa');
    setRepayRef('');
    setRepayNotes('');
    setChargeAmount('');
    setChargeRef('');
    setChargeNotes('');
    setEditingLimitInline(false);
    setInlineLimitDraft(pat.creditLimit && pat.creditLimit > 0 ? String(pat.creditLimit) : '');
    setLedgerEntries([]);
    if (!isOffline) {
      void fetchCreditLedger(pat.id);
    }
  };

  const handleSaveInlineLimit = async () => {
    if (!activeLedgerPatient || !isPharmacistOrAdmin || inlineLimitSaving) return;
    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      onNotify('Updating credit limits requires an active internet connection.', 'error');
      return;
    }
    const nextLimit = Math.max(0, Number(Number(inlineLimitDraft || 0).toFixed(2)));
    if (!Number.isFinite(nextLimit) || nextLimit > 100000000) {
      onNotify('Credit limit must be between 0 and 100,000,000.', 'error');
      return;
    }
    setInlineLimitSaving(true);
    try {
      await updateDoc(scopedDoc(db, 'patients', activeLedgerPatient.id), {
        creditLimit: nextLimit,
        updatedAt: serverTimestamp(),
      });
      setEditingLimitInline(false);
      onNotify(
        nextLimit > 0
          ? `Credit limit for ${activeLedgerPatient.fullName} updated to ${formatKES(nextLimit)}.`
          : `Credit limit removed (unlimited) for ${activeLedgerPatient.fullName}.`,
        'success'
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, 'patients');
    } finally {
      setInlineLimitSaving(false);
    }
  };

  const handleRecordManualCharge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLedgerPatient || !isPharmacistOrAdmin || repaySaving) return;
    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      onNotify('Adding credit charges requires an active internet connection.', 'error');
      return;
    }
    const amt = Number(Number(chargeAmount).toFixed(2));
    if (!Number.isFinite(amt) || amt <= 0 || amt > 100000000) {
      onNotify('Enter a valid credit charge amount greater than zero.', 'error');
      return;
    }
    setRepaySaving(true);
    try {
      const paymentId = generateDocId('crd');
      const now = serverTimestamp();
      let computedAfter = 0;

      await runTransaction(db, async (tx) => {
        const patientRef = scopedDoc(db, 'patients', activeLedgerPatient.id);
        const pSnap = await tx.get(patientRef);
        if (!pSnap.exists()) {
          throw new Error(`${customerNoun} record no longer exists.`);
        }
        const livePat = pSnap.data() as Patient;
        const balanceBefore = Math.max(0, Number(livePat.creditBalance || 0));
        const liveLimit = Math.max(0, Number(livePat.creditLimit || 0));
        const balanceAfter = Number((balanceBefore + amt).toFixed(2));
        if (balanceAfter > 100000000) {
          throw new Error('Balance exceeds the maximum allowed amount (100,000,000).');
        }
        if (liveLimit > 0 && balanceAfter > liveLimit + 0.01) {
          const avail = Math.max(0, Number((liveLimit - balanceBefore).toFixed(2)));
          throw new Error(
            `Exceeds credit limit (${formatKES(liveLimit)}). Available credit: ${formatKES(avail)}. Raise the limit above to proceed.`
          );
        }
        computedAfter = balanceAfter;

        tx.update(patientRef, {
          creditBalance: balanceAfter,
          updatedAt: now,
        });

        const cleanNotes = sanitizeString(chargeNotes || 'Manual credit / opening balance', 300);
        const cleanRef = sanitizeString(chargeRef, 80);
        const entryPayload: Record<string, unknown> = {
          patientId: activeLedgerPatient.id,
          patientName: sanitizeString(livePat.fullName || activeLedgerPatient.fullName, 140),
          type: 'charge',
          amount: amt,
          method: 'credit',
          balanceBefore,
          balanceAfter,
          recordedByUid: staff.uid,
          recordedByName: sanitizeString(staff.displayName || 'Staff', 120),
          createdAt: now,
        };
        if (cleanRef) entryPayload.reference = cleanRef;
        if (cleanNotes) entryPayload.notes = cleanNotes;
        if (activeBranchId) entryPayload.branchId = sanitizeString(activeBranchId, 128);
        if (activeBranchName) entryPayload.branchName = sanitizeString(activeBranchName, 100);
        tx.set(scopedDoc(db, 'creditPayments', paymentId), entryPayload);
      });

      onNotify(
        `Added ${formatKES(amt)} debt charge for ${activeLedgerPatient.fullName}. New balance: ${formatKES(computedAfter)}.`,
        'success'
      );
      setChargeAmount('');
      setChargeRef('');
      setChargeNotes('');
      setRepayAmount(String(computedAfter));
      setLedgerFormMode('repayment');
      await fetchCreditLedger(activeLedgerPatient.id);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to record credit charge.';
      if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('insufficient')) {
        handleFirestoreError(error, OperationType.WRITE, 'creditPayments');
      } else {
        onNotify(msg, 'error');
      }
    } finally {
      setRepaySaving(false);
    }
  };

  const handleRecordRepayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLedgerPatient || repaySaving) return;
    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      onNotify('Recording credit repayments requires an active internet connection.', 'error');
      return;
    }
    const amt = Number(Number(repayAmount).toFixed(2));
    if (!Number.isFinite(amt) || amt <= 0) {
      onNotify('Enter a repayment amount greater than zero.', 'error');
      return;
    }
    const currentBal = Math.max(0, Number(activeLedgerPatient.creditBalance || 0));
    if (currentBal <= 0) {
      onNotify(`${activeLedgerPatient.fullName} has no outstanding credit balance.`, 'info');
      return;
    }
    if (amt > currentBal + 0.01) {
      onNotify(`Repayment exceeds current debt balance (${formatKES(currentBal)}).`, 'error');
      return;
    }
    if (repayMethod === 'mpesa' && repayRef.trim().length < 4) {
      onNotify('Enter the M-Pesa confirmation code for tracking (min 4 characters).', 'error');
      return;
    }

    setRepaySaving(true);
    try {
      const paymentId = generateDocId('crd');
      const now = serverTimestamp();
      let computedAfter = currentBal;

      await runTransaction(db, async (tx) => {
        const patientRef = scopedDoc(db, 'patients', activeLedgerPatient.id);
        const pSnap = await tx.get(patientRef);
        if (!pSnap.exists()) {
          throw new Error(`${customerNoun} record no longer exists.`);
        }
        const livePat = pSnap.data() as Patient;
        const balanceBefore = Math.max(0, Number(livePat.creditBalance || 0));
        if (amt > balanceBefore + 0.01) {
          throw new Error(
            `Repayment (${formatKES(amt)}) exceeds live balance (${formatKES(balanceBefore)}).`
          );
        }
        const balanceAfter = Math.max(0, Number((balanceBefore - amt).toFixed(2)));
        computedAfter = balanceAfter;

        tx.update(patientRef, {
          creditBalance: balanceAfter,
          updatedAt: now,
        });

        const cleanNotes = sanitizeString(repayNotes || 'Lipa pole pole repayment', 300);
        const cleanRef = sanitizeString(repayRef, 80);
        const entryPayload: Record<string, unknown> = {
          patientId: activeLedgerPatient.id,
          patientName: sanitizeString(livePat.fullName || activeLedgerPatient.fullName, 140),
          type: 'repayment',
          amount: amt,
          method: repayMethod,
          balanceBefore,
          balanceAfter,
          recordedByUid: staff.uid,
          recordedByName: sanitizeString(staff.displayName || 'Staff', 120),
          createdAt: now,
        };
        if (cleanRef) entryPayload.reference = cleanRef;
        if (cleanNotes) entryPayload.notes = cleanNotes;
        if (activeBranchId) entryPayload.branchId = sanitizeString(activeBranchId, 128);
        if (activeBranchName) entryPayload.branchName = sanitizeString(activeBranchName, 100);
        tx.set(scopedDoc(db, 'creditPayments', paymentId), entryPayload);
      });

      onNotify(
        `Recorded ${formatKES(amt)} repayment for ${activeLedgerPatient.fullName}. New balance: ${formatKES(computedAfter)}.`,
        'success'
      );
      setRepayAmount(computedAfter > 0 ? String(computedAfter) : '');
      setRepayRef('');
      setRepayNotes('');
      await fetchCreditLedger(activeLedgerPatient.id);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to record repayment.';
      if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('insufficient')) {
        handleFirestoreError(error, OperationType.WRITE, 'creditPayments');
      } else {
        onNotify(msg, 'error');
      }
    } finally {
      setRepaySaving(false);
    }
  };

  const buildWhatsAppReminderUrl = (pat: Patient): string | null => {
    const bal = Math.max(0, Number(pat.creditBalance || 0));
    if (!pat.phone || bal <= 0) return null;
    let digits = pat.phone.replace(/\D/g, '');
    if (digits.startsWith('0') && digits.length === 10) {
      digits = `254${digits.slice(1)}`;
    } else if ((digits.startsWith('7') || digits.startsWith('1')) && digits.length === 9) {
      digits = `254${digits}`;
    }
    if (digits.length < 10) return null;
    const storeName = settings?.pharmacyName || 'our store';
    const text = `Hello ${pat.fullName}, this is a friendly reminder from ${storeName}. Your outstanding credit balance is ${formatKES(bal)}. You can settle easily via M-Pesa or at the counter (lipa pole pole). Thank you!`;
    return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
  };

  const openModal = (pat?: Patient) => {
    if (pat) {
      setEditing(pat);
      setFullName(pat.fullName);
      setPhone(pat.phone);
      setEmail(pat.email || '');
      setCustomerRef(pat.customerRef || '');
      setDateOfBirth(pat.dateOfBirth || '');
      setGender(pat.gender);
      setInsuranceProvider(pat.insuranceProvider || '');
      setInsuranceMemberNo(pat.insuranceMemberNo || '');
      setKraPin(pat.kraPin || '');
      setCreditLimitInput(pat.creditLimit && pat.creditLimit > 0 ? String(pat.creditLimit) : '');
      setAllergiesText(pat.allergies.join(', '));
      setConditionsText(pat.chronicConditions.join(', '));
      setNotes(pat.notes || '');
    } else {
      setEditing(null);
      setFullName('');
      setPhone('');
      setEmail('');
      setCustomerRef(`CUST-${Math.floor(1000 + Math.random() * 9000)}`);
      setDateOfBirth('');
      setGender('Female');
      setInsuranceProvider('');
      setInsuranceMemberNo('');
      setKraPin('');
      setCreditLimitInput('');
      setAllergiesText('');
      setConditionsText('');
      setNotes('');
    }
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim() || !phone.trim()) {
      onNotify('Patient name and phone number are required.', 'error');
      return;
    }
    const cleanKraPin = normalizeKraPin(kraPin);
    if (cleanKraPin && !isValidKraPin(cleanKraPin)) {
      onNotify('Invalid Customer KRA PIN (expected e.g. A012345678Z).', 'error');
      return;
    }

    setSaving(true);
    const allergies = allergiesText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, BLUEPRINT_LIMITS.allergiesMax);
    const chronicConditions = conditionsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, BLUEPRINT_LIMITS.allergiesMax);

    const now = serverTimestamp();
    const patientId = editing ? editing.id : generateDocId('pat');
    const cleanFullName = sanitizeString(fullName, BLUEPRINT_LIMITS.productNameMax);
    const cleanPhone = sanitizeString(phone, BLUEPRINT_LIMITS.phoneMax);
    const cleanEmail = sanitizeString(email, BLUEPRINT_LIMITS.emailMax);
    const cleanCustRef = sanitizeString(
      customerRef || `CUST-${Math.floor(1000 + Math.random() * 9000)}`,
      40
    );
    const cleanDob = sanitizeString(dateOfBirth, 20);
    const cleanInsProv = sanitizeString(insuranceProvider, 80);
    const cleanInsNo = sanitizeString(insuranceMemberNo, 60);
    const cleanNotes = sanitizeString(notes, BLUEPRINT_LIMITS.notesMax);
    const parsedCreditLimit = Math.max(0, Number(creditLimitInput) || 0);
    if (parsedCreditLimit > 100000000) {
      onNotify('Credit limit must be 100,000,000 or less.', 'error');
      setSaving(false);
      return;
    }

    const queuePatientOffline = () => {
      if (!onQueueOfflineOp) {
        onNotify('Offline customer queueing is unavailable right now.', 'error');
        return;
      }
      onQueueOfflineOp({
        id: generateDocId('qop'),
        type: 'patient_upsert',
        createdAtIso: new Date().toISOString(),
        mode: editing ? 'update' : 'create',
        patientId,
        isPharmacistOrAdmin,
        createdByUid: staff.uid,
        data: {
          fullName: editing && !isPharmacistOrAdmin ? editing.fullName : cleanFullName,
          phone: cleanPhone,
          email: cleanEmail,
          customerRef: editing && !isPharmacistOrAdmin ? editing.customerRef || '' : cleanCustRef,
          dateOfBirth: editing && !isPharmacistOrAdmin ? editing.dateOfBirth || '' : cleanDob,
          gender: editing && !isPharmacistOrAdmin ? editing.gender : gender,
          insuranceProvider: cleanInsProv,
          insuranceMemberNo: cleanInsNo,
          kraPin: cleanKraPin,
          allergies: editing && !isPharmacistOrAdmin ? editing.allergies : allergies,
          chronicConditions:
            editing && !isPharmacistOrAdmin ? editing.chronicConditions : chronicConditions,
          notes: editing && !isPharmacistOrAdmin ? editing.notes || '' : cleanNotes,
        },
      });
      setModalOpen(false);
      onNotify(
        `Offline Mode: Customer "${cleanFullName}" ${editing ? 'update' : 'profile'} saved locally & queued for sync.`,
        'info'
      );
    };

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queuePatientOffline();
      setSaving(false);
      return;
    }

    try {
      if (editing) {
        if (isPharmacistOrAdmin) {
          await updateDoc(scopedDoc(db, 'patients', editing.id), {
            fullName: cleanFullName,
            phone: cleanPhone,
            email: cleanEmail,
            customerRef: sanitizeString(customerRef, 40),
            dateOfBirth: cleanDob,
            gender,
            insuranceProvider: cleanInsProv,
            insuranceMemberNo: cleanInsNo,
            kraPin: cleanKraPin,
            creditLimit: parsedCreditLimit,
            allergies,
            chronicConditions,
            notes: cleanNotes,
            updatedAt: now,
          });
        } else {
          await updateDoc(scopedDoc(db, 'patients', editing.id), {
            phone: cleanPhone,
            email: cleanEmail,
            insuranceProvider: cleanInsProv,
            insuranceMemberNo: cleanInsNo,
            kraPin: cleanKraPin,
            updatedAt: now,
          });
        }
        onNotify(`Updated ${customerNoun.toLowerCase()} profile for ${fullName}.`, 'success');
      } else {
        await setDoc(scopedDoc(db, 'patients', patientId), {
          fullName: cleanFullName,
          phone: cleanPhone,
          email: cleanEmail,
          customerRef: cleanCustRef,
          dateOfBirth: cleanDob,
          gender,
          insuranceProvider: cleanInsProv,
          insuranceMemberNo: cleanInsNo,
          kraPin: cleanKraPin,
          creditLimit: parsedCreditLimit,
          creditBalance: 0,
          allergies,
          chronicConditions,
          notes: cleanNotes,
          loyaltyPoints: 0,
          lifetimeSpend: 0,
          loyaltyTier: 'Bronze',
          createdByUid: staff.uid,
          createdAt: now,
          updatedAt: now,
        });
        onNotify(`Registered ${customerNoun.toLowerCase()} ${fullName}.`, 'success');
      }
      setModalOpen(false);
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queuePatientOffline();
      } else {
        handleFirestoreError(error, editing ? OperationType.UPDATE : OperationType.CREATE, 'patients');
      }
    } finally {
      setSaving(false);
    }
  };

  const patientSales = useMemo(
    () => (selectedPatient ? sales.filter((s) => s.patientId === selectedPatient.id) : []),
    [selectedPatient, sales]
  );

  const patientRxs = useMemo(
    () => (selectedPatient ? prescriptions.filter((r) => r.patientId === selectedPatient.id) : []),
    [selectedPatient, prescriptions]
  );

  const inputCls =
    'w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600';

  return (
    <div className="space-y-5">
      {/* Credit / Debt Summary KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Total {customerNoun}s
            </div>
            <div className="font-mono-num text-xl font-extrabold text-slate-900 dark:text-slate-100 mt-0.5">
              {patients.length}
            </div>
          </div>
          <UserCheck className="w-5 h-5 text-blue-600 dark:text-blue-400" />
        </div>
        <div className="bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/70 rounded-xl p-4 flex items-center justify-between">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-300">
              Total Credit Owed
            </div>
            <div className="font-mono-num text-xl font-extrabold text-amber-900 dark:text-amber-200 mt-0.5 truncate">
              {formatKES(creditSummary.totalOwed)}
            </div>
            {creditSummary.totalLimits > 0 && (
              <div className="text-[10px] font-mono-num text-amber-700 dark:text-amber-400 mt-0.5">
                of {formatKES(creditSummary.totalLimits)} limits set
              </div>
            )}
          </div>
          <HandCoins className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
        </div>
        <button
          type="button"
          onClick={() => setDebtFilter((f) => (f === 'owing' ? 'all' : 'owing'))}
          className={`text-left border rounded-xl p-4 flex items-center justify-between transition-colors cursor-pointer ${
            debtFilter === 'owing'
              ? 'bg-amber-100 dark:bg-amber-900/40 border-amber-400 dark:border-amber-600'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-amber-300'
          }`}
        >
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
              {customerNoun}s Owing
            </div>
            <div className="font-mono-num text-xl font-extrabold text-slate-900 dark:text-slate-100 mt-0.5">
              {creditSummary.owingCount}
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 ml-2">
                {debtFilter === 'owing' ? 'Filtered' : 'Filter'}
              </span>
            </div>
          </div>
          <BookOpen className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
        </button>
        <button
          type="button"
          onClick={() => setDebtFilter((f) => (f === 'at_limit' ? 'all' : 'at_limit'))}
          className={`text-left border rounded-xl p-4 flex items-center justify-between transition-colors cursor-pointer ${
            debtFilter === 'at_limit'
              ? 'bg-red-50 dark:bg-red-950/40 border-red-400 dark:border-red-700'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-red-300'
          }`}
        >
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
              Near / Over Limit
            </div>
            <div className="font-mono-num text-xl font-extrabold text-slate-900 dark:text-slate-100 mt-0.5">
              {creditSummary.atLimitCount}
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 ml-2">
                {debtFilter === 'at_limit' ? 'Filtered' : '≥80% used'}
              </span>
            </div>
          </div>
          <AlertTriangle
            className={`w-5 h-5 shrink-0 ${
              creditSummary.atLimitCount > 0
                ? 'text-red-500 dark:text-red-400'
                : 'text-slate-300 dark:text-slate-600'
            }`}
          />
        </button>
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[260px]">
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                isPharmacy
                  ? 'Search name, phone, or SHA / insurance ID…'
                  : 'Search name, phone, or reference ID…'
              }
              className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-0.5 text-[11px] font-semibold">
            <button
              type="button"
              onClick={() => setDebtFilter('all')}
              className={`px-3 py-1 rounded-md cursor-pointer ${
                debtFilter === 'all'
                  ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              All ({patients.length})
            </button>
            <button
              type="button"
              onClick={() => setDebtFilter('owing')}
              className={`px-3 py-1 rounded-md cursor-pointer ${
                debtFilter === 'owing'
                  ? 'bg-white dark:bg-slate-900 text-amber-700 dark:text-amber-300 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              With Debt ({creditSummary.owingCount})
            </button>
            <button
              type="button"
              onClick={() => setDebtFilter('at_limit')}
              className={`px-3 py-1 rounded-md cursor-pointer ${
                debtFilter === 'at_limit'
                  ? 'bg-white dark:bg-slate-900 text-red-700 dark:text-red-300 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Near/Over Limit ({creditSummary.atLimitCount})
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={() => openModal()}
          className="inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          Register {customerNoun}
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div
          className={`${
            activeSelectedPatient ? 'lg:col-span-7' : 'lg:col-span-12'
          } bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden`}
        >
          {filtered.length === 0 ? (
            <div className="p-12 text-center">
              <HeartPulse className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                No {customerNoun}s Yet
              </h3>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-3 px-4">{customerNoun}</th>
                    <th className="py-3 px-4">Contact</th>
                    <th className="py-3 px-4">Loyalty &amp; Spend</th>
                    <th className="py-3 px-4">Credit / Debt</th>
                    {isPharmacy && <th className="py-3 px-4">Insurance / SHA</th>}
                    {isPharmacy && <th className="py-3 px-4">Allergies &amp; Conditions</th>}
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {filtered.map((pat) => {
                    const spendStats = patientSpendMap.get(pat.id) || { orders: 0, totalSpend: 0 };
                    const lifetimeSpend = Math.max(pat.lifetimeSpend || 0, spendStats.totalSpend);
                    const tier = pat.loyaltyTier || computeLoyaltyTier(lifetimeSpend, settings);
                    const points = pat.loyaltyPoints || 0;
                    return (
                    <tr
                      key={pat.id}
                      onClick={() => setSelectedPatient(pat)}
                      className={`hover:bg-blue-50/50 dark:hover:bg-blue-950/30 transition-colors cursor-pointer ${
                        selectedPatient?.id === pat.id ? 'bg-blue-50/70 dark:bg-blue-950/50' : ''
                      }`}
                    >
                      <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100">
                        <div className="flex items-center gap-2">
                          <span>{pat.fullName}</span>
                          {pat.customerRef && (
                            <span className="font-mono-num text-[10px] font-medium text-slate-400">
                              {pat.customerRef}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
                          {pat.gender}{pat.dateOfBirth ? ` · DOB ${pat.dateOfBirth}` : ''}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                        <div className="font-mono-num">{pat.phone}</div>
                        {pat.email && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[160px]">
                            {pat.email}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-mono-num font-bold text-[#1565C0] dark:text-blue-400">
                          {points.toLocaleString('en-KE')} pts ·{' '}
                          <span
                            className={
                              tier === 'Gold'
                                ? 'text-amber-600 dark:text-amber-400'
                                : tier === 'Silver'
                                ? 'text-slate-600 dark:text-slate-300'
                                : 'text-slate-500 dark:text-slate-400'
                            }
                          >
                            {tier}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                          {formatKES(lifetimeSpend)} · {spendStats.orders} orders
                        </div>
                      </td>
                      <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                        {(() => {
                          const { bal, lim, pct, isOver, isNear } = getCreditUtilization(pat);
                          return (
                            <button
                              type="button"
                              onClick={() => openCreditLedger(pat)}
                              className="text-left group cursor-pointer w-32"
                            >
                              <div
                                className={`font-mono-num font-bold ${
                                  isOver
                                    ? 'text-red-600 dark:text-red-400 group-hover:underline'
                                    : bal > 0
                                    ? 'text-amber-700 dark:text-amber-400 group-hover:underline'
                                    : 'text-emerald-600 dark:text-emerald-400'
                                }`}
                              >
                                {bal > 0 ? `Owes ${formatKES(bal)}` : 'Clear'}
                              </div>
                              <div className="text-[10px] font-mono-num text-slate-500 dark:text-slate-400">
                                {lim > 0
                                  ? `Limit ${formatKES(lim)}${isOver ? ' · Over' : ''}`
                                  : 'No limit · Ledger'}
                              </div>
                              {lim > 0 && (
                                <div className="mt-1 h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                                  <div
                                    className={`h-full rounded-full transition-all ${
                                      isOver
                                        ? 'bg-red-500'
                                        : isNear
                                        ? 'bg-amber-500'
                                        : 'bg-emerald-500'
                                    }`}
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              )}
                            </button>
                          );
                        })()}
                      </td>
                      {isPharmacy && (
                        <>
                          <td className="py-3 px-4 text-slate-600 dark:text-slate-400">
                            {pat.insuranceProvider ? (
                              <div>
                                <span className="font-medium text-slate-800 dark:text-slate-200">{pat.insuranceProvider}</span>
                                {pat.insuranceMemberNo && (
                                  <div className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400">
                                    {pat.insuranceMemberNo}
                                  </div>
                                )}
                              </div>
                            ) : (
                              'Self-Pay'
                            )}
                          </td>
                          <td className="py-3 px-4">
                            {pat.allergies.length > 0 ? (
                              <span className="font-semibold text-red-600">
                                Allergies: {pat.allergies.join(', ')}
                              </span>
                            ) : (
                              <span className="text-slate-500 dark:text-slate-400">No known allergies</span>
                            )}
                            {pat.chronicConditions.length > 0 && (
                              <div className="text-[11px] text-blue-700 dark:text-blue-400 mt-0.5">
                                {pat.chronicConditions.join(' · ')}
                              </div>
                            )}
                          </td>
                        </>
                      )}
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-1.5" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => openCreditLedger(pat)}
                          className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg border cursor-pointer ${
                            Number(pat.creditBalance || 0) > 0
                              ? 'text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-700 hover:bg-amber-100'
                              : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          Ledger
                        </button>
                        <button
                          type="button"
                          onClick={() => openModal(pat)}
                          className="px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => onStartPosForPatient(pat.id)}
                          className="px-2.5 py-1.5 text-xs font-semibold text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 border border-blue-200 dark:border-blue-800 rounded-lg cursor-pointer"
                        >
                          New Sale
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

        {/* Patient Clinical History Side Panel */}
        {selectedPatient && (
          <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50/70 dark:bg-slate-950">
              <div className="flex items-center gap-2.5">
                <UserCheck className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">{selectedPatient.fullName}</h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">{selectedPatient.phone}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedPatient(null)}
                className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[600px] overflow-y-auto text-xs">
              {(() => {
                const pat = activeSelectedPatient || selectedPatient;
                const stats = patientSpendMap.get(pat.id) || { orders: 0, totalSpend: 0 };
                const spend = Math.max(pat.lifetimeSpend || 0, stats.totalSpend);
                const tier = pat.loyaltyTier || computeLoyaltyTier(spend, settings);
                const pts = pat.loyaltyPoints || 0;
                const bal = Math.max(0, Number(pat.creditBalance || 0));
                const lim = Number(pat.creditLimit || 0);
                return (
                  <div className="space-y-3">
                    <div className="grid grid-cols-3 gap-2 bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800 rounded-xl p-3">
                      <div>
                        <div className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">Tier</div>
                        <div className="font-bold text-[#102A43] dark:text-slate-100 mt-0.5">{tier}</div>
                      </div>
                      <div>
                        <div className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">Loyalty Points</div>
                        <div className="font-mono-num font-bold text-[#1565C0] dark:text-blue-400 mt-0.5">
                          {pts.toLocaleString('en-KE')} pts
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">Lifetime Spend</div>
                        <div className="font-mono-num font-bold text-[#16A36A] dark:text-emerald-400 mt-0.5">
                          {formatKES(spend)}
                        </div>
                      </div>
                    </div>

                    {(() => {
                      const { pct, isOver, isNear, avail } = getCreditUtilization(pat);
                      return (
                        <div className="bg-amber-50/80 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/70 rounded-xl p-3 space-y-2">
                          <div className="flex items-center justify-between gap-3">
                            <div>
                              <div className="text-[10px] font-semibold uppercase text-amber-800 dark:text-amber-300">
                                Credit Balance (Lipa Pole Pole)
                              </div>
                              <div className="font-mono-num text-sm font-extrabold text-amber-900 dark:text-amber-100 mt-0.5">
                                {formatKES(bal)}
                                {lim > 0 && (
                                  <span className="text-[11px] font-normal text-amber-700 dark:text-amber-300 ml-1.5">
                                    / {formatKES(lim)} limit
                                  </span>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => openCreditLedger(pat)}
                              className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold rounded-lg cursor-pointer shrink-0"
                            >
                              {bal > 0 ? 'Record Payment' : 'Open Ledger'}
                            </button>
                          </div>
                          {lim > 0 && (
                            <div className="space-y-1">
                              <div className="h-1.5 w-full rounded-full bg-amber-200/70 dark:bg-amber-900/50 overflow-hidden">
                                <div
                                  className={`h-full rounded-full transition-all ${
                                    isOver ? 'bg-red-500' : isNear ? 'bg-amber-500' : 'bg-emerald-500'
                                  }`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                              <div className="flex justify-between text-[10px] font-mono-num text-amber-800 dark:text-amber-300">
                                <span>{pct.toFixed(0)}% used</span>
                                <span>
                                  {isOver
                                    ? `Over limit by ${formatKES(bal - lim)}`
                                    : `${formatKES(avail || 0)} available`}
                                </span>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                );
              })()}

              {selectedPatient.notes && (
                <div className="bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 rounded-lg p-3 text-blue-950 dark:text-blue-200">
                  <div className="font-semibold mb-0.5">{isPharmacy ? 'Clinical Notes' : 'Account Notes'}</div>
                  <div>{selectedPatient.notes}</div>
                </div>
              )}

              {isPharmacy && (
                <div>
                  <h4 className="font-semibold text-slate-900 dark:text-slate-100 mb-2">Prescriptions ({patientRxs.length})</h4>
                  {patientRxs.length === 0 ? (
                    <p className="text-slate-500 dark:text-slate-400">No prescriptions recorded yet.</p>
                  ) : (
                    <div className="space-y-2">
                      {patientRxs.map((rx) => (
                        <div key={rx.id} className="p-3 border border-slate-200 dark:border-slate-800 rounded-lg">
                          <div className="flex justify-between font-semibold">
                            <span className="font-mono-num text-blue-700 dark:text-blue-400">{rx.rxNumber}</span>
                            <span className="capitalize text-slate-700 dark:text-slate-300">{rx.status}</span>
                          </div>
                          <div className="text-slate-500 dark:text-slate-400 mt-1">
                            {rx.items.map((i) => i.drugName).join(' · ')}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div>
                <h4 className="font-semibold text-slate-900 dark:text-slate-100 mb-2">
                  {isPharmacy ? 'Dispensing Receipts' : 'Purchase Receipts'} ({patientSales.length})
                </h4>
                {patientSales.length === 0 ? (
                  <p className="text-slate-500 dark:text-slate-400">No counter purchases recorded yet.</p>
                ) : (
                  <div className="space-y-2">
                    {patientSales.map((s) => (
                      <div key={s.id} className="p-3 border border-slate-200 dark:border-slate-800 rounded-lg flex justify-between items-center">
                        <div>
                          <div className="font-mono-num font-semibold text-slate-900 dark:text-slate-100">{s.receiptNumber}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">{formatTimestamp(s.createdAt)}</div>
                        </div>
                        <div className="font-mono-num font-bold text-blue-700 dark:text-blue-400">{formatKES(s.grandTotal)}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Add / Edit Patient Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSave}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-lg overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                {editing ? `Update ${customerNoun} Profile` : `Register New ${customerNoun}`}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-3.5 max-h-[75vh] overflow-y-auto text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    disabled={Boolean(editing && !isPharmacistOrAdmin)}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Phone Number *</label>
                  <input
                    type="text"
                    required
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+254 7XX XXX XXX"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Email Address</label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="customer@email.com"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Customer Ref / Card #</label>
                  <input
                    type="text"
                    disabled={Boolean(editing && !isPharmacistOrAdmin)}
                    value={customerRef}
                    onChange={(e) => setCustomerRef(e.target.value)}
                    placeholder="CUST-1001"
                    className={`${inputCls} font-mono-num`}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Date of Birth</label>
                  <input
                    type="date"
                    disabled={Boolean(editing && !isPharmacistOrAdmin)}
                    value={dateOfBirth}
                    onChange={(e) => setDateOfBirth(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Gender</label>
                  <select
                    disabled={Boolean(editing && !isPharmacistOrAdmin)}
                    value={gender}
                    onChange={(e) => setGender(e.target.value as 'Female' | 'Male' | 'Other')}
                    className={inputCls}
                  >
                    <option value="Female">Female</option>
                    <option value="Male">Male</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
                {isPharmacy && (
                  <>
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Insurance / SHA Provider</label>
                      <input
                        type="text"
                        value={insuranceProvider}
                        onChange={(e) => setInsuranceProvider(e.target.value)}
                        placeholder="SHA / NHIF, Jubilee, AAR…"
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Member Number</label>
                      <input
                        type="text"
                        value={insuranceMemberNo}
                        onChange={(e) => setInsuranceMemberNo(e.target.value)}
                        className={inputCls}
                      />
                    </div>
                  </>
                )}
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Customer KRA PIN (Optional — for eTIMS Invoices)
                  </label>
                  <input
                    type="text"
                    value={kraPin}
                    onChange={(e) => setKraPin(e.target.value.toUpperCase())}
                    placeholder="e.g. A012345678Z"
                    maxLength={15}
                    className={`${inputCls} font-mono-num uppercase`}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Credit Limit (KSh — Lipa Pole Pole, 0 = no limit)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100000000}
                    step="100"
                    disabled={Boolean(editing && !isPharmacistOrAdmin)}
                    value={creditLimitInput}
                    onChange={(e) => setCreditLimitInput(e.target.value)}
                    placeholder="e.g. 5000 (leave empty or 0 for unlimited)"
                    className={`${inputCls} font-mono-num`}
                  />
                </div>
              </div>

              {isPharmacy && (
                <>
                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Allergies (comma-separated)</label>
                    <input
                      type="text"
                      disabled={Boolean(editing && !isPharmacistOrAdmin)}
                      value={allergiesText}
                      onChange={(e) => setAllergiesText(e.target.value)}
                      placeholder="Penicillin, Sulfa, NSAID…"
                      className={inputCls}
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Chronic Conditions (comma-separated)</label>
                    <input
                      type="text"
                      disabled={Boolean(editing && !isPharmacistOrAdmin)}
                      value={conditionsText}
                      onChange={(e) => setConditionsText(e.target.value)}
                      placeholder="Hypertension, Type 2 Diabetes, Asthma…"
                      className={inputCls}
                    />
                  </div>
                </>
              )}

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {isPharmacy ? 'Clinical Notes' : 'Account Notes'}
                </label>
                <textarea
                  rows={2}
                  disabled={Boolean(editing && !isPharmacistOrAdmin)}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className={inputCls}
                />
              </div>
            </div>

            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                {saving ? 'Saving…' : `Save ${customerNoun}`}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Customer Credit / Debt Ledger Modal (Lipa Pole Pole) */}
      {activeLedgerPatient && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 bg-slate-50/80 dark:bg-slate-950">
              <div className="flex items-center gap-2.5 min-w-0">
                <HandCoins className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
                <div className="min-w-0">
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 truncate">
                    Credit Ledger — {activeLedgerPatient.fullName}
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num truncate">
                    {activeLedgerPatient.phone} · Lipa Pole Pole History
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {(() => {
                  const waUrl = buildWhatsAppReminderUrl(activeLedgerPatient);
                  if (!waUrl) return null;
                  return (
                    <a
                      href={waUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      WhatsApp Reminder
                    </a>
                  );
                })()}
                <button
                  type="button"
                  onClick={() => setLedgerPatient(null)}
                  aria-label="Close credit ledger"
                  className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white rounded-lg cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-6 space-y-5 overflow-y-auto text-xs flex-1">
              {/* Balance Summary Cards & Credit Limit Utilization */}
              {(() => {
                const { bal, lim, pct, isOver, isNear, avail } = getCreditUtilization(activeLedgerPatient);
                return (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/70 rounded-xl p-3.5">
                        <div className="text-[10px] font-semibold uppercase text-amber-800 dark:text-amber-300">
                          Outstanding Debt
                        </div>
                        <div className="font-mono-num text-lg font-extrabold text-amber-900 dark:text-amber-100 mt-0.5">
                          {formatKES(bal)}
                        </div>
                      </div>
                      <div className="bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl p-3.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                            Credit Limit
                          </div>
                          {isPharmacistOrAdmin && !editingLimitInline && (
                            <button
                              type="button"
                              onClick={() => {
                                setInlineLimitDraft(lim > 0 ? String(lim) : '');
                                setEditingLimitInline(true);
                              }}
                              className="inline-flex items-center gap-1 text-[10px] font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                            >
                              <Pencil className="w-2.5 h-2.5" />
                              Edit
                            </button>
                          )}
                        </div>
                        {editingLimitInline ? (
                          <div className="mt-1 flex items-center gap-1.5">
                            <input
                              type="number"
                              min={0}
                              max={100000000}
                              step="100"
                              value={inlineLimitDraft}
                              onChange={(e) => setInlineLimitDraft(e.target.value)}
                              placeholder="0 = no limit"
                              className="w-full px-2 py-1 text-xs font-mono-num bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-600"
                            />
                            <button
                              type="button"
                              disabled={inlineLimitSaving}
                              onClick={() => void handleSaveInlineLimit()}
                              aria-label="Save credit limit"
                              className="p-1.5 bg-blue-700 hover:bg-blue-800 text-white rounded-md cursor-pointer shrink-0"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingLimitInline(false)}
                              aria-label="Cancel credit limit edit"
                              className="p-1.5 text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md cursor-pointer shrink-0"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="font-mono-num text-lg font-extrabold text-slate-900 dark:text-slate-100 mt-0.5">
                            {lim > 0 ? formatKES(lim) : 'No Limit'}
                          </div>
                        )}
                      </div>
                      <div
                        className={`border rounded-xl p-3.5 ${
                          isOver
                            ? 'bg-red-50/70 dark:bg-red-950/30 border-red-200 dark:border-red-800/70'
                            : 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800/60'
                        }`}
                      >
                        <div
                          className={`text-[10px] font-semibold uppercase ${
                            isOver
                              ? 'text-red-700 dark:text-red-300'
                              : 'text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          {isOver ? 'Over Limit By' : 'Available Credit'}
                        </div>
                        <div
                          className={`font-mono-num text-lg font-extrabold mt-0.5 ${
                            isOver
                              ? 'text-red-800 dark:text-red-200'
                              : 'text-emerald-800 dark:text-emerald-200'
                          }`}
                        >
                          {isOver
                            ? formatKES(bal - lim)
                            : avail !== null
                            ? formatKES(avail)
                            : 'Unlimited'}
                        </div>
                      </div>
                    </div>
                    {lim > 0 && (
                      <div className="space-y-1">
                        <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all ${
                              isOver ? 'bg-red-500' : isNear ? 'bg-amber-500' : 'bg-emerald-500'
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <div className="flex justify-between text-[11px] font-mono-num text-slate-600 dark:text-slate-400">
                          <span>{pct.toFixed(1)}% of credit limit utilized</span>
                          <span>{formatKES(bal)} / {formatKES(lim)}</span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {isOffline && (
                <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 rounded-xl px-4 py-2.5 text-[11px] text-amber-900 dark:text-amber-200">
                  You are currently offline. Reconnect to view live ledger history, record payments, or update credit limits.
                </div>
              )}

              {/* Mode Switcher & Repayment / Manual Debt Form */}
              <div className="bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-[11px] font-semibold">
                    <button
                      type="button"
                      onClick={() => setLedgerFormMode('repayment')}
                      className={`px-3 py-1.5 rounded-md cursor-pointer ${
                        ledgerFormMode === 'repayment'
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      Record Repayment
                    </button>
                    {isPharmacistOrAdmin && (
                      <button
                        type="button"
                        onClick={() => setLedgerFormMode('charge')}
                        className={`px-3 py-1.5 rounded-md cursor-pointer ${
                          ledgerFormMode === 'charge'
                            ? 'bg-amber-600 text-white'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        Add Debt / Charge
                      </button>
                    )}
                  </div>

                  {ledgerFormMode === 'repayment' && Number(activeLedgerPatient.creditBalance || 0) > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mr-0.5">
                        Installment:
                      </span>
                      {(
                        [
                          { label: '25%', frac: 0.25 },
                          { label: '50%', frac: 0.5 },
                          { label: '75%', frac: 0.75 },
                          { label: 'Full', frac: 1 },
                        ] as const
                      ).map(({ label, frac }) => {
                        const bal = Math.max(0, Number(activeLedgerPatient.creditBalance || 0));
                        const presetAmt = Number((bal * frac).toFixed(2));
                        return (
                          <button
                            key={label}
                            type="button"
                            onClick={() => setRepayAmount(String(presetAmt))}
                            className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-emerald-400 text-[10px] font-semibold font-mono-num text-slate-700 dark:text-slate-200 cursor-pointer"
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {ledgerFormMode === 'repayment' ? (
                  <form onSubmit={handleRecordRepayment} className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Amount (KSh) *
                        </label>
                        <input
                          type="number"
                          min={0.01}
                          step="0.01"
                          required
                          value={repayAmount}
                          onChange={(e) => setRepayAmount(e.target.value)}
                          placeholder="0.00"
                          className={`${inputCls} font-mono-num`}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Method
                        </label>
                        <select
                          value={repayMethod}
                          onChange={(e) =>
                            setRepayMethod(e.target.value as 'cash' | 'mpesa' | 'card' | 'bank')
                          }
                          className={inputCls}
                        >
                          <option value="mpesa">M-Pesa</option>
                          <option value="cash">Cash</option>
                          <option value="bank">Bank Transfer</option>
                          <option value="card">Card</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Reference {repayMethod === 'mpesa' ? '*' : '(opt)'}
                        </label>
                        <input
                          type="text"
                          value={repayRef}
                          onChange={(e) => setRepayRef(e.target.value)}
                          placeholder={repayMethod === 'mpesa' ? 'e.g. QJH78KLP90' : 'Receipt / ref #'}
                          className={`${inputCls} font-mono-num`}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Note (opt)
                        </label>
                        <input
                          type="text"
                          value={repayNotes}
                          onChange={(e) => setRepayNotes(e.target.value)}
                          placeholder="Partial installment"
                          className={inputCls}
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {(() => {
                        const bal = Math.max(0, Number(activeLedgerPatient.creditBalance || 0));
                        const parsed = Number(repayAmount);
                        if (bal <= 0) {
                          return (
                            <span className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">
                              No outstanding debt to settle.
                            </span>
                          );
                        }
                        if (!Number.isFinite(parsed) || parsed <= 0) {
                          return (
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              Enter a partial or full payment amount.
                            </span>
                          );
                        }
                        const rem = Number((bal - parsed).toFixed(2));
                        if (rem < -0.01) {
                          return (
                            <span className="text-[11px] font-semibold text-red-600 dark:text-red-400">
                              Amount exceeds balance owed ({formatKES(bal)}).
                            </span>
                          );
                        }
                        return (
                          <span className="text-[11px] font-mono-num text-slate-700 dark:text-slate-300">
                            {rem <= 0.01 ? (
                              <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                Clears full balance!
                              </span>
                            ) : (
                              <>
                                Remaining balance after payment:{' '}
                                <span className="font-bold text-amber-700 dark:text-amber-300">
                                  {formatKES(rem)}
                                </span>
                              </>
                            )}
                          </span>
                        );
                      })()}
                      <button
                        type="submit"
                        disabled={
                          repaySaving ||
                          isOffline ||
                          Number(activeLedgerPatient.creditBalance || 0) <= 0
                        }
                        className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
                      >
                        {repaySaving ? 'Recording…' : 'Record Repayment'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <form onSubmit={handleRecordManualCharge} className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Debt Amount (KSh) *
                        </label>
                        <input
                          type="number"
                          min={0.01}
                          max={100000000}
                          step="0.01"
                          required
                          value={chargeAmount}
                          onChange={(e) => setChargeAmount(e.target.value)}
                          placeholder="0.00"
                          className={`${inputCls} font-mono-num`}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Invoice / Ref (opt)
                        </label>
                        <input
                          type="text"
                          value={chargeRef}
                          onChange={(e) => setChargeRef(e.target.value)}
                          placeholder="e.g. Opening Balance"
                          className={`${inputCls} font-mono-num`}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                          Reason / Note (opt)
                        </label>
                        <input
                          type="text"
                          value={chargeNotes}
                          onChange={(e) => setChargeNotes(e.target.value)}
                          placeholder="Existing debt or items taken"
                          className={inputCls}
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {(() => {
                        const bal = Math.max(0, Number(activeLedgerPatient.creditBalance || 0));
                        const lim = Math.max(0, Number(activeLedgerPatient.creditLimit || 0));
                        const parsed = Number(chargeAmount);
                        if (!Number.isFinite(parsed) || parsed <= 0) {
                          return (
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              Record an opening balance or manual credit charge.
                            </span>
                          );
                        }
                        const next = Number((bal + parsed).toFixed(2));
                        const over = lim > 0 && next > lim + 0.01;
                        return (
                          <span
                            className={`text-[11px] font-mono-num ${
                              over
                                ? 'font-semibold text-red-600 dark:text-red-400'
                                : 'text-slate-700 dark:text-slate-300'
                            }`}
                          >
                            New balance: {formatKES(next)}
                            {over ? ` (exceeds ${formatKES(lim)} limit)` : ''}
                          </span>
                        );
                      })()}
                      <button
                        type="submit"
                        disabled={repaySaving || isOffline}
                        className="px-4 py-2 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
                      >
                        {repaySaving ? 'Saving…' : 'Add Debt Charge'}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Chronological Ledger Table */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <h4 className="font-bold text-slate-900 dark:text-slate-100">
                      Transaction History ({ledgerEntries.length}
                      {ledgerEntries.length === 50 ? ' latest' : ''})
                    </h4>
                    {ledgerEntries.length > 0 && (
                      <div className="flex items-center gap-2 text-[10px] font-mono-num">
                        <span className="text-amber-700 dark:text-amber-400">
                          Charged: +{formatKES(ledgerTotals.charged)}
                        </span>
                        <span className="text-slate-300 dark:text-slate-600">|</span>
                        <span className="text-emerald-700 dark:text-emerald-400">
                          Paid: -{formatKES(ledgerTotals.repaid)}
                        </span>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={ledgerLoading || isOffline}
                    onClick={() => void fetchCreditLedger(activeLedgerPatient.id)}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${ledgerLoading ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                </div>

                {ledgerLoading ? (
                  <div className="py-8 text-center text-slate-500 dark:text-slate-400">
                    Loading credit history…
                  </div>
                ) : ledgerEntries.length === 0 ? (
                  <div className="py-8 text-center border border-dashed border-slate-200 dark:border-slate-700 rounded-xl text-slate-500 dark:text-slate-400">
                    No credit sales or repayments recorded yet for this {customerNoun.toLowerCase()}.
                  </div>
                ) : (
                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 font-semibold">
                          <th className="py-2.5 px-3">Date</th>
                          <th className="py-2.5 px-3">Type</th>
                          <th className="py-2.5 px-3">Method</th>
                          <th className="py-2.5 px-3">Ref / Note</th>
                          <th className="py-2.5 px-3 text-right">Amount</th>
                          <th className="py-2.5 px-3 text-right">Balance</th>
                          <th className="py-2.5 px-3">Staff</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {ledgerEntries.map((entry) => {
                          const isCharge = entry.type === 'charge';
                          return (
                            <tr key={entry.id}>
                              <td className="py-2 px-3 whitespace-nowrap text-slate-600 dark:text-slate-400">
                                {formatTimestamp(entry.createdAt)}
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap font-semibold">
                                <span
                                  className={
                                    isCharge
                                      ? 'text-amber-700 dark:text-amber-400'
                                      : 'text-emerald-700 dark:text-emerald-400'
                                  }
                                >
                                  {isCharge ? 'Credit Charge' : 'Repayment'}
                                </span>
                              </td>
                              <td className="py-2 px-3 uppercase font-mono-num text-slate-700 dark:text-slate-300">
                                {entry.method}
                              </td>
                              <td className="py-2 px-3 text-slate-600 dark:text-slate-400 max-w-[180px] truncate">
                                {[entry.reference, entry.notes].filter(Boolean).join(' · ') || '—'}
                              </td>
                              <td
                                className={`py-2 px-3 text-right font-mono-num font-bold whitespace-nowrap ${
                                  isCharge
                                    ? 'text-amber-700 dark:text-amber-400'
                                    : 'text-emerald-700 dark:text-emerald-400'
                                }`}
                              >
                                {isCharge ? '+' : '-'}
                                {formatKES(entry.amount)}
                              </td>
                              <td className="py-2 px-3 text-right font-mono-num whitespace-nowrap text-slate-700 dark:text-slate-300">
                                {formatKES(entry.balanceBefore)} → {formatKES(entry.balanceAfter)}
                              </td>
                              <td className="py-2 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                                {entry.recordedByName}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
