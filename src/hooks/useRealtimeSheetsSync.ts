import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { scopedCollection } from '../lib/tenantScope';
import {
  buildSingleBusinessBundle,
  clearSheetsAccessToken,
  computeExportFingerprint,
  connectGoogleSheetsAccount,
  fetchAllBusinessesExportContext,
  getCachedSheetsAccessToken,
  getCachedSheetsEmail,
  GoogleSheetsApiError,
  type GoogleSheetsConnectionConfig,
  loadSheetsConnectionConfig,
  type PosExportContext,
  saveSheetsConnectionConfig,
  SHEETS_KEEP_ALIVE_MS,
  type SyncDatasetKey,
  syncPosDataToSpreadsheet,
} from '../lib/googleSheets';
import type {
  AuditLogEntry,
  Branch,
  BusinessAccount,
  Expense,
  InventoryBatch,
  Patient,
  Product,
  Sale,
  StoreSettings,
} from '../types/pharmacy';

export type RealtimeSheetsSyncStatus =
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'error'
  | 'token_expired';

export interface SheetsTabSyncResult {
  tabTitle: string;
  rowCount: number;
}

export interface RealtimeSheetsController {
  config: GoogleSheetsConnectionConfig | null;
  accessToken: string | null;
  connectedEmail: string;
  syncStatus: RealtimeSheetsSyncStatus;
  lastError: string | null;
  lastSyncedAt: string | null;
  lastUpdatedTabs: SheetsTabSyncResult[];
  lastBusinessesCount: number;
  lastBranchesCount: number;
  watchedBusinessCount: number;
  connecting: boolean;
  syncing: boolean;
  connect: () => Promise<{ accessToken: string; email: string } | null>;
  disconnect: () => void;
  updateConfig: (next: GoogleSheetsConnectionConfig | null) => void;
  runSync: (opts?: {
    overrideConfig?: GoogleSheetsConnectionConfig;
    overrideToken?: string;
    manual?: boolean;
  }) => Promise<boolean>;
  resetSessionOnSignOut: () => void;
}

interface UseRealtimeSheetsSyncInput {
  accountUid: string;
  activeBusinessId: string;
  businessesList: BusinessAccount[];
  settings: StoreSettings;
  products: Product[];
  batches: InventoryBatch[];
  sales: Sale[];
  patients: Patient[];
  expenses: Expense[];
  branches: Branch[];
  auditLogs: AuditLogEntry[];
  isOffline?: boolean;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

const DEBOUNCE_MS = 4000;
const MAX_WATCHED_BUSINESSES = 15;

export function useRealtimeSheetsSync(
  input: UseRealtimeSheetsSyncInput
): RealtimeSheetsController {
  const {
    accountUid,
    activeBusinessId,
    businessesList,
    settings,
    products,
    batches,
    sales,
    patients,
    expenses,
    branches,
    auditLogs,
    isOffline,
    onNotify,
  } = input;

  const [config, setConfig] = useState<GoogleSheetsConnectionConfig | null>(() =>
    accountUid ? loadSheetsConnectionConfig(accountUid) : null
  );
  const [accessToken, setAccessToken] = useState<string | null>(() =>
    getCachedSheetsAccessToken()
  );
  const [connectedEmail, setConnectedEmail] = useState<string>(
    () => getCachedSheetsEmail() || ''
  );
  const [syncStatus, setSyncStatus] = useState<RealtimeSheetsSyncStatus>('idle');
  const [lastError, setLastError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [lastUpdatedTabs, setLastUpdatedTabs] = useState<SheetsTabSyncResult[]>([]);
  const [lastBusinessesCount, setLastBusinessesCount] = useState<number>(0);
  const [lastBranchesCount, setLastBranchesCount] = useState<number>(0);
  const [connecting, setConnecting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [remoteChangeTick, setRemoteChangeTick] = useState(0);

  const inFlightRef = useRef(false);
  const pendingResyncRef = useRef(false);
  const lastFingerprintRef = useRef<string>('');
  const debounceTimerRef = useRef<number | null>(null);
  const tokenExpiredNotifiedRef = useRef(false);
  const runSyncRef = useRef<
    | ((opts?: {
        overrideConfig?: GoogleSheetsConnectionConfig;
        overrideToken?: string;
        manual?: boolean;
      }) => Promise<boolean>)
    | null
  >(null);

  // Keep latest live data accessible to async debounced sync callbacks without re-subscribing.
  const latestRef = useRef({
    accountUid,
    activeBusinessId,
    businessesList,
    settings,
    products,
    batches,
    sales,
    patients,
    expenses,
    branches,
    auditLogs,
    isOffline,
    config,
    accessToken,
    onNotify,
  });

  useEffect(() => {
    latestRef.current = {
      accountUid,
      activeBusinessId,
      businessesList,
      settings,
      products,
      batches,
      sales,
      patients,
      expenses,
      branches,
      auditLogs,
      isOffline,
      config,
      accessToken,
      onNotify,
    };
  });

  // Reload per-account spreadsheet metadata when signed-in account changes.
  useEffect(() => {
    if (!accountUid) {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      clearSheetsAccessToken();
      setAccessToken(null);
      setConnectedEmail('');
      setConfig(null);
      setLastSyncedAt(null);
      setLastUpdatedTabs([]);
      setSyncStatus('idle');
      setLastError(null);
      setSyncing(false);
      inFlightRef.current = false;
      pendingResyncRef.current = false;
      lastFingerprintRef.current = '';
      tokenExpiredNotifiedRef.current = false;
      return;
    }
    const loaded = loadSheetsConnectionConfig(accountUid);
    setConfig(loaded);
    setLastSyncedAt(loaded?.lastSyncedAt || null);
    lastFingerprintRef.current = '';
    const cached = getCachedSheetsAccessToken();
    setAccessToken(cached);
    setConnectedEmail(getCachedSheetsEmail() || loaded?.connectedEmail || '');
  }, [accountUid]);

  const updateConfig = useCallback(
    (next: GoogleSheetsConnectionConfig | null) => {
      setConfig(next);
      if (latestRef.current.accountUid) {
        saveSheetsConnectionConfig(latestRef.current.accountUid, next);
      }
      if (next?.lastSyncedAt) {
        setLastSyncedAt(next.lastSyncedAt);
      } else if (!next) {
        setLastSyncedAt(null);
        setLastUpdatedTabs([]);
        setSyncStatus('idle');
        setLastError(null);
        lastFingerprintRef.current = '';
      }
    },
    []
  );

  const resetSessionOnSignOut = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    clearSheetsAccessToken();
    setAccessToken(null);
    setConnectedEmail('');
    setSyncStatus('idle');
    setLastError(null);
    setSyncing(false);
    inFlightRef.current = false;
    pendingResyncRef.current = false;
    lastFingerprintRef.current = '';
    tokenExpiredNotifiedRef.current = false;
  }, []);

  const connect = useCallback(async () => {
    setConnecting(true);
    setLastError(null);
    try {
      const hintEmail =
        latestRef.current.config?.connectedEmail || getCachedSheetsEmail() || undefined;
      const isQuickRenew =
        Boolean(hintEmail) &&
        Date.now() < (latestRef.current.config?.lastSyncedAt ? Date.parse(latestRef.current.config.lastSyncedAt) + SHEETS_KEEP_ALIVE_MS : 0);
      const res = await connectGoogleSheetsAccount(
        isQuickRenew ? { loginHint: hintEmail, forceConsent: false } : undefined
      );
      setAccessToken(res.accessToken);
      setConnectedEmail(res.email);
      tokenExpiredNotifiedRef.current = false;
      setSyncStatus((prev) => (prev === 'token_expired' || prev === 'error' ? 'idle' : prev));
      const curCfg = latestRef.current.config;
      const nextCfg =
        curCfg && curCfg.connectedEmail !== res.email
          ? { ...curCfg, connectedEmail: res.email }
          : curCfg;
      if (nextCfg && nextCfg !== curCfg) {
        updateConfig(nextCfg);
      }

      if (nextCfg?.spreadsheetId) {
        // Clear fingerprint so reconnecting always pushes every POS update made while disconnected.
        lastFingerprintRef.current = '';
        latestRef.current.onNotify(
          `Google Sheets connected (${res.email || 'Google account'}). Syncing all POS updates made while disconnected…`,
          'info'
        );
        void runSyncRef.current?.({
          overrideConfig: nextCfg,
          overrideToken: res.accessToken,
          manual: true,
        });
      } else {
        latestRef.current.onNotify(
          `Google Sheets connected (${res.email || 'Google account'}). Create or link a sheet to start syncing.`,
          'success'
        );
      }
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in was cancelled or failed.';
      setLastError(msg);
      latestRef.current.onNotify(msg, 'error');
      return null;
    } finally {
      setConnecting(false);
    }
  }, [updateConfig]);

  const disconnect = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    clearSheetsAccessToken();
    setAccessToken(null);
    setConnectedEmail('');
    updateConfig(null);
    latestRef.current.onNotify('Google Sheets disconnected. Your spreadsheet remains untouched in Google Drive.', 'info');
  }, [updateConfig]);

  const runSync = useCallback(
    async (opts?: {
      overrideConfig?: GoogleSheetsConnectionConfig;
      overrideToken?: string;
      manual?: boolean;
    }): Promise<boolean> => {
      const cur = latestRef.current;
      const targetCfg = opts?.overrideConfig ?? cur.config;
      const token = opts?.overrideToken ?? cur.accessToken ?? getCachedSheetsAccessToken();
      const manual = Boolean(opts?.manual);

      if (!targetCfg?.spreadsheetId || targetCfg.selectedTabs.length === 0) {
        return false;
      }
      if (!token) {
        if (manual) {
          cur.onNotify('Please sign in with Google Sheets first.', 'error');
        }
        return false;
      }
      if (cur.isOffline) {
        if (manual) {
          cur.onNotify('You are offline. Reconnect to sync Google Sheets.', 'error');
        }
        return false;
      }

      if (inFlightRef.current) {
        pendingResyncRef.current = true;
        return false;
      }

      inFlightRef.current = true;
      setSyncing(true);
      setSyncStatus('syncing');
      setLastError(null);

      try {
        const activeBundle = buildSingleBusinessBundle({
          businessId: cur.activeBusinessId,
          settings: cur.settings,
          sales: cur.sales,
          products: cur.products,
          batches: cur.batches,
          patients: cur.patients,
          expenses: cur.expenses,
          branches: cur.branches,
          auditLogs: cur.auditLogs,
        });

        const exportCtx: PosExportContext =
          targetCfg.syncScope === 'all_businesses'
            ? await fetchAllBusinessesExportContext(
                cur.businessesList,
                activeBundle,
                cur.settings
              )
            : {
                settings: cur.settings,
                activeBusinessId: activeBundle.businessId,
                businesses: [activeBundle],
              };

        const fingerprint = computeExportFingerprint(targetCfg.selectedTabs, exportCtx);
        if (!manual && fingerprint === lastFingerprintRef.current) {
          setSyncStatus('synced');
          return true;
        }

        const result = await syncPosDataToSpreadsheet(
          targetCfg.spreadsheetId,
          targetCfg.selectedTabs as SyncDatasetKey[],
          exportCtx,
          token
        );

        lastFingerprintRef.current = fingerprint;
        const syncedAt = new Date().toISOString();
        const totalBranches = exportCtx.businesses.reduce(
          (sum, b) => sum + Math.max(1, b.branches.length),
          0
        );

        const nextCfg: GoogleSheetsConnectionConfig = {
          ...targetCfg,
          title: result.meta.title || targetCfg.title,
          spreadsheetUrl: result.meta.spreadsheetUrl || targetCfg.spreadsheetUrl,
          lastSyncedAt: syncedAt,
          connectedEmail: getCachedSheetsEmail() || targetCfg.connectedEmail,
        };
        updateConfig(nextCfg);
        setLastSyncedAt(syncedAt);
        setLastUpdatedTabs(result.updatedTabs);
        setLastBusinessesCount(exportCtx.businesses.length);
        setLastBranchesCount(totalBranches);
        setSyncStatus('synced');
        tokenExpiredNotifiedRef.current = false;

        if (manual) {
          cur.onNotify(
            `Synced ${result.updatedTabs.length} tabs across ${exportCtx.businesses.length} business(es) and ${totalBranches} branch(es).`,
            'success'
          );
        }
        return true;
      } catch (err) {
        if (err instanceof GoogleSheetsApiError && err.status === 401) {
          clearSheetsAccessToken();
          setAccessToken(null);
          setSyncStatus('token_expired');
          setLastError('Google session expired. Click Reconnect to resume real-time sync.');
          if (!tokenExpiredNotifiedRef.current || manual) {
            tokenExpiredNotifiedRef.current = true;
            cur.onNotify(
              'Google Sheets token expired (Google enforces a ~1 hr browser limit). Open Reports → Google Sheets to reconnect in 1 click.',
              'info'
            );
          }
          return false;
        }
        const msg = err instanceof Error ? err.message : 'Failed to sync Google Sheets.';
        setSyncStatus('error');
        setLastError(msg);
        if (manual) {
          cur.onNotify(msg, 'error');
        }
        return false;
      } finally {
        inFlightRef.current = false;
        setSyncing(false);
        if (pendingResyncRef.current) {
          pendingResyncRef.current = false;
          if (debounceTimerRef.current !== null) {
            window.clearTimeout(debounceTimerRef.current);
          }
          debounceTimerRef.current = window.setTimeout(() => {
            debounceTimerRef.current = null;
            void runSync();
          }, DEBOUNCE_MS);
        }
      }
    },
    [updateConfig]
  );

  runSyncRef.current = runSync;

  // Compute which non-active businesses should be watched for real-time staff activity / sales / branches.
  const watchedBusinessIdsKey = useMemo(() => {
    if (!config?.autoSyncEnabled || config.syncScope !== 'all_businesses' || !accessToken || isOffline) {
      return '';
    }
    return businessesList
      .slice(0, MAX_WATCHED_BUSINESSES)
      .map((b) => b.id)
      .filter((id) => id !== activeBusinessId)
      .sort()
      .join(',');
  }, [config?.autoSyncEnabled, config?.syncScope, accessToken, isOffline, businessesList, activeBusinessId]);

  const watchedBusinessCount = useMemo(() => {
    if (!config?.autoSyncEnabled || !accessToken || isOffline) return 0;
    if (config.syncScope === 'active_business') return 1;
    const extra = watchedBusinessIdsKey ? watchedBusinessIdsKey.split(',').filter(Boolean).length : 0;
    return 1 + extra;
  }, [config?.autoSyncEnabled, config?.syncScope, accessToken, isOffline, watchedBusinessIdsKey]);

  // Attach lightweight Firestore listeners across ALL owned businesses (bounded queries) so
  // staff activities, sales, expenses, and branch updates in ANY business trigger real-time sync.
  useEffect(() => {
    if (!watchedBusinessIdsKey) return;
    const ids = watchedBusinessIdsKey.split(',').filter(Boolean);
    const unsubs: Array<() => void> = [];
    const seenInitial = new Set<string>();

    const onChange = (listenerKey: string) => {
      if (!seenInitial.has(listenerKey)) {
        seenInitial.add(listenerKey);
        return;
      }
      setRemoteChangeTick((n) => n + 1);
    };

    for (const bizId of ids) {
      try {
        unsubs.push(
          onSnapshot(
            query(scopedCollection(db, 'auditLogs', bizId), orderBy('createdAt', 'desc'), limit(10)),
            () => onChange(`${bizId}:audit`),
            () => undefined
          )
        );
        unsubs.push(
          onSnapshot(
            query(scopedCollection(db, 'sales', bizId), orderBy('createdAt', 'desc'), limit(5)),
            () => onChange(`${bizId}:sales`),
            () => undefined
          )
        );
        unsubs.push(
          onSnapshot(
            query(scopedCollection(db, 'expenses', bizId), orderBy('createdAt', 'desc'), limit(5)),
            () => onChange(`${bizId}:expenses`),
            () => undefined
          )
        );
        unsubs.push(
          onSnapshot(
            query(scopedCollection(db, 'branches', bizId), limit(25)),
            () => onChange(`${bizId}:branches`),
            () => undefined
          )
        );
      } catch {
        // Skip listener if scoped path cannot be opened
      }
    }

    return () => {
      for (const unsub of unsubs) {
        try {
          unsub();
        } catch {
          // ignore
        }
      }
    };
  }, [watchedBusinessIdsKey]);

  // Build a cheap local change signature for the active business & owned businesses list.
  const localSignature = useMemo(() => {
    if (!config?.autoSyncEnabled || !accessToken || isOffline) return '';
    return [
      activeBusinessId,
      businessesList.map((b) => `${b.id}:${b.name}`).join(','),
      products.length,
      batches.reduce((s, x) => s + (x.qtyRemaining || 0), 0),
      sales.length,
      sales[0]?.id || '',
      sales[0]?.status || '',
      patients.length,
      expenses.length,
      expenses[0]?.id || '',
      branches.length,
      branches.map((b) => `${b.id}:${b.active ? 1 : 0}:${b.name}`).join(','),
      auditLogs.length,
      auditLogs[0]?.id || '',
      remoteChangeTick,
      config.syncScope,
      config.selectedTabs.join(','),
      config.spreadsheetId,
    ].join('|');
  }, [
    config?.autoSyncEnabled,
    config?.syncScope,
    config?.selectedTabs,
    config?.spreadsheetId,
    accessToken,
    isOffline,
    activeBusinessId,
    businessesList,
    products.length,
    batches,
    sales,
    patients.length,
    expenses,
    branches,
    auditLogs,
    remoteChangeTick,
  ]);

  // Debounced auto-sync trigger whenever active or cross-business live data changes.
  useEffect(() => {
    if (!localSignature || !config?.autoSyncEnabled || !config.spreadsheetId || !accessToken || isOffline) {
      return;
    }
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void runSync();
    }, DEBOUNCE_MS);

    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [localSignature, config?.autoSyncEnabled, config?.spreadsheetId, accessToken, isOffline, runSync]);

  return {
    config,
    accessToken,
    connectedEmail,
    syncStatus,
    lastError,
    lastSyncedAt,
    lastUpdatedTabs,
    lastBusinessesCount,
    lastBranchesCount,
    watchedBusinessCount,
    connecting,
    syncing,
    connect,
    disconnect,
    updateConfig,
    runSync,
    resetSessionOnSignOut,
  };
}
