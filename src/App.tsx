import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  BarChart3,
  Bell,
  ClipboardCheck,
  CreditCard,
  Database,
  HeartPulse,
  Home,
  LogOut,
  Menu,
  Moon,
  Package,
  PackageX,
  Receipt,
  RefreshCw,
  Search,
  Settings,
  ShoppingCart,
  Sun,
  Truck,
  Wallet,
  X,
} from 'lucide-react';
import { AuthGate } from './components/AuthGate';
import { BrandLogo } from './components/BrandLogo';
import { ErrorBoundary } from './components/ErrorBoundary';
import { GlobalStockSearchModal } from './components/GlobalStockSearchModal';
import { PrintModal } from './components/PrintModal';
import { ProductQuickActionModal } from './components/ProductQuickActionModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import {
  buildReportEmailPayload,
  computeHighMarginProducts,
  formatKES,
  generateDocId,
  getExpiryTier,
  getFefoBatches,
  parseTimestamp,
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
  enqueueOfflineOp,
  getOfflineQueue,
  loadOfflineSnapshot,
  markStaffLoggedOut,
  OfflineQueuedOp,
  QueuedSaleOp,
  QueuedShiftOpenOp,
  replaceOfflineQueue,
  saveActiveStaffCache,
  saveOfflineSnapshot,
} from './lib/offlineCache';
import {
  clearAllSessionProgress,
  getSessionScrollY,
  saveSessionScrollY,
  useSessionState,
} from './lib/sessionProgress';
import { seedSamplePharmacyData } from './lib/seedData';
import {
  BillingInvoice,
  BLUEPRINT_LIMITS,
  CartItem,
  DailyClosure,
  Expense,
  FontSizePreference,
  FontStylePreference,
  HeldCart,
  InventoryBatch,
  MpesaDarajaConfig,
  Patient,
  Prescription,
  Product,
  PurchaseOrder,
  Sale,
  Shift,
  StaffInvite,
  StaffMember,
  StockAdjustment,
  StoreSettings,
  SubscriptionPlan,
  Supplier,
} from './types/pharmacy';
import { AnalyticsView } from './views/AnalyticsView';
import { BillingView } from './views/BillingView';
import { HomeDashboardView } from './views/HomeDashboardView';
import { InventoryView } from './views/InventoryView';
import { PatientsView } from './views/PatientsView';
import { PosTerminalView } from './views/PosTerminalView';
import { PrescriptionsView } from './views/PrescriptionsView';
import { ShiftsAndSalesView } from './views/ShiftsAndSalesView';
import { StaffAndSettingsView } from './views/StaffAndSettingsView';
import { SuppliersView } from './views/SuppliersView';

type NavSection =
  | 'home'
  | 'pos'
  | 'prescriptions'
  | 'patients'
  | 'inventory'
  | 'suppliers'
  | 'shifts'
  | 'analytics'
  | 'billing'
  | 'settings';

const DEFAULT_SETTINGS: StoreSettings = {
  pharmacyName: 'BlueCross POS',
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
  receiptFooter: 'Thank you for choosing BlueCross POS.',
  lowStockDefaultThreshold: 20,
  expiryAlertDays: 90,
  dailyRevenueGoal: 50000,
  autoEmailReportsEnabled: false,
  autoReportEmail: '',
  autoReportCadence: 'on_eod_close',
  autoReportTime: '20:00',
  lastAutoReportDate: '',
};

function ChemistPosApp() {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [staffProfile, setStaffProfile] = useState<StaffMember | null>(null);
  const [offlineStaffProfile, setOfflineStaffProfile] = useSessionState<StaffMember | null>(
    'app_offline_staff',
    null
  );
  const [authLoading, setAuthLoading] = useState(true);
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [offlineWarning, setOfflineWarning] = useState<string | null>(null);
  const [offlineQueue, setOfflineQueue] = useState<OfflineQueuedOp[]>(() => getOfflineQueue());
  const [syncingQueue, setSyncingQueue] = useState(false);

  const wasOfflineRef = useRef<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const syncingRef = useRef<boolean>(false);
  const autoTrialStartedRef = useRef<boolean>(false);
  const initialLowStockNotifiedRef = useRef<boolean>(false);
  const autoReportSendingRef = useRef<boolean>(false);
  const scrollRestoredRef = useRef<boolean>(false);
  const offlineHydratedRef = useRef<boolean>(false);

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
  const [claimingInvite, setClaimingInvite] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useSessionState<boolean>('app_global_search_open', false);
  const [lowStockBellOpen, setLowStockBellOpen] = useState(false);
  const [inspectedProduct, setInspectedProduct] = useSessionState<Product | null>('app_inspected_product', null);
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' | 'info' } | null>(null);
  const [printSale, setPrintSale] = useSessionState<Sale | null>('app_print_sale', null);
  const [openShiftModal, setOpenShiftModal] = useSessionState<boolean>('app_open_shift_modal', false);
  const [openingFloatInput, setOpeningFloatInput] = useSessionState<string>('app_opening_float_input', '5000');
  const [openingShift, setOpeningShift] = useState(false);
  const [seeding, setSeeding] = useState(false);

  // Live Firestore Collections
  const [settings, setSettings] = useState<StoreSettings>(DEFAULT_SETTINGS);
  const [products, setProducts] = useState<Product[]>([]);
  const [batches, setBatches] = useState<InventoryBatch[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [prescriptions, setPrescriptions] = useState<Prescription[]>([]);
  const [sales, setSales] = useState<Sale[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [dailyClosures, setDailyClosures] = useState<DailyClosure[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [adjustments, setAdjustments] = useState<StockAdjustment[]>([]);
  const [staffList, setStaffList] = useState<StaffMember[]>([]);
  const [staffInvites, setStaffInvites] = useState<StaffInvite[]>([]);
  const [subscription, setSubscription] = useState<SubscriptionPlan | null>(null);
  const [billingInvoices, setBillingInvoices] = useState<BillingInvoice[]>([]);
  const [mpesaConfig, setMpesaConfig] = useState<MpesaDarajaConfig | null>(null);
  const [dataLoading, setDataLoading] = useState(true);

  // Counter Cart State (lifted & session-persisted so Rx / Patient / QuickAction views & refreshes preserve cart)
  const [cart, setCart] = useSessionState<CartItem[]>('app_cart', []);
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

  // Keyboard shortcuts (Ctrl+K / Cmd+K for Global Stock Search, Escape to close)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setGlobalSearchOpen((open) => !open);
      } else if (e.key === 'Escape') {
        setGlobalSearchOpen(false);
        setLowStockBellOpen(false);
        setInspectedProduct(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // 1. Monitor browser online/offline & periodic Firestore reachability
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
    const intervalId = window.setInterval(probeConnection, 25000);

    return () => {
      mounted = false;
      window.removeEventListener('offline', handleBrowserOffline);
      window.removeEventListener('online', probeConnection);
      window.clearInterval(intervalId);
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

      const wb = writeBatch(db);
      const now = serverTimestamp();

      if (staffExists) {
        wb.update(staffRef, {
          role: invite.role,
          active: true,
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
          role: invite.role,
          active: true,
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

  // 2. Auth State & Staff Profile Provisioning
  useEffect(() => {
    let unsubStaff: (() => void) | null = null;
    const unsubAuth = onAuthStateChanged(auth, async (user) => {
      if (unsubStaff) {
        unsubStaff();
        unsubStaff = null;
      }
      setFirebaseUser(user);
      if (!user) {
        setStaffProfile(null);
        setAuthLoading(false);
        return;
      }

      if (!user.emailVerified) {
        setStaffProfile(null);
        setAuthLoading(false);
        return;
      }

      setAuthLoading(true);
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
          const claimed = pendingCode ? await claimStaffInvite(user, pendingCode, false) : { ok: false };
          if (!claimed.ok) {
            await setDoc(staffRef, {
              uid: user.uid,
              email: sanitizeString(user.email || 'staff@bluecross.local', BLUEPRINT_LIMITS.emailMax),
              displayName: sanitizeString(
                user.displayName || user.email?.split('@')[0] || 'Staff Member',
                BLUEPRINT_LIMITS.displayNameMax
              ),
              role: isOwner ? 'admin' : 'cashier',
              active: isOwner,
              ppbLicense: '',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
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
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `staff/${user.uid}`);
      }

      unsubStaff = onSnapshot(
        staffRef,
        (docSnap) => {
          if (docSnap.exists()) {
            setStaffProfile({ id: docSnap.id, ...(docSnap.data() as Omit<StaffMember, 'id'>) });
          } else {
            setStaffProfile(null);
          }
          setAuthLoading(false);
        },
        (err) => handleFirestoreError(err, OperationType.GET, `staff/${user.uid}`)
      );
    });

    return () => {
      unsubAuth();
      if (unsubStaff) unsubStaff();
    };
  }, [initialUrlParams.inviteCode]);

  // 3. Cache active staff profile & persist local snapshot for fast offline access
  const activeStaff = staffProfile?.active ? staffProfile : offlineStaffProfile;

  useEffect(() => {
    if (staffProfile?.active) {
      saveActiveStaffCache(staffProfile);
      setOfflineStaffProfile(null);
    }
  }, [staffProfile]);

  useEffect(() => {
    if (activeStaff?.active && !dataLoading) {
      saveOfflineSnapshot({
        settings,
        products,
        batches,
        patients,
        prescriptions,
        sales,
        shifts,
        expenses,
        dailyClosures,
      });
    }
  }, [
    activeStaff?.active,
    dataLoading,
    settings,
    products,
    batches,
    patients,
    prescriptions,
    sales,
    shifts,
    expenses,
    dailyClosures,
  ]);

  const hydrateOfflineCachedState = useCallback(() => {
    const snapshot = loadOfflineSnapshot();
    const pendingQueue = getOfflineQueue();

    if (snapshot) {
      let nextShifts = [...snapshot.shifts];
      let nextBatches = [...snapshot.batches];
      let nextSales = [...snapshot.sales];
      let nextPrescriptions = [...snapshot.prescriptions];

      for (const op of pendingQueue) {
        if (op.type === 'shift_open') {
          if (!nextShifts.some((s) => s.id === op.shiftId)) {
            nextShifts = [
              {
                id: op.shiftId,
                staffUid: op.staffUid,
                staffName: op.staffName,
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
              ...nextShifts,
            ];
          }
        } else if (op.type === 'sale') {
          if (!nextSales.some((s) => s.id === op.saleId)) {
            nextSales = [
              {
                id: op.saleId,
                receiptNumber: op.receiptNumber,
                shiftId: op.shiftId,
                cashierUid: op.cashierUid,
                cashierName: op.cashierName,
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
                status: 'completed',
                createdAt: op.createdAtIso,
                updatedAt: op.createdAtIso,
              },
              ...nextSales,
            ];
            nextBatches = nextBatches.map((b) => {
              const ded = op.batchDeductions.find((d) => d.batchId === b.id);
              return ded ? { ...b, qtyRemaining: ded.newQtyRemaining } : b;
            });
            nextShifts = nextShifts.map((s) =>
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
            if (op.rxId) {
              nextPrescriptions = nextPrescriptions.map((r) =>
                r.id === op.rxId ? { ...r, status: 'dispensed', saleId: op.saleId } : r
              );
            }
          }
        }
      }

      setSettings(snapshot.settings || DEFAULT_SETTINGS);
      setProducts(snapshot.products || []);
      setBatches(nextBatches);
      setPatients(snapshot.patients || []);
      setPrescriptions(nextPrescriptions);
      setSales(nextSales);
      setShifts(nextShifts);
      setExpenses(snapshot.expenses || []);
      setDailyClosures(snapshot.dailyClosures || []);
    }

    setDataLoading(false);
  }, []);

  const handleOfflineCachedLogin = useCallback(
    (cachedStaff: StaffMember) => {
      offlineHydratedRef.current = true;
      setOfflineStaffProfile(cachedStaff);
      hydrateOfflineCachedState();
      notify(`Signed in offline as ${cachedStaff.displayName} (cached 3h session).`, 'info');
    },
    [hydrateOfflineCachedState, notify, setOfflineStaffProfile]
  );

  // Resume offline cached snapshot cleanly if user refreshes while offline
  useEffect(() => {
    if (offlineStaffProfile && !staffProfile && !offlineHydratedRef.current) {
      offlineHydratedRef.current = true;
      hydrateOfflineCachedState();
    }
  }, [offlineStaffProfile, staffProfile, hydrateOfflineCachedState]);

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

  // 4. Attach Real-Time Firestore Listeners only when Online Staff Account is Active
  useEffect(() => {
    if (!staffProfile?.active) {
      if (!offlineStaffProfile) {
        setDataLoading(false);
      }
      return;
    }

    setDataLoading(true);
    const unsubs: Array<() => void> = [];

    // Store settings
    unsubs.push(
      onSnapshot(
        doc(db, 'settings', 'store'),
        (snap) => {
          if (snap.exists()) {
            setSettings({ ...DEFAULT_SETTINGS, ...(snap.data() as Partial<StoreSettings>) });
          }
        },
        (err) => handleFirestoreError(err, OperationType.GET, 'settings/store')
      )
    );

    // Subscription status (Lifetime Pro for bootstrap owner, 7-day free trial for other admins)
    const isBootstrapOwner =
      staffProfile.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();

    unsubs.push(
      onSnapshot(
        doc(db, 'subscriptions', 'current'),
        (snap) => {
          const existing = snap.exists() ? (snap.data() as SubscriptionPlan) : null;
          if (isBootstrapOwner) {
            const alreadyLifetimePro =
              existing?.plan === 'pro' &&
              existing?.status === 'active' &&
              existing?.lastPaymentRef === 'LIFETIME-PRO-OWNER';

            if (!alreadyLifetimePro && !isOffline && !autoTrialStartedRef.current) {
              autoTrialStartedRef.current = true;
              const lifetimePayload: SubscriptionPlan = {
                plan: 'pro',
                monthlyPriceKes: 20000,
                status: 'active',
                billingEmail: BOOTSTRAP_ADMIN_EMAIL,
                mpesaPhone: existing?.mpesaPhone || '',
                lastPaymentRef: 'LIFETIME-PRO-OWNER',
                nextBillingDate: '2099-12-31',
                updatedByUid: staffProfile.uid,
                updatedAt: new Date().toISOString(),
              };
              setSubscription(lifetimePayload);
              void setDoc(doc(db, 'subscriptions', 'current'), {
                plan: 'pro',
                monthlyPriceKes: 20000,
                status: 'active',
                billingEmail: BOOTSTRAP_ADMIN_EMAIL,
                mpesaPhone: existing?.mpesaPhone || '',
                lastPaymentRef: 'LIFETIME-PRO-OWNER',
                nextBillingDate: '2099-12-31',
                updatedByUid: staffProfile.uid,
                updatedAt: serverTimestamp(),
              }).catch(() => {
                autoTrialStartedRef.current = false;
              });
              return;
            }
          }

          if (existing) {
            setSubscription(existing);
          } else {
            setSubscription(null);
            if (staffProfile.role === 'admin' && !isOffline && !autoTrialStartedRef.current) {
              autoTrialStartedRef.current = true;
              const trialEnd = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
              void setDoc(doc(db, 'subscriptions', 'current'), {
                plan: 'trial',
                monthlyPriceKes: 0,
                status: 'trialing',
                billingEmail: staffProfile.email,
                mpesaPhone: '',
                lastPaymentRef: 'TRIAL-7DAY',
                nextBillingDate: trialEnd,
                updatedByUid: staffProfile.uid,
                updatedAt: serverTimestamp(),
              }).catch(() => {
                autoTrialStartedRef.current = false;
              });
            }
          }
        },
        (err) => handleFirestoreError(err, OperationType.GET, 'subscriptions/current')
      )
    );

    // Per-user M-Pesa Daraja config (strictly blank unless user configures it)
    unsubs.push(
      onSnapshot(
        doc(db, 'mpesaConfigs', staffProfile.uid),
        (snap) => {
          if (snap.exists()) {
            setMpesaConfig(snap.data() as MpesaDarajaConfig);
          } else {
            setMpesaConfig(null);
          }
        },
        (err) => handleFirestoreError(err, OperationType.GET, `mpesaConfigs/${staffProfile.uid}`)
      )
    );

    // Core Cashier+ Collections
    unsubs.push(
      onSnapshot(
        query(collection(db, 'products'), orderBy('brandName')),
        (snap) => {
          setProducts(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Product, 'id'>) })));
          setDataLoading(false);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'products')
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'batches'),
        (snap) => {
          setBatches(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<InventoryBatch, 'id'>) })));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'batches')
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'patients'), orderBy('fullName')),
        (snap) => {
          setPatients(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Patient, 'id'>) })));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'patients')
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'prescriptions'), orderBy('createdAt', 'desc')),
        (snap) => {
          setPrescriptions(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Prescription, 'id'>) })));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'prescriptions')
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'sales'), orderBy('createdAt', 'desc')),
        (snap) => {
          setSales(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Sale, 'id'>) })));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'sales')
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'shifts'), orderBy('openedAt', 'desc')),
        (snap) => {
          setShifts(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Shift, 'id'>) })));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'shifts')
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'expenses'), orderBy('createdAt', 'desc')),
        (snap) => {
          setExpenses(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Expense, 'id'>) })));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'expenses')
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'dailyClosures'), orderBy('closedAt', 'desc')),
        (snap) => {
          setDailyClosures(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<DailyClosure, 'id'>) })));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'dailyClosures')
      )
    );

    // Pharmacist & Admin Collections
    if (staffProfile.role === 'pharmacist' || staffProfile.role === 'admin') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'suppliers'), orderBy('name')),
          (snap) => {
            setSuppliers(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Supplier, 'id'>) })));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'suppliers')
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'purchaseOrders'), orderBy('createdAt', 'desc')),
          (snap) => {
            setPurchaseOrders(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PurchaseOrder, 'id'>) })));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'purchaseOrders')
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'stockAdjustments'), orderBy('createdAt', 'desc')),
          (snap) => {
            setAdjustments(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<StockAdjustment, 'id'>) })));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'stockAdjustments')
        )
      );
    }

    // Admin-only Staff Directory, Invites & Billing Invoices
    if (staffProfile.role === 'admin' || isBootstrapOwner) {
      unsubs.push(
        onSnapshot(
          collection(db, 'staff'),
          (snap) => {
            const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<StaffMember, 'id'>) }));
            list.sort((a, b) => a.email.localeCompare(b.email));
            setStaffList(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'staff')
        )
      );

      unsubs.push(
        onSnapshot(
          collection(db, 'staffInvites'),
          (snap) => {
            const invites = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<StaffInvite, 'id'>) }));
            invites.sort(
              (a, b) =>
                (parseTimestamp(b.createdAt)?.getTime() || 0) -
                (parseTimestamp(a.createdAt)?.getTime() || 0)
            );
            setStaffInvites(invites);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'staffInvites')
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'billingInvoices'), orderBy('createdAt', 'desc')),
          (snap) => {
            setBillingInvoices(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<BillingInvoice, 'id'>) })));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'billingInvoices')
        )
      );
    }

    return () => unsubs.forEach((u) => u());
  }, [staffProfile?.uid, staffProfile?.active, staffProfile?.role]);

  const activeShift = useMemo(
    () =>
      shifts.find((s) => s.status === 'open' && s.staffUid === activeStaff?.uid) || null,
    [shifts, activeStaff?.uid]
  );

  // Counters for sidebar & Low Stock Notifications
  const pendingRxCount = useMemo(
    () => prescriptions.filter((r) => r.status === 'pending').length,
    [prescriptions]
  );

  const lowStockItems = useMemo(() => {
    const items: Array<{ product: Product; sellable: number }> = [];
    for (const prod of products) {
      if (!prod.active) continue;
      const sellable = getFefoBatches(prod.id, batches).reduce((s, b) => s + b.qtyRemaining, 0);
      if (sellable <= prod.reorderLevel) {
        items.push({ product: prod, sellable });
      }
    }
    return items.sort((a, b) => a.sellable - b.sellable);
  }, [products, batches]);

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
    for (const b of batches) {
      if (b.qtyRemaining <= 0) continue;
      const tier = getExpiryTier(b.expiryDate, settings.expiryAlertDays);
      if (tier === 'critical' || tier === 'expired') alerts++;
    }
    return alerts + lowStockItems.length;
  }, [batches, settings.expiryAlertDays, lowStockItems.length]);

  const handleQueueOfflineSale = useCallback(
    (op: QueuedSaleOp, completedSale: Sale) => {
      const nextQueue = enqueueOfflineOp(op);
      setOfflineQueue(nextQueue);
      setSales((prev) => [completedSale, ...prev]);
      setBatches((prev) =>
        prev.map((b) => {
          const ded = op.batchDeductions.find((d) => d.batchId === b.id);
          return ded ? { ...b, qtyRemaining: ded.newQtyRemaining } : b;
        })
      );
      setShifts((prev) =>
        prev.map((s) =>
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
        )
      );
      if (op.rxId) {
        setPrescriptions((prev) =>
          prev.map((r) => (r.id === op.rxId ? { ...r, status: 'dispensed', saleId: op.saleId } : r))
        );
      }
      setPrintSale(completedSale);
      notify(
        `Offline Mode: Receipt ${completedSale.receiptNumber} queued locally for sync.`,
        'info'
      );
    },
    [notify]
  );

  // Sync queued offline shifts & sales automatically once connected to Firestore
  const syncOfflineQueue = useCallback(async () => {
    if (syncingRef.current || isOffline || !firebaseUser || !staffProfile?.active) return;
    const queue = getOfflineQueue();
    if (queue.length === 0) return;

    syncingRef.current = true;
    setSyncingQueue(true);
    let syncedCount = 0;
    const remaining: OfflineQueuedOp[] = [];

    for (let i = 0; i < queue.length; i++) {
      const op = queue[i];
      try {
        if (op.type === 'shift_open') {
          const shiftRef = doc(db, 'shifts', op.shiftId);
          const shiftSnap = await getDoc(shiftRef);
          if (!shiftSnap.exists()) {
            const now = serverTimestamp();
            await setDoc(shiftRef, {
              staffUid: op.staffUid,
              staffName: op.staffName,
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
        } else if (op.type === 'sale') {
          const saleRef = doc(db, 'sales', op.saleId);
          const saleSnap = await getDoc(saleRef);
          if (saleSnap.exists()) {
            syncedCount++;
            continue;
          }

          const wb = writeBatch(db);
          const now = serverTimestamp();

          const salePayload: Record<string, unknown> = {
            receiptNumber: op.receiptNumber,
            shiftId: op.shiftId,
            cashierUid: op.cashierUid,
            cashierName: op.cashierName,
            items: op.items,
            subtotal: op.subtotal,
            discountTotal: op.discountTotal,
            vatTotal: op.vatTotal,
            exemptTotal: op.exemptTotal,
            grandTotal: op.grandTotal,
            payments: op.payments,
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
            wb.set(doc(db, 'mpesaTransactions', mpesaTxId), {
              checkoutRequestId: op.stkCheckoutId || `POS-${op.receiptNumber}`,
              phone: op.mpesaPhone || '254700000000',
              amount: Number(op.addMpesa.toFixed(2)),
              accountReference: op.receiptNumber,
              purpose: 'pos_sale',
              mpesaReceiptNumber: (op.mpesaRef || '').slice(0, 60),
              status: 'completed',
              createdByUid: op.cashierUid,
              createdAt: now,
              updatedAt: now,
            });
          }

          for (const ded of op.batchDeductions) {
            const batchRef = doc(db, 'batches', ded.batchId);
            const batchSnap = await getDoc(batchRef);
            if (batchSnap.exists()) {
              const liveQty = Number(batchSnap.data()?.qtyRemaining ?? 0);
              const soldForBatch = op.items
                .filter((it) => it.batchId === ded.batchId)
                .reduce((s, it) => s + it.qty, 0);
              wb.update(batchRef, {
                qtyRemaining: Math.max(0, Number((liveQty - soldForBatch).toFixed(2))),
                updatedAt: now,
              });
            }
          }

          const shiftRef = doc(db, 'shifts', op.shiftId);
          const shiftSnap = await getDoc(shiftRef);
          if (shiftSnap.exists()) {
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

          if (op.rxId) {
            const rxRef = doc(db, 'prescriptions', op.rxId);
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
          syncedCount++;
        }
      } catch {
        remaining.push(...queue.slice(i));
        break;
      }
    }

    replaceOfflineQueue(remaining);
    setOfflineQueue(remaining);
    syncingRef.current = false;
    setSyncingQueue(false);

    if (syncedCount > 0) {
      notify(`Synced ${syncedCount} queued record(s) to Firestore.`, 'success');
    }
  }, [isOffline, firebaseUser, staffProfile?.active, notify]);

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
            cogs += (batchCostMap.get(item.batchId) ?? item.costPrice) * item.qty;
            unitsSold += item.qty;
          }
        }
        const grossProfit = revenue - vat - cogs;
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
          await setDoc(doc(db, 'settings', 'store'), {
            pharmacyName: sanitizeString(settings.pharmacyName, BLUEPRINT_LIMITS.pharmacyNameMax),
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

    if (isOffline || !firebaseUser || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      const createdAtIso = new Date().toISOString();
      const op: QueuedShiftOpenOp = {
        id: generateDocId('qop'),
        type: 'shift_open',
        createdAtIso,
        shiftId,
        staffUid: activeStaff.uid,
        staffName: activeStaff.displayName,
        openingFloat: floatAmt,
      };
      const localShift: Shift = {
        id: shiftId,
        staffUid: activeStaff.uid,
        staffName: activeStaff.displayName,
        openingFloat: floatAmt,
        expectedCash: floatAmt,
        cashSales: 0,
        mpesaSales: 0,
        cardSales: 0,
        insuranceSales: 0,
        salesCount: 0,
        status: 'open',
        openedAt: createdAtIso,
        updatedAt: createdAtIso,
      };
      setOfflineQueue(enqueueOfflineOp(op));
      setShifts((prev) => [localShift, ...prev]);
      setOpenShiftModal(false);
      setOpeningShift(false);
      notify(`Shift opened locally (${formatKES(floatAmt)}) — queued for sync.`, 'info');
      return;
    }

    const now = serverTimestamp();

    try {
      await setDoc(doc(db, 'shifts', shiftId), {
        staffUid: activeStaff.uid,
        staffName: activeStaff.displayName,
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
      notify(`Register shift opened with ${formatKES(floatAmt)} float.`, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `shifts/${shiftId}`);
    } finally {
      setOpeningShift(false);
    }
  };

  const handleLoadRxToPos = (rx: Prescription) => {
    setLinkedRxId(rx.id);
    setSelectedPatientId(rx.patientId);
    const items: CartItem[] = [];
    for (const it of rx.items) {
      const prod = products.find((p) => p.id === it.productId);
      if (!prod) continue;
      const fefo = getFefoBatches(prod.id, batches);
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
    const fefo = getFefoBatches(product.id, batches);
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

  const handleQuickSeed = async () => {
    if (!activeStaff || activeStaff.role !== 'admin' || isOffline) return;
    setSeeding(true);
    try {
      await seedSamplePharmacyData(activeStaff.uid, activeStaff.displayName);
      notify('Sample Kenyan chemist catalog, batches, patients, and Rx loaded.', 'success');
    } finally {
      setSeeding(false);
    }
  };

  const handleSignOut = async () => {
    markStaffLoggedOut(activeStaff?.uid);
    clearAllSessionProgress();
    setOfflineStaffProfile(null);
    if (firebaseUser) {
      await signOut(auth);
    }
  };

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
        onOfflineCachedLogin={handleOfflineCachedLogin}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
      />
    );
  }

  const isBootstrapAdminUser =
    activeStaff.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase();
  const isPharmacistOrAdmin =
    isBootstrapAdminUser || activeStaff.role === 'admin' || activeStaff.role === 'pharmacist';
  const effectiveSubscription: SubscriptionPlan | null = isBootstrapAdminUser
    ? {
        plan: 'pro',
        monthlyPriceKes: 20000,
        status: 'active',
        billingEmail: BOOTSTRAP_ADMIN_EMAIL,
        mpesaPhone: subscription?.mpesaPhone || '',
        lastPaymentRef: 'LIFETIME-PRO-OWNER',
        nextBillingDate: '2099-12-31',
        updatedByUid: activeStaff.uid,
        updatedAt: subscription?.updatedAt || new Date().toISOString(),
      }
    : subscription;

  const navItems: Array<{
    id: NavSection;
    label: string;
    icon: React.FC<{ className?: string }>;
    count?: number;
    visible: boolean;
  }> = [
    { id: 'home', label: 'Home', icon: Home, visible: true },
    { id: 'pos', label: 'Counter Sale', icon: ShoppingCart, visible: true },
    { id: 'prescriptions', label: 'Prescriptions', icon: ClipboardCheck, count: pendingRxCount, visible: true },
    { id: 'patients', label: 'Patients', icon: HeartPulse, visible: true },
    { id: 'inventory', label: 'Stock & Expiry', icon: Package, count: inventoryAlertCount, visible: true },
    { id: 'suppliers', label: 'Suppliers & POs', icon: Truck, visible: isPharmacistOrAdmin },
    { id: 'shifts', label: 'Shifts & Sales', icon: Receipt, visible: true },
    { id: 'analytics', label: 'Reports & CSV', icon: BarChart3, visible: true },
    { id: 'billing', label: 'Plans & Billing', icon: CreditCard, visible: true },
    { id: 'settings', label: 'Settings & Staff', icon: Settings, visible: true },
  ];

  const activeTitle = navItems.find((n) => n.id === activeNav)?.label || 'Home';

  const printPatient = printSale?.patientId
    ? patients.find((p) => p.id === printSale.patientId) || null
    : null;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex">
      {/* Left Sidebar Navigation (Desktop) */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col transition-transform lg:translate-x-0 lg:static ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Brand with Custom Blue Cross + Stethoscope Icon */}
        <div className="h-16 px-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
          <button
            type="button"
            onClick={() => {
              setActiveNav('home');
              setMobileMenuOpen(false);
            }}
            className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer"
          >
            <BrandLogo size="sm" logoUrl={settings.logoUrl} alt={settings.pharmacyName} />
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900 dark:text-slate-100 font-display truncate">
                {settings.pharmacyName}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{settings.branchName}</div>
            </div>
          </button>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1.5 text-slate-500 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {navItems
            .filter((n) => n.visible)
            .map((item) => {
              const Icon = item.icon;
              const isActive = activeNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveNav(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center justify-between px-3.5 py-2.5 text-xs font-medium rounded-lg transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 font-semibold border border-blue-200 dark:border-blue-800'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
                    <Icon className={`w-4 h-4 ${isActive ? 'text-blue-700 dark:text-blue-400' : 'text-slate-400'}`} />
                    <span>{item.label}</span>
                  </span>
                  {item.count !== undefined && item.count > 0 && (
                    <span className="font-mono-num text-[11px] font-bold text-blue-700 dark:text-blue-400">
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
        </nav>

        {/* Staff Footer */}
        <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/70">
          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">{activeStaff.displayName}</div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 capitalize mt-0.5 truncate">
            {activeStaff.role} · {activeStaff.email}
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="mt-3 w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Persistent Top Header: Brand/Breadcrumb Left — Status Dot + Notifications + Search Stock + Shift + Theme + Settings Right */}
        <header className="min-h-16 py-2 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 flex items-center justify-between gap-3 shrink-0 sticky top-0 z-20">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="lg:hidden">
              <BrandLogo size="sm" logoUrl={settings.logoUrl} alt={settings.pharmacyName} />
            </div>
            <h1 className="font-display text-sm sm:text-base font-extrabold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap truncate">
              <span className="hidden sm:inline">{settings.pharmacyName}</span>
              <span className="hidden sm:inline text-slate-400 font-normal mx-1.5">/</span>
              <span>{activeTitle}</span>
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Subtle Offline / Online Status Dot */}
            <div
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-[11px] font-medium text-slate-600 dark:text-slate-300"
              title={
                isOffline
                  ? 'Offline Mode — Sales are queued locally for sync'
                  : syncingQueue
                  ? 'Syncing queued sales to Firestore…'
                  : 'Connected to Firestore Cloud'
              }
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  isOffline
                    ? 'bg-amber-500 animate-pulse'
                    : syncingQueue
                    ? 'bg-blue-500 animate-ping'
                    : 'bg-emerald-500'
                }`}
              />
              <span className="hidden md:inline">{isOffline ? 'Offline Mode' : 'Online'}</span>
              {offlineQueue.length > 0 && (
                <span className="font-mono-num text-[10px] font-bold text-amber-700 dark:text-amber-400">
                  ({offlineQueue.length})
                </span>
              )}
            </div>

            {/* Low Stock Notifications Bell */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setLowStockBellOpen((o) => !o)}
                className="relative p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors cursor-pointer"
                aria-label="Low stock notifications"
                title={
                  lowStockItems.length > 0
                    ? `${lowStockItems.length} low stock notification(s)`
                    : 'No low stock alerts'
                }
              >
                <Bell className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                {lowStockItems.length > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-red-600 text-white text-[10px] font-mono-num font-bold flex items-center justify-center">
                    {lowStockItems.length > 99 ? '99+' : lowStockItems.length}
                  </span>
                )}
              </button>

              {lowStockBellOpen && (
                <div className="absolute right-0 mt-2 w-80 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg z-40 overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                      Low Stock Notifications ({lowStockItems.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setLowStockBellOpen(false)}
                      className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                    {lowStockItems.length === 0 ? (
                      <div className="p-4 text-xs text-slate-500 dark:text-slate-400 text-center">
                        All active medicines are above reorder threshold.
                      </div>
                    ) : (
                      lowStockItems.slice(0, 8).map((item) => (
                        <button
                          key={item.product.id}
                          type="button"
                          onClick={() => {
                            setInspectedProduct(item.product);
                            setLowStockBellOpen(false);
                          }}
                          className="w-full px-4 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70 flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {item.product.brandName}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              Reorder at {item.product.reorderLevel}
                            </div>
                          </div>
                          <span
                            className={`font-mono-num text-xs font-bold shrink-0 inline-flex items-center gap-1 ${
                              item.sellable === 0 ? 'text-red-600' : 'text-amber-600'
                            }`}
                          >
                            {item.sellable === 0 && <PackageX className="w-3.5 h-3.5" />}
                            {item.sellable} left
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                  <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveNav('inventory');
                        setLowStockBellOpen(false);
                      }}
                      className="w-full text-center text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      Open Stock &amp; Expiry Radar →
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Global Search Stock Button — Always Available Everywhere */}
            <button
              type="button"
              onClick={() => setGlobalSearchOpen(true)}
              className="inline-flex items-center gap-2 px-3 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-blue-950/60 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              title="Search Stock Anywhere (Ctrl+K)"
            >
              <Search className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
              <span className="hidden sm:inline">Search Stock</span>
              <span className="hidden md:inline text-[10px] font-mono-num text-slate-400 border border-slate-300 dark:border-slate-600 rounded px-1">
                ⌘K
              </span>
            </button>

            {/* Register Shift Quick Status / CTA */}
            {activeShift ? (
              <button
                type="button"
                onClick={() => setActiveNav('shifts')}
                className="hidden sm:inline-flex items-center gap-2 px-3 py-2 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 border border-blue-200 dark:border-blue-800 text-blue-900 dark:text-blue-300 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <Wallet className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
                <span className="font-mono-num">{formatKES(activeShift.expectedCash)}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setOpenShiftModal(true)}
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <Wallet className="w-3.5 h-3.5" />
                Open Shift
              </button>
            )}

            {/* Quick Light / Dark Mode Toggle */}
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              className="p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors cursor-pointer"
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              title={darkMode ? 'Light Mode' : 'Dark Mode'}
            >
              {darkMode ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-blue-700" />}
            </button>

            <PWAInstallButton variant="header" />

            {/* Upper-Right Settings Button */}
            <button
              type="button"
              onClick={() => setActiveNav('settings')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                activeNav === 'settings'
                  ? 'bg-blue-700 border-blue-700 text-white'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
              aria-label="Open Settings"
              title="Settings, Store Name, Staff & Appearance"
            >
              <Settings className="w-4 h-4" />
              <span className="hidden md:inline">Settings</span>
            </button>
          </div>
        </header>

        {/* Main Workspace Canvas (padded bottom for Android nav bar) */}
        <main className="flex-1 p-4 sm:p-6 pb-24 lg:pb-6 max-w-[1440px] w-full mx-auto space-y-5">
          {/* Prompt cached-session user to re-authenticate when online so queued sales sync */}
          {!isOffline && offlineStaffProfile && !firebaseUser && (
            <div className="bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
              <span className="font-medium text-amber-900 dark:text-amber-200">
                Connection restored — sign in to sync{' '}
                {offlineQueue.length > 0 ? `${offlineQueue.length} queued record(s)` : 'with Firestore'}.
              </span>
              <button
                type="button"
                onClick={() => setOfflineStaffProfile(null)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-semibold rounded-lg cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Sign In to Sync
              </button>
            </div>
          )}

          {/* Quick Sample Seed Banner on fresh empty database */}
          {!dataLoading && products.length === 0 && activeStaff.role === 'admin' && (
            <div className="bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-sm font-bold text-blue-950 dark:text-blue-200">Inventory Empty</h2>
                <p className="text-xs text-blue-800 dark:text-blue-300 mt-0.5">
                  Load sample medicines or add products in Stock.
                </p>
              </div>
              <button
                type="button"
                disabled={seeding || isOffline}
                onClick={handleQuickSeed}
                className="inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Database className="w-4 h-4" />
                {seeding ? 'Loading…' : isOffline ? 'Offline' : 'Load Sample Catalog'}
              </button>
            </div>
          )}

          {dataLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <div
                  key={n}
                  className="h-32 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl animate-pulse p-4"
                />
              ))}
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
                  prescriptions={prescriptions}
                  activeShift={activeShift}
                  onInspectProduct={(prod) => setInspectedProduct(prod)}
                  onNavigate={(tab) => setActiveNav(tab)}
                />
              )}
              {activeNav === 'pos' && (
                <PosTerminalView
                  staff={activeStaff}
                  settings={settings}
                  mpesaConfig={mpesaConfig}
                  products={products}
                  batches={batches}
                  patients={patients}
                  prescriptions={prescriptions}
                  activeShift={activeShift}
                  isOffline={isOffline}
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
                  onSaleCompleted={(sale) => {
                    setPrintSale(sale);
                    notify(`Receipt ${sale.receiptNumber} settled (${formatKES(sale.grandTotal)}).`, 'success');
                  }}
                  onNotify={notify}
                />
              )}
              {activeNav === 'prescriptions' && (
                <PrescriptionsView
                  staff={activeStaff}
                  prescriptions={prescriptions}
                  patients={patients}
                  products={products}
                  onSendToPos={handleLoadRxToPos}
                  onNotify={notify}
                />
              )}
              {activeNav === 'patients' && (
                <PatientsView
                  staff={activeStaff}
                  patients={patients}
                  prescriptions={prescriptions}
                  sales={sales}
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
                  suppliers={suppliers}
                  adjustments={adjustments}
                  onInspectProduct={(prod) => setInspectedProduct(prod)}
                  onNotify={notify}
                />
              )}
              {activeNav === 'suppliers' && isPharmacistOrAdmin && (
                <SuppliersView
                  staff={activeStaff}
                  suppliers={suppliers}
                  purchaseOrders={purchaseOrders}
                  products={products}
                  onNotify={notify}
                />
              )}
              {activeNav === 'shifts' && (
                <ShiftsAndSalesView
                  staff={activeStaff}
                  settings={settings}
                  shifts={shifts}
                  activeShift={activeShift}
                  sales={sales}
                  batches={batches}
                  products={products}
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
                  isOffline={isOffline}
                  onInspectProduct={(prod) => setInspectedProduct(prod)}
                  onOpenSettings={() => setActiveNav('settings')}
                  onNotify={notify}
                />
              )}
              {activeNav === 'billing' && (
                <BillingView
                  staff={activeStaff}
                  settings={settings}
                  mpesaConfig={mpesaConfig}
                  subscription={effectiveSubscription}
                  invoices={billingInvoices}
                  isOffline={isOffline}
                  onOpenSettings={() => setActiveNav('settings')}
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
                  hasCatalogData={products.length > 0}
                  darkMode={darkMode}
                  fontSize={fontSize}
                  fontStyle={fontStyle}
                  isOffline={isOffline}
                  onToggleDarkMode={() => setDarkMode((d) => !d)}
                  onChangeFontSize={setFontSize}
                  onChangeFontStyle={setFontStyle}
                  subscription={effectiveSubscription}
                  onOpenBilling={() => setActiveNav('billing')}
                  onNavigate={(tab) => setActiveNav(tab)}
                  onNotify={notify}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Android / Mobile Bottom Navigation Bar: Home, Sale, Stock, Reports */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-16 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-4"
      >
        {(
          [
            { id: 'home', label: 'Home', icon: Home },
            { id: 'pos', label: 'Sale', icon: ShoppingCart },
            { id: 'inventory', label: 'Stock', icon: Package },
            { id: 'analytics', label: 'Reports', icon: BarChart3 },
          ] as const
        ).map(({ id, label, icon: Icon }) => {
          const active = activeNav === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveNav(id)}
              className={`flex flex-col items-center justify-center gap-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                active
                  ? 'text-blue-700 dark:text-blue-400'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span>{label}</span>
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
                Opening cash float for{' '}
                <span className="font-semibold text-slate-900 dark:text-slate-100">{activeStaff.displayName}</span>.
              </p>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Opening Cash Float (KES) *
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  required
                  value={openingFloatInput}
                  onChange={(e) => setOpeningFloatInput(e.target.value)}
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
          batches={batches}
          onSelectProduct={(prod) => setInspectedProduct(prod)}
          onClose={() => setGlobalSearchOpen(false)}
        />
      )}

      {/* Clicking Any Product Opens Quick Action Prompt (New Sale / Add Stock) */}
      {inspectedProduct && (
        <ProductQuickActionModal
          product={inspectedProduct}
          batches={batches}
          suppliers={suppliers}
          staff={activeStaff}
          isOffline={isOffline}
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
          onClose={() => setPrintSale(null)}
        />
      )}

      {/* Non-blocking Toast */}
      {toast && (
        <div
          className={`fixed bottom-20 lg:bottom-5 right-5 z-50 px-4 py-3 rounded-xl border text-xs font-medium shadow-sm transition-all ${
            toast.tone === 'error'
              ? 'bg-red-50 dark:bg-red-950 border-red-200 dark:border-red-800 text-red-900 dark:text-red-200'
              : toast.tone === 'success'
              ? 'bg-blue-900 border-blue-900 text-white'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ChemistPosApp />
    </ErrorBoundary>
  );
}
