export type IndustryId =
  | 'pharmacy'
  | 'hardware'
  | 'beauty'
  | 'dining'
  | 'mart'
  | 'fashion'
  | 'tech'
  | 'wholesale'
  | 'other';

export interface IndustryCategoryGroup {
  group: string;
  options: string[];
}

export interface IndustryCatalogConfig {
  isPharmacy: boolean;
  managerNoun: string;
  brandLabel: string;
  brandPlaceholder: string;
  genericLabel: string;
  genericPlaceholder: string;
  specLabel: string;
  specPlaceholder: string;
  manufacturerLabel: string;
  manufacturerPlaceholder: string;
  formatLabel: string;
  formatPlaceholder: string;
  strengthPlaceholder: string;
  unitPlaceholder: string;
  defaultCategory: string;
  defaultFormat: string;
  defaultUnit: string;
  defaultTaxCategory: 'exempt' | 'standard';
  exemptLabel: string;
  categoryGroups: IndustryCategoryGroup[];
}

export interface IndustryDefinition {
  id: IndustryId;
  label: string;
  parentBrand: 'INSIGHT POS';
  /** Platform-controlled product identity. Business owners cannot edit or override this value. */
  productIdentity: string;
  taglineSubtitle: string;
  primaryHex: string;
  accentHex: string;
  darkHex: string;
  topBarBgClass: string;
  badgeClass: string;
  logoGradientClass: string;
  itemNoun: string;
  itemNounPlural: string;
  customerNoun: string;
  unitOptions: string[];
  workflowHighlights: string[];
}

export const PARENT_PLATFORM_NAME = 'INSIGHT POS' as const;

export const INDUSTRY_CATALOG: Record<IndustryId, IndustryDefinition> = {
  pharmacy: {
    id: 'pharmacy',
    label: 'Pharmacy & Chemist',
    parentBrand: 'INSIGHT POS',
    productIdentity: 'INSIGHT HEALTH',
    taglineSubtitle: 'Clinical Dispensary & FEFO Pharmacy Platform',
    primaryHex: '#1565C0',
    accentHex: '#21B6D7',
    darkHex: '#102A43',
    topBarBgClass: 'bg-[#102A43] text-white border-b border-blue-900/60',
    badgeClass: 'bg-blue-500/20 text-blue-100 border border-blue-400/30',
    logoGradientClass: 'from-blue-600 to-blue-900 border-blue-500/30',
    itemNoun: 'Medicine',
    itemNounPlural: 'Medicines & Stock',
    customerNoun: 'Patient',
    unitOptions: ['Tablets', 'Capsules', 'Bottle', 'Box', 'Vial', 'Sachet', 'Tube', 'Pack'],
    workflowHighlights: ['Prescription Dispensing', 'FEFO Batch & Expiry', 'Drug Interaction Safety', 'Patient Clinical Profiles'],
  },
  hardware: {
    id: 'hardware',
    label: 'Hardware & Building Supplies',
    parentBrand: 'INSIGHT POS',
    productIdentity: 'INSIGHT HARDWARE',
    taglineSubtitle: 'Construction Materials, Tools & Bulk Unit POS',
    primaryHex: '#B45309',
    accentHex: '#F59E0B',
    darkHex: '#1E293B',
    topBarBgClass: 'bg-[#1E293B] text-white border-b border-amber-500/30',
    badgeClass: 'bg-amber-500/20 text-amber-200 border border-amber-400/30',
    logoGradientClass: 'from-amber-600 to-slate-800 border-amber-500/30',
    itemNoun: 'Hardware Item',
    itemNounPlural: 'Materials & Tools',
    customerNoun: 'Contractor / Client',
    unitOptions: ['Piece', 'Bag', 'Meter', 'Kg', 'Litre', 'Sheet', 'Roll', 'Box', 'Carton'],
    workflowHighlights: ['Measurement & Bulk Units', 'Proforma Quotations', 'Contractor Accounts', 'Bulk Tier Pricing'],
  },
  beauty: {
    id: 'beauty',
    label: 'Cosmetics & Beauty',
    parentBrand: 'INSIGHT POS',
    productIdentity: 'INSIGHT BEAUTY',
    taglineSubtitle: 'Shades, Variants, Gift Sets & Salon Retail POS',
    primaryHex: '#BE185D',
    accentHex: '#EC4899',
    darkHex: '#3B0764',
    topBarBgClass: 'bg-[#3B0764] text-white border-b border-pink-500/30',
    badgeClass: 'bg-pink-500/20 text-pink-200 border border-pink-400/30',
    logoGradientClass: 'from-pink-600 to-fuchsia-900 border-pink-500/30',
    itemNoun: 'Beauty Product',
    itemNounPlural: 'Cosmetics & Care',
    customerNoun: 'Client',
    unitOptions: ['Unit', 'Bottle', 'Jar', 'Palette', 'Set', 'Box', 'ml', 'Pack'],
    workflowHighlights: ['Shade & Variant SKU Matrix', 'Loyalty Beauty Rewards', 'Bundle & Kit Builder', 'Shelf-Life Tracking'],
  },
  dining: {
    id: 'dining',
    label: 'Restaurant & Dining',
    parentBrand: 'INSIGHT POS',
    productIdentity: 'INSIGHT DINING',
    taglineSubtitle: 'Table Service, Kitchen Orders & Split Billing POS',
    primaryHex: '#C2410C',
    accentHex: '#F97316',
    darkHex: '#27150F',
    topBarBgClass: 'bg-[#27150F] text-white border-b border-orange-500/30',
    badgeClass: 'bg-orange-500/20 text-orange-200 border border-orange-400/30',
    logoGradientClass: 'from-orange-600 to-red-900 border-orange-500/30',
    itemNoun: 'Menu Item',
    itemNounPlural: 'Menu & Ingredients',
    customerNoun: 'Guest',
    unitOptions: ['Plate', 'Serving', 'Cup', 'Bottle', 'Glass', 'Kg', 'Portion'],
    workflowHighlights: ['Dine-In Table Tickets', 'Takeaway & Delivery Queues', 'Kitchen Order Notes', 'Recipe Ingredient Depletion'],
  },
  mart: {
    id: 'mart',
    label: 'Supermarket & Minimart',
    parentBrand: 'INSIGHT POS',
    productIdentity: 'INSIGHT MART',
    taglineSubtitle: 'High-Speed Barcode Checkout & Shelf Replenishment POS',
    primaryHex: '#047857',
    accentHex: '#10B981',
    darkHex: '#064E3B',
    topBarBgClass: 'bg-[#064E3B] text-white border-b border-emerald-500/30',
    badgeClass: 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/30',
    logoGradientClass: 'from-emerald-600 to-teal-900 border-emerald-500/30',
    itemNoun: 'Grocery Item',
    itemNounPlural: 'Aisle & Shelf Stock',
    customerNoun: 'Shopper',
    unitOptions: ['Piece', 'Pack', 'Kg', 'Gram', 'Litre', 'Carton', 'Bale'],
    workflowHighlights: ['Rapid Barcode Scanning', 'Shelf Expiry Rotation', 'Multi-Pack Pricing', 'Fast Queue Recovery'],
  },
  fashion: {
    id: 'fashion',
    label: 'Boutique & Fashion',
    parentBrand: 'INSIGHT POS',
    productIdentity: 'INSIGHT FASHION',
    taglineSubtitle: 'Size, Color Variants & Seasonal Collection POS',
    primaryHex: '#4338CA',
    accentHex: '#6366F1',
    darkHex: '#1E1B4B',
    topBarBgClass: 'bg-[#1E1B4B] text-white border-b border-indigo-500/30',
    badgeClass: 'bg-indigo-500/20 text-indigo-200 border border-indigo-400/30',
    logoGradientClass: 'from-indigo-600 to-slate-900 border-indigo-500/30',
    itemNoun: 'Apparel Item',
    itemNounPlural: 'Apparel & Accessories',
    customerNoun: 'VIP Client',
    unitOptions: ['Piece', 'Pair', 'Set', 'Box'],
    workflowHighlights: ['Size & Color Matrices', 'Exchange & Return Receipts', 'Seasonal Markdown Rules', 'VIP Clienteling'],
  },
  tech: {
    id: 'tech',
    label: 'Electronics & Tech',
    parentBrand: 'INSIGHT POS',
    productIdentity: 'INSIGHT TECH',
    taglineSubtitle: 'IMEI / Serial Number Tracking & Warranty POS',
    primaryHex: '#0369A1',
    accentHex: '#06B6D4',
    darkHex: '#0C4A6E',
    topBarBgClass: 'bg-[#0C4A6E] text-white border-b border-cyan-500/30',
    badgeClass: 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/30',
    logoGradientClass: 'from-cyan-600 to-slate-900 border-cyan-500/30',
    itemNoun: 'Device / Accessory',
    itemNounPlural: 'Devices & Tech Stock',
    customerNoun: 'Buyer',
    unitOptions: ['Unit', 'Box', 'Set', 'Piece'],
    workflowHighlights: ['Serial / IMEI Number Lookup', 'Warranty Certificates', 'Repair & Accessory Upsells', 'High-Value Audit Trail'],
  },
  wholesale: {
    id: 'wholesale',
    label: 'Wholesale & Distribution',
    parentBrand: 'INSIGHT POS',
    productIdentity: 'INSIGHT WHOLESALE',
    taglineSubtitle: 'Carton Pricing, Trade Credit & Dispatch POS',
    primaryHex: '#0F766E',
    accentHex: '#14B8A6',
    darkHex: '#134E4A',
    topBarBgClass: 'bg-[#134E4A] text-white border-b border-teal-500/30',
    badgeClass: 'bg-teal-500/20 text-teal-200 border border-teal-400/30',
    logoGradientClass: 'from-teal-600 to-slate-900 border-teal-500/30',
    itemNoun: 'Wholesale SKU',
    itemNounPlural: 'Bulk Inventory',
    customerNoun: 'Trade Account',
    unitOptions: ['Carton', 'Bale', 'Crate', 'Pallet', 'Dozen', 'Kg', 'Unit'],
    workflowHighlights: ['Minimum Order & Carton Tiers', 'Proforma & Tax Invoices', 'Trade Credit Balances', 'Multi-Warehouse Dispatch'],
  },
  other: {
    id: 'other',
    label: 'General Retail & Services',
    parentBrand: 'INSIGHT POS',
    productIdentity: 'INSIGHT POS',
    taglineSubtitle: 'Universal Point of Sale & Inventory Cloud',
    primaryHex: '#334155',
    accentHex: '#6366F1',
    darkHex: '#0F172A',
    topBarBgClass: 'bg-[#0F172A] text-white border-b border-slate-700/70',
    badgeClass: 'bg-indigo-500/20 text-indigo-100 border border-indigo-400/30',
    logoGradientClass: 'from-slate-600 to-slate-900 border-slate-500/30',
    itemNoun: 'Product',
    itemNounPlural: 'Products & Stock',
    customerNoun: 'Customer',
    unitOptions: ['Unit', 'Piece', 'Pack', 'Box', 'Kg', 'Litre'],
    workflowHighlights: ['Fast Multi-Tender Checkout', 'Real-Time Stock Ledger', 'Offline Queue & Sync', 'Automated Financial Reports'],
  },
};

export const INDUSTRY_OPTIONS: IndustryDefinition[] = Object.values(INDUSTRY_CATALOG);

const NON_PHARMACY_CATALOG_CONFIGS: Record<Exclude<IndustryId, 'pharmacy'>, IndustryCatalogConfig> = {
  hardware: {
    isPharmacy: false,
    managerNoun: 'Manager',
    brandLabel: 'Product / Material Name *',
    brandPlaceholder: 'e.g. Bamburi Power Plus Cement',
    genericLabel: 'Specification / Variant *',
    genericPlaceholder: 'e.g. 42.5N Portland Cement, 50kg',
    specLabel: 'Material / Grade',
    specPlaceholder: 'e.g. Gauge 28 / Galvanized Steel',
    manufacturerLabel: 'Brand / Manufacturer',
    manufacturerPlaceholder: 'e.g. Bamburi / Mabati Rolling Mills',
    formatLabel: 'Type & Size / Gauge',
    formatPlaceholder: 'Bag',
    strengthPlaceholder: '50kg',
    unitPlaceholder: 'Bag',
    defaultCategory: 'Cement & Aggregates',
    defaultFormat: 'Piece',
    defaultUnit: 'Piece',
    defaultTaxCategory: 'standard',
    exemptLabel: 'VAT Exempt (0%)',
    categoryGroups: [
      {
        group: 'Construction Materials',
        options: ['Cement & Aggregates', 'Iron Sheets & Roofing', 'Timber & Plywood', 'Nails & Fasteners', 'Bricks & Blocks'],
      },
      {
        group: 'Plumbing & Electrical',
        options: ['Pipes & Plumbing', 'Electrical & Wiring', 'Switches & Lighting', 'Water Tanks & Pumps'],
      },
      {
        group: 'Tools & Finishes',
        options: ['Hand & Power Tools', 'Paint & Finishes', 'Adhesives & Sealants', 'Safety Gear & PPE', 'Locks & Hinges'],
      },
    ],
  },
  beauty: {
    isPharmacy: false,
    managerNoun: 'Manager',
    brandLabel: 'Product Name *',
    brandPlaceholder: 'e.g. Velvet Matte Foundation',
    genericLabel: 'Shade / Variant / Line *',
    genericPlaceholder: 'e.g. Warm Honey #340',
    specLabel: 'Key Benefit / Formula',
    specPlaceholder: 'e.g. SPF 15 · Oil-Free',
    manufacturerLabel: 'Brand / House',
    manufacturerPlaceholder: 'e.g. L’Oréal / Maybelline',
    formatLabel: 'Format & Volume',
    formatPlaceholder: 'Bottle',
    strengthPlaceholder: '30ml',
    unitPlaceholder: 'Unit',
    defaultCategory: 'Skincare',
    defaultFormat: 'Bottle',
    defaultUnit: 'Unit',
    defaultTaxCategory: 'standard',
    exemptLabel: 'VAT Exempt (0%)',
    categoryGroups: [
      { group: 'Cosmetics & Skin', options: ['Skincare', 'Makeup & Foundations', 'Lip & Eye Care', 'Sunscreen & Serums'] },
      { group: 'Hair & Fragrance', options: ['Hair Care & Oils', 'Wigs & Extensions', 'Perfumes & Mists', 'Body Care & Lotions'] },
      { group: 'Salon & Sets', options: ['Nail Care', 'Beauty Tools & Brushes', 'Gift Sets & Kits'] },
    ],
  },
  dining: {
    isPharmacy: false,
    managerNoun: 'Manager',
    brandLabel: 'Menu Item / Ingredient Name *',
    brandPlaceholder: 'e.g. Nyama Choma Platter',
    genericLabel: 'Prep / Portion Description *',
    genericPlaceholder: 'e.g. Grilled beef with ugali & kachumbari',
    specLabel: 'Recipe / Dietary Notes',
    specPlaceholder: 'e.g. Spicy · Halal · Gluten-Free',
    manufacturerLabel: 'Kitchen Station',
    manufacturerPlaceholder: 'e.g. Grill / Bar / Bakery',
    formatLabel: 'Serving & Size',
    formatPlaceholder: 'Plate',
    strengthPlaceholder: 'Regular',
    unitPlaceholder: 'Plate',
    defaultCategory: 'Main Courses',
    defaultFormat: 'Plate',
    defaultUnit: 'Plate',
    defaultTaxCategory: 'standard',
    exemptLabel: 'VAT Exempt (0%)',
    categoryGroups: [
      { group: 'Food Menu', options: ['Starters & Sides', 'Main Courses', 'Grill & Specials', 'Fast Food & Snacks', 'Desserts & Bakery'] },
      { group: 'Beverages', options: ['Hot Drinks', 'Fresh Juices & Smoothies', 'Soft Drinks & Water', 'Mocktails & Cocktails'] },
      { group: 'Kitchen Stock', options: ['Fresh Produce', 'Meat & Poultry', 'Dry Ingredients', 'Takeaway Packaging'] },
    ],
  },
  mart: {
    isPharmacy: false,
    managerNoun: 'Manager',
    brandLabel: 'Product Name *',
    brandPlaceholder: 'e.g. Pembe Maize Meal',
    genericLabel: 'Variant / Pack Size *',
    genericPlaceholder: 'e.g. Fortified White Maize Flour, 2kg',
    specLabel: 'Aisle / Shelf Tag',
    specPlaceholder: 'e.g. Aisle 2 — Dry Goods',
    manufacturerLabel: 'Brand / Supplier',
    manufacturerPlaceholder: 'e.g. Pembe / Bidco / Brookside',
    formatLabel: 'Pack Type & Size',
    formatPlaceholder: 'Pack',
    strengthPlaceholder: '2kg',
    unitPlaceholder: 'Piece',
    defaultCategory: 'Groceries & Staples',
    defaultFormat: 'Pack',
    defaultUnit: 'Piece',
    defaultTaxCategory: 'standard',
    exemptLabel: 'VAT Exempt (0% — Zero-Rated/Basic)',
    categoryGroups: [
      { group: 'Food & Pantry', options: ['Groceries & Staples', 'Dairy & Chilled', 'Beverages & Water', 'Snacks & Confectionery', 'Bakery & Breakfast'] },
      { group: 'Home & Personal', options: ['Household & Detergents', 'Personal Care', 'Baby Care', 'Stationery & General'] },
    ],
  },
  fashion: {
    isPharmacy: false,
    managerNoun: 'Manager',
    brandLabel: 'Garment / Item Name *',
    brandPlaceholder: 'e.g. Slim Fit Chino Trousers',
    genericLabel: 'Color / Size Variant *',
    genericPlaceholder: 'e.g. Navy Blue · Size 32',
    specLabel: 'Fabric / Material',
    specPlaceholder: 'e.g. 98% Cotton, 2% Elastane',
    manufacturerLabel: 'Label / Designer',
    manufacturerPlaceholder: 'e.g. Zara / Studio Collection',
    formatLabel: 'Style & Size',
    formatPlaceholder: 'Piece',
    strengthPlaceholder: 'M / 32',
    unitPlaceholder: 'Piece',
    defaultCategory: 'Menswear',
    defaultFormat: 'Piece',
    defaultUnit: 'Piece',
    defaultTaxCategory: 'standard',
    exemptLabel: 'VAT Exempt (0%)',
    categoryGroups: [
      { group: 'Apparel', options: ['Menswear', 'Womenswear', 'Kids & Baby', 'Activewear & Denim'] },
      { group: 'Footwear & Extras', options: ['Shoes & Sneakers', 'Bags & Leather', 'Jewelry & Watches', 'Accessories & Belts'] },
    ],
  },
  tech: {
    isPharmacy: false,
    managerNoun: 'Manager',
    brandLabel: 'Device / Product Name *',
    brandPlaceholder: 'e.g. Samsung Galaxy A15',
    genericLabel: 'Model / Storage / Variant *',
    genericPlaceholder: 'e.g. SM-A155F · 128GB · Black',
    specLabel: 'Serial / Specs / Warranty',
    specPlaceholder: 'e.g. 12-Month Warranty · Dual SIM',
    manufacturerLabel: 'Brand / OEM',
    manufacturerPlaceholder: 'e.g. Samsung / Apple / HP',
    formatLabel: 'Type & Spec',
    formatPlaceholder: 'Unit',
    strengthPlaceholder: '128GB',
    unitPlaceholder: 'Unit',
    defaultCategory: 'Smartphones & Tablets',
    defaultFormat: 'Unit',
    defaultUnit: 'Unit',
    defaultTaxCategory: 'standard',
    exemptLabel: 'VAT Exempt (0%)',
    categoryGroups: [
      { group: 'Devices', options: ['Smartphones & Tablets', 'Laptops & Computers', 'Audio & Wearables', 'TVs & Monitors'] },
      { group: 'Accessories & Parts', options: ['Chargers & Cables', 'Cases & Screen Guards', 'Networking & Storage', 'Spares & Repairs'] },
    ],
  },
  wholesale: {
    isPharmacy: false,
    managerNoun: 'Manager',
    brandLabel: 'Wholesale SKU Name *',
    brandPlaceholder: 'e.g. Cooking Oil 20L Jerrycan',
    genericLabel: 'Pack / Carton Spec *',
    genericPlaceholder: 'e.g. Carton of 12 x 1L',
    specLabel: 'MOQ / Pallet Spec',
    specPlaceholder: 'e.g. Min 5 Cartons',
    manufacturerLabel: 'Manufacturer / Distributor',
    manufacturerPlaceholder: 'e.g. Bidco / East Africa Breweries',
    formatLabel: 'Bulk Unit & Weight',
    formatPlaceholder: 'Carton',
    strengthPlaceholder: '12x1L',
    unitPlaceholder: 'Carton',
    defaultCategory: 'Fast-Moving Goods',
    defaultFormat: 'Carton',
    defaultUnit: 'Carton',
    defaultTaxCategory: 'standard',
    exemptLabel: 'VAT Exempt (0%)',
    categoryGroups: [
      { group: 'Bulk Categories', options: ['Fast-Moving Goods', 'Beverages & Cases', 'Dry Staples & Bales', 'Industrial Supplies', 'Hardware & Packaging'] },
    ],
  },
  other: {
    isPharmacy: false,
    managerNoun: 'Manager',
    brandLabel: 'Product / Service Name *',
    brandPlaceholder: 'e.g. Wireless Mouse',
    genericLabel: 'Variant / Description *',
    genericPlaceholder: 'e.g. 2.4GHz USB Receiver · Matte Black',
    specLabel: 'Specification / Notes',
    specPlaceholder: 'e.g. Standard retail grade',
    manufacturerLabel: 'Brand / Supplier',
    manufacturerPlaceholder: 'e.g. Logitech / Generic',
    formatLabel: 'Format & Size',
    formatPlaceholder: 'Unit',
    strengthPlaceholder: 'Standard',
    unitPlaceholder: 'Unit',
    defaultCategory: 'General Merchandise',
    defaultFormat: 'Unit',
    defaultUnit: 'Unit',
    defaultTaxCategory: 'standard',
    exemptLabel: 'VAT Exempt (0%)',
    categoryGroups: [
      { group: 'Catalog', options: ['General Merchandise', 'Accessories', 'Consumables', 'Services & Fees'] },
    ],
  },
};

export function getIndustryCatalogConfig(
  industryId: IndustryId,
  pharmacyFallbackGroups: IndustryCategoryGroup[] = []
): IndustryCatalogConfig {
  if (industryId === 'pharmacy') {
    return {
      isPharmacy: true,
      managerNoun: 'Pharmacist',
      brandLabel: 'Brand Name *',
      brandPlaceholder: 'e.g. Panadol Advance',
      genericLabel: 'Generic / INN Name *',
      genericPlaceholder: 'e.g. Paracetamol',
      specLabel: 'Active Ingredient',
      specPlaceholder: 'e.g. Paracetamol 500mg',
      manufacturerLabel: 'Manufacturer / Lab',
      manufacturerPlaceholder: 'e.g. Cosmos / GSK',
      formatLabel: 'Dosage Form & Strength',
      formatPlaceholder: 'Tablet',
      strengthPlaceholder: '500mg',
      unitPlaceholder: 'Strip (10s)',
      defaultCategory: 'OTC & Pain',
      defaultFormat: 'Tablet',
      defaultUnit: 'Strip (10s)',
      defaultTaxCategory: 'exempt',
      exemptLabel: 'VAT Exempt (0% — Essential Meds)',
      categoryGroups: pharmacyFallbackGroups,
    };
  }
  return NON_PHARMACY_CATALOG_CONFIGS[industryId] || NON_PHARMACY_CATALOG_CONFIGS.other;
}

export function normalizeIndustryId(value?: string | null): IndustryId {
  if (!value) return 'pharmacy';
  const clean = value.trim().toLowerCase() as IndustryId;
  return clean in INDUSTRY_CATALOG ? clean : 'pharmacy';
}

export const WEIGHTED_AVG_PRICING_INDUSTRIES: ReadonlySet<IndustryId> = new Set<IndustryId>([
  'other', // General Retail & Services
  'hardware', // Hardware & Building Supplies
  'beauty', // Cosmetics & Beauty
  'dining', // Restaurant & Dining
]);

/**
 * Advanced Inventory Price Management (weighted average buying price, purchase & selling
 * price history, valuation reports, and Excel exports) is enabled ONLY for General Retail,
 * Hardware, Beauty, and Restaurant workspaces.
 */
export function supportsWeightedAvgInventoryPricing(industryId?: string | null): boolean {
  return WEIGHTED_AVG_PRICING_INDUSTRIES.has(normalizeIndustryId(industryId));
}

export function resolveIndustryDefinition(value?: string | null): IndustryDefinition {
  return INDUSTRY_CATALOG[normalizeIndustryId(value)];
}

export function getIndustryCategoryGroups(
  industryId: IndustryId,
  pharmacyFallbackGroups: string[] = []
): string[] {
  if (industryId === 'pharmacy') return pharmacyFallbackGroups;
  const cfg = NON_PHARMACY_CATALOG_CONFIGS[industryId] || NON_PHARMACY_CATALOG_CONFIGS.other;
  return cfg.categoryGroups.map((g) => g.group);
}

export function getIndustryCategoryGroup(
  category: string | undefined,
  industryId: IndustryId,
  pharmacyFallbackResolver?: (cat?: string) => string
): string {
  if (industryId === 'pharmacy') {
    return pharmacyFallbackResolver ? pharmacyFallbackResolver(category) : 'Medicine';
  }
  const clean = (category || '').trim().toLowerCase();
  const cfg = NON_PHARMACY_CATALOG_CONFIGS[industryId] || NON_PHARMACY_CATALOG_CONFIGS.other;
  if (clean) {
    for (const grp of cfg.categoryGroups) {
      if (
        grp.group.toLowerCase() === clean ||
        grp.options.some((opt) => opt.toLowerCase() === clean)
      ) {
        return grp.group;
      }
    }
  }
  return category?.trim() || cfg.categoryGroups[0]?.group || 'General';
}

export function getIndustryPreviewSample(industryId: IndustryId): {
  title: string;
  subtitle: string;
  price: string;
} {
  switch (industryId) {
    case 'pharmacy':
      return {
        title: 'Augmentin 625mg Duo Tablets',
        subtitle: 'Amoxicillin / Clavulanic Acid · 625mg · Medicine · Rx Required · Exempt',
        price: 'KSh 1,250.00',
      };
    case 'hardware':
      return {
        title: 'Bamburi Power Plus Cement 50kg',
        subtitle: '42.5N Portland Cement · Construction Materials · VAT 16%',
        price: 'KSh 850.00',
      };
    case 'beauty':
      return {
        title: 'Velvet Matte Foundation 30ml',
        subtitle: 'Warm Honey #340 · Skincare & Makeup · VAT 16%',
        price: 'KSh 1,800.00',
      };
    case 'dining':
      return {
        title: 'Nyama Choma Platter',
        subtitle: 'Grilled beef with ugali & kachumbari · Main Courses',
        price: 'KSh 1,450.00',
      };
    case 'mart':
      return {
        title: 'Pembe Maize Meal 2kg',
        subtitle: 'Fortified White Maize Flour · Groceries & Staples',
        price: 'KSh 185.00',
      };
    case 'fashion':
      return {
        title: 'Slim Fit Chino Trousers',
        subtitle: 'Navy Blue · Size 32 · Menswear · VAT 16%',
        price: 'KSh 2,400.00',
      };
    case 'tech':
      return {
        title: 'Samsung Galaxy A15 128GB',
        subtitle: 'SM-A155F · Dual SIM · 12-Month Warranty · VAT 16%',
        price: 'KSh 22,500.00',
      };
    case 'wholesale':
      return {
        title: 'Cooking Oil Carton (12 x 1L)',
        subtitle: 'Fast-Moving Goods · MOQ 5 Cartons · VAT 16%',
        price: 'KSh 3,240.00',
      };
    default:
      return {
        title: 'Wireless Optical Mouse',
        subtitle: '2.4GHz USB Receiver · Matte Black · Accessories',
        price: 'KSh 950.00',
      };
  }
}

