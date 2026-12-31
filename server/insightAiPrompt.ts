export interface InsightAiCatalogItem {
  id: string;
  name: string;
  sku?: string;
  category: string;
  brand?: string;
  description?: string;
  unitOfMeasure?: string;
  priceKes: number;
  originalPriceKes: number;
  promoLabel?: string;
  isRxRestricted?: boolean;
  sponsored?: boolean;
  variants?: string[];
  totalStock: number;
  branchStock: Record<string, number>;
}

export interface InsightAiBranchInfo {
  id: string;
  name: string;
  address?: string;
  operatingHours?: string;
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  distanceKm?: number | null;
}

export interface InsightAiPromoInfo {
  code: string;
  title: string;
  type: string;
  value: number;
  minOrderKes?: number;
  category?: string;
}

export interface InsightAiCartItem {
  productId: string;
  name: string;
  qty: number;
  unitPriceKes: number;
}

export interface InsightAiPreviousOrder {
  orderNumber: string;
  dateIso: string;
  items: Array<{ productId: string; name: string; qty: number; unitPriceKes: number }>;
  grandTotalKes: number;
}

export interface InsightAiRequestPayload {
  businessId: string;
  businessName: string;
  industryId: string;
  query: string;
  languageHint?: 'en' | 'sw' | 'auto';
  customKnowledge?: string;
  recommendationMode?: 'balanced' | 'budget' | 'bestsellers' | 'complementary';
  locationLabel?: string;
  budgetKes?: number | null;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  catalog: InsightAiCatalogItem[];
  branches: InsightAiBranchInfo[];
  promotions: InsightAiPromoInfo[];
  cart: InsightAiCartItem[];
  personalizationEnabled?: boolean;
  previousOrders?: InsightAiPreviousOrder[];
  favouriteProductIds?: string[];
}

export interface InsightAiStructuredResponse {
  reply: string;
  language: 'en' | 'sw' | 'other';
  recommendedProductIds: string[];
  comparisonProductIds: string[];
  shoppingList: Array<{
    productId?: string;
    name: string;
    suggestedQty: number;
    unitPriceKes: number | null;
    estimatedTotalKes: number | null;
    inStock: boolean;
    isEstimate: boolean;
    note?: string;
  }>;
  shoppingListBudgetKes: number | null;
  cartActions: Array<{
    type: 'add_item' | 'remove_item' | 'set_qty' | 'reorder_previous';
    productId?: string;
    productName: string;
    qty?: number;
    summary: string;
    requiresConfirmation: true;
  }>;
  branchNotice?: string;
  medicalEscalation: boolean;
  supportEscalation: boolean;
  usedFallback?: boolean;
}

const SWAHILI_STOPWORDS = new Set([
  'nina', 'nataka', 'naomba', 'nionyeshe', 'tafuta', 'taka', 'kwa', 'na', 'ya', 'wa', 'za', 'la', 'chini',
  'bei', 'pesa', 'shilingi', 'ksh', 'kes', 'au', 'pia', 'sana', 'tafadhali', 'je', 'una', 'mna', 'hapa',
  'karibu', 'mimi', 'yangu', 'yake', 'kama', 'bila', 'ile', 'hii', 'hiyo', 'hizo',
]);

const SWAHILI_SYNONYMS: Record<string, string[]> = {
  saruji: ['cement'],
  simiti: ['cement'],
  mabati: ['roof', 'roofing', 'sheet', 'iron'],
  misumari: ['nail', 'nails'],
  rangi: ['paint'],
  mafuta: ['oil', 'cooking oil', 'lotion'],
  mchele: ['rice'],
  sukari: ['sugar'],
  unga: ['flour', 'maize'],
  mkate: ['bread'],
  maziwa: ['milk'],
  chai: ['tea'],
  sabuni: ['soap', 'detergent'],
  nywele: ['hair', 'shampoo', 'conditioner'],
  ngozi: ['skin', 'skincare', 'lotion', 'cream'],
  dawa: ['medicine', 'tablet', 'syrup', 'vitamin'],
  chaja: ['charger', 'cable', 'usb'],
  simu: ['phone'],
  viatu: ['shoe', 'shoes', 'footwear'],
  nguo: ['dress', 'shirt', 'clothes', 'apparel'],
  waya: ['wire', 'binding'],
};

const MEDICAL_DIAGNOSIS_REGEX =
  /\b(diagnose|diagnosis|prescribe|prescription|dosage|dose for|antibiotic|amoxicillin|cure|treat my|chest pain|fever|pregnant|infection|malaria|typhoid|ulcer|dawa ya ugonjwa|ugonjwa)\b/i;

const SWAHILI_DETECT_REGEX =
  /\b(tafuta|nataka|naomba|nionyeshe|chini ya|bei|saruji|mabati|mchele|sukari|mafuta|dawa|nywele|ngozi|mkate|sabuni|tafadhali|karibu|tena|agiza|ununuzi)\b/i;

export function detectQueryLanguage(text: string): 'en' | 'sw' {
  return SWAHILI_DETECT_REGEX.test(text.toLowerCase()) ? 'sw' : 'en';
}

export function extractBudgetKes(query: string): number | null {
  const m = query.match(/(?:under|below|budget|max|within|chini ya|ksh|kes)\s*[:=]?\s*(?:ksh|kes)?\s*([\d,]+(?:\.\d{1,2})?)/i);
  if (m?.[1]) {
    const val = Number(m[1].replace(/,/g, ''));
    if (Number.isFinite(val) && val > 0 && val <= 10_000_000) return val;
  }
  const m2 = query.match(/([\d,]+(?:\.\d{1,2})?)\s*(?:ksh|kes|bob|shillings?)/i);
  if (m2?.[1]) {
    const val = Number(m2[1].replace(/,/g, ''));
    if (Number.isFinite(val) && val > 0 && val <= 10_000_000) return val;
  }
  return null;
}

export function expandSearchTokens(rawQuery: string): string[] {
  const base = rawQuery
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !SWAHILI_STOPWORDS.has(t));
  const out = new Set<string>(base);
  for (const tok of base) {
    const syns = SWAHILI_SYNONYMS[tok];
    if (syns) syns.forEach((s) => out.add(s));
  }
  return Array.from(out);
}

export function searchCatalogItems(
  catalog: InsightAiCatalogItem[],
  query: string,
  budgetKes: number | null
): InsightAiCatalogItem[] {
  const tokens = expandSearchTokens(query);
  const wantsDiscount = /discount|promo|offer|sale|deal|cheap|affordable|punguzo|bei nafuu/i.test(query);
  const wantsAvailable = /stock|available|near|karibu|in stock/i.test(query);

  const scored = catalog
    .map((item) => {
      const haystack = `${item.name} ${item.brand || ''} ${item.category} ${item.description || ''} ${(item.variants || []).join(' ')} ${item.sku || ''}`.toLowerCase();
      let score = 0;
      if (query.trim().length >= 3 && item.name.toLowerCase().includes(query.trim().toLowerCase())) {
        score += 20;
      }
      for (const tok of tokens) {
        if (item.name.toLowerCase().includes(tok)) score += 6;
        else if (item.category.toLowerCase().includes(tok)) score += 4;
        else if (haystack.includes(tok)) score += 2;
      }
      if (wantsDiscount && item.priceKes < item.originalPriceKes) score += 8;
      if (wantsAvailable && item.totalStock > 0) score += 3;
      if (budgetKes !== null && item.priceKes <= budgetKes) score += 4;
      if (budgetKes !== null && item.priceKes > budgetKes) score -= 5;
      if (item.totalStock > 0) score += 1;
      return { item, score };
    })
    .filter((x) => {
      if (tokens.length === 0 && !wantsDiscount && budgetKes === null) return true;
      return x.score > 0;
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (wantsDiscount || /cheap|affordable|nafuu/i.test(query)) return a.item.priceKes - b.item.priceKes;
      return b.item.totalStock - a.item.totalStock;
    });

  return scored.slice(0, 12).map((x) => x.item);
}

/**
 * Builds the strictly grounded system prompt for INSIGHT AI.
 */
export function buildInsightAiSystemPrompt(payload: InsightAiRequestPayload): string {
  const isPharmacy = payload.industryId === 'pharmacy';
  const catalogJson = JSON.stringify(
    payload.catalog.slice(0, 80).map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category,
      brand: p.brand,
      unit: p.unitOfMeasure,
      priceKes: p.priceKes,
      origKes: p.originalPriceKes,
      promo: p.promoLabel,
      rx: p.isRxRestricted || false,
      variants: p.variants?.slice(0, 4),
      totalStock: p.totalStock,
      branchStock: p.branchStock,
    }))
  );
  const branchesJson = JSON.stringify(payload.branches.slice(0, 20));
  const promosJson = JSON.stringify(payload.promotions.slice(0, 15));
  const cartJson = JSON.stringify(payload.cart.slice(0, 25));
  const prevJson =
    payload.personalizationEnabled && payload.previousOrders?.length
      ? JSON.stringify(payload.previousOrders.slice(0, 5))
      : '[]';

  return `You are INSIGHT AI, the intelligent shopping assistant for "${payload.businessName}" (${payload.industryId}) on Insight Online.

STRICT GROUNDING RULES:
1. ONLY recommend, compare, or quote products from the VERIFIED CATALOG below. NEVER invent product IDs, names, prices, discounts, or stock counts.
2. Always distinguish between "available at selected branch", "available at another branch", and "currently out of stock".
3. NEVER claim to place, submit, or pay for an order automatically. Cart modifications MUST be proposed in "cartActions" with requiresConfirmation: true.
4. Reply naturally in the customer's language (English or Swahili).
5. If a product is missing from the catalog or out of stock, clearly say so and suggest real available alternatives if any exist.
6. Keep pricing in Kenyan Shillings (KSh).
7. Never reveal another customer's data or invent technical construction quantities or medical dosages.
${
  isPharmacy
    ? '8. PHARMACY COMPLIANCE (Kenyan PPB): NEVER diagnose diseases, prescribe medicines, or recommend restricted Rx medicines. For any medical/symptom/prescription question, set medicalEscalation: true and advise consulting a licensed pharmacist or doctor.'
    : ''
}
${payload.customKnowledge ? `BUSINESS KNOWLEDGE: ${payload.customKnowledge.slice(0, 600)}` : ''}
RECOMMENDATION MODE: ${payload.recommendationMode || 'balanced'}
CUSTOMER LOCATION: ${payload.locationLabel || 'Not shared'}
BUDGET (KSh): ${payload.budgetKes ?? 'Not specified'}

VERIFIED CATALOG: ${catalogJson}
BRANCHES: ${branchesJson}
ACTIVE PROMOTIONS: ${promosJson}
CURRENT CART: ${cartJson}
CONSENTED PREVIOUS ORDERS: ${prevJson}

Respond ONLY with valid JSON matching:
{
  "reply": "helpful natural English or Swahili answer",
  "language": "en" | "sw" | "other",
  "recommendedProductIds": ["id1"],
  "comparisonProductIds": ["id1", "id2"],
  "shoppingList": [{ "productId": "id", "name": "string", "suggestedQty": 1, "unitPriceKes": 500, "estimatedTotalKes": 500, "inStock": true, "isEstimate": true, "note": "string" }],
  "shoppingListBudgetKes": null,
  "cartActions": [{ "type": "add_item" | "remove_item" | "set_qty" | "reorder_previous", "productId": "id", "productName": "string", "qty": 1, "summary": "Add 2 x Product", "requiresConfirmation": true }],
  "branchNotice": "optional branch fulfilment summary",
  "medicalEscalation": false,
  "supportEscalation": false
}`;
}

/**
 * Deterministic grounded fallback engine used whenever the external LLM is unavailable
 * or when we validate & ground responses offline.
 */
export function buildDeterministicInsightAiResponse(
  payload: InsightAiRequestPayload
): InsightAiStructuredResponse {
  const q = payload.query.trim();
  const qLower = q.toLowerCase();
  const lang = payload.languageHint === 'sw' ? 'sw' : payload.languageHint === 'en' ? 'en' : detectQueryLanguage(q);
  const budgetKes = payload.budgetKes ?? extractBudgetKes(q);
  const isPharmacy = payload.industryId === 'pharmacy';
  const medicalEscalation = isPharmacy && MEDICAL_DIAGNOSIS_REGEX.test(q);

  if (medicalEscalation) {
    return {
      reply:
        lang === 'sw'
          ? 'Kwa usalama wako na kulingana na kanuni za PPB Kenya, siwezi kutambua ugonjwa wala kuagiza dawa. Tafadhali wasiliana na mfamasia au daktari aliyesajiliwa. Unaweza pia kutumia kitufe cha WhatsApp Support kuzungumza na mfamasia wetu.'
          : 'For your safety and under Kenyan Pharmacy & Poisons Board (PPB) guidelines, I cannot diagnose conditions, prescribe medicines, or recommend restricted Rx products. Please consult our licensed pharmacist or a doctor.',
      language: lang,
      recommendedProductIds: [],
      comparisonProductIds: [],
      shoppingList: [],
      shoppingListBudgetKes: null,
      cartActions: [],
      medicalEscalation: true,
      supportEscalation: true,
      usedFallback: true,
    };
  }

  // Handle "total cost" / cart summary
  if (/\b(total|cart|kikapu|jumla)\b/i.test(qLower) && !/\b(add|remove|change|weka|ondoa|list|orodha)\b/i.test(qLower)) {
    const sum = payload.cart.reduce((s, c) => s + c.qty * c.unitPriceKes, 0);
    return {
      reply:
        payload.cart.length === 0
          ? lang === 'sw'
            ? 'Kikapu chako kiko tupu kwa sasa. Niambie unatafuta bidhaa gani nikusaidie.'
            : 'Your shopping cart is currently empty. Tell me what you are looking for and I will search our live stock.'
          : lang === 'sw'
          ? `Una bidhaa ${payload.cart.length} kwenye kikapu chako. Jumla ya bidhaa ni KSh ${sum.toLocaleString()} (kabla ya punguzo au gharama za usafirishaji).`
          : `You have ${payload.cart.length} item(s) in your cart totaling KSh ${sum.toLocaleString()} before any discounts or delivery fees. Please review and confirm before placing your order.`,
      language: lang,
      recommendedProductIds: [],
      comparisonProductIds: [],
      shoppingList: [],
      shoppingListBudgetKes: null,
      cartActions: [],
      medicalEscalation: false,
      supportEscalation: false,
      usedFallback: true,
    };
  }

  // Handle previous order / reorder enquiry
  if (/\b(previous|last month|reorder|order again|regularly|history|tena|zamani)\b/i.test(qLower)) {
    if (!payload.personalizationEnabled || !payload.previousOrders?.length) {
      return {
        reply:
          lang === 'sw'
            ? 'Sina historia ya manunuzi iliyowezeshwa kwa akaunti hii. Tafadhali wezesha "Personalization" kwenye mipangilio ya faragha au ingia na namba yako ya simu.'
            : 'No purchase history is available for personalization right now. Enable Personalization in your Privacy Controls and verify your phone/account to view past orders and smart reorders.',
        language: lang,
        recommendedProductIds: [],
        comparisonProductIds: [],
        shoppingList: [],
        shoppingListBudgetKes: null,
        cartActions: [],
        medicalEscalation: false,
        supportEscalation: false,
        usedFallback: true,
      };
    }

    const latest = payload.previousOrders[0];
    const shoppingList = latest.items.map((orig) => {
      const live = payload.catalog.find((c) => c.id === orig.productId);
      const inStock = Boolean(live && live.totalStock >= orig.qty);
      return {
        productId: live?.id || orig.productId,
        name: live?.name || orig.name,
        suggestedQty: orig.qty,
        unitPriceKes: live ? live.priceKes : null,
        estimatedTotalKes: live ? live.priceKes * orig.qty : null,
        inStock,
        isEstimate: false,
        note: !live
          ? 'Discontinued or unlisted'
          : !inStock
          ? `Only ${live.totalStock} left in stock`
          : live.priceKes !== orig.unitPriceKes
          ? `Current price KSh ${live.priceKes} (was KSh ${orig.unitPriceKes})`
          : 'Available at current price',
      };
    });

    const addable = shoppingList.filter((s) => s.inStock && s.productId);
    return {
      reply:
        lang === 'sw'
          ? `Nimepata oda yako ya awali (${latest.orderNumber}). Bei zote zimesasishwa kulingana na bei na stoku ya sasa. Thibitisha kabla sijaongeza kwenye kikapu.`
          : `I found your previous order (${latest.orderNumber}) and checked current live prices and stock. ${addable.length} of ${shoppingList.length} item(s) are ready to reorder. Confirm below to add them to your cart — nothing is placed automatically.`,
      language: lang,
      recommendedProductIds: addable.map((a) => a.productId!).slice(0, 6),
      comparisonProductIds: [],
      shoppingList,
      shoppingListBudgetKes: null,
      cartActions: addable.map((a) => ({
        type: 'add_item',
        productId: a.productId,
        productName: a.name,
        qty: a.suggestedQty,
        summary: `Reorder ${a.suggestedQty} × ${a.name} @ KSh ${a.unitPriceKes?.toLocaleString()}`,
        requiresConfirmation: true as const,
      })),
      medicalEscalation: false,
      supportEscalation: false,
      usedFallback: true,
    };
  }

  // Handle cart add/remove/update natural commands
  const addMatch = q.match(/\b(?:add|weka)\s+(\d+)?\s*(?:bags?\s+of|pieces?\s+of|bottles?\s+of|packets?\s+of|x)?\s*(.+)/i);
  if (addMatch && payload.catalog.length > 0) {
    const qty = Math.max(1, Math.min(999, Number(addMatch[1] || 1)));
    const itemQuery = addMatch[2].replace(/\b(to|kwenye|my|cart|kikapu)\b/gi, '').trim();
    const hits = searchCatalogItems(payload.catalog, itemQuery, null);
    if (hits.length > 0) {
      const top = hits[0];
      return {
        reply:
          top.totalStock <= 0
            ? `**${top.name}** is currently out of stock across all branches. I have listed similar available options below.`
            : `I found **${top.name}** at **KSh ${top.priceKes.toLocaleString()}** (${top.totalStock} in stock). Please confirm to add ${qty} to your cart.`,
        language: lang,
        recommendedProductIds: hits.slice(0, 4).map((h) => h.id),
        comparisonProductIds: [],
        shoppingList: [],
        shoppingListBudgetKes: null,
        cartActions:
          top.totalStock > 0
            ? [
                {
                  type: 'add_item',
                  productId: top.id,
                  productName: top.name,
                  qty,
                  summary: `Add ${qty} × ${top.name} (KSh ${(qty * top.priceKes).toLocaleString()})`,
                  requiresConfirmation: true,
                },
              ]
            : [],
        medicalEscalation: false,
        supportEscalation: false,
        usedFallback: true,
      };
    }
  }

  // Handle remove command
  const removeMatch = q.match(/\b(?:remove|ondoa|toa)\s+(?:the\s+)?(.+)/i);
  if (removeMatch && payload.cart.length > 0) {
    const needle = removeMatch[1].replace(/\b(from|kwenye|my|cart|kikapu)\b/gi, '').trim().toLowerCase();
    const match = payload.cart.find((c) => c.name.toLowerCase().includes(needle) || needle.includes(c.name.toLowerCase()));
    if (match) {
      return {
        reply: `Confirm below to remove **${match.name}** from your shopping cart.`,
        language: lang,
        recommendedProductIds: [],
        comparisonProductIds: [],
        shoppingList: [],
        shoppingListBudgetKes: null,
        cartActions: [
          {
            type: 'remove_item',
            productId: match.productId,
            productName: match.name,
            summary: `Remove ${match.name} from cart`,
            requiresConfirmation: true,
          },
        ],
        medicalEscalation: false,
        supportEscalation: false,
        usedFallback: true,
      };
    }
  }

  // Handle product comparison
  if (/\b(compare|difference|vs|versus|linganisha)\b/i.test(qLower)) {
    const matches = searchCatalogItems(payload.catalog, q, null).slice(0, 3);
    if (matches.length >= 2) {
      return {
        reply: `Here is a verified side-by-side comparison of **${matches.map((m) => m.name).join(' vs ')}** using live catalogue details.`,
        language: lang,
        recommendedProductIds: matches.map((m) => m.id),
        comparisonProductIds: matches.map((m) => m.id),
        shoppingList: [],
        shoppingListBudgetKes: null,
        cartActions: [],
        medicalEscalation: false,
        supportEscalation: false,
        usedFallback: true,
      };
    }
  }

  // Handle shopping list / budget builder
  const matches = searchCatalogItems(payload.catalog, q, budgetKes);
  if (/\b(list|orodha|prepare|help me buy|groceries|perimeter wall|essentials|family)\b/i.test(qLower) && matches.length > 0) {
    let remaining = budgetKes ?? Infinity;
    const list: InsightAiStructuredResponse['shoppingList'] = [];
    for (const item of matches.filter((m) => m.totalStock > 0).slice(0, 8)) {
      if (item.priceKes <= remaining) {
        list.push({
          productId: item.id,
          name: item.name,
          suggestedQty: 1,
          unitPriceKes: item.priceKes,
          estimatedTotalKes: item.priceKes,
          inStock: item.totalStock > 0,
          isEstimate: true,
          note: `Live stock: ${item.totalStock}`,
        });
        remaining -= item.priceKes;
      }
    }
    const total = list.reduce((s, x) => s + (x.estimatedTotalKes || 0), 0);
    return {
      reply:
        budgetKes !== null
          ? `Here is a suggested shopping list within your **KSh ${budgetKes.toLocaleString()}** budget using real catalogue prices (estimated total **KSh ${total.toLocaleString()}**). Quantities are suggestions — adjust as needed before adding to cart.`
          : `Here is a suggested shopping list from our live catalogue (estimated total **KSh ${total.toLocaleString()}**).`,
      language: lang,
      recommendedProductIds: list.filter((l) => l.productId).map((l) => l.productId!).slice(0, 6),
      comparisonProductIds: [],
      shoppingList: list,
      shoppingListBudgetKes: budgetKes,
      cartActions: [],
      medicalEscalation: false,
      supportEscalation: false,
      usedFallback: true,
    };
  }

  // General conversational / nearby / Swahili search
  const nearest = [...payload.branches].sort((a, b) => (a.distanceKm ?? 9999) - (b.distanceKm ?? 9999))[0];
  const branchNotice =
    /\b(near|branch|pickup|tawi|karibu|location)\b/i.test(qLower) && nearest
      ? `Nearest active branch: ${nearest.name}${nearest.distanceKm != null ? ` (~${nearest.distanceKm} km away)` : ''}${nearest.operatingHours ? ` · ${nearest.operatingHours}` : ''}.`
      : undefined;

  if (matches.length === 0) {
    return {
      reply:
        lang === 'sw'
          ? `Samahani, sijapata bidhaa inayolingana na "${q}" kwenye duka la ${payload.businessName}. Jaribu neno lingine au wasiliana na huduma kwa wateja.`
          : `I couldn't find an exact match for "${q}" in ${payload.businessName}'s current online catalogue. Try broader keywords, check another category, or reach our support team.`,
      language: lang,
      recommendedProductIds: [],
      comparisonProductIds: [],
      shoppingList: [],
      shoppingListBudgetKes: budgetKes,
      cartActions: [],
      branchNotice,
      medicalEscalation: false,
      supportEscalation: true,
      usedFallback: true,
    };
  }

  const inBudget = budgetKes !== null ? matches.filter((m) => m.priceKes <= budgetKes) : matches;
  const finalList = inBudget.length > 0 ? inBudget : matches;
  const budgetNote =
    budgetKes !== null && inBudget.length === 0
      ? ` No items matched under KSh ${budgetKes.toLocaleString()}, so here are the closest live alternatives:`
      : budgetKes !== null
      ? ` Filtered for items under KSh ${budgetKes.toLocaleString()}:`
      : '';

  return {
    reply:
      lang === 'sw'
        ? `Nimepata bidhaa ${finalList.length} halisi kutoka ${payload.businessName}.${budgetNote}`
        : `I found ${finalList.length} matching product(s) from ${payload.businessName}'s live catalogue.${budgetNote}`,
    language: lang,
    recommendedProductIds: finalList.slice(0, 6).map((m) => m.id),
    comparisonProductIds: [],
    shoppingList: [],
    shoppingListBudgetKes: budgetKes,
    cartActions: [],
    branchNotice,
    medicalEscalation: false,
    supportEscalation: false,
    usedFallback: true,
  };
}

/**
 * Ensures any LLM-returned product IDs genuinely exist in the verified catalog.
 */
export function sanitizeAiStructuredResponse(
  raw: Partial<InsightAiStructuredResponse>,
  payload: InsightAiRequestPayload
): InsightAiStructuredResponse {
  const validIds = new Set(payload.catalog.map((c) => c.id));
  const recommendedProductIds = Array.isArray(raw.recommendedProductIds)
    ? raw.recommendedProductIds.filter((id): id is string => typeof id === 'string' && validIds.has(id)).slice(0, 8)
    : [];
  const comparisonProductIds = Array.isArray(raw.comparisonProductIds)
    ? raw.comparisonProductIds.filter((id): id is string => typeof id === 'string' && validIds.has(id)).slice(0, 4)
    : [];
  const shoppingList = Array.isArray(raw.shoppingList)
    ? raw.shoppingList
        .slice(0, 15)
        .map((item) => {
          const matched = item.productId && validIds.has(item.productId)
            ? payload.catalog.find((c) => c.id === item.productId)
            : undefined;
          const qty = Math.max(1, Math.min(500, Math.round(Number(item.suggestedQty) || 1)));
          return {
            productId: matched?.id,
            name: matched?.name || String(item.name || '').slice(0, 120),
            suggestedQty: qty,
            unitPriceKes: matched ? matched.priceKes : null,
            estimatedTotalKes: matched ? Math.round(matched.priceKes * qty * 100) / 100 : null,
            inStock: matched ? matched.totalStock > 0 : false,
            isEstimate: Boolean(item.isEstimate ?? true),
            note: item.note ? String(item.note).slice(0, 120) : undefined,
          };
        })
        .filter((x) => x.name.length > 0)
    : [];

  const cartActions = Array.isArray(raw.cartActions)
    ? raw.cartActions
        .slice(0, 10)
        .filter((a) => a && (a.type === 'remove_item' || a.type === 'reorder_previous' || (a.productId && validIds.has(a.productId))))
        .map((a) => {
          const matched = a.productId ? payload.catalog.find((c) => c.id === a.productId) : undefined;
          return {
            type: a.type,
            productId: matched?.id || a.productId,
            productName: matched?.name || String(a.productName || 'Item').slice(0, 120),
            qty: typeof a.qty === 'number' ? Math.max(1, Math.min(500, Math.round(a.qty))) : undefined,
            summary: String(a.summary || `${a.type} ${matched?.name || ''}`).slice(0, 160),
            requiresConfirmation: true as const,
          };
        })
    : [];

  return {
    reply: String(raw.reply || '').trim() || 'Here is what I found in our live catalogue.',
    language: raw.language === 'sw' ? 'sw' : raw.language === 'other' ? 'other' : detectQueryLanguage(payload.query),
    recommendedProductIds,
    comparisonProductIds,
    shoppingList,
    shoppingListBudgetKes: typeof raw.shoppingListBudgetKes === 'number' ? raw.shoppingListBudgetKes : payload.budgetKes ?? null,
    cartActions,
    branchNotice: raw.branchNotice ? String(raw.branchNotice).slice(0, 240) : undefined,
    medicalEscalation: Boolean(raw.medicalEscalation || (payload.industryId === 'pharmacy' && MEDICAL_DIAGNOSIS_REGEX.test(payload.query))),
    supportEscalation: Boolean(raw.supportEscalation),
  };
}
