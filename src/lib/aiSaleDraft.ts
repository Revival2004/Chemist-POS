import { getFefoBatches } from './clinical';
import { roundQty } from './quantity';
import type {
  CartItem,
  InventoryBatch,
  Patient,
  PaymentMethod,
  Product,
} from '../types/pharmacy';

export type AiSalePaymentMethod = PaymentMethod;

export interface AiSaleDraftItem {
  productId: string;
  name?: string;
  qty: number;
}

export interface AiSaleDraft {
  items: AiSaleDraftItem[];
  customerId?: string;
  customerName?: string;
  paymentMethod?: AiSalePaymentMethod;
  discountPct?: number;
  discountKes?: number;
  cashTendered?: number;
  mode?: 'add' | 'replace';
  openCheckout?: boolean;
}

export interface PendingAiCheckoutRequest {
  id: string;
  paymentMethod?: AiSalePaymentMethod;
  cashTendered?: number;
  openCheckout: boolean;
}

export interface AiSaleCandidateProduct {
  id: string;
  name: string;
  sku: string;
  barcode?: string;
  unit: string;
  priceKes: number;
  stock: number;
}

export interface AiSaleCandidateCustomer {
  id: string;
  name: string;
  phone?: string;
  creditBalanceKes: number;
}

export interface AiSaleCandidatesPayload {
  products: AiSaleCandidateProduct[];
  customers: AiSaleCandidateCustomer[];
}

export interface ResolvedSaleDraftResult {
  nextCart: CartItem[];
  matchedCustomer?: Patient;
  addedLines: Array<{ productId: string; name: string; qty: number; lineTotalKes: number }>;
  missingItems: string[];
  warnings: string[];
  estimatedTotalKes: number;
  discountAppliedKes: number;
}

const SALE_INTENT_RE =
  /\b(sell|sale|ring up|checkout|check out|add to cart|cart|bill|charge|invoice|dispense|make a sale|create a sale|prepare a sale|serve|order for|customer wants|buy|tender|pay via|pay with|m-?pesa for|cash tendered|on credit|clear cart)\b/i;

const SALE_STOP_WORDS = new Set([
  'sell', 'sale', 'ring', 'up', 'checkout', 'check', 'out', 'add', 'to', 'cart', 'bill',
  'charge', 'invoice', 'dispense', 'make', 'create', 'prepare', 'serve', 'please', 'for',
  'with', 'and', 'the', 'via', 'using', 'pay', 'paid', 'mpesa', 'pesa', 'cash', 'card',
  'credit', 'insurance', 'discount', 'off', 'pct', 'percent', 'tender', 'tendered', 'give',
  'change', 'customer', 'patient', 'client', 'clear', 'replace', 'new', 'of', 'pcs', 'pc',
  'pack', 'packs', 'bottle', 'bottles', 'tab', 'tabs', 'tablet', 'tablets', 'box', 'boxes',
  'kg', 'g', 'ml', 'l', 'litre', 'litres', 'liter', 'liters', 'unit', 'units', 'item', 'items',
  'now', 'open', 'ready', 'total', 'kes', 'ksh', 'shillings', 'from', 'in', 'on', 'at', 'me',
]);

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s./-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value: string): string[] {
  return normalizeText(value)
    .split(' ')
    .map((t) => t.replace(/^[./-]+|[./-]+$/g, ''))
    .filter((t) => t.length >= 2 && !SALE_STOP_WORDS.has(t) && !/^\d+(\.\d+)?$/.test(t));
}

function isOneEditAway(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1 || a.length < 4 || b.length < 4) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return true;
}

export function isSaleActionQuery(question: string): boolean {
  return SALE_INTENT_RE.test(question.trim());
}

/**
 * Selects real product IDs (with live sellable FEFO stock) and matching customers
 * to send compactly to the AI ONLY when the user asks to execute or prepare a sale.
 */
export function buildSaleCandidatesPayload(params: {
  question: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  products: Product[];
  batches: InventoryBatch[];
  patients: Patient[];
}): AiSaleCandidatesPayload | undefined {
  if (!isSaleActionQuery(params.question)) return undefined;

  const recentUserText = (params.history || [])
    .filter((h) => h.role === 'user')
    .slice(-2)
    .map((h) => h.text)
    .join(' ');
  const combinedText = `${params.question} ${recentUserText}`;
  const qNorm = normalizeText(combinedText);
  const qTokens = tokenize(combinedText);

  const scoredProducts = params.products
    .filter((p) => p.active !== false)
    .map((product) => {
      const brand = normalizeText(product.brandName || '');
      const generic = normalizeText(product.genericName || '');
      const sku = normalizeText(product.sku || '');
      const barcode = normalizeText(product.barcode || '');
      const haystack = `${brand} ${generic} ${sku} ${barcode}`;
      const words = haystack.split(' ').filter((w) => w.length >= 2);

      let score = 0;
      if (brand && brand.length >= 3 && qNorm.includes(brand)) score += 120;
      if (generic && generic.length >= 4 && qNorm.includes(generic)) score += 80;
      if (sku && sku.length >= 3 && qNorm.includes(sku)) score += 150;
      if (barcode && barcode.length >= 5 && qNorm.includes(barcode)) score += 160;

      for (const tok of qTokens) {
        if (brand.includes(tok)) score += 28;
        else if (generic.includes(tok)) score += 20;
        else if (sku === tok || barcode === tok) score += 60;
        else if (words.some((w) => isOneEditAway(tok, w))) score += 14;
      }

      const fefo = getFefoBatches(product.id, params.batches);
      const stock = roundQty(fefo.reduce((sum, b) => sum + Number(b.qtyRemaining || 0), 0));
      const priceKes = Number(fefo[0]?.sellingPrice || product.defaultSellingPrice || 0);

      return {
        score,
        candidate: {
          id: product.id,
          name: product.brandName,
          sku: product.sku || '',
          ...(product.barcode ? { barcode: product.barcode } : {}),
          unit: product.unitOfMeasure || 'unit',
          priceKes: Number(priceKes.toFixed(2)),
          stock,
        } satisfies AiSaleCandidateProduct,
      };
    });

  const matchedProducts = scoredProducts
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 25)
    .map((x) => x.candidate);

  const finalProducts =
    matchedProducts.length > 0
      ? matchedProducts
      : scoredProducts
          .filter((x) => x.candidate.stock > 0)
          .slice(0, 20)
          .map((x) => x.candidate);

  const scoredCustomers = params.patients
    .map((p) => {
      const nameNorm = normalizeText(p.fullName || '');
      const phoneDigits = String(p.phone || '').replace(/\D/g, '');
      const qDigits = combinedText.replace(/\D/g, '');
      let score = 0;
      if (nameNorm && nameNorm.length >= 3 && qNorm.includes(nameNorm)) score += 100;
      if (phoneDigits.length >= 6 && qDigits.includes(phoneDigits)) score += 120;
      for (const tok of qTokens) {
        if (nameNorm.split(' ').some((part) => part === tok || (tok.length >= 3 && part.startsWith(tok)))) {
          score += 30;
        }
      }
      return {
        score,
        customer: {
          id: p.id,
          name: p.fullName,
          ...(p.phone ? { phone: p.phone } : {}),
          creditBalanceKes: Number((p.creditBalance || 0).toFixed(2)),
        } satisfies AiSaleCandidateCustomer,
      };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map((x) => x.customer);

  return {
    products: finalProducts,
    customers: scoredCustomers,
  };
}

function findProductForDraftItem(item: AiSaleDraftItem, products: Product[]): Product | undefined {
  const byId = products.find((p) => p.id === item.productId && p.active !== false);
  if (byId) return byId;

  const targetName = normalizeText(item.name || item.productId || '');
  if (!targetName) return undefined;

  return (
    products.find(
      (p) =>
        p.active !== false &&
        (normalizeText(p.brandName || '') === targetName ||
          normalizeText(p.sku || '') === targetName ||
          normalizeText(p.barcode || '') === targetName)
    ) ||
    products.find(
      (p) =>
        p.active !== false &&
        (normalizeText(p.brandName || '').includes(targetName) ||
          normalizeText(p.genericName || '') === targetName)
    )
  );
}

/**
 * Validates and allocates an AI sale draft strictly against live store stock (FEFO batches),
 * existing cart state, customer records, and discount permissions.
 */
export function resolveSaleDraftAgainstStore(params: {
  draft: AiSaleDraft;
  existingCart: CartItem[];
  products: Product[];
  batches: InventoryBatch[];
  patients: Patient[];
  canDiscount: boolean;
}): ResolvedSaleDraftResult {
  const { draft, products, batches, patients, canDiscount } = params;
  const baseCart: CartItem[] =
    draft.mode === 'replace'
      ? []
      : params.existingCart.map((c) => ({ ...c }));

  const addedLines: ResolvedSaleDraftResult['addedLines'] = [];
  const missingItems: string[] = [];
  const warnings: string[] = [];
  const touchedIndexes = new Set<number>();

  for (const rawItem of draft.items || []) {
    const requestedQty = roundQty(Number(rawItem.qty || 0));
    if (!Number.isFinite(requestedQty) || requestedQty <= 0) continue;

    const product = findProductForDraftItem(rawItem, products);
    if (!product) {
      missingItems.push(rawItem.name || rawItem.productId);
      continue;
    }

    const fefoBatches = getFefoBatches(product.id, batches);
    if (fefoBatches.length === 0) {
      missingItems.push(product.brandName);
      warnings.push(`${product.brandName} has no sellable stock in this branch.`);
      continue;
    }

    let remainingToAdd = requestedQty;
    let totalAddedForProduct = 0;
    let lineValueForProduct = 0;

    for (const batch of fefoBatches) {
      if (remainingToAdd <= 0) break;
      const existingIdx = baseCart.findIndex(
        (c) => c.product.id === product.id && c.batch.id === batch.id
      );
      const alreadyInCart = existingIdx >= 0 ? Number(baseCart[existingIdx].qty || 0) : 0;
      const avail = roundQty(Math.max(0, Number(batch.qtyRemaining || 0) - alreadyInCart));
      if (avail <= 0) continue;

      const allocate = roundQty(Math.min(remainingToAdd, avail));
      const unitPrice = Number(batch.sellingPrice || product.defaultSellingPrice || 0);

      if (existingIdx >= 0) {
        baseCart[existingIdx] = {
          ...baseCart[existingIdx],
          qty: roundQty(alreadyInCart + allocate),
          unitPrice,
        };
        touchedIndexes.add(existingIdx);
      } else {
        baseCart.push({
          product,
          batch,
          qty: allocate,
          unitPrice,
          discount: 0,
        });
        touchedIndexes.add(baseCart.length - 1);
      }

      remainingToAdd = roundQty(remainingToAdd - allocate);
      totalAddedForProduct = roundQty(totalAddedForProduct + allocate);
      lineValueForProduct += allocate * unitPrice;
    }

    if (totalAddedForProduct <= 0) {
      warnings.push(`Maximum available stock for ${product.brandName} is already in the cart.`);
      continue;
    }
    if (remainingToAdd > 0) {
      warnings.push(
        `Only ${totalAddedForProduct} ${product.unitOfMeasure || 'unit(s)'} of ${product.brandName} available (requested ${requestedQty}).`
      );
    }

    addedLines.push({
      productId: product.id,
      name: product.brandName,
      qty: totalAddedForProduct,
      lineTotalKes: Number(lineValueForProduct.toFixed(2)),
    });
  }

  // Apply optional cart-level discount strictly if user is authorized
  let discountAppliedKes = 0;
  const wantDiscountPct = Number(draft.discountPct || 0);
  const wantDiscountKes = Number(draft.discountKes || 0);
  const hasDiscountRequest =
    (Number.isFinite(wantDiscountPct) && wantDiscountPct > 0) ||
    (Number.isFinite(wantDiscountKes) && wantDiscountKes > 0);

  if (hasDiscountRequest && baseCart.length > 0) {
    if (!canDiscount) {
      warnings.push('Discount skipped: Manager or Admin authorization is required to apply discounts.');
    } else {
      const totalGross = baseCart.reduce((sum, c) => sum + Math.max(0, c.unitPrice * c.qty), 0);
      const targetDiscount =
        wantDiscountKes > 0
          ? Math.min(totalGross, wantDiscountKes)
          : Math.min(totalGross, (totalGross * Math.min(100, wantDiscountPct)) / 100);
      const clampedTarget = Number(Math.max(0, targetDiscount).toFixed(2));
      let allocated = 0;
      for (let i = 0; i < baseCart.length; i += 1) {
        const lineGross = Math.max(0, baseCart[i].unitPrice * baseCart[i].qty);
        let disc = 0;
        if (i === baseCart.length - 1) {
          disc = Math.min(lineGross, Math.max(0, Number((clampedTarget - allocated).toFixed(2))));
        } else if (totalGross > 0) {
          disc = Math.min(
            lineGross,
            Number(((lineGross / totalGross) * clampedTarget).toFixed(2))
          );
        }
        baseCart[i] = { ...baseCart[i], discount: disc };
        allocated = Number((allocated + disc).toFixed(2));
      }
      discountAppliedKes = allocated;
    }
  }

  let matchedCustomer: Patient | undefined;
  if (draft.customerId) {
    matchedCustomer = patients.find((p) => p.id === draft.customerId);
  }
  if (!matchedCustomer && draft.customerName) {
    const nameNorm = normalizeText(draft.customerName);
    if (nameNorm.length >= 2) {
      matchedCustomer =
        patients.find((p) => normalizeText(p.fullName || '') === nameNorm) ||
        patients.find((p) => normalizeText(p.fullName || '').includes(nameNorm));
    }
  }
  if (draft.paymentMethod === 'credit' && !matchedCustomer) {
    warnings.push('Select a registered customer in Checkout to complete a credit sale.');
  }

  const estimatedTotalKes = Number(
    baseCart
      .reduce((sum, c) => sum + Math.max(0, c.unitPrice * c.qty - Number(c.discount || 0)), 0)
      .toFixed(2)
  );

  return {
    nextCart: baseCart,
    matchedCustomer,
    addedLines,
    missingItems,
    warnings,
    estimatedTotalKes,
    discountAppliedKes,
  };
}
