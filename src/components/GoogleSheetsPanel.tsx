import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  ExternalLink,
  FileSpreadsheet,
  GitBranch,
  Link2,
  Plus,
  RefreshCw,
  Table2,
  Unlink,
  UploadCloud,
  X,
  Zap,
} from 'lucide-react';
import {
  buildDatasetRows,
  buildSingleBusinessBundle,
  createPosSpreadsheet,
  extractSpreadsheetId,
  fetchSpreadsheetMetadata,
  GoogleSheetsApiError,
  type GoogleSheetsConnectionConfig,
  type SheetsSyncScope,
  type SpreadsheetMetadata,
  SYNC_DATASETS,
  type SyncDatasetKey,
  readSheetTabValues,
} from '../lib/googleSheets';
import type { RealtimeSheetsController } from '../hooks/useRealtimeSheetsSync';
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

interface GoogleSheetsPanelProps {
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
  realtime: RealtimeSheetsController;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

const GoogleGIcon: React.FC = () => (
  <svg viewBox="0 0 48 48" className="w-4 h-4 shrink-0" aria-hidden="true">
    <path
      fill="#EA4335"
      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
    />
    <path
      fill="#FBBC05"
      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
    />
    <path
      fill="#34A853"
      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
    />
  </svg>
);

export const GoogleSheetsPanel: React.FC<GoogleSheetsPanelProps> = ({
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
  realtime,
  onNotify,
}) => {
  const {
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
  } = realtime;

  const [metadata, setMetadata] = useState<SpreadsheetMetadata | null>(null);
  const [linkInput, setLinkInput] = useState('');
  const [newSheetTitle, setNewSheetTitle] = useState(() => {
    const base = businessesList.length > 1 ? 'POS Master Ledger' : settings.pharmacyName || 'POS';
    return `${base} — Live Sync`;
  });
  const [busyAction, setBusyAction] = useState<'create' | 'link' | 'read' | null>(null);

  // Live Tab Reader state
  const [selectedReadTab, setSelectedReadTab] = useState('');
  const [previewRows, setPreviewRows] = useState<string[][] | null>(null);
  const [previewTabName, setPreviewTabName] = useState('');

  // Mandatory confirmation dialogs
  const [showSyncConfirm, setShowSyncConfirm] = useState(false);
  const [showAutoSyncConfirm, setShowAutoSyncConfirm] = useState(false);
  const [showDisconnectConfirm, setShowDisconnectConfirm] = useState(false);

  const selectedTabs: SyncDatasetKey[] = useMemo(
    () => config?.selectedTabs ?? SYNC_DATASETS.map((d) => d.key),
    [config]
  );
  const syncScope: SheetsSyncScope = config?.syncScope ?? 'all_businesses';

  // Estimate row counts for the active business (used in confirmation dialog & labels).
  const activeBundle = useMemo(
    () =>
      buildSingleBusinessBundle({
        businessId: activeBusinessId,
        settings,
        sales,
        products,
        batches,
        patients,
        expenses,
        branches,
        auditLogs,
      }),
    [activeBusinessId, settings, sales, products, batches, patients, expenses, branches, auditLogs]
  );

  const activeRowCounts = useMemo(() => {
    const ctx = { settings, activeBusinessId, businesses: [activeBundle] };
    const map: Record<SyncDatasetKey, number> = {
      summary: 0,
      product_profits: 0,
      item_sales: 0,
      activity: 0,
      sales: 0,
      inventory: 0,
      branches: 0,
      customers: 0,
      expenses: 0,
    };
    for (const ds of SYNC_DATASETS) {
      map[ds.key] = Math.max(0, buildDatasetRows(ds.key, ctx).length - 1);
    }
    return map;
  }, [settings, activeBusinessId, activeBundle]);

  // Fetch actual spreadsheet tab metadata whenever both token & spreadsheetId are present.
  const refreshMetadata = useCallback(
    async (sheetId: string, token: string) => {
      try {
        const meta = await fetchSpreadsheetMetadata(sheetId, token);
        setMetadata(meta);
        if (meta.sheets.length > 0) {
          setSelectedReadTab((prev) =>
            prev && meta.sheets.some((s) => s.title === prev) ? prev : meta.sheets[0].title
          );
        }
        return meta;
      } catch (err) {
        if (err instanceof GoogleSheetsApiError && err.status === 401) {
          onNotify('Google session expired. Please reconnect Google Sheets.', 'info');
        }
        return null;
      }
    },
    [onNotify]
  );

  useEffect(() => {
    if (accessToken && config?.spreadsheetId) {
      void refreshMetadata(config.spreadsheetId, accessToken);
    } else if (!config?.spreadsheetId) {
      setMetadata(null);
      setSelectedReadTab('');
      setPreviewRows(null);
      setPreviewTabName('');
    }
  }, [accessToken, config?.spreadsheetId, refreshMetadata]);

  const handleCreateSpreadsheet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) {
      onNotify('Please sign in with Google first.', 'error');
      return;
    }
    setBusyAction('create');
    try {
      const meta = await createPosSpreadsheet(newSheetTitle, accessToken);
      setMetadata(meta);
      setSelectedReadTab(meta.sheets[0]?.title || '');
      const nextCfg: GoogleSheetsConnectionConfig = {
        spreadsheetId: meta.spreadsheetId,
        title: meta.title,
        spreadsheetUrl: meta.spreadsheetUrl,
        selectedTabs: SYNC_DATASETS.map((d) => d.key),
        syncScope: businessesList.length > 0 ? 'all_businesses' : 'active_business',
        autoSyncEnabled: false,
        connectedEmail,
      };
      updateConfig(nextCfg);
      onNotify(`Created "${meta.title}" with all 7 POS tabs.`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create Google Sheet.';
      onNotify(msg, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleLinkSpreadsheet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) {
      onNotify('Please sign in with Google first.', 'error');
      return;
    }
    const id = extractSpreadsheetId(linkInput);
    if (!id) {
      onNotify('Paste a valid Google Sheets URL or spreadsheet ID.', 'error');
      return;
    }
    setBusyAction('link');
    try {
      const meta = await fetchSpreadsheetMetadata(id, accessToken);
      setMetadata(meta);
      setSelectedReadTab(meta.sheets[0]?.title || '');
      const nextCfg: GoogleSheetsConnectionConfig = {
        spreadsheetId: meta.spreadsheetId,
        title: meta.title,
        spreadsheetUrl: meta.spreadsheetUrl,
        selectedTabs: config?.selectedTabs ?? SYNC_DATASETS.map((d) => d.key),
        syncScope: config?.syncScope ?? 'all_businesses',
        autoSyncEnabled: false,
        connectedEmail,
      };
      updateConfig(nextCfg);
      setLinkInput('');
      onNotify(`Linked "${meta.title}".`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not open that spreadsheet. Verify access.';
      onNotify(msg, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleTab = (key: SyncDatasetKey) => {
    if (!config) return;
    const exists = config.selectedTabs.includes(key);
    const nextTabs = exists
      ? config.selectedTabs.filter((k) => k !== key)
      : [...config.selectedTabs, key];
    if (nextTabs.length === 0) {
      onNotify('Keep at least one tab selected for syncing.', 'info');
      return;
    }
    updateConfig({ ...config, selectedTabs: nextTabs });
  };

  const handleScopeChange = (scope: SheetsSyncScope) => {
    if (!config || config.syncScope === scope) return;
    updateConfig({ ...config, syncScope: scope });
    onNotify(
      scope === 'all_businesses'
        ? 'Sync scope set to all businesses & branches under your account.'
        : 'Sync scope set to the currently active business only.',
      'info'
    );
  };

  const handleToggleAutoSync = () => {
    if (!config) return;
    if (config.autoSyncEnabled) {
      updateConfig({ ...config, autoSyncEnabled: false });
      onNotify('Real-time auto-sync paused.', 'info');
    } else {
      if (!accessToken) {
        onNotify('Reconnect your Google account first to enable real-time sync.', 'error');
        return;
      }
      setShowAutoSyncConfirm(true);
    }
  };

  const handleConfirmEnableAutoSync = async () => {
    setShowAutoSyncConfirm(false);
    if (!config) return;
    const nextCfg: GoogleSheetsConnectionConfig = { ...config, autoSyncEnabled: true };
    updateConfig(nextCfg);
    onNotify('Real-time auto-sync enabled. Syncing initial snapshot…', 'success');
    await runSync({ overrideConfig: nextCfg, manual: true });
    if (accessToken && nextCfg.spreadsheetId) {
      void refreshMetadata(nextCfg.spreadsheetId, accessToken);
    }
  };

  const handleConfirmManualSync = async () => {
    setShowSyncConfirm(false);
    const ok = await runSync({ manual: true });
    if (ok && accessToken && config?.spreadsheetId) {
      void refreshMetadata(config.spreadsheetId, accessToken);
    }
  };

  const handleReadTab = async () => {
    if (!accessToken || !config?.spreadsheetId || !selectedReadTab) return;
    setBusyAction('read');
    try {
      const rows = await readSheetTabValues(config.spreadsheetId, selectedReadTab, accessToken, 40);
      setPreviewRows(rows);
      setPreviewTabName(selectedReadTab);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to read tab data.';
      onNotify(msg, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmDisconnect = () => {
    setShowDisconnectConfirm(false);
    setMetadata(null);
    setPreviewRows(null);
    setPreviewTabName('');
    setSelectedReadTab('');
    disconnect();
  };

  const statusBadge = useMemo(() => {
    if (!accessToken && syncStatus === 'token_expired') {
      return {
        label: 'Session Expired — Reconnect',
        cls: 'bg-amber-50 dark:bg-amber-950/60 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300',
        dot: 'bg-amber-500',
      };
    }
    if (syncing || syncStatus === 'syncing') {
      return {
        label: 'Syncing Live Data…',
        cls: 'bg-blue-50 dark:bg-blue-950/60 border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300',
        dot: 'bg-blue-500 animate-pulse',
      };
    }
    if (accessToken && config?.autoSyncEnabled && config?.spreadsheetId) {
      return {
        label: 'Live Auto-Sync Active',
        cls: 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300',
        dot: 'bg-emerald-500 animate-pulse',
      };
    }
    if (accessToken && config?.spreadsheetId) {
      return {
        label: 'Connected (Manual Sync)',
        cls: 'bg-blue-50 dark:bg-blue-950/60 border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300',
        dot: 'bg-blue-500',
      };
    }
    if (accessToken) {
      return {
        label: 'Signed In — Select Sheet',
        cls: 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300',
        dot: 'bg-emerald-500',
      };
    }
    if (config?.spreadsheetId) {
      return {
        label: 'Paused — Sign In to Resume',
        cls: 'bg-amber-50 dark:bg-amber-950/60 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300',
        dot: 'bg-amber-500',
      };
    }
    return {
      label: 'Not Connected',
      cls: 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300',
      dot: 'bg-slate-400',
    };
  }, [accessToken, config, syncStatus, syncing]);

  return (
    <section className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden">
      {/* Header */}
      <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center shrink-0">
            <FileSpreadsheet className="w-4.5 h-4.5 text-emerald-700 dark:text-emerald-400" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Google Sheets Real-Time Sync
              </h3>
              <span
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-semibold ${statusBadge.cls}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${statusBadge.dot}`} />
                {statusBadge.label}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Sync staff activities, branches, sales, stock, customers, and expenses across your businesses to Google Sheets.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {!accessToken ? (
            <button
              type="button"
              disabled={connecting || isOffline}
              onClick={() => void connect()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 shadow-2xs disabled:opacity-50 cursor-pointer"
            >
              <GoogleGIcon />
              {connecting
                ? 'Connecting…'
                : config?.spreadsheetId
                  ? 'Reconnect Google Sheets'
                  : 'Sign in with Google'}
            </button>
          ) : (
            <>
              <span className="hidden sm:inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 px-2.5 py-1.5 rounded-lg">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                {connectedEmail || 'Google Connected'}
              </span>
              <button
                type="button"
                onClick={() => setShowDisconnectConfirm(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
              >
                <Unlink className="w-3.5 h-3.5" />
                Disconnect
              </button>
            </>
          )}
        </div>
      </div>

      <div className="p-6 space-y-5">
        {/* Session Notice / Error */}
        {lastError && (
          <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <div className="flex-1">{lastError}</div>
          </div>
        )}

        {/* Step 1: When no spreadsheet is linked yet */}
        {!config?.spreadsheetId && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <form
              onSubmit={handleCreateSpreadsheet}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 space-y-3"
            >
              <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-slate-100">
                <Plus className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                Create New Master Spreadsheet
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Automatically creates tabs for Summary, Staff Activity, Sales, Inventory, Branches, Customers &amp; Expenses.
              </p>
              <input
                type="text"
                value={newSheetTitle}
                onChange={(e) => setNewSheetTitle(e.target.value)}
                placeholder="Spreadsheet title"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                type="submit"
                disabled={!accessToken || busyAction === 'create' || isOffline}
                className="inline-flex items-center justify-center gap-2 w-full px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                {busyAction === 'create' ? 'Creating Sheet…' : 'Create & Link Master Sheet'}
              </button>
            </form>

            <form
              onSubmit={handleLinkSpreadsheet}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 space-y-3"
            >
              <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-slate-100">
                <Link2 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                Link Existing Google Sheet
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Paste the URL or Spreadsheet ID of an existing Google Sheet you have edit access to.
              </p>
              <input
                type="text"
                value={linkInput}
                onChange={(e) => setLinkInput(e.target.value)}
                placeholder="https://docs.google.com/spreadsheets/d/..."
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                type="submit"
                disabled={!accessToken || !linkInput.trim() || busyAction === 'link' || isOffline}
                className="inline-flex items-center justify-center gap-2 w-full px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                <Link2 className="w-3.5 h-3.5" />
                {busyAction === 'link' ? 'Linking…' : 'Link Spreadsheet'}
              </button>
            </form>
          </div>
        )}

        {/* Step 2: Connected Spreadsheet Controls */}
        {config?.spreadsheetId && (
          <>
            {/* Linked Spreadsheet Bar */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                    {metadata?.title || config.title}
                  </span>
                  <a
                    href={metadata?.spreadsheetUrl || config.spreadsheetUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 dark:text-blue-400 hover:underline"
                  >
                    Open in Google Sheets
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                  <span>
                    Last synced:{' '}
                    <strong className="text-slate-700 dark:text-slate-200">
                      {lastSyncedAt ? new Date(lastSyncedAt).toLocaleString() : 'Not synced yet'}
                    </strong>
                  </span>
                  {lastBusinessesCount > 0 && (
                    <span className="inline-flex items-center gap-1">
                      <Building2 className="w-3 h-3" />
                      {lastBusinessesCount} business{lastBusinessesCount === 1 ? '' : 'es'}
                    </span>
                  )}
                  {lastBranchesCount > 0 && (
                    <span className="inline-flex items-center gap-1">
                      <GitBranch className="w-3 h-3" />
                      {lastBranchesCount} branch{lastBranchesCount === 1 ? '' : 'es'}
                    </span>
                  )}
                  {watchedBusinessCount > 0 && (
                    <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                      <Activity className="w-3 h-3" />
                      Watching {watchedBusinessCount} business{watchedBusinessCount === 1 ? '' : 'es'} live
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={syncing || isOffline || !accessToken}
                  onClick={() => setShowSyncConfirm(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                >
                  {syncing ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <UploadCloud className="w-3.5 h-3.5" />
                  )}
                  {syncing ? 'Syncing…' : 'Sync POS Data Now'}
                </button>
              </div>
            </div>

            {/* Scope + Real-Time Toggle Row */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Sync Scope Selector */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
                <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                  Sync Scope
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => handleScopeChange('all_businesses')}
                    className={`flex flex-col items-start gap-0.5 rounded-lg border px-3 py-2.5 text-left transition cursor-pointer ${
                      syncScope === 'all_businesses'
                        ? 'border-emerald-600 bg-emerald-50/70 dark:bg-emerald-950/40 text-emerald-950 dark:text-emerald-100'
                        : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                      <Building2 className="w-3.5 h-3.5" />
                      All Businesses &amp; Branches
                    </span>
                    <span className="text-[11px] opacity-80">
                      {businessesList.length || 1} business{(businessesList.length || 1) === 1 ? '' : 'es'} under this account
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleScopeChange('active_business')}
                    className={`flex flex-col items-start gap-0.5 rounded-lg border px-3 py-2.5 text-left transition cursor-pointer ${
                      syncScope === 'active_business'
                        ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40 text-blue-950 dark:text-blue-100'
                        : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                      <GitBranch className="w-3.5 h-3.5" />
                      Current Business Only
                    </span>
                    <span className="text-[11px] opacity-80 truncate max-w-full">
                      {settings.pharmacyName || 'Active Business'}
                    </span>
                  </button>
                </div>
              </div>

              {/* Real-Time Auto-Sync Card */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-slate-100">
                    <Zap className="w-3.5 h-3.5 text-amber-500" />
                    Real-Time Auto-Sync
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Automatically updates Google Sheets (4s debounce) whenever staff log activities, sales, stock, expenses, or branch changes. Runs while your Google browser session is active (~1 hr before Google asks to reconnect).
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={config.autoSyncEnabled}
                  aria-label="Toggle real-time Google Sheets auto-sync"
                  onClick={handleToggleAutoSync}
                  className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                    config.autoSyncEnabled ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                      config.autoSyncEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>

            {/* Dataset Tab Selection */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                  Tabs to Sync ({selectedTabs.length} of {SYNC_DATASETS.length})
                </h4>
                {lastUpdatedTabs.length > 0 && (
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Last run: {lastUpdatedTabs.map((t) => `${t.tabTitle} (${t.rowCount})`).join(' · ')}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
                {SYNC_DATASETS.map((ds) => {
                  const checked = selectedTabs.includes(ds.key);
                  return (
                    <label
                      key={ds.key}
                      className={`flex items-start gap-2.5 rounded-lg border p-3 cursor-pointer transition ${
                        checked
                          ? 'border-blue-500/70 bg-blue-50/40 dark:bg-blue-950/30'
                          : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => handleToggleTab(ds.key)}
                        className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                          <span className="truncate">{ds.tabTitle}</span>
                          <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                            ({activeRowCounts[ds.key]}+)
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2 mt-0.5">
                          {ds.description}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Live Tab Reader (strictly populated from real fetched sheet tabs) */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-slate-100">
                  <Table2 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  Live Sheet Tab Preview
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={selectedReadTab}
                    onChange={(e) => setSelectedReadTab(e.target.value)}
                    disabled={!metadata || metadata.sheets.length === 0 || !accessToken}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-200 disabled:opacity-50"
                  >
                    {!metadata || metadata.sheets.length === 0 ? (
                      <option value="">Connect to load tabs…</option>
                    ) : (
                      metadata.sheets.map((s) => (
                        <option key={s.sheetId} value={s.title}>
                          {s.title}
                        </option>
                      ))
                    )}
                  </select>
                  <button
                    type="button"
                    disabled={!accessToken || !selectedReadTab || busyAction === 'read'}
                    onClick={() => void handleReadTab()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'read' ? 'animate-spin' : ''}`} />
                    {busyAction === 'read' ? 'Loading…' : 'Load Live Rows'}
                  </button>
                </div>
              </div>

              {previewRows && (
                <div className="space-y-1.5">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Showing up to 40 live rows from <strong className="text-slate-700 dark:text-slate-200">{previewTabName}</strong> ({previewRows.length} rows returned)
                  </div>
                  {previewRows.length === 0 ? (
                    <div className="text-xs text-slate-500 dark:text-slate-400 py-4 text-center border border-dashed border-slate-200 dark:border-slate-700 rounded-lg">
                      This tab is currently empty. Sync POS data to populate it.
                    </div>
                  ) : (
                    <div className="overflow-x-auto max-h-72 border border-slate-200 dark:border-slate-800 rounded-lg">
                      <table className="min-w-full text-[11px] text-left">
                        <thead className="bg-slate-100 dark:bg-slate-800 sticky top-0">
                          <tr>
                            {previewRows[0].map((cell, idx) => (
                              <th
                                key={idx}
                                className="px-2.5 py-1.5 font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap border-b border-slate-200 dark:border-slate-700"
                              >
                                {cell || `Col ${idx + 1}`}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {previewRows.slice(1).map((row, rIdx) => (
                            <tr key={rIdx} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                              {previewRows[0].map((_, cIdx) => (
                                <td
                                  key={cIdx}
                                  className="px-2.5 py-1.5 text-slate-700 dark:text-slate-300 whitespace-nowrap"
                                >
                                  {row[cIdx] ?? ''}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Confirmation Modal: Manual Sync / Overwrite */}
      {showSyncConfirm && config && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Confirm Google Sheets Sync
              </h4>
              <button
                type="button"
                onClick={() => setShowSyncConfirm(false)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-slate-600 dark:text-slate-300">
              <p>
                This will overwrite the selected tabs in{' '}
                <strong className="text-slate-900 dark:text-slate-100">
                  {metadata?.title || config.title}
                </strong>{' '}
                with fresh data from{' '}
                <strong className="text-slate-900 dark:text-slate-100">
                  {syncScope === 'all_businesses'
                    ? `all ${businessesList.length || 1} business(es) & their branches`
                    : settings.pharmacyName || 'the active business'}
                </strong>
                .
              </p>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 space-y-1">
                {SYNC_DATASETS.filter((d) => selectedTabs.includes(d.key)).map((d) => (
                  <div key={d.key} className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">{d.tabTitle}</span>
                    <span className="text-slate-500 dark:text-slate-400">
                      {syncScope === 'all_businesses'
                        ? `${activeRowCounts[d.key]}+ rows (all businesses)`
                        : `${activeRowCounts[d.key]} rows`}
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowSyncConfirm(false)}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmManualSync()}
                className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer"
              >
                Sync &amp; Overwrite Tabs
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal: Enable Real-Time Auto-Sync */}
      {showAutoSyncConfirm && config && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Enable Real-Time Auto-Sync?
              </h4>
              <button
                type="button"
                onClick={() => setShowAutoSyncConfirm(false)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-2.5 text-xs text-slate-600 dark:text-slate-300">
              <p>
                Whenever staff log activities, sales, expenses, stock changes, or branch updates across{' '}
                <strong className="text-slate-900 dark:text-slate-100">
                  {syncScope === 'all_businesses'
                    ? `all ${businessesList.length || 1} business(es) & all branches`
                    : settings.pharmacyName || 'this business'}
                </strong>
                , the selected tabs in{' '}
                <strong className="text-slate-900 dark:text-slate-100">
                  {metadata?.title || config.title}
                </strong>{' '}
                will automatically be overwritten (4-second debounce).
              </p>
              <p className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-lg px-3 py-2">
                Note: Real-time sync runs directly from your browser while this app tab is open and your Google session is active (~1 hour before Google prompts you to reconnect).
              </p>
            </div>
            <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAutoSyncConfirm(false)}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmEnableAutoSync()}
                className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer"
              >
                Enable Live Sync
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal: Disconnect */}
      {showDisconnectConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Disconnect Google Sheets?
              </h4>
              <button
                type="button"
                onClick={() => setShowDisconnectConfirm(false)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 text-xs text-slate-600 dark:text-slate-300">
              Real-time syncing will stop and your browser session token will be cleared. Your spreadsheet and existing data will stay untouched in Google Drive.
            </div>
            <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowDisconnectConfirm(false)}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDisconnect}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer"
              >
                Disconnect
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
