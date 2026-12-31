import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  browserPopupRedirectResolver,
  getAuth,
  GoogleAuthProvider,
  initializeAuth,
  inMemoryPersistence,
  signInWithPopup,
  signOut,
  type Auth,
} from 'firebase/auth';
import { getDocs, limit, orderBy, query } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { db } from './firebase';
import { getFefoBatches } from './clinical';
import { resolveIndustryDefinition } from './industryRegistry';
import { scopedCollection } from './tenantScope';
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

export const GOOGLE_SHEETS_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
] as const;

const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

export interface SheetTabMeta {
  sheetId: number;
  title: string;
  rowCount: number;
  columnCount: number;
}

export interface SpreadsheetMetadata {
  spreadsheetId: string;
  title: string;
  spreadsheetUrl: string;
  sheets: SheetTabMeta[];
}

export type SheetsSyncScope = 'all_businesses' | 'active_business';

export type SyncDatasetKey =
  | 'summary'
  | 'product_profits'
  | 'item_sales'
  | 'activity'
  | 'sales'
  | 'inventory'
  | 'branches'
  | 'customers'
  | 'expenses';

export interface GoogleSheetsConnectionConfig {
  spreadsheetId: string;
  title: string;
  spreadsheetUrl: string;
  lastSyncedAt?: string;
  selectedTabs: SyncDatasetKey[];
  syncScope: SheetsSyncScope;
  autoSyncEnabled: boolean;
  connectedEmail?: string;
}

export interface SyncDatasetDefinition {
  key: SyncDatasetKey;
  tabTitle: string;
  label: string;
  description: string;
}

export const SYNC_DATASETS: SyncDatasetDefinition[] = [
  {
    key: 'summary',
    tabTitle: 'POS Summary',
    label: 'Summary',
    description: 'Account-wide totals, daily performance & business breakdown',
  },
  {
    key: 'product_profits',
    tabTitle: 'Item Profits',
    label: 'Item Profits',
    description: 'Per-product revenue, COGS, profit, margin %, stock & last sold date (sortable by item or date)',
  },
  {
    key: 'item_sales',
    tabTitle: 'Sales By Item',
    label: 'Sales By Item',
    description: 'Every sold item line with date, profit, margin, branch & staff (sortable by item or date)',
  },
  {
    key: 'sales',
    tabTitle: 'Sales',
    label: 'Sales Receipts',
    description: 'All receipts across branches with items sold, payment & total',
  },
  {
    key: 'inventory',
    tabTitle: 'Inventory',
    label: 'Stock & Products',
    description: 'Item names, categories, sellable qty, last sold date, status & stock value',
  },
  {
    key: 'activity',
    tabTitle: 'Staff Activity',
    label: 'Staff Activity',
    description: 'Live audit log of every staff action across all businesses & branches',
  },
  {
    key: 'branches',
    tabTitle: 'Branches',
    label: 'Branches',
    description: 'All branches across every business under your account',
  },
  {
    key: 'customers',
    tabTitle: 'Customers',
    label: 'Customers',
    description: 'Customer profiles, loyalty tiers, points & lifetime spend',
  },
  {
    key: 'expenses',
    tabTitle: 'Expenses',
    label: 'Expenses',
    description: 'Branch expenses, categories, payment methods & staff attribution',
  },
];

export class GoogleSheetsApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'GoogleSheetsApiError';
    this.status = status;
  }
}

function getConfigStorageKey(accountUid: string): string {
  const safeId = (accountUid || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `insight_gsheets_acct_${safeId}`;
}

export function loadSheetsConnectionConfig(scopeId: string): GoogleSheetsConnectionConfig | null {
  try {
    const raw =
      localStorage.getItem(getConfigStorageKey(scopeId)) ||
      localStorage.getItem(`insight_gsheets_cfg_${(scopeId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GoogleSheetsConnectionConfig>;
    if (!parsed.spreadsheetId || typeof parsed.spreadsheetId !== 'string') return null;
    const validKeys = new Set<SyncDatasetKey>(SYNC_DATASETS.map((d) => d.key));
    const parsedTabs = Array.isArray(parsed.selectedTabs)
      ? parsed.selectedTabs.filter((k): k is SyncDatasetKey => validKeys.has(k as SyncDatasetKey))
      : SYNC_DATASETS.map((d) => d.key);
    // Seamlessly enable the new sortable product report tabs for configs created before they existed.
    const legacyAll = ['summary', 'activity', 'sales', 'inventory', 'branches', 'customers', 'expenses'];
    const selectedTabs: SyncDatasetKey[] =
      legacyAll.every((k) => parsedTabs.includes(k as SyncDatasetKey)) &&
      !parsedTabs.includes('product_profits') &&
      !parsedTabs.includes('item_sales')
        ? SYNC_DATASETS.map((d) => d.key)
        : parsedTabs;
    return {
      spreadsheetId: parsed.spreadsheetId,
      title: parsed.title || 'Connected POS Sheet',
      spreadsheetUrl:
        parsed.spreadsheetUrl ||
        `https://docs.google.com/spreadsheets/d/${encodeURIComponent(parsed.spreadsheetId)}/edit`,
      lastSyncedAt: parsed.lastSyncedAt,
      selectedTabs: selectedTabs.length > 0 ? selectedTabs : SYNC_DATASETS.map((d) => d.key),
      syncScope: parsed.syncScope === 'active_business' ? 'active_business' : 'all_businesses',
      autoSyncEnabled: Boolean(parsed.autoSyncEnabled),
      connectedEmail: parsed.connectedEmail,
    };
  } catch {
    return null;
  }
}

export function saveSheetsConnectionConfig(
  scopeId: string,
  config: GoogleSheetsConnectionConfig | null
): void {
  try {
    const key = getConfigStorageKey(scopeId);
    if (!config) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(config));
    }
  } catch {
    // Ignore storage quota errors
  }
}

// Strictly in-memory OAuth access token cache (never stored in localStorage or sessionStorage).
export const SHEETS_KEEP_ALIVE_MS = 5 * 60 * 60 * 1000; // 5-hour active shift window
const GOOGLE_TOKEN_LIFETIME_MS = 55 * 60 * 1000; // Google caps browser access tokens at ~1 hr

let cachedSheetsAccessToken: string | null = null;
let cachedSheetsEmail: string | null = null;
let cachedSheetsTokenExpiresAt = 0;

export function getCachedSheetsAccessToken(): string | null {
  if (cachedSheetsAccessToken && cachedSheetsTokenExpiresAt > 0 && Date.now() >= cachedSheetsTokenExpiresAt) {
    cachedSheetsAccessToken = null;
    cachedSheetsTokenExpiresAt = 0;
  }
  return cachedSheetsAccessToken;
}

export function getCachedSheetsEmail(): string | null {
  return cachedSheetsEmail;
}

export function getCachedSheetsTokenExpiresAt(): number {
  return cachedSheetsTokenExpiresAt;
}

export function clearSheetsAccessToken(): void {
  cachedSheetsAccessToken = null;
  cachedSheetsEmail = null;
  cachedSheetsTokenExpiresAt = 0;
}

let sheetsAuthInstance: Auth | null = null;

function getSheetsAuth(): Auth {
  if (sheetsAuthInstance) return sheetsAuthInstance;
  const appName = 'sheets-oauth';
  const secondaryApp = getApps().some((a) => a.name === appName)
    ? getApp(appName)
    : initializeApp(firebaseConfig, appName);
  try {
    sheetsAuthInstance = initializeAuth(secondaryApp, {
      persistence: inMemoryPersistence,
      popupRedirectResolver: browserPopupRedirectResolver,
    });
  } catch {
    sheetsAuthInstance = getAuth(secondaryApp);
  }
  return sheetsAuthInstance;
}

export async function connectGoogleSheetsAccount(opts?: {
  loginHint?: string;
  forceConsent?: boolean;
}): Promise<{
  accessToken: string;
  email: string;
  expiresAt: number;
}> {
  const provider = new GoogleAuthProvider();
  for (const scope of GOOGLE_SHEETS_SCOPES) {
    provider.addScope(scope);
  }
  if (opts?.loginHint && !opts?.forceConsent) {
    provider.setCustomParameters({
      login_hint: opts.loginHint,
    });
  } else {
    provider.setCustomParameters({
      prompt: 'consent select_account',
    });
  }

  const sheetsAuth = getSheetsAuth();
  const result = await signInWithPopup(sheetsAuth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const email = result.user?.email || opts?.loginHint || '';
  // Clear secondary auth user immediately so no extra session lingers in memory; only the OAuth token is cached.
  await signOut(sheetsAuth).catch(() => {});

  if (!credential?.accessToken) {
    throw new Error('Google did not return a Sheets access token. Please try again and grant access.');
  }

  cachedSheetsAccessToken = credential.accessToken;
  cachedSheetsEmail = email;
  cachedSheetsTokenExpiresAt = Date.now() + GOOGLE_TOKEN_LIFETIME_MS;
  return {
    accessToken: cachedSheetsAccessToken,
    email: cachedSheetsEmail,
    expiresAt: cachedSheetsTokenExpiresAt,
  };
}

export function extractSpreadsheetId(input: string): string | null {
  const trimmed = (input || '').trim();
  if (!trimmed) return null;
  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (urlMatch?.[1]) return urlMatch[1];
  if (/^[a-zA-Z0-9-_]{20,120}$/.test(trimmed)) return trimmed;
  return null;
}

export function sanitizeSheetCell(value: unknown): string | number | boolean {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'boolean') return value;
  const str = String(value);
  // Neutralize spreadsheet formula prefixes for safety.
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function escapeSheetTitleForRange(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

async function sheetsFetch<T>(
  url: string,
  accessToken: string,
  init: RequestInit = {}
): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });

  if (!res.ok) {
    if (res.status === 401) {
      clearSheetsAccessToken();
    }
    let msg = `Google Sheets request failed (${res.status}).`;
    try {
      const errJson = (await res.json()) as { error?: { message?: string } };
      if (errJson?.error?.message) {
        msg = errJson.error.message;
      }
    } catch {
      // keep default message
    }
    throw new GoogleSheetsApiError(msg, res.status);
  }

  return (await res.json()) as T;
}

function mapSpreadsheetMeta(data: {
  spreadsheetId: string;
  properties?: { title?: string };
  spreadsheetUrl?: string;
  sheets?: Array<{
    properties?: {
      sheetId?: number;
      title?: string;
      gridProperties?: { rowCount?: number; columnCount?: number };
    };
  }>;
}): SpreadsheetMetadata {
  return {
    spreadsheetId: data.spreadsheetId,
    title: data.properties?.title || 'POS Spreadsheet',
    spreadsheetUrl:
      data.spreadsheetUrl ||
      `https://docs.google.com/spreadsheets/d/${encodeURIComponent(data.spreadsheetId)}/edit`,
    sheets: (data.sheets || []).map((s) => ({
      sheetId: s.properties?.sheetId ?? 0,
      title: s.properties?.title || 'Sheet',
      rowCount: s.properties?.gridProperties?.rowCount ?? 0,
      columnCount: s.properties?.gridProperties?.columnCount ?? 0,
    })),
  };
}

export async function fetchSpreadsheetMetadata(
  spreadsheetId: string,
  accessToken: string
): Promise<SpreadsheetMetadata> {
  const fields = 'spreadsheetId,spreadsheetUrl,properties.title,sheets.properties(sheetId,title,gridProperties)';
  const data = await sheetsFetch<Parameters<typeof mapSpreadsheetMeta>[0]>(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}?fields=${encodeURIComponent(fields)}`,
    accessToken
  );
  return mapSpreadsheetMeta(data);
}

export async function createPosSpreadsheet(
  title: string,
  accessToken: string
): Promise<SpreadsheetMetadata> {
  const cleanTitle = title.trim() || 'Insight POS Master Ledger';
  const body = {
    properties: { title: cleanTitle },
    sheets: SYNC_DATASETS.map((ds) => ({
      properties: { title: ds.tabTitle },
    })),
  };
  const data = await sheetsFetch<Parameters<typeof mapSpreadsheetMeta>[0]>(
    SHEETS_API_BASE,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify(body),
    }
  );
  return mapSpreadsheetMeta(data);
}

export async function ensureSheetTabsExist(
  spreadsheetId: string,
  requiredTitles: string[],
  accessToken: string
): Promise<SpreadsheetMetadata> {
  const meta = await fetchSpreadsheetMetadata(spreadsheetId, accessToken);
  const existing = new Set(meta.sheets.map((s) => s.title));
  const missing = requiredTitles.filter((t) => !existing.has(t));
  if (missing.length === 0) return meta;

  await sheetsFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        requests: missing.map((title) => ({
          addSheet: {
            properties: { title },
          },
        })),
      }),
    }
  );

  return fetchSpreadsheetMetadata(spreadsheetId, accessToken);
}

export async function readSheetTabValues(
  spreadsheetId: string,
  tabTitle: string,
  accessToken: string,
  maxRows = 50
): Promise<string[][]> {
  const safeRange = `${escapeSheetTitleForRange(tabTitle)}!A1:Z${Math.max(1, maxRows)}`;
  const data = await sheetsFetch<{ values?: string[][] }>(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(safeRange)}`,
    accessToken
  );
  return Array.isArray(data.values) ? data.values : [];
}

export interface BusinessDatasetBundle {
  businessId: string;
  businessName: string;
  industryLabel: string;
  defaultVatRate: number;
  currency: string;
  sales: Sale[];
  products: Product[];
  batches: InventoryBatch[];
  patients: Patient[];
  expenses: Expense[];
  branches: Branch[];
  auditLogs: AuditLogEntry[];
}

export interface PosExportContext {
  settings: StoreSettings;
  activeBusinessId: string;
  businesses: BusinessDatasetBundle[];
}

export function buildSingleBusinessBundle(input: {
  businessId: string;
  settings: StoreSettings;
  sales: Sale[];
  products: Product[];
  batches: InventoryBatch[];
  patients: Patient[];
  expenses: Expense[];
  branches: Branch[];
  auditLogs: AuditLogEntry[];
}): BusinessDatasetBundle {
  const industry = resolveIndustryDefinition(input.settings.industryId);
  return {
    businessId: input.businessId,
    businessName: input.settings.pharmacyName || 'Insight POS',
    industryLabel: industry.label,
    defaultVatRate: input.settings.defaultVatRate ?? 16,
    currency: input.settings.currency || 'KES',
    sales: input.sales,
    products: input.products,
    batches: input.batches,
    patients: input.patients,
    expenses: input.expenses,
    branches: input.branches,
    auditLogs: input.auditLogs,
  };
}

/**
 * Fetches live records across ALL businesses (and all branches) under the owner's account.
 * Reuses the active business's already-loaded live arrays to save Firestore reads.
 */
export async function fetchAllBusinessesExportContext(
  allBusinesses: BusinessAccount[],
  activeBundle: BusinessDatasetBundle,
  settings: StoreSettings
): Promise<PosExportContext> {
  if (allBusinesses.length === 0) {
    return {
      settings,
      activeBusinessId: activeBundle.businessId,
      businesses: [activeBundle],
    };
  }

  // Cap concurrent tenant reads defensively for large multi-business owners.
  const targetBusinesses = allBusinesses.slice(0, 25);
  const bundles = await Promise.all(
    targetBusinesses.map(async (biz) => {
      if (biz.id === activeBundle.businessId) {
        return {
          ...activeBundle,
          businessName: biz.name || activeBundle.businessName,
          industryLabel: resolveIndustryDefinition(biz.industryId || settings.industryId).label,
        };
      }

      const [salesSnap, productsSnap, batchesSnap, patientsSnap, expensesSnap, branchesSnap, auditSnap] =
        await Promise.all([
          getDocs(query(scopedCollection(db, 'sales', biz.id), orderBy('createdAt', 'desc'), limit(250)))
            .catch(() => getDocs(query(scopedCollection(db, 'sales', biz.id), limit(250))).catch(() => null)),
          getDocs(query(scopedCollection(db, 'products', biz.id), limit(300))).catch(() => null),
          getDocs(query(scopedCollection(db, 'batches', biz.id), limit(400))).catch(() => null),
          getDocs(query(scopedCollection(db, 'patients', biz.id), limit(250))).catch(() => null),
          getDocs(query(scopedCollection(db, 'expenses', biz.id), orderBy('createdAt', 'desc'), limit(250)))
            .catch(() => getDocs(query(scopedCollection(db, 'expenses', biz.id), limit(250))).catch(() => null)),
          getDocs(query(scopedCollection(db, 'branches', biz.id), limit(100))).catch(() => null),
          getDocs(query(scopedCollection(db, 'auditLogs', biz.id), orderBy('createdAt', 'desc'), limit(300)))
            .catch(() => getDocs(query(scopedCollection(db, 'auditLogs', biz.id), limit(300))).catch(() => null)),
        ]);

      return {
        businessId: biz.id,
        businessName: biz.name || biz.id,
        industryLabel: resolveIndustryDefinition(biz.industryId).label,
        defaultVatRate: settings.defaultVatRate ?? 16,
        currency: settings.currency || 'KES',
        sales: salesSnap ? salesSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Sale, 'id'>) })) : [],
        products: productsSnap ? productsSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Product, 'id'>) })) : [],
        batches: batchesSnap ? batchesSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<InventoryBatch, 'id'>) })) : [],
        patients: patientsSnap ? patientsSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Patient, 'id'>) })) : [],
        expenses: expensesSnap ? expensesSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Expense, 'id'>) })) : [],
        branches: branchesSnap ? branchesSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Branch, 'id'>) })) : [],
        auditLogs: auditSnap ? auditSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLogEntry, 'id'>) })) : [],
      };
    })
  );

  // Include active bundle if somehow missing from businesses list.
  if (!bundles.some((b) => b.businessId === activeBundle.businessId)) {
    bundles.unshift(activeBundle);
  }

  return {
    settings,
    activeBusinessId: activeBundle.businessId,
    businesses: bundles,
  };
}

function toDateParts(ts: unknown): { sortKey: number; dateStr: string; timeStr: string } {
  let d: Date | null = null;
  if (ts instanceof Date) {
    d = ts;
  } else if (ts && typeof ts === 'object') {
    const obj = ts as { toDate?: () => Date; seconds?: number };
    if (typeof obj.toDate === 'function') {
      d = obj.toDate();
    } else if (typeof obj.seconds === 'number') {
      d = new Date(obj.seconds * 1000);
    }
  } else if (typeof ts === 'string' || typeof ts === 'number') {
    const parsed = new Date(ts);
    if (!Number.isNaN(parsed.getTime())) d = parsed;
  }
  if (!d || Number.isNaN(d.getTime())) {
    return { sortKey: 0, dateStr: '—', timeStr: '—' };
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return {
    sortKey: d.getTime(),
    dateStr: `${y}-${m}-${day}`,
    timeStr: `${hh}:${mm}`,
  };
}

function formatPaymentLabel(payments: Sale['payments']): string {
  const unique = Array.from(new Set((payments || []).map((p) => p.method)));
  if (unique.length === 0) return 'CASH';
  return unique
    .map((m) => {
      if (m === 'mpesa') return 'M-PESA';
      if (m === 'card') return 'CARD';
      if (m === 'insurance') return 'INSURANCE';
      if (m === 'credit') return 'CREDIT (POLE POLE)';
      return 'CASH';
    })
    .join(' + ');
}

export function buildDatasetRows(
  key: SyncDatasetKey,
  ctx: PosExportContext
): Array<Array<string | number | boolean>> {
  const allBundles = ctx.businesses;
  const currency = ctx.settings.currency || 'KES';

  if (key === 'summary') {
    let totalActiveSales = 0;
    let totalRevenue = 0;
    let totalExpenses = 0;
    let totalBranches = 0;
    const payTotals = { cash: 0, mpesa: 0, card: 0, insurance: 0, credit: 0 };

    const dailyMap = new Map<
      string,
      { receipts: number; revenue: number; expenses: number }
    >();
    const bizBreakdown: Array<Array<string | number>> = [];

    for (const b of allBundles) {
      const activeSales = b.sales.filter((s) => s.status !== 'refunded');
      const rev = activeSales.reduce((sum, s) => sum + (s.grandTotal || 0), 0);
      const exp = b.expenses.reduce((sum, e) => sum + (e.amount || 0), 0);
      const branchCount = Math.max(1, b.branches.length);

      totalActiveSales += activeSales.length;
      totalRevenue += rev;
      totalExpenses += exp;
      totalBranches += branchCount;

      for (const s of activeSales) {
        const { dateStr } = toDateParts(s.createdAt);
        if (dateStr !== '—') {
          const entry = dailyMap.get(dateStr) || { receipts: 0, revenue: 0, expenses: 0 };
          entry.receipts += 1;
          entry.revenue += s.grandTotal || 0;
          dailyMap.set(dateStr, entry);
        }
        for (const p of s.payments || []) {
          if (p.method === 'cash') payTotals.cash += p.amount || 0;
          else if (p.method === 'mpesa') payTotals.mpesa += p.amount || 0;
          else if (p.method === 'card') payTotals.card += p.amount || 0;
          else if (p.method === 'insurance') payTotals.insurance += p.amount || 0;
          else if (p.method === 'credit') payTotals.credit += p.amount || 0;
        }
      }

      for (const e of b.expenses) {
        const dateKey =
          e.dateStr && /^\d{4}-\d{2}-\d{2}$/.test(e.dateStr)
            ? e.dateStr
            : toDateParts(e.createdAt).dateStr;
        if (dateKey !== '—') {
          const entry = dailyMap.get(dateKey) || { receipts: 0, revenue: 0, expenses: 0 };
          entry.expenses += e.amount || 0;
          dailyMap.set(dateKey, entry);
        }
      }

      const net = rev - exp;
      const margin = rev > 0 ? Number(((net / rev) * 100).toFixed(1)) : 0;
      bizBreakdown.push([
        b.businessName.toUpperCase(),
        branchCount,
        activeSales.length,
        Number(rev.toFixed(2)),
        Number(exp.toFixed(2)),
        Number(net.toFixed(2)),
        `${margin}%`,
      ]);
    }

    const netProfit = totalRevenue - totalExpenses;
    const netMarginPct =
      totalRevenue > 0 ? Number(((netProfit / totalRevenue) * 100).toFixed(1)) : 0;
    const nowParts = toDateParts(new Date());

    const dailyRows = Array.from(dailyMap.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .slice(0, 60)
      .map(([dateStr, d]) => {
        const net = d.revenue - d.expenses;
        const margin = d.revenue > 0 ? Number(((net / d.revenue) * 100).toFixed(1)) : 0;
        return [
          dateStr,
          d.receipts,
          Number(d.revenue.toFixed(2)),
          Number(d.expenses.toFixed(2)),
          Number(net.toFixed(2)),
          `${margin}%`,
        ];
      });

    bizBreakdown.sort((a, b) => Number(b[3]) - Number(a[3]));

    return [
      ['EXECUTIVE SUMMARY', `AMOUNT (${currency})`, 'NOTES', '', '', '', ''],
      ['TOTAL REVENUE', Number(totalRevenue.toFixed(2)), `${totalActiveSales} completed receipts`],
      ['TOTAL EXPENSES', Number(totalExpenses.toFixed(2)), 'Across all recorded branches'],
      ['NET CASHFLOW', Number(netProfit.toFixed(2)), `${netMarginPct}% net margin`],
      ['CASH COLLECTED', Number(payTotals.cash.toFixed(2)), ''],
      ['M-PESA COLLECTED', Number(payTotals.mpesa.toFixed(2)), ''],
      ['CARD COLLECTED', Number(payTotals.card.toFixed(2)), ''],
      ['INSURANCE', Number(payTotals.insurance.toFixed(2)), ''],
      ['CREDIT (LIPA POLE POLE)', Number(payTotals.credit.toFixed(2)), ''],
      ['BUSINESSES / BRANCHES', `${allBundles.length} / ${totalBranches}`, `Updated ${nowParts.dateStr} ${nowParts.timeStr}`],
      [],
      ['DAILY PERFORMANCE (NEWEST FIRST)', '', '', '', '', ''],
      ['DATE', 'RECEIPTS', `REVENUE (${currency})`, `EXPENSES (${currency})`, `NET (${currency})`, 'NET MARGIN'],
      ...dailyRows,
      [],
      ['BUSINESS PERFORMANCE', '', '', '', '', '', ''],
      ['BUSINESS', 'BRANCHES', 'RECEIPTS', `REVENUE (${currency})`, `EXPENSES (${currency})`, `NET (${currency})`, 'MARGIN'],
      ...bizBreakdown,
    ].map((row) => row.map(sanitizeSheetCell));
  }

  if (key === 'product_profits') {
    const header = [
      'ITEM NAME',
      'LAST SOLD DATE',
      'CATEGORY',
      'BUSINESS',
      'UNITS SOLD',
      `REVENUE (${currency})`,
      `COGS (${currency})`,
      `PROFIT (${currency})`,
      'MARGIN %',
      'STOCK LEFT',
      'STOCK STATUS',
    ];
    const rows: Array<{ itemName: string; lastDate: string; row: Array<string | number | boolean> }> = [];

    for (const b of allBundles) {
      const prodById = new Map(b.products.map((p) => [p.id, p]));
      const batchCostMap = new Map(b.batches.map((bt) => [bt.id, Number(bt.costPrice || 0)]));
      const aggMap = new Map<
        string,
        {
          itemName: string;
          category: string;
          units: number;
          revenue: number;
          cogs: number;
          lastDate: string;
          lastSort: number;
          productId: string;
        }
      >();

      for (const p of b.products) {
        if (!p.active) continue;
        aggMap.set(p.id, {
          itemName: p.brandName,
          category: p.category || 'General',
          units: 0,
          revenue: 0,
          cogs: 0,
          lastDate: '—',
          lastSort: 0,
          productId: p.id,
        });
      }

      for (const s of b.sales) {
        if (s.status === 'refunded') continue;
        const dt = toDateParts(s.createdAt);
        for (const item of s.items || []) {
          const id = item.productId || item.name;
          const prod = prodById.get(item.productId);
          const cur = aggMap.get(id) || {
            itemName: prod?.brandName || item.name,
            category: prod?.category || 'General',
            units: 0,
            revenue: 0,
            cogs: 0,
            lastDate: '—',
            lastSort: 0,
            productId: item.productId,
          };
          const unitCost =
            Number(item.costPrice || 0) > 0
              ? Number(item.costPrice)
              : Number(batchCostMap.get(item.batchId) || 0);
          cur.units += Number(item.qty || 0);
          cur.revenue += Number(item.lineTotal || (item.unitPrice || 0) * (item.qty || 0));
          cur.cogs += unitCost * Number(item.qty || 0);
          if (dt.sortKey >= cur.lastSort && dt.dateStr !== '—') {
            cur.lastSort = dt.sortKey;
            cur.lastDate = dt.dateStr;
          }
          aggMap.set(id, cur);
        }
      }

      for (const entry of aggMap.values()) {
        const prod = prodById.get(entry.productId);
        const profit = entry.revenue - entry.cogs;
        const marginPct = entry.revenue > 0 ? Number(((profit / entry.revenue) * 100).toFixed(1)) : 0;
        const stockLeft = prod
          ? getFefoBatches(prod.id, b.batches).reduce((sum, bt) => sum + (bt.qtyRemaining || 0), 0)
          : 0;
        const reorderAt = prod?.reorderLevel ?? 0;
        const status = !prod
          ? 'ARCHIVED / DELETED'
          : stockLeft <= 0
          ? 'OUT OF STOCK'
          : stockLeft <= reorderAt
          ? 'LOW STOCK'
          : 'IN STOCK';
        rows.push({
          itemName: entry.itemName,
          lastDate: entry.lastDate,
          row: [
            entry.itemName,
            entry.lastDate,
            entry.category,
            b.businessName,
            entry.units,
            Number(entry.revenue.toFixed(2)),
            Number(entry.cogs.toFixed(2)),
            Number(profit.toFixed(2)),
            `${marginPct}%`,
            stockLeft,
            status,
          ],
        });
      }
    }

    // Default sort: Item Name A-Z, then newest sold date (Filter dropdown allows 1-click re-sort by Date or Profit)
    rows.sort(
      (a, b) =>
        a.itemName.localeCompare(b.itemName) ||
        b.lastDate.localeCompare(a.lastDate)
    );
    return [header, ...rows.map((x) => x.row)].map((row) => row.map(sanitizeSheetCell));
  }

  if (key === 'item_sales') {
    const header = [
      'ITEM NAME',
      'DATE',
      'TIME',
      'CATEGORY',
      'BUSINESS',
      'BRANCH',
      'RECEIPT #',
      'QTY',
      `UNIT PRICE (${currency})`,
      `REVENUE (${currency})`,
      `COGS (${currency})`,
      `PROFIT (${currency})`,
      'MARGIN %',
      'STAFF',
      'PAYMENT',
    ];
    const items: Array<{
      itemName: string;
      sortKey: number;
      row: Array<string | number | boolean>;
    }> = [];

    for (const b of allBundles) {
      const prodById = new Map(b.products.map((p) => [p.id, p]));
      const batchCostMap = new Map(b.batches.map((bt) => [bt.id, Number(bt.costPrice || 0)]));
      for (const s of b.sales) {
        if (s.status === 'refunded') continue;
        const dt = toDateParts(s.createdAt);
        const payment = formatPaymentLabel(s.payments);
        for (const item of s.items || []) {
          const prod = prodById.get(item.productId);
          const itemName = prod?.brandName || item.name;
          const qty = Number(item.qty || 0);
          const unitPrice = Number(item.unitPrice || 0);
          const revenue = Number(item.lineTotal || unitPrice * qty);
          const unitCost =
            Number(item.costPrice || 0) > 0
              ? Number(item.costPrice)
              : Number(batchCostMap.get(item.batchId) || 0);
          const cogs = unitCost * qty;
          const profit = revenue - cogs;
          const marginPct = revenue > 0 ? Number(((profit / revenue) * 100).toFixed(1)) : 0;
          items.push({
            itemName,
            sortKey: dt.sortKey,
            row: [
              itemName,
              dt.dateStr,
              dt.timeStr,
              prod?.category || 'General',
              b.businessName,
              s.branchName || 'Main Branch',
              s.receiptNumber,
              qty,
              Number(unitPrice.toFixed(2)),
              Number(revenue.toFixed(2)),
              Number(cogs.toFixed(2)),
              Number(profit.toFixed(2)),
              `${marginPct}%`,
              s.cashierName || '—',
              payment,
            ],
          });
        }
      }
    }

    // Default sort: Item Name A-Z, then newest date first (Filter dropdown allows sorting by Date or Profit)
    items.sort((a, b) => a.itemName.localeCompare(b.itemName) || b.sortKey - a.sortKey);
    return [header, ...items.map((x) => x.row)].map((row) => row.map(sanitizeSheetCell));
  }

  if (key === 'activity') {
    const header = [
      'DATE',
      'TIME',
      'BUSINESS',
      'BRANCH',
      'STAFF MEMBER',
      'ROLE',
      'ACTION',
      'DETAILS',
    ];
    const items: Array<{ sortKey: number; row: Array<string | number | boolean> }> = [];
    for (const b of allBundles) {
      const branchMap = new Map(b.branches.map((br) => [br.id, br.name]));
      for (const log of b.auditLogs) {
        const dt = toDateParts(log.createdAt);
        const branchName = log.branchId ? branchMap.get(log.branchId) || log.branchId : 'Main Branch';
        items.push({
          sortKey: dt.sortKey,
          row: [
            dt.dateStr,
            dt.timeStr,
            b.businessName,
            branchName,
            log.actorName || '—',
            (log.actorRole || '').toUpperCase(),
            (log.action || '').replace(/_/g, ' ').toUpperCase(),
            log.summary || '',
          ],
        });
      }
    }
    items.sort((a, b) => b.sortKey - a.sortKey);
    return [header, ...items.map((x) => x.row)].map((row) => row.map(sanitizeSheetCell));
  }

  if (key === 'branches') {
    const header = [
      'BUSINESS',
      'BRANCH',
      'CODE',
      'STATUS',
      'RECEIPTS',
      `REVENUE (${currency})`,
      `EXPENSES (${currency})`,
      `NET (${currency})`,
    ];
    const rows: Array<Array<string | number | boolean>> = [];
    for (const b of allBundles) {
      const activeSales = b.sales.filter((s) => s.status !== 'refunded');
      const revByBranch = new Map<string, { receipts: number; revenue: number }>();
      const expByBranch = new Map<string, number>();

      for (const s of activeSales) {
        const keyId = s.branchId || 'main';
        const cur = revByBranch.get(keyId) || { receipts: 0, revenue: 0 };
        cur.receipts += 1;
        cur.revenue += s.grandTotal || 0;
        revByBranch.set(keyId, cur);
      }
      for (const e of b.expenses) {
        const keyId = e.branchId || 'main';
        expByBranch.set(keyId, (expByBranch.get(keyId) || 0) + (e.amount || 0));
      }

      if (b.branches.length === 0) {
        const mainRev = activeSales.reduce((s, x) => s + (x.grandTotal || 0), 0);
        const mainExp = b.expenses.reduce((s, x) => s + (x.amount || 0), 0);
        rows.push([
          b.businessName,
          'Main Branch',
          'MAIN',
          'ACTIVE',
          activeSales.length,
          Number(mainRev.toFixed(2)),
          Number(mainExp.toFixed(2)),
          Number((mainRev - mainExp).toFixed(2)),
        ]);
      } else {
        const sortedBranches = [...b.branches].sort((a, c) =>
          a.isMainBranch === c.isMainBranch
            ? a.name.localeCompare(c.name)
            : a.isMainBranch
            ? -1
            : 1
        );
        for (const br of sortedBranches) {
          const stat = revByBranch.get(br.id) || { receipts: 0, revenue: 0 };
          const exp = expByBranch.get(br.id) || 0;
          rows.push([
            b.businessName,
            br.name,
            (br.code || '').toUpperCase(),
            br.active ? 'ACTIVE' : 'INACTIVE',
            stat.receipts,
            Number(stat.revenue.toFixed(2)),
            Number(exp.toFixed(2)),
            Number((stat.revenue - exp).toFixed(2)),
          ]);
        }
      }
    }
    return [header, ...rows].map((row) => row.map(sanitizeSheetCell));
  }

  if (key === 'sales') {
    const header = [
      'DATE',
      'TIME',
      'RECEIPT #',
      'ITEMS SOLD',
      'BUSINESS',
      'BRANCH',
      'STAFF',
      'CUSTOMER',
      'PAYMENT',
      `DISCOUNT (${currency})`,
      `TOTAL (${currency})`,
      'STATUS',
    ];
    const items: Array<{ sortKey: number; row: Array<string | number | boolean> }> = [];
    for (const b of allBundles) {
      for (const s of b.sales) {
        const dt = toDateParts(s.createdAt);
        const itemSummary = (s.items || [])
          .map((it) => `${it.name} x${it.qty}`)
          .join(', ');
        items.push({
          sortKey: dt.sortKey,
          row: [
            dt.dateStr,
            dt.timeStr,
            s.receiptNumber,
            itemSummary || '—',
            b.businessName,
            s.branchName || 'Main Branch',
            s.cashierName || '—',
            s.patientName || 'Walk-in',
            formatPaymentLabel(s.payments),
            Number((s.discountTotal || 0).toFixed(2)),
            Number((s.grandTotal || 0).toFixed(2)),
            s.status === 'refunded'
              ? 'REFUNDED'
              : s.status === 'partially_returned'
              ? 'PARTIAL RETURN'
              : 'PAID',
          ],
        });
      }
    }
    items.sort((a, b) => b.sortKey - a.sortKey);
    return [header, ...items.map((x) => x.row)].map((row) => row.map(sanitizeSheetCell));
  }

  if (key === 'inventory') {
    const header = [
      'ITEM NAME',
      'LAST SOLD DATE',
      'BUSINESS',
      'CATEGORY',
      'AVAILABLE QTY',
      'REORDER AT',
      'STOCK STATUS',
      `PRICE (${currency})`,
      `STOCK VALUE (${currency})`,
    ];
    const rows: Array<{ urgency: number; name: string; row: Array<string | number | boolean> }> = [];
    for (const b of allBundles) {
      const lastSoldByProd = new Map<string, { sortKey: number; dateStr: string }>();
      for (const s of b.sales) {
        if (s.status === 'refunded') continue;
        const dt = toDateParts(s.createdAt);
        if (dt.dateStr === '—') continue;
        for (const it of s.items || []) {
          const prev = lastSoldByProd.get(it.productId);
          if (!prev || dt.sortKey > prev.sortKey) {
            lastSoldByProd.set(it.productId, { sortKey: dt.sortKey, dateStr: dt.dateStr });
          }
        }
      }
      for (const p of b.products) {
        if (!p.active) continue;
        const sellable = getFefoBatches(p.id, b.batches).reduce(
          (sum, bt) => sum + (bt.qtyRemaining || 0),
          0
        );
        const price = Number((p.defaultSellingPrice || 0).toFixed(2));
        const stockValue = Number((sellable * price).toFixed(2));
        const isOut = sellable <= 0;
        const isLow = sellable > 0 && sellable <= p.reorderLevel;
        rows.push({
          urgency: isOut ? 0 : isLow ? 1 : 2,
          name: p.brandName,
          row: [
            p.brandName,
            lastSoldByProd.get(p.id)?.dateStr || '—',
            b.businessName,
            p.category,
            sellable,
            p.reorderLevel,
            isOut ? 'OUT OF STOCK' : isLow ? 'LOW STOCK — REORDER' : 'IN STOCK',
            price,
            stockValue,
          ],
        });
      }
    }
    rows.sort((a, b) => a.name.localeCompare(b.name) || a.urgency - b.urgency);
    return [header, ...rows.map((x) => x.row)].map((row) => row.map(sanitizeSheetCell));
  }

  if (key === 'customers') {
    const header = [
      'BUSINESS',
      'CUSTOMER',
      'PHONE',
      'TIER',
      'POINTS',
      `LIFETIME SPEND (${currency})`,
    ];
    const rows: Array<{ spend: number; row: Array<string | number | boolean> }> = [];
    for (const b of allBundles) {
      for (const pat of b.patients) {
        const spend = Number((pat.lifetimeSpend || 0).toFixed(2));
        rows.push({
          spend,
          row: [
            b.businessName,
            pat.fullName,
            pat.phone,
            (pat.loyaltyTier || 'Bronze').toUpperCase(),
            pat.loyaltyPoints || 0,
            spend,
          ],
        });
      }
    }
    rows.sort((a, b) => b.spend - a.spend);
    return [header, ...rows.map((x) => x.row)].map((row) => row.map(sanitizeSheetCell));
  }

  // expenses (newest date first)
  const header = [
    'DATE',
    'BUSINESS',
    'BRANCH',
    'CATEGORY',
    'EXPENSE',
    'PAYMENT',
    `AMOUNT (${currency})`,
    'RECORDED BY',
  ];
  const items: Array<{ dateKey: string; sortKey: number; row: Array<string | number | boolean> }> = [];
  for (const b of allBundles) {
    for (const exp of b.expenses) {
      const dt = toDateParts(exp.createdAt);
      const dateStr =
        exp.dateStr && /^\d{4}-\d{2}-\d{2}$/.test(exp.dateStr) ? exp.dateStr : dt.dateStr;
      items.push({
        dateKey: dateStr,
        sortKey: dt.sortKey,
        row: [
          dateStr,
          b.businessName,
          exp.branchName || 'Main Branch',
          (exp.category || 'other').toUpperCase(),
          exp.title,
          (exp.paymentMethod || 'cash').toUpperCase(),
          Number((exp.amount || 0).toFixed(2)),
          exp.recordedByName || '—',
        ],
      });
    }
  }
  items.sort((a, b) => b.dateKey.localeCompare(a.dateKey) || b.sortKey - a.sortKey);
  return [header, ...items.map((x) => x.row)].map((row) => row.map(sanitizeSheetCell));
}

export function computeExportFingerprint(
  selectedKeys: SyncDatasetKey[],
  ctx: PosExportContext
): string {
  const parts: string[] = [
    selectedKeys.slice().sort().join(','),
    String(ctx.businesses.length),
  ];
  for (const b of ctx.businesses) {
    const rev = b.sales.reduce((s, x) => s + (x.status === 'refunded' ? 0 : x.grandTotal || 0), 0);
    const exp = b.expenses.reduce((s, x) => s + (x.amount || 0), 0);
    const qty = b.batches.reduce((s, x) => s + (x.qtyRemaining || 0), 0);
    const latestAudit = b.auditLogs[0]?.id || '';
    const latestSale = b.sales[0]?.id || '';
    const latestExp = b.expenses[0]?.id || '';
    parts.push(
      `${b.businessId}|${b.businessName}|${b.sales.length}:${rev.toFixed(2)}:${latestSale}|` +
        `${b.products.length}:${qty}|${b.patients.length}|${b.expenses.length}:${exp.toFixed(2)}:${latestExp}|` +
        `${b.branches.length}:${b.branches.map((br) => `${br.id}${br.active ? 1 : 0}`).join('')}|` +
        `${b.auditLogs.length}:${latestAudit}`
    );
  }
  return parts.join('#');
}

async function applyExecutiveSheetFormatting(
  spreadsheetId: string,
  meta: SpreadsheetMetadata,
  datasets: SyncDatasetDefinition[],
  valuesList: Array<Array<Array<string | number | boolean>>>,
  accessToken: string
): Promise<void> {
  const sheetIdByTitle = new Map(meta.sheets.map((s) => [s.title, s.sheetId]));
  const requests: Array<Record<string, unknown>> = [];

  const navyBg = { red: 0.06, green: 0.16, blue: 0.26 };
  const whiteText = { red: 1, green: 1, blue: 1 };
  const sectionBg = { red: 0.91, green: 0.95, blue: 0.99 };
  const navyText = { red: 0.06, green: 0.16, blue: 0.26 };

  datasets.forEach((ds, idx) => {
    const sheetId = sheetIdByTitle.get(ds.tabTitle);
    if (sheetId === undefined) return;
    const rows = valuesList[idx] || [];
    const colCount = Math.max(1, rows.reduce((max, r) => Math.max(max, r.length), 0));

    // Freeze row 1 so capitalized bold headers stay visible while scrolling
    requests.push({
      updateSheetProperties: {
        properties: {
          sheetId,
          gridProperties: { frozenRowCount: 1 },
        },
        fields: 'gridProperties.frozenRowCount',
      },
    });

    // Style Row 1 (Primary Header): Deep navy fill, crisp white BOLD text
    requests.push({
      repeatCell: {
        range: {
          sheetId,
          startRowIndex: 0,
          endRowIndex: 1,
          startColumnIndex: 0,
          endColumnIndex: colCount,
        },
        cell: {
          userEnteredFormat: {
            backgroundColor: navyBg,
            textFormat: {
              foregroundColor: whiteText,
              bold: true,
              fontSize: 10,
            },
            verticalAlignment: 'MIDDLE',
            padding: { top: 6, bottom: 6, left: 8, right: 8 },
          },
        },
        fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment,padding)',
      },
    });

    // Add comfortable header row height
    requests.push({
      updateDimensionProperties: {
        range: { sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 },
        properties: { pixelSize: 34 },
        fields: 'pixelSize',
      },
    });

    // In POS Summary, bold and tint section header rows
    if (ds.key === 'summary') {
      const sectionLabels = new Set([
        'DAILY PERFORMANCE (NEWEST FIRST)',
        'BUSINESS PERFORMANCE',
        'DATE',
        'BUSINESS',
        'NET CASHFLOW',
      ]);
      rows.forEach((r, rIdx) => {
        const first = String(r[0] || '');
        if (rIdx > 0 && sectionLabels.has(first)) {
          const isTableHead = first === 'DATE' || first === 'BUSINESS';
          requests.push({
            repeatCell: {
              range: {
                sheetId,
                startRowIndex: rIdx,
                endRowIndex: rIdx + 1,
                startColumnIndex: 0,
                endColumnIndex: Math.max(colCount, r.length),
              },
              cell: {
                userEnteredFormat: {
                  backgroundColor: isTableHead ? navyBg : sectionBg,
                  textFormat: {
                    foregroundColor: isTableHead ? whiteText : navyText,
                    bold: true,
                    fontSize: 10,
                  },
                  verticalAlignment: 'MIDDLE',
                },
              },
              fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment)',
            },
          });
        }
      });
      // Format amount column (col B) as clean numbers
      requests.push({
        repeatCell: {
          range: {
            sheetId,
            startRowIndex: 1,
            endRowIndex: Math.max(2, rows.length),
            startColumnIndex: 1,
            endColumnIndex: 6,
          },
          cell: {
            userEnteredFormat: {
              numberFormat: { type: 'NUMBER', pattern: '#,##0.00' },
            },
          },
          fields: 'userEnteredFormat.numberFormat',
        },
      });
    } else {
      // Turn on Google Sheets Basic Filter for instant sorting/filtering by owners
      requests.push({
        setBasicFilter: {
          filter: {
            range: {
              sheetId,
              startRowIndex: 0,
              endRowIndex: Math.max(1, rows.length),
              startColumnIndex: 0,
              endColumnIndex: colCount,
            },
          },
        },
      });

      // Format numeric currency columns cleanly (headers include currency code in parens)
      const headerRow = rows[0] || [];
      headerRow.forEach((h, cIdx) => {
        const label = String(h || '');
        if (label.includes('(') && label.includes(')')) {
          requests.push({
            repeatCell: {
              range: {
                sheetId,
                startRowIndex: 1,
                endRowIndex: Math.max(2, rows.length),
                startColumnIndex: cIdx,
                endColumnIndex: cIdx + 1,
              },
              cell: {
                userEnteredFormat: {
                  numberFormat: { type: 'NUMBER', pattern: '#,##0.00' },
                  horizontalAlignment: 'RIGHT',
                },
              },
              fields: 'userEnteredFormat(numberFormat,horizontalAlignment)',
            },
          });
        }
      });
    }

    // Auto-resize columns to fit headers and data cleanly
    requests.push({
      autoResizeDimensions: {
        dimensions: {
          sheetId,
          dimension: 'COLUMNS',
          startIndex: 0,
          endIndex: colCount,
        },
      },
    });
  });

  if (requests.length === 0) return;

  await sheetsFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({ requests }),
    }
  );
}

export async function syncPosDataToSpreadsheet(
  spreadsheetId: string,
  selectedKeys: SyncDatasetKey[],
  ctx: PosExportContext,
  accessToken: string
): Promise<{ updatedTabs: Array<{ tabTitle: string; rowCount: number }>; meta: SpreadsheetMetadata }> {
  const datasets = SYNC_DATASETS.filter((ds) => selectedKeys.includes(ds.key));
  const meta = await ensureSheetTabsExist(
    spreadsheetId,
    datasets.map((d) => d.tabTitle),
    accessToken
  );

  // Clear selected tabs so deleted/updated rows stay accurate on every sync.
  const clearRanges = datasets.map((d) => `${escapeSheetTitleForRange(d.tabTitle)}!A1:Z10000`);
  await sheetsFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values:batchClear`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({ ranges: clearRanges }),
    }
  );

  const builtValues = datasets.map((ds) => buildDatasetRows(ds.key, ctx));
  const dataPayload = datasets.map((ds, idx) => ({
    range: `${escapeSheetTitleForRange(ds.tabTitle)}!A1`,
    majorDimension: 'ROWS',
    values: builtValues[idx],
  }));

  await sheetsFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: dataPayload,
      }),
    }
  );

  // Apply executive-friendly styling (capitalized bold headers, frozen header row, auto-fit columns).
  // Non-fatal if user linked a sheet with protected formatting rules.
  try {
    await applyExecutiveSheetFormatting(spreadsheetId, meta, datasets, builtValues, accessToken);
  } catch {
    // Keep synced values even if optional styling call is restricted.
  }

  return {
    meta,
    updatedTabs: datasets.map((ds, idx) => ({
      tabTitle: ds.tabTitle,
      rowCount: Math.max(0, builtValues[idx].length - 1),
    })),
  };
}
