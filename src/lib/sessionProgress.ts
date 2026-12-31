import React, { useEffect, useState } from 'react';

export const SESSION_PROGRESS_PREFIX = 'bluecross_session:';
const SCROLL_Y_KEY = 'app_scroll_y';

function getAvailableStorages(): Storage[] {
  const list: Storage[] = [];
  if (typeof window === 'undefined' && typeof globalThis === 'undefined') return list;
  const globalObj = typeof window !== 'undefined' ? window : (globalThis as unknown as {
    localStorage?: Storage;
    sessionStorage?: Storage;
  });
  try {
    if (globalObj.localStorage) {
      list.push(globalObj.localStorage);
    }
  } catch {
    // Ignore restricted localStorage access
  }
  try {
    if (globalObj.sessionStorage) {
      list.push(globalObj.sessionStorage);
    }
  } catch {
    // Ignore restricted sessionStorage access
  }
  return list;
}

export function readSessionProgress<T>(key: string, fallback: T | (() => T)): T {
  const storages = getAvailableStorages();
  for (const storage of storages) {
    try {
      const raw = storage.getItem(`${SESSION_PROGRESS_PREFIX}${key}`);
      if (raw !== null) {
        return JSON.parse(raw) as T;
      }
    } catch {
      // Ignore malformed JSON and fall back cleanly
    }
  }
  return typeof fallback === 'function' ? (fallback as () => T)() : fallback;
}

export function writeSessionProgress<T>(key: string, value: T): void {
  const storages = getAvailableStorages();
  if (storages.length === 0) return;
  for (const storage of storages) {
    try {
      if (value === undefined) {
        storage.removeItem(`${SESSION_PROGRESS_PREFIX}${key}`);
      } else {
        storage.setItem(`${SESSION_PROGRESS_PREFIX}${key}`, JSON.stringify(value));
      }
    } catch {
      // Ignore storage quota / private mode errors
    }
  }
}

export function removeSessionProgress(key: string): void {
  const storages = getAvailableStorages();
  for (const storage of storages) {
    try {
      storage.removeItem(`${SESSION_PROGRESS_PREFIX}${key}`);
    } catch {
      // Ignore
    }
  }
}

export function clearAllSessionProgress(): void {
  const storages = getAvailableStorages();
  for (const storage of storages) {
    try {
      const keysToDelete: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && k.startsWith(SESSION_PROGRESS_PREFIX)) {
          keysToDelete.push(k);
        }
      }
      for (const k of keysToDelete) {
        storage.removeItem(k);
      }
    } catch {
      // Ignore
    }
  }
}

export function saveSessionScrollY(y: number): void {
  const safe = Math.max(0, Math.round(Number.isFinite(y) ? y : 0));
  writeSessionProgress(SCROLL_Y_KEY, safe);
}

export function getSessionScrollY(): number {
  const val = readSessionProgress<number>(SCROLL_Y_KEY, 0);
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0;
}

/**
 * React state hook backed by localStorage (with sessionStorage mirror).
 * Preserves exact workspace progress, filters, and open views instantly across
 * browser refreshes and standalone PWA/APK restarts until explicit sign-out.
 */
export function useSessionState<T>(
  key: string,
  initialValue: T | (() => T)
): [T, React.Dispatch<React.SetStateAction<T>>] {
  const [state, setState] = useState<T>(() => readSessionProgress<T>(key, initialValue));

  useEffect(() => {
    writeSessionProgress(key, state);
  }, [key, state]);

  return [state, setState];
}
