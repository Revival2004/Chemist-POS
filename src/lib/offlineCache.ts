import {
  DailyClosure,
  Expense,
  InventoryBatch,
  Patient,
  PaymentSplit,
  Prescription,
  Product,
  Sale,
  SaleItem,
  Shift,
  StaffMember,
  StoreSettings,
} from '../types/pharmacy';

export const OFFLINE_AUTH_TTL_MS = 3 * 60 * 60 * 1000; // 3 hours

const AUTH_CACHE_KEY = 'bluecross_offline_auth_v1';
const CRED_DIGEST_KEY = 'bluecross_offline_cred_v1';
const SNAPSHOT_CACHE_KEY = 'bluecross_offline_snapshot_v1';
const QUEUE_KEY = 'bluecross_offline_queue_v1';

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
  savedAt: number;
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
  openingFloat: number;
}

export type OfflineQueuedOp = QueuedSaleOp | QueuedShiftOpenOp;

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
    const existing = readRawAuthCache();
    const next: OfflineAuthCache = {
      staff: {
        id: staff.id,
        uid: staff.uid,
        email: staff.email,
        displayName: staff.displayName,
        role: staff.role,
        active: staff.active,
        ppbLicense: staff.ppbLicense || '',
      },
      cachedAt: Date.now(),
      loggedOutAt: existing?.staff.uid === staff.uid ? undefined : existing?.loggedOutAt,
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

export function saveOfflineSnapshot(snapshot: Omit<OfflineDataSnapshot, 'savedAt'>): void {
  try {
    const payload: OfflineDataSnapshot = {
      ...snapshot,
      // Keep recent 150 sales/shifts in localStorage snapshot to stay lightweight & fast
      sales: snapshot.sales.slice(0, 150),
      shifts: snapshot.shifts.slice(0, 40),
      savedAt: Date.now(),
    };
    localStorage.setItem(SNAPSHOT_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadOfflineSnapshot(): OfflineDataSnapshot | null {
  try {
    const raw = localStorage.getItem(SNAPSHOT_CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as OfflineDataSnapshot;
  } catch {
    return null;
  }
}

export function getOfflineQueue(): OfflineQueuedOp[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as OfflineQueuedOp[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function enqueueOfflineOp(op: OfflineQueuedOp): OfflineQueuedOp[] {
  const next = [...getOfflineQueue(), op];
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export function replaceOfflineQueue(ops: OfflineQueuedOp[]): void {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(ops));
  } catch {
    // Ignore storage quota errors
  }
}
