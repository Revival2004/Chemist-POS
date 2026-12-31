export type SystemNavTarget =
  | 'home'
  | 'pos'
  | 'inventory'
  | 'prescriptions'
  | 'patients'
  | 'requested'
  | 'suppliers'
  | 'shifts'
  | 'analytics'
  | 'billing'
  | 'settings';

export interface SystemGuidePageEntry {
  id: SystemNavTarget;
  title: string;
  roles: string;
  planNote?: string;
  summary: string;
  keyFeatures: string[];
  howTo: string[];
}

export const SYSTEM_GUIDE_PAGES: SystemGuidePageEntry[] = [
  {
    id: 'home',
    title: 'Dashboard',
    roles: 'All active staff',
    summary: 'Main home overview showing today’s business activity, quick action shortcuts, and alerts.',
    keyFeatures: [
      'Live daily sales, receipts, and active branch overview',
      'Quick launch buttons to New Sale, Inventory, Customers, Reports, and Requested Goods',
      'Branch switcher in the top area (multi-branch Premium accounts)',
      'Low-stock and expiry notification bell in the header',
    ],
    howTo: [
      'Tap any quick action tile or sidebar item to jump straight to that workflow.',
      'Use the clearly visible Back button at the top of any sub-page (or Home button) to return quickly.',
    ],
  },
  {
    id: 'pos',
    title: 'New Sale (POS)',
    roles: 'Cashier, Pharmacist/Manager, Owner/Admin',
    summary: 'Fast point-of-sale checkout terminal for cash, M-Pesa, card, insurance, split payments, and customer credit (Lipa Pole Pole).',
    keyFeatures: [
      'Product search bar with live camera Barcode Scanner button ("Scan")',
      'Fractions and decimals support: type values like 0.25, 0.5, 1.5, 1/2, or 3/4 directly in the cart quantity box, or tap quick ¼, ½, and ¾ buttons on cart lines and inside the Batch Picker (+¼, +½, +¾)',
      'Automatic FEFO (First Expired, First Out) batch selection with manual Batch Picker',
      'M-Pesa STK Push, Till/Paybill C2B auto-match feed, Cash, Card, Insurance, and split tender payments',
      'Credit / Lipa Pole Pole checkout (assign a customer first, then select Credit payment)',
      'Cart discounts and Customer Loyalty point redemption (Premium)',
      'Optional KRA eTIMS Buyer PIN and automatic receipt printing',
      'Load verified prescriptions straight into cart (Pharmacy industry)',
    ],
    howTo: [
      'To sell a fraction/decimal: add the product to the cart, then type 0.5, 1.25, 1/2, or 3/4 in the quantity box, OR tap the ¼, ½, ¾ quick buttons next to the +/- stepper. Stock deducts accurately to 3 decimal places.',
      'To scan a barcode: tap the Scan button in the POS search bar, point your camera (or upload a photo / type the code), and matching items add straight to the cart.',
      'To sell on credit (Lipa Pole Pole): select the customer in the POS cart, choose Credit as the payment method, and complete checkout to post the balance to the Debtor Book Ledger.',
    ],
  },
  {
    id: 'inventory',
    title: 'Inventory / Products',
    roles: 'Pharmacist/Manager, Owner/Admin, Accountant',
    summary: 'Complete product catalog, bulk CSV/Excel import, live physical stocktake, batch/lot & expiry management, decimal stock adjustments, categories, barcode scanning, and AI package scanning.',
    keyFeatures: [
      'Bulk Import CSV / Excel ("Import CSV" button in toolbar): download a template CSV, upload a .csv file or paste cells straight from Excel/Google Sheets, preview new/updated/skipped/invalid rows, choose skip or update for duplicates, and auto-create opening stock batches (decimals supported)',
      'Live Physical Stocktake / Cycle Count ("Stocktake" button in toolbar): count shelves batch-by-batch with live barcode scanning or decimal/fraction input (e.g. 2.5, 1/2), see real-time unit & KSh cost variances, filter Uncounted/Variance rows, pre-fill matching items, and apply adjustments in one click',
      'Full decimal & fraction support (to 3 decimal places) across receiving new batches, editing batches, stock adjustments, and inter-branch transfers',
      'Barcode Scanner camera button inside the Inventory search bar and inside the Barcode field in Add/Edit Product',
      'Product Package Scanner ("Scan Package" button in toolbar and inside Add/Edit Product modal): snap or upload a package photo to auto-fill brand name, generic/type, active ingredient, manufacturer, barcode, category, pack form, size/strength, unit, batch number, and expiry date, plus option to save the photo as the product image',
      'Add Category option directly inside the Category Group filter bar and inside the Add/Edit Product Category dropdown (saved per business type)',
      'Batch/lot tracking with expiry dates, cost price, selling price, quarantine/active status, and low-stock reorder levels',
      'Stock adjustments and branch-to-branch stock transfers',
    ],
    howTo: [
      'To bulk import products from Excel or CSV: open Inventory, tap "Import CSV", click "Template CSV" for a sample file, upload your .csv (or switch to "Paste from Excel / Sheets" and paste cells with headers), preview the rows, choose whether to skip or update duplicates, and tap Import.',
      'To run a physical stocktake: open Inventory, tap "Stocktake", search or tap "Scan" to find each item, enter physical counts (decimals and fractions like 1.5 or 1/2 work), review the Variance and Cost Impact summary, pick a reason (Physical Stock Recount, Damaged, or Expired Write-Off), and click Apply Adjustments.',
      'To receive or adjust decimal stock: open Receive New Batch, Edit Batch, Stock Adjustment, or Transfer Batch and enter any decimal quantity (e.g. 0.5, 12.25, -0.75).',
      'To add a new category: open Inventory, then click the Add Category button in the Category filter bar OR inside the Add/Edit Product form next to the Category dropdown.',
      'To scan a product package: open Inventory, tap "Scan Package" (or open Add Product and tap "Scan Package"), capture/upload a clear front photo, review the extracted fields, optionally tick "Also use this photo as the product image", and tap "Fill Details".',
      'To scan a barcode: tap the camera icon inside the search bar. Existing items open for editing; unknown barcodes start a new product pre-filled with that barcode.',
      'To receive new stock batches: inspect a product or open the Add Batch modal (if you just scanned a package with batch/expiry dates, they pre-fill automatically).',
    ],
  },
  {
    id: 'prescriptions',
    title: 'Prescriptions',
    roles: 'Cashier, Pharmacist/Manager, Owner/Admin (Pharmacy businesses only)',
    summary: 'Clinical prescription queue to record, verify, and dispense prescriptions directly to the POS checkout.',
    keyFeatures: [
      'Create and manage patient prescriptions with dosage instructions',
      'Track pending, partially dispensed, and completed statuses',
      'One-click send to POS cart for accurate dispensing',
    ],
    howTo: [
      'Open Prescriptions, select a pending prescription, verify the items, and tap Dispense to load the items into New Sale.',
    ],
  },
  {
    id: 'patients',
    title: 'Customers / Patients',
    roles: 'Cashier, Pharmacist/Manager, Owner/Admin',
    summary: 'Customer profiles, loyalty balances, purchase history, and the Debtor Book Ledger (Lipa Pole Pole).',
    keyFeatures: [
      'Debtor Book Ledger (Lipa Pole Pole): view customers with outstanding credit balances, credit limits, and partial payment history',
      'Record partial or full debt repayments (Cash, M-Pesa, etc.) that immediately reduce the customer’s balance',
      'Customer loyalty points, tiers (Bronze/Silver/Gold), and lifetime spend',
      'Phone, email, KRA PIN, notes, and (for pharmacies) allergies/chronic conditions',
    ],
    howTo: [
      'To open the Debtor Book Ledger: go to Customers, then click the "Ledger" button (or open any customer and view their "Credit Balance" card).',
      'To record a Lipa Pole Pole repayment: open the customer’s Ledger, enter the amount paid and payment method, and save.',
      'To set or update a credit limit: edit the customer profile and enter their allowed Credit Limit in KSh.',
    ],
  },
  {
    id: 'requested',
    title: 'Requested Goods',
    roles: 'All active staff (all business types)',
    summary: 'Track products customers asked for that are currently out of stock or not yet stocked.',
    keyFeatures: [
      'Available across every business industry and pinned as "Requests" in the mobile bottom bar',
      'Record item name, category, quantity requested, urgency (Low/Normal/High), customer phone/name, and notes',
      'Status workflow: Pending -> Ordered -> Stocked -> Notified',
      'Increment request count when multiple customers ask for the same item',
    ],
    howTo: [
      'Open Requested Goods (or tap "Requests" on the bottom bar on mobile), tap Add Request, enter the item name and urgency, and update the status as you order and restock it.',
    ],
  },
  {
    id: 'suppliers',
    title: 'Suppliers & Purchases',
    roles: 'Pharmacist/Manager, Owner/Admin, Accountant',
    summary: 'Supplier directory, Purchase Orders (POs), stock receiving into batches, partial deliveries, and supplier payment ledger.',
    keyFeatures: [
      'Manage supplier contacts, lead times, and outstanding balances',
      'Create Purchase Orders manually or directly from restock suggestions / AI Advisor "Draft PO"',
      'Receive partial or full deliveries straight into Inventory batches',
      'Log supplier payments and track open balances',
    ],
    howTo: [
      'To create a Purchase Order: go to Suppliers & Purchases, create a new PO, choose a supplier and items, and click Receive when stock arrives to add batches automatically.',
    ],
  },
  {
    id: 'shifts',
    title: 'Sales History & Shifts',
    roles: 'All active staff',
    summary: 'Register shift open/close cash-up audits, past sales receipts, reprints, and partial/full refunds.',
    keyFeatures: [
      'Open Shift with opening float and Close Shift with counted cash variance audit (Shift Management is Premium)',
      'Browse and search completed, partially returned, and refunded receipts',
      'Reprint receipts and view KRA eTIMS fiscalization status',
      'Process partial or full returns/refunds (restores exact decimal stock back to the original batch)',
    ],
    howTo: [
      'To open a shift: click "Open Shift" in the top bar (or press Shift+O) and enter your opening float.',
      'To reprint or refund a sale: open Sales History, find the receipt, and choose Print Receipt or Process Return.',
    ],
  },
  {
    id: 'analytics',
    title: 'Reports & Analytics',
    roles: 'Pharmacist/Manager, Owner/Admin, Accountant',
    summary: 'Comprehensive business intelligence suite covering sales, P&L, products, expiry, purchases, customers, staff, payment reconciliation, multi-branch, Google Sheets, and AI Business Advisor.',
    keyFeatures: [
      'Overview & Insights: KPI cards, Revenue vs Gross Profit chart, Tender Mix, Smart Business Insights (Premium), and quick "Open AI Advisor" button',
      'AI Advisor (Premium): Executive Brief with Health Score, prioritized highlights, action plan, restock focus with "Draft PO", and interactive Q&A chat',
      'Sales Reports, Profit & Financial (P&L, Operating Expenses, End-of-Day close), Product Performance, Inventory & Expiry, Purchases & Suppliers, Customers, Staff & Shifts, Payment Reconciliation, Multi-Branch, and Google Sheets tabs',
      'Export PDF & Excel (.xls) (Premium), CSV export, Print, and Email report directly',
    ],
    howTo: [
      'To log an operating expense or close End-of-Day: open Reports & Analytics and use "Add Expense" or "End the Day" in the top controls bar.',
      'To run the AI Business Advisor: open Reports & Analytics -> AI Advisor (or tap the AI Guide button in the top header from any page).',
    ],
  },
  {
    id: 'billing',
    title: 'Billing & Plans',
    roles: 'Owner/Admin, Accountant',
    summary: 'Manage Standard vs Premium subscription plans, billing cycles, M-Pesa/Paystack payments, invoices, and priority support.',
    keyFeatures: [
      'Compare Standard Plan (single branch, core POS & inventory) vs Premium Plan (AI Business Advisor, Smart Insights, P&L, multi-branch, loyalty, shift cash-up, advanced PDF/Excel exports, priority support)',
      'Pay via M-Pesa STK Push, manual M-Pesa reference, or Paystack',
      'View billing invoices and renewal countdown reminders',
    ],
    howTo: [
      'To upgrade to Premium: open Billing & Plans, choose the Premium Plan and billing cycle (Monthly/Annual), and complete payment with M-Pesa or Paystack.',
    ],
  },
  {
    id: 'settings',
    title: 'Settings',
    roles: 'Owner/Admin (some display preferences available to staff)',
    summary: 'System configuration with a top Search settings bar and quick-filter chips (M-Pesa, Email, VAT, eTIMS, Loyalty, Font, Staff, Branches, Theme).',
    keyFeatures: [
      'Search settings bar with clickable quick-filter chips to jump straight to any setting without losing unsaved edits',
      'Business Name & Owner Name',
      'Theme (Light/Dark mode) & Plan summary',
      'Font Size & Typography Style (Compact, Standard, Large, Extra Large)',
      'Android Fullscreen App (PWA install) & Offline Mode controls',
      'M-Pesa Daraja & STK Push credentials (with setup guide modal)',
      'KRA eTIMS Fiscalization (OSCU / VSCU) settings',
      'Store Profile & VAT, industry type, business logo, receipt footer, daily revenue goal, low-stock/expiry alert thresholds, Loyalty points rules, and Auto Email Reports (with active provider status & "Send Test Email" button)',
      'Staff & Onboarding invite codes and role assignments',
      'All Onboarded Emails directory (Admin)',
      'Branches management (Admin)',
      'Security & Operations Audit Log (Admin)',
    ],
    howTo: [
      'To find any setting fast: open Settings and type a keyword (like "email", "VAT", "M-Pesa", "loyalty", or "branch") in the Search settings bar, or tap one of the quick chips.',
      'To test email sending: open Settings, search "Email", and click "Send Test Email" inside the Store Profile / Auto Email section.',
      'To invite staff: open Settings, search "Staff", create an invite code with their email and role, and share the onboarding link/code.',
      'To add a new branch: open Settings, search "Branches", and click Add Branch (Premium multi-branch).',
    ],
  },
];

export const ALLOWED_NAV_TARGETS: SystemNavTarget[] = SYSTEM_GUIDE_PAGES.map((p) => p.id);

export const NAV_TARGET_LABELS: Record<SystemNavTarget, string> = SYSTEM_GUIDE_PAGES.reduce(
  (acc, page) => {
    acc[page.id] = page.title;
    return acc;
  },
  {} as Record<SystemNavTarget, string>
);

export function formatSystemMapForPrompt(): string {
  return SYSTEM_GUIDE_PAGES.map((p) => {
    const lines = [
      `[${p.id}] ${p.title} (Access: ${p.roles})`,
      `Summary: ${p.summary}`,
      `Features: ${p.keyFeatures.join(' | ')}`,
      `How-To: ${p.howTo.join(' | ')}`,
    ];
    return lines.join('\n');
  }).join('\n\n');
}
