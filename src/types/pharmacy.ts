export type StaffRole = 'admin' | 'pharmacist' | 'cashier';
export type TaxCategory = 'exempt' | 'standard';
export type BatchStatus = 'active' | 'quarantined' | 'expired';
export type RxStatus = 'pending' | 'verified' | 'dispensed' | 'cancelled';
export type SaleStatus = 'completed' | 'partially_returned' | 'refunded';
export type PaymentMethod = 'cash' | 'mpesa' | 'card' | 'insurance';
export type PoStatus = 'draft' | 'ordered' | 'received' | 'cancelled';
export type AdjustmentReason = 'expired_writeoff' | 'damaged' | 'recount' | 'return_restock';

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
  photoUrlMax: 65000,
} as const;

export interface StaffMember {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  role: StaffRole;
  active: boolean;
  ppbLicense?: string;
  inviteCode?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StaffInvite {
  id: string;
  inviteCode: string;
  email: string;
  displayName: string;
  role: StaffRole;
  ppbLicense?: string;
  status: 'pending' | 'claimed' | 'revoked';
  invitedByUid: string;
  invitedByName: string;
  claimedByUid?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type AutoReportCadence = 'on_eod_close' | 'daily_scheduled' | 'both';

export interface StoreSettings {
  pharmacyName: string;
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
  lastAutoReportDate?: string;
  updatedByUid?: string;
  updatedAt?: unknown;
}

export interface Product {
  id: string;
  sku: string;
  barcode?: string;
  brandName: string;
  genericName: string;
  category: string;
  dosageForm: string;
  strength?: string;
  unitOfMeasure: string;
  isRxRequired: boolean;
  isControlled: boolean;
  drugClass?: string;
  interactionTags: string[];
  taxCategory: TaxCategory;
  reorderLevel: number;
  defaultSellingPrice: number;
  photoUrl?: string;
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
  poId?: string;
  status: BatchStatus;
  createdByUid?: string;
  receivedAt?: unknown;
  updatedAt?: unknown;
}

export interface Patient {
  id: string;
  fullName: string;
  phone: string;
  dateOfBirth?: string;
  gender: 'Female' | 'Male' | 'Other';
  insuranceProvider?: string;
  insuranceMemberNo?: string;
  allergies: string[];
  chronicConditions: string[];
  notes?: string;
  createdByUid?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PrescriptionItem {
  productId: string;
  drugName: string;
  dosageInstructions: string;
  durationDays: number;
  qtyPrescribed: number;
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
  vatAmount: number;
  lineTotal: number;
  dosageLabel?: string;
}

export interface PaymentSplit {
  method: PaymentMethod;
  amount: number;
  reference?: string;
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
  items: SaleItem[];
  subtotal: number;
  discountTotal: number;
  vatTotal: number;
  exemptTotal: number;
  grandTotal: number;
  payments: PaymentSplit[];
  status: SaleStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Shift {
  id: string;
  staffUid: string;
  staffName: string;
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
  unitCost: number;
  lineTotal: number;
}

export interface PurchaseOrder {
  id: string;
  poNumber: string;
  supplierId: string;
  supplierName: string;
  items: PurchaseOrderItem[];
  totalCost: number;
  expectedDate?: string;
  notes?: string;
  status: PoStatus;
  createdByUid?: string;
  createdAt?: unknown;
  receivedAt?: unknown;
  updatedAt?: unknown;
}

export interface StockAdjustment {
  id: string;
  productId: string;
  productName: string;
  batchId: string;
  batchNumber: string;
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

export type PlanTier = 'trial' | 'basic' | 'pro';

export interface SubscriptionPlan {
  plan: PlanTier;
  monthlyPriceKes: number;
  status: 'active' | 'trialing' | 'past_due';
  billingEmail: string;
  mpesaPhone?: string;
  lastPaymentRef?: string;
  nextBillingDate: string;
  updatedByUid?: string;
  updatedAt?: unknown;
}

export interface BillingInvoice {
  id: string;
  invoiceNumber: string;
  plan: 'basic' | 'pro';
  amountKes: number;
  paymentMethod: 'mpesa' | 'paystack' | 'card' | 'bank';
  mpesaRef?: string;
  phone?: string;
  billingEmail: string;
  status: 'paid' | 'pending';
  createdByUid?: string;
  createdAt?: unknown;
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
  consumerKey: string;
  consumerSecret: string;
  passkey: string;
  callbackUrl: string;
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
  recordedByUid: string;
  recordedByName: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface DailyClosure {
  id: string;
  closedDate: string; // YYYY-MM-DD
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

export type FontSizePreference = 'compact' | 'standard' | 'large' | 'xlarge';
export type FontStylePreference = 'clinical' | 'modern' | 'editorial' | 'geometric';
