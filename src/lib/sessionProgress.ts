import React, { useEffect, useState } from 'react';

export const SESSION_PROGRESS_PREFIX = 'bluecross_session:';
const SCROLL_Y_KEY = 'app_scroll_y';

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Ignore restricted storage access
  }
  return null;
}

export function readSessionProgress<T>(key: string, fallback: T | (() => T)): T {
  const storage = getStorage();
  if (storage) {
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
  const storage = getStorage();
  if (!storage) return;
  try {
    if (value === undefined) {
      storage.removeItem(`${SESSION_PROGRESS_PREFIX}${key}`);
    } else {
      storage.setItem(`${SESSION_PROGRESS_PREFIX}${key}`, JSON.stringify(value));
    }
  } catch {
    // Ignore sessionStorage quota / private mode errors
  }
}

export function removeSessionProgress(key: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(`${SESSION_PROGRESS_PREFIX}${key}`);
  } catch {
    // Ignore
  }
}

export function clearAllSessionProgress(): void {
  const storage = getStorage();
  if (!storage) return;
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

export function saveSessionScrollY(y: number): void {
  const safe = Math.max(0, Math.round(Number.isFinite(y) ? y : 0));
  writeSessionProgress(SCROLL_Y_KEY, safe);
}

export function getSessionScrollY(): number {
  const val = readSessionProgress<number>(SCROLL_Y_KEY, 0);
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0;
}

/**
 * React state hook backed by window.sessionStorage.
 * Preserves progress precisely across browser/PWA refreshes,
 * while automatically resetting when the browser tab/app is closed.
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
