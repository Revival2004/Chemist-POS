import { sanitizeProductPhotoUrl } from './clinical';
import type { IndustryId } from './industryRegistry';

export interface AutoProductImageQuery {
  brandName: string;
  genericName?: string;
  category?: string;
  barcode?: string;
  industryId?: IndustryId;
  strength?: string;
  dosageForm?: string;
}

interface CacheEntry {
  url: string;
  ts: number;
}

const STORAGE_KEY = 'stockmaster_auto_img_cache_v1';
const HIT_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
const MISS_TTL_MS = 1000 * 60 * 20; // 20 minutes
const MAX_CACHE_ENTRIES = 300;
const MAX_CONCURRENT_REQUESTS = 3;
const FETCH_TIMEOUT_MS = 5500;

const memoryCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<string>>();
let storageLoaded = false;

let activeCount = 0;
const queue: Array<() => void> = [];

function runWithConcurrency<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      activeCount += 1;
      task()
        .then(resolve, reject)
        .finally(() => {
          activeCount = Math.max(0, activeCount - 1);
          const next = queue.shift();
          if (next) next();
        });
    };
    if (activeCount < MAX_CONCURRENT_REQUESTS) {
      start();
    } else {
      queue.push(start);
    }
  });
}

function loadStorageCache() {
  if (storageLoaded || typeof window === 'undefined') return;
  storageLoaded = true;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, CacheEntry>;
    const now = Date.now();
    for (const [k, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry.ts !== 'number' || typeof entry.url !== 'string') continue;
      const ttl = entry.url ? HIT_TTL_MS : MISS_TTL_MS;
      if (now - entry.ts < ttl) {
        memoryCache.set(k, entry);
      }
    }
  } catch {
    // Ignore storage read errors
  }
}

let persistTimer: number | null = null;
function schedulePersistStorage() {
  if (typeof window === 'undefined') return;
  if (persistTimer !== null) return;
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    try {
      const entries = Array.from(memoryCache.entries())
        .sort((a, b) => b[1].ts - a[1].ts)
        .slice(0, MAX_CACHE_ENTRIES);
      const obj: Record<string, CacheEntry> = {};
      for (const [k, v] of entries) {
        obj[k] = v;
      }
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
    } catch {
      // Ignore quota errors
    }
  }, 600);
}

export function buildAutoProductImageKey(query: AutoProductImageQuery): string {
  const industry = (query.industryId || 'general').toLowerCase().trim();
  const barcode = (query.barcode || '').replace(/\D/g, '');
  const brand = (query.brandName || '').toLowerCase().trim();
  const generic = (query.genericName || '').toLowerCase().trim();
  const category = (query.category || '').toLowerCase().trim();
  return `${industry}|${barcode}|${brand}|${generic}|${category}`;
}

export function isBrowserOnline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine !== false;
}

export function getCachedAutoProductImage(query: AutoProductImageQuery): string | undefined {
  loadStorageCache();
  const key = buildAutoProductImageKey(query);
  const entry = memoryCache.get(key);
  if (!entry) return undefined;
  const ttl = entry.url ? HIT_TTL_MS : MISS_TTL_MS;
  if (Date.now() - entry.ts >= ttl) {
    memoryCache.delete(key);
    return undefined;
  }
  return entry.url;
}

export function setCachedAutoProductImage(query: AutoProductImageQuery, url: string) {
  loadStorageCache();
  const key = buildAutoProductImageKey(query);
  const safe = sanitizeProductPhotoUrl(url);
  memoryCache.set(key, { url: safe, ts: Date.now() });
  schedulePersistStorage();
}

export async function fetchAutoProductImage(
  query: AutoProductImageQuery,
  options?: { bypassCache?: boolean; timeoutMs?: number }
): Promise<string> {
  if (!isBrowserOnline()) return '';
  const hasQuery = Boolean(
    (query.brandName && query.brandName.trim()) ||
      (query.genericName && query.genericName.trim()) ||
      (query.barcode && query.barcode.trim())
  );
  if (!hasQuery) return '';

  loadStorageCache();
  const key = buildAutoProductImageKey(query);

  if (!options?.bypassCache) {
    const cached = getCachedAutoProductImage(query);
    if (cached !== undefined) return cached;
  }

  const existing = inFlight.get(key);
  if (existing) return existing;

  const requestPromise = runWithConcurrency(async () => {
    if (!isBrowserOnline()) return '';
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => controller.abort(),
      options?.timeoutMs ?? FETCH_TIMEOUT_MS
    );
    try {
      const res = await fetch('/api/product-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brandName: query.brandName,
          genericName: query.genericName || '',
          category: query.category || '',
          barcode: query.barcode || '',
          industryId: query.industryId || 'general',
          strength: query.strength || '',
          dosageForm: query.dosageForm || '',
        }),
        signal: controller.signal,
      });
      if (!res.ok) return '';
      const data = (await res.json()) as { photoUrl?: string };
      const safeUrl = sanitizeProductPhotoUrl(data?.photoUrl);
      memoryCache.set(key, { url: safeUrl, ts: Date.now() });
      schedulePersistStorage();
      return safeUrl;
    } catch {
      return '';
    } finally {
      window.clearTimeout(timer);
    }
  }).finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, requestPromise);
  return requestPromise;
}
