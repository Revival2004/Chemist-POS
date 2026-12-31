import * as XLSX from 'xlsx';
import { daysUntilExpiry, downloadExcelCsv, parseTimestamp } from './clinical';
import type { IndustryId } from './industryRegistry';
import { roundQty } from './quantity';
import { isLifetimeExpiry, isLifetimeOwnerEmail } from './subscriptionPolicy';
import type { Branch, InventoryBatch, Product, Sale } from '../types/pharmacy';
import type {
  DeliveryZone,
  OnlineBranchProfile,
  OnlineOrder,
  OnlineProductListing,
  OnlinePromotion,
  OnlineStorefrontConfig,
  OnlineSubscription,
  PickupStation,
} from '../types/insightOnline';

export const INSIGHT_ONLINE_MONTHLY_PRICE_KES = 3000;
export const INSIGHT_ONLINE_CYCLE_DAYS = 30;

export function slugifyStoreName(name: string): string {
  const cleaned = String(name || 'store')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return cleaned || 'insight-store';
}

export function buildStorefrontUrl(slug: string): string {
  const safeSlug = encodeURIComponent(slugifyStoreName(slug));
  if (typeof window === 'undefined') return `https://insightonline.com/store/${safeSlug}`;
  return `${window.location.origin}/?store=${safeSlug}`;
}

export function generateOrderNumber(): string {
  const d = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `INO-${d}-${rand}`;
}

export function generateCollectionCode(): string {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export function isOnlineLifetimeSubscription(
  sub?: OnlineSubscription | null,
  ownerEmail?: string | null
): boolean {
  if (isLifetimeOwnerEmail(ownerEmail)) return true;
  if (!sub || sub.status === 'suspended') return false;
  return Boolean(sub.status === 'active' && isLifetimeExpiry(sub.expiryDate));
}

export function isOnlineSubscriptionActive(
  sub?: OnlineSubscription | null,
  ownerEmail?: string | null
): boolean {
  if (isLifetimeOwnerEmail(ownerEmail)) return true;
  if (!sub) return false;
  if (sub.status !== 'active') return false;
  if (!sub.expiryDate) return false;
  if (isLifetimeExpiry(sub.expiryDate)) return true;
  const expMs = Date.parse(`${sub.expiryDate}T23:59:59.999Z`);
  if (!Number.isFinite(expMs)) return false;
  return Date.now() <= expMs;
}

export function getOnlineSubscriptionDaysLeft(
  sub?: OnlineSubscription | null,
  ownerEmail?: string | null
): number | null {
  if (isOnlineLifetimeSubscription(sub, ownerEmail)) return null;
  if (!sub?.expiryDate) return null;
  const expMs = Date.parse(`${sub.expiryDate}T23:59:59.999Z`);
  if (!Number.isFinite(expMs)) return null;
  return Math.ceil((expMs - Date.now()) / (24 * 60 * 60 * 1000));
}

export function buildDefaultStorefrontConfig(params: {
  businessId: string;
  businessName: string;
  industryId: IndustryId;
  phone?: string;
  email?: string;
}): OnlineStorefrontConfig {
  const theme = getCategoryStorefrontTheme(params.industryId);
  return {
    businessId: params.businessId,
    slug: slugifyStoreName(params.businessName),
    published: true,
    tagline: theme.defaultTagline,
    description: `Shop genuine products from ${params.businessName} online with live branch stock, fast delivery, and convenient pickup stations.`,
    bannerTitle: `Shop ${params.businessName} Online`,
    bannerSubtitle: theme.defaultTagline,
    primaryHex: theme.primaryHex,
    accentHex: theme.accentHex,
    layoutMode: 'grid',
    policies:
      params.industryId === 'pharmacy'
        ? 'Prescription-only medicines require a valid prescription verified by a licensed pharmacist before release. Returns accepted on sealed, undamaged items per PPB guidelines.'
        : 'Returns accepted within 7 days for unused items with original receipt. Collection orders require your 6-character collection code.',
    openingHours: 'Mon–Sat: 8:00 AM – 8:00 PM · Sun: 9:00 AM – 6:00 PM',
    whatsappNumber: params.phone || '',
    supportEmail: params.email || '',
    allowGuestCheckout: true,
    allowOrderSplit: false,
    loyaltyEnabled: true,
    loyaltyPointsPer100Kes: 1,
    loyaltyRedeemKesPerPoint: 1,
    aiEnabled: true,
    aiAssistantName: 'INSIGHT AI',
    aiRecommendationMode: 'balanced',
    aiCustomKnowledge: '',
    aiEscalationMessage:
      'For urgent assistance, please tap WhatsApp Support or contact our branch directly.',
    aiReviewLogsEnabled: true,
  };
}

export interface CategoryStorefrontTheme {
  id: IndustryId;
  label: string;
  primaryHex: string;
  accentHex: string;
  heroBgClass: string;
  badgeText: string;
  defaultTagline: string;
  complianceBanner?: string;
  quickCategories: string[];
  crossSellRules: Array<{ match: RegExp; suggest: RegExp; label: string }>;
}

export function getCategoryStorefrontTheme(industryId?: IndustryId | string | null): CategoryStorefrontTheme {
  switch (industryId) {
    case 'hardware':
      return {
        id: 'hardware',
        label: 'Hardware & Building Supplies',
        primaryHex: '#B45309',
        accentHex: '#0F172A',
        heroBgClass: 'from-amber-800 via-amber-900 to-slate-900',
        badgeText: 'Hardware Store',
        defaultTagline: 'Building materials, roofing, plumbing, electrical & tools — live branch stock.',
        quickCategories: ['Cement', 'Roofing', 'Plumbing', 'Electrical', 'Paint', 'Tools'],
        crossSellRules: [
          { match: /cement|simiti|saruji/i, suggest: /wire|sand|ballast|nails|wheelbarrow|trowel/i, label: 'Essential masonry companion' },
          { match: /roof|mabati|sheet/i, suggest: /nail|ridge|washer|timber|gutter/i, label: 'Roofing accessory' },
          { match: /paint|rangi/i, suggest: /brush|roller|thinner|primer|tape/i, label: 'Painting tool' },
        ],
      };
    case 'pharmacy':
      return {
        id: 'pharmacy',
        label: 'Pharmacy & Wellness',
        primaryHex: '#1565C0',
        accentHex: '#0D9488',
        heroBgClass: 'from-blue-800 via-sky-900 to-teal-900',
        badgeText: 'Licensed Pharmacy',
        defaultTagline: 'Trusted wellness essentials, personal care & regulated pharmacy fulfilment.',
        complianceBanner:
          'Kenyan Pharmacy & Poisons Board (PPB) notice: Prescription-only (Rx) medicines require pharmacist verification and cannot be self-ordered without a valid prescription.',
        quickCategories: ['OTC', 'Personal Care', 'Vitamins', 'Baby Care', 'Medical Supplies', 'First Aid'],
        crossSellRules: [
          { match: /vitamin|immunity/i, suggest: /zinc|omega|multivitamin|sanitizer/i, label: 'Wellness companion' },
          { match: /bandage|wound|cut/i, suggest: /antiseptic|plaster|gauze|cotton/i, label: 'First-aid kit essential' },
        ],
      };
    case 'beauty':
      return {
        id: 'beauty',
        label: 'Beauty & Cosmetics',
        primaryHex: '#BE185D',
        accentHex: '#6D28D9',
        heroBgClass: 'from-pink-700 via-rose-800 to-purple-900',
        badgeText: 'Beauty Boutique',
        defaultTagline: 'Authentic skincare, haircare, fragrances & cosmetics curated across shades & sizes.',
        quickCategories: ['Skincare', 'Haircare', 'Makeup', 'Fragrance', 'Body Care', 'Accessories'],
        crossSellRules: [
          { match: /shampoo/i, suggest: /conditioner|mask|serum|oil/i, label: 'Complete haircare routine' },
          { match: /cleanser|wash/i, suggest: /toner|serum|moisturiz|sunscreen/i, label: 'Skincare pairing' },
        ],
      };
    case 'mart':
      return {
        id: 'mart',
        label: 'Supermarket & Mart',
        primaryHex: '#15803D',
        accentHex: '#0F172A',
        heroBgClass: 'from-emerald-800 via-green-900 to-slate-900',
        badgeText: 'Fresh Mart',
        defaultTagline: 'Daily groceries, household essentials, beverages & pantry favorites delivered fast.',
        quickCategories: ['Groceries', 'Cooking Oil', 'Beverages', 'Household', 'Snacks', 'Dairy'],
        crossSellRules: [
          { match: /bread|mkate/i, suggest: /butter|margarine|jam|milk|tea|egg/i, label: 'Breakfast pairing' },
          { match: /rice|mchele|unga/i, suggest: /oil|mafuta|salt|spice|beans|sugar/i, label: 'Cooking staple' },
        ],
      };
    case 'fashion':
      return {
        id: 'fashion',
        label: 'Boutique & Fashion',
        primaryHex: '#7E22CE',
        accentHex: '#1E293B',
        heroBgClass: 'from-purple-800 via-violet-900 to-slate-900',
        badgeText: 'Boutique',
        defaultTagline: 'Curated apparel, footwear & accessories in your size and style.',
        quickCategories: ['Tops', 'Dresses', 'Trousers', 'Footwear', 'Accessories', 'Bags'],
        crossSellRules: [],
      };
    case 'dining':
      return {
        id: 'dining',
        label: 'Restaurant & Dining',
        primaryHex: '#C2410C',
        accentHex: '#7C2D12',
        heroBgClass: 'from-orange-700 via-amber-900 to-stone-900',
        badgeText: 'Order Online',
        defaultTagline: 'Fresh meals, drinks & combos ready for quick pickup or doorstep delivery.',
        quickCategories: ['Meals', 'Drinks', 'Desserts', 'Combos', 'Snacks'],
        crossSellRules: [
          { match: /meal|burger|chicken|pizza|nyama/i, suggest: /drink|soda|juice|water|fries/i, label: 'Drink pairing' },
        ],
      };
    default:
      return {
        id: 'other',
        label: 'General Retail',
        primaryHex: '#1565C0',
        accentHex: '#102A43',
        heroBgClass: 'from-blue-800 via-slate-800 to-slate-900',
        badgeText: 'Online Store',
        defaultTagline: 'Quality everyday essentials with live multi-branch stock & convenient fulfilment.',
        quickCategories: ['Featured', 'New Arrivals', 'Essentials', 'Deals'],
        crossSellRules: [],
      };
  }
}

/**
 * Great-circle Haversine distance in kilometers.
 */
export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
}

/**
 * Strictly computes available sellable stock for ONE product at ONE specific branch.
 * Never combines stock across branches.
 */
export function getBranchStockForProduct(
  productId: string,
  branchId: string,
  batches: InventoryBatch[]
): number {
  let sum = 0;
  for (const b of batches) {
    if (b.productId !== productId) continue;
    if (b.status !== 'active') continue;
    if (Number(b.qtyRemaining || 0) <= 0) continue;
    if (b.expiryDate && daysUntilExpiry(b.expiryDate) <= 0) continue;
    const bBranch = b.branchId || 'main';
    if (bBranch !== branchId) continue;
    sum += Number(b.qtyRemaining || 0);
  }
  return roundQty(sum);
}

export function getTotalAvailableStock(
  productId: string,
  batches: InventoryBatch[]
): number {
  let sum = 0;
  for (const b of batches) {
    if (b.productId !== productId) continue;
    if (b.status !== 'active') continue;
    if (Number(b.qtyRemaining || 0) <= 0) continue;
    if (b.expiryDate && daysUntilExpiry(b.expiryDate) <= 0) continue;
    sum += Number(b.qtyRemaining || 0);
  }
  return roundQty(sum);
}

export function getBranchStockBreakdown(
  productId: string,
  branches: Branch[],
  batches: InventoryBatch[]
): Array<{ branchId: string; branchName: string; qty: number }> {
  return branches
    .filter((br) => br.active !== false)
    .map((br) => ({
      branchId: br.id,
      branchName: br.name,
      qty: getBranchStockForProduct(productId, br.id, batches),
    }));
}

export interface BranchFulfilmentOption {
  branch: Branch;
  profile?: OnlineBranchProfile;
  distanceKm: number | null;
  canFulfilAll: boolean;
  missingItems: Array<{ productId: string; needed: number; available: number }>;
  availableItemCount: number;
  totalRequestedCount: number;
}

export function recommendFulfilmentBranches(params: {
  branches: Branch[];
  branchProfiles?: Record<string, OnlineBranchProfile>;
  batches: InventoryBatch[];
  requestedItems: Array<{ productId: string; qty: number }>;
  customerLat?: number | null;
  customerLng?: number | null;
  manualAreaQuery?: string;
  fulfilmentMethod?: 'pickup' | 'delivery';
}): {
  recommended: BranchFulfilmentOption | null;
  options: BranchFulfilmentOption[];
  canSplitFulfil: boolean;
} {
  const activeBranches = params.branches.filter((b) => {
    if (b.active === false) return false;
    const p = params.branchProfiles?.[b.id];
    if (p && p.onlineAvailable === false) return false;
    if (p && params.fulfilmentMethod === 'pickup' && p.pickupEnabled === false) return false;
    if (p && params.fulfilmentMethod === 'delivery' && p.deliveryEnabled === false) return false;
    return true;
  });

  const q = (params.manualAreaQuery || '').trim().toLowerCase();

  const options: BranchFulfilmentOption[] = activeBranches.map((branch) => {
    const profile = params.branchProfiles?.[branch.id];
    const hasCoords =
      typeof params.customerLat === 'number' &&
      typeof params.customerLng === 'number' &&
      typeof profile?.lat === 'number' &&
      typeof profile?.lng === 'number';
    const distanceKm = hasCoords
      ? haversineDistanceKm(params.customerLat!, params.customerLng!, profile!.lat!, profile!.lng!)
      : null;

    const missingItems: Array<{ productId: string; needed: number; available: number }> = [];
    let availableItemCount = 0;
    for (const req of params.requestedItems) {
      const available = getBranchStockForProduct(req.productId, branch.id, params.batches);
      if (available >= req.qty) {
        availableItemCount += 1;
      } else {
        missingItems.push({ productId: req.productId, needed: req.qty, available });
      }
    }

    return {
      branch,
      profile,
      distanceKm,
      canFulfilAll: params.requestedItems.length === 0 || missingItems.length === 0,
      missingItems,
      availableItemCount,
      totalRequestedCount: params.requestedItems.length,
    };
  });

  options.sort((a, b) => {
    // Prefer branches that can fulfil the entire order
    if (a.canFulfilAll !== b.canFulfilAll) return a.canFulfilAll ? -1 : 1;
    // Prefer area text match if manual query supplied
    if (q) {
      const aMatch = `${a.branch.name} ${a.branch.address || ''}`.toLowerCase().includes(q) ? 1 : 0;
      const bMatch = `${b.branch.name} ${b.branch.address || ''}`.toLowerCase().includes(q) ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
    }
    // Prefer closest distance
    if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm;
    if (a.distanceKm !== null) return -1;
    if (b.distanceKm !== null) return 1;
    // Prefer more available items
    if (a.availableItemCount !== b.availableItemCount) return b.availableItemCount - a.availableItemCount;
    return a.branch.name.localeCompare(b.branch.name);
  });

  // Check if combined branches could fulfil all requested items via split order
  const canSplitFulfil =
    params.requestedItems.length > 0 &&
    !options.some((o) => o.canFulfilAll) &&
    params.requestedItems.every(
      (req) =>
        activeBranches.reduce(
          (sum, br) => sum + getBranchStockForProduct(req.productId, br.id, params.batches),
          0
        ) >= req.qty
    );

  return {
    recommended: options.find((o) => o.canFulfilAll) || options[0] || null,
    options,
    canSplitFulfil,
  };
}

export interface PickupStationRecommendation {
  station: PickupStation;
  distanceKm: number | null;
  canFulfilAll: boolean;
  supplyingBranchId: string | null;
  missingCount: number;
}

export function recommendPickupStations(params: {
  stations: PickupStation[];
  batches: InventoryBatch[];
  requestedItems: Array<{ productId: string; qty: number }>;
  customerLat?: number | null;
  customerLng?: number | null;
  manualAreaQuery?: string;
}): PickupStationRecommendation[] {
  const q = (params.manualAreaQuery || '').trim().toLowerCase();

  return params.stations
    .filter((s) => s.active)
    .map((station) => {
      const hasCoords =
        typeof params.customerLat === 'number' &&
        typeof params.customerLng === 'number' &&
        typeof station.lat === 'number' &&
        typeof station.lng === 'number';
      const distanceKm = hasCoords
        ? haversineDistanceKm(params.customerLat!, params.customerLng!, station.lat!, station.lng!)
        : null;

      const supBranches = station.supplyingBranchIds.length > 0
        ? station.supplyingBranchIds
        : station.linkedBranchId
        ? [station.linkedBranchId]
        : ['main'];

      let bestBranch: string | null = supBranches[0] || null;
      let bestMissing = params.requestedItems.length;

      for (const bId of supBranches) {
        let missing = 0;
        for (const req of params.requestedItems) {
          if (getBranchStockForProduct(req.productId, bId, params.batches) < req.qty) {
            missing += 1;
          }
        }
        if (missing < bestMissing) {
          bestMissing = missing;
          bestBranch = bId;
        }
        if (missing === 0) break;
      }

      return {
        station,
        distanceKm,
        canFulfilAll: params.requestedItems.length === 0 || bestMissing === 0,
        supplyingBranchId: bestBranch,
        missingCount: bestMissing,
      };
    })
    .sort((a, b) => {
      if (a.canFulfilAll !== b.canFulfilAll) return a.canFulfilAll ? -1 : 1;
      if (q) {
        const aHit = `${a.station.name} ${a.station.town} ${a.station.address}`.toLowerCase().includes(q) ? 1 : 0;
        const bHit = `${b.station.name} ${b.station.town} ${b.station.address}`.toLowerCase().includes(q) ? 1 : 0;
        if (aHit !== bHit) return bHit - aHit;
      }
      if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm;
      if (a.distanceKm !== null) return -1;
      if (b.distanceKm !== null) return 1;
      return a.missingCount - b.missingCount;
    });
}

export function getEffectiveOnlinePrice(
  product: Product,
  listing?: OnlineProductListing
): { priceKes: number; originalPriceKes: number; hasPromo: boolean; promoLabel?: string } {
  const original = Math.max(0, Number(product.defaultSellingPrice || 0));
  const promo = Number(listing?.promoPrice || 0);
  if (promo > 0 && promo < original) {
    return {
      priceKes: promo,
      originalPriceKes: original,
      hasPromo: true,
      promoLabel: listing?.promoLabel || `${Math.round(((original - promo) / original) * 100)}% OFF`,
    };
  }
  return { priceKes: original, originalPriceKes: original, hasPromo: false };
}

export function evaluatePromotion(params: {
  code: string;
  promotions: OnlinePromotion[];
  subtotalKes: number;
  totalQty: number;
  isFirstPurchase?: boolean;
  categoriesInCart?: string[];
}): { valid: boolean; discountKes: number; message: string; promo?: OnlinePromotion } {
  const cleanCode = params.code.trim().toUpperCase();
  if (!cleanCode) return { valid: false, discountKes: 0, message: 'Enter a promo code.' };
  const promo = params.promotions.find((p) => p.code.trim().toUpperCase() === cleanCode);
  if (!promo || !promo.active) {
    return { valid: false, discountKes: 0, message: 'Promo code is invalid or inactive.' };
  }
  const today = new Date().toISOString().slice(0, 10);
  if (promo.startsAt && today < promo.startsAt) {
    return { valid: false, discountKes: 0, message: `Promo starts on ${promo.startsAt}.` };
  }
  if (promo.endsAt && today > promo.endsAt) {
    return { valid: false, discountKes: 0, message: `Promo expired on ${promo.endsAt}.` };
  }
  if (promo.usageLimit && promo.usageCount >= promo.usageLimit) {
    return { valid: false, discountKes: 0, message: 'Promo usage limit reached.' };
  }
  if (promo.minOrderKes && params.subtotalKes < promo.minOrderKes) {
    return {
      valid: false,
      discountKes: 0,
      message: `Minimum order of KSh ${promo.minOrderKes.toLocaleString()} required.`,
    };
  }
  if (promo.type === 'first_purchase' && params.isFirstPurchase === false) {
    return { valid: false, discountKes: 0, message: 'Valid for first-time customers only.' };
  }
  if (
    promo.category &&
    params.categoriesInCart &&
    !params.categoriesInCart.some((c) => c.toLowerCase() === promo.category!.toLowerCase())
  ) {
    return {
      valid: false,
      discountKes: 0,
      message: `Applies only to ${promo.category} items.`,
    };
  }
  if (promo.type === 'bulk' && promo.minQty && params.totalQty < promo.minQty) {
    return {
      valid: false,
      discountKes: 0,
      message: `Add at least ${promo.minQty} items to unlock this bulk discount.`,
    };
  }

  let discountKes = 0;
  if (promo.type === 'percent' || promo.type === 'first_purchase') {
    discountKes = Math.round(((params.subtotalKes * Math.min(100, Math.max(0, promo.value))) / 100) * 100) / 100;
  } else if (promo.type === 'fixed' || promo.type === 'bulk' || promo.type === 'bundle') {
    discountKes = Math.min(params.subtotalKes, Math.max(0, promo.value));
  } else if (promo.type === 'bogo') {
    const unitAvg = params.totalQty > 0 ? params.subtotalKes / params.totalQty : 0;
    const freeUnits = Math.floor(params.totalQty / 2);
    discountKes = Math.round(freeUnits * unitAvg * 100) / 100;
  }

  return {
    valid: true,
    discountKes: Math.min(params.subtotalKes, discountKes),
    message: `Applied ${promo.title} (${promo.code})`,
    promo,
  };
}

export function calculateDeliveryFee(params: {
  zone?: DeliveryZone | null;
  subtotalKes: number;
}): { feeKes: number; eligible: boolean; message?: string; freeApplied: boolean } {
  const zone = params.zone;
  if (!zone) {
    return { feeKes: 0, eligible: false, message: 'Select a delivery zone.' , freeApplied: false };
  }
  if (zone.minOrderKes && params.subtotalKes < zone.minOrderKes) {
    return {
      feeKes: zone.chargeKes,
      eligible: false,
      freeApplied: false,
      message: `Minimum order for ${zone.name} is KSh ${zone.minOrderKes.toLocaleString()}.`,
    };
  }
  if (zone.freeThresholdKes && params.subtotalKes >= zone.freeThresholdKes) {
    return {
      feeKes: 0,
      eligible: true,
      freeApplied: true,
      message: `Free delivery unlocked for ${zone.name}!`,
    };
  }
  return { feeKes: Math.max(0, Number(zone.chargeKes || 0)), eligible: true, freeApplied: false };
}

export function computeOnlineAnalytics(params: {
  orders: OnlineOrder[];
  physicalSales: Sale[];
  branches: Branch[];
  abandonedCartCount: number;
}) {
  const validOrders = params.orders.filter((o) => o.status !== 'cancelled' && o.status !== 'refunded');
  const onlineRevenue = validOrders.reduce((s, o) => s + Number(o.grandTotalKes || 0), 0);
  const completedOrders = params.orders.filter((o) => o.status === 'completed');
  const pendingOrders = params.orders.filter((o) =>
    ['pending', 'awaiting_payment', 'confirmed', 'processing', 'preparing', 'ready_for_pickup', 'out_for_delivery'].includes(o.status)
  );
  const cancelledOrders = params.orders.filter((o) => o.status === 'cancelled');
  const refundedOrders = params.orders.filter((o) => o.status === 'refunded');
  const pickupOrders = validOrders.filter((o) => o.fulfilmentMethod === 'pickup');
  const deliveryOrders = validOrders.filter((o) => o.fulfilmentMethod === 'delivery');

  const uniquePhones = new Set<string>();
  const repeatPhones = new Set<string>();
  const phoneCounts = new Map<string, number>();
  for (const o of validOrders) {
    const ph = o.customerPhone.replace(/\D/g, '');
    if (!ph) continue;
    uniquePhones.add(ph);
    const next = (phoneCounts.get(ph) || 0) + 1;
    phoneCounts.set(ph, next);
    if (next > 1) repeatPhones.add(ph);
  }

  const branchStats = params.branches.map((br) => {
    const brOrders = validOrders.filter((o) => o.branchId === br.id);
    const brRev = brOrders.reduce((s, o) => s + Number(o.grandTotalKes || 0), 0);
    const brCompleted = brOrders.filter((o) => o.status === 'completed').length;
    return {
      branchId: br.id,
      branchName: br.name,
      orderCount: brOrders.length,
      revenueKes: Math.round(brRev * 100) / 100,
      completedCount: brCompleted,
      fulfilmentRatePct: brOrders.length > 0 ? Math.round((brCompleted / brOrders.length) * 100) : 0,
    };
  }).sort((a, b) => b.revenueKes - a.revenueKes);

  const productMap = new Map<string, { productId: string; name: string; qty: number; revenueKes: number }>();
  for (const o of validOrders) {
    for (const item of o.items) {
      const prev = productMap.get(item.productId) || {
        productId: item.productId,
        name: item.name,
        qty: 0,
        revenueKes: 0,
      };
      prev.qty += Number(item.qty || 0);
      prev.revenueKes += Number(item.lineTotalKes || 0);
      productMap.set(item.productId, prev);
    }
  }

  // Physical POS comparison (no double counting — excludes online order references)
  const physicalOnlySales = params.physicalSales.filter((s) => s.status !== 'refunded');
  const physicalRevenue = physicalOnlySales.reduce((s, x) => s + Number(x.grandTotal || 0), 0);

  const totalSessions = validOrders.length + params.abandonedCartCount;
  return {
    totalOrders: params.orders.length,
    validOrderCount: validOrders.length,
    completedCount: completedOrders.length,
    pendingCount: pendingOrders.length,
    cancelledCount: cancelledOrders.length,
    refundedCount: refundedOrders.length,
    onlineRevenueKes: Math.round(onlineRevenue * 100) / 100,
    avgOrderValueKes: validOrders.length > 0 ? Math.round((onlineRevenue / validOrders.length) * 100) / 100 : 0,
    conversionRatePct: totalSessions > 0 ? Math.round((validOrders.length / totalSessions) * 100) : 0,
    pickupCount: pickupOrders.length,
    deliveryCount: deliveryOrders.length,
    newCustomers: Math.max(0, uniquePhones.size - repeatPhones.size),
    returningCustomers: repeatPhones.size,
    abandonedCarts: params.abandonedCartCount,
    refundRatePct: params.orders.length > 0 ? Math.round((refundedOrders.length / params.orders.length) * 100) : 0,
    cancellationRatePct: params.orders.length > 0 ? Math.round((cancelledOrders.length / params.orders.length) * 100) : 0,
    physicalRevenueKes: Math.round(physicalRevenue * 100) / 100,
    combinedEcosystemRevenueKes: Math.round((physicalRevenue + onlineRevenue) * 100) / 100,
    branchStats,
    topProducts: Array.from(productMap.values()).sort((a, b) => b.revenueKes - a.revenueKes).slice(0, 10),
  };
}

export function exportOnlineOrdersCsv(orders: OnlineOrder[], storeName: string) {
  const headers = [
    'Order #',
    'Date',
    'Branch',
    'Customer',
    'Phone',
    'Fulfilment',
    'Station / Address',
    'Items',
    'Subtotal (KSh)',
    'Discount (KSh)',
    'Delivery Fee (KSh)',
    'Total (KSh)',
    'Payment Method',
    'Payment Status',
    'Order Status',
  ];
  const rows = orders.map((o) => {
    const dt = parseTimestamp(o.createdAt);
    return [
      o.orderNumber,
      dt ? dt.toLocaleString() : o.createdAtIso,
      o.branchName,
      o.customerName,
      o.customerPhone,
      o.fulfilmentMethod,
      o.fulfilmentMethod === 'pickup' ? o.pickupStationName || '' : o.deliveryAddress || o.deliveryTown || '',
      o.items.map((i) => `${i.qty}x ${i.name}`).join('; '),
      o.subtotalKes,
      o.discountKes,
      o.deliveryFeeKes,
      o.grandTotalKes,
      o.paymentMethod,
      o.paymentStatus,
      o.status,
    ];
  });
  downloadExcelCsv({
    filename: `${slugifyStoreName(storeName)}-online-orders-${new Date().toISOString().slice(0, 10)}.csv`,
    reportTitle: 'Insight Online Orders Report',
    pharmacyName: storeName,
    branchName: 'All Branches',
    filterLabel: `Total Orders: ${orders.length}`,
    headers,
    rows,
  });
}

export function exportOnlineAnalyticsExcel(params: {
  storeName: string;
  orders: OnlineOrder[];
  physicalSales: Sale[];
  branches: Branch[];
  abandonedCartCount: number;
}) {
  const stats = computeOnlineAnalytics({
    orders: params.orders,
    physicalSales: params.physicalSales,
    branches: params.branches,
    abandonedCartCount: params.abandonedCartCount,
  });

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      { Metric: 'Online Revenue (KSh)', Value: stats.onlineRevenueKes },
      { Metric: 'Physical POS Revenue (KSh)', Value: stats.physicalRevenueKes },
      { Metric: 'Combined Ecosystem Revenue (KSh)', Value: stats.combinedEcosystemRevenueKes },
      { Metric: 'Total Online Orders', Value: stats.totalOrders },
      { Metric: 'Completed Orders', Value: stats.completedCount },
      { Metric: 'Pending Orders', Value: stats.pendingCount },
      { Metric: 'Average Order Value (KSh)', Value: stats.avgOrderValueKes },
      { Metric: 'Conversion Rate (%)', Value: stats.conversionRatePct },
      { Metric: 'Pickup Orders', Value: stats.pickupCount },
      { Metric: 'Delivery Orders', Value: stats.deliveryCount },
      { Metric: 'New Customers', Value: stats.newCustomers },
      { Metric: 'Returning Customers', Value: stats.returningCustomers },
      { Metric: 'Abandoned Carts', Value: stats.abandonedCarts },
      { Metric: 'Refund Rate (%)', Value: stats.refundRatePct },
      { Metric: 'Cancellation Rate (%)', Value: stats.cancellationRatePct },
    ]),
    'Summary'
  );
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(stats.branchStats), 'By Branch');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(stats.topProducts), 'Top Products');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      params.orders.map((o) => ({
        OrderNumber: o.orderNumber,
        Date: o.createdAtIso,
        Branch: o.branchName,
        Customer: o.customerName,
        Phone: o.customerPhone,
        Fulfilment: o.fulfilmentMethod,
        Subtotal: o.subtotalKes,
        Discount: o.discountKes,
        DeliveryFee: o.deliveryFeeKes,
        Total: o.grandTotalKes,
        PaymentMethod: o.paymentMethod,
        PaymentStatus: o.paymentStatus,
        Status: o.status,
      }))
    ),
    'Orders'
  );

  XLSX.writeFile(
    wb,
    `${slugifyStoreName(params.storeName)}-insight-online-report-${new Date().toISOString().slice(0, 10)}.xlsx`
  );
}

/**
 * Updates document <title>, meta description, OpenGraph, and JSON-LD structured data for storefront SEO.
 */
export function applyStorefrontSeo(params: {
  businessName: string;
  config: OnlineStorefrontConfig;
  productCount: number;
}) {
  if (typeof document === 'undefined') return;
  document.title = `${params.businessName} — Shop Online | Insight Online`;
  const desc = params.config.description.slice(0, 155);
  const ensureMeta = (attr: 'name' | 'property', key: string, content: string) => {
    let el = document.querySelector(`meta[${attr}="${key}"]`);
    if (!el) {
      el = document.createElement('meta');
      el.setAttribute(attr, key);
      document.head.appendChild(el);
    }
    el.setAttribute('content', content);
  };
  ensureMeta('name', 'description', desc);
  ensureMeta('property', 'og:title', `${params.businessName} Online Store`);
  ensureMeta('property', 'og:description', desc);
  ensureMeta('property', 'og:type', 'website');
  ensureMeta('property', 'og:url', buildStorefrontUrl(params.config.slug));

  const jsonLdId = 'insight-online-jsonld';
  let script = document.getElementById(jsonLdId) as HTMLScriptElement | null;
  if (!script) {
    script = document.createElement('script');
    script.id = jsonLdId;
    script.type = 'application/ld+json';
    document.head.appendChild(script);
  }
  script.textContent = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Store',
    name: params.businessName,
    description: desc,
    url: buildStorefrontUrl(params.config.slug),
    numberOfItems: params.productCount,
    openingHours: params.config.openingHours,
  });
}
