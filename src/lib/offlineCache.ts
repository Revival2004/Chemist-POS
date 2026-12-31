import { computeLoyaltyTier, computeShiftTotalsAfterRefund } from './clinical';
import { TenantBillingSnapshot } from './billingApi';
import { idbClearAll, idbGet, idbSet } from './offlineIdb';
import { getActiveTenantBusinessId, LEGACY_ROOT_BUSINESS_ID } from './tenantScope';
import {
  AdjustmentReason,
  BatchStatus,
  Branch,
  DailyClosure,
  EtimsTaxType,
  Expense,
  ExpenseCategory,
  InventoryBatch,
  Patient,
  PaymentSplit,
  Prescription,
  Product,
  PurchaseOrder,
  PurchaseOrderItem,
  Sale,
  SaleEtimsRecord,
  SaleItem,
  Shift,
  StaffMember,
  StockAdjustment,
  StoreSettings,
  SubscriptionPlan,
  Supplier,
  SupplierPayment,
} from '../types/pharmacy';

export const OFFLINE_AUTH_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days offline session continuity

const AUTH_CACHE_KEY = 'bluecross_offline_auth_v1';
const CRED_DIGEST_KEY = 'bluecross_offline_cred_v1';
const SNAPSHOT_CACHE_KEY = 'bluecross_offline_snapshot_v1';
const QUEUE_KEY = 'bluecross_offline_queue_v1';

export function getBusinessSnapshotKey(businessId: string = getActiveTenantBusinessId()): string {
  const clean = String(businessId || '').trim();
  if (!clean || clean === LEGACY_ROOT_BUSINESS_ID) return SNAPSHOT_CACHE_KEY;
  return `insight_offline_snapshot_${clean}`;
}

export function getBusinessQueueKey(businessId: string = getActiveTenantBusinessId()): string {
  const clean = String(businessId || '').trim();
  if (!clean || clean === LEGACY_ROOT_BUSINESS_ID) return QUEUE_KEY;
  return `insight_offline_queue_${clean}`;
}

export interface OfflineAuthCache {
  staff: StaffMember;
  cachedAt: number;
  loggedOutAt?: number;
}

interface CredDigestRecord {
  email: string;
  salt: string;
  hash: string;
  updatedAt: number;
}

export interface OfflineDataSnapshot {
  settings: StoreSettings;
  products: Product[];
  batches: InventoryBatch[];
  patients: Patient[];
  prescriptions: Prescription[];
  sales: Sale[];
  shifts: Shift[];
  expenses?: Expense[];
  dailyClosures?: DailyClosure[];
  suppliers?: Supplier[];
  purchaseOrders?: PurchaseOrder[];
  supplierPayments?: SupplierPayment[];
  adjustments?: StockAdjustment[];
  branches?: Branch[];
  subscription?: SubscriptionPlan | null;
  billingSnapshot?: TenantBillingSnapshot | null;
  savedAt: number;
}

export interface OfflineAppState {
  settings: StoreSettings;
  products: Product[];
  batches: InventoryBatch[];
  patients: Patient[];
  prescriptions: Prescription[];
  sales: Sale[];
  shifts: Shift[];
  expenses: Expense[];
  dailyClosures: DailyClosure[];
  suppliers: Supplier[];
  purchaseOrders: PurchaseOrder[];
  supplierPayments: SupplierPayment[];
  adjustments: StockAdjustment[];
}

export interface QueuedSaleOp {
  id: string;
  type: 'sale';
  createdAtIso: string;
  saleId: string;
  receiptNumber: string;
  shiftId: string;
  cashierUid: string;
  cashierName: string;
  branchId?: string;
  branchName?: string;
  patientId?: string;
  patientName?: string;
  rxId?: string;
  items: SaleItem[];
  subtotal: number;
  discountTotal: number;
  vatTotal: number;
  exemptTotal: number;
  grandTotal: number;
  payments: PaymentSplit[];
  loyaltyPointsEarned?: number;
  loyaltyPointsRedeemed?: number;
  loyaltyDiscountKes?: number;
  etims?: SaleEtimsRecord;
  mpesaPhone?: string;
  mpesaRef?: string;
  stkCheckoutId?: string;
  addCash: number;
  addMpesa: number;
  addCard: number;
  addInsurance: number;
  batchDeductions: Array<{ batchId: string; newQtyRemaining: number }>;
}

export interface QueuedShiftOpenOp {
  id: string;
  type: 'shift_open';
  createdAtIso: string;
  shiftId: string;
  staffUid: string;
  staffName: string;
  branchId?: string;
  branchName?: string;
  openingFloat: number;
}

export interface QueuedShiftCloseOp {
  id: string;
  type: 'shift_close';
  createdAtIso: string;
  shiftId: string;
  countedCash: number;
  variance: number;
  notes: string;
  closedAtIso: string;
}

export interface QueuedSaleRefundOp {
  id: string;
  type: 'sale_refund';
  createdAtIso: string;
  saleId: string;
  receiptNumber: string;
  restockOnRefund: boolean;
  staffUid: string;
  staffName: string;
}

export interface QueuedPatientUpsertOp {
  id: string;
  type: 'patient_upsert';
  createdAtIso: string;
  mode: 'create' | 'update';
  patientId: string;
  isPharmacistOrAdmin: boolean;
  createdByUid: string;
  data: {
    fullName: string;
    phone: string;
    email?: string;
    customerRef?: string;
    dateOfBirth?: string;
    gender: 'Female' | 'Male' | 'Other';
    insuranceProvider?: string;
    insuranceMemberNo?: string;
    allergies: string[];
    chronicConditions: string[];
    kraPin?: string;
    notes?: string;
  };
}

export interface QueuedProductUpsertOp {
  id: string;
  type: 'product_upsert';
  createdAtIso: string;
  mode: 'create' | 'update';
  productId: string;
  createdByUid: string;
  data: {
    sku: string;
    barcode: string;
    brandName: string;
    genericName: string;
    activeIngredient: string;
    manufacturer: string;
    category: string;
    dosageForm: string;
    strength: string;
    unitOfMeasure: string;
    isRxRequired: boolean;
    isControlled: boolean;
    drugClass: string;
    interactionTags: string[];
    taxCategory: 'exempt' | 'standard';
    etimsItemClsCd?: string;
    etimsTaxTyCd?: EtimsTaxType;
    reorderLevel: number;
    defaultSellingPrice: number;
    photoUrl: string;
    active: boolean;
  };
}

export interface QueuedBatchReceiveOp {
  id: string;
  type: 'batch_receive';
  createdAtIso: string;
  batchId: string;
  productId: string;
  batchNumber: string;
  expiryDate: string;
  qtyReceived: number;
  costPrice: number;
  sellingPrice: number;
  supplierId: string;
  branchId: string;
  branchName: string;
  status: 'active' | 'expired';
  createdByUid: string;
  updatedProductPhotoUrl?: string;
}

export interface QueuedStockAdjustmentOp {
  id: string;
  type: 'stock_adjustment';
  createdAtIso: string;
  adjId: string;
  productId: string;
  productName: string;
  batchId: string;
  batchNumber: string;
  branchId: string;
  branchName: string;
  qtyDelta: number;
  nextQtyRemaining: number;
  nextBatchStatus: BatchStatus;
  reason: AdjustmentReason;
  notes: string;
  performedByUid: string;
  performedByName: string;
}

export interface QueuedSupplierCreateOp {
  id: string;
  type: 'supplier_create';
  createdAtIso: string;
  supplierId: string;
  createdByUid: string;
  data: {
    name: string;
    contactPerson: string;
    phone: string;
    email: string;
    kraPin: string;
    paymentTerms: string;
    leadTimeDays: number;
    active: boolean;
  };
}

export interface QueuedPoCreateOp {
  id: string;
  type: 'po_create';
  createdAtIso: string;
  poId: string;
  poNumber: string;
  supplierId: string;
  supplierName: string;
  branchId: string;
  branchName: string;
  items: PurchaseOrderItem[];
  totalCost: number;
  expectedDate: string;
  notes: string;
  createdByUid: string;
}

export interface QueuedPoCancelOp {
  id: string;
  type: 'po_cancel';
  createdAtIso: string;
  poId: string;
  items: PurchaseOrderItem[];
  totalCost: number;
  expectedDate: string;
  notes: string;
}

export interface QueuedPoReceiveGrnOp {
  id: string;
  type: 'po_receive_grn';
  createdAtIso: string;
  poId: string;
  poNumber: string;
  supplierId: string;
  branchId: string;
  branchName: string;
  nextItems: PurchaseOrderItem[];
  nextStatus: 'received' | 'partially_received';
  allFullyReceived: boolean;
  notes: string;
  createdByUid: string;
  batchesToCreate: Array<{
    batchId: string;
    productId: string;
    batchNumber: string;
    expiryDate: string;
    qtyReceived: number;
    costPrice: number;
    sellingPrice: number;
    status: 'active' | 'expired';
  }>;
}

export interface QueuedSupplierPaymentOp {
  id: string;
  type: 'supplier_payment';
  createdAtIso: string;
  paymentId: string;
  supplierId: string;
  supplierName: string;
  poId?: string;
  poNumber?: string;
  amount: number;
  paymentMethod: 'cash' | 'mpesa' | 'bank';
  reference: string;
  dateStr: string;
  notes: string;
  branchId: string;
  recordedByUid: string;
  recordedByName: string;
}

export interface QueuedExpenseCreateOp {
  id: string;
  type: 'expense_create';
  createdAtIso: string;
  expenseId: string;
  title: string;
  category: ExpenseCategory;
  amount: number;
  paymentMethod: 'cash' | 'mpesa' | 'bank';
  dateStr: string;
  notes: string;
  branchId: string;
  branchName: string;
  recordedByUid: string;
  recordedByName: string;
}

export interface QueuedSettingsUpdateOp {
  id: string;
  type: 'settings_update';
  createdAtIso: string;
  settings: StoreSettings;
  updatedByUid: string;
  personalDisplayName?: string;
  personalPhotoUrl?: string;
}

export type OfflineQueuedOp =
  | QueuedSaleOp
  | QueuedShiftOpenOp
  | QueuedShiftCloseOp
  | QueuedSaleRefundOp
  | QueuedPatientUpsertOp
  | QueuedProductUpsertOp
  | QueuedBatchReceiveOp
  | QueuedStockAdjustmentOp
  | QueuedSupplierCreateOp
  | QueuedPoCreateOp
  | QueuedPoCancelOp
  | QueuedPoReceiveGrnOp
  | QueuedSupplierPaymentOp
  | QueuedExpenseCreateOp
  | QueuedSettingsUpdateOp;

export function isNetworkOrOfflineError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (!err || typeof err !== 'object') return false;
  const code = String((err as { code?: unknown }).code || '').toLowerCase();
  const message = String((err as { message?: unknown }).message || '').toLowerCase();
  return (
    code.includes('unavailable') ||
    code.includes('network') ||
    code.includes('failed-precondition') ||
    message.includes('offline') ||
    message.includes('network') ||
    message.includes('unavailable') ||
    message.includes('failed to get document because the client is offline')
  );
}

async function sha256Hex(input: string): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return '';
  const encoded = new TextEncoder().encode(input);
  const buf = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function saveActiveStaffCache(staff: StaffMember): void {
  try {
    const next: OfflineAuthCache = {
      staff: {
        id: staff.id,
        uid: staff.uid,
        email: staff.email,
        displayName: staff.displayName,
        role: staff.role,
        active: staff.active,
        ppbLicense: staff.ppbLicense || '',
        branchId: staff.branchId,
        branchName: staff.branchName,
      },
      cachedAt: Date.now(),
      loggedOutAt: undefined,
    };
    localStorage.setItem(AUTH_CACHE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

export function markStaffLoggedOut(uid?: string): void {
  try {
    const existing = readRawAuthCache();
    if (!existing) return;
    if (uid && existing.staff.uid !== uid) return;
    existing.loggedOutAt = Date.now();
    localStorage.setItem(AUTH_CACHE_KEY, JSON.stringify(existing));
  } catch {
    // Ignore storage errors
  }
}

function readRawAuthCache(): OfflineAuthCache | null {
  try {
    const raw = localStorage.getItem(AUTH_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OfflineAuthCache;
    if (!parsed?.staff?.uid || !parsed?.staff?.active) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function getValidOfflineAuthCache(): {
  cache: OfflineAuthCache;
  minutesRemaining: number;
} | null {
  const raw = readRawAuthCache();
  if (!raw) return null;
  const referenceTs = raw.loggedOutAt || raw.cachedAt;
  const elapsed = Date.now() - referenceTs;
  if (elapsed < 0 || elapsed > OFFLINE_AUTH_TTL_MS) {
    return null;
  }
  return {
    cache: raw,
    minutesRemaining: Math.max(1, Math.ceil((OFFLINE_AUTH_TTL_MS - elapsed) / 60000)),
  };
}

export function getActiveBootStaffSession(): StaffMember | null {
  const valid = getValidOfflineAuthCache();
  if (!valid || valid.cache.loggedOutAt) return null;
  return valid.cache.staff;
}

export async function saveOfflineCredentialDigest(email: string, password: string): Promise<void> {
  if (!email.trim() || !password) return;
  try {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const salt = Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const hash = await sha256Hex(`${salt}:${email.trim().toLowerCase()}:${password}`);
    if (!hash) return;
    const record: CredDigestRecord = {
      email: email.trim().toLowerCase(),
      salt,
      hash,
      updatedAt: Date.now(),
    };
    localStorage.setItem(CRED_DIGEST_KEY, JSON.stringify(record));
  } catch {
    // Ignore crypto/storage unavailability
  }
}

export async function verifyOfflineCredentialDigest(email: string, password: string): Promise<boolean> {
  try {
    const raw = localStorage.getItem(CRED_DIGEST_KEY);
    if (!raw) return false;
    const rec = JSON.parse(raw) as CredDigestRecord;
    if (rec.email !== email.trim().toLowerCase()) return false;
    if (Date.now() - rec.updatedAt > OFFLINE_AUTH_TTL_MS) return false;
    const hash = await sha256Hex(`${rec.salt}:${email.trim().toLowerCase()}:${password}`);
    return Boolean(hash && hash === rec.hash);
  } catch {
    return false;
  }
}

export function saveOfflineSnapshot(
  snapshot: Omit<OfflineDataSnapshot, 'savedAt'>,
  businessId: string = getActiveTenantBusinessId()
): void {
  const storageKey = getBusinessSnapshotKey(businessId);
  const fullPayload: OfflineDataSnapshot = {
    ...snapshot,
    sales: snapshot.sales.slice(0, 5000),
    shifts: snapshot.shifts.slice(0, 500),
    expenses: (snapshot.expenses || []).slice(0, 1500),
    dailyClosures: (snapshot.dailyClosures || []).slice(0, 365),
    suppliers: (snapshot.suppliers || []).slice(0, 500),
    purchaseOrders: (snapshot.purchaseOrders || []).slice(0, 1000),
    supplierPayments: (snapshot.supplierPayments || []).slice(0, 1500),
    adjustments: (snapshot.adjustments || []).slice(0, 1500),
    savedAt: Date.now(),
  };

  // Durable high-capacity mirror in IndexedDB (survives 7-day high-volume offline work)
  void idbSet<OfflineDataSnapshot>(`snapshot:${businessId || LEGACY_ROOT_BUSINESS_ID}`, fullPayload);

  const payload: OfflineDataSnapshot = {
    ...fullPayload,
    sales: snapshot.sales.slice(0, 500),
    shifts: snapshot.shifts.slice(0, 100),
    expenses: (snapshot.expenses || []).slice(0, 300),
    dailyClosures: (snapshot.dailyClosures || []).slice(0, 90),
    suppliers: (snapshot.suppliers || []).slice(0, 200),
    purchaseOrders: (snapshot.purchaseOrders || []).slice(0, 200),
    supplierPayments: (snapshot.supplierPayments || []).slice(0, 300),
    adjustments: (snapshot.adjustments || []).slice(0, 300),
  };

  try {
    localStorage.setItem(storageKey, JSON.stringify(payload));
  } catch {
    // QuotaExceededError fallback: slim down large history arrays & photo data URLs if needed
    try {
      const slimPayload: OfflineDataSnapshot = {
        ...payload,
        products: payload.products.map((p) =>
          p.photoUrl && p.photoUrl.startsWith('data:') && p.photoUrl.length > 4096
            ? { ...p, photoUrl: '' }
            : p
        ),
        sales: payload.sales.slice(0, 150),
        shifts: payload.shifts.slice(0, 40),
        expenses: (payload.expenses || []).slice(0, 100),
        purchaseOrders: (payload.purchaseOrders || []).slice(0, 80),
        supplierPayments: (payload.supplierPayments || []).slice(0, 100),
        adjustments: (payload.adjustments || []).slice(0, 100),
      };
      localStorage.setItem(storageKey, JSON.stringify(slimPayload));
    } catch {
      // IndexedDB still holds the full snapshot
    }
  }
}

export function loadOfflineSnapshot(
  businessId: string = getActiveTenantBusinessId()
): OfflineDataSnapshot | null {
  try {
    const raw = localStorage.getItem(getBusinessSnapshotKey(businessId));
    if (!raw) return null;
    return JSON.parse(raw) as OfflineDataSnapshot;
  } catch {
    return null;
  }
}

export async function hydrateOfflineSnapshotFromIdb(
  businessId: string = getActiveTenantBusinessId()
): Promise<OfflineDataSnapshot | null> {
  const localSnap = loadOfflineSnapshot(businessId);
  const idbSnap = await idbGet<OfflineDataSnapshot>(
    `snapshot:${businessId || LEGACY_ROOT_BUSINESS_ID}`
  );
  if (idbSnap && (!localSnap || idbSnap.savedAt >= localSnap.savedAt)) {
    return idbSnap;
  }
  return localSnap;
}

function mergeOfflineQueues(
  primary: OfflineQueuedOp[],
  secondary: OfflineQueuedOp[]
): OfflineQueuedOp[] {
  const seen = new Map<string, OfflineQueuedOp>();
  for (const op of [...primary, ...secondary]) {
    if (!op || !op.id) continue;
    if (!seen.has(op.id)) {
      seen.set(op.id, op);
    }
  }
  return Array.from(seen.values()).sort((a, b) =>
    String(a.createdAtIso || '').localeCompare(String(b.createdAtIso || ''))
  );
}

const inMemoryQueueFallback = new Map<string, OfflineQueuedOp[]>();

export function getOfflineQueue(
  businessId: string = getActiveTenantBusinessId()
): OfflineQueuedOp[] {
  const key = businessId || LEGACY_ROOT_BUSINESS_ID;
  const fallback = inMemoryQueueFallback.get(key) || [];
  try {
    const raw = localStorage.getItem(getBusinessQueueKey(businessId));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as OfflineQueuedOp[];
    if (!Array.isArray(parsed)) return fallback;
    return fallback.length > 0 ? mergeOfflineQueues(parsed, fallback) : parsed;
  } catch {
    return fallback;
  }
}

export async function hydrateOfflineQueueFromIdb(
  businessId: string = getActiveTenantBusinessId()
): Promise<OfflineQueuedOp[]> {
  const key = businessId || LEGACY_ROOT_BUSINESS_ID;
  const localOps = getOfflineQueue(businessId);
  const idbOps = await idbGet<OfflineQueuedOp[]>(`queue:${key}`);
  const merged = mergeOfflineQueues(localOps, Array.isArray(idbOps) ? idbOps : []);
  if (merged.length > 0) {
    inMemoryQueueFallback.set(key, merged);
    // Keep localStorage best-effort in sync without ever losing ops
    try {
      localStorage.setItem(getBusinessQueueKey(businessId), JSON.stringify(merged));
    } catch {
      // Queue safely retained in IndexedDB + memory
    }
  }
  return merged;
}

export function enqueueOfflineOp(
  op: OfflineQueuedOp,
  businessId: string = getActiveTenantBusinessId()
): OfflineQueuedOp[] {
  const key = businessId || LEGACY_ROOT_BUSINESS_ID;
  const next = mergeOfflineQueues(getOfflineQueue(businessId), [op]);
  inMemoryQueueFallback.set(key, next);
  // Always persist durably to IndexedDB first (no 5MB ceiling)
  void idbSet<OfflineQueuedOp[]>(`queue:${key}`, next);
  try {
    localStorage.setItem(getBusinessQueueKey(businessId), JSON.stringify(next));
  } catch {
    // Kept intact in IndexedDB + memory fallback — never silently dropped
  }
  return next;
}

export function replaceOfflineQueue(
  ops: OfflineQueuedOp[],
  businessId: string = getActiveTenantBusinessId()
): void {
  const key = businessId || LEGACY_ROOT_BUSINESS_ID;
  const sorted = mergeOfflineQueues(ops, []);
  inMemoryQueueFallback.set(key, sorted);
  void idbSet<OfflineQueuedOp[]>(`queue:${key}`, sorted);
  try {
    localStorage.setItem(getBusinessQueueKey(businessId), JSON.stringify(sorted));
  } catch {
    // Kept intact in IndexedDB + memory fallback
  }
}

export function clearAllOfflineStorage(): void {
  inMemoryQueueFallback.clear();
  void idbClearAll();
  try {
    localStorage.removeItem(AUTH_CACHE_KEY);
    localStorage.removeItem(CRED_DIGEST_KEY);
    localStorage.removeItem(SNAPSHOT_CACHE_KEY);
    localStorage.removeItem(QUEUE_KEY);
    localStorage.removeItem('bluecross_pending_invite');
    localStorage.removeItem('insight_active_business_id');
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const k = localStorage.key(i);
      if (
        k &&
        ((k.startsWith('bluecross_') && k.includes('_sub_')) ||
          k.startsWith('insight_offline_'))
      ) {
        localStorage.removeItem(k);
      }
    }
  } catch {
    // Ignore storage errors
  }
}

export function applyQueuedOpsToState(
  base: OfflineAppState,
  ops: OfflineQueuedOp[]
): OfflineAppState {
  if (ops.length === 0) return base;

  let settings = base.settings;
  let products = [...base.products];
  let batches = [...base.batches];
  let patients = [...base.patients];
  let prescriptions = [...base.prescriptions];
  let sales = [...base.sales];
  let shifts = [...base.shifts];
  let expenses = [...base.expenses];
  const dailyClosures = [...base.dailyClosures];
  let suppliers = [...base.suppliers];
  let purchaseOrders = [...base.purchaseOrders];
  let supplierPayments = [...base.supplierPayments];
  let adjustments = [...base.adjustments];

  for (const op of ops) {
    switch (op.type) {
      case 'shift_open': {
        if (!shifts.some((s) => s.id === op.shiftId)) {
          shifts = [
            {
              id: op.shiftId,
              staffUid: op.staffUid,
              staffName: op.staffName,
              branchId: op.branchId,
              branchName: op.branchName,
              openingFloat: op.openingFloat,
              expectedCash: op.openingFloat,
              cashSales: 0,
              mpesaSales: 0,
              cardSales: 0,
              insuranceSales: 0,
              salesCount: 0,
              status: 'open',
              openedAt: op.createdAtIso,
              updatedAt: op.createdAtIso,
            },
            ...shifts,
          ];
        }
        break;
      }

      case 'shift_close': {
        shifts = shifts.map((s) =>
          s.id === op.shiftId
            ? {
                ...s,
                countedCash: op.countedCash,
                variance: op.variance,
                notes: op.notes,
                status: 'closed',
                closedAt: op.closedAtIso,
                updatedAt: op.createdAtIso,
              }
            : s
        );
        break;
      }

      case 'sale': {
        if (!sales.some((s) => s.id === op.saleId)) {
          sales = [
            {
              id: op.saleId,
              receiptNumber: op.receiptNumber,
              shiftId: op.shiftId,
              cashierUid: op.cashierUid,
              cashierName: op.cashierName,
              branchId: op.branchId,
              branchName: op.branchName,
              patientId: op.patientId,
              patientName: op.patientName,
              rxId: op.rxId,
              items: op.items,
              subtotal: op.subtotal,
              discountTotal: op.discountTotal,
              vatTotal: op.vatTotal,
              exemptTotal: op.exemptTotal,
              grandTotal: op.grandTotal,
              payments: op.payments,
              ...(op.loyaltyPointsEarned ? { loyaltyPointsEarned: op.loyaltyPointsEarned } : {}),
              ...(op.loyaltyPointsRedeemed ? { loyaltyPointsRedeemed: op.loyaltyPointsRedeemed } : {}),
              ...(op.loyaltyDiscountKes ? { loyaltyDiscountKes: op.loyaltyDiscountKes } : {}),
              ...(op.etims ? { etims: op.etims } : {}),
              status: 'completed',
              createdAt: op.createdAtIso,
              updatedAt: op.createdAtIso,
            },
            ...sales,
          ];

          batches = batches.map((b) => {
            const qtySold = op.items
              .filter((it) => it.batchId === b.id)
              .reduce((sum, it) => sum + it.qty, 0);
            if (qtySold > 0) {
              return { ...b, qtyRemaining: Math.max(0, Number((b.qtyRemaining - qtySold).toFixed(2))) };
            }
            const ded = op.batchDeductions.find((d) => d.batchId === b.id);
            return ded ? { ...b, qtyRemaining: ded.newQtyRemaining } : b;
          });

          shifts = shifts.map((s) =>
            s.id === op.shiftId
              ? {
                  ...s,
                  expectedCash: Number((s.expectedCash + op.addCash).toFixed(2)),
                  cashSales: Number((s.cashSales + op.addCash).toFixed(2)),
                  mpesaSales: Number((s.mpesaSales + op.addMpesa).toFixed(2)),
                  cardSales: Number((s.cardSales + op.addCard).toFixed(2)),
                  insuranceSales: Number((s.insuranceSales + op.addInsurance).toFixed(2)),
                  salesCount: s.salesCount + 1,
                }
              : s
          );

          if (op.patientId) {
            patients = patients.map((pat) => {
              if (pat.id !== op.patientId) return pat;
              const currentPts = Math.max(0, Math.floor(pat.loyaltyPoints || 0));
              const nextPts = Math.max(
                0,
                currentPts - (op.loyaltyPointsRedeemed || 0) + (op.loyaltyPointsEarned || 0)
              );
              const nextSpend = Number(((pat.lifetimeSpend || 0) + op.grandTotal).toFixed(2));
              return {
                ...pat,
                loyaltyPoints: nextPts,
                lifetimeSpend: nextSpend,
                loyaltyTier: computeLoyaltyTier(nextSpend, settings),
                updatedAt: op.createdAtIso,
              };
            });
          }

          if (op.rxId) {
            prescriptions = prescriptions.map((r) =>
              r.id === op.rxId ? { ...r, status: 'dispensed', saleId: op.saleId } : r
            );
          }
        }
        break;
      }

      case 'sale_refund': {
        const targetSale = sales.find((s) => s.id === op.saleId);
        if (targetSale && targetSale.status !== 'refunded') {
          sales = sales.map((s) =>
            s.id === op.saleId ? { ...s, status: 'refunded', updatedAt: op.createdAtIso } : s
          );
          shifts = shifts.map((sh) => {
            if (sh.id !== targetSale.shiftId || sh.status !== 'open') return sh;
            return {
              ...sh,
              ...computeShiftTotalsAfterRefund(sh, targetSale.payments || []),
              updatedAt: op.createdAtIso,
            };
          });
          if (op.restockOnRefund) {
            const restockByBatch = new Map<string, { qty: number; productName: string }>();
            for (const item of targetSale.items) {
              const prev = restockByBatch.get(item.batchId);
              restockByBatch.set(item.batchId, {
                qty: (prev?.qty || 0) + item.qty,
                productName: item.name,
              });
            }
            batches = batches.map((b) => {
              const info = restockByBatch.get(b.id);
              if (!info || b.status === 'expired') return b;
              const nextQty = Math.min(b.qtyReceived, Number((b.qtyRemaining + info.qty).toFixed(2)));
              const actualDelta = Number((nextQty - b.qtyRemaining).toFixed(2));
              if (actualDelta > 0) {
                adjustments = [
                  {
                    id: `${op.id}_${b.id}`,
                    productId: b.productId,
                    productName: info.productName,
                    batchId: b.id,
                    batchNumber: b.batchNumber,
                    qtyDelta: actualDelta,
                    reason: 'return_restock',
                    notes: `Refunded receipt ${op.receiptNumber}`,
                    performedByUid: op.staffUid,
                    performedByName: op.staffName,
                    createdAt: op.createdAtIso,
                  },
                  ...adjustments,
                ];
              }
              return { ...b, qtyRemaining: nextQty, updatedAt: op.createdAtIso };
            });
          }
        }
        break;
      }

      case 'patient_upsert': {
        if (op.mode === 'create') {
          if (!patients.some((p) => p.id === op.patientId)) {
            patients = [
              {
                id: op.patientId,
                fullName: op.data.fullName,
                phone: op.data.phone,
                email: op.data.email || '',
                customerRef: op.data.customerRef || '',
                dateOfBirth: op.data.dateOfBirth || '',
                gender: op.data.gender,
                insuranceProvider: op.data.insuranceProvider || '',
                insuranceMemberNo: op.data.insuranceMemberNo || '',
                allergies: op.data.allergies,
                chronicConditions: op.data.chronicConditions,
                kraPin: op.data.kraPin || '',
                notes: op.data.notes || '',
                loyaltyPoints: 0,
                lifetimeSpend: 0,
                loyaltyTier: 'Bronze' as const,
                createdByUid: op.createdByUid,
                createdAt: op.createdAtIso,
                updatedAt: op.createdAtIso,
              },
              ...patients,
            ].sort((a, b) => a.fullName.localeCompare(b.fullName));
          }
        } else {
          patients = patients.map((p) =>
            p.id === op.patientId
              ? {
                  ...p,
                  ...(op.isPharmacistOrAdmin
                    ? {
                        fullName: op.data.fullName,
                        customerRef: op.data.customerRef || '',
                        dateOfBirth: op.data.dateOfBirth || '',
                        gender: op.data.gender,
                        allergies: op.data.allergies,
                        chronicConditions: op.data.chronicConditions,
                        notes: op.data.notes || '',
                      }
                    : {}),
                  phone: op.data.phone,
                  email: op.data.email || '',
                  insuranceProvider: op.data.insuranceProvider || '',
                  insuranceMemberNo: op.data.insuranceMemberNo || '',
                  kraPin: op.data.kraPin || '',
                  updatedAt: op.createdAtIso,
                }
              : p
          );
        }
        break;
      }

      case 'product_upsert': {
        if (op.mode === 'create') {
          if (!products.some((p) => p.id === op.productId)) {
            products = [
              ...products,
              {
                id: op.productId,
                ...op.data,
                createdByUid: op.createdByUid,
                createdAt: op.createdAtIso,
                updatedAt: op.createdAtIso,
              },
            ].sort((a, b) => a.brandName.localeCompare(b.brandName));
          }
        } else {
          products = products.map((p) =>
            p.id === op.productId
              ? {
                  ...p,
                  ...op.data,
                  updatedAt: op.createdAtIso,
                }
              : p
          );
        }
        break;
      }

      case 'batch_receive': {
        if (!batches.some((b) => b.id === op.batchId)) {
          batches = [
            {
              id: op.batchId,
              productId: op.productId,
              batchNumber: op.batchNumber,
              expiryDate: op.expiryDate,
              qtyReceived: op.qtyReceived,
              qtyRemaining: op.qtyReceived,
              costPrice: op.costPrice,
              sellingPrice: op.sellingPrice,
              supplierId: op.supplierId,
              branchId: op.branchId,
              branchName: op.branchName,
              status: op.status,
              createdByUid: op.createdByUid,
              receivedAt: op.createdAtIso,
              updatedAt: op.createdAtIso,
            },
            ...batches,
          ];
        }
        if (op.updatedProductPhotoUrl !== undefined) {
          products = products.map((p) =>
            p.id === op.productId
              ? { ...p, photoUrl: op.updatedProductPhotoUrl, updatedAt: op.createdAtIso }
              : p
          );
        }
        break;
      }

      case 'stock_adjustment': {
        if (!adjustments.some((a) => a.id === op.adjId)) {
          batches = batches.map((b) =>
            b.id === op.batchId
              ? {
                  ...b,
                  qtyRemaining: op.nextQtyRemaining,
                  status: op.nextBatchStatus,
                  updatedAt: op.createdAtIso,
                }
              : b
          );
          adjustments = [
            {
              id: op.adjId,
              productId: op.productId,
              productName: op.productName,
              batchId: op.batchId,
              batchNumber: op.batchNumber,
              branchId: op.branchId,
              branchName: op.branchName,
              qtyDelta: op.qtyDelta,
              reason: op.reason,
              notes: op.notes,
              performedByUid: op.performedByUid,
              performedByName: op.performedByName,
              createdAt: op.createdAtIso,
            },
            ...adjustments,
          ];
        }
        break;
      }

      case 'supplier_create': {
        if (!suppliers.some((s) => s.id === op.supplierId)) {
          suppliers = [
            ...suppliers,
            {
              id: op.supplierId,
              ...op.data,
              createdByUid: op.createdByUid,
              createdAt: op.createdAtIso,
              updatedAt: op.createdAtIso,
            },
          ].sort((a, b) => a.name.localeCompare(b.name));
        }
        break;
      }

      case 'po_create': {
        if (!purchaseOrders.some((po) => po.id === op.poId)) {
          purchaseOrders = [
            {
              id: op.poId,
              poNumber: op.poNumber,
              supplierId: op.supplierId,
              supplierName: op.supplierName,
              branchId: op.branchId,
              branchName: op.branchName,
              items: op.items,
              totalCost: op.totalCost,
              paidAmount: 0,
              paymentStatus: 'unpaid',
              expectedDate: op.expectedDate,
              notes: op.notes,
              status: 'ordered',
              createdByUid: op.createdByUid,
              createdAt: op.createdAtIso,
              updatedAt: op.createdAtIso,
            },
            ...purchaseOrders,
          ];
        }
        break;
      }

      case 'po_cancel': {
        purchaseOrders = purchaseOrders.map((po) =>
          po.id === op.poId
            ? { ...po, status: 'cancelled', updatedAt: op.createdAtIso }
            : po
        );
        break;
      }

      case 'po_receive_grn': {
        purchaseOrders = purchaseOrders.map((po) =>
          po.id === op.poId
            ? {
                ...po,
                items: op.nextItems,
                status: op.nextStatus,
                notes: op.notes,
                ...(op.allFullyReceived ? { receivedAt: op.createdAtIso } : {}),
                updatedAt: op.createdAtIso,
              }
            : po
        );
        for (const b of op.batchesToCreate) {
          if (!batches.some((existing) => existing.id === b.batchId)) {
            batches = [
              {
                id: b.batchId,
                productId: b.productId,
                batchNumber: b.batchNumber,
                expiryDate: b.expiryDate,
                qtyReceived: b.qtyReceived,
                qtyRemaining: b.qtyReceived,
                costPrice: b.costPrice,
                sellingPrice: b.sellingPrice,
                supplierId: op.supplierId,
                poId: op.poId,
                branchId: op.branchId,
                branchName: op.branchName,
                status: b.status,
                createdByUid: op.createdByUid,
                receivedAt: op.createdAtIso,
                updatedAt: op.createdAtIso,
              },
              ...batches,
            ];
          }
        }
        break;
      }

      case 'supplier_payment': {
        if (!supplierPayments.some((sp) => sp.id === op.paymentId)) {
          supplierPayments = [
            {
              id: op.paymentId,
              supplierId: op.supplierId,
              supplierName: op.supplierName,
              ...(op.poId ? { poId: op.poId, poNumber: op.poNumber } : {}),
              amount: op.amount,
              paymentMethod: op.paymentMethod,
              reference: op.reference,
              dateStr: op.dateStr,
              notes: op.notes,
              branchId: op.branchId,
              recordedByUid: op.recordedByUid,
              recordedByName: op.recordedByName,
              createdAt: op.createdAtIso,
            },
            ...supplierPayments,
          ];
          if (op.poId) {
            purchaseOrders = purchaseOrders.map((po) => {
              if (po.id !== op.poId || po.status === 'cancelled') return po;
              const nextPaid = Number(((po.paidAmount || 0) + op.amount).toFixed(2));
              return {
                ...po,
                paidAmount: nextPaid,
                paymentStatus: nextPaid >= po.totalCost - 0.01 ? 'paid' : 'partial',
                updatedAt: op.createdAtIso,
              };
            });
          }
        }
        break;
      }

      case 'expense_create': {
        if (!expenses.some((ex) => ex.id === op.expenseId)) {
          expenses = [
            {
              id: op.expenseId,
              title: op.title,
              category: op.category,
              amount: op.amount,
              paymentMethod: op.paymentMethod,
              dateStr: op.dateStr,
              notes: op.notes,
              branchId: op.branchId,
              branchName: op.branchName,
              recordedByUid: op.recordedByUid,
              recordedByName: op.recordedByName,
              createdAt: op.createdAtIso,
              updatedAt: op.createdAtIso,
            },
            ...expenses,
          ];
        }
        break;
      }

      case 'settings_update': {
        settings = {
          ...settings,
          ...op.settings,
          currency: 'KES',
          updatedByUid: op.updatedByUid,
          updatedAt: op.createdAtIso,
        };
        break;
      }
    }
  }

  return {
    settings,
    products,
    batches,
    patients,
    prescriptions,
    sales,
    shifts,
    expenses,
    dailyClosures,
    suppliers,
    purchaseOrders,
    supplierPayments,
    adjustments,
  };
}
