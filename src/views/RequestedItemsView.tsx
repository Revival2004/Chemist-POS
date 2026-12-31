import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  deleteDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  AlertCircle,
  BookmarkPlus,
  CheckCircle2,
  Clock,
  MessageCircle,
  PackageCheck,
  Plus,
  RefreshCw,
  Search,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import { generateDocId, sanitizeString } from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { scopedCollection, scopedDoc } from '../lib/tenantScope';
import { resolveIndustryDefinition } from '../lib/industryRegistry';
import type {
  RequestedItem,
  RequestedItemStatus,
  RequestedItemUrgency,
  StaffMember,
  StoreSettings,
} from '../types/pharmacy';

interface RequestedItemsViewProps {
  staff: StaffMember;
  settings: StoreSettings;
  activeBranchId?: string;
  activeBranchName?: string;
  isOffline: boolean;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

const STATUS_META: Record<
  RequestedItemStatus,
  { label: string; badgeClass: string }
> = {
  pending: {
    label: 'Pending',
    badgeClass: 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800',
  },
  ordered: {
    label: 'Ordered',
    badgeClass: 'bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border-blue-200 dark:border-blue-800',
  },
  stocked: {
    label: 'Stocked',
    badgeClass: 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
  },
  notified: {
    label: 'Customer Notified',
    badgeClass: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700',
  },
};

const URGENCY_META: Record<
  RequestedItemUrgency,
  { label: string; badgeClass: string }
> = {
  low: {
    label: 'Low',
    badgeClass: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
  },
  normal: {
    label: 'Normal',
    badgeClass: 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800',
  },
  high: {
    label: 'High',
    badgeClass: 'bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800',
  },
};

function toMillis(raw: unknown): number {
  if (!raw) return 0;
  if (typeof raw === 'object') {
    const obj = raw as { toMillis?: () => number; seconds?: number };
    if (typeof obj.toMillis === 'function') return obj.toMillis();
    if (typeof obj.seconds === 'number') return obj.seconds * 1000;
  }
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function buildWhatsAppHref(phone: string, itemName: string, storeName: string): string {
  const digits = phone.replace(/[^\d]/g, '');
  const normalized =
    digits.startsWith('0') && digits.length === 10
      ? `254${digits.slice(1)}`
      : digits.startsWith('7') && digits.length === 9
      ? `254${digits}`
      : digits;
  const text = `Hello! Good news from ${storeName}: "${itemName}" that you requested is now available in stock. Feel free to pass by or reply to reserve it.`;
  return `https://wa.me/${normalized}?text=${encodeURIComponent(text)}`;
}

export const RequestedItemsView: React.FC<RequestedItemsViewProps> = ({
  staff,
  settings,
  activeBranchId,
  activeBranchName,
  isOffline,
  onNotify,
}) => {
  const activeIndustry = resolveIndustryDefinition(settings.industryId);
  const isManagerOrAdmin = staff.role === 'admin' || staff.role === 'pharmacist';
  const canEdit = staff.role !== 'accountant';

  const [items, setItems] = useState<RequestedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | RequestedItemStatus>('all');
  const [showAddForm, setShowAddForm] = useState(false);

  // Add form state
  const [itemName, setItemName] = useState('');
  const [category, setCategory] = useState('');
  const [qtyRequested, setQtyRequested] = useState('1');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [urgency, setUrgency] = useState<RequestedItemUrgency>('normal');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const fetchItems = useCallback(async () => {
    setLoading(true);
    try {
      const snap = await getDocs(query(scopedCollection(db, 'requestedItems'), limit(200)));
      const loaded: RequestedItem[] = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<RequestedItem, 'id'>),
      }));
      loaded.sort((a, b) => toMillis(b.updatedAt || b.createdAt) - toMillis(a.updatedAt || a.createdAt));
      setItems(loaded);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'requestedItems');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchItems();
  }, [fetchItems]);

  const branchItems = useMemo(() => {
    if (!activeBranchId) return items;
    return items.filter((item) => !item.branchId || item.branchId === activeBranchId);
  }, [items, activeBranchId]);

  const stats = useMemo(() => {
    const pending = branchItems.filter((i) => i.status === 'pending').length;
    const totalTimesAsked = branchItems.reduce((sum, i) => sum + (Number(i.requestCount) || 1), 0);
    const highPriority = branchItems.filter(
      (i) => i.urgency === 'high' && (i.status === 'pending' || i.status === 'ordered')
    ).length;
    const readyToNotify = branchItems.filter((i) => i.status === 'stocked').length;
    return { pending, totalTimesAsked, highPriority, readyToNotify };
  }, [branchItems]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return branchItems.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (!q) return true;
      return (
        item.itemName.toLowerCase().includes(q) ||
        (item.category || '').toLowerCase().includes(q) ||
        (item.customerName || '').toLowerCase().includes(q) ||
        (item.customerPhone || '').toLowerCase().includes(q) ||
        (item.notes || '').toLowerCase().includes(q)
      );
    });
  }, [branchItems, statusFilter, searchQuery]);

  const resetForm = () => {
    setItemName('');
    setCategory('');
    setQtyRequested('1');
    setCustomerName('');
    setCustomerPhone('');
    setUrgency('normal');
    setNotes('');
  };

  const handleAddRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) return;
    if (isOffline) {
      onNotify('Connect to the internet to save requested goods.', 'error');
      return;
    }

    const cleanName = sanitizeString(itemName.trim(), 140);
    const parsedQty = Math.max(1, Math.min(1_000_000, Number(qtyRequested) || 1));
    if (!cleanName) {
      onNotify(`Enter the ${activeIndustry.itemNoun.toLowerCase()} name asked for.`, 'error');
      return;
    }

    setSaving(true);
    try {
      const id = generateDocId('req');
      const payload: Record<string, unknown> = {
        itemName: cleanName,
        qtyRequested: parsedQty,
        requestCount: 1,
        urgency,
        status: 'pending' as RequestedItemStatus,
        createdByUid: staff.uid,
        createdByName: sanitizeString(staff.displayName || staff.email || 'Staff', 120),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      const cleanCategory = sanitizeString(category.trim(), 60);
      const cleanCustomer = sanitizeString(customerName.trim(), 120);
      const cleanPhone = sanitizeString(customerPhone.trim(), 40);
      const cleanNotes = sanitizeString(notes.trim(), 400);
      if (cleanCategory) payload.category = cleanCategory;
      if (cleanCustomer) payload.customerName = cleanCustomer;
      if (cleanPhone) payload.customerPhone = cleanPhone;
      if (cleanNotes) payload.notes = cleanNotes;
      if (activeBranchId) payload.branchId = sanitizeString(activeBranchId, 128);
      if (activeBranchName) payload.branchName = sanitizeString(activeBranchName, 100);

      await setDoc(scopedDoc(db, 'requestedItems', id), payload);

      const optimistic: RequestedItem = {
        id,
        itemName: cleanName,
        category: cleanCategory || undefined,
        qtyRequested: parsedQty,
        requestCount: 1,
        customerName: cleanCustomer || undefined,
        customerPhone: cleanPhone || undefined,
        notes: cleanNotes || undefined,
        urgency,
        status: 'pending',
        branchId: activeBranchId,
        branchName: activeBranchName,
        createdByUid: staff.uid,
        createdByName: staff.displayName || staff.email || 'Staff',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setItems((prev) => [optimistic, ...prev]);
      resetForm();
      setShowAddForm(false);
      onNotify(`Recorded "${cleanName}" in Requested Goods.`, 'success');
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'requestedItems');
    } finally {
      setSaving(false);
    }
  };

  const handleIncrementAsk = async (item: RequestedItem) => {
    if (!canEdit || isOffline) {
      if (isOffline) onNotify('Connect to the internet to update requests.', 'error');
      return;
    }
    const nextCount = Math.min(1_000_000, (Number(item.requestCount) || 1) + 1);
    const nextQty = Math.min(1_000_000, (Number(item.qtyRequested) || 1) + 1);
    setBusyId(item.id);
    try {
      await updateDoc(scopedDoc(db, 'requestedItems', item.id), {
        requestCount: nextCount,
        qtyRequested: nextQty,
        updatedAt: serverTimestamp(),
      });
      setItems((prev) =>
        prev.map((row) =>
          row.id === item.id
            ? { ...row, requestCount: nextCount, qtyRequested: nextQty, updatedAt: new Date().toISOString() }
            : row
        )
      );
      onNotify(`"${item.itemName}" marked as asked again (${nextCount}x).`, 'info');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'requestedItems');
    } finally {
      setBusyId(null);
    }
  };

  const handleUpdateStatus = async (item: RequestedItem, status: RequestedItemStatus) => {
    if (!canEdit || isOffline) {
      if (isOffline) onNotify('Connect to the internet to update status.', 'error');
      return;
    }
    setBusyId(item.id);
    try {
      await updateDoc(scopedDoc(db, 'requestedItems', item.id), {
        status,
        updatedAt: serverTimestamp(),
      });
      setItems((prev) =>
        prev.map((row) =>
          row.id === item.id ? { ...row, status, updatedAt: new Date().toISOString() } : row
        )
      );
      onNotify(`"${item.itemName}" updated to ${STATUS_META[status].label}.`, 'success');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'requestedItems');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: RequestedItem) => {
    if (!isManagerOrAdmin || isOffline) {
      if (isOffline) onNotify('Connect to the internet to delete requests.', 'error');
      return;
    }
    setBusyId(item.id);
    try {
      await deleteDoc(scopedDoc(db, 'requestedItems', item.id));
      setItems((prev) => prev.filter((row) => row.id !== item.id));
      onNotify(`Removed "${item.itemName}" from Requested Goods.`, 'info');
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, 'requestedItems');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-extrabold text-[#102A43] dark:text-white tracking-tight">
            Requested Goods
          </h1>
          <p className="text-xs sm:text-sm text-[#64748B] dark:text-slate-400 mt-0.5">
            Track {activeIndustry.itemNounPlural.toLowerCase()} asked by {activeIndustry.customerNoun.toLowerCase()}s that are currently unavailable or out of stock.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void fetchItems()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-white dark:bg-slate-900 hover:bg-[#F4F7FB] dark:hover:bg-slate-800 text-[#102A43] dark:text-slate-200 border border-[#E5EAF0] dark:border-slate-700 rounded-xl cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {canEdit && (
            <button
              type="button"
              onClick={() => setShowAddForm((open) => !open)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold bg-[#1565C0] hover:bg-[#104E96] text-white rounded-xl shadow-xs cursor-pointer"
            >
              {showAddForm ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              {showAddForm ? 'Close Form' : 'Record Request'}
            </button>
          )}
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-[#64748B] dark:text-slate-400 font-semibold">
            <span>Pending Items</span>
            <Clock className="w-4 h-4 text-amber-500" />
          </div>
          <div className="mt-2 font-mono-num text-2xl font-extrabold text-[#102A43] dark:text-white">
            {stats.pending}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-[#64748B] dark:text-slate-400 font-semibold">
            <span>Total Times Asked</span>
            <ShoppingBag className="w-4 h-4 text-[#1565C0] dark:text-blue-400" />
          </div>
          <div className="mt-2 font-mono-num text-2xl font-extrabold text-[#102A43] dark:text-white">
            {stats.totalTimesAsked}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-[#64748B] dark:text-slate-400 font-semibold">
            <span>High Priority</span>
            <AlertCircle className="w-4 h-4 text-red-500" />
          </div>
          <div className="mt-2 font-mono-num text-2xl font-extrabold text-red-600 dark:text-red-400">
            {stats.highPriority}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-[#64748B] dark:text-slate-400 font-semibold">
            <span>Stocked &amp; Ready</span>
            <PackageCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div className="mt-2 font-mono-num text-2xl font-extrabold text-emerald-600 dark:text-emerald-400">
            {stats.readyToNotify}
          </div>
        </div>
      </div>

      {/* Add Request Form */}
      {showAddForm && canEdit && (
        <form
          onSubmit={handleAddRequest}
          className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-sm font-bold text-[#102A43] dark:text-white flex items-center gap-2">
              <BookmarkPlus className="w-4 h-4 text-[#1565C0] dark:text-blue-400" />
              Log Unavailable {activeIndustry.itemNoun} Request
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            <div className="sm:col-span-2 lg:col-span-1">
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {activeIndustry.itemNoun} Name *
              </label>
              <input
                type="text"
                required
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                placeholder={`e.g. Specific brand, size, or ${activeIndustry.itemNoun.toLowerCase()}`}
                className="w-full px-3 py-2.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#CBD5E1] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Category (optional)
              </label>
              <input
                type="text"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="e.g. Fast Moving, Special Order"
                className="w-full px-3 py-2.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#CBD5E1] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Quantity Asked
              </label>
              <input
                type="number"
                min={1}
                step="1"
                value={qtyRequested}
                onChange={(e) => setQtyRequested(e.target.value)}
                className="w-full px-3 py-2.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#CBD5E1] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white font-mono-num"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {activeIndustry.customerNoun} Name (optional)
              </label>
              <input
                type="text"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="Who asked for it?"
                className="w-full px-3 py-2.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#CBD5E1] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Phone / WhatsApp (optional)
              </label>
              <input
                type="tel"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="07XX XXX XXX"
                className="w-full px-3 py-2.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#CBD5E1] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white font-mono-num"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Priority
              </label>
              <select
                value={urgency}
                onChange={(e) => setUrgency(e.target.value as RequestedItemUrgency)}
                className="w-full px-3 py-2.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#CBD5E1] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
              >
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High (Urgent Demand)</option>
              </select>
            </div>
            <div className="sm:col-span-2 lg:col-span-3">
              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Notes (size, color, pack, supplier hint, etc.)
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional extra details to help restock accurately"
                className="w-full px-3 py-2.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#CBD5E1] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                resetForm();
                setShowAddForm(false);
              }}
              className="px-4 py-2 text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-xl cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold bg-[#1565C0] hover:bg-[#104E96] text-white rounded-xl cursor-pointer disabled:opacity-60"
            >
              <CheckCircle2 className="w-4 h-4" />
              {saving ? 'Saving…' : 'Save Request'}
            </button>
          </div>
        </form>
      )}

      {/* Filters & Search */}
      <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="p-3 sm:p-4 border-b border-[#E5EAF0] dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Search requested ${activeIndustry.itemNounPlural.toLowerCase()}, ${activeIndustry.customerNoun.toLowerCase()}, or phone…`}
              className="w-full pl-9 pr-8 py-2 text-xs sm:text-sm bg-[#F4F7FB] dark:bg-slate-800 border border-[#CBD5E1] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-white"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-[#64748B] hover:text-[#102A43] dark:hover:text-white cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'pending', label: 'Pending' },
                { id: 'ordered', label: 'Ordered' },
                { id: 'stocked', label: 'Stocked' },
                { id: 'notified', label: 'Notified' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer border transition-colors ${
                  statusFilter === tab.id
                    ? 'bg-[#1565C0] text-white border-[#1565C0]'
                    : 'bg-[#F4F7FB] dark:bg-slate-800 text-[#64748B] dark:text-slate-300 border-transparent hover:border-[#CBD5E1] dark:hover:border-slate-600'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Content */}
        {loading ? (
          <div className="p-8 text-center text-xs text-[#64748B] dark:text-slate-400">
            Loading requested goods…
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <BookmarkPlus className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
            <div className="text-sm font-bold text-[#102A43] dark:text-white">
              No requested goods found
            </div>
            <div className="text-xs text-[#64748B] dark:text-slate-400 max-w-sm mx-auto">
              Whenever a {activeIndustry.customerNoun.toLowerCase()} asks for an item that is out of stock or not yet carried, record it here so your team knows what to restock next.
            </div>
            {canEdit && !showAddForm && (
              <button
                type="button"
                onClick={() => setShowAddForm(true)}
                className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold bg-[#1565C0] hover:bg-[#104E96] text-white rounded-xl cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Record First Request
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[760px]">
              <thead>
                <tr className="bg-[#F8FAFC] dark:bg-slate-950/60 border-b border-[#E5EAF0] dark:border-slate-800 text-[11px] font-bold uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                  <th className="px-4 py-3">{activeIndustry.itemNoun}</th>
                  <th className="px-4 py-3 text-center">Asked</th>
                  <th className="px-4 py-3 text-center">Qty</th>
                  <th className="px-4 py-3">{activeIndustry.customerNoun}</th>
                  <th className="px-4 py-3">Priority</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800 text-xs">
                {filteredItems.map((item) => {
                  const statusMeta = STATUS_META[item.status] || STATUS_META.pending;
                  const urgencyMeta = URGENCY_META[item.urgency] || URGENCY_META.normal;
                  const isBusy = busyId === item.id;
                  return (
                    <tr
                      key={item.id}
                      className="hover:bg-[#F8FAFC] dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="px-4 py-3 align-top">
                        <div className="font-bold text-[#102A43] dark:text-white">
                          {item.itemName}
                        </div>
                        <div className="text-[11px] text-[#64748B] dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2">
                          {item.category && <span>{item.category}</span>}
                          {item.branchName && <span>· {item.branchName}</span>}
                          <span>· by {item.createdByName}</span>
                        </div>
                        {item.notes && (
                          <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-1 italic">
                            {item.notes}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center align-top">
                        <div className="inline-flex items-center gap-1.5">
                          <span className="font-mono-num font-bold text-[#102A43] dark:text-white">
                            {item.requestCount || 1}×
                          </span>
                          {canEdit && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleIncrementAsk(item)}
                              title="Mark as asked by another customer (+1)"
                              className="px-1.5 py-0.5 text-[10px] font-bold bg-[#EFF6FF] hover:bg-blue-100 dark:bg-blue-950/60 text-[#1565C0] dark:text-blue-300 border border-blue-200 dark:border-blue-800 rounded cursor-pointer disabled:opacity-50"
                            >
                              +1
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-center font-mono-num font-semibold text-[#102A43] dark:text-slate-200 align-top">
                        {item.qtyRequested}
                      </td>
                      <td className="px-4 py-3 align-top">
                        {item.customerName || item.customerPhone ? (
                          <div>
                            <div className="font-semibold text-[#102A43] dark:text-slate-200">
                              {item.customerName || 'Walk-in'}
                            </div>
                            {item.customerPhone && (
                              <div className="flex items-center gap-2 mt-0.5">
                                <span className="font-mono-num text-[11px] text-[#64748B] dark:text-slate-400">
                                  {item.customerPhone}
                                </span>
                                <a
                                  href={buildWhatsAppHref(
                                    item.customerPhone,
                                    item.itemName,
                                    settings.pharmacyName
                                  )}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title="Notify customer on WhatsApp"
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-bold bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 rounded"
                                >
                                  <MessageCircle className="w-3 h-3" />
                                  Notify
                                </a>
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-[#94A3B8]">Walk-in</span>
                        )}
                      </td>
                      <td className="px-4 py-3 align-top">
                        <span
                          className={`inline-block px-2 py-0.5 text-[10px] font-bold rounded border ${urgencyMeta.badgeClass}`}
                        >
                          {urgencyMeta.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 align-top">
                        {canEdit ? (
                          <select
                            disabled={isBusy}
                            value={item.status}
                            onChange={(e) =>
                              void handleUpdateStatus(item, e.target.value as RequestedItemStatus)
                            }
                            aria-label={`Status for ${item.itemName}`}
                            className={`px-2 py-1 text-[11px] font-bold rounded-lg border cursor-pointer disabled:opacity-60 ${statusMeta.badgeClass}`}
                          >
                            <option value="pending">Pending</option>
                            <option value="ordered">Ordered</option>
                            <option value="stocked">Stocked</option>
                            <option value="notified">Customer Notified</option>
                          </select>
                        ) : (
                          <span
                            className={`inline-block px-2 py-0.5 text-[10px] font-bold rounded border ${statusMeta.badgeClass}`}
                          >
                            {statusMeta.label}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right align-top">
                        {isManagerOrAdmin && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDelete(item)}
                            title="Delete request"
                            aria-label={`Delete ${item.itemName}`}
                            className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="w-4 h-4" />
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
    </div>
  );
};
