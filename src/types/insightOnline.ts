import type { IndustryId } from '../lib/industryRegistry';

export type OnlineSubscriptionStatus =
  | 'inactive'
  | 'pending'
  | 'active'
  | 'expired'
  | 'payment_failed'
  | 'suspended';

export interface OnlineSubscriptionPaymentRecord {
  id: string;
  reference: string;
  method: 'mpesa' | 'paystack' | 'manual_verified';
  amountKes: number;
  phone?: string;
  status: 'pending' | 'completed' | 'failed';
  createdAtIso: string;
  verifiedAtIso?: string;
  note?: string;
}

/**
 * Strictly ONE Insight Online subscription per parent businessId.
 * KSh 3,000/month covers ALL branches belonging to that business.
 */
export interface OnlineSubscription {
  businessId: string;
  businessName: string;
  monthlyPriceKes: number;
  status: OnlineSubscriptionStatus;
  startDate?: string; // YYYY-MM-DD
  expiryDate?: string; // YYYY-MM-DD
  autoRenew?: boolean;
  lastPaymentRef?: string;
  mpesaPhone?: string;
  pendingCheckoutRequestId?: string;
  paymentHistory: OnlineSubscriptionPaymentRecord[];
  updatedAtIso: string;
  updatedByUid?: string;
}

export interface OnlineSlugEntry {
  slug: string;
  businessId: string;
  name: string;
  industryId: IndustryId;
  published: boolean;
  logoUrl?: string;
  address?: string;
  updatedAt?: unknown;
}

export interface OnlineStorefrontConfig {
  businessId: string;
  slug: string;
  published: boolean;
  tagline: string;
  description: string;
  coverUrl?: string;
  bannerTitle?: string;
  bannerSubtitle?: string;
  primaryHex: string;
  accentHex: string;
  layoutMode: 'grid' | 'compact' | 'showcase';
  policies: string;
  openingHours: string;
  whatsappNumber?: string;
  supportEmail?: string;
  allowGuestCheckout: boolean;
  allowOrderSplit: boolean;
  loyaltyEnabled: boolean;
  loyaltyPointsPer100Kes: number;
  loyaltyRedeemKesPerPoint: number;
  aiEnabled: boolean;
  aiAssistantName: string;
  aiRecommendationMode: 'balanced' | 'budget' | 'bestsellers' | 'complementary';
  aiCustomKnowledge: string;
  aiEscalationMessage: string;
  aiReviewLogsEnabled: boolean;
  updatedAt?: unknown;
  updatedByUid?: string;
}

export interface OnlineProductVariant {
  id: string;
  label: string;
  priceKes?: number;
  skuSuffix?: string;
  stockHint?: number;
}

export interface OnlineProductListing {
  productId: string;
  published: boolean;
  description?: string;
  brand?: string;
  specifications?: Record<string, string>;
  variants?: OnlineProductVariant[];
  extraImages?: string[];
  promoPrice?: number;
  promoLabel?: string;
  featured?: boolean;
  sponsored?: boolean;
  isRxRestricted?: boolean;
  tags?: string[];
  relatedProductIds?: string[];
  updatedAt?: unknown;
}

export interface OnlineBranchProfile {
  branchId: string;
  lat?: number;
  lng?: number;
  operatingHours?: string;
  openingDays?: string;
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  prepTimeMins: number;
  onlineAvailable: boolean;
}

export interface PickupStation {
  id: string;
  name: string;
  stationType: 'branch' | 'collection_point' | 'partner';
  linkedBranchId?: string;
  supplyingBranchIds: string[];
  address: string;
  town: string;
  lat?: number;
  lng?: number;
  phone: string;
  operatingHours: string;
  instructions?: string;
  active: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface DeliveryZone {
  id: string;
  name: string;
  towns: string[];
  chargeKes: number;
  freeThresholdKes?: number;
  minOrderKes?: number;
  etaLabel: string;
  active: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type PromotionType =
  | 'percent'
  | 'fixed'
  | 'bogo'
  | 'bulk'
  | 'first_purchase'
  | 'bundle';

export interface OnlinePromotion {
  id: string;
  code: string;
  title: string;
  description?: string;
  type: PromotionType;
  value: number; // % for percent, KES for fixed/bulk, min qty for bogo
  minOrderKes?: number;
  minQty?: number;
  category?: string;
  startsAt?: string; // YYYY-MM-DD
  endsAt?: string; // YYYY-MM-DD
  usageLimit?: number;
  usageCount: number;
  sponsored?: boolean;
  active: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type OnlineOrderStatus =
  | 'pending'
  | 'awaiting_payment'
  | 'confirmed'
  | 'processing'
  | 'preparing'
  | 'ready_for_pickup'
  | 'out_for_delivery'
  | 'completed'
  | 'cancelled'
  | 'return_requested'
  | 'refunded';

export type OnlinePaymentMethod = 'mpesa' | 'cash_on_pickup' | 'cash_on_delivery';
export type OnlinePaymentStatus =
  | 'pending'
  | 'awaiting_payment'
  | 'paid'
  | 'failed'
  | 'refunded';

export interface OnlineOrderItem {
  productId: string;
  name: string;
  sku?: string;
  imageUrl?: string;
  variantLabel?: string;
  unitOfMeasure?: string;
  qty: number;
  unitPriceKes: number;
  originalPriceKes: number;
  lineTotalKes: number;
  branchId?: string;
  branchName?: string;
  isRxRestricted?: boolean;
}

export interface OnlineOrderStatusHistoryEntry {
  status: OnlineOrderStatus;
  atIso: string;
  byName: string;
  note?: string;
}

export interface OnlineOrder {
  id: string;
  orderNumber: string;
  idempotencyKey: string;
  businessId: string;
  branchId: string;
  branchName: string;
  splitBranches?: Array<{ branchId: string; branchName: string; itemsCount: number }>;
  customerId?: string;
  isGuest: boolean;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  fulfilmentMethod: 'pickup' | 'delivery';
  pickupStationId?: string;
  pickupStationName?: string;
  collectionCode?: string;
  collectionVerifiedAt?: string;
  collectionVerifiedBy?: string;
  deliveryZoneId?: string;
  deliveryZoneName?: string;
  deliveryAddress?: string;
  deliveryTown?: string;
  deliveryFeeKes: number;
  deliveryInstructions?: string;
  assignedRiderName?: string;
  assignedRiderPhone?: string;
  items: OnlineOrderItem[];
  subtotalKes: number;
  discountKes: number;
  promoCode?: string;
  grandTotalKes: number;
  paymentMethod: OnlinePaymentMethod;
  paymentStatus: OnlinePaymentStatus;
  mpesaReceipt?: string;
  paymentRef?: string;
  status: OnlineOrderStatus;
  statusHistory: OnlineOrderStatusHistoryEntry[];
  stockDeducted: boolean;
  stockRestored: boolean;
  loyaltyPointsEarned?: number;
  createdAt?: unknown;
  createdAtIso: string;
  updatedAt?: unknown;
}

export interface OnlineCustomerProfile {
  id: string;
  name: string;
  phone: string;
  email?: string;
  town?: string;
  savedAddresses: string[];
  favouriteProductIds: string[];
  loyaltyPoints: number;
  totalOrders: number;
  totalSpentKes: number;
  lastOrderAtIso?: string;
  marketingConsent: boolean;
  aiPersonalizationConsent: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface OnlineReturnRequest {
  id: string;
  orderId: string;
  orderNumber: string;
  customerName: string;
  customerPhone: string;
  requestType: 'cancellation' | 'return' | 'exchange' | 'refund' | 'damaged';
  reason: string;
  photoUrl?: string;
  status: 'pending' | 'approved' | 'rejected' | 'received_verified' | 'refunded';
  decisionNote?: string;
  stockRestored: boolean;
  createdAtIso: string;
  updatedAt?: unknown;
}

export interface OnlineSupportTicket {
  id: string;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  orderNumber?: string;
  subject: string;
  message: string;
  status: 'open' | 'in_progress' | 'resolved';
  staffReply?: string;
  createdAtIso: string;
  updatedAt?: unknown;
}

export interface OnlineCartRecord {
  id: string;
  customerPhone?: string;
  customerEmail?: string;
  customerName?: string;
  branchId?: string;
  items: OnlineOrderItem[];
  subtotalKes: number;
  status: 'active' | 'abandoned' | 'recovered' | 'converted';
  marketingConsent?: boolean;
  updatedAtIso: string;
}

export interface InsightAiCustomerPrefs {
  customerKey: string;
  personalizationEnabled: boolean;
  communicationConsent: boolean;
  preferredLanguage: 'en' | 'sw' | 'auto';
  preferredCategories: string[];
  preferredBrands: string[];
  lastLocationLabel?: string;
  updatedAtIso: string;
}

export interface InsightAiShoppingListItem {
  productId?: string;
  name: string;
  suggestedQty: number;
  unitPriceKes: number | null;
  estimatedTotalKes: number | null;
  inStock: boolean;
  isEstimate: boolean;
  note?: string;
}

export interface InsightAiCartAction {
  type: 'add_item' | 'remove_item' | 'set_qty' | 'reorder_previous';
  productId?: string;
  productName: string;
  qty?: number;
  summary: string;
  requiresConfirmation: true;
}

export interface InsightAiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  language?: 'en' | 'sw' | 'other';
  recommendedProductIds?: string[];
  comparisonProductIds?: string[];
  shoppingList?: InsightAiShoppingListItem[];
  shoppingListBudgetKes?: number | null;
  cartActions?: InsightAiCartAction[];
  branchNotice?: string;
  medicalEscalation?: boolean;
  supportEscalation?: boolean;
  createdAtIso: string;
  status?: 'pending_confirm' | 'applied' | 'dismissed';
}

export interface InsightAiInteractionLog {
  id: string;
  query: string;
  language: string;
  matchedCount: number;
  hadBudget: boolean;
  hadMedicalEscalation: boolean;
  hadSupportEscalation: boolean;
  createdAtIso: string;
}
