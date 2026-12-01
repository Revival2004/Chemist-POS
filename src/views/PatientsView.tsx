import React, { useMemo, useState } from 'react';
import { doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { HeartPulse, Plus, Search, UserCheck, X } from 'lucide-react';
import { formatKES, formatTimestamp, generateDocId, sanitizeString } from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { useSessionState } from '../lib/sessionProgress';
import { BLUEPRINT_LIMITS, Patient, Prescription, Sale, StaffMember } from '../types/pharmacy';

interface PatientsViewProps {
  staff: StaffMember;
  patients: Patient[];
  prescriptions: Prescription[];
  sales: Sale[];
  onStartPosForPatient: (patientId: string) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

export const PatientsView: React.FC<PatientsViewProps> = ({
  staff,
  patients,
  prescriptions,
  sales,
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
  const [dateOfBirth, setDateOfBirth] = useSessionState<string>('pat_dob', '');
  const [gender, setGender] = useSessionState<'Female' | 'Male' | 'Other'>('pat_gender', 'Female');
  const [insuranceProvider, setInsuranceProvider] = useSessionState<string>('pat_ins_prov', '');
  const [insuranceMemberNo, setInsuranceMemberNo] = useSessionState<string>('pat_ins_no', '');
  const [allergiesText, setAllergiesText] = useSessionState<string>('pat_allergies', '');
  const [conditionsText, setConditionsText] = useSessionState<string>('pat_conditions', '');
  const [notes, setNotes] = useSessionState<string>('pat_notes', '');

  const isPharmacistOrAdmin = staff.role === 'admin' || staff.role === 'pharmacist';

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return patients;
    return patients.filter(
      (p) =>
        p.fullName.toLowerCase().includes(q) ||
        p.phone.toLowerCase().includes(q) ||
        (p.insuranceMemberNo || '').toLowerCase().includes(q)
    );
  }, [patients, search]);

  const openModal = (pat?: Patient) => {
    if (pat) {
      setEditing(pat);
      setFullName(pat.fullName);
      setPhone(pat.phone);
      setDateOfBirth(pat.dateOfBirth || '');
      setGender(pat.gender);
      setInsuranceProvider(pat.insuranceProvider || '');
      setInsuranceMemberNo(pat.insuranceMemberNo || '');
      setAllergiesText(pat.allergies.join(', '));
      setConditionsText(pat.chronicConditions.join(', '));
      setNotes(pat.notes || '');
    } else {
      setEditing(null);
      setFullName('');
      setPhone('');
      setDateOfBirth('');
      setGender('Female');
      setInsuranceProvider('');
      setInsuranceMemberNo('');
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

    try {
      if (editing) {
        if (isPharmacistOrAdmin) {
          await updateDoc(doc(db, 'patients', editing.id), {
            fullName: sanitizeString(fullName, BLUEPRINT_LIMITS.productNameMax),
            phone: sanitizeString(phone, BLUEPRINT_LIMITS.phoneMax),
            dateOfBirth: sanitizeString(dateOfBirth, 20),
            gender,
            insuranceProvider: sanitizeString(insuranceProvider, 80),
            insuranceMemberNo: sanitizeString(insuranceMemberNo, 60),
            allergies,
            chronicConditions,
            notes: sanitizeString(notes, BLUEPRINT_LIMITS.notesMax),
            updatedAt: now,
          });
        } else {
          await updateDoc(doc(db, 'patients', editing.id), {
            phone: sanitizeString(phone, BLUEPRINT_LIMITS.phoneMax),
            insuranceProvider: sanitizeString(insuranceProvider, 80),
            insuranceMemberNo: sanitizeString(insuranceMemberNo, 60),
            updatedAt: now,
          });
        }
        onNotify(`Updated patient profile for ${fullName}.`, 'success');
      } else {
        const patId = generateDocId('pat');
        await setDoc(doc(db, 'patients', patId), {
          fullName: sanitizeString(fullName, BLUEPRINT_LIMITS.productNameMax),
          phone: sanitizeString(phone, BLUEPRINT_LIMITS.phoneMax),
          dateOfBirth: sanitizeString(dateOfBirth, 20),
          gender,
          insuranceProvider: sanitizeString(insuranceProvider, 80),
          insuranceMemberNo: sanitizeString(insuranceMemberNo, 60),
          allergies,
          chronicConditions,
          notes: sanitizeString(notes, BLUEPRINT_LIMITS.notesMax),
          createdByUid: staff.uid,
          createdAt: now,
          updatedAt: now,
        });
        onNotify(`Registered patient ${fullName}.`, 'success');
      }
      setModalOpen(false);
    } catch (error) {
      handleFirestoreError(error, editing ? OperationType.UPDATE : OperationType.CREATE, 'patients');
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
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="relative w-80">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, phone, or SHA / insurance ID…"
            className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>

        <button
          type="button"
          onClick={() => openModal()}
          className="inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          Register Patient
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div
          className={`${
            selectedPatient ? 'lg:col-span-7' : 'lg:col-span-12'
          } bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden`}
        >
          {filtered.length === 0 ? (
            <div className="p-12 text-center">
              <HeartPulse className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">No Patients</h3>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-3 px-4">Patient Name</th>
                    <th className="py-3 px-4">Phone</th>
                    <th className="py-3 px-4">Insurance / SHA</th>
                    <th className="py-3 px-4">Allergies &amp; Conditions</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {filtered.map((pat) => (
                    <tr
                      key={pat.id}
                      onClick={() => setSelectedPatient(pat)}
                      className={`hover:bg-blue-50/50 dark:hover:bg-blue-950/30 transition-colors cursor-pointer ${
                        selectedPatient?.id === pat.id ? 'bg-blue-50/70 dark:bg-blue-950/50' : ''
                      }`}
                    >
                      <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100">
                        {pat.fullName}
                        <div className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
                          {pat.gender}{pat.dateOfBirth ? ` · DOB ${pat.dateOfBirth}` : ''}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono-num text-slate-700 dark:text-slate-300">{pat.phone}</td>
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
                      <td className="py-3 px-4 text-right space-x-2" onClick={(e) => e.stopPropagation()}>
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
                  ))}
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
              {selectedPatient.notes && (
                <div className="bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 rounded-lg p-3 text-blue-950 dark:text-blue-200">
                  <div className="font-semibold mb-0.5">Clinical Notes</div>
                  <div>{selectedPatient.notes}</div>
                </div>
              )}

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

              <div>
                <h4 className="font-semibold text-slate-900 dark:text-slate-100 mb-2">Dispensing Receipts ({patientSales.length})</h4>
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
                {editing ? 'Update Patient Profile' : 'Register New Patient'}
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
              </div>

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

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Clinical Notes</label>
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
                {saving ? 'Saving…' : 'Save Patient'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
