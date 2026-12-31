import React, { useEffect, useMemo, useState } from 'react';
import { addDoc, collection, doc, getDoc, getDocs, query, serverTimestamp, setDoc, where } from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  CheckCircle2,
  Heart,
  Loader2,
  MapPin,
  MessageCircle,
  Navigation,
  Package,
  RotateCcw,
  Scale,
  Search,
  ShoppingBag,
  ShoppingCart,
  Sparkles,
  Store,
  Tag,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import {
  InsightAiAssistant,
  type AiCatalogEntry,
} from '../components/online/InsightAiAssistant';
import { db } from '../lib/firebase';
import {
  applyStorefrontSeo,
  buildDefaultStorefrontConfig,
  calculateDeliveryFee,
  evaluatePromotion,
  generateCollectionCode,
  generateOrderNumber,
  getCategoryStorefrontTheme,
  haversineDistanceKm,
} from '../lib/insightOnline';
import type { IndustryId } from '../lib/industryRegistry';
import { scopedCollection, scopedDoc } from '../lib/tenantScope';
import type {
  DeliveryZone,
  InsightAiCartAction,
  InsightAiCustomerPrefs,
  OnlineOrder,
  OnlineOrderItem,
  OnlinePaymentMethod,
  OnlinePromotion,
  OnlineSlugEntry,
  OnlineStorefrontConfig,
  PickupStation,
} from '../types/insightOnline';

interface PublicListingDoc {
  productId: string;
  name: string;
  category: string;
  sku?: string;
  brand?: string;
  description?: string;
  unitOfMeasure?: string;
  imageUrl?: string;
  priceKes: number;
  promoPrice?: number;
  promoLabel?: string;
  featured?: boolean;
  sponsored?: boolean;
  isRxRestricted?: boolean;
  published: boolean;
  branchStock: Record<string, number>;
}

interface PublicBranchDoc {
  branchId: string;
  name: string;
  address?: string;
  phone?: string;
  lat?: number;
  lng?: number;
  operatingHours?: string;
  pickupEnabled?: boolean;
  deliveryEnabled?: boolean;
  onlineAvailable?: boolean;
}

interface InsightOnlineStorefrontViewProps {
  slug: string;
  fallbackBusinessId?: string;
  fallbackBusinessName?: string;
  fallbackIndustryId?: IndustryId;
  onExitPreview?: () => void;
}

const DEFAULT_PREFS = (key: string): InsightAiCustomerPrefs => ({
  customerKey: key,
  personalizationEnabled: true,
  communicationConsent: true,
  preferredLanguage: 'auto',
  preferredCategories: [],
  preferredBrands: [],
  updatedAtIso: new Date().toISOString(),
});

export const InsightOnlineStorefrontView: React.FC<InsightOnlineStorefrontViewProps> = ({
  slug,
  fallbackBusinessId,
  fallbackBusinessName,
  fallbackIndustryId,
  onExitPreview,
}) => {
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [slugEntry, setSlugEntry] = useState<OnlineSlugEntry | null>(null);
  const [config, setConfig] = useState<OnlineStorefrontConfig | null>(null);
  const [listings, setListings] = useState<PublicListingDoc[]>([]);
  const [branches, setBranches] = useState<PublicBranchDoc[]>([]);
  const [stations, setStations] = useState<PickupStation[]>([]);
  const [zones, setZones] = useState<DeliveryZone[]>([]);
  const [promotions, setPromotions] = useState<OnlinePromotion[]>([]);

  // Storefront browsing state
  const [activeView, setActiveView] = useState<'shop' | 'ai' | 'orders'>('shop');
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [selectedBranchId, setSelectedBranchId] = useState<string>('all');
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [detailItem, setDetailItem] = useState<PublicListingDoc | null>(null);

  // Cart & Checkout
  const [cart, setCart] = useState<OnlineOrderItem[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(`insight_online_cart_${slug}`) || '[]');
    } catch {
      return [];
    }
  });
  const [cartOpen, setCartOpen] = useState(false);
  const [fulfilmentMethod, setFulfilmentMethod] = useState<'pickup' | 'delivery'>('pickup');
  const [selectedStationId, setSelectedStationId] = useState('');
  const [selectedZoneId, setSelectedZoneId] = useState('');
  const [promoCodeInput, setPromoCodeInput] = useState('');
  const [appliedPromoCode, setAppliedPromoCode] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<OnlinePaymentMethod>('cash_on_pickup');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [deliveryTown, setDeliveryTown] = useState('');
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [orderConfirmation, setOrderConfirmation] = useState<OnlineOrder | null>(null);
  const [toastMsg, setToastMsg] = useState('');

  // Customer GPS / area matching
  const [locationModalOpen, setLocationModalOpen] = useState(false);
  const [manualArea, setManualArea] = useState('');
  const [customerCoords, setCustomerCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [allowSplitChoice, setAllowSplitChoice] = useState(false);

  // Saved customer data (favourites, local past orders, AI prefs)
  const [favs, setFavs] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(`insight_online_favs_${slug}`) || '[]');
    } catch {
      return [];
    }
  });
  const [pastOrders, setPastOrders] = useState<OnlineOrder[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(`insight_online_orders_${slug}`) || '[]');
    } catch {
      return [];
    }
  });
  const [aiPrefs, setAiPrefs] = useState<InsightAiCustomerPrefs>(() => {
    try {
      const saved = localStorage.getItem(`insight_ai_prefs_${slug}`);
      return saved ? (JSON.parse(saved) as InsightAiCustomerPrefs) : DEFAULT_PREFS(slug);
    } catch {
      return DEFAULT_PREFS(slug);
    }
  });
  const [externalAiPrompt, setExternalAiPrompt] = useState<string | null>(null);
  const [aiOpenSignal, setAiOpenSignal] = useState(0);

  // Support / Return modals
  const [supportOpen, setSupportOpen] = useState(false);
  const [supportForm, setSupportForm] = useState({ name: '', phone: '', subject: '', message: '' });
  const [returnTarget, setReturnTarget] = useState<OnlineOrder | null>(null);
  const [returnReason, setReturnReason] = useState('');

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 3500);
  };

  useEffect(() => {
    localStorage.setItem(`insight_online_cart_${slug}`, JSON.stringify(cart));
  }, [cart, slug]);
  useEffect(() => {
    localStorage.setItem(`insight_online_favs_${slug}`, JSON.stringify(favs));
  }, [favs, slug]);
  useEffect(() => {
    localStorage.setItem(`insight_online_orders_${slug}`, JSON.stringify(pastOrders.slice(0, 20)));
  }, [pastOrders, slug]);

  // Load public storefront data from Firestore (NO auth required!)
  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setErrorMsg('');
      try {
        const cleanSlug = slug.trim().toLowerCase();
        let entry: OnlineSlugEntry | null = null;
        try {
          const slugSnap = await getDoc(doc(db, 'onlineSlugs', cleanSlug));
          if (slugSnap.exists()) {
            entry = slugSnap.data() as OnlineSlugEntry;
          }
        } catch {
          // Fall through to fallbackBusinessId when previewing from inside POS
        }

        if (!entry && fallbackBusinessId) {
          entry = {
            slug: cleanSlug,
            businessId: fallbackBusinessId,
            name: fallbackBusinessName || 'Insight Store',
            industryId: fallbackIndustryId || 'other',
            published: true,
          };
        }

        if (!entry) {
          setErrorMsg('This online storefront was not found or has not been published yet.');
          return;
        }
        if (!entry.published && !fallbackBusinessId) {
          setErrorMsg('This online storefront is currently paused by the business.');
          return;
        }
        const bizId = entry.businessId;

        const [cfgSnap, listSnap, brSnap, stSnap, znSnap, prSnap] = await Promise.all([
          getDoc(scopedDoc(db, 'onlineStorefront', 'config', bizId)).catch(() => null),
          getDocs(query(scopedCollection(db, 'onlineListings', bizId), where('published', '==', true))).catch(() => null),
          getDocs(query(scopedCollection(db, 'onlineBranches', bizId), where('onlineAvailable', '==', true))).catch(() => null),
          getDocs(query(scopedCollection(db, 'pickupStations', bizId), where('active', '==', true))).catch(() => null),
          getDocs(query(scopedCollection(db, 'deliveryZones', bizId), where('active', '==', true))).catch(() => null),
          getDocs(query(scopedCollection(db, 'onlinePromotions', bizId), where('active', '==', true))).catch(() => null),
        ]);

        if (cancelled) return;
        setSlugEntry(entry);
        const loadedCfg =
          cfgSnap && cfgSnap.exists()
            ? (cfgSnap.data() as OnlineStorefrontConfig)
            : buildDefaultStorefrontConfig({
                businessId: bizId,
                businessName: entry.name,
                industryId: entry.industryId || 'other',
              });
        setConfig(loadedCfg);
        const loadedListings = listSnap
          ? listSnap.docs.map((d) => ({ ...(d.data() as PublicListingDoc), productId: d.id }))
          : [];
        setListings(loadedListings);
        setBranches(
          brSnap
            ? brSnap.docs.map((d) => ({ ...(d.data() as PublicBranchDoc), branchId: d.id }))
            : []
        );
        setStations(
          stSnap ? stSnap.docs.map((d) => ({ ...(d.data() as PickupStation), id: d.id })) : []
        );
        setZones(
          znSnap ? znSnap.docs.map((d) => ({ ...(d.data() as DeliveryZone), id: d.id })) : []
        );
        setPromotions(
          prSnap ? prSnap.docs.map((d) => ({ ...(d.data() as OnlinePromotion), id: d.id })) : []
        );

        applyStorefrontSeo({
          businessName: entry.name,
          config: loadedCfg,
          productCount: loadedListings.length,
        });
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to load storefront.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [slug, fallbackBusinessId, fallbackBusinessName, fallbackIndustryId]);

  const theme = useMemo(
    () => getCategoryStorefrontTheme(slugEntry?.industryId || 'other'),
    [slugEntry?.industryId]
  );

  // Convert public listings to AI catalog entries
  const aiCatalog: AiCatalogEntry[] = useMemo(
    () =>
      listings.map((item) => {
        const promo = Number(item.promoPrice || 0);
        const hasPromo = promo > 0 && promo < item.priceKes;
        const effective = hasPromo ? promo : item.priceKes;
        const stockValues = Object.values(item.branchStock || {});
        const totalStock = stockValues.reduce((s, n) => s + Math.max(0, Number(n || 0)), 0);
        return {
          productId: item.productId,
          name: item.name,
          category: item.category || 'General',
          brand: item.brand,
          description: item.description,
          priceKes: effective,
          originalPriceKes: item.priceKes,
          hasPromo,
          promoLabel: hasPromo ? item.promoLabel || `${Math.round(((item.priceKes - promo) / item.priceKes) * 100)}% OFF` : undefined,
          imageUrl: item.imageUrl,
          unitOfMeasure: item.unitOfMeasure,
          isRxRestricted: item.isRxRestricted,
          totalStock,
          branchStock: item.branchStock || {},
        };
      }),
    [listings]
  );

  const getStockForSelectedBranch = (item: PublicListingDoc): number => {
    if (selectedBranchId !== 'all') {
      return Math.max(0, Number(item.branchStock?.[selectedBranchId] || 0));
    }
    return Object.values(item.branchStock || {}).reduce((s, n) => s + Math.max(0, Number(n || 0)), 0);
  };

  const categories = useMemo(() => {
    const set = new Set<string>(['All']);
    listings.forEach((l) => set.add(l.category || 'General'));
    return Array.from(set);
  }, [listings]);

  const visibleListings = useMemo(() => {
    const q = search.trim().toLowerCase();
    return listings.filter((item) => {
      if (selectedCategory !== 'All' && (item.category || 'General') !== selectedCategory) return false;
      if (q && !`${item.name} ${item.category} ${item.brand || ''} ${item.description || ''}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [listings, search, selectedCategory]);

  // Intelligent branch recommendations based on real per-branch stock & GPS/area
  const branchRecs = useMemo(() => {
    const q = manualArea.trim().toLowerCase();
    const list = branches.map((br) => {
      const dist =
        customerCoords && typeof br.lat === 'number' && typeof br.lng === 'number'
          ? haversineDistanceKm(customerCoords.lat, customerCoords.lng, br.lat, br.lng)
          : null;
      const missing: Array<{ name: string; need: number; have: number }> = [];
      for (const ci of cart) {
        const listing = listings.find((l) => l.productId === ci.productId);
        const have = Math.max(0, Number(listing?.branchStock?.[br.branchId] || 0));
        if (have < ci.qty) missing.push({ name: ci.name, need: ci.qty, have });
      }
      return {
        branch: br,
        distanceKm: dist,
        canFulfilAll: cart.length === 0 || missing.length === 0,
        missing,
        areaMatch: q ? `${br.name} ${br.address || ''}`.toLowerCase().includes(q) : false,
      };
    });
    return list.sort((a, b) => {
      if (a.canFulfilAll !== b.canFulfilAll) return a.canFulfilAll ? -1 : 1;
      if (a.areaMatch !== b.areaMatch) return a.areaMatch ? -1 : 1;
      if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm;
      return a.branch.name.localeCompare(b.branch.name);
    });
  }, [branches, cart, customerCoords, listings, manualArea]);

  const subtotalKes = useMemo(
    () => cart.reduce((s, i) => s + Number(i.lineTotalKes || 0), 0),
    [cart]
  );
  const totalQty = useMemo(() => cart.reduce((s, i) => s + Number(i.qty || 0), 0), [cart]);

  const promoEval = useMemo(
    () =>
      appliedPromoCode
        ? evaluatePromotion({
            code: appliedPromoCode,
            promotions,
            subtotalKes,
            totalQty,
            isFirstPurchase: pastOrders.length === 0,
          })
        : { valid: false, discountKes: 0, message: '' },
    [appliedPromoCode, pastOrders.length, promotions, subtotalKes, totalQty]
  );

  const selectedZone = useMemo(() => zones.find((z) => z.id === selectedZoneId) || null, [selectedZoneId, zones]);
  const deliveryCalc = useMemo(
    () =>
      fulfilmentMethod === 'delivery'
        ? calculateDeliveryFee({ zone: selectedZone, subtotalKes })
        : { feeKes: 0, eligible: true, freeApplied: false, message: '' },
    [fulfilmentMethod, selectedZone, subtotalKes]
  );

  const grandTotalKes = Math.max(0, subtotalKes - (promoEval.valid ? promoEval.discountKes : 0) + deliveryCalc.feeKes);

  const addToCart = (item: PublicListingDoc, qty = 1) => {
    const avail = getStockForSelectedBranch(item);
    if (avail <= 0) {
      showToast(`${item.name} is currently out of stock.`);
      return;
    }
    const promo = Number(item.promoPrice || 0);
    const unitPrice = promo > 0 && promo < item.priceKes ? promo : item.priceKes;
    setCart((prev) => {
      const existing = prev.find((i) => i.productId === item.productId);
      if (existing) {
        const nextQty = Math.min(avail, existing.qty + qty);
        return prev.map((i) =>
          i.productId === item.productId ? { ...i, qty: nextQty, lineTotalKes: nextQty * unitPrice } : i
        );
      }
      const addQty = Math.min(avail, qty);
      return [
        ...prev,
        {
          productId: item.productId,
          name: item.name,
          sku: item.sku,
          imageUrl: item.imageUrl,
          unitOfMeasure: item.unitOfMeasure,
          qty: addQty,
          unitPriceKes: unitPrice,
          originalPriceKes: item.priceKes,
          lineTotalKes: addQty * unitPrice,
          isRxRestricted: item.isRxRestricted,
        },
      ];
    });
    showToast(`Added ${item.name} to cart.`);
  };

  const handleConfirmCartAction = (action: InsightAiCartAction) => {
    if (action.type === 'add_item' && action.productId) {
      const item = listings.find((l) => l.productId === action.productId);
      if (item) addToCart(item, action.qty || 1);
    } else if (action.type === 'remove_item' && action.productId) {
      setCart((prev) => prev.filter((i) => i.productId !== action.productId));
      showToast(`Removed ${action.productName} from cart.`);
    } else if (action.type === 'reorder_previous' && pastOrders[0]) {
      let added = 0;
      for (const old of pastOrders[0].items) {
        const live = listings.find((l) => l.productId === old.productId);
        if (live && getStockForSelectedBranch(live) > 0) {
          addToCart(live, old.qty);
          added += 1;
        }
      }
      showToast(added > 0 ? `Added ${added} available item(s) at current live prices.` : 'Items from that order are currently out of stock.');
      setCartOpen(true);
    }
  };

  const handleLocateGps = () => {
    if (!navigator.geolocation) {
      showToast('GPS is not available on this browser. Please enter your town below.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCustomerCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        showToast('Location detected! Branches ranked by distance.');
      },
      () => showToast('Location permission declined. Type your town or area instead.')
    );
  };

  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!slugEntry || cart.length === 0) return;
    if (!customerName.trim() || customerPhone.replace(/\D/g, '').length < 9) {
      showToast('Enter your name and a valid phone number.');
      return;
    }
    if (fulfilmentMethod === 'delivery' && !deliveryAddress.trim()) {
      showToast('Enter your delivery address or estate.');
      return;
    }

    const chosenBranchRec =
      branchRecs.find((r) => r.branch.branchId === selectedBranchId) ||
      branchRecs.find((r) => r.canFulfilAll) ||
      branchRecs[0];

    if (chosenBranchRec && !chosenBranchRec.canFulfilAll && !allowSplitChoice) {
      showToast('Selected branch is missing an item. Open Select Branch to switch branch or approve a split order.');
      setLocationModalOpen(true);
      return;
    }

    setSubmittingOrder(true);
    try {
      const bizId = slugEntry.businessId;
      const orderNumber = generateOrderNumber();
      const idempotencyKey = `${bizId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      // Server idempotency & price sanity check
      const valResp = await fetch('/api/online/orders/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey,
          businessId: bizId,
          subtotalKes,
          discountKes: promoEval.valid ? promoEval.discountKes : 0,
          deliveryFeeKes: deliveryCalc.feeKes,
          grandTotalKes,
        }),
      });
      const valData = (await valResp.json()) as { ok?: boolean; error?: string };
      if (!valResp.ok || !valData.ok) {
        throw new Error(valData.error || 'Order validation failed.');
      }

      const collectionCode = fulfilmentMethod === 'pickup' ? generateCollectionCode() : undefined;
      const stationObj = stations.find((s) => s.id === selectedStationId);
      const branchId = chosenBranchRec?.branch.branchId || branches[0]?.branchId || 'main';
      const branchName = chosenBranchRec?.branch.name || branches[0]?.name || 'Main Branch';

      const newOrder: Omit<OnlineOrder, 'id'> = {
        orderNumber,
        idempotencyKey,
        businessId: bizId,
        branchId,
        branchName,
        isGuest: true,
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim(),
        fulfilmentMethod,
        ...(fulfilmentMethod === 'pickup'
          ? {
              pickupStationId: stationObj?.id || branchId,
              pickupStationName: stationObj?.name || branchName,
              collectionCode,
            }
          : {
              deliveryZoneId: selectedZone?.id || '',
              deliveryZoneName: selectedZone?.name || deliveryTown,
              deliveryAddress: deliveryAddress.trim(),
              deliveryTown: deliveryTown.trim(),
            }),
        deliveryFeeKes: deliveryCalc.feeKes,
        items: cart,
        subtotalKes,
        discountKes: promoEval.valid ? promoEval.discountKes : 0,
        ...(promoEval.valid && appliedPromoCode ? { promoCode: appliedPromoCode } : {}),
        grandTotalKes,
        paymentMethod,
        paymentStatus: paymentMethod === 'mpesa' ? 'awaiting_payment' : 'pending',
        status: paymentMethod === 'mpesa' ? 'awaiting_payment' : 'pending',
        statusHistory: [
          {
            status: paymentMethod === 'mpesa' ? 'awaiting_payment' : 'pending',
            atIso: new Date().toISOString(),
            byName: 'Customer',
            note: 'Order placed via Insight Online storefront',
          },
        ],
        stockDeducted: false,
        stockRestored: false,
        createdAtIso: new Date().toISOString(),
        createdAt: serverTimestamp(),
      };

      const orderRef = await addDoc(scopedCollection(db, 'onlineOrders', bizId), newOrder);

      // Save customer CRM profile best-effort
      const custKey = customerPhone.replace(/\D/g, '').slice(-9);
      if (custKey) {
        setDoc(
          scopedDoc(db, 'onlineCustomers', custKey, bizId),
          {
            name: customerName.trim(),
            phone: customerPhone.trim(),
            town: deliveryTown.trim() || manualArea.trim(),
            savedAddresses: deliveryAddress.trim() ? [deliveryAddress.trim()] : [],
            favouriteProductIds: favs,
            loyaltyPoints: 0,
            totalOrders: pastOrders.length + 1,
            totalSpentKes: grandTotalKes,
            lastOrderAtIso: new Date().toISOString(),
            marketingConsent: aiPrefs.communicationConsent,
            aiPersonalizationConsent: aiPrefs.personalizationEnabled,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        ).catch(() => {});
      }

      const fullOrder: OnlineOrder = { ...newOrder, id: orderRef.id };
      setPastOrders((prev) => [fullOrder, ...prev]);
      setOrderConfirmation(fullOrder);
      setCart([]);
      setCartOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not place order. Please try again.');
    } finally {
      setSubmittingOrder(false);
    }
  };

  const handleSubmitSupport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!slugEntry || !supportForm.name.trim() || !supportForm.message.trim()) return;
    await addDoc(scopedCollection(db, 'onlineSupportTickets', slugEntry.businessId), {
      customerName: supportForm.name.trim(),
      customerPhone: supportForm.phone.trim(),
      subject: supportForm.subject.trim() || 'Storefront Enquiry',
      message: supportForm.message.trim(),
      status: 'open',
      createdAtIso: new Date().toISOString(),
      createdAt: serverTimestamp(),
    });
    setSupportForm({ name: '', phone: '', subject: '', message: '' });
    setSupportOpen(false);
    showToast('Enquiry sent! The branch team will contact you shortly.');
  };

  const handleSubmitReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!slugEntry || !returnTarget || !returnReason.trim()) return;
    await addDoc(scopedCollection(db, 'onlineReturns', slugEntry.businessId), {
      orderId: returnTarget.id,
      orderNumber: returnTarget.orderNumber,
      customerName: returnTarget.customerName,
      customerPhone: returnTarget.customerPhone,
      requestType: 'return',
      reason: returnReason.trim(),
      status: 'pending',
      stockRestored: false,
      createdAtIso: new Date().toISOString(),
      createdAt: serverTimestamp(),
    });
    setReturnTarget(null);
    setReturnReason('');
    showToast('Return request submitted. Staff will verify items before refunding.');
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-600">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Loader2 className="w-5 h-5 animate-spin text-[#1565C0]" />
          Loading online storefront…
        </div>
      </div>
    );
  }

  if (errorMsg || !slugEntry) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-6 bg-slate-50 dark:bg-slate-950 text-center space-y-4">
        <Store className="w-12 h-12 text-slate-400" />
        <h1 className="text-xl font-bold text-[#102A43] dark:text-white">Storefront Unavailable</h1>
        <p className="text-sm text-slate-500 max-w-md">{errorMsg || 'Storefront not found.'}</p>
        {onExitPreview && (
          <button type="button" onClick={onExitPreview} className="px-4 py-2 rounded-lg bg-[#1565C0] text-white text-xs font-bold cursor-pointer">
            Back to Insight POS
          </button>
        )}
      </div>
    );
  }

  const compareItems = listings.filter((l) => compareIds.includes(l.productId));
  const whatsappUrl = config?.whatsappNumber
    ? `https://wa.me/${config.whatsappNumber.replace(/\D/g, '')}`
    : null;

  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-slate-950 text-slate-900 dark:text-slate-100 pb-20">
      {/* Top Preview Return Bar (only when opened inside POS) */}
      {onExitPreview && (
        <div className="bg-[#102A43] text-white px-4 py-2 text-xs flex items-center justify-between">
          <span>Previewing public storefront: <strong>?store={slug}</strong></span>
          <button type="button" onClick={onExitPreview} className="inline-flex items-center gap-1 font-bold hover:underline cursor-pointer">
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Dashboard
          </button>
        </div>
      )}

      {/* Storefront Header */}
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className={`w-9 h-9 rounded-xl bg-gradient-to-br ${theme.heroBgClass} text-white flex items-center justify-center shrink-0`}>
              <Store className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-extrabold truncate">{slugEntry.name}</div>
              <div className="text-[11px] text-slate-500 truncate">{theme.badgeText} · {branches.length} branch(es)</div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setLocationModalOpen(true)}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <MapPin className="w-3.5 h-3.5 text-rose-500" />
              {selectedBranchId === 'all' ? 'All Branches' : branches.find((b) => b.branchId === selectedBranchId)?.name || 'Branch'}
            </button>
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-bold cursor-pointer"
            >
              <ShoppingCart className="w-4 h-4" />
              <span>{totalQty}</span>
              <span className="hidden sm:inline font-mono-num">· KSh {subtotalKes.toLocaleString()}</span>
            </button>
          </div>
        </div>
        <div className="max-w-7xl mx-auto px-4 pb-2 flex items-center gap-2 overflow-x-auto">
          {[
            { id: 'shop', label: 'Shop Catalogue', icon: ShoppingBag },
            { id: 'ai', label: 'AI Shopping', icon: Sparkles },
            { id: 'orders', label: `My Orders (${pastOrders.length})`, icon: Package },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveView(id as 'shop' | 'ai' | 'orders')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer ${
                activeView === id
                  ? 'bg-[#102A43] text-white dark:bg-blue-600'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setSupportOpen(true)}
            className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-[#1565C0] whitespace-nowrap cursor-pointer"
          >
            <MessageCircle className="w-3.5 h-3.5" />
            Support
          </button>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 py-5 space-y-5">
        {/* Category Compliance Banner (e.g. Kenyan PPB notice for pharmacies) */}
        {theme.complianceBanner && (
          <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 p-3.5 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
            <span>{theme.complianceBanner}</span>
          </div>
        )}

        {activeView === 'ai' ? (
          <InsightAiAssistant
            mode="embedded"
            businessId={slugEntry.businessId}
            businessName={slugEntry.name}
            industryId={slugEntry.industryId}
            assistantName={config?.aiAssistantName || 'INSIGHT AI'}
            customKnowledge={config?.aiCustomKnowledge || ''}
            recommendationMode={config?.aiRecommendationMode || 'balanced'}
            reviewLogsEnabled={config?.aiReviewLogsEnabled ?? true}
            escalationMessage={config?.aiEscalationMessage || ''}
            whatsappNumber={config?.whatsappNumber || ''}
            catalog={aiCatalog}
            branches={branches.map((b) => ({ id: b.branchId, name: b.name, address: b.address }))}
            stations={stations}
            promotions={promotions}
            cart={cart}
            customerOrders={pastOrders}
            favouriteProductIds={favs}
            locationLabel={manualArea}
            prefs={aiPrefs}
            onUpdatePrefs={(next) => {
              setAiPrefs(next);
              localStorage.setItem(`insight_ai_prefs_${slug}`, JSON.stringify(next));
            }}
            onDeletePrefs={() => {
              const reset = DEFAULT_PREFS(slug);
              setAiPrefs(reset);
              localStorage.removeItem(`insight_ai_prefs_${slug}`);
              showToast('Your AI preferences were deleted.');
            }}
            onSelectProduct={(pid) => {
              const found = listings.find((l) => l.productId === pid);
              if (found) setDetailItem(found);
            }}
            onConfirmCartAction={handleConfirmCartAction}
            externalPrompt={externalAiPrompt}
            onClearExternalPrompt={() => setExternalAiPrompt(null)}
          />
        ) : activeView === 'orders' ? (
          <div className="space-y-4">
            <h2 className="text-lg font-bold">My Recent Orders</h2>
            {pastOrders.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 text-center text-sm text-slate-500">
                You have not placed any orders from this device yet.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {pastOrders.map((ord) => (
                  <div key={ord.id} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
                    <div className="flex justify-between items-start gap-2">
                      <div>
                        <div className="font-mono-num font-extrabold text-sm">{ord.orderNumber}</div>
                        <div className="text-slate-500">{ord.createdAtIso.slice(0, 16).replace('T', ' ')} · {ord.branchName}</div>
                      </div>
                      <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-800 font-bold uppercase text-[10px]">
                        {ord.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    {ord.collectionCode && (
                      <div className="p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200">
                        Pickup Collection Code: <strong className="font-mono-num text-sm tracking-widest ml-1">{ord.collectionCode}</strong>
                      </div>
                    )}
                    <div className="space-y-1">
                      {ord.items.map((it, i) => (
                        <div key={i} className="flex justify-between">
                          <span>{it.qty}x {it.name}</span>
                          <span className="font-mono-num">KSh {it.lineTotalKes.toLocaleString()}</span>
                        </div>
                      ))}
                    </div>
                    <div className="flex justify-between font-bold border-t border-slate-100 dark:border-slate-800 pt-2">
                      <span>Total</span>
                      <span className="font-mono-num">KSh {ord.grandTotalKes.toLocaleString()}</span>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => handleConfirmCartAction({ type: 'reorder_previous', productName: 'Previous Order', summary: 'Reorder', requiresConfirmation: true })}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#1565C0] text-white font-bold cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Reorder (Live Prices)
                      </button>
                      <button
                        type="button"
                        onClick={() => setReturnTarget(ord)}
                        className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 font-semibold cursor-pointer"
                      >
                        Request Return
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Hero Banner */}
            <div className={`rounded-2xl bg-gradient-to-r ${theme.heroBgClass} text-white p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4`}>
              <div className="space-y-2 max-w-xl">
                <span className="inline-block px-2.5 py-0.5 rounded bg-white/15 text-[11px] font-bold uppercase tracking-wider">
                  {theme.badgeText}
                </span>
                <h1 className="text-2xl sm:text-3xl font-display font-extrabold">
                  {config?.bannerTitle || `Shop ${slugEntry.name}`}
                </h1>
                <p className="text-sm text-white/85">
                  {config?.tagline || theme.defaultTagline}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveView('ai')}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-white text-slate-900 font-bold text-xs shadow-lg hover:bg-blue-50 cursor-pointer shrink-0 w-fit"
              >
                <Sparkles className="w-4 h-4 text-teal-600" />
                Ask {config?.aiAssistantName || 'INSIGHT AI'}
              </button>
            </div>

            {/* Search & Category Filters */}
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search products or ask e.g. 'cement under 800'…"
                  className="w-full pl-9 pr-28 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (search.trim()) {
                      setExternalAiPrompt(search.trim());
                      setAiOpenSignal((n) => n + 1);
                    } else {
                      setAiOpenSignal((n) => n + 1);
                    }
                  }}
                  className="absolute right-1.5 top-1.5 px-2.5 py-1.5 rounded-lg bg-teal-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Bot className="w-3.5 h-3.5" />
                  Ask AI
                </button>
              </div>
              <button
                type="button"
                onClick={() => setLocationModalOpen(true)}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs font-semibold cursor-pointer"
              >
                <Navigation className="w-3.5 h-3.5 text-[#1565C0]" />
                Choose Branch / Pickup
              </button>
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer ${
                    selectedCategory === cat
                      ? 'bg-[#102A43] text-white dark:bg-blue-600'
                      : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            {/* Compare Strip */}
            {compareItems.length >= 2 && (
              <div className="bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded-2xl p-4 space-y-2 overflow-x-auto">
                <div className="flex items-center justify-between text-xs font-bold">
                  <span className="flex items-center gap-1.5"><Scale className="w-4 h-4 text-blue-600" /> Comparing {compareItems.length} Products</span>
                  <button type="button" onClick={() => setCompareIds([])} className="text-slate-500 hover:underline cursor-pointer">Clear</button>
                </div>
                <table className="w-full text-xs text-left">
                  <thead>
                    <tr className="text-slate-500 border-b border-slate-100 dark:border-slate-800">
                      <th className="py-1.5 pr-3">Product</th>
                      <th className="py-1.5 pr-3">Price</th>
                      <th className="py-1.5 pr-3">Stock</th>
                      <th className="py-1.5">Category</th>
                    </tr>
                  </thead>
                  <tbody>
                    {compareItems.map((it) => (
                      <tr key={it.productId} className="border-b border-slate-100 dark:border-slate-800/60">
                        <td className="py-1.5 pr-3 font-semibold">{it.name}</td>
                        <td className="py-1.5 pr-3 font-mono-num font-bold">KSh {(it.promoPrice && it.promoPrice < it.priceKes ? it.promoPrice : it.priceKes).toLocaleString()}</td>
                        <td className="py-1.5 pr-3 font-mono-num">{getStockForSelectedBranch(it)}</td>
                        <td className="py-1.5">{it.category}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Product Grid */}
            {visibleListings.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-10 text-center text-sm text-slate-500">
                No matching published products found. Try asking INSIGHT AI!
              </div>
            ) : (
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
                {visibleListings.map((item) => {
                  const avail = getStockForSelectedBranch(item);
                  const promo = Number(item.promoPrice || 0);
                  const hasPromo = promo > 0 && promo < item.priceKes;
                  const price = hasPromo ? promo : item.priceKes;
                  const isFav = favs.includes(item.productId);
                  const isCmp = compareIds.includes(item.productId);

                  return (
                    <div
                      key={item.productId}
                      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden flex flex-col hover:border-blue-400 transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => setDetailItem(item)}
                        className="relative aspect-square bg-slate-100 dark:bg-slate-800 flex items-center justify-center overflow-hidden cursor-pointer"
                      >
                        {item.imageUrl ? (
                          <img src={item.imageUrl} alt={item.name} className="w-full h-full object-cover" />
                        ) : (
                          <Package className="w-10 h-10 text-slate-300" />
                        )}
                        {hasPromo && (
                          <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold">
                            {item.promoLabel || 'SALE'}
                          </span>
                        )}
                        {item.isRxRestricted && (
                          <span className="absolute top-2 right-2 px-2 py-0.5 rounded bg-amber-500 text-white text-[10px] font-bold">
                            Rx Only
                          </span>
                        )}
                      </button>

                      <div className="p-3 flex flex-col flex-1 gap-1.5">
                        <div className="text-[10px] text-slate-500 uppercase font-semibold truncate">{item.category}</div>
                        <button
                          type="button"
                          onClick={() => setDetailItem(item)}
                          className="text-xs font-bold text-left line-clamp-2 hover:text-[#1565C0] cursor-pointer"
                        >
                          {item.name}
                        </button>
                        <div className="flex items-baseline gap-1.5 mt-auto pt-1">
                          <span className="text-sm font-mono-num font-extrabold text-[#102A43] dark:text-white">
                            KSh {price.toLocaleString()}
                          </span>
                          {hasPromo && (
                            <span className="text-[11px] font-mono-num line-through text-slate-400">
                              KSh {item.priceKes.toLocaleString()}
                            </span>
                          )}
                        </div>
                        <div className={`text-[10px] font-semibold ${avail > 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                          {avail > 0 ? `${avail} in stock` : 'Out of stock'}
                        </div>
                        <div className="flex items-center gap-1.5 pt-1">
                          <button
                            type="button"
                            disabled={avail <= 0 || Boolean(item.isRxRestricted)}
                            onClick={() => addToCart(item, 1)}
                            className="flex-1 py-2 rounded-lg bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-45 text-white text-[11px] font-bold cursor-pointer"
                          >
                            {item.isRxRestricted ? 'Rx Required' : avail > 0 ? 'Add to Cart' : 'Out of Stock'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setFavs((prev) =>
                                prev.includes(item.productId) ? prev.filter((id) => id !== item.productId) : [...prev, item.productId]
                              )
                            }
                            className={`p-2 rounded-lg border cursor-pointer ${isFav ? 'border-rose-300 text-rose-500 bg-rose-50' : 'border-slate-200 dark:border-slate-700 text-slate-400'}`}
                            title="Save favourite"
                          >
                            <Heart className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setCompareIds((prev) =>
                                prev.includes(item.productId) ? prev.filter((id) => id !== item.productId) : [...prev.slice(-2), item.productId]
                              )
                            }
                            className={`p-2 rounded-lg border cursor-pointer ${isCmp ? 'border-blue-400 text-blue-600 bg-blue-50' : 'border-slate-200 dark:border-slate-700 text-slate-400'}`}
                            title="Compare product"
                          >
                            <Scale className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </main>

      {/* Product Detail Modal */}
      {detailItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl max-h-[90vh] flex flex-col">
            <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-bold truncate">{detailItem.name}</h3>
              <button type="button" onClick={() => setDetailItem(null)} className="p-1 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              {detailItem.imageUrl && (
                <img src={detailItem.imageUrl} alt={detailItem.name} className="w-full h-48 object-cover rounded-xl bg-slate-100" />
              )}
              <div className="flex items-center justify-between">
                <div className="text-xl font-mono-num font-extrabold">
                  KSh {(detailItem.promoPrice && detailItem.promoPrice < detailItem.priceKes ? detailItem.promoPrice : detailItem.priceKes).toLocaleString()}
                </div>
                <span className="text-slate-500">{detailItem.category}</span>
              </div>
              {detailItem.description && <p className="text-slate-600 dark:text-slate-300 leading-relaxed">{detailItem.description}</p>}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
                <div className="font-bold">Live Stock by Branch (never combined)</div>
                {branches.map((br) => {
                  const qty = Math.max(0, Number(detailItem.branchStock?.[br.branchId] || 0));
                  return (
                    <div key={br.branchId} className="flex justify-between">
                      <span>{br.name}</span>
                      <span className={`font-mono-num font-bold ${qty > 0 ? 'text-emerald-600' : 'text-red-500'}`}>{qty} in stock</span>
                    </div>
                  );
                })}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={getStockForSelectedBranch(detailItem) <= 0 || Boolean(detailItem.isRxRestricted)}
                  onClick={() => {
                    addToCart(detailItem, 1);
                    setDetailItem(null);
                  }}
                  className="flex-1 py-2.5 rounded-xl bg-[#1565C0] disabled:opacity-45 text-white font-bold cursor-pointer"
                >
                  {detailItem.isRxRestricted ? 'Requires Pharmacist Verification' : 'Add to Cart'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const name = detailItem.name;
                    setDetailItem(null);
                    setExternalAiPrompt(`Tell me more about ${name} and suggest compatible items.`);
                    setAiOpenSignal((n) => n + 1);
                  }}
                  className="px-4 py-2.5 rounded-xl bg-teal-700 text-white font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Ask AI
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Intelligent Branch Selection Modal */}
      {locationModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl">
            <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-bold">Select Fulfilment Branch</h3>
              <button type="button" onClick={() => setLocationModalOpen(false)} className="p-1 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-5 space-y-3 text-xs max-h-[75vh] overflow-y-auto">
              <div className="flex gap-2">
                <input
                  value={manualArea}
                  onChange={(e) => setManualArea(e.target.value)}
                  placeholder="Enter your town or estate (e.g. Westlands, Ruiru)…"
                  className="flex-1 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                />
                <button
                  type="button"
                  onClick={handleLocateGps}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-[#1565C0] text-white font-bold cursor-pointer whitespace-nowrap"
                >
                  <Navigation className="w-3.5 h-3.5" />
                  Use GPS
                </button>
              </div>
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedBranchId('all');
                    setLocationModalOpen(false);
                  }}
                  className={`w-full p-3 rounded-xl border text-left cursor-pointer ${selectedBranchId === 'all' ? 'border-blue-600 bg-blue-50/50 dark:bg-blue-950/30' : 'border-slate-200 dark:border-slate-700'}`}
                >
                  <div className="font-bold">Auto-pick best branch (Recommended)</div>
                  <div className="text-[11px] text-slate-500">Chooses the closest branch that can fulfil your full order.</div>
                </button>
                {branchRecs.map((rec) => (
                  <button
                    key={rec.branch.branchId}
                    type="button"
                    onClick={() => {
                      setSelectedBranchId(rec.branch.branchId);
                      setLocationModalOpen(false);
                    }}
                    className={`w-full p-3 rounded-xl border text-left cursor-pointer ${selectedBranchId === rec.branch.branchId ? 'border-blue-600 bg-blue-50/50 dark:bg-blue-950/30' : 'border-slate-200 dark:border-slate-700'}`}
                  >
                    <div className="flex justify-between gap-2">
                      <span className="font-bold">{rec.branch.name}</span>
                      {rec.distanceKm !== null && <span className="font-mono-num text-blue-600">{rec.distanceKm} km away</span>}
                    </div>
                    <div className="text-[11px] text-slate-500">{rec.branch.address || ''}</div>
                    <div className={`text-[10px] font-bold mt-1 ${rec.canFulfilAll ? 'text-emerald-600' : 'text-amber-600'}`}>
                      {rec.canFulfilAll ? 'Can fulfil full order' : `Missing: ${rec.missing.map((m) => m.name).join(', ')}`}
                    </div>
                  </button>
                ))}
              </div>
              {config?.allowOrderSplit && (
                <label className="flex items-center gap-2 pt-2 cursor-pointer">
                  <input type="checkbox" checked={allowSplitChoice} onChange={(e) => setAllowSplitChoice(e.target.checked)} />
                  Allow splitting my order across branches if one branch is short (never silent).
                </label>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Shopping Cart Drawer */}
      {cartOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex justify-end">
          <div className="bg-white dark:bg-slate-900 w-full max-w-md h-full flex flex-col shadow-2xl">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-bold flex items-center gap-2">
                <ShoppingCart className="w-4 h-4 text-[#1565C0]" />
                Your Cart ({totalQty} items)
              </h3>
              <button type="button" onClick={() => setCartOpen(false)} className="p-1 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
              {cart.length === 0 ? (
                <div className="text-center text-slate-500 py-10">Your cart is empty.</div>
              ) : (
                <>
                  <div className="space-y-2">
                    {cart.map((item) => (
                      <div key={item.productId} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="font-bold truncate">{item.name}</div>
                          <div className="text-[11px] font-mono-num text-slate-500">KSh {item.unitPriceKes.toLocaleString()} each</div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setCart((prev) =>
                                prev
                                  .map((i) =>
                                    i.productId === item.productId
                                      ? { ...i, qty: i.qty - 1, lineTotalKes: (i.qty - 1) * i.unitPriceKes }
                                      : i
                                  )
                                  .filter((i) => i.qty > 0)
                              )
                            }
                            className="w-6 h-6 rounded border font-bold cursor-pointer"
                          >
                            -
                          </button>
                          <span className="font-mono-num font-bold w-6 text-center">{item.qty}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setCart((prev) =>
                                prev.map((i) =>
                                  i.productId === item.productId
                                    ? { ...i, qty: i.qty + 1, lineTotalKes: (i.qty + 1) * i.unitPriceKes }
                                    : i
                                )
                              )
                            }
                            className="w-6 h-6 rounded border font-bold cursor-pointer"
                          >
                            +
                          </button>
                          <button
                            type="button"
                            onClick={() => setCart((prev) => prev.filter((i) => i.productId !== item.productId))}
                            className="p-1 text-red-500 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Promo Code */}
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <Tag className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                      <input
                        placeholder="Promo code"
                        value={promoCodeInput}
                        onChange={(e) => setPromoCodeInput(e.target.value.toUpperCase())}
                        className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 uppercase font-mono-num"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setAppliedPromoCode(promoCodeInput.trim().toUpperCase())}
                      className="px-3 py-2 rounded-lg bg-slate-900 dark:bg-slate-700 text-white font-bold cursor-pointer"
                    >
                      Apply
                    </button>
                  </div>
                  {appliedPromoCode && (
                    <div className={`text-[11px] font-semibold ${promoEval.valid ? 'text-emerald-600' : 'text-red-500'}`}>
                      {promoEval.message}
                    </div>
                  )}

                  {/* Fulfilment Switch */}
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setFulfilmentMethod('pickup');
                        setPaymentMethod('cash_on_pickup');
                      }}
                      className={`p-2.5 rounded-xl border font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer ${fulfilmentMethod === 'pickup' ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/40 text-blue-700' : 'border-slate-200 dark:border-slate-700'}`}
                    >
                      <Store className="w-3.5 h-3.5" />
                      Pickup
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setFulfilmentMethod('delivery');
                        setPaymentMethod('cash_on_delivery');
                      }}
                      className={`p-2.5 rounded-xl border font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer ${fulfilmentMethod === 'delivery' ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/40 text-blue-700' : 'border-slate-200 dark:border-slate-700'}`}
                    >
                      <Truck className="w-3.5 h-3.5" />
                      Delivery
                    </button>
                  </div>

                  {fulfilmentMethod === 'pickup' ? (
                    <select
                      value={selectedStationId}
                      onChange={(e) => setSelectedStationId(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                    >
                      <option value="">Collect from recommended branch</option>
                      {stations.map((s) => (
                        <option key={s.id} value={s.id}>{s.name} — {s.town}</option>
                      ))}
                    </select>
                  ) : (
                    <div className="space-y-2">
                      {zones.length > 0 && (
                        <select
                          value={selectedZoneId}
                          onChange={(e) => setSelectedZoneId(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                        >
                          <option value="">Select delivery zone…</option>
                          {zones.map((z) => (
                            <option key={z.id} value={z.id}>{z.name} (KSh {z.chargeKes.toLocaleString()} · {z.etaLabel})</option>
                          ))}
                        </select>
                      )}
                      <input placeholder="Town / Area" value={deliveryTown} onChange={(e) => setDeliveryTown(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
                      <input placeholder="Delivery Address / Building *" value={deliveryAddress} onChange={(e) => setDeliveryAddress(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
                    </div>
                  )}

                  {/* Customer Checkout Form */}
                  <form id="online-checkout-form" onSubmit={handlePlaceOrder} className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <div className="font-bold">Contact &amp; Payment</div>
                    <input required placeholder="Full Name *" value={customerName} onChange={(e) => setCustomerName(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
                    <input required placeholder="Phone Number (e.g. 0712345678) *" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono-num" />
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value as OnlinePaymentMethod)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                    >
                      <option value="mpesa">M-Pesa (Pay &amp; Verify)</option>
                      {fulfilmentMethod === 'pickup' ? (
                        <option value="cash_on_pickup">Cash on Pickup</option>
                      ) : (
                        <option value="cash_on_delivery">Cash on Delivery</option>
                      )}
                    </select>
                  </form>
                </>
              )}
            </div>
            {cart.length > 0 && (
              <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs bg-slate-50 dark:bg-slate-950">
                <div className="flex justify-between"><span>Subtotal</span><span className="font-mono-num">KSh {subtotalKes.toLocaleString()}</span></div>
                {promoEval.valid && <div className="flex justify-between text-emerald-600"><span>Discount</span><span className="font-mono-num">-KSh {promoEval.discountKes.toLocaleString()}</span></div>}
                {fulfilmentMethod === 'delivery' && <div className="flex justify-between"><span>Delivery Fee</span><span className="font-mono-num">KSh {deliveryCalc.feeKes.toLocaleString()}</span></div>}
                <div className="flex justify-between text-sm font-extrabold pt-1 border-t border-slate-200 dark:border-slate-800">
                  <span>Total</span>
                  <span className="font-mono-num">KSh {grandTotalKes.toLocaleString()}</span>
                </div>
                <button
                  type="submit"
                  form="online-checkout-form"
                  disabled={submittingOrder}
                  className="w-full py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-bold cursor-pointer"
                >
                  {submittingOrder ? 'Placing Order…' : `Place Order · KSh ${grandTotalKes.toLocaleString()}`}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Order Confirmation Modal */}
      {orderConfirmation && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full p-6 text-center space-y-4 shadow-2xl">
            <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto" />
            <h3 className="text-lg font-extrabold">Order Received!</h3>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Order <strong className="font-mono-num">{orderConfirmation.orderNumber}</strong> has been sent to <strong>{orderConfirmation.branchName}</strong>.
            </p>
            {orderConfirmation.collectionCode && (
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs">
                Show this code at pickup:
                <div className="text-2xl font-mono-num font-black tracking-[0.2em] text-emerald-800 dark:text-emerald-300 mt-1">
                  {orderConfirmation.collectionCode}
                </div>
              </div>
            )}
            <div className="text-sm font-mono-num font-bold">Total: KSh {orderConfirmation.grandTotalKes.toLocaleString()}</div>
            <button
              type="button"
              onClick={() => setOrderConfirmation(null)}
              className="w-full py-2.5 rounded-xl bg-[#1565C0] text-white text-xs font-bold cursor-pointer"
            >
              Continue Shopping
            </button>
          </div>
        </div>
      )}

      {/* Support Modal */}
      {supportOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleSubmitSupport} className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full p-5 space-y-3 text-xs shadow-2xl">
            <div className="flex justify-between items-center">
              <h3 className="text-sm font-bold">Customer Support</h3>
              <button type="button" onClick={() => setSupportOpen(false)} className="p-1 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            {whatsappUrl && (
              <a href={whatsappUrl} target="_blank" rel="noopener noreferrer" className="w-full py-2 rounded-lg bg-emerald-600 text-white font-bold flex items-center justify-center gap-1.5">
                <MessageCircle className="w-4 h-4" />
                Chat on WhatsApp
              </a>
            )}
            <input required placeholder="Your name" value={supportForm.name} onChange={(e) => setSupportForm((f) => ({ ...f, name: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
            <input placeholder="Phone number" value={supportForm.phone} onChange={(e) => setSupportForm((f) => ({ ...f, phone: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono-num" />
            <input placeholder="Subject" value={supportForm.subject} onChange={(e) => setSupportForm((f) => ({ ...f, subject: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
            <textarea required rows={3} placeholder="How can we help?" value={supportForm.message} onChange={(e) => setSupportForm((f) => ({ ...f, message: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
            <button type="submit" className="w-full py-2.5 rounded-lg bg-[#1565C0] text-white font-bold cursor-pointer">Send Enquiry</button>
          </form>
        </div>
      )}

      {/* Return Modal */}
      {returnTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form onSubmit={handleSubmitReturn} className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full p-5 space-y-3 text-xs shadow-2xl">
            <div className="flex justify-between items-center">
              <h3 className="text-sm font-bold">Request Return · {returnTarget.orderNumber}</h3>
              <button type="button" onClick={() => setReturnTarget(null)} className="p-1 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <textarea required rows={3} placeholder="Tell us why you want to return this order…" value={returnReason} onChange={(e) => setReturnReason(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" />
            <button type="submit" className="w-full py-2.5 rounded-lg bg-[#1565C0] text-white font-bold cursor-pointer">Submit Return Request</button>
          </form>
        </div>
      )}

      {/* Floating INSIGHT AI Button & Assistant (visible on Shop & Orders tabs) */}
      {activeView !== 'ai' && config?.aiEnabled !== false && (
        <InsightAiAssistant
          mode="floating"
          businessId={slugEntry.businessId}
          businessName={slugEntry.name}
          industryId={slugEntry.industryId}
          assistantName={config?.aiAssistantName || 'INSIGHT AI'}
          customKnowledge={config?.aiCustomKnowledge || ''}
          recommendationMode={config?.aiRecommendationMode || 'balanced'}
          reviewLogsEnabled={config?.aiReviewLogsEnabled ?? true}
          escalationMessage={config?.aiEscalationMessage || ''}
          whatsappNumber={config?.whatsappNumber || ''}
          catalog={aiCatalog}
          branches={branches.map((b) => ({ id: b.branchId, name: b.name, address: b.address }))}
          stations={stations}
          promotions={promotions}
          cart={cart}
          customerOrders={pastOrders}
          favouriteProductIds={favs}
          locationLabel={manualArea}
          prefs={aiPrefs}
          onUpdatePrefs={(next) => {
            setAiPrefs(next);
            localStorage.setItem(`insight_ai_prefs_${slug}`, JSON.stringify(next));
          }}
          onDeletePrefs={() => {
            const reset = DEFAULT_PREFS(slug);
            setAiPrefs(reset);
            localStorage.removeItem(`insight_ai_prefs_${slug}`);
            showToast('Your AI preferences were deleted.');
          }}
          onSelectProduct={(pid) => {
            const found = listings.find((l) => l.productId === pid);
            if (found) setDetailItem(found);
          }}
          onConfirmCartAction={handleConfirmCartAction}
          externalPrompt={externalAiPrompt}
          onClearExternalPrompt={() => setExternalAiPrompt(null)}
          openSignal={aiOpenSignal}
        />
      )}

      {/* Toast */}
      {toastMsg && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl bg-[#102A43] text-white text-xs font-semibold shadow-xl">
          {toastMsg}
        </div>
      )}
    </div>
  );
};
