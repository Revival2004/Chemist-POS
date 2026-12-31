import type { IndustryId } from '../lib/industryRegistry';

export type StaffRole = 'admin' | 'pharmacist' | 'accountant' | 'cashier';
export type TaxCategory = 'exempt' | 'standard';
export type EtimsTaxType = 'A' | 'B' | 'C' | 'D' | 'E';
export type BatchStatus = 'active' | 'quarantined' | 'expired';
export type RxStatus = 'pending' | 'verified' | 'dispensed' | 'cancelled';
export type SaleStatus = 'completed' | 'partially_returned' | 'refunded';
export type PaymentMethod = 'cash' | 'mpesa' | 'card' | 'insurance' | 'credit';
export type PoStatus = 'draft' | 'ordered' | 'partially_received' | 'received' | 'cancelled';
export type PoPaymentStatus = 'unpaid' | 'partial' | 'paid';
export type AdjustmentReason =
  | 'expired_writeoff'
  | 'damaged'
  | 'recount'
  | 'return_restock'
  | 'transfer_out'
  | 'transfer_in';
export type LoyaltyTier = 'Bronze' | 'Silver' | 'Gold';

// Synchronized verbatim with firebase-blueprint.json constraints
export const BLUEPRINT_LIMITS = {
  idMax: 128,
  idPattern: /^[a-zA-Z0-9_-]+$/,
  expiryPattern: /^\d{4}-\d{2}-\d{2}$/,
  emailMax: 160,
  displayNameMax: 120,
  ppbLicenseMax: 60,
  pharmacyNameMax: 120,
  branchNameMax: 100,
  phoneMax: 40,
  addressMax: 200,
  kraPinMax: 30,
  receiptFooterMax: 240,
  skuMax: 60,
  barcodeMax: 64,
  productNameMax: 140,
  categoryMax: 60,
  dosageFormMax: 60,
  strengthMax: 60,
  unitMax: 40,
  drugClassMax: 80,
  batchNumberMax: 60,
  notesMax: 500,
  rxClinicalNotesMax: 600,
  poNotesMax: 400,
  adjNotesMax: 300,
  interactionTagsMax: 10,
  allergiesMax: 20,
  rxItemsMax: 30,
  saleItemsMax: 50,
  darajaKeyMax: 200,
  darajaPasskeyMax: 240,
  callbackUrlMax: 240,
  etimsCodeMax: 60,
  etimsKeyMax: 240,
  photoUrlMax: 65000,
} as const;

export interface BusinessAccount {
  id: string;
  name: string;
  industryId: IndustryId;
  ownerUid: string;
  ownerName: string;
  ownerEmail: string;
  phone?: string;
  address?: string;
  mainBranchName?: string;
  status: 'active' | 'suspended';
  isDefaultLegacy?: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StaffMember {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  photoUrl?: string;
  role: StaffRole;
  active: boolean;
  accountType?: 'business_owner' | 'staff';
  businessId?: string;
  ppbLicense?: string;
  inviteCode?: string;
  branchId?: string;
  branchName?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StaffInvite {
  id: string;
  inviteCode: string;
  email: string;
  displayName: string;
  role: StaffRole;
  businessId?: string;
  ppbLicense?: string;
  status: 'pending' | 'claimed' | 'revoked';
  invitedByUid: string;
  invitedByName: string;
  claimedByUid?: string;
  expiresAt?: unknown;
  expiresAtIso?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type AutoReportCadence = 'on_eod_close' | 'daily_scheduled' | 'both';

export interface StoreSettings {
  pharmacyName: string;
  industryId?: IndustryId;
  branchName: string;
  phone: string;
  address: string;
  kraPin?: string;
  ppbLicense?: string;
  logoUrl?: string;
  currency: 'KES';
  defaultVatRate: number;
  mpesaPaybill?: string;
  mpesaTill?: string;
  receiptFooter?: string;
  lowStockDefaultThreshold: number;
  expiryAlertDays: number;
  dailyRevenueGoal?: number;
  autoEmailReportsEnabled?: boolean;
  autoReportEmail?: string;
  autoReportCadence?: AutoReportCadence;
  autoReportTime?: string;
  businessDayEndTime?: string;
  autoPrintMpesaReceipt?: boolean;
  lastAutoReportDate?: string;
  loyaltyEnabled?: boolean;
  loyaltyPointsPer100Kes?: number;
  loyaltyRedeemKesPerPoint?: number;
  loyaltyTierSilverThreshold?: number;
  loyaltyTierGoldThreshold?: number;
  etimsEnabled?: boolean;
  etimsBhfId?: string;
  etimsScuId?: string;
  etimsEnv?: 'sandbox' | 'production';
  etimsAutoSubmit?: boolean;
  updatedByUid?: string;
  updatedAt?: unknown;
}

export interface Branch {
  id: string;
  name: string;
  code: string;
  phone?: string;
  address?: string;
  kraPin?: string;
  ppbLicense?: string;
  isMainBranch?: boolean;
  active: boolean;
  createdByUid?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface BranchTransfer {
  id: string;
  fromBranchId: string;
  fromBranchName: string;
  toBranchId: string;
  toBranchName: string;
  productId: string;
  productName: string;
  batchId: string;
  batchNumber: string;
  qtyTransferred: number;
  notes?: string;
  performedByUid: string;
  performedByName: string;
  createdAt?: unknown;
}

export interface Product {
  id: string;
  sku: string;
  barcode?: string;
  brandName: string;
  genericName: string;
  activeIngredient?: string;
  manufacturer?: string;
  category: string;
  dosageForm: string;
  strength?: string;
  unitOfMeasure: string;
  isRxRequired: boolean;
  isControlled: boolean;
  drugClass?: string;
  interactionTags: string[];
  taxCategory: TaxCategory;
  etimsItemClsCd?: string;
  etimsTaxTyCd?: EtimsTaxType;
  reorderLevel: number;
  defaultSellingPrice: number;
  latestCostPrice?: number;
  weightedAvgCost?: number;
  lastPurchaseDate?: string; // YYYY-MM-DD
  photoUrl?: string;
  branchId?: string;
  active: boolean;
  createdByUid?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface InventoryBatch {
  id: string;
  productId: string;
  batchNumber: string;
  expiryDate: string; // YYYY-MM-DD
  qtyReceived: number;
  qtyRemaining: number;
  costPrice: number;
  sellingPrice: number;
  supplierId?: string;
  supplierName?: string;
  purchaseDate?: string; // YYYY-MM-DD
  notes?: string;
  poId?: string;
  branchId?: string;
  branchName?: string;
  status: BatchStatus;
  createdByUid?: string;
  receivedAt?: unknown;
  updatedAt?: unknown;
}

export interface PriceHistoryEntry {
  id: string;
  productId: string;
  productName: string;
  entryType: 'purchase' | 'selling_price';
  dateStr: string; // YYYY-MM-DD
  qtyReceived?: number;
  buyingPrice?: number;
  totalCost?: number;
  prevStockQty?: number;
  prevWeightedAvgCost?: number;
  newWeightedAvgCost?: number;
  oldSellingPrice?: number;
  newSellingPrice?: number;
  supplierId?: string;
  supplierName?: string;
  reference: string;
  batchId?: string;
  branchId?: string;
  notes?: string;
  performedByUid: string;
  performedByName: string;
  createdAt?: unknown;
}

export interface Patient {
  id: string;
  fullName: string;
  phone: string;
  email?: string;
  customerRef?: string;
  dateOfBirth?: string;
  gender: 'Female' | 'Male' | 'Other';
  insuranceProvider?: string;
  insuranceMemberNo?: string;
  allergies: string[];
  chronicConditions: string[];
  kraPin?: string;
  notes?: string;
  loyaltyPoints?: number;
  lifetimeSpend?: number;
  loyaltyTier?: LoyaltyTier;
  creditLimit?: number;
  creditBalance?: number;
  createdByUid?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CreditPayment {
  id: string;
  patientId: string;
  patientName: string;
  type: 'charge' | 'repayment';
  amount: number;
  method: 'cash' | 'mpesa' | 'card' | 'bank' | 'credit';
  reference?: string;
  notes?: string;
  balanceBefore: number;
  balanceAfter: number;
  saleId?: string;
  branchId?: string;
  branchName?: string;
  recordedByUid: string;
  recordedByName: string;
  createdAt?: unknown;
}

export type RequestedItemStatus = 'pending' | 'ordered' | 'stocked' | 'notified';
export type RequestedItemUrgency = 'low' | 'normal' | 'high';

export interface RequestedItem {
  id: string;
  itemName: string;
  category?: string;
  qtyRequested: number;
  requestCount: number;
  customerName?: string;
  customerPhone?: string;
  notes?: string;
  urgency: RequestedItemUrgency;
  status: RequestedItemStatus;
  branchId?: string;
  branchName?: string;
  createdByUid: string;
  createdByName: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PrescriptionItem {
  productId: string;
  drugName: string;
  dosageInstructions: string;
  durationDays: number;
  qtyPrescribed: number;
  dispensedQty?: number;
  dispensedAt?: string;
}

export interface Prescription {
  id: string;
  rxNumber: string;
  patientId: string;
  patientName: string;
  prescriberName: string;
  prescriberLicense?: string;
  items: PrescriptionItem[];
  clinicalNotes?: string;
  status: RxStatus;
  verifiedByUid?: string;
  verifiedByName?: string;
  saleId?: string;
  branchId?: string;
  createdByUid?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SaleItem {
  productId: string;
  batchId: string;
  batchNumber: string;
  name: string;
  genericName: string;
  qty: number;
  unitPrice: number;
  costPrice: number;
  discount: number;
  taxCategory: TaxCategory;
  etimsTaxTyCd?: EtimsTaxType;
  etimsItemClsCd?: string;
  vatAmount: number;
  lineTotal: number;
  dosageLabel?: string;
}

export interface PaymentSplit {
  method: PaymentMethod;
  amount: number;
  reference?: string;
  payerName?: string;
  tendered?: number;
  change?: number;
}

export interface EtimsTaxSummary {
  taxblAmtA: number;
  taxblAmtB: number;
  taxblAmtC: number;
  taxblAmtD: number;
  taxblAmtE: number;
  taxAmtA: number;
  taxAmtB: number;
  taxAmtC: number;
  taxAmtD: number;
  taxAmtE: number;
  totTaxblAmt: number;
  totTaxAmt: number;
}

export interface SaleEtimsRecord {
  status: 'not_submitted' | 'fiscalized' | 'queued_offline' | 'failed';
  env: 'sandbox' | 'production';
  invcNo?: number;
  cuInvoiceNo?: string;
  rcptSign?: string;
  intrlData?: string;
  sdcDateTime?: string;
  scuId?: string;
  bhfId?: string;
  qrUrl?: string;
  buyerPin?: string;
  creditNoteNo?: string;
  creditNoteSign?: string;
  totTaxblAmt?: number;
  totTaxAmt?: number;
  errorMessage?: string;
  submittedAt?: string;
}

export interface Sale {
  id: string;
  receiptNumber: string;
  shiftId: string;
  cashierUid: string;
  cashierName: string;
  patientId?: string;
  patientName?: string;
  rxId?: string;
  branchId?: string;
  branchName?: string;
  items: SaleItem[];
  subtotal: number;
  discountTotal: number;
  vatTotal: number;
  exemptTotal: number;
  grandTotal: number;
  payments: PaymentSplit[];
  loyaltyPointsEarned?: number;
  loyaltyPointsRedeemed?: number;
  loyaltyDiscountKes?: number;
  etims?: SaleEtimsRecord;
  status: SaleStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Shift {
  id: string;
  staffUid: string;
  staffName: string;
  branchId?: string;
  branchName?: string;
  openingFloat: number;
  expectedCash: number;
  countedCash?: number;
  variance?: number;
  cashSales: number;
  mpesaSales: number;
  cardSales: number;
  insuranceSales: number;
  salesCount: number;
  notes?: string;
  status: 'open' | 'closed';
  openedAt?: unknown;
  closedAt?: unknown;
  updatedAt?: unknown;
}

export interface Supplier {
  id: string;
  name: string;
  contactPerson?: string;
  phone: string;
  email?: string;
  kraPin?: string;
  paymentTerms?: string;
  leadTimeDays: number;
  active: boolean;
  createdByUid?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PurchaseOrderItem {
  productId: string;
  productName: string;
  qtyOrdered: number;
  qtyReceived?: number;
  unitCost: number;
  lineTotal: number;
}

export interface PurchaseOrder {
  id: string;
  poNumber: string;
  supplierId: string;
  supplierName: string;
  branchId?: string;
  branchName?: string;
  items: PurchaseOrderItem[];
  totalCost: number;
  paidAmount?: number;
  paymentStatus?: PoPaymentStatus;
  expectedDate?: string;
  notes?: string;
  status: PoStatus;
  createdByUid?: string;
  createdAt?: unknown;
  receivedAt?: unknown;
  updatedAt?: unknown;
}

export interface SupplierPayment {
  id: string;
  supplierId: string;
  supplierName: string;
  poId?: string;
  poNumber?: string;
  amount: number;
  paymentMethod: 'cash' | 'mpesa' | 'bank';
  reference?: string;
  dateStr: string; // YYYY-MM-DD
  notes?: string;
  branchId?: string;
  recordedByUid: string;
  recordedByName: string;
  createdAt?: unknown;
}

export interface StockAdjustment {
  id: string;
  productId: string;
  productName: string;
  batchId: string;
  batchNumber: string;
  branchId?: string;
  branchName?: string;
  qtyDelta: number;
  reason: AdjustmentReason;
  notes?: string;
  performedByUid: string;
  performedByName: string;
  createdAt?: unknown;
}

export interface CartItem {
  product: Product;
  batch: InventoryBatch;
  qty: number;
  unitPrice: number;
  discount: number;
  dosageLabel?: string;
}

export interface HeldCart {
  id: string;
  label: string;
  patientId?: string;
  rxId?: string;
  items: CartItem[];
  createdAt: string;
}

export interface ClinicalAlert {
  severity: 'critical' | 'warning';
  title: string;
  detail: string;
}

export type PlanTier = 'standard' | 'premium' | 'basic' | 'professional' | 'pro';
export type BillingCycleId = 'monthly' | 'annual' | '3y' | '4y' | '5y';
export type SubscriptionLifecycleStatus =
  | 'active'
  | 'expiring_soon'
  | 'expired'
  | 'pending_payment'
  | 'cancelled';

export interface PlatformPricingConfig {
  standardMonthlyKes: number;
  standardAnnualKes: number;
  premiumMonthlyKes: number;
  premiumAnnualKes: number;
  standard3yKes: number;
  standard4yKes: number;
  standard5yKes: number;
  premium3yKes: number;
  premium4yKes: number;
  premium5yKes: number;
  multiYearEnabled: boolean;
  gracePeriodDays: number;
  defaultCycle: BillingCycleId;
  updatedAt?: string;
  updatedByEmail?: string;
}

export interface SubscriptionPlan {
  plan: PlanTier;
  monthlyPriceKes: number;
  cyclePriceKes?: number;
  billingCycle?: BillingCycleId;
  status: SubscriptionLifecycleStatus;
  suspended?: boolean;
  isLifetime?: boolean;
  billingEmail: string;
  mpesaPhone?: string;
  lastPaymentRef?: string;
  startDate?: string;
  expiryDate?: string;
  nextBillingDate: string;
  daysRemaining?: number;
  gracePeriodDays?: number;
  reminderStage?: '7d' | '3d' | '2d' | '1d' | '0d' | 'expired' | null;
  updatedByUid?: string;
  updatedAt?: unknown;
}

export interface BillingInvoice {
  id: string;
  invoiceNumber: string;
  plan: PlanTier;
  billingCycle?: BillingCycleId;
  amountKes: number;
  paymentMethod: 'mpesa' | 'paystack' | 'card' | 'bank';
  mpesaRef?: string;
  phone?: string;
  billingEmail: string;
  billingPeriodStart?: string;
  billingPeriodEnd?: string;
  status: 'paid' | 'pending' | 'pending_verification' | 'failed' | 'rejected';
  failureReason?: string;
  createdByUid?: string;
  createdAt?: unknown;
}

export interface TenantAccount {
  tenantId: string;
  pharmacyName: string;
  industryId?: IndustryId;
  ownerUid: string;
  ownerName: string;
  ownerEmail: string;
  phone?: string;
  plan: 'standard' | 'premium';
  billingCycle?: BillingCycleId;
  monthlyPriceKes: number;
  cyclePriceKes?: number;
  status: SubscriptionLifecycleStatus;
  suspended?: boolean;
  startDate: string;
  expiryDate: string;
  daysRemaining: number;
  lastPaymentRef?: string;
  lastPaymentMethod?: 'mpesa' | 'paystack' | 'card' | 'bank' | 'admin';
  lastPaymentAmountKes?: number;
  isLifetime?: boolean;
  promoTrialGranted?: boolean;
  insightOnlineStatus?: 'active' | 'expired' | 'inactive' | 'suspended';
  insightOnlineExpiryDate?: string;
  insightOnlineLifetime?: boolean;
  autoCreatedAt?: string;
  updatedAt: string;
}

export interface SubscriptionPaymentRecord {
  id: string;
  tenantId: string;
  pharmacyName: string;
  industryId?: IndustryId;
  ownerEmail: string;
  invoiceNumber: string;
  plan: 'standard' | 'premium';
  billingCycle?: BillingCycleId;
  actionType: 'activation' | 'renewal' | 'upgrade' | 'downgrade' | 'admin_adjustment';
  amountKes: number;
  paymentMethod: 'mpesa' | 'paystack' | 'card' | 'bank' | 'admin';
  paymentReference: string;
  checkoutRequestId?: string;
  phone?: string;
  status: 'paid' | 'pending_verification' | 'failed' | 'rejected';
  failureReason?: string;
  verifiedBy?: 'daraja' | 'paystack' | 'super_admin' | 'manual_submission';
  billingPeriodStart?: string;
  billingPeriodEnd?: string;
  createdByUid: string;
  createdAt: string;
  resolvedAt?: string;
  resolvedByEmail?: string;
}

export interface AdminBillingAuditEntry {
  id: string;
  tenantId: string;
  pharmacyName: string;
  action: string;
  details: string;
  actorUid: string;
  actorEmail: string;
  createdAt: string;
}

export interface SuperAdminBillingOverview {
  pricingConfig: PlatformPricingConfig;
  metrics: {
    totalBusinesses: number;
    totalPharmacies: number;
    activeSubscribers: number;
    expiringSoonCount: number;
    expiredSubscriptions: number;
    pendingPaymentCount: number;
    cancelledCount: number;
    suspendedBusinesses: number;
    standardSubscribers: number;
    premiumSubscribers: number;
    basicSubscribers: number;
    professionalSubscribers: number;
    monthlyRecurringRevenueKes: number;
    annualRecurringValueKes: number;
    totalCollectedKes: number;
    failedPaymentsCount: number;
    pendingVerificationCount: number;
  };
  growthSeries: Array<{
    month: string;
    totalTenants: number;
    standardCount: number;
    premiumCount: number;
    basicCount: number;
    professionalCount: number;
    mrrKes: number;
  }>;
  tenants: TenantAccount[];
  payments: SubscriptionPaymentRecord[];
  failedOrPendingPayments: SubscriptionPaymentRecord[];
  upcomingRenewals: TenantAccount[];
  auditLogs: AdminBillingAuditEntry[];
}

export interface MpesaTransaction {
  id: string;
  checkoutRequestId: string;
  phone: string;
  amount: number;
  accountReference: string;
  purpose: 'pos_sale' | 'subscription';
  mpesaReceiptNumber?: string;
  status: 'pending' | 'completed' | 'failed';
  createdByUid?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}


export interface MpesaDarajaConfig {
  uid: string;
  stkEnabled: boolean;
  darajaEnv: 'sandbox' | 'production';
  transactionType: 'CustomerPayBillOnline' | 'CustomerBuyGoodsOnline';
  shortCode: string;
  tillNumber?: string;
  consumerKey: string;
  consumerSecret: string;
  passkey: string;
  callbackUrl: string;
  updatedAt?: unknown;
}

export interface EtimsConfig {
  uid: string;
  etimsEnabled: boolean;
  etimsEnv: 'sandbox' | 'production';
  tin: string;
  bhfId: string;
  deviceSerial: string;
  scuId: string;
  cmcKey: string;
  autoSubmitOnSale: boolean;
  updatedAt?: unknown;
}

export interface FastMoverStat {
  product: Product;
  unitsSold: number;
  revenueKes: number;
  sellableStock: number;
  nextExpiry: string | null;
  daysOfCover: number | null;
}

export type ExpenseCategory =
  | 'utilities'
  | 'logistics'
  | 'supplies'
  | 'payroll'
  | 'maintenance'
  | 'other';

export interface Expense {
  id: string;
  title: string;
  category: ExpenseCategory;
  amount: number;
  paymentMethod: 'cash' | 'mpesa' | 'bank';
  dateStr: string; // YYYY-MM-DD
  notes?: string;
  branchId?: string;
  branchName?: string;
  recordedByUid: string;
  recordedByName: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface DailyClosure {
  id: string;
  closedDate: string; // YYYY-MM-DD
  branchId?: string;
  branchName?: string;
  revenue: number;
  cogs: number;
  grossProfit: number;
  expensesTotal: number;
  netProfit: number;
  salesCount: number;
  expensesCount: number;
  notes?: string;
  closedByUid: string;
  closedByName: string;
  closedAt?: unknown;
}

export type NotificationCategory =
  | 'low_stock'
  | 'expiry'
  | 'payment_failed'
  | 'supplier_balance'
  | 'stock_adjustment'
  | 'shift_reminder'
  | 'purchase_order'
  | 'subscription_expiry';

export interface NotificationRecord {
  id: string;
  category: NotificationCategory;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  entityId?: string;
  branchId?: string;
  readByUids: string[];
  createdByUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type AuditLogCategory =
  | 'sale'
  | 'inventory'
  | 'prescription'
  | 'supplier'
  | 'branch'
  | 'staff'
  | 'reports'
  | 'settings'
  | 'billing';

export interface AuditLogEntry {
  id: string;
  action: string;
  category: AuditLogCategory;
  summary: string;
  entityId?: string;
  details?: string;
  actorUid: string;
  actorName: string;
  actorRole: StaffRole;
  branchId?: string;
  createdAt?: unknown;
}

export type FontSizePreference = 'compact' | 'standard' | 'large' | 'xlarge';
export type FontStylePreference = 'clinical' | 'modern' | 'editorial' | 'geometric';
