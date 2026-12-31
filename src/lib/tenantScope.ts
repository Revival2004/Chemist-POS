import {
  collection,
  CollectionReference,
  doc,
  DocumentData,
  DocumentReference,
  Firestore,
} from 'firebase/firestore';

export const LEGACY_ROOT_BUSINESS_ID = 'default_pharmacy';
const ACTIVE_BUSINESS_STORAGE_KEY = 'insight_active_business_id';

export function getActiveTenantBusinessId(): string {
  try {
    const raw = localStorage.getItem(ACTIVE_BUSINESS_STORAGE_KEY);
    const cleaned = String(raw || '').trim();
    if (!cleaned || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleaned)) {
      return LEGACY_ROOT_BUSINESS_ID;
    }
    return cleaned;
  } catch {
    return LEGACY_ROOT_BUSINESS_ID;
  }
}

export function setActiveTenantBusinessId(businessId: string): string {
  const cleaned = String(businessId || '').trim();
  const safe =
    cleaned && /^[a-zA-Z0-9_-]{1,128}$/.test(cleaned)
      ? cleaned
      : LEGACY_ROOT_BUSINESS_ID;
  try {
    localStorage.setItem(ACTIVE_BUSINESS_STORAGE_KEY, safe);
  } catch {
    // Ignore storage unavailability
  }
  return safe;
}

export function isRootLegacyBusiness(businessId?: string | null): boolean {
  const target = (businessId || getActiveTenantBusinessId()).trim();
  return !target || target === LEGACY_ROOT_BUSINESS_ID;
}

export function scopedCollection<T = DocumentData>(
  db: Firestore,
  collectionName: string,
  businessId?: string | null
): CollectionReference<T> {
  const target = (businessId || getActiveTenantBusinessId()).trim();
  if (!target || target === LEGACY_ROOT_BUSINESS_ID) {
    return collection(db, collectionName) as CollectionReference<T>;
  }
  return collection(db, 'businesses', target, collectionName) as CollectionReference<T>;
}

export function scopedDoc<T = DocumentData>(
  db: Firestore,
  collectionName: string,
  docId: string,
  businessId?: string | null
): DocumentReference<T> {
  const target = (businessId || getActiveTenantBusinessId()).trim();
  if (!target || target === LEGACY_ROOT_BUSINESS_ID) {
    return doc(db, collectionName, docId) as DocumentReference<T>;
  }
  return doc(db, 'businesses', target, collectionName, docId) as DocumentReference<T>;
}

export function scopedPath(
  collectionName: string,
  docId?: string,
  businessId?: string | null
): string {
  const target = (businessId || getActiveTenantBusinessId()).trim();
  const prefix = !target || target === LEGACY_ROOT_BUSINESS_ID ? '' : `businesses/${target}/`;
  return docId ? `${prefix}${collectionName}/${docId}` : `${prefix}${collectionName}`;
}
