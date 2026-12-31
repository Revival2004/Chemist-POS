import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  Bell,
  BookmarkPlus,
  Building2,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  CreditCard,
  Database,
  Globe,
  HeartPulse,
  HelpCircle,
  Home,
  LogOut,
  Menu,
  Moon,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  ShoppingCart,
  Sparkles,
  Sun,
  Truck,
  Wallet,
  X,
} from 'lucide-react';
import {
  AuthGate,
  PENDING_BIZ_SIGNUP_KEY,
  PENDING_SIGNUP_MODE_KEY,
  type PendingBusinessSignupPayload,
} from './components/AuthGate';
import { AiSystemGuideDrawer } from './components/AiSystemGuideDrawer';
import { BrandLogo } from './components/BrandLogo';
import { BusinessSwitcherModal } from './components/BusinessSwitcherModal';
import { ColorThemePicker } from './components/ColorThemePicker';
import {
  COLOR_THEME_STORAGE_KEY,
  type ColorThemeId,
  getColorThemeOption,
  isValidColorThemeId,
  resolveActiveThemeKey,
} from './lib/colorThemes';
import { ErrorBoundary } from './components/ErrorBoundary';
import { GlobalStockSearchModal } from './components/GlobalStockSearchModal';
import { ProductImage, ProductIndustryProvider } from './components/ProductMedia';
import { PrintModal } from './components/PrintModal';
import { ProductQuickActionModal } from './components/ProductQuickActionModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { useRealtimeSheetsSync } from './hooks/useRealtimeSheetsSync';
import { clearSheetsAccessToken } from './lib/googleSheets';
import {
  buildReportEmailPayload,
  canApplySaleDiscount,
  computeHighMarginProducts,
  computeShiftTotalsAfterRefund,
  daysUntilExpiry,
  formatKES,
  generateDocId,
  getExpiryTier,
  getFefoBatches,
  MAIN_BRANCH_ID,
  matchesBranchFilter,
  matchesMedicineQuery,
  parseTimestamp,
  resolveBranchId,
  sanitizeProductPhotoUrl,
  sanitizeString,
  toLocalDateKey,
  toLocalTimeHHMM,
} from './lib/clinical';
import {
  auth,
  BOOTSTRAP_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
  testConnection,
} from './lib/firebase';
import {
  applyQueuedOpsToState,
  enqueueOfflineOp,
  getActiveBootStaffSession,
  getOfflineQueue,
  getValidOfflineAuthCache,
  hydrateOfflineQueueFromIdb,
  hydrateOfflineSnapshotFromIdb,
  isNetworkOrOfflineError,
  loadOfflineSnapshot,
  markStaffLoggedOut,
  OfflineAppState,
  OfflineQueuedOp,
  QueuedSaleOp,
  QueuedShiftOpenOp,
  replaceOfflineQueue,
  saveActiveStaffCache,
  saveOfflineSnapshot,
} from './lib/offlineCache';
import { computeLoyaltyTier } from './lib/clinical';
import {
  fetchPlatformPricingApi,
  syncTenantSubscriptionApi,
  type TenantBillingSnapshot,
} from './lib/billingApi';
import {
  clearAllSessionProgress,
  getSessionScrollY,
  saveSessionScrollY,
  useSessionState,
} from './lib/sessionProgress';
import {
  computeDaysRemaining,
  computeSubscriptionStatus,
  CYCLE_LABELS,
  DEFAULT_PLATFORM_PRICING,
  type ExpiryReminderStage,
  getExpiryNotificationStage,
  getPlanCyclePriceKes,
  hasFeatureAccess,
  isLifetimeExpiry,
  isLifetimeOwnerEmail,
  LIFETIME_EXPIRY_DATE,
  normalizeBillingCycle,
  normalizePlanId,
  PLAN_CATALOG,
  SUPER_ADMIN_EMAIL,
} from './lib/subscriptionPolicy';
import { resolveIndustryDefinition, supportsWeightedAvgInventoryPricing } from './lib/industryRegistry';
import {
  resolveSaleDraftAgainstStore,
  type AiSaleDraft,
  type PendingAiCheckoutRequest,
} from './lib/aiSaleDraft';
import {
  getActiveTenantBusinessId,
  isRootLegacyBusiness,
  LEGACY_ROOT_BUSINESS_ID,
  scopedCollection,
  scopedDoc,
  setActiveTenantBusinessId,
} from './lib/tenantScope';
import { seedSamplePharmacyData } from './lib/seedData';
import {
  AuditLogEntry,
  BillingInvoice,
  BLUEPRINT_LIMITS,
  Branch,
  BranchTransfer,
  BusinessAccount,
  CartItem,
  DailyClosure,
  EtimsConfig,
  Expense,
  FontSizePreference,
  FontStylePreference,
  HeldCart,
  InventoryBatch,
  MpesaDarajaConfig,
  MpesaTransaction,
  NotificationRecord,
  Patient,
  PlatformPricingConfig,
  Prescription,
  PriceHistoryEntry,
  Product,
  PurchaseOrder,
  Sale,
  SaleEtimsRecord,
  Shift,
  StaffInvite,
  StaffMember,
  StockAdjustment,
  StoreSettings,
  SubscriptionPlan,
  Supplier,
  SupplierPayment,
} from './types/pharmacy';
import { AnalyticsView } from './views/AnalyticsView';
import { BillingView } from './views/BillingView';
import { DashboardQuickRoute, HomeDashboardView } from './views/HomeDashboardView';
import { InsightOnlineDashboardView } from './views/InsightOnlineDashboardView';
import { InsightOnlineStorefrontView } from './views/InsightOnlineStorefrontView';
import { InventoryNavigationIntent, InventoryView } from './views/InventoryView';
import { PatientsView } from './views/PatientsView';
import { PosTerminalView } from './views/PosTerminalView';
import { PrescriptionsView } from './views/PrescriptionsView';
import { RequestedItemsView } from './views/RequestedItemsView';
import { ShiftsAndSalesView } from './views/ShiftsAndSalesView';
import { StaffAndSettingsView } from './views/StaffAndSettingsView';
import { SuppliersView } from './views/SuppliersView';
import type { OnlineSubscription } from './types/insightOnline';

type NavSection =
  | 'home'
  | 'pos'
  | 'prescriptions'
  | 'patients'
  | 'inventory'
  | 'requested'
  | 'suppliers'
  | 'shifts'
  | 'analytics'
  | 'insight_online'
  | 'billing'
  | 'settings';

const DEFAULT_SETTINGS: StoreSettings = {
  pharmacyName: 'Insight Health',
  industryId: 'pharmacy',
  branchName: 'Main Branch',
  phone: '+254 700 000 000',
  address: 'Nairobi, Kenya',
  kraPin: '',
  ppbLicense: '',
  logoUrl: '',
  currency: 'KES',
  defaultVatRate: 16,
  mpesaPaybill: '',
  mpesaTill: '',
  receiptFooter: 'Thank you for choosing Insight POS.',
  lowStockDefaultThreshold: 20,
  expiryAlertDays: 90,
  dailyRevenueGoal: 50000,
  autoEmailReportsEnabled: false,
  autoReportEmail: '',
  autoReportCadence: 'on_eod_close',
  autoReportTime: '20:00',
  businessDayEndTime: '23:59',
  autoPrintMpesaReceipt: true,
  lastAutoReportDate: '',
};

interface RawBootSnapshotState extends OfflineAppState {
  branches: Branch[];
  subscription: SubscriptionPlan | null;
  billingSnapshot: TenantBillingSnapshot | null;
}

function createInitialBootBundle(): {
  activeBusinessId: string;
  cachedStaff: StaffMember | null;
  hasSnapshot: boolean;
  baseRaw: RawBootSnapshotState;
} {
  const activeBusinessId = getActiveTenantBusinessId();
  const cachedStaff = getActiveBootStaffSession();
  const snapshot = cachedStaff ? loadOfflineSnapshot(activeBusinessId) : null;
  return {
    activeBusinessId,
    cachedStaff,
    hasSnapshot: Boolean(cachedStaff && snapshot),
    baseRaw: {
      settings: snapshot?.settings || DEFAULT_SETTINGS,
      products: snapshot?.products || [],
      batches: snapshot?.batches || [],
      patients: snapshot?.patients || [],
      prescriptions: snapshot?.prescriptions || [],
      sales: snapshot?.sales || [],
      shifts: snapshot?.shifts || [],
      expenses: snapshot?.expenses || [],
      dailyClosures: snapshot?.dailyClosures || [],
      suppliers: snapshot?.suppliers || [],
      purchaseOrders: snapshot?.purchaseOrders || [],
      supplierPayments: snapshot?.supplierPayments || [],
      adjustments: snapshot?.adjustments || [],
      branches: snapshot?.branches || [],
      subscription: snapshot?.subscription ?? null,
      billingSnapshot: snapshot?.billingSnapshot ?? null,
    },
  };
}

function ChemistPosApp() {
  const [bootBundle] = useState(() => createInitialBootBundle());
  const [activeBusinessId, setActiveBusinessId] = useState<string>(() => bootBundle.activeBusinessId);
  const [businessesDocs, setBusinessesDocs] = useState<BusinessAccount[]>([]);
  const [businessSwitcherOpen, setBusinessSwitcherOpen] = useState(false);
  const [pricingConfig, setPricingConfig] = useState<PlatformPricingConfig>(DEFAULT_PLATFORM_PRICING);
  const pricingConfigRef = useRef<PlatformPricingConfig>(DEFAULT_PLATFORM_PRICING);
  useEffect(() => {
    pricingConfigRef.current = pricingConfig;
  }, [pricingConfig]);
  const [signedOutExplicitly, setSignedOutExplicitly] = useState(false);
  const signedOutExplicitlyRef = useRef(false);

  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [staffProfile, setStaffProfile] = useState<StaffMember | null>(null);
  const [offlineStaffProfile, setOfflineStaffProfile] = useSessionState<StaffMember | null>(
    'app_offline_staff',
    () => bootBundle.cachedStaff
  );
  const [authChecked, setAuthChecked] = useState(false);
  const [authLoading, setAuthLoading] = useState(() => !bootBundle.cachedStaff);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const [onboardingSubmitting, setOnboardingSubmitting] = useState(false);
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [offlineWarning, setOfflineWarning] = useState<string | null>(null);
  const [offlineQueue, setOfflineQueue] = useState<OfflineQueuedOp[]>(() =>
    getOfflineQueue(bootBundle.activeBusinessId)
  );
  const [syncingQueue, setSyncingQueue] = useState(false);

  const wasOfflineRef = useRef<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const syncingRef = useRef<boolean>(false);
  const hydratedBusinessRef = useRef<string>(bootBundle.activeBusinessId);
  const subscriptionSyncedKeyRef = useRef<string>('');
  const lastExpiryNotifKeyRef = useRef<string>('');
  const initialLowStockNotifiedRef = useRef<boolean>(false);
  const autoReportSendingRef = useRef<boolean>(false);
  const scrollRestoredRef = useRef<boolean>(false);

  // Dark Mode State (persisted)
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('bluecross_dark_mode') === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    try {
      localStorage.setItem('bluecross_dark_mode', String(darkMode));
    } catch {
      // Ignore storage quota errors
    }
  }, [darkMode]);

  // User Display Font Size & Font Style Preferences (persisted per device/browser)
  const [fontSize, setFontSize] = useState<FontSizePreference>(() => {
    try {
      const saved = localStorage.getItem('bluecross_font_size');
      if (saved === 'compact' || saved === 'standard' || saved === 'large' || saved === 'xlarge') {
        return saved;
      }
    } catch {
      // Ignore storage quota errors
    }
    return 'standard';
  });

  const [fontStyle, setFontStyle] = useState<FontStylePreference>(() => {
    try {
      const saved = localStorage.getItem('bluecross_font_style');
      if (saved === 'clinical' || saved === 'modern' || saved === 'editorial' || saved === 'geometric') {
        return saved;
      }
    } catch {
      // Ignore storage quota errors
    }
    return 'clinical';
  });

  useEffect(() => {
    document.documentElement.dataset.fontSize = fontSize;
    try {
      localStorage.setItem('bluecross_font_size', fontSize);
    } catch {
      // Ignore storage quota errors
    }
  }, [fontSize]);

  useEffect(() => {
    document.documentElement.dataset.fontStyle = fontStyle;
    try {
      localStorage.setItem('bluecross_font_style', fontStyle);
    } catch {
      // Ignore storage quota errors
    }
  }, [fontStyle]);

  const [colorTheme, setColorTheme] = useState<ColorThemeId>(() => {
    try {
      const saved = localStorage.getItem(COLOR_THEME_STORAGE_KEY);
      if (isValidColorThemeId(saved)) return saved;
    } catch {
      // Ignore storage quota errors
    }
    return 'auto';
  });

  // Initial URL parameters (Paystack callback or Staff Invite onboarding)
  const [initialUrlParams] = useState(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      const urlInvite = (sp.get('invite') || '').trim().toUpperCase();
      const urlEmail = (sp.get('email') || '').trim().toLowerCase();
      const hasPaystackRef = Boolean(sp.get('reference') || sp.get('trxref'));
      if (urlInvite) {
        localStorage.setItem('bluecross_pending_invite', urlInvite);
      }
      const storedInvite = (localStorage.getItem('bluecross_pending_invite') || '').trim().toUpperCase();
      return {
        inviteCode: urlInvite || storedInvite,
        email: urlEmail,
        hasPaystackRef,
      };
    } catch {
      return { inviteCode: '', email: '', hasPaystackRef: false };
    }
  });

  // Navigation & UI state (persisted in sessionStorage across browser/PWA refresh)
  const [activeNav, setActiveNav] = useSessionState<NavSection>('app_active_nav', () =>
    initialUrlParams.hasPaystackRef ? 'billing' : 'home'
  );
  const [navHistory, setNavHistory] = useState<NavSection[]>([]);
  const prevNavRef = useRef<NavSection>(activeNav);
  const goingBackRef = useRef(false);
  useEffect(() => {
    const prev = prevNavRef.current;
    if (prev !== activeNav) {
      if (goingBackRef.current) {
        goingBackRef.current = false;
      } else {
        setNavHistory((hist) => {
          const trimmed = hist.filter((s) => s !== activeNav).slice(-14);
          if (trimmed[trimmed.length - 1] === prev) return trimmed;
          return [...trimmed, prev];
        });
      }
      prevNavRef.current = activeNav;
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    }
  }, [activeNav]);

  const handleGoBack = useCallback(() => {
    setNavHistory((hist) => {
      const nextHist = [...hist];
      const target = nextHist.pop() || 'home';
      goingBackRef.current = true;
      setActiveNav(target === activeNav ? 'home' : target);
      return nextHist;
    });
  }, [activeNav, setActiveNav]);
  const [sidebarCollapsed, setSidebarCollapsed] = useSessionState<boolean>('app_sidebar_collapsed', false);
  const [claimingInvite, setClaimingInvite] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [aiGuideOpen, setAiGuideOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useSessionState<boolean>('app_global_search_open', false);
  const [headerSearchQuery, setHeaderSearchQuery] = useState('');
  const [headerSearchFocused, setHeaderSearchFocused] = useState(false);
  const [branchDropdownOpen, setBranchDropdownOpen] = useState(false);
  const [branchSearchQuery, setBranchSearchQuery] = useState('');
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [lowStockBellOpen, setLowStockBellOpen] = useState(false);
  const [notifFilter, setNotifFilter] = useState<'all' | 'stock' | 'expiry' | 'payments' | 'suppliers' | 'shifts'>('all');
  const [dismissedAlertIds, setDismissedAlertIds] = useSessionState<string[]>('app_dismissed_alerts', []);
  const [inventoryIntent, setInventoryIntent] = useState<InventoryNavigationIntent | null>(null);
  const [pendingReorderDraft, setPendingReorderDraft] = useState<
    Array<{ productId: string; productName: string; qtyOrdered: number; unitCost: number; supplierId?: string }>
  >([]);
  const [patientAddNonce, setPatientAddNonce] = useState(0);
  const [inspectedProduct, setInspectedProduct] = useSessionState<Product | null>('app_inspected_product', null);
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' | 'info' } | null>(null);
  const [printSale, setPrintSale] = useSessionState<Sale | null>('app_print_sale', null);
  const [autoPrintSaleId, setAutoPrintSaleId] = useState<string | null>(null);
  const [openShiftModal, setOpenShiftModal] = useSessionState<boolean>('app_open_shift_modal', false);
  const [openingFloatInput, setOpeningFloatInput] = useSessionState<string>('app_opening_float_input', '0');
  const [openingShift, setOpeningShift] = useState(false);
  const [seeding, setSeeding] = useState(false);

  // Synced Base Collections (hydrated synchronously from cached snapshot on boot)
  const [rawSettings, setRawSettings] = useState<StoreSettings>(() => bootBundle.baseRaw.settings);
  const [branches, setBranches] = useState<Branch[]>(() => bootBundle.baseRaw.branches);
  const [branchTransfers, setBranchTransfers] = useState<BranchTransfer[]>([]);
  const [activeBranchId, setActiveBranchId] = useSessionState<string>('app_active_branch', MAIN_BRANCH_ID);
  const [rawProducts, setRawProducts] = useState<Product[]>(() => bootBundle.baseRaw.products);
  const [rawBatches, setRawBatches] = useState<InventoryBatch[]>(() => bootBundle.baseRaw.batches);
  const [rawPatients, setRawPatients] = useState<Patient[]>(() => bootBundle.baseRaw.patients);
  const [rawPrescriptions, setRawPrescriptions] = useState<Prescription[]>(
    () => bootBundle.baseRaw.prescriptions
  );
  const [rawSales, setRawSales] = useState<Sale[]>(() => bootBundle.baseRaw.sales);
  const [rawShifts, setRawShifts] = useState<Shift[]>(() => bootBundle.baseRaw.shifts);
  const [rawExpenses, setRawExpenses] = useState<Expense[]>(() => bootBundle.baseRaw.expenses);
  const [rawDailyClosures, setRawDailyClosures] = useState<DailyClosure[]>(
    () => bootBundle.baseRaw.dailyClosures
  );
  const [rawSuppliers, setRawSuppliers] = useState<Supplier[]>(() => bootBundle.baseRaw.suppliers);
  const [rawPurchaseOrders, setRawPurchaseOrders] = useState<PurchaseOrder[]>(
    () => bootBundle.baseRaw.purchaseOrders
  );
  const [rawSupplierPayments, setRawSupplierPayments] = useState<SupplierPayment[]>(
    () => bootBundle.baseRaw.supplierPayments
  );
  const [rawAdjustments, setRawAdjustments] = useState<StockAdjustment[]>(
    () => bootBundle.baseRaw.adjustments
  );
  const [priceHistory, setPriceHistory] = useState<PriceHistoryEntry[]>([]);
  const [mpesaTransactions, setMpesaTransactions] = useState<MpesaTransaction[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [staffList, setStaffList] = useState<StaffMember[]>([]);
  const [staffInvites, setStaffInvites] = useState<StaffInvite[]>([]);
  const [subscription, setSubscription] = useState<SubscriptionPlan | null>(
    () => bootBundle.baseRaw.subscription
  );
  const [billingSnapshot, setBillingSnapshot] = useState<TenantBillingSnapshot | null>(
    () => bootBundle.baseRaw.billingSnapshot
  );
  const [dismissedExpiryStage, setDismissedExpiryStage] = useSessionState<string | null>(
    'app_dismissed_expiry_stage',
    null
  );
  const [billingInvoices, setBillingInvoices] = useState<BillingInvoice[]>([]);
  const [mpesaConfig, setMpesaConfig] = useState<MpesaDarajaConfig | null>(null);
  const [etimsConfig, setEtimsConfig] = useState<EtimsConfig | null>(null);
  const [onlineSubscription, setOnlineSubscription] = useState<OnlineSubscription | null>(null);
  const [onlineStoreSlug, setOnlineStoreSlug] = useState<string>('');
  const [previewStoreSlug, setPreviewStoreSlug] = useState<string | null>(null);
  const [dataLoading, setDataLoading] = useState<boolean>(() => !bootBundle.hasSnapshot);

  // Merge pending offline queue deterministically over raw server/cached state
  const effectiveAppState = useMemo<OfflineAppState>(() => {
    const base: OfflineAppState = {
      settings: rawSettings,
      products: rawProducts,
      batches: rawBatches,
      patients: rawPatients,
      prescriptions: rawPrescriptions,
      sales: rawSales,
      shifts: rawShifts,
      expenses: rawExpenses,
      dailyClosures: rawDailyClosures,
      suppliers: rawSuppliers,
      purchaseOrders: rawPurchaseOrders,
      supplierPayments: rawSupplierPayments,
      adjustments: rawAdjustments,
    };
    return offlineQueue.length > 0 ? applyQueuedOpsToState(base, offlineQueue) : base;
  }, [
    rawSettings,
    rawProducts,
    rawBatches,
    rawPatients,
    rawPrescriptions,
    rawSales,
    rawShifts,
    rawExpenses,
    rawDailyClosures,
    rawSuppliers,
    rawPurchaseOrders,
    rawSupplierPayments,
    rawAdjustments,
    offlineQueue,
  ]);

  const {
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
  } = effectiveAppState;

  // Counter Cart State (lifted & session-persisted so Rx / Patient / QuickAction views & refreshes preserve cart)
  const [cart, setCart] = useSessionState<CartItem[]>('app_cart', []);
  const [pendingAiCheckout, setPendingAiCheckout] = useState<PendingAiCheckoutRequest | null>(null);
  const [selectedPatientId, setSelectedPatientId] = useSessionState<string>('app_selected_patient_id', '');
  const [linkedRxId, setLinkedRxId] = useSessionState<string>('app_linked_rx_id', '');
  const [heldCarts, setHeldCarts] = useSessionState<HeldCart[]>('app_held_carts', []);

  useEffect(() => {
    if (initialUrlParams.hasPaystackRef) {
      setActiveNav('billing');
    }
  }, [initialUrlParams.hasPaystackRef, setActiveNav]);

  const notify = useCallback((msg: string, tone: 'success' | 'error' | 'info' = 'info') => {
    setToast({ msg, tone });
    window.setTimeout(() => {
      setToast((curr) => (curr?.msg === msg ? null : curr));
    }, 3800);
  }, []);

  const updateConnectionStatus = useCallback(
    (offline: boolean, customMessage?: string) => {
      setIsOffline(offline);
      setOfflineWarning(
        offline
          ? customMessage || 'Firestore connection lost. Sales are queued locally for sync.'
          : null
      );
      if (!wasOfflineRef.current && offline) {
        notify(
          'Offline Mode: Firestore connection lost. Sales are being queued locally for sync.',
          'info'
        );
      } else if (wasOfflineRef.current && !offline) {
        notify('Back online — ready to sync with Firestore.', 'success');
      }
      wasOfflineRef.current = offline;
    },
    [notify]
  );

  // Keyboard shortcuts (Ctrl/Cmd+K Search, Shift+? Help, Ctrl/Cmd+Shift+1..9 Nav, Shift+O Open Shift, Escape)
  const navShortcutRef = useRef<{
    visibleIds: NavSection[];
    canOpenShift: boolean;
    hasActiveShift: boolean;
  }>({ visibleIds: [], canOpenShift: false, hasActiveShift: false });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const inInput = Boolean(
        target &&
          (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      );

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setGlobalSearchOpen((open) => !open);
      } else if (e.key === '?' && !inInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setHelpModalOpen((open) => !open);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey) {
        const digitMatch = /^Digit([1-9])$/.exec(e.code);
        if (digitMatch) {
          const idx = Number(digitMatch[1]) - 1;
          const targetNav = navShortcutRef.current.visibleIds[idx];
          if (targetNav) {
            e.preventDefault();
            setActiveNav(targetNav);
            setMobileMenuOpen(false);
          }
        }
      } else if (
        !inInput &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.shiftKey &&
        e.key.toLowerCase() === 'o' &&
        navShortcutRef.current.canOpenShift &&
        !navShortcutRef.current.hasActiveShift
      ) {
        e.preventDefault();
        setOpenShiftModal(true);
      } else if (e.key === 'Escape') {
        setGlobalSearchOpen(false);
        setLowStockBellOpen(false);
        setInspectedProduct(null);
        setHelpModalOpen(false);
        setHeaderSearchFocused(false);
        setBranchDropdownOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // 1. Monitor browser online/offline & startup Firestore reachability
  useEffect(() => {
    let mounted = true;
    const probeConnection = () => {
      testConnection().then((res) => {
        if (mounted) {
          updateConnectionStatus(!res.online, res.message);
        }
      });
    };

    const handleBrowserOffline = () => {
      updateConnectionStatus(true, 'Device offline. Sales are queued locally for sync.');
    };

    probeConnection();
    window.addEventListener('offline', handleBrowserOffline);
    window.addEventListener('online', probeConnection);

    return () => {
      mounted = false;
      window.removeEventListener('offline', handleBrowserOffline);
      window.removeEventListener('online', probeConnection);
    };
  }, [updateConnectionStatus]);

  // Helper: Atomically claim a pre-approved Staff Onboarding Invite
  const claimStaffInvite = async (
    user: User,
    rawCode: string,
    staffExists: boolean
  ): Promise<{ ok: boolean; message: string }> => {
    const code = rawCode.trim().toUpperCase();
    if (!code || !BLUEPRINT_LIMITS.idPattern.test(code)) {
      return { ok: false, message: 'Enter a valid invite code (e.g. ONB-XXXXXX).' };
    }

    const inviteRef = doc(db, 'staffInvites', code);
    const staffRef = doc(db, 'staff', user.uid);
    try {
      const inviteSnap = await getDoc(inviteRef);
      if (!inviteSnap.exists()) {
        return { ok: false, message: 'Invite code not found or email does not match.' };
      }
      const invite = inviteSnap.data() as Omit<StaffInvite, 'id'>;
      if (invite.status !== 'pending') {
        return { ok: false, message: `Invite ${code} is already ${invite.status}.` };
      }
      if (invite.email.toLowerCase() !== (user.email || '').toLowerCase()) {
        return { ok: false, message: `This invite belongs to ${invite.email}.` };
      }
      const rawExp = invite.expiresAt as { toMillis?: () => number; seconds?: number } | undefined;
      const expMs =
        rawExp && typeof rawExp === 'object'
          ? typeof rawExp.toMillis === 'function'
            ? rawExp.toMillis()
            : typeof rawExp.seconds === 'number'
              ? rawExp.seconds * 1000
              : null
          : invite.expiresAtIso
            ? Date.parse(invite.expiresAtIso)
            : null;
      if (expMs !== null && Number.isFinite(expMs) && Date.now() >= expMs) {
        return {
          ok: false,
          message: `Invite ${code} has expired. Ask the Business Owner to send a fresh invite email.`,
        };
      }

      const wb = writeBatch(db);
      const now = serverTimestamp();

      if (staffExists) {
        wb.update(staffRef, {
          role: invite.role,
          active: true,
          accountType: 'staff',
          ...(invite.businessId ? { businessId: invite.businessId } : {}),
          ppbLicense: invite.ppbLicense || '',
          inviteCode: code,
          updatedAt: now,
        });
      } else {
        wb.set(staffRef, {
          uid: user.uid,
          email: sanitizeString(user.email || invite.email, BLUEPRINT_LIMITS.emailMax),
          displayName: sanitizeString(
            user.displayName || invite.displayName || 'Staff Member',
            BLUEPRINT_LIMITS.displayNameMax
          ),
          photoUrl: sanitizeProductPhotoUrl(user.photoURL || ''),
          role: invite.role,
          active: true,
          accountType: 'staff',
          ...(invite.businessId ? { businessId: invite.businessId } : {}),
          ppbLicense: invite.ppbLicense || '',
          inviteCode: code,
          createdAt: now,
          updatedAt: now,
        });
      }

      wb.update(inviteRef, {
        status: 'claimed',
        claimedByUid: user.uid,
        updatedAt: now,
      });

      await wb.commit();
      try {
        localStorage.removeItem('bluecross_pending_invite');
      } catch {
        // Ignore storage errors
      }
      if (window.location.search.includes('invite=')) {
        window.history.replaceState({}, document.title, window.location.pathname);
      }
      return { ok: true, message: `Activated as ${invite.role}.` };
    } catch {
      return { ok: false, message: 'Unable to claim invite. Check your email or ask Admin.' };
    }
  };

  // Helper: Provision an isolated self-serve Business Owner workspace (instant 8-day free trial, zero super admin approval)
  const provisionSelfServeBusiness = async (
    user: User,
    payload: PendingBusinessSignupPayload
  ): Promise<{ ok: boolean; message?: string }> => {
    const cleanBusinessName = sanitizeString(payload.businessName.trim(), BLUEPRINT_LIMITS.pharmacyNameMax);
    if (!cleanBusinessName) {
      return { ok: false, message: 'Please enter a valid business name.' };
    }
    const cleanOwnerName = sanitizeString(
      payload.ownerName?.trim() || user.displayName || user.email?.split('@')[0] || 'Business Owner',
      BLUEPRINT_LIMITS.displayNameMax
    );
    const cleanPhone = sanitizeString(payload.phone?.trim() || '+254 700 000 000', BLUEPRINT_LIMITS.phoneMax);
    const cleanEmail = sanitizeString(user.email || 'owner@insightpos.local', BLUEPRINT_LIMITS.emailMax);
    const industryId = payload.industryId || 'other';
    const businessId = generateDocId('biz');
    const now = serverTimestamp();

    setOnboardingSubmitting(true);
    try {
      const staffRef = doc(db, 'staff', user.uid);
      // 1. Write staff profile FIRST so subsequent business write batch passes isAdmin() deterministically
      await setDoc(staffRef, {
        uid: user.uid,
        email: cleanEmail,
        displayName: cleanOwnerName,
        photoUrl: sanitizeProductPhotoUrl(user.photoURL || ''),
        role: 'admin',
        active: true,
        accountType: 'business_owner',
        businessId,
        ppbLicense: '',
        createdAt: now,
        updatedAt: now,
      });

      // 2. Provision the isolated business workspace, store settings, and main branch
      const wb = writeBatch(db);
      wb.set(doc(db, 'businesses', businessId), {
        name: cleanBusinessName,
        industryId,
        ownerUid: user.uid,
        ownerName: cleanOwnerName,
        ownerEmail: cleanEmail,
        phone: cleanPhone,
        address: 'Kenya',
        mainBranchName: 'Main Branch',
        status: 'active',
        isDefaultLegacy: false,
        createdAt: now,
        updatedAt: now,
      });
      wb.set(doc(db, 'businesses', businessId, 'settings', 'store'), {
        pharmacyName: cleanBusinessName,
        industryId,
        branchName: 'Main Branch',
        phone: cleanPhone,
        address: 'Kenya',
        kraPin: '',
        ppbLicense: '',
        logoUrl: '',
        currency: 'KES',
        defaultVatRate: 16,
        mpesaPaybill: '',
        mpesaTill: '',
        receiptFooter: `Thank you for shopping at ${cleanBusinessName}.`,
        lowStockDefaultThreshold: 15,
        expiryAlertDays: 90,
        dailyRevenueGoal: 50000,
        autoEmailReportsEnabled: false,
        autoReportEmail: '',
        autoReportCadence: 'on_eod_close',
        autoReportTime: '20:00',
        lastAutoReportDate: '',
        loyaltyEnabled: true,
        loyaltyPointsPer100Kes: 1,
        loyaltyRedeemKesPerPoint: 1,
        loyaltyTierSilverThreshold: 10000,
        loyaltyTierGoldThreshold: 50000,
        updatedByUid: user.uid,
        updatedAt: now,
      });
      wb.set(doc(db, 'businesses', businessId, 'branches', MAIN_BRANCH_ID), {
        name: 'Main Branch',
        code: 'MAIN',
        phone: cleanPhone,
        address: 'Kenya',
        kraPin: '',
        ppbLicense: '',
        isMainBranch: true,
        active: true,
        createdByUid: user.uid,
        createdAt: now,
        updatedAt: now,
      });
      await wb.commit();

      try {
        localStorage.removeItem(PENDING_BIZ_SIGNUP_KEY);
        localStorage.removeItem(PENDING_SIGNUP_MODE_KEY);
        localStorage.removeItem('bluecross_pending_invite');
      } catch {
        // Ignore storage errors
      }
      setActiveTenantBusinessId(businessId);
      setActiveBusinessId(businessId);
      setNeedsOnboarding(false);
      notify(`Welcome! "${cleanBusinessName}" is live with an 8-day free trial.`, 'success');
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Could not create your business workspace.',
      };
    } finally {
      setOnboardingSubmitting(false);
    }
  };

  // Helper: Staff member requests Business Admin approval (or claims invite code immediately)
  const requestStaffAccess = async (
    user: User,
    rawInviteCode?: string
  ): Promise<{ ok: boolean; message?: string }> => {
    setOnboardingSubmitting(true);
    try {
      if (rawInviteCode?.trim()) {
        const claimed = await claimStaffInvite(user, rawInviteCode.trim(), false);
        if (claimed.ok) {
          setNeedsOnboarding(false);
          try {
            localStorage.removeItem(PENDING_SIGNUP_MODE_KEY);
          } catch {
            // Ignore
          }
          return { ok: true };
        }
        return { ok: false, message: claimed.message };
      }

      const staffRef = doc(db, 'staff', user.uid);
      await setDoc(staffRef, {
        uid: user.uid,
        email: sanitizeString(user.email || 'staff@insightpos.local', BLUEPRINT_LIMITS.emailMax),
        displayName: sanitizeString(
          user.displayName || user.email?.split('@')[0] || 'Staff Member',
          BLUEPRINT_LIMITS.displayNameMax
        ),
        photoUrl: sanitizeProductPhotoUrl(user.photoURL || ''),
        role: 'cashier',
        active: false,
        accountType: 'staff',
        ppbLicense: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      try {
        localStorage.removeItem(PENDING_SIGNUP_MODE_KEY);
      } catch {
        // Ignore
      }
      setNeedsOnboarding(false);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Could not submit staff request.',
      };
    } finally {
      setOnboardingSubmitting(false);
    }
  };

  // 2. Auth State & Staff Profile Provisioning (Zero-Logout & Zero-Flash on Refresh)
  useEffect(() => {
    let mounted = true;
    let unsubStaff: (() => void) | null = null;

    void auth.authStateReady().then(() => {
      if (mounted) {
        setAuthChecked(true);
      }
    });

    const unsubAuth = onAuthStateChanged(auth, async (user) => {
      if (!mounted) return;
      if (unsubStaff) {
        unsubStaff();
        unsubStaff = null;
      }
      setFirebaseUser(user);
      if (!user) {
        clearSheetsAccessToken();
        setStaffProfile(null);
        const activeCached = !signedOutExplicitlyRef.current ? getActiveBootStaffSession() : null;
        if (activeCached) {
          setOfflineStaffProfile((prev) => (prev?.uid === activeCached.uid ? prev : activeCached));
        } else {
          setOfflineStaffProfile(null);
        }
        setAuthLoading(false);
        setAuthChecked(true);
        return;
      }

      if (!user.emailVerified) {
        setStaffProfile(null);
        setAuthLoading(false);
        setAuthChecked(true);
        return;
      }

      signedOutExplicitlyRef.current = false;
      setSignedOutExplicitly(false);
      if (!getActiveBootStaffSession()) {
        setAuthLoading(true);
      }
      const staffRef = doc(db, 'staff', user.uid);
      try {
        const snap = await getDoc(staffRef);
        const pendingCode = (() => {
          try {
            return (localStorage.getItem('bluecross_pending_invite') || initialUrlParams.inviteCode || '')
              .trim()
              .toUpperCase();
          } catch {
            return initialUrlParams.inviteCode;
          }
        })();

        const isOwner = (user.email || '').toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();
        if (!snap.exists()) {
          let pendingBiz: PendingBusinessSignupPayload | null = null;
          let pendingMode = '';
          try {
            const rawBiz = localStorage.getItem(PENDING_BIZ_SIGNUP_KEY);
            if (rawBiz) pendingBiz = JSON.parse(rawBiz) as PendingBusinessSignupPayload;
            pendingMode = localStorage.getItem(PENDING_SIGNUP_MODE_KEY) || '';
          } catch {
            pendingBiz = null;
          }

          if (isOwner) {
            await setDoc(staffRef, {
              uid: user.uid,
              email: sanitizeString(user.email || 'owner@insightpos.local', BLUEPRINT_LIMITS.emailMax),
              displayName: sanitizeString(
                user.displayName || user.email?.split('@')[0] || 'Admin',
                BLUEPRINT_LIMITS.displayNameMax
              ),
              photoUrl: sanitizeProductPhotoUrl(user.photoURL || ''),
              role: 'admin',
              active: true,
              ppbLicense: '',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } else if (pendingCode) {
            const claimed = await claimStaffInvite(user, pendingCode, false);
            if (!claimed.ok) {
              setNeedsOnboarding(true);
            }
          } else if (pendingBiz?.businessName) {
            const res = await provisionSelfServeBusiness(user, pendingBiz);
            if (!res.ok) {
              setNeedsOnboarding(true);
            }
          } else if (pendingMode === 'staff') {
            await requestStaffAccess(user);
          } else {
            // New Google Sign-In user: let them choose Start My Business (8d Trial) vs Join as Staff
            setNeedsOnboarding(true);
          }
        } else if (isOwner && (snap.data()?.role !== 'admin' || !snap.data()?.active)) {
          await updateDoc(staffRef, {
            displayName: sanitizeString(
              snap.data()?.displayName || user.displayName || user.email?.split('@')[0] || 'Admin',
              BLUEPRINT_LIMITS.displayNameMax
            ),
            role: 'admin',
            active: true,
            ppbLicense: snap.data()?.ppbLicense || '',
            updatedAt: serverTimestamp(),
          });
        } else if (!snap.data()?.active && pendingCode) {
          await claimStaffInvite(user, pendingCode, true);
        } else {
          setNeedsOnboarding(false);
          const assignedBiz = String(snap.data()?.businessId || '').trim();
          if (assignedBiz && !isRootLegacyBusiness(assignedBiz) && !isOwner) {
            setActiveTenantBusinessId(assignedBiz);
            setActiveBusinessId(assignedBiz);
          }
        }
      } catch (err) {
        if (isNetworkOrOfflineError(err)) {
          const cached = getValidOfflineAuthCache();
          if (cached && !cached.cache.loggedOutAt && cached.cache.staff.uid === user.uid) {
            setOfflineStaffProfile(cached.cache.staff);
          }
          setAuthLoading(false);
          setAuthChecked(true);
          updateConnectionStatus(true, 'Device offline — running on cached local session.');
        } else {
          handleFirestoreError(err, OperationType.WRITE, `staff/${user.uid}`);
        }
      }

      unsubStaff = onSnapshot(
        staffRef,
        (docSnap) => {
          if (!docSnap.metadata.fromCache && wasOfflineRef.current) {
            updateConnectionStatus(false);
          }
          if (docSnap.exists()) {
            const profileData = {
              id: docSnap.id,
              ...(docSnap.data({ serverTimestamps: 'estimate' }) as Omit<StaffMember, 'id'>),
            };
            setStaffProfile(profileData);
            setNeedsOnboarding(false);
            const assignedBiz = String(profileData.businessId || '').trim();
            const isOwnerEmail =
              (profileData.email || '').toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();
            if (assignedBiz && !isRootLegacyBusiness(assignedBiz) && !isOwnerEmail) {
              setActiveTenantBusinessId(assignedBiz);
              setActiveBusinessId(assignedBiz);
            }
          } else if (!docSnap.metadata.fromCache) {
            setStaffProfile(null);
          }
          setAuthLoading(false);
          setAuthChecked(true);
        },
        (err) => {
          if (isNetworkOrOfflineError(err)) {
            const cached = getValidOfflineAuthCache();
            if (cached && !cached.cache.loggedOutAt && cached.cache.staff.uid === user.uid) {
              setOfflineStaffProfile(cached.cache.staff);
            }
            setAuthLoading(false);
            setAuthChecked(true);
            updateConnectionStatus(true, 'Device offline — running on cached local session.');
            return;
          }
          handleFirestoreError(err, OperationType.GET, `staff/${user.uid}`);
        }
      );
    });

    return () => {
      mounted = false;
      unsubAuth();
      if (unsubStaff) unsubStaff();
    };
  }, [initialUrlParams.inviteCode, setOfflineStaffProfile, updateConnectionStatus]);

  // 3. Cache active staff profile & persist local snapshot for fast offline & refresh boot
  const fallbackCachedStaff = signedOutExplicitly
    ? null
    : offlineStaffProfile || bootBundle.cachedStaff;
  const activeStaff = staffProfile
    ? staffProfile.active
      ? staffProfile
      : null
    : fallbackCachedStaff;

  useEffect(() => {
    if (staffProfile?.active) {
      saveActiveStaffCache(staffProfile);
      setOfflineStaffProfile((prev) =>
        prev?.uid === staffProfile.uid &&
        prev.displayName === staffProfile.displayName &&
        prev.photoUrl === staffProfile.photoUrl &&
        prev.role === staffProfile.role &&
        prev.branchId === staffProfile.branchId
          ? prev
          : staffProfile
      );
    }
  }, [staffProfile, setOfflineStaffProfile]);

  useEffect(() => {
    if (activeStaff?.active && !dataLoading && hydratedBusinessRef.current === activeBusinessId) {
      saveOfflineSnapshot(
        {
          settings: rawSettings,
          products: rawProducts,
          batches: rawBatches,
          patients: rawPatients,
          prescriptions: rawPrescriptions,
          sales: rawSales,
          shifts: rawShifts,
          expenses: rawExpenses,
          dailyClosures: rawDailyClosures,
          suppliers: rawSuppliers,
          purchaseOrders: rawPurchaseOrders,
          supplierPayments: rawSupplierPayments,
          adjustments: rawAdjustments,
          branches,
          subscription,
          billingSnapshot,
        },
        activeBusinessId
      );
    }
  }, [
    activeBusinessId,
    activeStaff?.active,
    dataLoading,
    rawSettings,
    rawProducts,
    rawBatches,
    rawPatients,
    rawPrescriptions,
    rawSales,
    rawShifts,
    rawExpenses,
    rawDailyClosures,
    rawSuppliers,
    rawPurchaseOrders,
    rawSupplierPayments,
    rawAdjustments,
    branches,
    subscription,
    billingSnapshot,
  ]);

  const hydrateOfflineCachedState = useCallback(
    (
      targetBusinessId: string = activeBusinessId,
      fallbackMeta?: { name?: string; industryId?: StoreSettings['industryId'] }
    ) => {
      const snapshot = loadOfflineSnapshot(targetBusinessId);
      const fallbackSettings: StoreSettings = {
        ...DEFAULT_SETTINGS,
        ...(fallbackMeta?.name ? { pharmacyName: fallbackMeta.name } : {}),
        ...(fallbackMeta?.industryId ? { industryId: fallbackMeta.industryId } : {}),
      };
      if (snapshot) {
        setRawSettings(snapshot.settings || fallbackSettings);
        setRawProducts(snapshot.products || []);
        setRawBatches(snapshot.batches || []);
        setRawPatients(snapshot.patients || []);
        setRawPrescriptions(snapshot.prescriptions || []);
        setRawSales(snapshot.sales || []);
        setRawShifts(snapshot.shifts || []);
        setRawExpenses(snapshot.expenses || []);
        setRawDailyClosures(snapshot.dailyClosures || []);
        setRawSuppliers(snapshot.suppliers || []);
        setRawPurchaseOrders(snapshot.purchaseOrders || []);
        setRawSupplierPayments(snapshot.supplierPayments || []);
        setRawAdjustments(snapshot.adjustments || []);
        setBranches(snapshot.branches || []);
        setSubscription(snapshot.subscription ?? null);
        setBillingSnapshot(snapshot.billingSnapshot ?? null);
        setDataLoading(false);
      } else {
        setRawSettings(fallbackSettings);
        setRawProducts([]);
        setRawBatches([]);
        setRawPatients([]);
        setRawPrescriptions([]);
        setRawSales([]);
        setRawShifts([]);
        setRawExpenses([]);
        setRawDailyClosures([]);
        setRawSuppliers([]);
        setRawPurchaseOrders([]);
        setRawSupplierPayments([]);
        setRawAdjustments([]);
        setBranches([]);
        setSubscription(null);
        setBillingSnapshot(null);
        setDataLoading(!isOffline && Boolean(staffProfile?.active));
      }
      setOfflineQueue(getOfflineQueue(targetBusinessId));
      hydratedBusinessRef.current = targetBusinessId;
      void hydrateOfflineQueueFromIdb(targetBusinessId).then((idbQueue) => {
        if (hydratedBusinessRef.current === targetBusinessId && idbQueue.length > 0) {
          setOfflineQueue(idbQueue);
        }
      });
      if (!snapshot) {
        void hydrateOfflineSnapshotFromIdb(targetBusinessId).then((idbSnap) => {
          if (idbSnap && hydratedBusinessRef.current === targetBusinessId) {
            hydrateOfflineCachedState(targetBusinessId);
          }
        });
      }
      return Boolean(snapshot);
    },
    [activeBusinessId, isOffline, staffProfile?.active]
  );

  const handleOfflineCachedLogin = useCallback(
    (cachedStaff: StaffMember) => {
      signedOutExplicitlyRef.current = false;
      setSignedOutExplicitly(false);
      saveActiveStaffCache(cachedStaff);
      setOfflineStaffProfile(cachedStaff);
      hydrateOfflineCachedState(activeBusinessId);
      notify(`Signed in offline as ${cachedStaff.displayName} (cached 7-day session).`, 'info');
    },
    [activeBusinessId, hydrateOfflineCachedState, notify, setOfflineStaffProfile]
  );

  // Save and restore window scroll position across refreshes
  useEffect(() => {
    const ready = Boolean(activeStaff?.active) && !dataLoading;
    if (!ready) return;

    if (!scrollRestoredRef.current) {
      scrollRestoredRef.current = true;
      const savedY = getSessionScrollY();
      if (savedY > 0) {
        window.requestAnimationFrame(() => {
          window.scrollTo({ top: savedY, behavior: 'auto' });
        });
      }
    }

    let timer: number | null = null;
    const onScroll = () => {
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        saveSessionScrollY(window.scrollY);
      }, 120);
    };
    const onUnload = () => saveSessionScrollY(window.scrollY);

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', onUnload);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', onUnload);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [activeStaff?.active, dataLoading]);

  // 4a. Root Platform Listeners (Businesses Directory, Pricing Config, Staff, M-Pesa Config)
  useEffect(() => {
    if (!staffProfile?.active) return;

    const unsubs: Array<() => void> = [];
    const onRootListenerError = (opType: OperationType, path: string) => (err: unknown) => {
      if (isNetworkOrOfflineError(err)) {
        updateConnectionStatus(true, 'Connection interrupted — running on cached offline data.');
        return;
      }
      handleFirestoreError(err, opType, path);
    };

    const isBootstrapOwner =
      staffProfile.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase() ||
      staffProfile.email.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase();

    const businessesQuery = isBootstrapOwner
      ? query(collection(db, 'businesses'), limit(250))
      : query(
          collection(db, 'businesses'),
          where('ownerUid', '==', staffProfile.uid),
          limit(100)
        );

    unsubs.push(
      onSnapshot(
        businessesQuery,
        (snap) => {
          if (!snap.metadata.fromCache && wasOfflineRef.current) {
            updateConnectionStatus(false);
          }
          const list = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data({ serverTimestamps: 'estimate' }) as Omit<BusinessAccount, 'id'>),
          }));
          setBusinessesDocs(list);
        },
        onRootListenerError(OperationType.LIST, 'businesses')
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'platformConfig', 'pricing'),
        (snap) => {
          if (!snap.metadata.fromCache && wasOfflineRef.current) {
            updateConnectionStatus(false);
          }
          if (snap.exists()) {
            setPricingConfig({
              ...DEFAULT_PLATFORM_PRICING,
              ...(snap.data({ serverTimestamps: 'estimate' }) as Partial<PlatformPricingConfig>),
            });
          }
        },
        onRootListenerError(OperationType.GET, 'platformConfig/pricing')
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'mpesaConfigs', staffProfile.uid),
        (snap) => {
          if (snap.exists()) {
            setMpesaConfig(snap.data({ serverTimestamps: 'estimate' }) as MpesaDarajaConfig);
          } else {
            setMpesaConfig(null);
          }
        },
        onRootListenerError(OperationType.GET, `mpesaConfigs/${staffProfile.uid}`)
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'etimsConfigs', staffProfile.uid),
        (snap) => {
          if (snap.exists()) {
            setEtimsConfig(snap.data({ serverTimestamps: 'estimate' }) as EtimsConfig);
          } else {
            setEtimsConfig(null);
          }
        },
        onRootListenerError(OperationType.GET, `etimsConfigs/${staffProfile.uid}`)
      )
    );

    if (staffProfile.role === 'admin' || isBootstrapOwner) {
      const scopedStaffBizId =
        !isBootstrapOwner && staffProfile.businessId && !isRootLegacyBusiness(staffProfile.businessId)
          ? staffProfile.businessId
          : '';
      const staffQuery = scopedStaffBizId
        ? query(collection(db, 'staff'), where('businessId', '==', scopedStaffBizId), limit(200))
        : isBootstrapOwner
        ? query(collection(db, 'staff'), limit(200))
        : null;
      const invitesQuery = scopedStaffBizId
        ? query(
            collection(db, 'staffInvites'),
            where('businessId', '==', scopedStaffBizId),
            limit(100)
          )
        : isBootstrapOwner
        ? query(collection(db, 'staffInvites'), limit(100))
        : null;

      if (staffQuery) {
        unsubs.push(
          onSnapshot(
            staffQuery,
            (snap) => {
              const list = snap.docs.map((d) => ({
                id: d.id,
                ...(d.data({ serverTimestamps: 'estimate' }) as Omit<StaffMember, 'id'>),
              }));
              list.sort((a, b) => a.email.localeCompare(b.email));
              setStaffList(list);
            },
            onRootListenerError(OperationType.LIST, 'staff')
          )
        );
      }

      if (invitesQuery) {
        unsubs.push(
          onSnapshot(
            invitesQuery,
            (snap) => {
              const invites = snap.docs.map((d) => ({
                id: d.id,
                ...(d.data({ serverTimestamps: 'estimate' }) as Omit<StaffInvite, 'id'>),
              }));
              invites.sort(
                (a, b) =>
                  (parseTimestamp(b.createdAt)?.getTime() || 0) -
                  (parseTimestamp(a.createdAt)?.getTime() || 0)
              );
              setStaffInvites(invites);
            },
            onRootListenerError(OperationType.LIST, 'staffInvites')
          )
        );
      }
    }

    return () => unsubs.forEach((u) => u());
  }, [staffProfile?.uid, staffProfile?.active, staffProfile?.role, staffProfile?.email, staffProfile?.businessId, updateConnectionStatus]);

  // 4a-bis. Fetch backend universal pricing config when online without tearing down Firestore listeners
  useEffect(() => {
    if (!staffProfile?.active || isOffline) return;
    let active = true;
    void fetchPlatformPricingApi()
      .then((res) => {
        if (active && res?.pricingConfig) {
          setPricingConfig(res.pricingConfig);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [staffProfile?.active, isOffline]);

  // 4b. Attach Tenant-Scoped Real-Time Firestore Listeners for Active Business Workspace
  useEffect(() => {
    if (!staffProfile?.active) {
      if (!fallbackCachedStaff) {
        setDataLoading(false);
      }
      return;
    }

    const hasLocalForTarget = Boolean(loadOfflineSnapshot(activeBusinessId));
    if (!hasLocalForTarget) {
      setDataLoading(true);
    }
    hydratedBusinessRef.current = activeBusinessId;

    const unsubs: Array<() => void> = [];
    const scopePrefix = isRootLegacyBusiness(activeBusinessId) ? '' : `businesses/${activeBusinessId}/`;
    const onListenerError = (opType: OperationType, path: string) => (err: unknown) => {
      if (isNetworkOrOfflineError(err)) {
        updateConnectionStatus(true, 'Connection interrupted — running on cached offline data.');
        setDataLoading(false);
        return;
      }
      handleFirestoreError(err, opType, `${scopePrefix}${path}`);
    };

    // Store settings
    unsubs.push(
      onSnapshot(
        scopedDoc(db, 'settings', 'store', activeBusinessId),
        (snap) => {
          if (snap.exists()) {
            setRawSettings({
              ...DEFAULT_SETTINGS,
              ...(snap.data({ serverTimestamps: 'estimate' }) as Partial<StoreSettings>),
            });
          } else {
            const matchedBiz = businessesDocs.find((b) => b.id === activeBusinessId);
            setRawSettings({
              ...DEFAULT_SETTINGS,
              ...(matchedBiz
                ? {
                    pharmacyName: matchedBiz.name,
                    industryId: matchedBiz.industryId,
                    branchName: matchedBiz.mainBranchName || 'Main Branch',
                    phone: matchedBiz.phone || DEFAULT_SETTINGS.phone,
                    address: matchedBiz.address || DEFAULT_SETTINGS.address,
                  }
                : {}),
            });
          }
        },
        onListenerError(OperationType.GET, 'settings/store')
      )
    );

    // Insight Online subscription & public slug (independent KSh 3,000/mo per parent business)
    unsubs.push(
      onSnapshot(
        scopedDoc(db, 'onlineSubscriptions', 'current', activeBusinessId),
        (snap) => {
          setOnlineSubscription(snap.exists() ? (snap.data() as OnlineSubscription) : null);
        },
        () => setOnlineSubscription(null)
      )
    );
    unsubs.push(
      onSnapshot(
        scopedDoc(db, 'onlineStorefront', 'config', activeBusinessId),
        (snap) => {
          setOnlineStoreSlug(snap.exists() ? String(snap.data()?.slug || '') : '');
        },
        () => setOnlineStoreSlug('')
      )
    );

    const isBootstrapOwner =
      staffProfile.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase() ||
      staffProfile.email.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase();

    unsubs.push(
      onSnapshot(
        scopedDoc(db, 'subscriptions', 'current', activeBusinessId),
        (snap) => {
          const existing = snap.exists()
            ? (snap.data({ serverTimestamps: 'estimate' }) as SubscriptionPlan)
            : null;
          if (existing) {
            const activeCfg = pricingConfigRef.current;
            const normalizedPlan = normalizePlanId(existing.plan);
            const billingCycle = normalizeBillingCycle(existing.billingCycle);
            const rawExpiry = String(existing.expiryDate || existing.nextBillingDate || '');
            const safeExpiry = rawExpiry && !rawExpiry.startsWith('2099-') ? rawExpiry : undefined;
            const daysRemaining = computeDaysRemaining(safeExpiry);
            const graceDays = Number(existing.gracePeriodDays ?? activeCfg.gracePeriodDays ?? 0);
            const computedStatus = computeSubscriptionStatus({
              expiryDate: safeExpiry,
              status: existing.status,
              gracePeriodDays: graceDays,
              suspended: Boolean(existing.suspended),
            });
            setSubscription({
              ...existing,
              plan: normalizedPlan,
              billingCycle,
              monthlyPriceKes: getPlanCyclePriceKes(normalizedPlan, 'monthly', activeCfg),
              cyclePriceKes:
                existing.cyclePriceKes ||
                getPlanCyclePriceKes(normalizedPlan, billingCycle, activeCfg),
              status: computedStatus,
              suspended: Boolean(existing.suspended),
              gracePeriodDays: graceDays,
              expiryDate: safeExpiry,
              nextBillingDate: safeExpiry || existing.nextBillingDate,
              daysRemaining,
              reminderStage: getExpiryNotificationStage({
                expiryDate: safeExpiry,
                status: computedStatus,
                gracePeriodDays: graceDays,
                suspended: Boolean(existing.suspended),
              }),
            });
          } else {
            setSubscription(null);
          }
        },
        onListenerError(OperationType.GET, 'subscriptions/current')
      )
    );

    // Core Cashier+ Collections (scoped to activeBusinessId & bounded for high-traffic scale)
    unsubs.push(
      onSnapshot(
        query(scopedCollection(db, 'products', activeBusinessId), orderBy('brandName'), limit(1500)),
        (snap) => {
          if (!snap.metadata.fromCache && wasOfflineRef.current) {
            updateConnectionStatus(false);
          }
          setRawProducts(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data({ serverTimestamps: 'estimate' }) as Omit<Product, 'id'>),
            }))
          );
          setDataLoading(false);
        },
        onListenerError(OperationType.LIST, 'products')
      )
    );

    unsubs.push(
      onSnapshot(
        query(scopedCollection(db, 'batches', activeBusinessId), limit(2000)),
        (snap) => {
          setRawBatches(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data({ serverTimestamps: 'estimate' }) as Omit<InventoryBatch, 'id'>),
            }))
          );
        },
        onListenerError(OperationType.LIST, 'batches')
      )
    );

    unsubs.push(
      onSnapshot(
        query(scopedCollection(db, 'patients', activeBusinessId), orderBy('fullName'), limit(1000)),
        (snap) => {
          setRawPatients(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data({ serverTimestamps: 'estimate' }) as Omit<Patient, 'id'>),
            }))
          );
        },
        onListenerError(OperationType.LIST, 'patients')
      )
    );

    unsubs.push(
      onSnapshot(
        query(scopedCollection(db, 'prescriptions', activeBusinessId), orderBy('createdAt', 'desc'), limit(300)),
        (snap) => {
          setRawPrescriptions(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data({ serverTimestamps: 'estimate' }) as Omit<Prescription, 'id'>),
            }))
          );
        },
        onListenerError(OperationType.LIST, 'prescriptions')
      )
    );

    unsubs.push(
      onSnapshot(
        query(scopedCollection(db, 'sales', activeBusinessId), orderBy('createdAt', 'desc'), limit(500)),
        (snap) => {
          setRawSales(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data({ serverTimestamps: 'estimate' }) as Omit<Sale, 'id'>),
            }))
          );
        },
        onListenerError(OperationType.LIST, 'sales')
      )
    );

    unsubs.push(
      onSnapshot(
        query(scopedCollection(db, 'shifts', activeBusinessId), orderBy('openedAt', 'desc'), limit(120)),
        (snap) => {
          setRawShifts(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data({ serverTimestamps: 'estimate' }) as Omit<Shift, 'id'>),
            }))
          );
        },
        onListenerError(OperationType.LIST, 'shifts')
      )
    );

    unsubs.push(
      onSnapshot(
        query(scopedCollection(db, 'expenses', activeBusinessId), orderBy('createdAt', 'desc'), limit(300)),
        (snap) => {
          setRawExpenses(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data({ serverTimestamps: 'estimate' }) as Omit<Expense, 'id'>),
            }))
          );
        },
        onListenerError(OperationType.LIST, 'expenses')
      )
    );

    unsubs.push(
      onSnapshot(
        query(scopedCollection(db, 'dailyClosures', activeBusinessId), orderBy('closedAt', 'desc'), limit(120)),
        (snap) => {
          setRawDailyClosures(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data({ serverTimestamps: 'estimate' }) as Omit<DailyClosure, 'id'>),
            }))
          );
        },
        onListenerError(OperationType.LIST, 'dailyClosures')
      )
    );

    unsubs.push(
      onSnapshot(
        query(scopedCollection(db, 'branches', activeBusinessId), orderBy('name'), limit(100)),
        (snap) => {
          setBranches(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data({ serverTimestamps: 'estimate' }) as Omit<Branch, 'id'>),
            }))
          );
        },
        onListenerError(OperationType.LIST, 'branches')
      )
    );

    unsubs.push(
      onSnapshot(
        query(scopedCollection(db, 'mpesaTransactions', activeBusinessId), orderBy('createdAt', 'desc'), limit(200)),
        (snap) => {
          setMpesaTransactions(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data({ serverTimestamps: 'estimate' }) as Omit<MpesaTransaction, 'id'>),
            }))
          );
        },
        onListenerError(OperationType.LIST, 'mpesaTransactions')
      )
    );

    unsubs.push(
      onSnapshot(
        query(scopedCollection(db, 'notifications', activeBusinessId), orderBy('createdAt', 'desc'), limit(100)),
        (snap) => {
          setNotifications(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data({ serverTimestamps: 'estimate' }) as Omit<NotificationRecord, 'id'>),
            }))
          );
        },
        onListenerError(OperationType.LIST, 'notifications')
      )
    );

    // Pharmacist & Admin Collections
    if (staffProfile.role === 'pharmacist' || staffProfile.role === 'admin') {
      unsubs.push(
        onSnapshot(
          query(scopedCollection(db, 'suppliers', activeBusinessId), orderBy('name'), limit(300)),
          (snap) => {
            setRawSuppliers(
              snap.docs.map((d) => ({
                id: d.id,
                ...(d.data({ serverTimestamps: 'estimate' }) as Omit<Supplier, 'id'>),
              }))
            );
          },
          onListenerError(OperationType.LIST, 'suppliers')
        )
      );

      unsubs.push(
        onSnapshot(
          query(scopedCollection(db, 'purchaseOrders', activeBusinessId), orderBy('createdAt', 'desc'), limit(200)),
          (snap) => {
            setRawPurchaseOrders(
              snap.docs.map((d) => ({
                id: d.id,
                ...(d.data({ serverTimestamps: 'estimate' }) as Omit<PurchaseOrder, 'id'>),
              }))
            );
          },
          onListenerError(OperationType.LIST, 'purchaseOrders')
        )
      );

      unsubs.push(
        onSnapshot(
          query(scopedCollection(db, 'supplierPayments', activeBusinessId), orderBy('createdAt', 'desc'), limit(200)),
          (snap) => {
            setRawSupplierPayments(
              snap.docs.map((d) => ({
                id: d.id,
                ...(d.data({ serverTimestamps: 'estimate' }) as Omit<SupplierPayment, 'id'>),
              }))
            );
          },
          onListenerError(OperationType.LIST, 'supplierPayments')
        )
      );

      unsubs.push(
        onSnapshot(
          query(scopedCollection(db, 'stockAdjustments', activeBusinessId), orderBy('createdAt', 'desc'), limit(300)),
          (snap) => {
            setRawAdjustments(
              snap.docs.map((d) => ({
                id: d.id,
                ...(d.data({ serverTimestamps: 'estimate' }) as Omit<StockAdjustment, 'id'>),
              }))
            );
          },
          onListenerError(OperationType.LIST, 'stockAdjustments')
        )
      );

      unsubs.push(
        onSnapshot(
          query(scopedCollection(db, 'branchTransfers', activeBusinessId), orderBy('createdAt', 'desc'), limit(200)),
          (snap) => {
            setBranchTransfers(
              snap.docs.map((d) => ({
                id: d.id,
                ...(d.data({ serverTimestamps: 'estimate' }) as Omit<BranchTransfer, 'id'>),
              }))
            );
          },
          onListenerError(OperationType.LIST, 'branchTransfers')
        )
      );
    }

    // Admin-only Scoped Billing Invoices & Audit Logs
    if (staffProfile.role === 'admin' || isBootstrapOwner) {
      unsubs.push(
        onSnapshot(
          query(scopedCollection(db, 'billingInvoices', activeBusinessId), orderBy('createdAt', 'desc'), limit(100)),
          (snap) => {
            setBillingInvoices(
              snap.docs.map((d) => ({
                id: d.id,
                ...(d.data({ serverTimestamps: 'estimate' }) as Omit<BillingInvoice, 'id'>),
              }))
            );
          },
          onListenerError(OperationType.LIST, 'billingInvoices')
        )
      );

      unsubs.push(
        onSnapshot(
          query(scopedCollection(db, 'auditLogs', activeBusinessId), orderBy('createdAt', 'desc'), limit(200)),
          (snap) => {
            setAuditLogs(
              snap.docs.map((d) => ({
                id: d.id,
                ...(d.data({ serverTimestamps: 'estimate' }) as Omit<AuditLogEntry, 'id'>),
              }))
            );
          },
          onListenerError(OperationType.LIST, 'auditLogs')
        )
      );
    }

    return () => unsubs.forEach((u) => u());
  }, [
    staffProfile?.uid,
    staffProfile?.active,
    staffProfile?.role,
    staffProfile?.email,
    activeBusinessId,
    updateConnectionStatus,
  ]);

  // 3b. Weighted-Average Price History Listener (scoped strictly to General Retail, Hardware, Beauty, and Restaurant)
  const usesWeightedPricing = supportsWeightedAvgInventoryPricing(rawSettings.industryId);
  useEffect(() => {
    if (!staffProfile?.active || !usesWeightedPricing || !activeBusinessId) {
      setPriceHistory([]);
      return;
    }
    const q = query(
      scopedCollection(db, 'priceHistory', activeBusinessId),
      orderBy('createdAt', 'desc'),
      limit(500)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        setPriceHistory(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data({ serverTimestamps: 'estimate' }) as Omit<PriceHistoryEntry, 'id'>),
          }))
        );
      },
      (err) => {
        if (!isNetworkOrOfflineError(err)) {
          handleFirestoreError(err, OperationType.LIST, 'priceHistory');
        }
      }
    );
    return () => unsub();
  }, [staffProfile?.uid, staffProfile?.active, activeBusinessId, usesWeightedPricing]);

  // Enforce assigned branch for cashiers; normalize branch directory
  const availableBranches = useMemo(() => {
    const mainLabel = settings.branchName || 'Main Branch';
    const hasMain = branches.some((b) => b.id === MAIN_BRANCH_ID || b.isMainBranch);
    const list: Array<{ id: string; name: string; code: string; address?: string; active: boolean }> = hasMain
      ? branches.map((b) => ({ id: b.id, name: b.name, code: b.code, address: b.address, active: b.active }))
      : [{ id: MAIN_BRANCH_ID, name: mainLabel, code: 'MAIN', active: true }, ...branches];
    return list.filter((b) => b.active);
  }, [branches, settings.branchName]);

  const applyServerBillingSnapshot = useCallback(
    async (snapshot: TenantBillingSnapshot, mirrorToFirestore = false) => {
      setBillingSnapshot(snapshot);
      if (snapshot.pricingConfig) {
        setPricingConfig(snapshot.pricingConfig);
      }
      const activeCfg = snapshot.pricingConfig || pricingConfig;
      const t = snapshot.tenant;
      const cycle = normalizeBillingCycle(t.billingCycle);
      const cyclePrice =
        t.cyclePriceKes || getPlanCyclePriceKes(t.plan, cycle, activeCfg);
      const graceDays = Number(activeCfg.gracePeriodDays || 0);
      const nextSub: SubscriptionPlan = {
        plan: t.plan,
        monthlyPriceKes: getPlanCyclePriceKes(t.plan, 'monthly', activeCfg),
        cyclePriceKes: cyclePrice,
        billingCycle: cycle,
        status: t.status,
        suspended: Boolean(t.suspended),
        gracePeriodDays: graceDays,
        billingEmail: t.ownerEmail,
        mpesaPhone: t.phone || '',
        lastPaymentRef: t.lastPaymentRef || '',
        startDate: t.startDate,
        expiryDate: t.expiryDate,
        nextBillingDate: t.expiryDate,
        daysRemaining: t.daysRemaining,
        reminderStage: snapshot.reminderStage,
        updatedByUid: activeStaff?.uid,
        updatedAt: t.updatedAt,
      };
      setSubscription(nextSub);

      if (
        mirrorToFirestore &&
        !isOffline &&
        staffProfile?.active &&
        (staffProfile.role === 'admin' ||
          staffProfile.email.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase())
      ) {
        try {
          await setDoc(scopedDoc(db, 'subscriptions', 'current', activeBusinessId), {
            plan: t.plan,
            monthlyPriceKes: getPlanCyclePriceKes(t.plan, 'monthly', activeCfg),
            cyclePriceKes: cyclePrice,
            billingCycle: cycle,
            status: t.status,
            suspended: Boolean(t.suspended),
            gracePeriodDays: graceDays,
            billingEmail: sanitizeString(t.ownerEmail, BLUEPRINT_LIMITS.emailMax),
            mpesaPhone: sanitizeString(t.phone || '', BLUEPRINT_LIMITS.phoneMax),
            lastPaymentRef: sanitizeString(t.lastPaymentRef || '', 120),
            startDate: t.startDate,
            expiryDate: t.expiryDate,
            nextBillingDate: t.expiryDate,
            updatedByUid: staffProfile.uid,
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Non-blocking Firestore mirror sync
        }
      }
    },
    [
      activeBusinessId,
      activeStaff?.uid,
      isOffline,
      pricingConfig,
      staffProfile?.active,
      staffProfile?.email,
      staffProfile?.role,
    ]
  );

  // Sync authoritative multi-cycle subscription ledger from backend on sign-in or workspace switch
  useEffect(() => {
    if (!firebaseUser || !staffProfile?.active || isOffline) return;
    const matchedBiz = businessesDocs.find((b) => b.id === activeBusinessId);
    const activeIndustryId = settings.industryId || matchedBiz?.industryId || 'pharmacy';
    const tenantKey = isRootLegacyBusiness(activeBusinessId)
      ? undefined
      : `biz_${activeBusinessId}`;
    const syncKey = `${firebaseUser.uid}_${activeBusinessId}_${settings.pharmacyName}_${activeIndustryId}`;
    if (subscriptionSyncedKeyRef.current === syncKey) return;
    subscriptionSyncedKeyRef.current = syncKey;

    let cancelled = false;
    void syncTenantSubscriptionApi({
      tenantId: tenantKey,
      pharmacyName: settings.pharmacyName,
      industryId: activeIndustryId,
      billingCycle: subscription?.billingCycle,
      phone: settings.phone,
      legacySubscription: subscription
        ? {
            plan: subscription.plan,
            billingCycle: subscription.billingCycle,
            status: subscription.status,
            startDate: subscription.startDate,
            expiryDate: subscription.expiryDate,
            nextBillingDate: subscription.nextBillingDate,
            lastPaymentRef: subscription.lastPaymentRef,
          }
        : undefined,
    })
      .then((snap) => {
        if (!cancelled) {
          void applyServerBillingSnapshot(snap, true);
        }
      })
      .catch(() => {
        subscriptionSyncedKeyRef.current = '';
      });

    return () => {
      cancelled = true;
    };
  }, [
    firebaseUser,
    staffProfile?.active,
    isOffline,
    activeBusinessId,
    businessesDocs,
    settings.pharmacyName,
    settings.industryId,
    settings.phone,
    subscription,
    applyServerBillingSnapshot,
  ]);

  const isLifetimeOwner = isLifetimeOwnerEmail(activeStaff?.email);

  const effectiveSubscription: SubscriptionPlan | null = useMemo(() => {
    const activeCfg = billingSnapshot?.pricingConfig || pricingConfig;
    if (isLifetimeOwner || billingSnapshot?.tenant?.isLifetime) {
      const t = billingSnapshot?.tenant;
      const email = activeStaff?.email || t?.ownerEmail || SUPER_ADMIN_EMAIL;
      return {
        plan: 'premium',
        monthlyPriceKes: getPlanCyclePriceKes('premium', 'monthly', activeCfg),
        cyclePriceKes: 0,
        billingCycle: 'annual',
        status: 'active',
        suspended: false,
        isLifetime: true,
        gracePeriodDays: Number(activeCfg.gracePeriodDays || 0),
        billingEmail: email,
        mpesaPhone: t?.phone || subscription?.mpesaPhone || '',
        lastPaymentRef: t?.lastPaymentRef || 'LIFETIME-OWNER-ACCESS',
        startDate: t?.startDate || toLocalDateKey(new Date()),
        expiryDate: LIFETIME_EXPIRY_DATE,
        nextBillingDate: LIFETIME_EXPIRY_DATE,
        daysRemaining: 99999,
        reminderStage: null,
        updatedByUid: activeStaff?.uid,
        updatedAt: t?.updatedAt,
      };
    }
    if (billingSnapshot?.tenant) {
      const t = billingSnapshot.tenant;
      const cycle = normalizeBillingCycle(t.billingCycle);
      return {
        plan: t.plan,
        monthlyPriceKes: getPlanCyclePriceKes(t.plan, 'monthly', activeCfg),
        cyclePriceKes: t.cyclePriceKes || getPlanCyclePriceKes(t.plan, cycle, activeCfg),
        billingCycle: cycle,
        status: t.status,
        suspended: Boolean(t.suspended),
        isLifetime: Boolean(t.isLifetime),
        gracePeriodDays: Number(activeCfg.gracePeriodDays || 0),
        billingEmail: t.ownerEmail,
        mpesaPhone: t.phone || '',
        lastPaymentRef: t.lastPaymentRef || '',
        startDate: t.startDate,
        expiryDate: t.expiryDate,
        nextBillingDate: t.expiryDate,
        daysRemaining: t.daysRemaining,
        reminderStage: billingSnapshot.reminderStage,
        updatedByUid: activeStaff?.uid,
        updatedAt: t.updatedAt,
      };
    }
    return subscription;
  }, [billingSnapshot, subscription, pricingConfig, activeStaff?.uid, activeStaff?.email, isLifetimeOwner]);

  const effectiveOnlineSubscription: OnlineSubscription | null = useMemo(() => {
    const t = billingSnapshot?.tenant;
    const businessName = settings.pharmacyName || 'Insight Store';
    if (isLifetimeOwner || t?.insightOnlineLifetime || isLifetimeExpiry(t?.insightOnlineExpiryDate)) {
      return {
        businessId: activeBusinessId,
        businessName,
        monthlyPriceKes: 0,
        status: 'active',
        startDate: onlineSubscription?.startDate || t?.startDate || toLocalDateKey(new Date()),
        expiryDate: LIFETIME_EXPIRY_DATE,
        lastPaymentRef: isLifetimeOwner ? 'LIFETIME-OWNER-ACCESS' : 'LIFETIME-ADMIN-GRANT',
        paymentHistory: onlineSubscription?.paymentHistory || [],
        updatedAtIso: onlineSubscription?.updatedAtIso || new Date().toISOString(),
        updatedByUid: activeStaff?.uid,
      };
    }
    if (t?.insightOnlineStatus === 'suspended') {
      return {
        businessId: activeBusinessId,
        businessName,
        monthlyPriceKes: 3000,
        status: 'suspended',
        startDate: onlineSubscription?.startDate,
        expiryDate: t.insightOnlineExpiryDate || onlineSubscription?.expiryDate,
        lastPaymentRef: 'ADMIN-REVOKED',
        paymentHistory: onlineSubscription?.paymentHistory || [],
        updatedAtIso: t.updatedAt || new Date().toISOString(),
        updatedByUid: activeStaff?.uid,
      };
    }
    if (t?.insightOnlineStatus === 'active' && t.insightOnlineExpiryDate) {
      const fsExp = onlineSubscription?.expiryDate || '';
      if (!fsExp || t.insightOnlineExpiryDate > fsExp) {
        return {
          businessId: activeBusinessId,
          businessName,
          monthlyPriceKes: 3000,
          status: 'active',
          startDate: onlineSubscription?.startDate || toLocalDateKey(new Date()),
          expiryDate: t.insightOnlineExpiryDate,
          lastPaymentRef: onlineSubscription?.lastPaymentRef || 'ADMIN-GRANT',
          paymentHistory: onlineSubscription?.paymentHistory || [],
          updatedAtIso: t.updatedAt || new Date().toISOString(),
          updatedByUid: activeStaff?.uid,
        };
      }
    }
    return onlineSubscription;
  }, [billingSnapshot?.tenant, onlineSubscription, activeBusinessId, settings.pharmacyName, isLifetimeOwner, activeStaff?.uid]);

  const effectiveReminderStage: ExpiryReminderStage = useMemo(() => {
    if (!effectiveSubscription || effectiveSubscription.isLifetime) return null;
    if (billingSnapshot?.reminderStage !== undefined) return billingSnapshot.reminderStage;
    return getExpiryNotificationStage({
      expiryDate: effectiveSubscription.expiryDate || effectiveSubscription.nextBillingDate,
      status: effectiveSubscription.status,
      gracePeriodDays: effectiveSubscription.gracePeriodDays ?? pricingConfig.gracePeriodDays,
      suspended: effectiveSubscription.suspended,
    });
  }, [effectiveSubscription, billingSnapshot, pricingConfig.gracePeriodDays]);

  const canMultiBranch = effectiveSubscription
    ? hasFeatureAccess(effectiveSubscription, 'multi_branch')
    : true;
  const canManageShifts = effectiveSubscription
    ? hasFeatureAccess(effectiveSubscription, 'shift_management')
    : true;

  // Automated Expiry Reminder Alerts (7d, 3d, 2d, 1d, 0d, expired) -> Business owner notification + optional email
  useEffect(() => {
    if (!activeStaff?.active || !effectiveSubscription || !effectiveReminderStage) return;
    if (activeStaff.role !== 'admin' && !isBootstrapAdminUser) return;
    const expiryDate = effectiveSubscription.expiryDate || effectiveSubscription.nextBillingDate || 'none';
    const stageKey = `sub_${effectiveReminderStage}_${expiryDate}`;
    const storageKey = `insight_${activeBusinessId}_${activeStaff.uid}_${stageKey}`;
    if (lastExpiryNotifKeyRef.current === storageKey) return;
    lastExpiryNotifKeyRef.current = storageKey;

    let alreadyLoggedLocal = false;
    try {
      alreadyLoggedLocal = localStorage.getItem(storageKey) === '1';
    } catch {
      alreadyLoggedLocal = false;
    }
    const alreadyInFirestore = notifications.some(
      (n) => n.category === 'subscription_expiry' && n.entityId === stageKey
    );

    const normPlan = normalizePlanId(effectiveSubscription.plan);
    const planName = PLAN_CATALOG[normPlan].name;
    const isTrial = String(effectiveSubscription.lastPaymentRef || '')
      .toUpperCase()
      .includes('FREE-TRIAL');
    const subjectLabel = isTrial ? 'Free Trial' : planName;
    const activeCycle = normalizeBillingCycle(effectiveSubscription.billingCycle);
    const cyclePrice = getPlanCyclePriceKes(normPlan, activeCycle, pricingConfig);
    const daysLeft = computeDaysRemaining(expiryDate);
    const title =
      effectiveReminderStage === 'expired'
        ? `${subjectLabel} Expired`
        : effectiveReminderStage === '0d'
        ? `${subjectLabel} Ends Today (${expiryDate})`
        : effectiveReminderStage === '1d'
        ? `${subjectLabel} Ends Tomorrow (1 Day Left)`
        : effectiveReminderStage === '2d'
        ? `${subjectLabel} Ends in 2 Days`
        : effectiveReminderStage === '3d'
        ? `${subjectLabel} Ends in 3 Days`
        : `${subjectLabel} Renews in ${Math.max(0, daysLeft)} Days`;
    const message =
      effectiveReminderStage === 'expired'
        ? `Your ${subjectLabel} ended on ${expiryDate}. Complete payment inside Billing & Plans to unlock POS sales and reports (your business data is safely preserved).`
        : `Your ${subjectLabel} ends on ${expiryDate}. ${CYCLE_LABELS[activeCycle]} plan is ${cyclePrice.toLocaleString()} KES — pay now inside Billing & Plans to avoid interruption.`;

    if (!alreadyLoggedLocal && !alreadyInFirestore && !isOffline && firebaseUser) {
      try {
        localStorage.setItem(storageKey, '1');
      } catch {
        // Ignore storage error
      }
      const notifId = generateDocId('ntf');
      void setDoc(scopedDoc(db, 'notifications', notifId, activeBusinessId), {
        category: 'subscription_expiry',
        severity:
          effectiveReminderStage === 'expired' ||
          effectiveReminderStage === '0d' ||
          effectiveReminderStage === '1d' ||
          effectiveReminderStage === '2d'
            ? 'critical'
            : 'warning',
        title,
        message,
        entityId: stageKey,
        branchId: MAIN_BRANCH_ID,
        readByUids: [],
        createdByUid: activeStaff.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }).catch(() => {});

      const targetEmail = (effectiveSubscription.billingEmail || activeStaff.email || '').trim();
      if (targetEmail) {
        void fetch('/api/email/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            to: targetEmail,
            subject: `${settings.pharmacyName}: ${title}`,
            text: `${message}\n\nOpen Billing & Plans inside Insight POS to pay via M-Pesa STK Push or Paystack.`,
            brandName: settings.pharmacyName,
            brandSubtitle: settings.branchName,
            logoUrl: sanitizeProductPhotoUrl(settings.logoUrl),
          }),
        }).catch(() => {});
      }
    }
  }, [
    activeBusinessId,
    activeStaff?.active,
    activeStaff?.uid,
    activeStaff?.email,
    effectiveSubscription,
    effectiveReminderStage,
    notifications,
    pricingConfig,
    isOffline,
    firebaseUser,
    settings.pharmacyName,
    settings.branchName,
    settings.logoUrl,
  ]);

  useEffect(() => {
    if (!activeStaff) return;
    if (!canMultiBranch) {
      const assigned = resolveBranchId(activeStaff.branchId);
      if (activeBranchId !== assigned) {
        setActiveBranchId(assigned);
      }
    } else if (activeStaff.role === 'cashier') {
      const assigned = resolveBranchId(activeStaff.branchId);
      if (activeBranchId !== assigned) {
        setActiveBranchId(assigned);
      }
    } else if (
      activeBranchId !== 'all' &&
      !availableBranches.some((b) => b.id === activeBranchId)
    ) {
      setActiveBranchId(availableBranches[0]?.id || MAIN_BRANCH_ID);
    }
  }, [activeStaff, canMultiBranch, activeBranchId, availableBranches, setActiveBranchId]);

  const operationalBranchId =
    activeBranchId === 'all' ? availableBranches[0]?.id || MAIN_BRANCH_ID : activeBranchId;
  const operationalBranchName =
    availableBranches.find((b) => b.id === operationalBranchId)?.name ||
    settings.branchName ||
    'Main Branch';

  const branchScopedBatches = useMemo(
    () => batches.filter((b) => matchesBranchFilter(b.branchId, activeBranchId)),
    [batches, activeBranchId]
  );

  const activeShift = useMemo(
    () =>
      shifts.find((s) => s.status === 'open' && s.staffUid === activeStaff?.uid) || null,
    [shifts, activeStaff?.uid]
  );

  // Counters for sidebar & Centralized Notifications Centre
  const pendingRxCount = useMemo(
    () => prescriptions.filter((r) => r.status === 'pending').length,
    [prescriptions]
  );

  const lowStockItems = useMemo(() => {
    const items: Array<{ product: Product; sellable: number }> = [];
    for (const prod of products) {
      if (!prod.active) continue;
      const sellable = getFefoBatches(prod.id, branchScopedBatches).reduce(
        (s, b) => s + b.qtyRemaining,
        0
      );
      if (sellable <= prod.reorderLevel) {
        items.push({ product: prod, sellable });
      }
    }
    return items.sort((a, b) => a.sellable - b.sellable);
  }, [products, branchScopedBatches]);

  useEffect(() => {
    if (!dataLoading && activeStaff?.active && !initialLowStockNotifiedRef.current && products.length > 0) {
      initialLowStockNotifiedRef.current = true;
      if (lowStockItems.length > 0) {
        notify(
          `Low stock notification: ${lowStockItems.length} item(s) at or below reorder level.`,
          'info'
        );
      }
    }
  }, [dataLoading, activeStaff?.active, products.length, lowStockItems.length, notify]);

  const inventoryAlertCount = useMemo(() => {
    let alerts = 0;
    for (const b of branchScopedBatches) {
      if (b.qtyRemaining <= 0) continue;
      const tier = getExpiryTier(b.expiryDate, settings.expiryAlertDays);
      if (tier === 'critical' || tier === 'expired') alerts++;
    }
    return alerts + lowStockItems.length;
  }, [branchScopedBatches, settings.expiryAlertDays, lowStockItems.length]);

  interface CentralAlertItem {
    id: string;
    group: 'stock' | 'expiry' | 'payments' | 'suppliers' | 'shifts';
    severity: 'critical' | 'warning' | 'info';
    title: string;
    detail: string;
    badge: string;
    unread: boolean;
    persistedId?: string;
    product?: Product;
    targetNav: NavSection;
    inventoryTab?: 'low_stock' | 'expiring';
  }

  const centralAlerts = useMemo<CentralAlertItem[]>(() => {
    const list: CentralAlertItem[] = [];
    const dismissedSet = new Set(dismissedAlertIds);
    const productMap = new Map(products.map((p) => [p.id, p]));

    // 1. Stock Alerts
    for (const item of lowStockItems.slice(0, 10)) {
      const id = `live_stock_${item.product.id}`;
      list.push({
        id,
        group: 'stock',
        severity: item.sellable === 0 ? 'critical' : 'warning',
        title: item.product.brandName,
        detail: `Reorder threshold ${item.product.reorderLevel}`,
        badge: item.sellable === 0 ? 'OUT OF STOCK' : `${item.sellable} left`,
        unread: !dismissedSet.has(id),
        product: item.product,
        targetNav: 'inventory',
        inventoryTab: 'low_stock',
      });
    }

    // 2. Expiry Alerts (<= 30 days or Expired)
    for (const b of branchScopedBatches) {
      if (b.qtyRemaining <= 0) continue;
      const days = daysUntilExpiry(b.expiryDate);
      if (days > 30) continue;
      const prod = productMap.get(b.productId);
      if (!prod) continue;
      const id = `live_exp_${b.id}`;
      list.push({
        id,
        group: 'expiry',
        severity: days <= 0 ? 'critical' : 'warning',
        title: `${prod.brandName} · Batch ${b.batchNumber}`,
        detail: days <= 0 ? `Expired (${b.expiryDate})` : `Expires in ${days}d (${b.expiryDate})`,
        badge: days <= 0 ? 'EXPIRED' : `${days}d`,
        unread: !dismissedSet.has(id),
        product: prod,
        targetNav: 'inventory',
        inventoryTab: 'expiring',
      });
    }

    // 3. Payment Failed / Pending M-Pesa Alerts
    for (const tx of mpesaTransactions.slice(0, 20)) {
      if (tx.status === 'completed') continue;
      const id = `live_mpesa_${tx.id}`;
      list.push({
        id,
        group: 'payments',
        severity: tx.status === 'failed' ? 'critical' : 'warning',
        title: `M-Pesa ${tx.status.toUpperCase()} · ${tx.accountReference}`,
        detail: `${tx.phone} · ${formatKES(tx.amount)}`,
        badge: tx.status.toUpperCase(),
        unread: !dismissedSet.has(id),
        targetNav: 'analytics',
      });
    }

    // 4. Unpaid Supplier PO Balances (Pharmacist/Admin)
    if (activeStaff && (activeStaff.role === 'admin' || activeStaff.role === 'pharmacist')) {
      for (const po of purchaseOrders) {
        if (po.status === 'cancelled') continue;
        const bal = Math.max(0, Number(po.totalCost || 0) - Number(po.paidAmount || 0));
        if (bal <= 0) continue;
        const id = `live_po_bal_${po.id}`;
        list.push({
          id,
          group: 'suppliers',
          severity: 'warning',
          title: `${po.supplierName} · ${po.poNumber}`,
          detail: `Outstanding supplier balance`,
          badge: formatKES(bal),
          unread: !dismissedSet.has(id),
          targetNav: 'suppliers',
        });
      }
    }

    // 5. Long-Open Shift Reminder (> 12h)
    if (activeShift) {
      const opened = parseTimestamp(activeShift.openedAt);
      if (opened && Date.now() - opened.getTime() > 12 * 60 * 60 * 1000) {
        const id = `live_shift_${activeShift.id}`;
        list.push({
          id,
          group: 'shifts',
          severity: 'warning',
          title: 'Open Register Shift Reminder',
          detail: `Shift opened ${Math.round((Date.now() - opened.getTime()) / 3600000)}h ago — remember cash-up.`,
          badge: 'SHIFT',
          unread: !dismissedSet.has(id),
          targetNav: 'shifts',
        });
      }
    }

    // 5b. Subscription Expiry Alert (7d / 3d / 1d / 0d / expired)
    if (effectiveSubscription && effectiveReminderStage) {
      const planSpec = PLAN_CATALOG[normalizePlanId(effectiveSubscription.plan)];
      const expDate = effectiveSubscription.expiryDate || effectiveSubscription.nextBillingDate;
      const daysLeft = computeDaysRemaining(expDate);
      const id = `live_sub_${effectiveReminderStage}_${expDate}`;
      list.push({
        id,
        group: 'payments',
        severity:
          effectiveReminderStage === 'expired' ||
          effectiveReminderStage === '0d' ||
          effectiveReminderStage === '1d'
            ? 'critical'
            : 'warning',
        title:
          effectiveReminderStage === 'expired'
            ? `${planSpec.name} Expired`
            : `${planSpec.name} Renewal Due`,
        detail:
          effectiveReminderStage === 'expired'
            ? `Expired on ${expDate} — renew to keep operating`
            : daysLeft === 0
            ? `Expires today (${expDate})`
            : `Expires in ${daysLeft} day(s) on ${expDate}`,
        badge: effectiveReminderStage === 'expired' ? 'EXPIRED' : `${Math.max(0, daysLeft)}D LEFT`,
        unread: !dismissedSet.has(id),
        targetNav: 'billing',
      });
    }

    // 6. Persisted Firestore Notifications (Stock adjustments, PO updates, Subscription alerts)
    for (const rec of notifications.slice(0, 20)) {
      if (!matchesBranchFilter(rec.branchId, activeBranchId)) continue;
      const group: CentralAlertItem['group'] =
        rec.category === 'low_stock' || rec.category === 'stock_adjustment'
          ? 'stock'
          : rec.category === 'expiry'
          ? 'expiry'
          : rec.category === 'payment_failed' || rec.category === 'subscription_expiry'
          ? 'payments'
          : rec.category === 'supplier_balance' || rec.category === 'purchase_order'
          ? 'suppliers'
          : 'shifts';
      const isRead = activeStaff ? rec.readByUids.includes(activeStaff.uid) : true;
      list.push({
        id: `doc_${rec.id}`,
        persistedId: rec.id,
        group,
        severity: rec.severity,
        title: rec.title,
        detail: rec.message,
        badge: rec.category.replace(/_/g, ' ').toUpperCase(),
        unread: !isRead,
        targetNav:
          rec.category === 'subscription_expiry'
            ? 'billing'
            : group === 'suppliers'
            ? 'suppliers'
            : group === 'shifts'
            ? 'shifts'
            : group === 'payments'
            ? 'analytics'
            : 'inventory',
      });
    }

    return list;
  }, [
    dismissedAlertIds,
    products,
    lowStockItems,
    branchScopedBatches,
    mpesaTransactions,
    activeStaff,
    purchaseOrders,
    activeShift,
    effectiveSubscription,
    effectiveReminderStage,
    notifications,
    activeBranchId,
  ]);

  const unreadAlertsCount = useMemo(
    () => centralAlerts.filter((a) => a.unread).length,
    [centralAlerts]
  );

  const filteredCentralAlerts = useMemo(
    () =>
      notifFilter === 'all'
        ? centralAlerts
        : centralAlerts.filter((a) => a.group === notifFilter),
    [centralAlerts, notifFilter]
  );

  const handleMarkAllAlertsRead = async () => {
    setDismissedAlertIds(Array.from(new Set(centralAlerts.map((a) => a.id))));
    if (!activeStaff || isOffline) return;
    const unreadDocs = notifications.filter(
      (n) => !n.readByUids.includes(activeStaff.uid)
    );
    if (unreadDocs.length === 0) return;
    try {
      const wb = writeBatch(db);
      const now = serverTimestamp();
      for (const n of unreadDocs.slice(0, 25)) {
        wb.update(scopedDoc(db, 'notifications', n.id, activeBusinessId), {
          readByUids: Array.from(new Set([...n.readByUids, activeStaff.uid])).slice(0, 100),
          updatedAt: now,
        });
      }
      await wb.commit();
    } catch {
      // Non-fatal
    }
  };

  const headerSearchResults = useMemo(() => {
    const q = headerSearchQuery.trim();
    if (!q) return [];
    return products
      .filter((p) => p.active && matchesMedicineQuery(p, q))
      .slice(0, 8);
  }, [products, headerSearchQuery]);

  const stateRef = useRef({
    settings,
    etimsConfig,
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
  });
  stateRef.current = {
    settings,
    etimsConfig,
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

  const handleQueueOfflineOp = useCallback(
    (op: OfflineQueuedOp, saleToPrint?: Sale) => {
      const nextQueue = enqueueOfflineOp(op, activeBusinessId);
      setOfflineQueue(nextQueue);

      if (
        op.type === 'settings_update' &&
        (op.personalDisplayName || op.personalPhotoUrl !== undefined) &&
        activeStaff
      ) {
        const patch: Partial<StaffMember> = {
          ...(op.personalDisplayName ? { displayName: op.personalDisplayName } : {}),
          ...(op.personalPhotoUrl !== undefined ? { photoUrl: op.personalPhotoUrl } : {}),
        };
        if (offlineStaffProfile) {
          setOfflineStaffProfile({ ...offlineStaffProfile, ...patch });
        }
        if (staffProfile) {
          setStaffProfile({ ...staffProfile, ...patch });
        }
      }

      if (saleToPrint) {
        setPrintSale(saleToPrint);
        notify(
          `Offline Mode: Receipt ${saleToPrint.receiptNumber} queued locally for sync.`,
          'info'
        );
      }
    },
    [activeBusinessId, activeStaff, offlineStaffProfile, staffProfile, setOfflineStaffProfile, notify]
  );

  const handleQueueOfflineSale = useCallback(
    (op: QueuedSaleOp, completedSale: Sale) => {
      handleQueueOfflineOp(op, completedSale);
    },
    [handleQueueOfflineOp]
  );

  // Sync queued offline shifts, sales & basic operational changes in FIFO order once connected to Firestore
  const syncOfflineQueue = useCallback(async () => {
    const targetBusinessId = activeBusinessId;
    if (syncingRef.current || isOffline || !firebaseUser || !staffProfile?.active) return;
    const queue = await hydrateOfflineQueueFromIdb(targetBusinessId);
    if (queue.length === 0) return;

    syncingRef.current = true;
    setSyncingQueue(true);
    let syncedCount = 0;
    const remaining: OfflineQueuedOp[] = [];
    const isPharmacist =
      staffProfile.role === 'admin' ||
      staffProfile.role === 'pharmacist' ||
      staffProfile.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();

    for (let i = 0; i < queue.length; i++) {
      const op = queue[i];
      try {
        const now = serverTimestamp();

        if (op.type === 'shift_open') {
          const shiftRef = scopedDoc(db, 'shifts', op.shiftId, targetBusinessId);
          const shiftSnap = await getDoc(shiftRef);
          if (!shiftSnap.exists()) {
            await setDoc(shiftRef, {
              staffUid: staffProfile.uid,
              staffName: sanitizeString(op.staffName || staffProfile.displayName, BLUEPRINT_LIMITS.displayNameMax),
              ...(op.branchId
                ? {
                    branchId: op.branchId,
                    branchName: sanitizeString(op.branchName || 'Main Branch', BLUEPRINT_LIMITS.branchNameMax),
                  }
                : {}),
              openingFloat: op.openingFloat,
              expectedCash: op.openingFloat,
              cashSales: 0,
              mpesaSales: 0,
              cardSales: 0,
              insuranceSales: 0,
              salesCount: 0,
              status: 'open',
              openedAt: now,
              updatedAt: now,
            });
          }
          syncedCount++;
        } else if (op.type === 'shift_close') {
          const isOwnerAdmin =
            staffProfile.role === 'admin' ||
            staffProfile.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();
          if (!isOwnerAdmin) {
            notify('Pending shift close requires Business Owner sign-in to finalize.', 'info');
            remaining.push(op);
            continue;
          }
          const shiftRef = scopedDoc(db, 'shifts', op.shiftId, targetBusinessId);
          const shiftSnap = await getDoc(shiftRef);
          if (shiftSnap.exists() && shiftSnap.data()?.status === 'open') {
            await updateDoc(shiftRef, {
              countedCash: op.countedCash,
              variance: op.variance,
              notes: sanitizeString(op.notes || '', 300),
              status: 'closed',
              closedAt: now,
              updatedAt: now,
            });
          }
          syncedCount++;
        } else if (op.type === 'sale') {
          const saleRef = scopedDoc(db, 'sales', op.saleId, targetBusinessId);
          const saleSnap = await getDoc(saleRef);
          if (saleSnap.exists()) {
            syncedCount++;
            continue;
          }

          const wb = writeBatch(db);

          const salePayload: Record<string, unknown> = {
            receiptNumber: op.receiptNumber,
            shiftId: op.shiftId,
            cashierUid: staffProfile.uid,
            cashierName: sanitizeString(op.cashierName || staffProfile.displayName, BLUEPRINT_LIMITS.displayNameMax),
            ...(op.branchId
              ? {
                  branchId: op.branchId,
                  branchName: sanitizeString(op.branchName || 'Main Branch', BLUEPRINT_LIMITS.branchNameMax),
                }
              : {}),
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
            createdAt: now,
            updatedAt: now,
          };
          if (op.patientId) {
            salePayload.patientId = op.patientId;
            salePayload.patientName = op.patientName || '';
          }
          if (op.rxId) {
            salePayload.rxId = op.rxId;
          }
          wb.set(saleRef, salePayload);

          if (op.addMpesa > 0) {
            const mpesaTxId = generateDocId('mpx');
            wb.set(scopedDoc(db, 'mpesaTransactions', mpesaTxId, targetBusinessId), {
              checkoutRequestId: op.stkCheckoutId || `POS-${op.receiptNumber}`,
              phone: op.mpesaPhone || '254700000000',
              amount: Number(op.addMpesa.toFixed(2)),
              accountReference: op.receiptNumber,
              purpose: 'pos_sale',
              mpesaReceiptNumber: (op.mpesaRef || '').slice(0, 60),
              status: 'completed',
              createdByUid: staffProfile.uid,
              createdAt: now,
              updatedAt: now,
            });
          }

          for (const ded of op.batchDeductions) {
            const batchRef = scopedDoc(db, 'batches', ded.batchId, targetBusinessId);
            const batchSnap = await getDoc(batchRef);
            if (batchSnap.exists() && batchSnap.data()?.status === 'active') {
              const liveQty = Number(batchSnap.data()?.qtyRemaining ?? 0);
              const soldForBatch = op.items
                .filter((it) => it.batchId === ded.batchId)
                .reduce((s, it) => s + it.qty, 0);
              const newQty = Math.max(0, Number((liveQty - soldForBatch).toFixed(2)));
              if (newQty < liveQty) {
                wb.update(batchRef, {
                  qtyRemaining: newQty,
                  updatedAt: now,
                });
              }
            }
          }

          const shiftRef = scopedDoc(db, 'shifts', op.shiftId, targetBusinessId);
          const shiftSnap = await getDoc(shiftRef);
          if (shiftSnap.exists() && shiftSnap.data()?.status === 'open') {
            const sData = shiftSnap.data();
            wb.update(shiftRef, {
              expectedCash: Number(((sData?.expectedCash || 0) + op.addCash).toFixed(2)),
              cashSales: Number(((sData?.cashSales || 0) + op.addCash).toFixed(2)),
              mpesaSales: Number(((sData?.mpesaSales || 0) + op.addMpesa).toFixed(2)),
              cardSales: Number(((sData?.cardSales || 0) + op.addCard).toFixed(2)),
              insuranceSales: Number(((sData?.insuranceSales || 0) + op.addInsurance).toFixed(2)),
              salesCount: Number(sData?.salesCount || 0) + 1,
              updatedAt: now,
            });
          }

          if (op.patientId) {
            const patRef = scopedDoc(db, 'patients', op.patientId, targetBusinessId);
            const patSnap = await getDoc(patRef);
            if (patSnap.exists()) {
              const patData = patSnap.data();
              const currPts = Math.max(0, Math.floor(Number(patData?.loyaltyPoints || 0)));
              const nextPts = Math.max(
                0,
                currPts - (op.loyaltyPointsRedeemed || 0) + (op.loyaltyPointsEarned || 0)
              );
              const nextSpend = Number((Number(patData?.lifetimeSpend || 0) + op.grandTotal).toFixed(2));
              wb.update(patRef, {
                loyaltyPoints: nextPts,
                lifetimeSpend: nextSpend,
                loyaltyTier: computeLoyaltyTier(nextSpend, stateRef.current.settings),
                updatedAt: now,
              });
            }
          }

          if (op.rxId) {
            const rxRef = scopedDoc(db, 'prescriptions', op.rxId, targetBusinessId);
            const rxSnap = await getDoc(rxRef);
            if (rxSnap.exists() && rxSnap.data()?.status === 'verified') {
              wb.update(rxRef, {
                status: 'dispensed',
                saleId: op.saleId,
                updatedAt: now,
              });
            }
          }

          await wb.commit();
          if (op.etims?.status === 'queued_offline') {
            try {
              const etimsRes = await fetch('/api/etims/submit-sale', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  receiptNumber: op.receiptNumber,
                  buyerPin: op.etims.buyerPin,
                  buyerName: op.patientName || 'Walk-in Customer',
                  cashierName: op.cashierName || staffProfile.displayName,
                  paymentMethod: op.payments?.[0]?.method || 'cash',
                  industryId: stateRef.current.settings.industryId,
                  items: op.items,
                  credentials: {
                    etimsEnabled: Boolean(
                      stateRef.current.etimsConfig?.etimsEnabled ??
                        stateRef.current.settings.etimsEnabled
                    ),
                    etimsEnv:
                      stateRef.current.etimsConfig?.etimsEnv ||
                      stateRef.current.settings.etimsEnv ||
                      'sandbox',
                    tin:
                      stateRef.current.etimsConfig?.tin ||
                      stateRef.current.settings.kraPin ||
                      '',
                    bhfId:
                      stateRef.current.etimsConfig?.bhfId ||
                      stateRef.current.settings.etimsBhfId ||
                      '00',
                    deviceSerial: stateRef.current.etimsConfig?.deviceSerial || '',
                    cmcKey: stateRef.current.etimsConfig?.cmcKey || '',
                    scuId:
                      stateRef.current.etimsConfig?.scuId ||
                      stateRef.current.settings.etimsScuId ||
                      '',
                  },
                }),
              });
              const etimsJson = (await etimsRes.json().catch(() => null)) as
                | ({ configured?: boolean; fiscalized?: boolean } & Partial<SaleEtimsRecord>)
                | null;
              if (etimsJson && etimsJson.status) {
                await updateDoc(saleRef, {
                  etims: {
                    status: etimsJson.status,
                    env: etimsJson.env || op.etims.env || 'sandbox',
                    invcNo: etimsJson.invcNo,
                    ...(etimsJson.cuInvoiceNo ? { cuInvoiceNo: etimsJson.cuInvoiceNo } : {}),
                    ...(etimsJson.rcptSign ? { rcptSign: etimsJson.rcptSign } : {}),
                    ...(etimsJson.intrlData ? { intrlData: etimsJson.intrlData } : {}),
                    ...(etimsJson.sdcDateTime ? { sdcDateTime: etimsJson.sdcDateTime } : {}),
                    ...(etimsJson.scuId ? { scuId: etimsJson.scuId } : {}),
                    ...(etimsJson.bhfId ? { bhfId: etimsJson.bhfId } : {}),
                    ...(etimsJson.qrUrl ? { qrUrl: etimsJson.qrUrl } : {}),
                    ...(op.etims.buyerPin ? { buyerPin: op.etims.buyerPin } : {}),
                    ...(etimsJson.totTaxblAmt !== undefined ? { totTaxblAmt: etimsJson.totTaxblAmt } : {}),
                    ...(etimsJson.totTaxAmt !== undefined ? { totTaxAmt: etimsJson.totTaxAmt } : {}),
                    ...(etimsJson.errorMessage ? { errorMessage: etimsJson.errorMessage } : {}),
                    ...(etimsJson.submittedAt ? { submittedAt: etimsJson.submittedAt } : {}),
                  },
                  updatedAt: serverTimestamp(),
                });
              }
            } catch {
              // Non-blocking: receipt stays queued/pending for manual retry
            }
          }
          syncedCount++;
        } else if (op.type === 'sale_refund') {
          const saleRef = scopedDoc(db, 'sales', op.saleId, targetBusinessId);
          const saleSnap = await getDoc(saleRef);
          if (saleSnap.exists() && saleSnap.data()?.status !== 'refunded') {
            const saleData = saleSnap.data() as Omit<Sale, 'id'>;
            const wb = writeBatch(db);
            wb.update(saleRef, { status: 'refunded', updatedAt: now });
            if (saleData.shiftId) {
              const shiftRef = scopedDoc(db, 'shifts', saleData.shiftId, targetBusinessId);
              const shiftSnap = await getDoc(shiftRef);
              if (shiftSnap.exists() && shiftSnap.data()?.status === 'open') {
                const shiftData = shiftSnap.data() as Shift;
                wb.update(shiftRef, {
                  ...computeShiftTotalsAfterRefund(shiftData, saleData.payments || []),
                  updatedAt: now,
                });
              }
            }
            if (op.restockOnRefund && isPharmacist) {
              const restockMap = new Map<string, { qty: number; productName: string }>();
              for (const item of saleData.items || []) {
                const prev = restockMap.get(item.batchId);
                restockMap.set(item.batchId, {
                  qty: (prev?.qty || 0) + item.qty,
                  productName: item.name,
                });
              }
              for (const [batchId, info] of restockMap.entries()) {
                const batchRef = scopedDoc(db, 'batches', batchId, targetBusinessId);
                const batchSnap = await getDoc(batchRef);
                if (batchSnap.exists() && batchSnap.data()?.status !== 'expired') {
                  const bData = batchSnap.data();
                  const liveQty = Number(bData?.qtyRemaining || 0);
                  const qtyReceived = Number(bData?.qtyReceived || liveQty);
                  const nextQty = Math.min(qtyReceived, Number((liveQty + info.qty).toFixed(2)));
                  const actualDelta = Number((nextQty - liveQty).toFixed(2));
                  if (actualDelta > 0) {
                    wb.update(batchRef, { qtyRemaining: nextQty, updatedAt: now });
                    wb.set(scopedDoc(db, 'stockAdjustments', generateDocId('adj'), targetBusinessId), {
                      productId: bData?.productId,
                      productName: sanitizeString(info.productName, 140),
                      batchId,
                      batchNumber: String(bData?.batchNumber || 'BATCH'),
                      ...(bData?.branchId
                        ? {
                            branchId: String(bData.branchId),
                            branchName: sanitizeString(String(bData.branchName || 'Main Branch'), 100),
                          }
                        : {}),
                      qtyDelta: actualDelta,
                      reason: 'return_restock',
                      notes: sanitizeString(`Refunded receipt ${op.receiptNumber}`, 300),
                      performedByUid: staffProfile.uid,
                      performedByName: sanitizeString(op.staffName || staffProfile.displayName, 120),
                      createdAt: now,
                    });
                  }
                }
              }
            }
            await wb.commit();
          }
          syncedCount++;
        } else if (op.type === 'patient_upsert') {
          const patRef = scopedDoc(db, 'patients', op.patientId, targetBusinessId);
          const patSnap = await getDoc(patRef);
          if (op.mode === 'create') {
            if (!patSnap.exists()) {
              await setDoc(patRef, {
                ...op.data,
                loyaltyPoints: 0,
                lifetimeSpend: 0,
                loyaltyTier: 'Bronze',
                createdByUid: staffProfile.uid,
                createdAt: now,
                updatedAt: now,
              });
            }
          } else if (patSnap.exists()) {
            if (isPharmacist) {
              await updateDoc(patRef, {
                fullName: op.data.fullName,
                phone: op.data.phone,
                email: op.data.email || '',
                customerRef: op.data.customerRef || '',
                dateOfBirth: op.data.dateOfBirth || '',
                gender: op.data.gender,
                insuranceProvider: op.data.insuranceProvider || '',
                insuranceMemberNo: op.data.insuranceMemberNo || '',
                kraPin: op.data.kraPin || '',
                allergies: op.data.allergies,
                chronicConditions: op.data.chronicConditions,
                notes: op.data.notes || '',
                updatedAt: now,
              });
            } else {
              await updateDoc(patRef, {
                phone: op.data.phone,
                email: op.data.email || '',
                insuranceProvider: op.data.insuranceProvider || '',
                insuranceMemberNo: op.data.insuranceMemberNo || '',
                kraPin: op.data.kraPin || '',
                updatedAt: now,
              });
            }
          }
          syncedCount++;
        } else if (op.type === 'product_upsert') {
          const prodRef = scopedDoc(db, 'products', op.productId, targetBusinessId);
          const prodSnap = await getDoc(prodRef);
          if (op.mode === 'create') {
            if (!prodSnap.exists()) {
              await setDoc(prodRef, {
                ...op.data,
                createdByUid: staffProfile.uid,
                createdAt: now,
                updatedAt: now,
              });
            }
          } else if (prodSnap.exists()) {
            await updateDoc(prodRef, {
              sku: op.data.sku,
              barcode: op.data.barcode,
              brandName: op.data.brandName,
              genericName: op.data.genericName,
              activeIngredient: op.data.activeIngredient,
              manufacturer: op.data.manufacturer,
              category: op.data.category,
              dosageForm: op.data.dosageForm,
              strength: op.data.strength,
              unitOfMeasure: op.data.unitOfMeasure,
              isRxRequired: op.data.isRxRequired,
              isControlled: op.data.isControlled,
              drugClass: op.data.drugClass,
              interactionTags: op.data.interactionTags,
              taxCategory: op.data.taxCategory,
              ...(op.data.etimsItemClsCd !== undefined
                ? { etimsItemClsCd: op.data.etimsItemClsCd }
                : {}),
              ...(op.data.etimsTaxTyCd ? { etimsTaxTyCd: op.data.etimsTaxTyCd } : {}),
              reorderLevel: op.data.reorderLevel,
              defaultSellingPrice: op.data.defaultSellingPrice,
              photoUrl: op.data.photoUrl,
              active: op.data.active,
              updatedAt: now,
            });
          }
          syncedCount++;
        } else if (op.type === 'batch_receive') {
          const batchRef = scopedDoc(db, 'batches', op.batchId, targetBusinessId);
          const batchSnap = await getDoc(batchRef);
          const wb = writeBatch(db);
          if (!batchSnap.exists()) {
            wb.set(batchRef, {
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
              createdByUid: staffProfile.uid,
              receivedAt: now,
              updatedAt: now,
            });
          }
          if (op.updatedProductPhotoUrl !== undefined) {
            const prodRef = scopedDoc(db, 'products', op.productId, targetBusinessId);
            const prodSnap = await getDoc(prodRef);
            if (prodSnap.exists()) {
              wb.update(prodRef, {
                photoUrl: op.updatedProductPhotoUrl,
                updatedAt: now,
              });
            }
          }
          await wb.commit();
          syncedCount++;
        } else if (op.type === 'stock_adjustment') {
          const adjRef = scopedDoc(db, 'stockAdjustments', op.adjId, targetBusinessId);
          const adjSnap = await getDoc(adjRef);
          if (!adjSnap.exists()) {
            const wb = writeBatch(db);
            const batchRef = scopedDoc(db, 'batches', op.batchId, targetBusinessId);
            const batchSnap = await getDoc(batchRef);
            if (batchSnap.exists()) {
              const liveQty = Number(batchSnap.data()?.qtyRemaining || 0);
              const qtyReceived = Number(batchSnap.data()?.qtyReceived || liveQty);
              const computedQty = Math.max(0, Math.min(qtyReceived, Number((liveQty + op.qtyDelta).toFixed(2))));
              wb.update(batchRef, {
                qtyRemaining: computedQty,
                status: op.nextBatchStatus,
                updatedAt: now,
              });
            }
            wb.set(adjRef, {
              productId: op.productId,
              productName: op.productName,
              batchId: op.batchId,
              batchNumber: op.batchNumber,
              branchId: op.branchId,
              branchName: op.branchName,
              qtyDelta: op.qtyDelta,
              reason: op.reason,
              notes: op.notes,
              performedByUid: staffProfile.uid,
              performedByName: sanitizeString(op.performedByName || staffProfile.displayName, 120),
              createdAt: now,
            });
            await wb.commit();
          }
          syncedCount++;
        } else if (op.type === 'supplier_create') {
          const supRef = scopedDoc(db, 'suppliers', op.supplierId, targetBusinessId);
          const supSnap = await getDoc(supRef);
          if (!supSnap.exists()) {
            await setDoc(supRef, {
              ...op.data,
              createdByUid: staffProfile.uid,
              createdAt: now,
              updatedAt: now,
            });
          }
          syncedCount++;
        } else if (op.type === 'po_create') {
          const poRef = scopedDoc(db, 'purchaseOrders', op.poId, targetBusinessId);
          const poSnap = await getDoc(poRef);
          if (!poSnap.exists()) {
            await setDoc(poRef, {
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
              createdByUid: staffProfile.uid,
              createdAt: now,
              updatedAt: now,
            });
          }
          syncedCount++;
        } else if (op.type === 'po_cancel') {
          const poRef = scopedDoc(db, 'purchaseOrders', op.poId, targetBusinessId);
          const poSnap = await getDoc(poRef);
          if (
            poSnap.exists() &&
            ['draft', 'ordered', 'partially_received'].includes(String(poSnap.data()?.status || ''))
          ) {
            await updateDoc(poRef, {
              items: op.items,
              totalCost: op.totalCost,
              expectedDate: op.expectedDate,
              notes: op.notes,
              status: 'cancelled',
              updatedAt: now,
            });
          }
          syncedCount++;
        } else if (op.type === 'po_receive_grn') {
          const poRef = scopedDoc(db, 'purchaseOrders', op.poId, targetBusinessId);
          const poSnap = await getDoc(poRef);
          if (
            poSnap.exists() &&
            ['ordered', 'partially_received'].includes(String(poSnap.data()?.status || ''))
          ) {
            const wb = writeBatch(db);
            wb.update(poRef, {
              items: op.nextItems,
              status: op.nextStatus,
              notes: op.notes,
              updatedAt: now,
              ...(op.allFullyReceived ? { receivedAt: now } : {}),
            });
            for (const b of op.batchesToCreate) {
              const batchRef = scopedDoc(db, 'batches', b.batchId, targetBusinessId);
              const batchSnap = await getDoc(batchRef);
              if (!batchSnap.exists()) {
                wb.set(batchRef, {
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
                  createdByUid: staffProfile.uid,
                  receivedAt: now,
                  updatedAt: now,
                });
              }
            }
            await wb.commit();
          }
          syncedCount++;
        } else if (op.type === 'supplier_payment') {
          const payRef = scopedDoc(db, 'supplierPayments', op.paymentId, targetBusinessId);
          const paySnap = await getDoc(payRef);
          if (!paySnap.exists()) {
            const wb = writeBatch(db);
            wb.set(payRef, {
              supplierId: op.supplierId,
              supplierName: op.supplierName,
              ...(op.poId ? { poId: op.poId, poNumber: op.poNumber || '' } : {}),
              amount: op.amount,
              paymentMethod: op.paymentMethod,
              reference: op.reference,
              dateStr: op.dateStr,
              notes: op.notes,
              branchId: op.branchId,
              recordedByUid: staffProfile.uid,
              recordedByName: sanitizeString(op.recordedByName || staffProfile.displayName, 120),
              createdAt: now,
            });
            if (op.poId) {
              const poRef = scopedDoc(db, 'purchaseOrders', op.poId, targetBusinessId);
              const poSnap = await getDoc(poRef);
              if (poSnap.exists() && poSnap.data()?.status !== 'cancelled') {
                const poData = poSnap.data();
                const nextPaid = Number((Number(poData?.paidAmount || 0) + op.amount).toFixed(2));
                const totalCost = Number(poData?.totalCost || 0);
                wb.update(poRef, {
                  paidAmount: nextPaid,
                  paymentStatus: nextPaid >= totalCost - 0.01 ? 'paid' : 'partial',
                  updatedAt: now,
                });
              }
            }
            await wb.commit();
          }
          syncedCount++;
        } else if (op.type === 'expense_create') {
          const expRef = scopedDoc(db, 'expenses', op.expenseId, targetBusinessId);
          const expSnap = await getDoc(expRef);
          if (!expSnap.exists()) {
            await setDoc(expRef, {
              title: op.title,
              category: op.category,
              amount: op.amount,
              paymentMethod: op.paymentMethod,
              dateStr: op.dateStr,
              notes: op.notes,
              branchId: op.branchId,
              branchName: op.branchName,
              recordedByUid: staffProfile.uid,
              recordedByName: sanitizeString(op.recordedByName || staffProfile.displayName, 120),
              createdAt: now,
              updatedAt: now,
            });
          }
          syncedCount++;
        } else if (op.type === 'settings_update') {
          const wb = writeBatch(db);
          if (staffProfile.role === 'admin' || staffProfile.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase()) {
            const { updatedAt: _omitUpdatedAt, ...cleanSettings } = op.settings;
            wb.set(scopedDoc(db, 'settings', 'store', targetBusinessId), {
              ...cleanSettings,
              currency: 'KES',
              updatedByUid: staffProfile.uid,
              updatedAt: now,
            });
          }
          if (op.personalDisplayName || op.personalPhotoUrl !== undefined) {
            const staffPatch: Record<string, unknown> = { updatedAt: now };
            if (op.personalDisplayName) {
              staffPatch.displayName = sanitizeString(
                op.personalDisplayName,
                BLUEPRINT_LIMITS.displayNameMax
              );
            }
            if (op.personalPhotoUrl !== undefined) {
              staffPatch.photoUrl = sanitizeProductPhotoUrl(op.personalPhotoUrl);
            }
            wb.update(doc(db, 'staff', staffProfile.uid), staffPatch);
          }
          await wb.commit();
          syncedCount++;
        }
      } catch (err) {
        if (!isNetworkOrOfflineError(err)) {
          notify(
            `Paused sync on queued ${op.type.replace(/_/g, ' ')}: ${
              err instanceof Error ? err.message : 'permission or validation error'
            }`,
            'error'
          );
        }
        remaining.push(...queue.slice(i));
        break;
      }
    }

    replaceOfflineQueue(remaining, targetBusinessId);
    if (hydratedBusinessRef.current === targetBusinessId) {
      setOfflineQueue(remaining);
    }
    syncingRef.current = false;
    setSyncingQueue(false);

    if (syncedCount > 0) {
      notify(`Synced ${syncedCount} queued record(s) to Firestore.`, 'success');
    }
  }, [activeBusinessId, isOffline, firebaseUser, staffProfile, notify]);

  useEffect(() => {
    if (!isOffline && firebaseUser && staffProfile?.active && offlineQueue.length > 0) {
      void syncOfflineQueue();
    }
  }, [isOffline, firebaseUser, staffProfile?.active, offlineQueue.length, syncOfflineQueue]);

  // Scheduled Daily Auto-Email Report Dispatch (checks every 60s when online & admin signed in)
  useEffect(() => {
    const cadence = settings.autoReportCadence || 'on_eod_close';
    const shouldSchedule =
      !isOffline &&
      Boolean(firebaseUser) &&
      staffProfile?.active &&
      staffProfile.role === 'admin' &&
      Boolean(settings.autoEmailReportsEnabled) &&
      (cadence === 'daily_scheduled' || cadence === 'both');

    if (!shouldSchedule) return;

    const checkAndDispatch = async () => {
      if (autoReportSendingRef.current) return;
      const now = new Date();
      const todayKey = toLocalDateKey(now);
      const currentHHMM = toLocalTimeHHMM(now);
      const targetTime = settings.autoReportTime || '20:00';
      const targetEmail = (settings.autoReportEmail || staffProfile?.email || '').trim().toLowerCase();

      if (
        !targetEmail ||
        settings.lastAutoReportDate === todayKey ||
        currentHHMM < targetTime
      ) {
        return;
      }

      autoReportSendingRef.current = true;
      try {
        const batchCostMap = new Map<string, number>();
        for (const b of batches) batchCostMap.set(b.id, b.costPrice);

        const todaySales = sales.filter((s) => {
          if (s.status === 'refunded') return false;
          const dt = parseTimestamp(s.createdAt);
          return dt ? toLocalDateKey(dt) === todayKey : false;
        });
        const todayExpenses = expenses.filter((e) => e.dateStr === todayKey);

        let revenue = 0;
        let cogs = 0;
        let vat = 0;
        let unitsSold = 0;
        for (const s of todaySales) {
          revenue += s.grandTotal;
          vat += s.vatTotal;
          for (const item of s.items) {
            const unitCost =
              Number(item.costPrice || 0) > 0
                ? Number(item.costPrice)
                : Number(batchCostMap.get(item.batchId) ?? 0);
            cogs += unitCost * item.qty;
            unitsSold += item.qty;
          }
        }
        const grossProfit = revenue - cogs;
        const expensesTotal = todayExpenses.reduce((sum, e) => sum + e.amount, 0);
        const netProfit = grossProfit - expensesTotal;

        const payload = buildReportEmailPayload({
          pharmacyName: settings.pharmacyName,
          branchName: settings.branchName,
          periodLabel: `Scheduled Daily Summary (${todayKey})`,
          dateSlug: todayKey,
          salesCount: todaySales.length,
          unitsSold,
          revenue,
          cogs,
          vat,
          grossProfit,
          expensesTotal,
          expensesCount: todayExpenses.length,
          netProfit,
          dailyGoal: settings.dailyRevenueGoal || 50000,
          topHighMargin: computeHighMarginProducts(products, batches, 5),
        });

        const res = await fetch('/api/email/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            to: targetEmail,
            subject: payload.subject,
            text: payload.text,
            brandName: settings.pharmacyName,
            brandSubtitle: settings.branchName,
            logoUrl: sanitizeProductPhotoUrl(settings.logoUrl),
            attachment: payload.attachment,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as { sent?: boolean };
        if (data.sent) {
          await setDoc(scopedDoc(db, 'settings', 'store', activeBusinessId), {
            pharmacyName: sanitizeString(settings.pharmacyName, BLUEPRINT_LIMITS.pharmacyNameMax),
            industryId: settings.industryId || 'pharmacy',
            branchName: sanitizeString(settings.branchName, BLUEPRINT_LIMITS.branchNameMax),
            phone: sanitizeString(settings.phone, BLUEPRINT_LIMITS.phoneMax),
            address: sanitizeString(settings.address, BLUEPRINT_LIMITS.addressMax),
            kraPin: sanitizeString(settings.kraPin || '', BLUEPRINT_LIMITS.kraPinMax),
            ppbLicense: sanitizeString(settings.ppbLicense || '', BLUEPRINT_LIMITS.ppbLicenseMax),
            logoUrl: sanitizeProductPhotoUrl(settings.logoUrl),
            currency: 'KES',
            defaultVatRate: Math.max(0, Math.min(50, Number(settings.defaultVatRate) || 0)),
            mpesaPaybill: sanitizeString(settings.mpesaPaybill || '', 30),
            mpesaTill: sanitizeString(settings.mpesaTill || '', 30),
            receiptFooter: sanitizeString(settings.receiptFooter || '', BLUEPRINT_LIMITS.receiptFooterMax),
            lowStockDefaultThreshold: Math.max(0, Number(settings.lowStockDefaultThreshold) || 10),
            expiryAlertDays: Math.max(1, Math.min(365, Number(settings.expiryAlertDays) || 90)),
            dailyRevenueGoal: Math.max(0, Math.min(100000000, Number(settings.dailyRevenueGoal) || 0)),
            autoEmailReportsEnabled: Boolean(settings.autoEmailReportsEnabled),
            autoReportEmail: sanitizeString((settings.autoReportEmail || '').trim().toLowerCase(), BLUEPRINT_LIMITS.emailMax),
            autoReportCadence:
              settings.autoReportCadence === 'daily_scheduled' || settings.autoReportCadence === 'both'
                ? settings.autoReportCadence
                : 'on_eod_close',
            autoReportTime: /^\d{2}:\d{2}$/.test(String(settings.autoReportTime || '20:00'))
              ? String(settings.autoReportTime)
              : '20:00',
            businessDayEndTime: /^\d{2}:\d{2}$/.test(String(settings.businessDayEndTime || '23:59'))
              ? String(settings.businessDayEndTime)
              : '23:59',
            autoPrintMpesaReceipt: settings.autoPrintMpesaReceipt !== false,
            lastAutoReportDate: todayKey,
            updatedByUid: staffProfile.uid,
            updatedAt: serverTimestamp(),
          });
          notify(`Daily scheduled report emailed to ${targetEmail}.`, 'success');
        }
      } catch {
        // Retry on next interval if transient failure
      } finally {
        autoReportSendingRef.current = false;
      }
    };

    void checkAndDispatch();
    const timerId = window.setInterval(() => {
      void checkAndDispatch();
    }, 60_000);
    return () => window.clearInterval(timerId);
  }, [
    isOffline,
    firebaseUser,
    staffProfile,
    settings,
    sales,
    expenses,
    products,
    batches,
    notify,
  ]);

  const handleOpenShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeStaff) return;
    const floatAmt = Math.max(0, Number(openingFloatInput) || 0);
    setOpeningShift(true);
    const shiftId = generateDocId('shf');
    const createdAtIso = new Date().toISOString();

    const queueLocalShift = (msg: string) => {
      const op: QueuedShiftOpenOp = {
        id: generateDocId('qop'),
        type: 'shift_open',
        createdAtIso,
        shiftId,
        staffUid: activeStaff.uid,
        staffName: activeStaff.displayName,
        branchId: operationalBranchId,
        branchName: operationalBranchName,
        openingFloat: floatAmt,
      };
      handleQueueOfflineOp(op);
      setOpenShiftModal(false);
      notify(msg, 'info');
    };

    if (isOffline || !firebaseUser || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queueLocalShift(`Shift opened locally (${formatKES(floatAmt)}) — queued for sync.`);
      setOpeningShift(false);
      return;
    }

    const now = serverTimestamp();

    try {
      await setDoc(scopedDoc(db, 'shifts', shiftId, activeBusinessId), {
        staffUid: activeStaff.uid,
        staffName: activeStaff.displayName,
        branchId: operationalBranchId,
        branchName: sanitizeString(operationalBranchName, BLUEPRINT_LIMITS.branchNameMax),
        openingFloat: floatAmt,
        expectedCash: floatAmt,
        cashSales: 0,
        mpesaSales: 0,
        cardSales: 0,
        insuranceSales: 0,
        salesCount: 0,
        status: 'open',
        openedAt: now,
        updatedAt: now,
      });
      setOpenShiftModal(false);
      notify(`Register shift opened (${operationalBranchName}) with ${formatKES(floatAmt)} float.`, 'success');
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queueLocalShift(`Connection interrupted — shift opened locally (${formatKES(floatAmt)}) & queued for sync.`);
      } else {
        handleFirestoreError(error, OperationType.CREATE, `shifts/${shiftId}`);
      }
    } finally {
      setOpeningShift(false);
    }
  };

  // Automatic register session helper for Standard Plan (where Premium Shift Cash-Up modal is not required)
  const ensureBasicRegisterShift = useCallback(async (): Promise<Shift | null> => {
    if (activeShift) return activeShift;
    if (!activeStaff) return null;

    const shiftId = generateDocId('shf');
    const createdAtIso = new Date().toISOString();
    const localShift: Shift = {
      id: shiftId,
      staffUid: activeStaff.uid,
      staffName: activeStaff.displayName,
      branchId: operationalBranchId,
      branchName: operationalBranchName,
      openingFloat: 0,
      expectedCash: 0,
      cashSales: 0,
      mpesaSales: 0,
      cardSales: 0,
      insuranceSales: 0,
      salesCount: 0,
      status: 'open',
      openedAt: createdAtIso,
      updatedAt: createdAtIso,
    };

    if (isOffline || !firebaseUser || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      const op: QueuedShiftOpenOp = {
        id: generateDocId('qop'),
        type: 'shift_open',
        createdAtIso,
        shiftId,
        staffUid: activeStaff.uid,
        staffName: activeStaff.displayName,
        branchId: operationalBranchId,
        branchName: operationalBranchName,
        openingFloat: 0,
      };
      handleQueueOfflineOp(op);
      return localShift;
    }

    try {
      const now = serverTimestamp();
      await setDoc(scopedDoc(db, 'shifts', shiftId, activeBusinessId), {
        staffUid: activeStaff.uid,
        staffName: activeStaff.displayName,
        branchId: operationalBranchId,
        branchName: sanitizeString(operationalBranchName, BLUEPRINT_LIMITS.branchNameMax),
        openingFloat: 0,
        expectedCash: 0,
        cashSales: 0,
        mpesaSales: 0,
        cardSales: 0,
        insuranceSales: 0,
        salesCount: 0,
        status: 'open',
        openedAt: now,
        updatedAt: now,
      });
      setRawShifts((prev) => [localShift, ...prev]);
      return localShift;
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        const op: QueuedShiftOpenOp = {
          id: generateDocId('qop'),
          type: 'shift_open',
          createdAtIso,
          shiftId,
          staffUid: activeStaff.uid,
          staffName: activeStaff.displayName,
          branchId: operationalBranchId,
          branchName: operationalBranchName,
          openingFloat: 0,
        };
        handleQueueOfflineOp(op);
        return localShift;
      }
      handleFirestoreError(error, OperationType.CREATE, `shifts/${shiftId}`);
      return null;
    }
  }, [activeBusinessId, activeShift, activeStaff, operationalBranchId, operationalBranchName, isOffline, firebaseUser, handleQueueOfflineOp]);

  const handleLoadRxToPos = (rx: Prescription) => {
    setLinkedRxId(rx.id);
    setSelectedPatientId(rx.patientId);
    const items: CartItem[] = [];
    for (const it of rx.items) {
      const prod = products.find((p) => p.id === it.productId);
      if (!prod) continue;
      const fefo = getFefoBatches(prod.id, branchScopedBatches);
      if (fefo.length === 0) {
        notify(`Out of stock for ${prod.brandName}.`, 'error');
        continue;
      }
      const batch = fefo[0];
      items.push({
        product: prod,
        batch,
        qty: Math.min(it.qtyPrescribed, batch.qtyRemaining),
        unitPrice: batch.sellingPrice || prod.defaultSellingPrice,
        discount: 0,
        dosageLabel: it.dosageInstructions,
      });
    }
    setCart(items);
    setActiveNav('pos');
    notify(`Loaded Rx ${rx.rxNumber} into Counter POS.`, 'success');
  };

  const handleQuickAddToPos = (product: Product) => {
    const fefo = getFefoBatches(product.id, branchScopedBatches);
    const targetBatch = fefo[0];
    if (!targetBatch) {
      notify(`No sellable stock available for ${product.brandName}.`, 'error');
      return;
    }

    setCart((prev) => {
      const idx = prev.findIndex((c) => c.product.id === product.id && c.batch.id === targetBatch.id);
      if (idx >= 0) {
        const existing = prev[idx];
        if (existing.qty + 1 > targetBatch.qtyRemaining) {
          notify(`Max ${targetBatch.qtyRemaining} units available in batch ${targetBatch.batchNumber}.`, 'error');
          return prev;
        }
        const next = [...prev];
        next[idx] = { ...existing, qty: existing.qty + 1 };
        return next;
      }
      return [
        ...prev,
        {
          product,
          batch: targetBatch,
          qty: 1,
          unitPrice: targetBatch.sellingPrice || product.defaultSellingPrice,
          discount: 0,
        },
      ];
    });
    setActiveNav('pos');
    notify(`Added ${product.brandName} to Counter Sale cart.`, 'success');
  };

  const handleExecuteAiSaleDraft = (draft: AiSaleDraft): boolean => {
    const canDiscount = activeStaff ? canApplySaleDiscount(activeStaff.role) : false;
    const resolved = resolveSaleDraftAgainstStore({
      draft,
      existingCart: cart,
      products,
      batches: branchScopedBatches,
      patients,
      canDiscount,
    });

    if (resolved.addedLines.length === 0) {
      if (resolved.warnings.length > 0) {
        notify(resolved.warnings[0], 'error');
      } else if (resolved.missingItems.length > 0) {
        notify(`Could not find in-stock item(s): ${resolved.missingItems.join(', ')}.`, 'error');
      } else {
        notify('No sellable items matched that sale request.', 'error');
      }
      return false;
    }

    setCart(resolved.nextCart);
    if (resolved.matchedCustomer) {
      setSelectedPatientId(resolved.matchedCustomer.id);
    }
    setActiveNav('pos');
    if (draft.openCheckout !== false) {
      setPendingAiCheckout({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        paymentMethod: draft.paymentMethod,
        cashTendered: draft.cashTendered,
        openCheckout: true,
      });
      setAiGuideOpen(false);
    }

    const totalItems = resolved.addedLines.reduce((sum, l) => sum + l.qty, 0);
    const summaryMsg = `Staged ${totalItems} unit(s) in POS (${formatKES(resolved.estimatedTotalKes)})${
      draft.openCheckout !== false ? ' · Review & complete checkout' : ''
    }.`;
    notify(summaryMsg, 'success');

    if (resolved.warnings.length > 0) {
      notify(resolved.warnings[0], 'info');
    } else if (resolved.missingItems.length > 0) {
      notify(`Skipped unavailable item(s): ${resolved.missingItems.join(', ')}.`, 'info');
    }
    return true;
  };

  const handleQuickSeed = async () => {
    if (!activeStaff || activeStaff.role !== 'admin' || isOffline) return;
    setSeeding(true);
    try {
      await seedSamplePharmacyData(activeStaff.uid, activeStaff.displayName, activeBusinessId);
      notify('Sample catalog, batches, customers, and records loaded.', 'success');
    } finally {
      setSeeding(false);
    }
  };

  const handleSignOut = async () => {
    signedOutExplicitlyRef.current = true;
    setSignedOutExplicitly(true);
    clearSheetsAccessToken();
    markStaffLoggedOut(activeStaff?.uid);
    clearAllSessionProgress();
    setOfflineStaffProfile(null);
    setStaffProfile(null);
    if (firebaseUser) {
      await signOut(auth);
    }
  };

  const handleWorkspaceReset = useCallback(() => {
    setActiveTenantBusinessId(LEGACY_ROOT_BUSINESS_ID);
    setActiveBusinessId(LEGACY_ROOT_BUSINESS_ID);
    hydratedBusinessRef.current = LEGACY_ROOT_BUSINESS_ID;
    setRawSettings(DEFAULT_SETTINGS);
    setBranches([]);
    setBranchTransfers([]);
    setActiveBranchId(MAIN_BRANCH_ID);
    setRawProducts([]);
    setRawBatches([]);
    setRawPatients([]);
    setRawPrescriptions([]);
    setRawSales([]);
    setRawShifts([]);
    setRawExpenses([]);
    setRawDailyClosures([]);
    setRawSuppliers([]);
    setRawPurchaseOrders([]);
    setRawSupplierPayments([]);
    setRawAdjustments([]);
    setMpesaTransactions([]);
    setNotifications([]);
    setAuditLogs([]);
    setStaffInvites([]);
    if (activeStaff) {
      setStaffList((prev) => prev.filter((s) => s.uid === activeStaff.uid));
    }
    setSubscription(null);
    setBillingSnapshot(null);
    setBillingInvoices([]);
    setMpesaConfig(null);
    setEtimsConfig(null);
    setCart([]);
    setSelectedPatientId('');
    setLinkedRxId('');
    setHeldCarts([]);
    setPrintSale(null);
    setInspectedProduct(null);
    setOfflineQueue([]);
    subscriptionSyncedKeyRef.current = '';
    initialLowStockNotifiedRef.current = false;
    setActiveNav('home');
  }, [
    activeStaff,
    setActiveBranchId,
    setActiveNav,
    setCart,
    setHeldCarts,
    setInspectedProduct,
    setLinkedRxId,
    setPrintSale,
    setSelectedPatientId,
  ]);

  const businessesList: BusinessAccount[] = useMemo(() => {
    const hasLegacy = businessesDocs.some((b) => b.id === LEGACY_ROOT_BUSINESS_ID);
    const merged: BusinessAccount[] = [...businessesDocs];
    if (!hasLegacy && activeStaff) {
      const legacySnapshot = !isRootLegacyBusiness(activeBusinessId)
        ? loadOfflineSnapshot(LEGACY_ROOT_BUSINESS_ID)
        : null;
      const legacyName = isRootLegacyBusiness(activeBusinessId)
        ? settings.pharmacyName || 'Insight Health'
        : legacySnapshot?.settings?.pharmacyName || 'Insight Health (Primary)';
      const legacyIndustry = isRootLegacyBusiness(activeBusinessId)
        ? settings.industryId || 'pharmacy'
        : legacySnapshot?.settings?.industryId || 'pharmacy';
      merged.unshift({
        id: LEGACY_ROOT_BUSINESS_ID,
        name: legacyName,
        industryId: legacyIndustry,
        ownerUid: activeStaff.uid,
        ownerName: activeStaff.displayName,
        ownerEmail: activeStaff.email,
        phone: isRootLegacyBusiness(activeBusinessId) ? settings.phone : legacySnapshot?.settings?.phone,
        address: isRootLegacyBusiness(activeBusinessId) ? settings.address : legacySnapshot?.settings?.address,
        mainBranchName: isRootLegacyBusiness(activeBusinessId)
          ? settings.branchName || 'Main Branch'
          : legacySnapshot?.settings?.branchName || 'Main Branch',
        status: 'active',
        isDefaultLegacy: true,
      });
    }
    return merged.sort((a, b) => {
      if (a.id === LEGACY_ROOT_BUSINESS_ID) return -1;
      if (b.id === LEGACY_ROOT_BUSINESS_ID) return 1;
      return a.name.localeCompare(b.name);
    });
  }, [
    businessesDocs,
    activeBusinessId,
    settings.pharmacyName,
    settings.industryId,
    settings.phone,
    settings.address,
    settings.branchName,
    activeStaff,
  ]);

  const activeBusiness =
    businessesList.find((b) => b.id === activeBusinessId) || businessesList[0] || null;

  const sheetsRealtime = useRealtimeSheetsSync({
    accountUid: activeStaff?.uid || '',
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
    onNotify: notify,
  });

  const activeIndustry = resolveIndustryDefinition(
    settings.industryId || activeBusiness?.industryId || 'pharmacy'
  );

  useEffect(() => {
    const industryKey = activeStaff?.active ? activeIndustry.id : 'pharmacy';
    document.documentElement.dataset.industry = industryKey;
    document.documentElement.dataset.theme = resolveActiveThemeKey(colorTheme, industryKey);
    try {
      localStorage.setItem(COLOR_THEME_STORAGE_KEY, colorTheme);
    } catch {
      // Ignore storage quota errors
    }
  }, [activeStaff?.active, activeIndustry.id, colorTheme]);

  const handleSwitchBusiness = useCallback(
    (nextBusinessId: string) => {
      const cleanId = setActiveTenantBusinessId(nextBusinessId);
      if (cleanId === activeBusinessId) return;

      const targetBiz = businessesList.find((b) => b.id === cleanId);
      setCart([]);
      setSelectedPatientId('');
      setLinkedRxId('');
      setHeldCarts([]);
      setPrintSale(null);
      setInspectedProduct(null);
      setMpesaTransactions([]);
      setNotifications([]);
      setAuditLogs([]);
      setBillingInvoices([]);
      setBranchTransfers([]);
      setActiveBranchId(MAIN_BRANCH_ID);
      subscriptionSyncedKeyRef.current = '';
      lastExpiryNotifKeyRef.current = '';
      initialLowStockNotifiedRef.current = false;

      const targetIndustry = targetBiz?.industryId || 'pharmacy';
      if (activeNav === 'prescriptions' && targetIndustry !== 'pharmacy') {
        setActiveNav('home');
      }

      hydrateOfflineCachedState(cleanId, {
        name: targetBiz?.name,
        industryId: targetIndustry,
      });
      setActiveBusinessId(cleanId);
      if (targetBiz) {
        const indDef = resolveIndustryDefinition(targetBiz.industryId);
        notify(`Switched workspace to ${targetBiz.name} (${indDef.productIdentity}).`, 'success');
      }
    },
    [
      activeBusinessId,
      activeNav,
      businessesList,
      hydrateOfflineCachedState,
      notify,
      setActiveBranchId,
      setActiveNav,
      setCart,
      setHeldCarts,
      setInspectedProduct,
      setLinkedRxId,
      setPrintSale,
      setSelectedPatientId,
    ]
  );

  if (!activeStaff || !activeStaff.active) {
    return (
      <AuthGate
        firebaseUser={firebaseUser}
        staffProfile={staffProfile}
        authLoading={authLoading}
        isOffline={isOffline}
        offlineWarning={offlineWarning}
        darkMode={darkMode}
        pendingInviteCode={initialUrlParams.inviteCode}
        prefillEmail={initialUrlParams.email}
        claimingInvite={claimingInvite}
        needsOnboarding={needsOnboarding}
        onboardingSubmitting={onboardingSubmitting}
        onClaimInviteCode={async (code) => {
          if (!firebaseUser) {
            return { ok: false, message: 'Sign in first to claim an invite.' };
          }
          setClaimingInvite(true);
          try {
            return await claimStaffInvite(firebaseUser, code, Boolean(staffProfile));
          } finally {
            setClaimingInvite(false);
          }
        }}
        onCreateSelfServeBusiness={async (payload) => {
          if (!firebaseUser) {
            return { ok: false, message: 'Sign in first to create your business.' };
          }
          return await provisionSelfServeBusiness(firebaseUser, payload);
        }}
        onRequestStaffAccess={async (code) => {
          if (!firebaseUser) {
            return { ok: false, message: 'Sign in first to request staff access.' };
          }
          return await requestStaffAccess(firebaseUser, code);
        }}
        onOfflineCachedLogin={handleOfflineCachedLogin}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
      />
    );
  }

  const isBootstrapAdminUser =
    activeStaff.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase() ||
    activeStaff.email.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase();
  const isOwnerAdmin = isBootstrapAdminUser || activeStaff.role === 'admin';
  const isAccountantRole = !isOwnerAdmin && activeStaff.role === 'accountant';
  const isPharmacistOrAdmin =
    isOwnerAdmin || activeStaff.role === 'pharmacist';
  const isCashierOrAboveRole = isPharmacistOrAdmin || activeStaff.role === 'cashier';

  const handleDashboardRoute = (route: DashboardQuickRoute) => {
    if (route.view === 'inventory') {
      if (!isPharmacistOrAdmin && !isAccountantRole) {
        setActiveNav('pos');
        return;
      }
      setInventoryIntent({
        tab: route.tab || 'all',
        openAddProduct: isPharmacistOrAdmin ? Boolean(route.openAddProduct) : false,
        nonce: Date.now(),
      });
      setActiveNav('inventory');
      return;
    }
    if (route.view === 'patients') {
      if (isAccountantRole) {
        setActiveNav('analytics');
        return;
      }
      if (route.openAddPatient) {
        setPatientAddNonce((n) => n + 1);
      }
      setActiveNav('patients');
      return;
    }
    if (route.view === 'pos' && isAccountantRole) {
      setActiveNav('analytics');
      return;
    }
    setActiveNav(route.view);
  };

  const navItems: Array<{
    id: NavSection;
    label: string;
    icon: React.FC<{ className?: string }>;
    count?: number;
    visible: boolean;
  }> = [
    { id: 'home', label: 'Dashboard', icon: Home, visible: true },
    { id: 'pos', label: 'New Sale', icon: ShoppingCart, visible: isCashierOrAboveRole },
    {
      id: 'inventory',
      label: activeIndustry.itemNounPlural,
      icon: Package,
      count: inventoryAlertCount,
      visible: isPharmacistOrAdmin || isAccountantRole,
    },
    {
      id: 'prescriptions',
      label: 'Prescriptions',
      icon: ClipboardCheck,
      count: pendingRxCount,
      visible: activeIndustry.id === 'pharmacy' && isCashierOrAboveRole,
    },
    {
      id: 'patients',
      label: activeIndustry.id === 'pharmacy' ? 'Customers' : `${activeIndustry.customerNoun}s`,
      icon: HeartPulse,
      visible: isCashierOrAboveRole,
    },
    {
      id: 'requested',
      label: 'Requested Goods',
      icon: BookmarkPlus,
      visible: isCashierOrAboveRole || isAccountantRole,
    },
    {
      id: 'suppliers',
      label: 'Suppliers & Purchases',
      icon: Truck,
      visible: isPharmacistOrAdmin || isAccountantRole,
    },
    { id: 'shifts', label: 'Sales History', icon: Receipt, visible: true },
    {
      id: 'analytics',
      label: 'Reports & Analytics',
      icon: BarChart3,
      visible: isPharmacistOrAdmin || isAccountantRole,
    },
    {
      id: 'insight_online',
      label: 'Insight Online',
      icon: Globe,
      visible: isOwnerAdmin || isPharmacistOrAdmin,
    },
    { id: 'billing', label: 'Billing & Plans', icon: CreditCard, visible: isOwnerAdmin || isAccountantRole },
    { id: 'settings', label: 'Settings', icon: Settings, visible: isOwnerAdmin },
  ];
  const visibleNavItems = navItems.filter((n) => n.visible);
  const posShortcutIdx = visibleNavItems.findIndex((n) => n.id === 'pos');
  const posShortcutHint = posShortcutIdx >= 0 && posShortcutIdx < 9 ? `Ctrl+Shift+${posShortcutIdx + 1}` : null;
  navShortcutRef.current = {
    visibleIds: visibleNavItems.map((n) => n.id),
    canOpenShift: canManageShifts,
    hasActiveShift: Boolean(activeShift),
  };

  const userInitials = (activeStaff.displayName || activeStaff.email || 'IP')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('');

  const printPatient = printSale?.patientId
    ? patients.find((p) => p.id === printSale.patientId) || null
    : null;

  const isWorkspaceSuspended = Boolean(
    activeBusiness?.status === 'suspended' || effectiveSubscription?.suspended
  );

  // Hard lockout after 8-day free trial or paid subscription expires (except lifetime owners)
  const isSubscriptionLockedOut = Boolean(
    !isLifetimeOwner &&
      !isBootstrapAdminUser &&
      (isWorkspaceSuspended ||
        (effectiveSubscription &&
          !effectiveSubscription.isLifetime &&
          (effectiveSubscription.status === 'expired' ||
            effectiveSubscription.status === 'cancelled' ||
            effectiveReminderStage === 'expired')))
  );

  if (previewStoreSlug) {
    return (
      <InsightOnlineStorefrontView
        slug={previewStoreSlug}
        fallbackBusinessId={activeBusinessId}
        fallbackBusinessName={settings.pharmacyName}
        fallbackIndustryId={activeIndustry.id}
        onExitPreview={() => setPreviewStoreSlug(null)}
      />
    );
  }

  if (isSubscriptionLockedOut) {
    const expiredDateLabel =
      effectiveSubscription?.expiryDate || effectiveSubscription?.nextBillingDate || '';
    const isTrialExpiry = String(effectiveSubscription?.lastPaymentRef || '')
      .toUpperCase()
      .includes('FREE-TRIAL');

    return (
      <ProductIndustryProvider value={activeIndustry.id}>
        <div className="min-h-screen w-full bg-[#F4F7FB] dark:bg-slate-950 text-[#102A43] dark:text-slate-100 flex flex-col">
          <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 bg-white dark:bg-slate-900 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <BrandLogo
                size="sm"
                logoUrl={settings.logoUrl}
                alt={settings.pharmacyName}
                industryId={activeIndustry.id}
              />
              <div className="min-w-0">
                <div className="text-sm font-extrabold truncate">{settings.pharmacyName}</div>
                <div className="text-[11px] text-[#64748B] dark:text-slate-400 truncate">
                  {activeStaff.displayName} · {activeStaff.email}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {businessesList.length > 1 && (
                <button
                  type="button"
                  onClick={() => setBusinessSwitcherOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#CBD5E1] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold cursor-pointer"
                >
                  <Building2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Switch Business</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-red-200 dark:border-red-800/70 bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 text-xs font-bold cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Log Out</span>
              </button>
            </div>
          </header>

          <main className="flex-1 max-w-5xl w-full mx-auto p-4 sm:p-6 space-y-5">
            <div className="rounded-2xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/50 p-5 flex items-start gap-3.5">
              <ShieldAlert className="w-6 h-6 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h1 className="text-base sm:text-lg font-extrabold text-red-900 dark:text-red-100">
                  {isWorkspaceSuspended
                    ? 'Account Suspended — Contact Support or Renew'
                    : isTrialExpiry
                    ? 'Your 8-Day Free Trial Has Ended'
                    : 'Subscription Expired — Payment Required'}
                </h1>
                <p className="text-xs sm:text-sm text-red-800 dark:text-red-200/90 leading-relaxed">
                  {expiredDateLabel
                    ? `Access was locked on ${expiredDateLabel}. `
                    : 'Access is currently locked. '}
                  All your products, sales, customers, and history are safely preserved. Choose a plan and complete payment below to unlock your business immediately.
                </p>
              </div>
            </div>

            <BillingView
              staff={activeStaff}
              settings={settings}
              subscription={effectiveSubscription}
              billingSnapshot={billingSnapshot}
              invoices={billingInvoices}
              activeBusinessId={activeBusinessId}
              activeIndustryId={activeIndustry.id}
              pricingConfig={pricingConfig}
              businesses={businessesList}
              isOffline={isOffline}
              onSnapshotUpdated={(snap) => void applyServerBillingSnapshot(snap, true)}
              onPaymentVerified={() => setActiveNav('home')}
              onPricingUpdated={setPricingConfig}
              onWorkspaceReset={handleWorkspaceReset}
              onNotify={notify}
            />
          </main>

          {businessSwitcherOpen && (
            <BusinessSwitcherModal
              businesses={businessesList}
              activeBusinessId={activeBusinessId}
              staff={activeStaff}
              isAdmin={isOwnerAdmin}
              isOffline={isOffline}
              onlineSubscription={effectiveOnlineSubscription}
              onlineStoreSlug={onlineStoreSlug}
              onOpenInsightOnline={() => {}}
              onOpenPublicStorefront={(slug) => setPreviewStoreSlug(slug)}
              onSwitchBusiness={handleSwitchBusiness}
              onNotify={notify}
              onClose={() => setBusinessSwitcherOpen(false)}
            />
          )}
        </div>
      </ProductIndustryProvider>
    );
  }

  return (
    <ProductIndustryProvider value={activeIndustry.id}>
    <div className="min-h-screen w-full max-w-full overflow-x-clip bg-[#F4F7FB] dark:bg-slate-950 text-[#102A43] dark:text-slate-100 flex flex-col">
      {/* Platform-Controlled Top Product Identity Bar (Always visible, locked by Super Admin) */}
      <div
        className="sticky top-0 z-50 h-8 px-4 sm:px-6 flex items-center justify-between text-[11px] font-semibold tracking-wider uppercase shrink-0 text-white border-b border-white/10"
        style={{ backgroundColor: 'var(--brand-topbar)' }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-extrabold tracking-[0.14em] text-white whitespace-nowrap">
            {activeIndustry.productIdentity}
          </span>
          <span className="hidden sm:inline text-white/40">·</span>
          <span className="hidden sm:inline text-[10px] font-medium tracking-normal normal-case text-white/80 truncate">
            {activeIndustry.taglineSubtitle}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className={`px-2 py-0.5 rounded text-[10px] font-bold tracking-wide ${activeIndustry.badgeClass}`}>
            {activeIndustry.parentBrand}
          </span>
        </div>
      </div>

      <div className="flex-1 min-h-0 min-w-0 max-w-full overflow-x-clip flex">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/40 backdrop-blur-xs lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Left Collapsible Sidebar Navigation */}
      <aside
        className={`fixed top-8 bottom-0 left-0 z-50 bg-white dark:bg-slate-900 border-r border-[#E5EAF0] dark:border-slate-800 flex flex-col transition-all duration-200 lg:z-auto lg:translate-x-0 lg:static ${
          sidebarCollapsed ? 'lg:w-20 w-64' : 'w-64'
        } ${mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'}`}
      >
        {/* Upper-Left Business Trading Name + Welcome User Greeting */}
        <div className="min-h-16 py-2 px-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setActiveNav('home');
              setMobileMenuOpen(false);
            }}
            className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer"
          >
            <BrandLogo
              size="sm"
              logoUrl={settings.logoUrl}
              alt={settings.pharmacyName || activeIndustry.productIdentity}
              industryId={activeIndustry.id}
            />
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <div className="text-sm font-extrabold text-[#102A43] dark:text-white font-display uppercase tracking-tight truncate">
                  {settings.pharmacyName || activeBusiness?.name || 'Insight Health'}
                </div>
                <div className="text-[11px] font-medium text-[#64748B] dark:text-slate-400 truncate">
                  Welcome, {activeStaff.displayName}
                </div>
              </div>
            )}
          </button>

          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            className="hidden lg:inline-flex p-1.5 text-[#64748B] hover:text-[#1565C0] hover:bg-[#F4F7FB] dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer shrink-0"
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {sidebarCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1.5 text-[#64748B] cursor-pointer"
            aria-label="Close navigation menu"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Instant Zero-Logout Business Switcher Control */}
        <div className="px-3 py-2 border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F8FAFC] dark:bg-slate-950/60 shrink-0">
          <button
            type="button"
            onClick={() => {
              setBusinessSwitcherOpen(true);
              setMobileMenuOpen(false);
            }}
            title="Switch or register business workspace without logging out"
            className={`w-full flex items-center ${
              sidebarCollapsed ? 'lg:justify-center lg:px-2' : 'justify-between px-3'
            } py-2 bg-white dark:bg-slate-900 hover:bg-[#F4F7FB] dark:hover:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl transition-colors cursor-pointer`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <Building2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--brand-primary)' }} />
              {!sidebarCollapsed && (
                <span className="text-[11px] font-bold text-[#102A43] dark:text-slate-100 truncate">
                  Switch Business ({businessesList.length})
                </span>
              )}
            </span>
            {!sidebarCollapsed && <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />}
          </button>
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {visibleNavItems.map((item, navIdx) => {
              const Icon = item.icon;
              const isActive = activeNav === item.id;
              const shortcutLabel = navIdx < 9 ? `Ctrl+Shift+${navIdx + 1}` : undefined;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={shortcutLabel ? `${item.label} (${shortcutLabel})` : item.label}
                  onClick={() => {
                    setActiveNav(item.id);
                    setMobileMenuOpen(false);
                  }}
                  style={isActive ? { backgroundColor: 'var(--brand-primary)' } : undefined}
                  className={`group w-full flex items-center ${
                    sidebarCollapsed ? 'lg:justify-center lg:px-2' : 'justify-between px-3.5'
                  } py-2.5 text-xs font-semibold rounded-xl transition-colors cursor-pointer ${
                    isActive
                      ? 'text-white'
                      : 'text-[#64748B] dark:text-slate-400 hover:bg-[#F4F7FB] dark:hover:bg-slate-800 hover:text-[#102A43] dark:hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2.5 whitespace-nowrap min-w-0">
                    <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-white' : 'text-[#64748B] dark:text-slate-400'}`} />
                    <span className={sidebarCollapsed ? 'lg:hidden truncate' : 'truncate'}>{item.label}</span>
                  </span>
                  {!sidebarCollapsed && (
                    <span className="flex items-center gap-1.5 shrink-0">
                      {item.count !== undefined && item.count > 0 && (
                        <span
                          className={`font-mono-num text-[11px] font-bold ${
                            isActive ? 'text-white/90' : 'text-[#1565C0] dark:text-blue-400'
                          }`}
                        >
                          {item.count}
                        </span>
                      )}
                      {shortcutLabel && (
                        <kbd
                          className={`hidden group-hover:inline-block group-focus-visible:inline-block px-1 py-0.5 text-[9px] font-mono-num rounded border ${
                            isActive
                              ? 'bg-white/15 border-white/25 text-white/90'
                              : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          {shortcutLabel}
                        </kbd>
                      )}
                    </span>
                  )}
                </button>
              );
            })}
        </nav>

        {/* Staff Footer */}
        <div className="p-3.5 pb-[calc(0.875rem+env(safe-area-inset-bottom))] border-t border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB]/70 dark:bg-slate-950/70 shrink-0">
          {!sidebarCollapsed && (
            <div className="flex items-center gap-2.5 min-w-0">
              {(() => {
                const avatarSrc = sanitizeProductPhotoUrl(activeStaff.photoUrl || firebaseUser?.photoURL || '');
                return avatarSrc ? (
                  <img
                    src={avatarSrc}
                    alt={activeStaff.displayName}
                    referrerPolicy="no-referrer"
                    className="w-8 h-8 rounded-full object-cover border border-[#E5EAF0] dark:border-slate-700 shrink-0"
                  />
                ) : (
                  <div
                    className="w-8 h-8 rounded-full text-white text-[11px] font-bold flex items-center justify-center shrink-0"
                    style={{ backgroundColor: 'var(--brand-primary)' }}
                  >
                    {userInitials || 'IP'}
                  </div>
                );
              })()}
              <div className="min-w-0">
                <div className="text-xs font-bold text-[#102A43] dark:text-slate-100 truncate">
                  {activeStaff.displayName}
                </div>
                <div className="text-[11px] text-[#64748B] dark:text-slate-400 capitalize mt-0.5 truncate">
                  {activeStaff.role} · {activeStaff.email}
                </div>
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={handleSignOut}
            title="Sign Out"
            className={`${
              sidebarCollapsed ? 'lg:px-2' : 'mt-3 px-3'
            } w-full inline-flex items-center justify-center gap-2 py-2 text-xs font-semibold text-[#102A43] dark:text-slate-300 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl transition-colors cursor-pointer`}
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            <span className={sidebarCollapsed ? 'lg:hidden' : ''}>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 max-w-full overflow-x-clip flex flex-col">
        {/* Top Navigation Bar */}
        <header className="min-h-14 lg:min-h-16 py-2 bg-white dark:bg-slate-900 border-b border-[#E5EAF0] dark:border-slate-800 px-3 sm:px-6 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 shrink-0 sticky top-8 z-20">
          {/* Left: Mobile Drawer Trigger + Optional Back + Clean Business Title */}
          <div className="flex items-center gap-2 min-w-0 flex-1 lg:hidden">
            {activeNav !== 'home' && (
              <button
                type="button"
                onClick={handleGoBack}
                className="w-9 h-9 flex items-center justify-center bg-[#EFF6FF] dark:bg-blue-950/70 text-[#1565C0] dark:text-blue-300 border border-[#BFDBFE] dark:border-blue-800 rounded-xl cursor-pointer shrink-0"
                aria-label="Go back"
                title="Go back"
              >
                <ArrowLeft className="w-4 h-4 stroke-[2.5]" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="w-9 h-9 flex items-center justify-center text-[#102A43] dark:text-slate-200 hover:bg-[#F4F7FB] dark:hover:bg-slate-800 rounded-xl cursor-pointer shrink-0"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <BrandLogo
              size="sm"
              logoUrl={settings.logoUrl}
              alt={settings.pharmacyName}
              industryId={activeIndustry.id}
            />
            <div className="min-w-0 flex-1">
              <div className="font-display text-sm font-extrabold text-[#102A43] dark:text-white truncate leading-tight">
                {settings.pharmacyName}
              </div>
              {isPharmacistOrAdmin && canMultiBranch ? (
                <button
                  type="button"
                  onClick={() => {
                    setBranchSearchQuery('');
                    setBranchDropdownOpen(true);
                  }}
                  aria-label="Select active branch"
                  className="inline-flex items-center gap-1 max-w-full text-[11px] font-semibold text-[#1565C0] dark:text-blue-400 hover:underline leading-tight cursor-pointer"
                >
                  <Building2 className="w-3 h-3 shrink-0" />
                  <span className="truncate">
                    {activeBranchId === 'all' ? 'All Branches' : operationalBranchName}
                  </span>
                  <ChevronDown className="w-3 h-3 shrink-0 opacity-80" />
                </button>
              ) : (
                <div className="text-[11px] font-medium text-[#64748B] dark:text-slate-400 truncate leading-tight">
                  {activeBranchId === 'all' ? 'All Branches' : operationalBranchName}
                </div>
              )}
            </div>
          </div>

          {/* Mobile Searchable Branch Picker Sheet */}
          {isPharmacistOrAdmin && canMultiBranch && branchDropdownOpen && (
            <div className="fixed inset-0 z-50 lg:hidden flex flex-col justify-end bg-[#102A43]/50 backdrop-blur-[1px]">
              <div
                className="flex-1"
                onClick={() => setBranchDropdownOpen(false)}
              />
              <div className="bg-white dark:bg-slate-900 rounded-t-2xl border-t border-[#E5EAF0] dark:border-slate-800 shadow-2xl max-h-[80vh] flex flex-col overflow-hidden">
                <div className="px-4 py-3 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Building2 className="w-4 h-4 text-[#1565C0] dark:text-blue-400 shrink-0" />
                    <span className="font-display text-sm font-bold text-[#102A43] dark:text-white truncate">
                      Switch Branch
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBranchDropdownOpen(false)}
                    aria-label="Close branch picker"
                    className="p-1.5 rounded-lg text-[#64748B] hover:bg-[#F4F7FB] dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="p-3 border-b border-[#E5EAF0] dark:border-slate-800">
                  <div className="relative flex items-center">
                    <Search className="w-4 h-4 text-[#64748B] absolute left-3 pointer-events-none" />
                    <input
                      type="text"
                      autoFocus
                      value={branchSearchQuery}
                      onChange={(e) => setBranchSearchQuery(e.target.value)}
                      placeholder="Search branches by name, code, or address…"
                      aria-label="Search branches"
                      className="w-full pl-9 pr-9 py-2.5 text-sm bg-[#F4F7FB] dark:bg-slate-800 border border-[#CBD5E1] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1565C0]"
                    />
                    {branchSearchQuery && (
                      <button
                        type="button"
                        onClick={() => setBranchSearchQuery('')}
                        aria-label="Clear branch search"
                        className="absolute right-2.5 p-1 text-[#64748B] hover:text-[#102A43] dark:hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="overflow-y-auto p-2 space-y-1 pb-6">
                  {(!branchSearchQuery.trim() ||
                    'all branches'.includes(branchSearchQuery.trim().toLowerCase())) && (
                    <button
                      type="button"
                      onClick={() => {
                        setActiveBranchId('all');
                        setBranchDropdownOpen(false);
                      }}
                      className={`w-full px-3.5 py-3 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer ${
                        activeBranchId === 'all'
                          ? 'bg-[#EFF6FF] dark:bg-blue-950/60 text-[#1565C0] dark:text-blue-300 font-bold border border-[#BFDBFE] dark:border-blue-800'
                          : 'text-[#102A43] dark:text-slate-200 hover:bg-[#F4F7FB] dark:hover:bg-slate-800 border border-transparent'
                      }`}
                    >
                      <span className="text-sm">All Branches ({availableBranches.length} total)</span>
                      {activeBranchId === 'all' && (
                        <CheckCircle2 className="w-4 h-4 shrink-0 text-[#1565C0] dark:text-blue-400" />
                      )}
                    </button>
                  )}
                  {availableBranches
                    .filter((b) => {
                      const q = branchSearchQuery.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        b.name.toLowerCase().includes(q) ||
                        (b.code || '').toLowerCase().includes(q) ||
                        (b.address || '').toLowerCase().includes(q)
                      );
                    })
                    .map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => {
                          setActiveBranchId(b.id);
                          setBranchDropdownOpen(false);
                        }}
                        className={`w-full px-3.5 py-3 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer ${
                          activeBranchId === b.id
                            ? 'bg-[#EFF6FF] dark:bg-blue-950/60 text-[#1565C0] dark:text-blue-300 font-bold border border-[#BFDBFE] dark:border-blue-800'
                            : 'text-[#102A43] dark:text-slate-200 hover:bg-[#F4F7FB] dark:hover:bg-slate-800 border border-transparent'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="truncate text-sm font-semibold">{b.name}</div>
                          {(b.code || b.address) && (
                            <div className="text-xs text-[#64748B] dark:text-slate-400 truncate mt-0.5">
                              {[b.code, b.address].filter(Boolean).join(' · ')}
                            </div>
                          )}
                        </div>
                        {activeBranchId === b.id && (
                          <CheckCircle2 className="w-4 h-4 shrink-0 text-[#1565C0] dark:text-blue-400" />
                        )}
                      </button>
                    ))}
                  {availableBranches.filter((b) => {
                    const q = branchSearchQuery.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      b.name.toLowerCase().includes(q) ||
                      (b.code || '').toLowerCase().includes(q) ||
                      (b.address || '').toLowerCase().includes(q)
                    );
                  }).length === 0 && (
                    <div className="px-3 py-6 text-center text-xs text-[#64748B] dark:text-slate-400">
                      No branches match &ldquo;{branchSearchQuery}&rdquo;.
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Left Group (Desktop PC): Spacious Search Bar + Searchable Branch Picker */}
          <div className="hidden lg:flex items-center gap-3 flex-1 min-w-[440px]">
            {/* Prominent Global Medicine Search Bar */}
            <div className="relative flex-1 min-w-[260px] max-w-xl">
              <div className="group relative flex items-center">
                <Search className="w-4 h-4 text-[#1565C0] dark:text-blue-400 absolute left-3.5 pointer-events-none" />
                <input
                  type="text"
                  value={headerSearchQuery}
                  onFocus={() => setHeaderSearchFocused(true)}
                  onBlur={() => {
                    window.setTimeout(() => setHeaderSearchFocused(false), 180);
                  }}
                  onChange={(e) => setHeaderSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && headerSearchResults.length > 0) {
                      setInspectedProduct(headerSearchResults[0]);
                      setHeaderSearchQuery('');
                      setHeaderSearchFocused(false);
                    }
                  }}
                  placeholder={`Search ${activeIndustry.itemNounPlural.toLowerCase()}, products or categories…`}
                  aria-label={`Search ${activeIndustry.itemNounPlural.toLowerCase()}, products or categories`}
                  className="w-full pl-10 pr-10 py-2.5 text-sm bg-[#F4F7FB] dark:bg-slate-800 border border-[#CBD5E1] dark:border-slate-700 rounded-xl text-[#102A43] dark:text-slate-100 placeholder:text-[#64748B] focus:outline-none focus:ring-2 focus:ring-[#1565C0] focus:bg-white dark:focus:bg-slate-900 transition-colors"
                />
                {headerSearchQuery ? (
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setHeaderSearchQuery('');
                    }}
                    className="absolute right-2.5 p-1 text-[#64748B] hover:text-[#102A43] dark:hover:text-white cursor-pointer"
                    aria-label="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setGlobalSearchOpen(true)}
                    className="absolute right-2 p-1.5 text-[10px] font-mono-num font-semibold text-[#64748B] dark:text-slate-300 hover:text-[#1565C0] cursor-pointer rounded-md"
                    title="Open full stock search (Ctrl+K)"
                    aria-label="Open full stock search"
                  >
                    <kbd className="hidden group-hover:inline-block group-focus-within:inline-block px-1.5 py-0.5 bg-white dark:bg-slate-700 border border-[#E5EAF0] dark:border-slate-600 rounded">
                      Ctrl+K
                    </kbd>
                  </button>
                )}
              </div>

              {headerSearchFocused && headerSearchQuery.trim().length > 0 && (
                <div className="absolute left-0 right-0 mt-2 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-xl shadow-lg z-40 overflow-hidden">
                  {headerSearchResults.length === 0 ? (
                    <div className="px-4 py-5 text-center text-xs text-[#64748B] dark:text-slate-400 space-y-2">
                      <div>
                        No active {activeIndustry.itemNounPlural.toLowerCase()} matched &ldquo;{headerSearchQuery}&rdquo;.
                      </div>
                      <button
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setHeaderSearchQuery('');
                          setHeaderSearchFocused(false);
                          setActiveNav('requested');
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#EFF6FF] dark:bg-blue-950/60 text-[#1565C0] dark:text-blue-300 border border-blue-200 dark:border-blue-800 rounded-lg font-semibold cursor-pointer"
                      >
                        <BookmarkPlus className="w-3.5 h-3.5" />
                        Record in Requested Goods
                      </button>
                    </div>
                  ) : (
                    <div className="max-h-80 overflow-y-auto divide-y divide-[#E5EAF0] dark:divide-slate-800">
                      {headerSearchResults.map((prod) => {
                        const fefo = getFefoBatches(prod.id, branchScopedBatches);
                        const stock = fefo.reduce((sum, b) => sum + b.qtyRemaining, 0);
                        return (
                          <button
                            key={prod.id}
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              setInspectedProduct(prod);
                              setHeaderSearchQuery('');
                              setHeaderSearchFocused(false);
                            }}
                            className="w-full px-4 py-2.5 text-left hover:bg-[#F4F7FB] dark:hover:bg-slate-800 flex items-center justify-between gap-3 cursor-pointer"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <ProductImage
                                product={prod}
                                objectFit="contain"
                                className="w-9 h-9 rounded-lg border border-[#E5EAF0] dark:border-slate-700 p-0.5 shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="text-xs font-bold text-[#102A43] dark:text-white truncate">
                                  {prod.brandName}
                                </div>
                                <div className="text-[11px] text-[#64748B] dark:text-slate-400 truncate">
                                  {prod.genericName}
                                  {prod.strength ? ` · ${prod.strength}` : ''} · {prod.category}
                                </div>
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <div className="font-mono-num text-xs font-bold text-[#1565C0] dark:text-blue-400">
                                {formatKES(fefo[0]?.sellingPrice || prod.defaultSellingPrice)}
                              </div>
                              <div
                                className={`font-mono-num text-[11px] font-semibold ${
                                  stock === 0 ? 'text-[#E5484D]' : 'text-[#16A36A]'
                                }`}
                              >
                                {stock === 0 ? 'Out of stock' : `${stock} left`}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Searchable Active Branch Selector (Desktop PC) */}
            {isPharmacistOrAdmin && canMultiBranch ? (
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setBranchDropdownOpen((o) => !o);
                    setBranchSearchQuery('');
                  }}
                  aria-label="Select active branch"
                  className="inline-flex items-center gap-2 px-3 py-2.5 rounded-xl border border-[#CBD5E1] dark:border-slate-700 bg-[#F4F7FB] dark:bg-slate-800/90 hover:border-[#1565C0] text-xs sm:text-sm font-semibold text-[#102A43] dark:text-slate-100 whitespace-nowrap transition-colors cursor-pointer"
                >
                  <Building2 className="w-4 h-4 text-[#1565C0] dark:text-blue-400 shrink-0" />
                  <span className="max-w-[180px] truncate">
                    {activeBranchId === 'all' ? 'All Branches' : operationalBranchName}
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                </button>
                {branchDropdownOpen && (
                  <div className="hidden lg:block">
                    <div
                      className="fixed inset-0 z-30"
                      onClick={() => setBranchDropdownOpen(false)}
                    />
                    <div className="absolute left-0 mt-2 w-72 max-w-[90vw] bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-xl shadow-xl z-40 overflow-hidden">
                      <div className="p-2.5 border-b border-[#E5EAF0] dark:border-slate-800">
                        <div className="relative flex items-center">
                          <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 pointer-events-none" />
                          <input
                            type="text"
                            autoFocus
                            value={branchSearchQuery}
                            onChange={(e) => setBranchSearchQuery(e.target.value)}
                            placeholder="Search branches by name or code…"
                            aria-label="Search branches"
                            className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1565C0]"
                          />
                        </div>
                      </div>
                      <div className="max-h-64 overflow-y-auto p-1.5 space-y-0.5 text-xs">
                        {(!branchSearchQuery.trim() ||
                          'all branches'.includes(branchSearchQuery.trim().toLowerCase())) && (
                          <button
                            type="button"
                            onClick={() => {
                              setActiveBranchId('all');
                              setBranchDropdownOpen(false);
                            }}
                            className={`w-full px-3 py-2 rounded-lg text-left flex items-center justify-between gap-2 cursor-pointer ${
                              activeBranchId === 'all'
                                ? 'bg-[#EFF6FF] dark:bg-blue-950/60 text-[#1565C0] dark:text-blue-300 font-bold'
                                : 'text-[#102A43] dark:text-slate-200 hover:bg-[#F4F7FB] dark:hover:bg-slate-800'
                            }`}
                          >
                            <span>All Branches</span>
                            <span className="text-[10px] font-mono-num text-[#64748B]">
                              {availableBranches.length} total
                            </span>
                          </button>
                        )}
                        {availableBranches
                          .filter((b) => {
                            const q = branchSearchQuery.trim().toLowerCase();
                            if (!q) return true;
                            return (
                              b.name.toLowerCase().includes(q) ||
                              (b.code || '').toLowerCase().includes(q) ||
                              (b.address || '').toLowerCase().includes(q)
                            );
                          })
                          .map((b) => (
                            <button
                              key={b.id}
                              type="button"
                              onClick={() => {
                                setActiveBranchId(b.id);
                                setBranchDropdownOpen(false);
                              }}
                              className={`w-full px-3 py-2 rounded-lg text-left flex items-center justify-between gap-2 cursor-pointer ${
                                activeBranchId === b.id
                                  ? 'bg-[#EFF6FF] dark:bg-blue-950/60 text-[#1565C0] dark:text-blue-300 font-bold'
                                  : 'text-[#102A43] dark:text-slate-200 hover:bg-[#F4F7FB] dark:hover:bg-slate-800'
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="truncate font-semibold">{b.name}</div>
                                {(b.code || b.address) && (
                                  <div className="text-[10px] text-[#64748B] dark:text-slate-400 truncate">
                                    {[b.code, b.address].filter(Boolean).join(' · ')}
                                  </div>
                                )}
                              </div>
                              {activeBranchId === b.id && (
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[#1565C0] dark:text-blue-400" />
                              )}
                            </button>
                          ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="inline-flex items-center gap-2 px-3 py-2.5 rounded-xl border border-[#CBD5E1] dark:border-slate-700 bg-[#F4F7FB] dark:bg-slate-800/90 text-xs sm:text-sm font-semibold text-[#102A43] dark:text-slate-200 whitespace-nowrap shrink-0">
                <Building2 className="w-4 h-4 text-[#1565C0] dark:text-blue-400 shrink-0" />
                <span>{operationalBranchName}</span>
              </div>
            )}
          </div>

          {/* Right Controls: Clean icon set on Mobile, full controls on PC */}
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Mobile-only compact Search icon button */}
            <button
              type="button"
              onClick={() => setGlobalSearchOpen(true)}
              className="lg:hidden w-10 h-10 flex items-center justify-center text-[#102A43] dark:text-slate-200 hover:bg-[#F4F7FB] dark:hover:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl cursor-pointer shrink-0"
              aria-label="Search products"
            >
              <Search className="w-4.5 h-4.5 text-[#1565C0] dark:text-blue-400" />
            </button>

            {/* Live Firestore Connectivity & Sync Trigger */}
            <button
              type="button"
              onClick={() => {
                if (!isOffline && offlineQueue.length > 0 && !syncingQueue) {
                  void syncOfflineQueue();
                }
              }}
              disabled={isOffline || syncingQueue || offlineQueue.length === 0}
              className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-[#E5EAF0] dark:border-slate-700 bg-[#F4F7FB] dark:bg-slate-800/80 text-[11px] font-medium text-[#64748B] dark:text-slate-300 whitespace-nowrap ${
                !isOffline && offlineQueue.length > 0 ? 'cursor-pointer hover:border-[#1565C0]' : 'cursor-default'
              }`}
              title={
                isOffline
                  ? 'Offline Mode — Changes queued locally for sync'
                  : syncingQueue
                  ? 'Syncing queued records to Firestore…'
                  : offlineQueue.length > 0
                  ? `Click to sync ${offlineQueue.length} pending record(s) now`
                  : 'Connected to Firestore Cloud'
              }
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  isOffline
                    ? 'bg-amber-500 animate-pulse'
                    : syncingQueue
                    ? 'bg-blue-500 animate-ping'
                    : offlineQueue.length > 0
                    ? 'bg-amber-500'
                    : 'bg-[#16A36A]'
                }`}
              />
              <span>
                {isOffline
                  ? 'Offline'
                  : syncingQueue
                  ? 'Syncing…'
                  : offlineQueue.length > 0
                  ? 'Sync Now'
                  : 'Live Sync'}
              </span>
              {offlineQueue.length > 0 && (
                <span className="font-mono-num text-[10px] font-bold text-amber-700 dark:text-amber-400">
                  ({offlineQueue.length})
                </span>
              )}
            </button>

            {/* Centralized Operational Notifications Bell */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setLowStockBellOpen((o) => !o)}
                className="relative p-2 text-[#102A43] dark:text-slate-300 hover:bg-[#F4F7FB] dark:hover:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl transition-colors cursor-pointer"
                aria-label="Notifications centre"
                title={
                  unreadAlertsCount > 0
                    ? `${unreadAlertsCount} unread operational alert(s)`
                    : 'No unread alerts'
                }
              >
                <Bell className="w-4 h-4 text-[#1565C0] dark:text-blue-400" />
                {unreadAlertsCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#E5484D] text-white text-[10px] font-mono-num font-bold flex items-center justify-center">
                    {unreadAlertsCount > 99 ? '99+' : unreadAlertsCount}
                  </span>
                )}
              </button>

              {lowStockBellOpen && (
                <div className="absolute right-0 mt-2 w-96 max-w-[92vw] bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl shadow-xl z-40 overflow-hidden">
                  <div className="px-4 py-3 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-bold text-[#102A43] dark:text-slate-100">
                        Notifications Centre ({centralAlerts.length})
                      </div>
                      <div className="text-[11px] text-[#64748B] dark:text-slate-400">
                        {unreadAlertsCount} unread · {activeBranchId === 'all' ? 'All Branches' : operationalBranchName}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      {unreadAlertsCount > 0 && (
                        <button
                          type="button"
                          onClick={handleMarkAllAlertsRead}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-[#1565C0] dark:text-blue-400 hover:bg-[#F4F7FB] dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                          title="Mark all as read"
                        >
                          <CheckCheck className="w-3.5 h-3.5" />
                          Mark read
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setLowStockBellOpen(false)}
                        className="p-1 text-[#64748B] hover:text-[#102A43] dark:hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Category Filters */}
                  <div className="px-3 py-2 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center gap-1 overflow-x-auto bg-[#F4F7FB]/60 dark:bg-slate-950/60">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'stock', label: 'Stock' },
                        { id: 'expiry', label: 'Expiry' },
                        { id: 'payments', label: 'Payments' },
                        { id: 'suppliers', label: 'Suppliers' },
                        { id: 'shifts', label: 'Shifts' },
                      ] as const
                    ).map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setNotifFilter(cat.id)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                          notifFilter === cat.id
                            ? 'bg-[#1565C0] text-white'
                            : 'text-[#64748B] dark:text-slate-400 hover:bg-white dark:hover:bg-slate-800'
                        }`}
                      >
                        {cat.label}
                      </button>
                    ))}
                  </div>

                  <div className="max-h-72 overflow-y-auto divide-y divide-[#E5EAF0] dark:divide-slate-800">
                    {filteredCentralAlerts.length === 0 ? (
                      <div className="p-5 text-xs text-[#64748B] dark:text-slate-400 text-center">
                        No alerts in this category.
                      </div>
                    ) : (
                      filteredCentralAlerts.slice(0, 15).map((alert) => (
                        <button
                          key={alert.id}
                          type="button"
                          onClick={() => {
                            if (alert.product) {
                              setInspectedProduct(alert.product);
                            } else if (alert.targetNav === 'inventory' && alert.inventoryTab) {
                              handleDashboardRoute({ view: 'inventory', tab: alert.inventoryTab });
                            } else {
                              setActiveNav(alert.targetNav);
                            }
                            setLowStockBellOpen(false);
                          }}
                          className={`w-full px-4 py-2.5 text-left hover:bg-[#F4F7FB] dark:hover:bg-slate-800/70 flex items-start justify-between gap-2.5 cursor-pointer ${
                            alert.unread ? 'bg-blue-50/40 dark:bg-blue-950/20' : ''
                          }`}
                        >
                          <div className="flex items-start gap-2 min-w-0">
                            <AlertTriangle
                              className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${
                                alert.severity === 'critical'
                                  ? 'text-[#E5484D]'
                                  : alert.severity === 'warning'
                                  ? 'text-[#F5A623]'
                                  : 'text-[#1565C0]'
                              }`}
                            />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-[#102A43] dark:text-slate-100 truncate">
                                {alert.title}
                              </div>
                              <div className="text-[11px] text-[#64748B] dark:text-slate-400 truncate">
                                {alert.detail}
                              </div>
                            </div>
                          </div>
                          <span
                            className={`font-mono-num text-[10px] font-bold shrink-0 px-1.5 py-0.5 rounded ${
                              alert.severity === 'critical'
                                ? 'bg-red-50 dark:bg-red-950/60 text-[#E5484D]'
                                : alert.severity === 'warning'
                                ? 'bg-amber-50 dark:bg-amber-950/60 text-[#D97706] dark:text-amber-400'
                                : 'bg-blue-50 dark:bg-blue-950/60 text-[#1565C0] dark:text-blue-400'
                            }`}
                          >
                            {alert.badge}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                  <div className="px-4 py-2.5 bg-[#F4F7FB] dark:bg-slate-950 border-t border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => {
                        handleDashboardRoute({ view: 'inventory', tab: 'low_stock' });
                        setLowStockBellOpen(false);
                      }}
                      className="text-xs font-semibold text-[#1565C0] dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      Low Stock Queue
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveNav('analytics');
                        setLowStockBellOpen(false);
                      }}
                      className="text-xs font-semibold text-[#1565C0] dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      Open BI Reports →
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Global AI System Guide & Business Advisor Button */}
            <button
              type="button"
              onClick={() => setAiGuideOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 bg-[#EFF6FF] dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 border border-blue-200 dark:border-blue-800 text-[#1565C0] dark:text-blue-300 text-xs font-bold rounded-xl transition-colors cursor-pointer shrink-0 whitespace-nowrap"
              aria-label="Open AI System Guide & Business Advisor"
              title="AI System Guide & Business Advisor"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">AI Guide</span>
            </button>

            {/* Help & Quick Guide Button (PC header) */}
            <button
              type="button"
              onClick={() => setHelpModalOpen(true)}
              className="hidden lg:inline-flex items-center gap-1 p-2 text-[#102A43] dark:text-slate-300 hover:bg-[#F4F7FB] dark:hover:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl transition-colors cursor-pointer"
              aria-label="POS help and keyboard shortcuts"
              title="Help & Keyboard Shortcuts (Shift+?)"
            >
              <HelpCircle className="w-4 h-4 text-[#1565C0] dark:text-blue-400" />
            </button>

            {/* Global One-Click New Sale CTA (PC header; mobile uses bottom bar & dashboard hero tile) */}
            {activeNav !== 'pos' && isCashierOrAboveRole && (
              <button
                type="button"
                onClick={() => setActiveNav('pos')}
                className="group hidden lg:inline-flex items-center gap-1.5 px-3 py-2 bg-[#16A36A] hover:bg-[#128758] text-white text-xs font-bold rounded-xl shadow-xs transition-colors cursor-pointer whitespace-nowrap"
                title={posShortcutHint ? `Jump directly to New Sale (${posShortcutHint})` : 'Jump directly to New Sale terminal'}
              >
                <ShoppingCart className="w-3.5 h-3.5" />
                <span>New Sale</span>
                {cart.length > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-white/20 text-[10px] font-mono-num">
                    {Math.round(cart.reduce((s, l) => s + l.qty, 0) * 1000) / 1000}
                  </span>
                )}
                {posShortcutHint && (
                  <kbd className="hidden group-hover:inline-block group-focus-visible:inline-block px-1 py-0.5 text-[9px] font-mono-num font-bold bg-white/20 text-white rounded border border-white/25">
                    {posShortcutHint}
                  </kbd>
                )}
              </button>
            )}

            {/* Register Shift Quick Status / CTA */}
            {activeShift ? (
              <button
                type="button"
                onClick={() => setActiveNav(canManageShifts ? 'shifts' : 'pos')}
                className="hidden sm:inline-flex items-center gap-2 px-3 py-2 bg-[#EFF6FF] dark:bg-blue-950/60 hover:bg-blue-100 border border-blue-200 dark:border-blue-800 text-[#1565C0] dark:text-blue-300 text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap"
              >
                <Wallet className="w-3.5 h-3.5" />
                <span className="font-mono-num">{formatKES(activeShift.expectedCash)}</span>
              </button>
            ) : canManageShifts ? (
              <button
                type="button"
                onClick={() => setOpenShiftModal(true)}
                title="Open Shift (Shift+O)"
                className="group hidden sm:inline-flex items-center gap-1.5 px-3 py-2 bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap"
              >
                <Wallet className="w-3.5 h-3.5" />
                <span>Open Shift</span>
                <kbd className="hidden group-hover:inline-block group-focus-visible:inline-block px-1 py-0.5 text-[9px] font-mono-num font-bold bg-white/20 text-white rounded border border-white/25">
                  Shift+O
                </kbd>
              </button>
            ) : null}

            {/* Quick Color Theme Picker Popover (PC header; Android accesses in Settings) */}
            <div className="hidden lg:block">
              <ColorThemePicker
                variant="popover"
                value={colorTheme}
                activeIndustryId={activeIndustry.id}
                onChange={(nextTheme) => {
                  setColorTheme(nextTheme);
                  notify(
                    nextTheme === 'auto'
                      ? `Color theme set to Auto (${activeIndustry.label}).`
                      : `Color theme changed to ${getColorThemeOption(nextTheme).label}.`,
                    'info'
                  );
                }}
              />
            </div>

            {/* Quick Light / Dark Mode Toggle */}
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              className="hidden sm:inline-flex p-2 text-[#102A43] dark:text-slate-300 hover:bg-[#F4F7FB] dark:hover:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl transition-colors cursor-pointer"
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              title={darkMode ? 'Light Mode' : 'Dark Mode'}
            >
              {darkMode ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-[#1565C0]" />}
            </button>

            <button
              type="button"
              onClick={() => setActiveNav('insight_online')}
              title="Open Insight Online Storefront & INSIGHT AI"
              className={`shrink-0 inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap border ${
                activeNav === 'insight_online'
                  ? 'bg-[#0D9488] text-white border-[#0D9488]'
                  : 'bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-300 border-teal-200 dark:border-teal-800 hover:bg-teal-100 dark:hover:bg-teal-900/60'
              }`}
            >
              <Globe className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Insight Online</span>
              <span className="sm:hidden">Online</span>
            </button>

            <div className="shrink-0">
              <PWAInstallButton variant="header" />
            </div>

            {/* User Profile, Pharmacy Name & Role */}
            <button
              type="button"
              onClick={() => setActiveNav('settings')}
              className="inline-flex items-center gap-2.5 p-1 lg:pl-1.5 lg:pr-3 lg:py-1.5 rounded-xl border border-[#E5EAF0] dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-[#F4F7FB] dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap max-w-[230px] shrink-0"
              title="My Profile, Photo & Settings"
            >
              {(() => {
                const avatarSrc = sanitizeProductPhotoUrl(activeStaff.photoUrl || firebaseUser?.photoURL || '');
                return avatarSrc ? (
                  <img
                    src={avatarSrc}
                    alt={activeStaff.displayName}
                    referrerPolicy="no-referrer"
                    className="w-7 h-7 rounded-full object-cover border border-[#E5EAF0] dark:border-slate-700 shrink-0"
                  />
                ) : (
                  <div
                    className="w-7 h-7 rounded-lg text-white text-[11px] font-bold flex items-center justify-center shrink-0"
                    style={{ backgroundColor: 'var(--brand-primary)' }}
                  >
                    {userInitials || 'IP'}
                  </div>
                );
              })()}
              <div className="hidden md:block text-left min-w-0">
                <div className="text-xs font-bold text-[#102A43] dark:text-white truncate">
                  {settings.pharmacyName}
                </div>
                <div className="text-[10px] text-[#64748B] dark:text-slate-400 capitalize truncate">
                  {activeStaff.role} · {activeStaff.displayName}
                </div>
              </div>
            </button>

            {/* Always-Visible Mobile Log Out Button */}
            <button
              type="button"
              onClick={handleSignOut}
              title="Log Out"
              aria-label="Log Out"
              className="lg:hidden inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-red-200 dark:border-red-800/70 bg-red-50 dark:bg-red-950/50 hover:bg-red-100 dark:hover:bg-red-900/60 text-red-700 dark:text-red-300 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              <span>Log Out</span>
            </button>
          </div>
        </header>

        {/* Main Workspace Canvas (padded bottom for fixed Android nav bar) */}
        <main className="flex-1 min-w-0 max-w-full overflow-x-clip p-4 sm:p-6 pb-28 lg:pb-8 max-w-[1440px] w-full mx-auto space-y-5">
          {/* Clearly Visible Back Navigation Bar (Android & PC on every sub-page) */}
          {activeNav !== 'home' && (
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={handleGoBack}
                  className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 bg-white dark:bg-slate-900 hover:bg-[#EFF6FF] dark:hover:bg-slate-800 text-[#1565C0] dark:text-blue-300 border-2 border-[#1565C0]/30 dark:border-blue-500/40 rounded-xl text-sm font-bold shadow-xs transition-colors cursor-pointer shrink-0"
                  aria-label="Go back to previous page"
                >
                  <ArrowLeft className="w-4 h-4 stroke-[2.5] shrink-0" />
                  <span>Back</span>
                </button>
                <span className="text-xs font-semibold text-[#64748B] dark:text-slate-400 truncate">
                  {navItems.find((n) => n.id === activeNav)?.label || ''}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveNav('home')}
                className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 bg-white dark:bg-slate-900 hover:bg-[#F4F7FB] dark:hover:bg-slate-800 text-[#64748B] dark:text-slate-300 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-xs font-semibold cursor-pointer shrink-0"
                aria-label="Go to Dashboard Home"
              >
                <Home className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">Home</span>
              </button>
            </div>
          )}
          {/* Suspended Workspace Notice */}
          {isWorkspaceSuspended && (
            <div className="rounded-xl border p-4 flex flex-wrap items-center justify-between gap-4 text-xs bg-red-50 dark:bg-red-950/60 border-red-200 dark:border-red-800 text-red-900 dark:text-red-200">
              <div className="flex items-start gap-3 min-w-0">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="font-bold">Business Workspace Suspended</div>
                  <div className="mt-0.5 opacity-90">
                    This workspace has been paused by Platform Administration. All sales, stock, and historical records remain safely preserved.
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setActiveNav('billing')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-lg cursor-pointer whitespace-nowrap"
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  Billing &amp; Support
                </button>
                <button
                  type="button"
                  onClick={() => setBusinessSwitcherOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white dark:bg-slate-900 border border-red-200 dark:border-red-700 text-red-800 dark:text-red-200 font-semibold rounded-lg cursor-pointer whitespace-nowrap"
                >
                  <Building2 className="w-3.5 h-3.5" />
                  Switch Business
                </button>
              </div>
            </div>
          )}

          {/* Subscription Expiry & Renewal Alert Banner */}
          {effectiveSubscription &&
            effectiveReminderStage &&
            activeNav !== 'billing' &&
            !isWorkspaceSuspended &&
            (effectiveReminderStage === 'expired' ||
              dismissedExpiryStage !==
                `${effectiveReminderStage}_${effectiveSubscription.expiryDate || effectiveSubscription.nextBillingDate}`) && (
              <div
                className={`rounded-xl border p-4 flex flex-wrap items-center justify-between gap-4 text-xs ${
                  effectiveReminderStage === 'expired' || effectiveReminderStage === '0d' || effectiveReminderStage === '1d'
                    ? 'bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-800 text-red-900 dark:text-red-200'
                    : 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                }`}
              >
                <div className="flex items-start gap-3 min-w-0">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="font-bold">
                      {(() => {
                        const isTrialBanner = String(effectiveSubscription.lastPaymentRef || '')
                          .toUpperCase()
                          .includes('FREE-TRIAL');
                        const label = isTrialBanner
                          ? 'Free Trial'
                          : PLAN_CATALOG[normalizePlanId(effectiveSubscription.plan)].name;
                        if (effectiveReminderStage === 'expired') return `${label} Expired`;
                        if (effectiveReminderStage === '0d') return `${label} Ends Today`;
                        if (effectiveReminderStage === '1d') return `${label} Ends Tomorrow (1 Day Left)`;
                        if (effectiveReminderStage === '2d') return `${label} Ends in 2 Days`;
                        if (effectiveReminderStage === '3d') return `${label} Ends in 3 Days`;
                        return `${label} Renews in ${Math.max(
                          0,
                          computeDaysRemaining(
                            effectiveSubscription.expiryDate || effectiveSubscription.nextBillingDate
                          )
                        )} Days`;
                      })()}
                    </div>
                    <div className="mt-0.5 opacity-90">
                      {effectiveReminderStage === 'expired'
                        ? 'Your data is safely preserved. Renew your plan to restore POS checkouts and reports.'
                        : `Next ${CYCLE_LABELS[normalizeBillingCycle(effectiveSubscription.billingCycle)].toLowerCase()} renewal (${formatKES(
                            getPlanCyclePriceKes(
                              effectiveSubscription.plan,
                              effectiveSubscription.billingCycle,
                              pricingConfig
                            )
                          )}) is due on ${
                            effectiveSubscription.expiryDate || effectiveSubscription.nextBillingDate
                          }.`}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setActiveNav('billing')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#1565C0] hover:bg-[#104E96] text-white font-semibold rounded-lg cursor-pointer whitespace-nowrap"
                  >
                    <CreditCard className="w-3.5 h-3.5" />
                    {effectiveReminderStage === 'expired' ? 'Renew Subscription' : 'Renew Now'}
                  </button>
                  {effectiveReminderStage !== 'expired' && (
                    <button
                      type="button"
                      onClick={() =>
                        setDismissedExpiryStage(
                          `${effectiveReminderStage}_${
                            effectiveSubscription.expiryDate || effectiveSubscription.nextBillingDate
                          }`
                        )
                      }
                      className="p-1.5 opacity-70 hover:opacity-100 cursor-pointer"
                      aria-label="Dismiss reminder for now"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            )}

          {/* Prompt cached-session user to re-authenticate when online so queued sales sync */}
          {!isOffline && authChecked && activeStaff && !firebaseUser && (
            <div className="bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
              <span className="font-medium text-amber-900 dark:text-amber-200">
                Connection restored — sign in to sync{' '}
                {offlineQueue.length > 0 ? `${offlineQueue.length} queued record(s)` : 'with Firestore'}.
              </span>
              <button
                type="button"
                onClick={() => {
                  signedOutExplicitlyRef.current = true;
                  setSignedOutExplicitly(true);
                  setOfflineStaffProfile(null);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-semibold rounded-lg cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Sign In to Sync
              </button>
            </div>
          )}

          {/* Quick Sample Seed Banner on fresh empty database */}
          {!dataLoading && products.length === 0 && activeStaff.role === 'admin' && (
            <div className="bg-[#EFF6FF] dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-sm font-bold text-[#102A43] dark:text-blue-200">Inventory Empty</h2>
                <p className="text-xs text-[#64748B] dark:text-blue-300 mt-0.5">
                  Load sample {activeIndustry.itemNounPlural.toLowerCase()} or add {activeIndustry.itemNoun.toLowerCase()} items in Products &amp; Inventory.
                </p>
              </div>
              <button
                type="button"
                disabled={seeding || isOffline}
                onClick={handleQuickSeed}
                className="inline-flex items-center gap-2 px-4 py-2 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Database className="w-4 h-4" />
                {seeding ? 'Loading…' : isOffline ? 'Offline' : 'Load Sample Catalog'}
              </button>
            </div>
          )}

          {dataLoading ? (
            <div className="space-y-6">
              <div className="h-32 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl animate-pulse" />
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                {[1, 2, 3, 4].map((n) => (
                  <div
                    key={n}
                    className="h-32 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl animate-pulse"
                  />
                ))}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
                {[1, 2, 3, 4, 5].map((n) => (
                  <div
                    key={n}
                    className="h-64 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-xl animate-pulse"
                  />
                ))}
              </div>
            </div>
          ) : (
            <>
              {activeNav === 'home' && (
                <HomeDashboardView
                  staff={activeStaff}
                  settings={settings}
                  products={products}
                  batches={batches}
                  sales={sales}
                  patients={patients}
                  prescriptions={prescriptions}
                  activeShift={activeShift}
                  activeBranchId={activeBranchId}
                  branches={availableBranches}
                  onInspectProduct={(prod) => setInspectedProduct(prod)}
                  onQuickAddToPos={handleQuickAddToPos}
                  onPrintSale={(sale) => setPrintSale(sale)}
                  onRoute={handleDashboardRoute}
                  onOpenAiGuide={() => setAiGuideOpen(true)}
                />
              )}
              {activeNav === 'pos' && (
                <PosTerminalView
                  staff={activeStaff}
                  settings={settings}
                  mpesaConfig={mpesaConfig}
                  etimsConfig={etimsConfig}
                  products={products}
                  batches={batches}
                  patients={patients}
                  prescriptions={prescriptions}
                  activeShift={activeShift}
                  activeBranchId={operationalBranchId}
                  activeBranchName={operationalBranchName}
                  subscription={effectiveSubscription}
                  onOpenBilling={() => setActiveNav('billing')}
                  onEnsureRegisterShift={ensureBasicRegisterShift}
                  isOffline={isOffline}
                  isLoading={dataLoading}
                  cart={cart}
                  setCart={setCart}
                  selectedPatientId={selectedPatientId}
                  setSelectedPatientId={setSelectedPatientId}
                  linkedRxId={linkedRxId}
                  setLinkedRxId={setLinkedRxId}
                  heldCarts={heldCarts}
                  setHeldCarts={setHeldCarts}
                  onOpenShiftModal={() => setOpenShiftModal(true)}
                  onOpenSettings={() => setActiveNav('settings')}
                  onInspectProduct={(prod) => setInspectedProduct(prod)}
                  onQueueOfflineSale={handleQueueOfflineSale}
                  onQueueOfflineOp={handleQueueOfflineOp}
                  onSaleCompleted={(sale) => {
                    const hasMpesa = sale.payments.some((p) => p.method === 'mpesa' && p.amount > 0);
                    setAutoPrintSaleId(hasMpesa ? sale.id : null);
                    setPrintSale(sale);
                    notify(
                      hasMpesa
                        ? `M-Pesa payment confirmed · Receipt ${sale.receiptNumber} (${formatKES(sale.grandTotal)}).`
                        : `Receipt ${sale.receiptNumber} settled (${formatKES(sale.grandTotal)}).`,
                      'success'
                    );
                  }}
                  onNotify={notify}
                  pendingAiCheckout={pendingAiCheckout}
                  onConsumePendingAiCheckout={() => setPendingAiCheckout(null)}
                />
              )}
              {activeNav === 'prescriptions' && (
                <PrescriptionsView
                  staff={activeStaff}
                  prescriptions={prescriptions}
                  patients={patients}
                  products={products}
                  subscription={effectiveSubscription}
                  onOpenBilling={() => setActiveNav('billing')}
                  onSendToPos={handleLoadRxToPos}
                  onNotify={notify}
                />
              )}
              {activeNav === 'patients' && (
                <PatientsView
                  staff={activeStaff}
                  settings={settings}
                  patients={patients}
                  prescriptions={prescriptions}
                  sales={sales}
                  activeBranchId={activeBranchId === 'all' ? undefined : activeBranchId}
                  activeBranchName={activeBranchId === 'all' ? undefined : operationalBranchName}
                  isOffline={isOffline}
                  onQueueOfflineOp={handleQueueOfflineOp}
                  openAddNonce={patientAddNonce}
                  onConsumeAddNonce={() => setPatientAddNonce(0)}
                  onStartPosForPatient={(patId) => {
                    setSelectedPatientId(patId);
                    setActiveNav('pos');
                  }}
                  onNotify={notify}
                />
              )}
              {activeNav === 'inventory' && (
                <InventoryView
                  staff={activeStaff}
                  settings={settings}
                  products={products}
                  batches={batches}
                  priceHistory={priceHistory}
                  sales={sales}
                  purchaseOrders={purchaseOrders}
                  suppliers={suppliers}
                  adjustments={adjustments}
                  branches={availableBranches}
                  branchTransfers={branchTransfers}
                  activeBranchId={activeBranchId}
                  isOffline={isOffline}
                  onQueueOfflineOp={handleQueueOfflineOp}
                  subscription={effectiveSubscription}
                  onOpenBilling={() => setActiveNav('billing')}
                  navigationIntent={inventoryIntent}
                  onConsumeIntent={() => setInventoryIntent(null)}
                  onCreatePurchaseOrderFromRestock={(draftItems) => {
                    setPendingReorderDraft(draftItems);
                    setActiveNav('suppliers');
                  }}
                  onInspectProduct={(prod) => setInspectedProduct(prod)}
                  onNotify={notify}
                />
              )}
              {activeNav === 'requested' && (isCashierOrAboveRole || isAccountantRole) && (
                <RequestedItemsView
                  staff={activeStaff}
                  settings={settings}
                  activeBranchId={activeBranchId === 'all' ? undefined : activeBranchId}
                  activeBranchName={activeBranchId === 'all' ? undefined : operationalBranchName}
                  isOffline={isOffline}
                  onNotify={notify}
                />
              )}
              {activeNav === 'suppliers' && (isPharmacistOrAdmin || isAccountantRole) && (
                <SuppliersView
                  staff={activeStaff}
                  industryId={activeIndustry.id}
                  suppliers={suppliers}
                  purchaseOrders={purchaseOrders}
                  supplierPayments={supplierPayments}
                  products={products}
                  branches={availableBranches}
                  activeBranchId={operationalBranchId}
                  activeBranchName={operationalBranchName}
                  isOffline={isOffline}
                  onQueueOfflineOp={handleQueueOfflineOp}
                  pendingReorderDraft={pendingReorderDraft}
                  onConsumeReorderDraft={() => setPendingReorderDraft([])}
                  onNotify={notify}
                />
              )}
              {activeNav === 'shifts' && (
                <ShiftsAndSalesView
                  staff={activeStaff}
                  settings={settings}
                  etimsConfig={etimsConfig}
                  shifts={shifts}
                  activeShift={activeShift}
                  sales={sales}
                  batches={batches}
                  products={products}
                  activeBranchId={activeBranchId}
                  isOffline={isOffline}
                  onQueueOfflineOp={handleQueueOfflineOp}
                  subscription={effectiveSubscription}
                  onOpenBilling={() => setActiveNav('billing')}
                  onOpenShiftModal={() => setOpenShiftModal(true)}
                  onPrintSale={(s) => setPrintSale(s)}
                  onNotify={notify}
                />
              )}
              {activeNav === 'analytics' && (
                <AnalyticsView
                  staff={activeStaff}
                  settings={settings}
                  sales={sales}
                  products={products}
                  batches={batches}
                  shifts={shifts}
                  expenses={expenses}
                  dailyClosures={dailyClosures}
                  suppliers={suppliers}
                  purchaseOrders={purchaseOrders}
                  supplierPayments={supplierPayments}
                  adjustments={adjustments}
                  patients={patients}
                  prescriptions={prescriptions}
                  mpesaTransactions={mpesaTransactions}
                  branches={availableBranches}
                  branchTransfers={branchTransfers}
                  staffList={staffList}
                  activeBranchId={activeBranchId}
                  subscription={effectiveSubscription}
                  onOpenBilling={() => setActiveNav('billing')}
                  onChangeBranchId={(id) => {
                    if ((isPharmacistOrAdmin || isAccountantRole) && canMultiBranch) {
                      setActiveBranchId(id);
                    }
                  }}
                  isOffline={isOffline}
                  activeBusinessId={activeBusinessId}
                  businessesList={businessesList}
                  auditLogs={auditLogs}
                  sheetsRealtime={sheetsRealtime}
                  onQueueOfflineOp={handleQueueOfflineOp}
                  onInspectProduct={(prod) => setInspectedProduct(prod)}
                  onOpenSettings={() => setActiveNav('settings')}
                  onNavigateToView={(v) => setActiveNav(v)}
                  onCreatePurchaseOrderFromRestock={(draftItems) => {
                    setPendingReorderDraft(draftItems);
                    setActiveNav('suppliers');
                  }}
                  onNotify={notify}
                />
              )}
              {activeNav === 'insight_online' && (
                <InsightOnlineDashboardView
                  businessId={activeBusinessId}
                  settings={settings}
                  industryId={activeIndustry.id}
                  staff={activeStaff}
                  isAdmin={isOwnerAdmin}
                  isOffline={isOffline}
                  branches={availableBranches}
                  products={products}
                  batches={batches}
                  sales={sales}
                  onlineSubscription={effectiveOnlineSubscription}
                  onSubscriptionUpdated={setOnlineSubscription}
                  onPreviewStorefront={(slug) => setPreviewStoreSlug(slug)}
                  onNotify={notify}
                />
              )}
              {activeNav === 'billing' && (
                <BillingView
                  staff={activeStaff}
                  settings={settings}
                  subscription={effectiveSubscription}
                  billingSnapshot={billingSnapshot}
                  invoices={billingInvoices}
                  activeBusinessId={activeBusinessId}
                  activeIndustryId={activeIndustry.id}
                  pricingConfig={pricingConfig}
                  businesses={businessesList}
                  isOffline={isOffline}
                  onSnapshotUpdated={(snap) => void applyServerBillingSnapshot(snap, true)}
                  onPaymentVerified={() => setActiveNav('home')}
                  onPricingUpdated={setPricingConfig}
                  onWorkspaceReset={handleWorkspaceReset}
                  onNotify={notify}
                />
              )}
              {activeNav === 'settings' && (
                <StaffAndSettingsView
                  staff={activeStaff}
                  staffList={staffList}
                  staffInvites={staffInvites}
                  settings={settings}
                  mpesaConfig={mpesaConfig}
                  etimsConfig={etimsConfig}
                  branches={branches}
                  auditLogs={auditLogs}
                  hasCatalogData={products.length > 0}
                  darkMode={darkMode}
                  colorTheme={colorTheme}
                  fontSize={fontSize}
                  fontStyle={fontStyle}
                  isOffline={isOffline}
                  onQueueOfflineOp={handleQueueOfflineOp}
                  onWorkspaceReset={handleWorkspaceReset}
                  onToggleDarkMode={() => setDarkMode((d) => !d)}
                  onChangeColorTheme={setColorTheme}
                  onChangeFontSize={setFontSize}
                  onChangeFontStyle={setFontStyle}
                  subscription={effectiveSubscription}
                  onOpenBilling={() => setActiveNav('billing')}
                  onNavigate={(tab) => setActiveNav(tab)}
                  onNotify={notify}
                  activeBusinessId={activeBusinessId}
                  businessesList={businessesList}
                  products={products}
                  batches={batches}
                  sales={sales}
                  patients={patients}
                  expenses={expenses}
                  sheetsRealtime={sheetsRealtime}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Android / Mobile Bottom Navigation Bar: Solid GPU-pinned bar with constant visible icons */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 grid grid-cols-5 pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_20px_rgba(15,23,42,0.08)] [transform:translateZ(0)] will-change-transform"
      >
        {(isAccountantRole
          ? ([
              { id: 'home', label: 'Home', icon: Home },
              { id: 'shifts', label: 'Sales', icon: Receipt },
              { id: 'analytics', label: 'Reports', icon: BarChart3 },
              { id: 'inventory', label: 'Stock', icon: Package },
              { id: 'billing', label: 'Billing', icon: CreditCard },
            ] as const)
          : !isPharmacistOrAdmin
            ? ([
                { id: 'home', label: 'Home', icon: Home },
                { id: 'pos', label: 'Sell', icon: ShoppingCart },
                { id: 'patients', label: 'Customers', icon: HeartPulse },
                { id: 'requested', label: 'Requests', icon: BookmarkPlus },
                { id: 'shifts', label: 'Sales', icon: Receipt },
              ] as const)
            : ([
                { id: 'home', label: 'Home', icon: Home },
                { id: 'pos', label: 'Sell', icon: ShoppingCart },
                { id: 'inventory', label: 'Stock', icon: Package },
                { id: 'requested', label: 'Requests', icon: BookmarkPlus },
                { id: isOwnerAdmin ? 'settings' : 'shifts', label: isOwnerAdmin ? 'More' : 'Sales', icon: isOwnerAdmin ? Settings : Receipt },
              ] as const)
        ).map(({ id, label, icon: Icon }, idx) => {
          const active = activeNav === id;
          return (
            <button
              key={`${id}-${idx}`}
              type="button"
              onClick={() => setActiveNav(id)}
              className={`relative h-16 flex flex-col items-center justify-center gap-1 text-[11px] font-bold tracking-tight transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? 'text-[#1565C0] dark:text-blue-400'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 inset-x-4 h-0.5 rounded-b-full bg-[#1565C0] dark:bg-blue-400"
                />
              )}
              <Icon className="w-5 h-5 shrink-0" />
              <span className="leading-none">{label}</span>
            </button>
          );
        })}
      </nav>

      {/* Open Shift Modal */}
      {openShiftModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleOpenShift}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-sm overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Open Register Shift</h3>
              <button type="button" onClick={() => setOpenShiftModal(false)} className="p-1.5 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 text-xs">
              <p className="text-slate-600 dark:text-slate-400">
                Optional drawer cash for{' '}
                <span className="font-semibold text-slate-900 dark:text-slate-100">{activeStaff.displayName}</span>.
                No carryover money from yesterday is required to start selling.
              </p>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Starting Cash Float (KES — optional)
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={openingFloatInput}
                  onChange={(e) => setOpeningFloatInput(e.target.value)}
                  placeholder="0"
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 font-mono-num text-sm"
                />
              </div>
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setOpenShiftModal(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={openingShift}
                className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                {openingShift ? 'Opening…' : 'Start Shift'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Global Search Stock Modal */}
      {globalSearchOpen && (
        <GlobalStockSearchModal
          products={products}
          batches={branchScopedBatches}
          industryId={activeIndustry.id}
          onSelectProduct={(prod) => setInspectedProduct(prod)}
          onClose={() => setGlobalSearchOpen(false)}
        />
      )}

      {/* Clicking Any Product Opens Quick Action Prompt (New Sale / Add Stock) */}
      {inspectedProduct && (
        <ProductQuickActionModal
          product={inspectedProduct}
          batches={branchScopedBatches}
          suppliers={suppliers}
          staff={activeStaff}
          activeBranchId={operationalBranchId}
          activeBranchName={operationalBranchName}
          industryId={activeIndustry.id}
          isOffline={isOffline}
          onQueueOfflineOp={handleQueueOfflineOp}
          onNewSale={(prod) => handleQuickAddToPos(prod)}
          onGoToInventory={() => setActiveNav('inventory')}
          onNotify={notify}
          onClose={() => setInspectedProduct(null)}
        />
      )}

      {/* Printable Receipt, Dosage Labels & WhatsApp / Email Modal */}
      {printSale && (
        <PrintModal
          sale={printSale}
          settings={settings}
          patient={printPatient}
          isOffline={isOffline}
          autoPrintOnOpen={autoPrintSaleId === printSale.id}
          onNewSale={() => {
            setAutoPrintSaleId(null);
            setPrintSale(null);
            setActiveNav('pos');
          }}
          onClose={() => {
            setAutoPrintSaleId(null);
            setPrintSale(null);
          }}
        />
      )}

      {/* Instant Business Workspace Switcher & New Business Modal */}
      {businessSwitcherOpen && (
        <BusinessSwitcherModal
          businesses={businessesList}
          activeBusinessId={activeBusinessId}
          staff={activeStaff}
          isAdmin={activeStaff.role === 'admin' || isBootstrapAdminUser}
          isOffline={isOffline}
          onlineSubscription={effectiveOnlineSubscription}
          onlineStoreSlug={onlineStoreSlug}
          onOpenInsightOnline={() => setActiveNav('insight_online')}
          onOpenPublicStorefront={(slug) => setPreviewStoreSlug(slug)}
          onSwitchBusiness={handleSwitchBusiness}
          onNotify={notify}
          onClose={() => setBusinessSwitcherOpen(false)}
        />
      )}

      {/* Global AI System Guide & Business Advisor Drawer */}
      <AiSystemGuideDrawer
        open={aiGuideOpen}
        onClose={() => setAiGuideOpen(false)}
        tenantId={activeBusinessId && !isRootLegacyBusiness(activeBusinessId) ? `biz_${activeBusinessId}` : undefined}
        currentPage={activeNav === 'insight_online' ? 'home' : activeNav}
        currentPageLabel={navItems.find((n) => n.id === activeNav)?.label || 'Dashboard'}
        userRole={activeStaff.role}
        planName={
          effectiveSubscription
            ? `${PLAN_CATALOG[normalizePlanId(effectiveSubscription.plan)].name}`
            : 'Premium Plan'
        }
        accessiblePages={visibleNavItems.map((n) => `${n.label} (${n.id})`)}
        settings={settings}
        branchName={activeBranchId === 'all' ? 'All Branches' : operationalBranchName}
        activeBranchId={operationalBranchId}
        staff={activeStaff}
        branches={branches}
        sales={sales}
        products={products}
        batches={batches}
        patients={patients}
        expenses={expenses}
        suppliers={suppliers}
        adjustments={adjustments}
        purchaseOrders={purchaseOrders}
        cart={cart}
        setCart={setCart}
        heldCarts={heldCarts}
        setHeldCarts={setHeldCarts}
        selectedPatientId={selectedPatientId}
        setSelectedPatientId={setSelectedPatientId}
        activeShift={activeShift}
        onOpenShiftModal={() => setOpenShiftModal(true)}
        setTheme={(theme) => setDarkMode(theme === 'dark')}
        canUseAiAdvisor={effectiveSubscription ? hasFeatureAccess(effectiveSubscription, 'ai_advisor') : true}
        isOffline={isOffline}
        onNavigate={(navId) => setActiveNav(navId)}
        onOpenBilling={() => setActiveNav('billing')}
        onExecuteSaleDraft={handleExecuteAiSaleDraft}
        onNotify={notify}
      />

      {/* Quick Help & Keyboard Shortcuts Modal */}
      {helpModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl w-full max-w-lg overflow-hidden shadow-xl">
            <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-[#102A43] dark:text-white">
                {activeIndustry.productIdentity} Keyboard Shortcuts &amp; Guide
              </h3>
              <button
                type="button"
                onClick={() => setHelpModalOpen(false)}
                className="p-1.5 text-[#64748B] hover:text-[#102A43] dark:hover:text-white cursor-pointer"
                aria-label="Close help modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-xs text-[#64748B] dark:text-slate-300 max-h-[70vh] overflow-y-auto">
              <div>
                <div className="font-bold uppercase tracking-wider text-[10px] text-[#1565C0] dark:text-blue-400 mb-2">
                  Global Navigation
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {[
                    ['Global Stock Search', 'Ctrl+K'],
                    ['Shortcuts Guide', 'Shift+?'],
                    ['Switch Sidebar Pages', 'Ctrl+Shift+1–9'],
                    ['Open Shift / Register', 'Shift+O'],
                    ['Close Modal / Dialog', 'Esc'],
                  ].map(([label, keys]) => (
                    <div key={label} className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#F4F7FB] dark:bg-slate-800/70">
                      <span>{label}</span>
                      <kbd className="px-1.5 py-0.5 text-[10px] font-mono-num font-bold bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 rounded text-[#102A43] dark:text-slate-100 whitespace-nowrap">
                        {keys}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div className="font-bold uppercase tracking-wider text-[10px] text-[#1565C0] dark:text-blue-400 mb-2">
                  New Sale / Checkout Terminal
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {[
                    ['Search / Barcode Input', 'Ctrl+/'],
                    ['Quick Add Customer', 'Shift+U'],
                    ['Park / Hold Cart', 'Shift+H'],
                    ['Clear Cart', 'Shift+X'],
                    ['Proceed to Payment', 'Ctrl+↵'],
                    ['Cash / M-Pesa / Card / Ins', 'Ctrl+Shift+1–4'],
                    ['Complete Sale & Print', 'Ctrl+↵'],
                  ].map(([label, keys]) => (
                    <div key={label} className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#F4F7FB] dark:bg-slate-800/70">
                      <span>{label}</span>
                      <kbd className="px-1.5 py-0.5 text-[10px] font-mono-num font-bold bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 rounded text-[#102A43] dark:text-slate-100 whitespace-nowrap">
                        {keys}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div className="font-bold uppercase tracking-wider text-[10px] text-[#1565C0] dark:text-blue-400 mb-2">
                  Inventory &amp; Stock
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {[
                    ['Focus Stock Search', 'Ctrl+/'],
                    [`Add New ${activeIndustry.itemNoun}`, 'Shift+N'],
                    ['Export Stock CSV', 'Shift+E'],
                  ].map(([label, keys]) => (
                    <div key={label} className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#F4F7FB] dark:bg-slate-800/70">
                      <span>{label}</span>
                      <kbd className="px-1.5 py-0.5 text-[10px] font-mono-num font-bold bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 rounded text-[#102A43] dark:text-slate-100 whitespace-nowrap">
                        {keys}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="px-6 py-3.5 bg-[#F4F7FB] dark:bg-slate-950 border-t border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#64748B] dark:text-slate-400">
                Tip: On Mac, use <kbd className="font-mono-num font-semibold">⌘</kbd> in place of <kbd className="font-mono-num font-semibold">Ctrl</kbd>.
              </span>
              <button
                type="button"
                onClick={() => setHelpModalOpen(false)}
                className="group inline-flex items-center gap-1.5 px-4 py-2 bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-semibold rounded-lg cursor-pointer"
                title="Close (Esc)"
              >
                <span>Got it</span>
                <kbd className="hidden group-hover:inline-block group-focus-visible:inline-block px-1 py-0.5 text-[10px] font-mono-num bg-white/20 text-white rounded border border-white/25">Esc</kbd>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Non-blocking Toast */}
      {toast && (
        <div
          className={`fixed bottom-20 lg:bottom-5 right-5 z-50 px-4 py-3 rounded-xl border text-xs font-medium shadow-sm transition-all ${
            toast.tone === 'error'
              ? 'bg-red-50 dark:bg-red-950 border-red-200 dark:border-red-800 text-red-900 dark:text-red-200'
              : toast.tone === 'success'
              ? 'bg-[#102A43] border-[#102A43] text-white'
              : 'bg-white dark:bg-slate-900 border-[#E5EAF0] dark:border-slate-700 text-[#102A43] dark:text-slate-100'
          }`}
        >
          {toast.msg}
        </div>
      )}
      </div>
    </div>
    </ProductIndustryProvider>
  );
}

function resolvePublicStoreSlugFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const qSlug = (params.get('store') || '').trim().toLowerCase();
    if (qSlug) return qSlug;
    const match = window.location.pathname.match(/^\/store\/([^/]+)/i);
    if (match?.[1]) return decodeURIComponent(match[1]).trim().toLowerCase();
  } catch {
    return null;
  }
  return null;
}

export default function App() {
  const publicStoreSlug = resolvePublicStoreSlugFromLocation();
  if (publicStoreSlug) {
    return (
      <ErrorBoundary>
        <InsightOnlineStorefrontView slug={publicStoreSlug} />
      </ErrorBoundary>
    );
  }
  return (
    <ErrorBoundary>
      <ChemistPosApp />
    </ErrorBoundary>
  );
}
