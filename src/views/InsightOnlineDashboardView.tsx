import React, { useEffect, useMemo, useState } from 'react';
import {
  addDoc,
  deleteDoc,
  doc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  BarChart3,
  Bot,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Globe,
  LifeBuoy,
  MapPin,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShoppingBag,
  Sparkles,
  Tag,
  Trash2,
  Truck,
  Users,
  XCircle,
} from 'lucide-react';
import { InsightOnlineSubscriptionGate } from '../components/online/InsightOnlineSubscriptionGate';
import { db } from '../lib/firebase';
import {
  buildDefaultStorefrontConfig,
  buildStorefrontUrl,
  computeOnlineAnalytics,
  exportOnlineAnalyticsExcel,
  exportOnlineOrdersCsv,
  getBranchStockForProduct,
  getOnlineSubscriptionDaysLeft,
  isOnlineLifetimeSubscription,
  isOnlineSubscriptionActive,
  slugifyStoreName,
} from '../lib/insightOnline';
import type { IndustryId } from '../lib/industryRegistry';
import { scopedCollection, scopedDoc } from '../lib/tenantScope';
import type {
  DeliveryZone,
  InsightAiInteractionLog,
  OnlineBranchProfile,
  OnlineCartRecord,
  OnlineCustomerProfile,
  OnlineOrder,
  OnlineOrderStatus,
  OnlineProductListing,
  OnlinePromotion,
  OnlineReturnRequest,
  OnlineStorefrontConfig,
  OnlineSubscription,
  OnlineSupportTicket,
  PickupStation,
  PromotionType,
} from '../types/insightOnline';
import type { Branch, InventoryBatch, Product, Sale, StaffMember, StoreSettings } from '../types/pharmacy';

type DashTab = 'overview' | 'orders' | 'storefront' | 'branches' | 'promotions' | 'customers' | 'analytics' | 'subscription';

interface InsightOnlineDashboardViewProps {
  businessId: string;
  settings: StoreSettings;
  industryId: IndustryId;
  staff: StaffMember;
  isAdmin: boolean;
  isOffline: boolean;
  branches: Branch[];
  products: Product[];
  batches: InventoryBatch[];
  sales: Sale[];
  onlineSubscription: OnlineSubscription | null;
  onSubscriptionUpdated: (sub: OnlineSubscription) => void;
  onPreviewStorefront: (slug: string) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

const ORDER_STATUS_META: Record<OnlineOrderStatus, { label: string; cls: string }> = {
  pending: { label: 'Pending', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300' },
  awaiting_payment: { label: 'Awaiting Payment', cls: 'bg-orange-100 text-orange-800 dark:bg-orange-950/60 dark:text-orange-300' },
  confirmed: { label: 'Confirmed', cls: 'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300' },
  processing: { label: 'Processing', cls: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300' },
  preparing: { label: 'Preparing', cls: 'bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300' },
  ready_for_pickup: { label: 'Ready for Pickup', cls: 'bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300' },
  out_for_delivery: { label: 'Out for Delivery', cls: 'bg-cyan-100 text-cyan-800 dark:bg-cyan-950/60 dark:text-cyan-300' },
  completed: { label: 'Completed', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300' },
  cancelled: { label: 'Cancelled', cls: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300' },
  return_requested: { label: 'Return Requested', cls: 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300' },
  refunded: { label: 'Refunded', cls: 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300' },
};

export const InsightOnlineDashboardView: React.FC<InsightOnlineDashboardViewProps> = ({
  businessId,
  settings,
  industryId,
  staff,
  isAdmin,
  isOffline,
  branches,
  products,
  batches,
  sales,
  onlineSubscription,
  onSubscriptionUpdated,
  onPreviewStorefront,
  onNotify,
}) => {
  const isLifetimeOnline = isOnlineLifetimeSubscription(onlineSubscription, staff.email);
  const activeSub = isOnlineSubscriptionActive(onlineSubscription, staff.email);
  const daysLeft = getOnlineSubscriptionDaysLeft(onlineSubscription, staff.email);

  const [tab, setTab] = useState<DashTab>(activeSub ? 'overview' : 'subscription');
  const [config, setConfig] = useState<OnlineStorefrontConfig>(() =>
    buildDefaultStorefrontConfig({
      businessId,
      businessName: settings.pharmacyName || 'Insight Store',
      industryId,
      phone: settings.phone,
    })
  );
  const [savingConfig, setSavingConfig] = useState(false);

  const [listings, setListings] = useState<Record<string, OnlineProductListing>>({});
  const [branchProfiles, setBranchProfiles] = useState<Record<string, OnlineBranchProfile>>({});
  const [stations, setStations] = useState<PickupStation[]>([]);
  const [zones, setZones] = useState<DeliveryZone[]>([]);
  const [promotions, setPromotions] = useState<OnlinePromotion[]>([]);
  const [orders, setOrders] = useState<OnlineOrder[]>([]);
  const [customers, setCustomers] = useState<OnlineCustomerProfile[]>([]);
  const [returns, setReturns] = useState<OnlineReturnRequest[]>([]);
  const [tickets, setTickets] = useState<OnlineSupportTicket[]>([]);
  const [carts, setCarts] = useState<OnlineCartRecord[]>([]);
  const [aiLogs, setAiLogs] = useState<InsightAiInteractionLog[]>([]);
  const [aiStats, setAiStats] = useState<{ queries: number; fallbackCount: number; lastQueryAtIso: string | null }>({
    queries: 0,
    fallbackCount: 0,
    lastQueryAtIso: null,
  });

  // Filters & inline forms
  const [productSearch, setProductSearch] = useState('');
  const [orderSearch, setOrderSearch] = useState('');
  const [orderStatusFilter, setOrderStatusFilter] = useState<string>('all');
  const [orderBranchFilter, setOrderBranchFilter] = useState<string>('all');
  const [verifyCodeMap, setVerifyCodeMap] = useState<Record<string, string>>({});
  const [riderMap, setRiderMap] = useState<Record<string, { name: string; phone: string }>>({});

  // New station / zone / promo forms
  const [newStation, setNewStation] = useState({ name: '', town: '', address: '', phone: '', operatingHours: '8:00 AM – 7:00 PM', lat: '', lng: '' });
  const [newZone, setNewZone] = useState({ name: '', towns: '', chargeKes: '250', freeThresholdKes: '', minOrderKes: '', etaLabel: 'Same day (2–4 hrs)' });
  const [newPromo, setNewPromo] = useState({ code: '', title: '', type: 'percent' as PromotionType, value: '10', minOrderKes: '', minQty: '', endsAt: '' });
  const [syncingAll, setSyncingAll] = useState(false);
  const [openingStorefront, setOpeningStorefront] = useState(false);
  const [configLoadedFromDb, setConfigLoadedFromDb] = useState(false);
  const [configExistsInDb, setConfigExistsInDb] = useState(false);

  // Sync tab when subscription activates
  useEffect(() => {
    if (!activeSub && tab !== 'orders' && tab !== 'subscription') {
      setTab('subscription');
    }
  }, [activeSub, tab]);

  // Firestore real-time subscriptions scoped strictly to active businessId
  useEffect(() => {
    const unsubs: Array<() => void> = [];
    unsubs.push(
      onSnapshot(scopedDoc(db, 'onlineStorefront', 'config', businessId), (snap) => {
        setConfigLoadedFromDb(true);
        setConfigExistsInDb(snap.exists());
        if (snap.exists()) {
          setConfig((prev) => ({ ...prev, ...(snap.data() as Partial<OnlineStorefrontConfig>) }));
        } else {
          setConfig(
            buildDefaultStorefrontConfig({
              businessId,
              businessName: settings.pharmacyName || 'Insight Store',
              industryId,
              phone: settings.phone,
            })
          );
        }
      }, () => {
        setConfigLoadedFromDb(true);
      })
    );
    unsubs.push(
      onSnapshot(scopedCollection(db, 'onlineListings', businessId), (snap) => {
        const next: Record<string, OnlineProductListing> = {};
        snap.docs.forEach((d) => {
          next[d.id] = { ...(d.data() as OnlineProductListing), productId: d.id };
        });
        setListings(next);
      }, () => {})
    );
    unsubs.push(
      onSnapshot(scopedCollection(db, 'onlineBranches', businessId), (snap) => {
        const next: Record<string, OnlineBranchProfile> = {};
        snap.docs.forEach((d) => {
          next[d.id] = { ...(d.data() as OnlineBranchProfile), branchId: d.id };
        });
        setBranchProfiles(next);
      }, () => {})
    );
    unsubs.push(
      onSnapshot(scopedCollection(db, 'pickupStations', businessId), (snap) => {
        setStations(snap.docs.map((d) => ({ ...(d.data() as PickupStation), id: d.id })));
      }, () => {})
    );
    unsubs.push(
      onSnapshot(scopedCollection(db, 'deliveryZones', businessId), (snap) => {
        setZones(snap.docs.map((d) => ({ ...(d.data() as DeliveryZone), id: d.id })));
      }, () => {})
    );
    unsubs.push(
      onSnapshot(scopedCollection(db, 'onlinePromotions', businessId), (snap) => {
        setPromotions(snap.docs.map((d) => ({ ...(d.data() as OnlinePromotion), id: d.id })));
      }, () => {})
    );
    unsubs.push(
      onSnapshot(scopedCollection(db, 'onlineOrders', businessId), (snap) => {
        const rows = snap.docs
          .map((d) => ({ ...(d.data() as OnlineOrder), id: d.id }))
          .sort((a, b) => (b.createdAtIso || '').localeCompare(a.createdAtIso || ''));
        setOrders(rows);
      }, () => {})
    );
    unsubs.push(
      onSnapshot(scopedCollection(db, 'onlineCustomers', businessId), (snap) => {
        setCustomers(snap.docs.map((d) => ({ ...(d.data() as OnlineCustomerProfile), id: d.id })));
      }, () => {})
    );
    unsubs.push(
      onSnapshot(scopedCollection(db, 'onlineReturns', businessId), (snap) => {
        setReturns(snap.docs.map((d) => ({ ...(d.data() as OnlineReturnRequest), id: d.id })));
      }, () => {})
    );
    unsubs.push(
      onSnapshot(scopedCollection(db, 'onlineSupportTickets', businessId), (snap) => {
        setTickets(snap.docs.map((d) => ({ ...(d.data() as OnlineSupportTicket), id: d.id })));
      }, () => {})
    );
    unsubs.push(
      onSnapshot(scopedCollection(db, 'onlineCarts', businessId), (snap) => {
        setCarts(snap.docs.map((d) => ({ ...(d.data() as OnlineCartRecord), id: d.id })));
      }, () => {})
    );
    if (isAdmin) {
      unsubs.push(
        onSnapshot(scopedCollection(db, 'insightAiLogs', businessId), (snap) => {
          const rows = snap.docs
            .map((d) => ({ ...(d.data() as InsightAiInteractionLog), id: d.id }))
            .sort((a, b) => (b.createdAtIso || '').localeCompare(a.createdAtIso || ''))
            .slice(0, 50);
          setAiLogs(rows);
        }, () => {})
      );
    }
    return () => unsubs.forEach((u) => u());
  }, [businessId, industryId, isAdmin, settings.pharmacyName, settings.phone]);

  useEffect(() => {
    if (tab !== 'analytics') return;
    fetch(`/api/online/ai/stats/${encodeURIComponent(businessId)}`)
      .then((r) => r.json())
      .then((d) => setAiStats(d))
      .catch(() => {});
  }, [businessId, tab]);

  const abandonedCartCount = useMemo(
    () => carts.filter((c) => c.status === 'abandoned').length,
    [carts]
  );

  const analytics = useMemo(
    () =>
      computeOnlineAnalytics({
        orders,
        physicalSales: sales,
        branches,
        abandonedCartCount,
      }),
    [orders, sales, branches, abandonedCartCount]
  );

  const pendingOrderCount = analytics.pendingCount;
  const storeUrl = buildStorefrontUrl(config.slug || slugifyStoreName(settings.pharmacyName));

  // Build public-safe listing payload (NEVER includes costPrice or weightedAvgCost!)
  const buildPublicListingPayload = (p: Product, overrides?: Partial<OnlineProductListing>) => {
    const existing = listings[p.id];
    const branchStock: Record<string, number> = {};
    for (const br of branches.filter((b) => b.active !== false)) {
      branchStock[br.id] = getBranchStockForProduct(p.id, br.id, batches);
    }
    const displayName = (p.brandName || p.genericName || 'Product').slice(0, 160);
    return {
      productId: p.id,
      name: displayName,
      category: p.category || 'General',
      sku: p.sku || '',
      unitOfMeasure: p.unitOfMeasure || 'unit',
      imageUrl: p.photoUrl || '',
      priceKes: Number(p.defaultSellingPrice || 0),
      branchStock,
      published: overrides?.published ?? existing?.published ?? true,
      description: overrides?.description ?? existing?.description ?? p.genericName ?? '',
      brand: overrides?.brand ?? existing?.brand ?? p.manufacturer ?? '',
      promoPrice: overrides?.promoPrice ?? existing?.promoPrice ?? 0,
      promoLabel: overrides?.promoLabel ?? existing?.promoLabel ?? '',
      featured: overrides?.featured ?? existing?.featured ?? false,
      sponsored: overrides?.sponsored ?? existing?.sponsored ?? false,
      isRxRestricted: overrides?.isRxRestricted ?? existing?.isRxRestricted ?? Boolean(p.isRxRequired),
      updatedAt: serverTimestamp(),
    };
  };

  const ensureStorefrontPublished = async (forcePublish = false): Promise<string> => {
    const safeSlug = slugifyStoreName(config.slug || settings.pharmacyName);
    if (!isAdmin || isOffline) return safeSlug;
    const shouldPublish = forcePublish ? true : Boolean(config.published);
    const payload: OnlineStorefrontConfig = {
      ...config,
      businessId,
      slug: safeSlug,
      published: shouldPublish,
      updatedAt: serverTimestamp(),
      updatedByUid: staff.uid,
    };
    await setDoc(scopedDoc(db, 'onlineStorefront', 'config', businessId), payload, { merge: true });
    // Always register public slug pointer at root /onlineSlugs/{slug}
    await setDoc(
      doc(db, 'onlineSlugs', safeSlug),
      {
        slug: safeSlug,
        businessId,
        name: settings.pharmacyName || 'Insight Store',
        industryId,
        published: shouldPublish,
        logoUrl: settings.logoUrl || '',
        address: settings.address || '',
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    // Ensure active branches are mirrored if none are configured online yet
    if (Object.keys(branchProfiles).length === 0) {
      for (const br of branches.filter((b) => b.active !== false)) {
        await setDoc(
          scopedDoc(db, 'onlineBranches', br.id, businessId),
          {
            branchId: br.id,
            name: br.name,
            address: br.address || '',
            phone: br.phone || settings.phone || '',
            onlineAvailable: true,
            pickupEnabled: true,
            deliveryEnabled: true,
            prepTimeMins: 30,
            operatingHours: config.openingHours,
          },
          { merge: true }
        );
      }
    }
    setConfig((prev) => ({ ...prev, slug: safeSlug, published: shouldPublish }));
    setConfigExistsInDb(true);
    return safeSlug;
  };

  // Automatically initialize & publish default storefront slug on first visit when subscription is active
  useEffect(() => {
    if (!activeSub || !isAdmin || isOffline || !configLoadedFromDb || configExistsInDb) return;
    void ensureStorefrontPublished(true).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSub, isAdmin, isOffline, configLoadedFromDb, configExistsInDb, businessId]);

  const handleSaveConfig = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!isAdmin) {
      onNotify('Only Business Administrators can update storefront settings.', 'error');
      return;
    }
    setSavingConfig(true);
    try {
      const safeSlug = await ensureStorefrontPublished(false);
      onNotify(`Storefront saved! Public link ready at ?store=${safeSlug}`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save storefront settings.', 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleOpenStorefrontClick = async () => {
    const fallbackSlug = slugifyStoreName(config.slug || settings.pharmacyName);
    setOpeningStorefront(true);
    try {
      const safeSlug = await ensureStorefrontPublished(true);
      onPreviewStorefront(safeSlug);
    } catch {
      onPreviewStorefront(fallbackSlug);
    } finally {
      setOpeningStorefront(false);
    }
  };

  const handleToggleProductPublish = async (p: Product, publish: boolean) => {
    try {
      const payload = buildPublicListingPayload(p, { published: publish });
      await setDoc(scopedDoc(db, 'onlineListings', p.id, businessId), payload, { merge: true });
      onNotify(`${publish ? 'Published' : 'Unpublished'} ${p.brandName || p.genericName}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update listing.', 'error');
    }
  };

  const handleUpdateListingPromo = async (p: Product, promoPrice: number, promoLabel: string) => {
    try {
      const payload = buildPublicListingPayload(p, {
        promoPrice: promoPrice > 0 ? promoPrice : 0,
        promoLabel: promoLabel.trim(),
      });
      await setDoc(scopedDoc(db, 'onlineListings', p.id, businessId), payload, { merge: true });
      onNotify(`Updated promo pricing for ${p.brandName || p.genericName}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save promo.', 'error');
    }
  };

  const handleSyncAllStockToStorefront = async () => {
    setSyncingAll(true);
    try {
      const activeBranches = branches.filter((b) => b.active !== false);
      for (const br of activeBranches) {
        const existing = branchProfiles[br.id];
        await setDoc(
          scopedDoc(db, 'onlineBranches', br.id, businessId),
          {
            branchId: br.id,
            name: br.name,
            address: br.address || '',
            phone: br.phone || settings.phone || '',
            onlineAvailable: existing?.onlineAvailable ?? true,
            pickupEnabled: existing?.pickupEnabled ?? true,
            deliveryEnabled: existing?.deliveryEnabled ?? true,
            prepTimeMins: existing?.prepTimeMins ?? 30,
            operatingHours: existing?.operatingHours ?? config.openingHours,
            ...(typeof existing?.lat === 'number' ? { lat: existing.lat } : {}),
            ...(typeof existing?.lng === 'number' ? { lng: existing.lng } : {}),
          },
          { merge: true }
        );
      }
      const publishedProducts = products.filter((p) => p.active && listings[p.id]?.published);
      for (const p of publishedProducts) {
        await setDoc(scopedDoc(db, 'onlineListings', p.id, businessId), buildPublicListingPayload(p), { merge: true });
      }
      onNotify(`Synced ${activeBranches.length} branch(es) & ${publishedProducts.length} live product(s) without exposing cost prices.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Sync failed.', 'error');
    } finally {
      setSyncingAll(false);
    }
  };

  // Atomic stock deduction using Firestore runTransaction (FIFO per selected branch)
  const handleDeductStockAtomic = async (order: OnlineOrder) => {
    if (order.stockDeducted) {
      onNotify('Stock was already deducted for this order.', 'info');
      return;
    }
    try {
      await runTransaction(db, async (tx) => {
        const orderRef = scopedDoc(db, 'onlineOrders', order.id, businessId);
        const orderSnap = await tx.get(orderRef);
        if (!orderSnap.exists()) throw new Error('Order not found.');
        const current = orderSnap.data() as OnlineOrder;
        if (current.stockDeducted) throw new Error('Stock already deducted.');

        const branchUpdates: Array<{ ref: ReturnType<typeof scopedDoc>; newQty: number }> = [];
        for (const item of current.items) {
          const targetBranch = item.branchId || current.branchId;
          const eligibleBatches = batches
            .filter(
              (b) =>
                b.productId === item.productId &&
                (b.branchId || 'main') === targetBranch &&
                b.status === 'active' &&
                Number(b.qtyRemaining || 0) > 0
            )
            .sort((a, b) => (a.expiryDate || '9999').localeCompare(b.expiryDate || '9999'));

          let needed = Number(item.qty || 0);
          for (const batch of eligibleBatches) {
            if (needed <= 0) break;
            const bRef = scopedDoc(db, 'batches', batch.id, businessId);
            const bSnap = await tx.get(bRef);
            if (!bSnap.exists()) continue;
            const avail = Number(bSnap.data().qtyRemaining || 0);
            if (avail <= 0) continue;
            const take = Math.min(avail, needed);
            branchUpdates.push({ ref: bRef, newQty: Math.max(0, avail - take) });
            needed -= take;
          }
          if (needed > 0) {
            throw new Error(`Insufficient stock at branch for ${item.name}. Missing ${needed} unit(s).`);
          }
        }

        for (const upd of branchUpdates) {
          tx.update(upd.ref, { qtyRemaining: upd.newQty, updatedAt: serverTimestamp() });
        }

        tx.update(orderRef, {
          stockDeducted: true,
          status: current.status === 'pending' || current.status === 'awaiting_payment' ? 'confirmed' : current.status,
          statusHistory: [
            ...(current.statusHistory || []),
            {
              status: 'confirmed',
              atIso: new Date().toISOString(),
              byName: staff.displayName,
              note: 'Stock verified & deducted atomically',
            },
          ],
          updatedAt: serverTimestamp(),
        });
      });
      onNotify(`Stock deducted atomically for ${order.orderNumber}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Stock deduction failed.', 'error');
    }
  };

  const handleRestoreStockAtomic = async (order: OnlineOrder, reason: string) => {
    if (!order.stockDeducted || order.stockRestored) {
      onNotify('Stock cannot be restored (either never deducted or already restored).', 'info');
      return;
    }
    try {
      await runTransaction(db, async (tx) => {
        const orderRef = scopedDoc(db, 'onlineOrders', order.id, businessId);
        const orderSnap = await tx.get(orderRef);
        if (!orderSnap.exists()) throw new Error('Order not found.');
        const current = orderSnap.data() as OnlineOrder;
        if (!current.stockDeducted || current.stockRestored) {
          throw new Error('Stock already restored.');
        }

        for (const item of current.items) {
          const targetBranch = item.branchId || current.branchId;
          const matchBatch = batches.find(
            (b) => b.productId === item.productId && (b.branchId || 'main') === targetBranch
          );
          if (matchBatch) {
            const bRef = scopedDoc(db, 'batches', matchBatch.id, businessId);
            const bSnap = await tx.get(bRef);
            if (bSnap.exists()) {
              const prevQty = Number(bSnap.data().qtyRemaining || 0);
              tx.update(bRef, { qtyRemaining: prevQty + Number(item.qty || 0), updatedAt: serverTimestamp() });
            }
          }
        }

        tx.update(orderRef, {
          stockRestored: true,
          statusHistory: [
            ...(current.statusHistory || []),
            {
              status: current.status,
              atIso: new Date().toISOString(),
              byName: staff.displayName,
              note: `Stock restored: ${reason}`,
            },
          ],
          updatedAt: serverTimestamp(),
        });
      });
      onNotify(`Stock restored for ${order.orderNumber}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Stock restoration failed.', 'error');
    }
  };

  const handleUpdateOrderStatus = async (order: OnlineOrder, nextStatus: OnlineOrderStatus, note?: string) => {
    try {
      const updates: Record<string, unknown> = {
        status: nextStatus,
        statusHistory: [
          ...(order.statusHistory || []),
          { status: nextStatus, atIso: new Date().toISOString(), byName: staff.displayName, note },
        ],
        updatedAt: serverTimestamp(),
      };
      if (nextStatus === 'completed' && order.paymentStatus !== 'paid') {
        updates.paymentStatus = 'paid';
      }
      await updateDoc(scopedDoc(db, 'onlineOrders', order.id, businessId), updates);
      onNotify(`Order ${order.orderNumber} marked as ${ORDER_STATUS_META[nextStatus].label}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update order status.', 'error');
    }
  };

  const handleVerifyCollectionCode = async (order: OnlineOrder) => {
    const typed = (verifyCodeMap[order.id] || '').trim().toUpperCase();
    if (!order.collectionCode || typed !== order.collectionCode.toUpperCase()) {
      onNotify('Invalid collection code. Please check the customer SMS / order screen.', 'error');
      return;
    }
    try {
      await updateDoc(scopedDoc(db, 'onlineOrders', order.id, businessId), {
        status: 'completed',
        paymentStatus: 'paid',
        collectionVerifiedAt: new Date().toISOString(),
        collectionVerifiedBy: staff.displayName,
        statusHistory: [
          ...(order.statusHistory || []),
          {
            status: 'completed',
            atIso: new Date().toISOString(),
            byName: staff.displayName,
            note: `Collection code ${typed} verified`,
          },
        ],
        updatedAt: serverTimestamp(),
      });
      onNotify(`Collection verified! Order ${order.orderNumber} completed.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Verification failed.', 'error');
    }
  };

  const handleAssignRider = async (order: OnlineOrder) => {
    const rider = riderMap[order.id];
    if (!rider?.name?.trim()) {
      onNotify('Enter the rider name.', 'error');
      return;
    }
    await updateDoc(scopedDoc(db, 'onlineOrders', order.id, businessId), {
      assignedRiderName: rider.name.trim(),
      assignedRiderPhone: (rider.phone || '').trim(),
      status: 'out_for_delivery',
      statusHistory: [
        ...(order.statusHistory || []),
        {
          status: 'out_for_delivery',
          atIso: new Date().toISOString(),
          byName: staff.displayName,
          note: `Assigned rider: ${rider.name.trim()}`,
        },
      ],
      updatedAt: serverTimestamp(),
    });
    onNotify(`Rider ${rider.name.trim()} dispatched for ${order.orderNumber}.`, 'success');
  };

  const handleAddStation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStation.name.trim() || !newStation.town.trim()) {
      onNotify('Station name and town are required.', 'error');
      return;
    }
    await addDoc(scopedCollection(db, 'pickupStations', businessId), {
      name: newStation.name.trim(),
      stationType: 'collection_point',
      supplyingBranchIds: branches.filter((b) => b.active !== false).map((b) => b.id),
      address: newStation.address.trim() || newStation.town.trim(),
      town: newStation.town.trim(),
      phone: newStation.phone.trim() || settings.phone || '',
      operatingHours: newStation.operatingHours.trim() || '8:00 AM – 7:00 PM',
      ...(newStation.lat ? { lat: Number(newStation.lat) } : {}),
      ...(newStation.lng ? { lng: Number(newStation.lng) } : {}),
      active: true,
      createdAt: serverTimestamp(),
    });
    setNewStation({ name: '', town: '', address: '', phone: '', operatingHours: '8:00 AM – 7:00 PM', lat: '', lng: '' });
    onNotify('Pickup station added.', 'success');
  };

  const handleAddZone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newZone.name.trim()) {
      onNotify('Delivery zone name is required.', 'error');
      return;
    }
    await addDoc(scopedCollection(db, 'deliveryZones', businessId), {
      name: newZone.name.trim(),
      towns: newZone.towns.split(',').map((t) => t.trim()).filter(Boolean),
      chargeKes: Math.max(0, Number(newZone.chargeKes || 0)),
      ...(newZone.freeThresholdKes ? { freeThresholdKes: Number(newZone.freeThresholdKes) } : {}),
      ...(newZone.minOrderKes ? { minOrderKes: Number(newZone.minOrderKes) } : {}),
      etaLabel: newZone.etaLabel.trim() || 'Same day',
      active: true,
      createdAt: serverTimestamp(),
    });
    setNewZone({ name: '', towns: '', chargeKes: '250', freeThresholdKes: '', minOrderKes: '', etaLabel: 'Same day (2–4 hrs)' });
    onNotify('Delivery zone saved.', 'success');
  };

  const handleAddPromo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPromo.code.trim() || !newPromo.title.trim()) {
      onNotify('Promo code and title are required.', 'error');
      return;
    }
    await addDoc(scopedCollection(db, 'onlinePromotions', businessId), {
      code: newPromo.code.trim().toUpperCase(),
      title: newPromo.title.trim(),
      type: newPromo.type,
      value: Math.max(0, Number(newPromo.value || 0)),
      ...(newPromo.minOrderKes ? { minOrderKes: Number(newPromo.minOrderKes) } : {}),
      ...(newPromo.minQty ? { minQty: Number(newPromo.minQty) } : {}),
      ...(newPromo.endsAt ? { endsAt: newPromo.endsAt } : {}),
      usageCount: 0,
      active: true,
      createdAt: serverTimestamp(),
    });
    setNewPromo({ code: '', title: '', type: 'percent', value: '10', minOrderKes: '', minQty: '', endsAt: '' });
    onNotify('Promotion created.', 'success');
  };

  const handleSaveBranchProfile = async (br: Branch, patch: Partial<OnlineBranchProfile>) => {
    const prev = branchProfiles[br.id];
    const next: OnlineBranchProfile = {
      branchId: br.id,
      onlineAvailable: patch.onlineAvailable ?? prev?.onlineAvailable ?? true,
      pickupEnabled: patch.pickupEnabled ?? prev?.pickupEnabled ?? true,
      deliveryEnabled: patch.deliveryEnabled ?? prev?.deliveryEnabled ?? true,
      prepTimeMins: patch.prepTimeMins ?? prev?.prepTimeMins ?? 30,
      operatingHours: patch.operatingHours ?? prev?.operatingHours ?? config.openingHours,
      lat: patch.lat !== undefined ? patch.lat : prev?.lat,
      lng: patch.lng !== undefined ? patch.lng : prev?.lng,
    };
    const payload: Record<string, unknown> = {
      ...next,
      name: br.name,
      address: br.address || '',
      phone: br.phone || settings.phone || '',
    };
    if (payload.lat === undefined) delete payload.lat;
    if (payload.lng === undefined) delete payload.lng;
    await setDoc(scopedDoc(db, 'onlineBranches', br.id, businessId), payload, { merge: true });
    onNotify(`Updated online settings for ${br.name}.`, 'success');
  };

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    return products
      .filter((p) => p.active !== false)
      .filter((p) => !q || `${p.brandName} ${p.genericName} ${p.category} ${p.sku}`.toLowerCase().includes(q));
  }, [products, productSearch]);

  const filteredOrders = useMemo(() => {
    const q = orderSearch.trim().toLowerCase();
    return orders.filter((o) => {
      if (orderStatusFilter !== 'all' && o.status !== orderStatusFilter) return false;
      if (orderBranchFilter !== 'all' && o.branchId !== orderBranchFilter) return false;
      if (q && !`${o.orderNumber} ${o.customerName} ${o.customerPhone} ${o.collectionCode || ''}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [orders, orderBranchFilter, orderSearch, orderStatusFilter]);

  const TABS: Array<{ id: DashTab; label: string; icon: React.FC<{ className?: string }>; locked?: boolean }> = [
    { id: 'overview', label: 'Overview', icon: Globe, locked: !activeSub },
    { id: 'orders', label: `Orders (${pendingOrderCount})`, icon: ShoppingBag, locked: false },
    { id: 'storefront', label: 'Products & Storefront', icon: Package, locked: !activeSub },
    { id: 'branches', label: 'Branches & Pickup', icon: MapPin, locked: !activeSub },
    { id: 'promotions', label: 'Promos & Loyalty', icon: Tag, locked: !activeSub },
    { id: 'customers', label: 'Customers & Returns', icon: Users, locked: !activeSub },
    { id: 'analytics', label: 'Analytics & AI', icon: BarChart3, locked: !activeSub },
    {
      id: 'subscription',
      label: isLifetimeOnline ? 'Plan (Lifetime)' : activeSub ? `Plan (${daysLeft ?? 0}d)` : 'Subscribe',
      icon: Sparkles,
      locked: false,
    },
  ];

  return (
    <div className="space-y-5 pb-20 lg:pb-6">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#0B2545] to-[#0D9488] text-white flex items-center justify-center shrink-0">
            <Globe className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-lg font-display font-extrabold text-[#102A43] dark:text-white truncate">
                INSIGHT ONLINE
              </h1>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                  activeSub
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                    : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                }`}
              >
                {isLifetimeOnline
                  ? `Lifetime · All ${branches.length} Branches`
                  : activeSub
                  ? `Active · All ${branches.length} Branches`
                  : 'Subscription Required'}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {settings.pharmacyName} · One subscription covers every branch &amp; INSIGHT AI
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {activeSub && (
            <>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const safeSlug = await ensureStorefrontPublished(true);
                    navigator.clipboard?.writeText(buildStorefrontUrl(safeSlug));
                    onNotify('Storefront published & URL copied to clipboard!', 'success');
                  } catch {
                    navigator.clipboard?.writeText(storeUrl);
                    onNotify('Storefront URL copied to clipboard!', 'success');
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                Copy Link
              </button>
              <button
                type="button"
                disabled={openingStorefront}
                onClick={() => void handleOpenStorefrontClick()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-60 text-white text-xs font-bold cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                {openingStorefront ? 'Opening…' : 'Open Storefront'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {TABS.map(({ id, label, icon: Icon, locked }) => (
          <button
            key={id}
            type="button"
            disabled={locked}
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-colors ${
              tab === id
                ? 'bg-[#102A43] dark:bg-blue-600 text-white cursor-pointer'
                : locked
                ? 'bg-slate-100 dark:bg-slate-900 text-slate-400 cursor-not-allowed opacity-60'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* Tab Body */}
      {tab === 'subscription' || (!activeSub && tab !== 'orders') ? (
        <InsightOnlineSubscriptionGate
          businessId={businessId}
          businessName={settings.pharmacyName}
          branchCount={branches.length || 1}
          subscription={onlineSubscription}
          staff={staff}
          isAdmin={isAdmin}
          isOffline={isOffline}
          pendingOrderCount={pendingOrderCount}
          onViewPendingOrders={() => setTab('orders')}
          onSubscriptionUpdated={onSubscriptionUpdated}
          onNotify={onNotify}
        />
      ) : tab === 'overview' ? (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { label: 'Total Branches Covered', value: String(branches.length), sub: 'Zero per-branch fee' },
              { label: 'Online Orders', value: String(analytics.totalOrders), sub: `${analytics.pendingCount} pending · ${analytics.completedCount} done` },
              { label: 'Online Revenue', value: `KSh ${analytics.onlineRevenueKes.toLocaleString()}`, sub: `Avg order KSh ${analytics.avgOrderValueKes.toLocaleString()}` },
              { label: 'Pickup vs Delivery', value: `${analytics.pickupCount} / ${analytics.deliveryCount}`, sub: `${analytics.conversionRatePct}% conversion · ${analytics.abandonedCarts} abandoned` },
            ].map((card) => (
              <div key={card.label} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">{card.label}</div>
                <div className="text-xl font-mono-num font-extrabold text-[#102A43] dark:text-white mt-1">{card.value}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">{card.sub}</div>
              </div>
            ))}
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-xs font-bold text-[#102A43] dark:text-white">Your Public Browser Storefront</div>
              <div className="text-xs font-mono-num text-[#1565C0] dark:text-blue-400 break-all mt-0.5">{storeUrl}</div>
              <div className="text-[11px] text-slate-500 mt-1">
                Customers can browse, ask INSIGHT AI, and checkout on Chrome without installing Insight POS.
              </div>
            </div>
            <button
              type="button"
              disabled={syncingAll}
              onClick={() => void handleSyncAllStockToStorefront()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingAll ? 'animate-spin' : ''}`} />
              Sync Live Branch Stock
            </button>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-[#102A43] dark:text-white">Branch Online Performance</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="text-[11px] uppercase text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-3">Branch</th>
                    <th className="py-2 pr-3">Orders</th>
                    <th className="py-2 pr-3">Revenue</th>
                    <th className="py-2 pr-3">Completed</th>
                    <th className="py-2">Fulfilment Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {analytics.branchStats.map((b) => (
                    <tr key={b.branchId}>
                      <td className="py-2.5 pr-3 font-semibold">{b.branchName}</td>
                      <td className="py-2.5 pr-3 font-mono-num">{b.orderCount}</td>
                      <td className="py-2.5 pr-3 font-mono-num font-bold">KSh {b.revenueKes.toLocaleString()}</td>
                      <td className="py-2.5 pr-3 font-mono-num">{b.completedCount}</td>
                      <td className="py-2.5 font-mono-num">{b.fulfilmentRatePct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : tab === 'orders' ? (
        <div className="space-y-4">
          {!activeSub && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200">
              Your subscription is currently inactive. You can still view and fulfil existing pending orders safely here.
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={orderSearch}
                onChange={(e) => setOrderSearch(e.target.value)}
                placeholder="Search order #, phone, name, code…"
                className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
              />
            </div>
            <select
              value={orderStatusFilter}
              onChange={(e) => setOrderStatusFilter(e.target.value)}
              className="px-3 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
            >
              <option value="all">All Statuses</option>
              {Object.entries(ORDER_STATUS_META).map(([k, v]) => (
                <option key={k} value={k}>{v.label}</option>
              ))}
            </select>
            <select
              value={orderBranchFilter}
              onChange={(e) => setOrderBranchFilter(e.target.value)}
              className="px-3 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
            >
              <option value="all">All Branches</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => exportOnlineOrdersCsv(filteredOrders, settings.pharmacyName)}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-900 dark:bg-slate-700 text-white text-xs font-semibold rounded-lg cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>

          {filteredOrders.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-500">
              No online orders match your current filters.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredOrders.map((order) => (
                <div key={order.id} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono-num font-extrabold text-sm text-[#102A43] dark:text-white">
                          {order.orderNumber}
                        </span>
                        <span className={`px-2 py-0.5 rounded font-bold text-[10px] ${ORDER_STATUS_META[order.status]?.cls || ''}`}>
                          {ORDER_STATUS_META[order.status]?.label || order.status}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-semibold">
                          {order.fulfilmentMethod === 'pickup' ? 'Pickup' : 'Delivery'} · {order.branchName}
                        </span>
                        {order.stockDeducted && (
                          <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-bold">
                            Stock Deducted
                          </span>
                        )}
                      </div>
                      <div className="text-slate-600 dark:text-slate-400 mt-1">
                        <strong>{order.customerName}</strong> · {order.customerPhone} · {order.createdAtIso.slice(0, 16).replace('T', ' ')}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {order.fulfilmentMethod === 'pickup'
                          ? `Station: ${order.pickupStationName || order.branchName}`
                          : `Address: ${order.deliveryAddress || ''} (${order.deliveryTown || order.deliveryZoneName || ''})`}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-base font-mono-num font-extrabold text-[#1565C0] dark:text-blue-400">
                        KSh {order.grandTotalKes.toLocaleString()}
                      </div>
                      <div className="text-[10px] uppercase font-semibold text-slate-500">
                        {order.paymentMethod.replace(/_/g, ' ')} · {order.paymentStatus}
                      </div>
                    </div>
                  </div>

                  <div className="bg-slate-50 dark:bg-slate-950 rounded-xl p-3 space-y-1">
                    {order.items.map((it, idx) => (
                      <div key={idx} className="flex justify-between gap-2">
                        <span>{it.qty}x {it.name}{it.branchName ? ` (${it.branchName})` : ''}</span>
                        <span className="font-mono-num font-semibold">KSh {it.lineTotalKes.toLocaleString()}</span>
                      </div>
                    ))}
                  </div>

                  {/* Actions */}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {!order.stockDeducted && order.status !== 'cancelled' && (
                      <button
                        type="button"
                        onClick={() => void handleDeductStockAtomic(order)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Confirm &amp; Deduct Stock
                      </button>
                    )}
                    {order.status === 'confirmed' && (
                      <button
                        type="button"
                        onClick={() => void handleUpdateOrderStatus(order, order.fulfilmentMethod === 'pickup' ? 'ready_for_pickup' : 'preparing')}
                        className="px-3 py-1.5 rounded-lg bg-[#1565C0] text-white font-bold cursor-pointer"
                      >
                        {order.fulfilmentMethod === 'pickup' ? 'Mark Ready for Pickup' : 'Start Preparing'}
                      </button>
                    )}
                    {order.fulfilmentMethod === 'pickup' && order.status === 'ready_for_pickup' && (
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={verifyCodeMap[order.id] || ''}
                          onChange={(e) => setVerifyCodeMap((m) => ({ ...m, [order.id]: e.target.value.toUpperCase() }))}
                          placeholder="6-char Code"
                          className="w-28 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono-num uppercase"
                        />
                        <button
                          type="button"
                          onClick={() => void handleVerifyCollectionCode(order)}
                          className="px-3 py-1.5 rounded-lg bg-teal-700 text-white font-bold cursor-pointer"
                        >
                          Verify &amp; Handover
                        </button>
                      </div>
                    )}
                    {order.fulfilmentMethod === 'delivery' && ['confirmed', 'preparing'].includes(order.status) && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <input
                          type="text"
                          placeholder="Rider name"
                          value={riderMap[order.id]?.name || ''}
                          onChange={(e) =>
                            setRiderMap((m) => ({
                              ...m,
                              [order.id]: { name: e.target.value, phone: m[order.id]?.phone || '' },
                            }))
                          }
                          className="w-32 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                        />
                        <input
                          type="tel"
                          placeholder="Rider phone"
                          value={riderMap[order.id]?.phone || ''}
                          onChange={(e) =>
                            setRiderMap((m) => ({
                              ...m,
                              [order.id]: { name: m[order.id]?.name || '', phone: e.target.value },
                            }))
                          }
                          className="w-28 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono-num"
                        />
                        <button
                          type="button"
                          onClick={() => void handleAssignRider(order)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-cyan-700 text-white font-bold cursor-pointer"
                        >
                          <Truck className="w-3.5 h-3.5" />
                          Dispatch Rider
                        </button>
                      </div>
                    )}
                    {order.status === 'out_for_delivery' && (
                      <button
                        type="button"
                        onClick={() => void handleUpdateOrderStatus(order, 'completed', 'Delivered to customer')}
                        className="px-3 py-1.5 rounded-lg bg-emerald-700 text-white font-bold cursor-pointer"
                      >
                        Mark Delivered
                      </button>
                    )}
                    {order.status !== 'completed' && order.status !== 'cancelled' && (
                      <button
                        type="button"
                        onClick={() => void handleUpdateOrderStatus(order, 'cancelled', 'Cancelled by staff')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-200 text-red-600 font-semibold cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Cancel
                      </button>
                    )}
                    {order.stockDeducted && !order.stockRestored && ['cancelled', 'refunded'].includes(order.status) && (
                      <button
                        type="button"
                        onClick={() => void handleRestoreStockAtomic(order, 'Order cancelled/refunded after verification')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-600 text-white font-bold cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Restore Stock
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : tab === 'storefront' ? (
        <div className="space-y-5">
          {/* Storefront Customizer */}
          <form onSubmit={handleSaveConfig} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-[#102A43] dark:text-white">Storefront Branding &amp; Settings</h2>
              <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.published}
                  onChange={(e) => setConfig((c) => ({ ...c, published: e.target.checked }))}
                  className="rounded border-slate-300 text-emerald-600"
                />
                Storefront Live (Public)
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold mb-1">Public Store Slug</label>
                <input
                  type="text"
                  value={config.slug}
                  onChange={(e) => setConfig((c) => ({ ...c, slug: slugifyStoreName(e.target.value) }))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono-num"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Banner Title</label>
                <input
                  type="text"
                  value={config.bannerTitle || ''}
                  onChange={(e) => setConfig((c) => ({ ...c, bannerTitle: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">WhatsApp Support Number</label>
                <input
                  type="text"
                  value={config.whatsappNumber || ''}
                  onChange={(e) => setConfig((c) => ({ ...c, whatsappNumber: e.target.value }))}
                  placeholder="+254 7XX XXX XXX"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono-num"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold mb-1">Tagline / Description</label>
                <input
                  type="text"
                  value={config.tagline}
                  onChange={(e) => setConfig((c) => ({ ...c, tagline: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Opening Hours</label>
                <input
                  type="text"
                  value={config.openingHours}
                  onChange={(e) => setConfig((c) => ({ ...c, openingHours: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                />
              </div>
              <div className="sm:col-span-3">
                <label className="block font-semibold mb-1">Store &amp; Returns Policy</label>
                <textarea
                  rows={2}
                  value={config.policies}
                  onChange={(e) => setConfig((c) => ({ ...c, policies: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <div className="flex items-center gap-4">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.allowGuestCheckout}
                    onChange={(e) => setConfig((c) => ({ ...c, allowGuestCheckout: e.target.checked }))}
                  />
                  Allow guest checkout
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.allowOrderSplit}
                    onChange={(e) => setConfig((c) => ({ ...c, allowOrderSplit: e.target.checked }))}
                  />
                  Allow customer-approved split orders
                </label>
              </div>
              <button
                type="submit"
                disabled={savingConfig || !isAdmin}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#1565C0] hover:bg-[#104E96] text-white font-bold cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {savingConfig ? 'Saving…' : 'Save & Publish Storefront'}
              </button>
            </div>
          </form>

          {/* Product Publishing Table */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-[#102A43] dark:text-white">
                  Publish Inventory to Online Storefront
                </h2>
                <p className="text-[11px] text-slate-500">
                  Cost prices and weighted-average buying costs are NEVER exposed to customers.
                </p>
              </div>
              <div className="relative w-64">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2" />
                <input
                  type="text"
                  value={productSearch}
                  onChange={(e) => setProductSearch(e.target.value)}
                  placeholder="Search products…"
                  className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                />
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="text-[11px] uppercase text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-3">Product</th>
                    <th className="py-2 pr-3">Selling Price</th>
                    <th className="py-2 pr-3">Promo Price</th>
                    <th className="py-2 pr-3">Branch Stock</th>
                    <th className="py-2 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredProducts.slice(0, 60).map((p) => {
                    const listing = listings[p.id];
                    const isPub = Boolean(listing?.published);
                    const totalAvail = branches
                      .filter((b) => b.active !== false)
                      .reduce((s, b) => s + getBranchStockForProduct(p.id, b.id, batches), 0);
                    return (
                      <tr key={p.id}>
                        <td className="py-2.5 pr-3">
                          <div className="font-semibold text-slate-900 dark:text-white">{p.brandName || p.genericName}</div>
                          <div className="text-[10px] text-slate-500">{p.category} · {p.sku}</div>
                        </td>
                        <td className="py-2.5 pr-3 font-mono-num font-bold">
                          KSh {Number(p.defaultSellingPrice || 0).toLocaleString()}
                        </td>
                        <td className="py-2.5 pr-3">
                          <input
                            type="number"
                            min={0}
                            defaultValue={listing?.promoPrice || ''}
                            placeholder="None"
                            onBlur={(e) => {
                              const val = Number(e.target.value || 0);
                              if (val !== Number(listing?.promoPrice || 0)) {
                                void handleUpdateListingPromo(p, val, listing?.promoLabel || '');
                              }
                            }}
                            className="w-24 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono-num"
                          />
                        </td>
                        <td className="py-2.5 pr-3 font-mono-num">{totalAvail}</td>
                        <td className="py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => void handleToggleProductPublish(p, !isPub)}
                            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg font-bold cursor-pointer ${
                              isPub
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                                : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                            }`}
                          >
                            {isPub ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                            {isPub ? 'Published' : 'Publish'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : tab === 'branches' ? (
        <div className="space-y-5 text-xs">
          {/* Branches */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-[#102A43] dark:text-white">
              Branch Online Availability &amp; GPS Coordinates
            </h2>
            <div className="space-y-3">
              {branches.map((br) => {
                const prof = branchProfiles[br.id];
                return (
                  <div key={br.id} className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="font-bold text-slate-900 dark:text-white">{br.name}</div>
                      <div className="text-[11px] text-slate-500">{br.address || 'No address set'} · {br.phone || ''}</div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="number"
                        step="0.0001"
                        placeholder="Lat (-1.2921)"
                        defaultValue={prof?.lat ?? ''}
                        onBlur={(e) => void handleSaveBranchProfile(br, { lat: e.target.value ? Number(e.target.value) : undefined })}
                        className="w-28 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono-num"
                      />
                      <input
                        type="number"
                        step="0.0001"
                        placeholder="Lng (36.8219)"
                        defaultValue={prof?.lng ?? ''}
                        onBlur={(e) => void handleSaveBranchProfile(br, { lng: e.target.value ? Number(e.target.value) : undefined })}
                        className="w-28 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono-num"
                      />
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={prof?.pickupEnabled ?? true}
                          onChange={(e) => void handleSaveBranchProfile(br, { pickupEnabled: e.target.checked })}
                        />
                        Pickup
                      </label>
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={prof?.deliveryEnabled ?? true}
                          onChange={(e) => void handleSaveBranchProfile(br, { deliveryEnabled: e.target.checked })}
                        />
                        Delivery
                      </label>
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={prof?.onlineAvailable ?? true}
                          onChange={(e) => void handleSaveBranchProfile(br, { onlineAvailable: e.target.checked })}
                        />
                        Online
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Pickup Stations */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
            <h2 className="text-sm font-bold text-[#102A43] dark:text-white">Pickup Stations</h2>
            <form onSubmit={handleAddStation} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input placeholder="Station Name *" value={newStation.name} onChange={(e) => setNewStation((s) => ({ ...s, name: e.target.value }))} className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
              <input placeholder="Town / Area *" value={newStation.town} onChange={(e) => setNewStation((s) => ({ ...s, town: e.target.value }))} className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
              <input placeholder="Address / Landmark" value={newStation.address} onChange={(e) => setNewStation((s) => ({ ...s, address: e.target.value }))} className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
              <input placeholder="Contact Phone" value={newStation.phone} onChange={(e) => setNewStation((s) => ({ ...s, phone: e.target.value }))} className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono-num" />
              <input placeholder="Opening Hours" value={newStation.operatingHours} onChange={(e) => setNewStation((s) => ({ ...s, operatingHours: e.target.value }))} className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
              <button type="submit" className="inline-flex items-center justify-center gap-1 px-4 py-2 rounded-lg bg-[#1565C0] text-white font-bold cursor-pointer">
                <Plus className="w-4 h-4" />
                Add Station
              </button>
            </form>
            <div className="space-y-2">
              {stations.map((st) => (
                <div key={st.id} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-bold">{st.name} · {st.town}</div>
                    <div className="text-[11px] text-slate-500">{st.address} · {st.operatingHours} · {st.phone}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void deleteDoc(scopedDoc(db, 'pickupStations', st.id, businessId))}
                    className="p-1.5 text-red-500 hover:bg-red-50 rounded cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Delivery Zones */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
            <h2 className="text-sm font-bold text-[#102A43] dark:text-white">Delivery Zones &amp; Fees</h2>
            <form onSubmit={handleAddZone} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input placeholder="Zone Name *" value={newZone.name} onChange={(e) => setNewZone((z) => ({ ...z, name: e.target.value }))} className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
              <input placeholder="Towns (comma separated)" value={newZone.towns} onChange={(e) => setNewZone((z) => ({ ...z, towns: e.target.value }))} className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
              <input type="number" placeholder="Fee (KSh)" value={newZone.chargeKes} onChange={(e) => setNewZone((z) => ({ ...z, chargeKes: e.target.value }))} className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono-num" />
              <input type="number" placeholder="Free Delivery Over (KSh)" value={newZone.freeThresholdKes} onChange={(e) => setNewZone((z) => ({ ...z, freeThresholdKes: e.target.value }))} className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono-num" />
              <input placeholder="ETA (e.g. Same day)" value={newZone.etaLabel} onChange={(e) => setNewZone((z) => ({ ...z, etaLabel: e.target.value }))} className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
              <button type="submit" className="inline-flex items-center justify-center gap-1 px-4 py-2 rounded-lg bg-emerald-700 text-white font-bold cursor-pointer">
                <Plus className="w-4 h-4" />
                Add Zone
              </button>
            </form>
            <div className="space-y-2">
              {zones.map((z) => (
                <div key={z.id} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-bold">{z.name} — KSh {z.chargeKes.toLocaleString()}</div>
                    <div className="text-[11px] text-slate-500">
                      {z.towns.join(', ')} · {z.etaLabel}
                      {z.freeThresholdKes ? ` · Free over KSh ${z.freeThresholdKes.toLocaleString()}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void deleteDoc(scopedDoc(db, 'deliveryZones', z.id, businessId))}
                    className="p-1.5 text-red-500 hover:bg-red-50 rounded cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : tab === 'promotions' ? (
        <div className="space-y-5 text-xs">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
            <h2 className="text-sm font-bold text-[#102A43] dark:text-white">Create Promotion / Coupon</h2>
            <form onSubmit={handleAddPromo} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input placeholder="CODE (e.g. SAVE10) *" value={newPromo.code} onChange={(e) => setNewPromo((p) => ({ ...p, code: e.target.value.toUpperCase() }))} className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono-num uppercase" />
              <input placeholder="Title *" value={newPromo.title} onChange={(e) => setNewPromo((p) => ({ ...p, title: e.target.value }))} className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
              <select value={newPromo.type} onChange={(e) => setNewPromo((p) => ({ ...p, type: e.target.value as PromotionType }))} className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800">
                <option value="percent">% Percentage Off</option>
                <option value="fixed">Fixed KSh Off</option>
                <option value="bogo">Buy 1 Get 1</option>
                <option value="bulk">Bulk Quantity Discount</option>
                <option value="first_purchase">First Purchase Discount</option>
                <option value="bundle">Bundle Deal</option>
              </select>
              <input type="number" placeholder="Value (% or KSh)" value={newPromo.value} onChange={(e) => setNewPromo((p) => ({ ...p, value: e.target.value }))} className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono-num" />
              <input type="number" placeholder="Min Order (KSh)" value={newPromo.minOrderKes} onChange={(e) => setNewPromo((p) => ({ ...p, minOrderKes: e.target.value }))} className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono-num" />
              <button type="submit" className="inline-flex items-center justify-center gap-1 px-4 py-2 rounded-lg bg-[#1565C0] text-white font-bold cursor-pointer">
                <Plus className="w-4 h-4" />
                Save Promo
              </button>
            </form>

            <div className="space-y-2">
              {promotions.map((pr) => (
                <div key={pr.id} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-bold flex items-center gap-2">
                      <span className="font-mono-num px-2 py-0.5 rounded bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">{pr.code}</span>
                      <span>{pr.title}</span>
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Type: {pr.type} · Value: {pr.value} · Used {pr.usageCount}x
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void deleteDoc(scopedDoc(db, 'onlinePromotions', pr.id, businessId))}
                    className="p-1.5 text-red-500 hover:bg-red-50 rounded cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-[#102A43] dark:text-white">Online Loyalty Program</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
              <label className="inline-flex items-center gap-2 cursor-pointer font-semibold">
                <input
                  type="checkbox"
                  checked={config.loyaltyEnabled}
                  onChange={(e) => setConfig((c) => ({ ...c, loyaltyEnabled: e.target.checked }))}
                />
                Enable Loyalty Points Online
              </label>
              <input
                type="number"
                value={config.loyaltyPointsPer100Kes}
                onChange={(e) => setConfig((c) => ({ ...c, loyaltyPointsPer100Kes: Number(e.target.value || 1) }))}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono-num"
                placeholder="Points per KSh 100"
              />
              <button
                type="button"
                onClick={() => void handleSaveConfig()}
                className="px-4 py-2 rounded-lg bg-emerald-700 text-white font-bold cursor-pointer"
              >
                Save Loyalty Settings
              </button>
            </div>
          </div>
        </div>
      ) : tab === 'customers' ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-[#102A43] dark:text-white">Online Customers ({customers.length})</h2>
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {customers.length === 0 ? (
                <p className="text-slate-500">Customer profiles appear here automatically when shoppers place orders.</p>
              ) : (
                customers.map((c) => (
                  <div key={c.id} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex justify-between gap-2">
                    <div>
                      <div className="font-bold">{c.name}</div>
                      <div className="text-[11px] text-slate-500">{c.phone} · {c.town || ''}</div>
                    </div>
                    <div className="text-right font-mono-num">
                      <div className="font-bold">KSh {Number(c.totalSpentKes || 0).toLocaleString()}</div>
                      <div className="text-[10px] text-slate-500">{c.totalOrders} orders · {c.loyaltyPoints} pts</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-[#102A43] dark:text-white">Returns &amp; Refunds ({returns.length})</h2>
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {returns.length === 0 ? (
                <p className="text-slate-500">No return requests yet. Stock is restored only after physical receipt verification.</p>
              ) : (
                returns.map((r) => (
                  <div key={r.id} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex justify-between">
                      <span className="font-bold">{r.orderNumber} · {r.requestType}</span>
                      <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-semibold">{r.status}</span>
                    </div>
                    <p className="text-[11px] text-slate-500">{r.customerName} ({r.customerPhone}): {r.reason}</p>
                    {r.status === 'pending' && (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => void updateDoc(scopedDoc(db, 'onlineReturns', r.id, businessId), { status: 'approved', updatedAt: serverTimestamp() })}
                          className="px-2.5 py-1 rounded bg-emerald-700 text-white font-bold cursor-pointer"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => void updateDoc(scopedDoc(db, 'onlineReturns', r.id, businessId), { status: 'rejected', updatedAt: serverTimestamp() })}
                          className="px-2.5 py-1 rounded bg-red-600 text-white font-bold cursor-pointer"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                    {r.status === 'approved' && (
                      <button
                        type="button"
                        onClick={async () => {
                          await updateDoc(scopedDoc(db, 'onlineReturns', r.id, businessId), { status: 'received_verified', updatedAt: serverTimestamp() });
                          const ord = orders.find((o) => o.orderNumber === r.orderNumber);
                          if (ord) await handleRestoreStockAtomic(ord, `Verified physical return ${r.id}`);
                        }}
                        className="px-2.5 py-1 rounded bg-blue-700 text-white font-bold cursor-pointer"
                      >
                        Verify Received &amp; Restore Stock
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-[#102A43] dark:text-white flex items-center gap-1.5">
              <LifeBuoy className="w-4 h-4 text-blue-600" />
              Customer Support Enquiries ({tickets.length})
            </h2>
            {tickets.length === 0 ? (
              <p className="text-slate-500">No support tickets yet.</p>
            ) : (
              <div className="space-y-2">
                {tickets.map((t) => (
                  <div key={t.id} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex flex-wrap justify-between gap-2">
                    <div>
                      <div className="font-bold">{t.subject} — {t.customerName} ({t.customerPhone})</div>
                      <p className="text-[11px] text-slate-500 mt-0.5">{t.message}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void updateDoc(scopedDoc(db, 'onlineSupportTickets', t.id, businessId), { status: 'resolved', updatedAt: serverTimestamp() })}
                      className="px-3 py-1 rounded-lg bg-emerald-700 text-white font-bold cursor-pointer h-fit"
                    >
                      {t.status === 'resolved' ? 'Resolved' : 'Mark Resolved'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-5 text-xs">
          {/* Online vs Physical POS Comparison (NO double counting) */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-[#102A43] dark:text-white">
                  Online vs Physical POS Revenue Comparison
                </h2>
                <p className="text-[11px] text-slate-500">Tracked separately so online orders are never double-counted with POS walk-in sales.</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => exportOnlineOrdersCsv(orders, settings.pharmacyName)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  CSV
                </button>
                <button
                  type="button"
                  onClick={() =>
                    exportOnlineAnalyticsExcel({
                      storeName: settings.pharmacyName,
                      orders,
                      physicalSales: sales,
                      branches,
                      abandonedCartCount,
                    })
                  }
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-700 text-white font-bold cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  Export Excel (.xlsx)
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-4 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800">
                <div className="text-[11px] text-blue-700 dark:text-blue-300 font-semibold">Physical POS Sales</div>
                <div className="text-xl font-mono-num font-extrabold text-[#102A43] dark:text-white mt-1">
                  KSh {analytics.physicalRevenueKes.toLocaleString()}
                </div>
              </div>
              <div className="p-4 rounded-xl bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800">
                <div className="text-[11px] text-teal-700 dark:text-teal-300 font-semibold">Insight Online Revenue</div>
                <div className="text-xl font-mono-num font-extrabold text-[#102A43] dark:text-white mt-1">
                  KSh {analytics.onlineRevenueKes.toLocaleString()}
                </div>
              </div>
              <div className="p-4 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                <div className="text-[11px] text-slate-600 dark:text-slate-300 font-semibold">Combined Ecosystem</div>
                <div className="text-xl font-mono-num font-extrabold text-[#102A43] dark:text-white mt-1">
                  KSh {analytics.combinedEcosystemRevenueKes.toLocaleString()}
                </div>
              </div>
            </div>
          </div>

          {/* INSIGHT AI Admin Controls */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bot className="w-5 h-5 text-teal-600" />
                <h2 className="text-sm font-bold text-[#102A43] dark:text-white">INSIGHT AI Shopping Assistant Controls</h2>
              </div>
              <span className="font-mono-num text-[11px] text-slate-500">
                {aiStats.queries} queries · {aiStats.fallbackCount} offline/fallback
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="inline-flex items-center gap-2 cursor-pointer font-semibold">
                <input
                  type="checkbox"
                  checked={config.aiEnabled}
                  onChange={(e) => setConfig((c) => ({ ...c, aiEnabled: e.target.checked }))}
                />
                Enable INSIGHT AI on Storefront
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer font-semibold">
                <input
                  type="checkbox"
                  checked={config.aiReviewLogsEnabled}
                  onChange={(e) => setConfig((c) => ({ ...c, aiReviewLogsEnabled: e.target.checked }))}
                />
                Save anonymized search logs for review
              </label>
              <div>
                <label className="block font-semibold mb-1">Recommendation Mode</label>
                <select
                  value={config.aiRecommendationMode}
                  onChange={(e) =>
                    setConfig((c) => ({
                      ...c,
                      aiRecommendationMode: e.target.value as OnlineStorefrontConfig['aiRecommendationMode'],
                    }))
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                >
                  <option value="balanced">Balanced</option>
                  <option value="budget">Budget-first</option>
                  <option value="bestsellers">Bestsellers</option>
                  <option value="complementary">Complementary Cross-sell</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Assistant Display Name</label>
                <input
                  type="text"
                  value={config.aiAssistantName}
                  onChange={(e) => setConfig((c) => ({ ...c, aiAssistantName: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold mb-1">Custom Business Knowledge (delivery notes, specialties, policies)</label>
                <textarea
                  rows={2}
                  value={config.aiCustomKnowledge}
                  onChange={(e) => setConfig((c) => ({ ...c, aiCustomKnowledge: e.target.value }))}
                  placeholder="e.g. Same-day Nairobi delivery for orders before 4pm. Wholesale discounts on 10+ bags of cement."
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                />
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleSaveConfig()}
              className="px-4 py-2 rounded-lg bg-[#1565C0] text-white font-bold cursor-pointer"
            >
              Save AI Settings
            </button>

            {aiLogs.length > 0 && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                <div className="font-bold text-slate-700 dark:text-slate-200">Recent Anonymized Customer Queries</div>
                <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                  {aiLogs.map((l) => (
                    <div key={l.id} className="py-1.5 flex justify-between gap-2 text-[11px]">
                      <span className="truncate">{l.query}</span>
                      <span className="font-mono-num text-slate-500 shrink-0">
                        {l.language.toUpperCase()} · {l.matchedCount} match
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
