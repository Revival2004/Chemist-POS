import {
  ALLOWED_NAV_TARGETS,
  formatSystemMapForPrompt,
  NAV_TARGET_LABELS,
  type SystemNavTarget,
} from '../src/lib/systemGuideKnowledge.ts';
import type {
  AiSaleDraft,
  AiSaleDraftItem,
  AiSalePaymentMethod,
} from '../src/lib/aiSaleDraft.ts';

import type {
  AiActionPayload,
  AiActionType,
  AiProductReportRequest,
} from '../src/lib/aiActions.ts';

export interface AdvisorIntentFlags {
  isNavOrHowTo: boolean;
  isCatalogBrowse: boolean;
  isFinancialOrOverview: boolean;
  isSaleIntent: boolean;
  isActionIntent: boolean;
  isReportIntent: boolean;
  hasMatchedProducts: boolean;
  includeSystemMap: boolean;
  includeFullCatalog: boolean;
  includeFinancialDetails: boolean;
}

const SALE_INTENT_RE =
  /\b(sell|sale|ring up|checkout|check out|add to cart|cart|bill|charge|invoice|dispense|make a sale|create a sale|prepare a sale|serve|order for|customer wants|buy|tender|pay via|pay with|m-?pesa for|cash tendered|on credit)\b/i;

const ACTION_INTENT_RE =
  /\b(add|create|new|register|save|insert|record|log|edit|update|change|rename|set|adjust|write ?off|damage|damaged|recount|restock|receive|delete|remove|archive|deactivate|drop|clear|hold|park|mark|ordered|stocked|notified|cancel|purchase order|\bpo\b|expense|spent|paid|repay|repayment|supplier|customer|patient|request|requested|unavailable|dark mode|light mode|theme|open shift|shift|daraja|etims|kra|smtp|resend|paystack|api key|secret|passkey|tin|role|invite|password|pin)\b/i;

const REPORT_INTENT_RE =
  /\b(report|table|tabled|tabular|ledger|statement|timeline|audit|history|activity|breakdown|timestamp|timestamps|export|csv|print)\b/i;

const NAV_HOWTO_RE =
  /\b(where|how|setup|set up|configure|enable|disable|button|tab|page|menu|navigate|go to|open|find|access|permission|role|plan|upgrade|billing|subscription|m-?pesa|daraja|stk|till|paybill|etims|kra|email|smtp|resend|scanner|scan|camera|fraction|decimal|printer|receipt|barcode|shift|stocktake|password|pin|login|sign in|invite|staff|user|theme|dark|offline|backup|export|csv|pdf|guide|tutorial|feature|work|use)\b/i;

const CATALOG_BROWSE_RE =
  /\b(out of stock|low stock|reorder|restock|catalog|catalogue|all products|all items|category|categories|list|cheapest|expensive|price list|prices|price of|sku|barcode|what do we (have|sell|stock)|inventory summary|stock count|stock list|how many (products|items|skus)|zero stock|empty stock|running low|slow mov|fast mov|dead stock)\b/i;

const FINANCIAL_OVERVIEW_RE =
  /\b(revenue|sales|profit|margin|expense|expenses|cogs|net|gross|cash|card|credit|debt|debtor|debtors|owe|owing|balance|customer|customers|expir|expiry|expiring|batch|batches|branch|branches|today|yesterday|week|month|period|goal|target|summary|overview|health|performance|basket|refund|refunds|discount|discounts|request|requested|unavailable|top|best|worst|tender|payment|po|purchase order|supplier)\b/i;

export function classifyAdvisorIntent(
  question: string,
  hasMatchedProducts: boolean,
  hasSaleCandidates = false,
  hasActionContext = false
): AdvisorIntentFlags {
  const q = question.trim();
  const isSaleIntent = SALE_INTENT_RE.test(q) || hasSaleCandidates;
  const isActionIntent = ACTION_INTENT_RE.test(q) || hasActionContext;
  const isReportIntent = REPORT_INTENT_RE.test(q);
  const isNavOrHowTo = NAV_HOWTO_RE.test(q);
  const isCatalogBrowse = CATALOG_BROWSE_RE.test(q);
  const isFinancialOrOverview = FINANCIAL_OVERVIEW_RE.test(q);

  const isPureNav =
    isNavOrHowTo &&
    !isCatalogBrowse &&
    !isFinancialOrOverview &&
    !hasMatchedProducts &&
    !isSaleIntent &&
    !isActionIntent &&
    !isReportIntent;
  const isPureProduct =
    (hasMatchedProducts || isSaleIntent || isReportIntent) && !isCatalogBrowse && !isNavOrHowTo;

  const includeSystemMap =
    (isNavOrHowTo && !isSaleIntent) ||
    (!hasMatchedProducts && !isCatalogBrowse && !isFinancialOrOverview && !isSaleIntent && !isActionIntent && !isReportIntent);
  const includeFullCatalog =
    isCatalogBrowse ||
    (!isPureNav && !isPureProduct && !isFinancialOrOverview && !isSaleIntent && !isActionIntent);
  const includeFinancialDetails = !isPureNav && !isSaleIntent;

  return {
    isNavOrHowTo,
    isCatalogBrowse,
    isFinancialOrOverview,
    isSaleIntent,
    isActionIntent,
    isReportIntent,
    hasMatchedProducts,
    includeSystemMap,
    includeFullCatalog,
    includeFinancialDetails,
  };
}

function cleanCell(value: unknown, maxLen = 48): string {
  return String(value ?? '')
    .replace(/[\r\n|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Encodes the inventory catalogue in a compact pipe-separated table instead of
 * verbose repeated JSON keys (~60-70% fewer prompt tokens & faster TTFT).
 */
export function formatCompactCatalog(
  inventoryCatalog: unknown,
  options?: { includeProducts?: boolean; maxProducts?: number }
): string {
  if (!inventoryCatalog || typeof inventoryCatalog !== 'object') return '';
  const cat = inventoryCatalog as {
    totalProducts?: number;
    activeProducts?: number;
    outOfStockCount?: number;
    lowStockCount?: number;
    truncated?: boolean;
    categories?: Array<{
      category?: string;
      skuCount?: number;
      outOfStockCount?: number;
      lowStockCount?: number;
      stockRetailValueKes?: number;
    }>;
    products?: Array<{
      name?: string;
      generic?: string;
      sku?: string;
      barcode?: string;
      category?: string;
      unit?: string;
      stock?: number;
      priceKes?: number;
      costKes?: number;
      reorder?: number;
      status?: string;
      active?: boolean;
    }>;
  };

  const lines: string[] = [
    `Summary: total=${cat.totalProducts ?? 0} active=${cat.activeProducts ?? 0} out=${cat.outOfStockCount ?? 0} low=${cat.lowStockCount ?? 0}${cat.truncated ? ' (partial list)' : ''}`,
  ];

  if (Array.isArray(cat.categories) && cat.categories.length > 0) {
    lines.push('Categories (name|skus|out|low|retailValKSh):');
    for (const c of cat.categories.slice(0, 25)) {
      lines.push(
        `${cleanCell(c.category, 32)}|${c.skuCount ?? 0}|${c.outOfStockCount ?? 0}|${c.lowStockCount ?? 0}|${Math.round(Number(c.stockRetailValueKes || 0))}`
      );
    }
  }

  const includeProducts = options?.includeProducts !== false;
  const maxProducts = options?.maxProducts ?? 220;
  if (includeProducts && Array.isArray(cat.products) && cat.products.length > 0) {
    const sorted = [...cat.products].sort((a, b) => {
      const rank = (s?: string) => (s === 'out' ? 0 : s === 'low' ? 1 : 2);
      return rank(a.status) - rank(b.status);
    });
    const slice = sorted.slice(0, maxProducts);
    lines.push(`Products (${slice.length}/${cat.products.length}, cols: name|generic|sku|cat|stock/reorder|price|cost|status):`);
    for (const p of slice) {
      const statusFlag = p.active === false ? 'inactive' : p.status || 'ok';
      const costStr = p.costKes !== undefined ? String(Math.round(Number(p.costKes))) : '';
      lines.push(
        [
          cleanCell(p.name, 42),
          cleanCell(p.generic, 28),
          cleanCell(p.sku, 18),
          cleanCell(p.category, 20),
          `${Number(p.stock ?? 0)}/${Number(p.reorder ?? 0)}`,
          String(Math.round(Number(p.priceKes ?? 0))),
          costStr,
          statusFlag,
        ].join('|')
      );
    }
  }

  return lines.join('\n').slice(0, 28_000);
}

function formatCompactSaleCandidates(saleCandidates: unknown): string {
  if (!saleCandidates || typeof saleCandidates !== 'object') return '';
  const sc = saleCandidates as {
    products?: Array<{
      id?: string;
      name?: string;
      sku?: string;
      barcode?: string;
      unit?: string;
      priceKes?: number;
      stock?: number;
    }>;
    customers?: Array<{
      id?: string;
      name?: string;
      phone?: string;
      creditBalanceKes?: number;
    }>;
  };
  const lines: string[] = [];
  if (Array.isArray(sc.products) && sc.products.length > 0) {
    lines.push('Sellable Products (productId|name|sku|unit|priceKSh|availStock):');
    for (const p of sc.products.slice(0, 25)) {
      lines.push(
        [
          cleanCell(p.id, 64),
          cleanCell(p.name, 44),
          cleanCell(p.sku, 20),
          cleanCell(p.unit, 16),
          String(Number(p.priceKes ?? 0)),
          String(Number(p.stock ?? 0)),
        ].join('|')
      );
    }
  }
  if (Array.isArray(sc.customers) && sc.customers.length > 0) {
    lines.push('Matching Customers (customerId|name|phone|creditBalanceKSh):');
    for (const c of sc.customers.slice(0, 8)) {
      lines.push(
        [
          cleanCell(c.id, 64),
          cleanCell(c.name, 40),
          cleanCell(c.phone, 24),
          String(Number(c.creditBalanceKes ?? 0)),
        ].join('|')
      );
    }
  }
  return lines.join('\n').slice(0, 8_000);
}

function formatCompactActionContext(actionContext: unknown): string {
  if (!actionContext || typeof actionContext !== 'object') return '';
  const ac = actionContext as {
    suppliers?: Array<{ id?: string; name?: string; phone?: string }>;
    customers?: Array<{ id?: string; name?: string; phone?: string; creditBalanceKes?: number }>;
    requestedItems?: Array<{ id?: string; itemName?: string; qtyRequested?: number; status?: string; urgency?: string }>;
    recentExpenses?: Array<{ id?: string; title?: string; amount?: number; category?: string; dateStr?: string }>;
    openPurchaseOrders?: Array<{ id?: string; poNumber?: string; supplierName?: string; status?: string; totalCost?: number }>;
    branches?: Array<{ id?: string; name?: string }>;
    activeProductMatches?: Array<{ id?: string; name?: string; sku?: string; priceKes?: number; stock?: number; active?: boolean }>;
  };
  const lines: string[] = [];
  if (Array.isArray(ac.activeProductMatches) && ac.activeProductMatches.length > 0) {
    lines.push('Matching Products (id|name|sku|priceKSh|stock|active):');
    for (const p of ac.activeProductMatches.slice(0, 16)) {
      lines.push(
        [
          cleanCell(p.id, 64),
          cleanCell(p.name, 42),
          cleanCell(p.sku, 20),
          String(Number(p.priceKes ?? 0)),
          String(Number(p.stock ?? 0)),
          p.active === false ? 'false' : 'true',
        ].join('|')
      );
    }
  }
  if (Array.isArray(ac.suppliers) && ac.suppliers.length > 0) {
    lines.push('Suppliers (id|name|phone):');
    for (const s of ac.suppliers.slice(0, 15)) {
      lines.push([cleanCell(s.id, 64), cleanCell(s.name, 40), cleanCell(s.phone, 24)].join('|'));
    }
  }
  if (Array.isArray(ac.customers) && ac.customers.length > 0) {
    lines.push('Customers (id|name|phone|debtKSh):');
    for (const c of ac.customers.slice(0, 15)) {
      lines.push(
        [cleanCell(c.id, 64), cleanCell(c.name, 38), cleanCell(c.phone, 24), String(Number(c.creditBalanceKes ?? 0))].join('|')
      );
    }
  }
  if (Array.isArray(ac.requestedItems) && ac.requestedItems.length > 0) {
    lines.push('Requested Items (id|itemName|qty|status|urgency):');
    for (const r of ac.requestedItems.slice(0, 15)) {
      lines.push(
        [cleanCell(r.id, 64), cleanCell(r.itemName, 40), String(Number(r.qtyRequested ?? 1)), cleanCell(r.status, 14), cleanCell(r.urgency, 10)].join('|')
      );
    }
  }
  if (Array.isArray(ac.recentExpenses) && ac.recentExpenses.length > 0) {
    lines.push('Recent Expenses (id|title|amountKSh|category|date):');
    for (const e of ac.recentExpenses.slice(0, 12)) {
      lines.push(
        [cleanCell(e.id, 64), cleanCell(e.title, 36), String(Number(e.amount ?? 0)), cleanCell(e.category, 16), cleanCell(e.dateStr, 12)].join('|')
      );
    }
  }
  if (Array.isArray(ac.openPurchaseOrders) && ac.openPurchaseOrders.length > 0) {
    lines.push('Purchase Orders (id|poNumber|supplier|status|totalCostKSh):');
    for (const po of ac.openPurchaseOrders.slice(0, 12)) {
      lines.push(
        [cleanCell(po.id, 64), cleanCell(po.poNumber, 24), cleanCell(po.supplierName, 32), cleanCell(po.status, 14), String(Number(po.totalCost ?? 0))].join('|')
      );
    }
  }
  if (Array.isArray(ac.branches) && ac.branches.length > 0) {
    lines.push('Branches (id|name):');
    for (const b of ac.branches.slice(0, 10)) {
      lines.push([cleanCell(b.id, 64), cleanCell(b.name, 36)].join('|'));
    }
  }
  return lines.join('\n').slice(0, 12_000);
}

/**
 * Formats a product activity dossier tightly without sacrificing numbers,
 * recent sales, batches/expiry, stock adjustments, or purchase orders.
 */
export function formatCompactMatchedProducts(matchedProductsActivity: unknown): string {
  if (!Array.isArray(matchedProductsActivity) || matchedProductsActivity.length === 0) {
    return '';
  }
  const trimmed = matchedProductsActivity.slice(0, 4).map((raw) => {
    const d = (raw || {}) as Record<string, unknown>;
    const sales = (d.salesActivity || {}) as Record<string, unknown>;
    const adj = (d.stockAdjustments || {}) as Record<string, unknown>;
    const pos = (d.purchaseOrders || {}) as Record<string, unknown>;
    return {
      ...d,
      batches: Array.isArray(d.batches) ? d.batches.slice(0, 10) : [],
      salesActivity: {
        ...sales,
        recentSales: Array.isArray(sales.recentSales) ? sales.recentSales.slice(0, 10) : [],
      },
      stockAdjustments: {
        ...adj,
        recent: Array.isArray(adj.recent) ? adj.recent.slice(0, 8) : [],
      },
      purchaseOrders: {
        ...pos,
        recent: Array.isArray(pos.recent) ? pos.recent.slice(0, 6) : [],
      },
      customerRequests: Array.isArray(d.customerRequests) ? d.customerRequests.slice(0, 5) : [],
    };
  });
  return JSON.stringify(trimmed).slice(0, 28_000);
}

function buildCompactCoreSnapshot(coreContextObj: Record<string, unknown>, fullDetails: boolean): string {
  if (!fullDetails) {
    return JSON.stringify({
      businessName: coreContextObj.businessName,
      industry: coreContextObj.industry,
      branchName: coreContextObj.branchName,
    });
  }
  return JSON.stringify(coreContextObj).slice(0, 10_000);
}

export interface BuiltAskPrompt {
  systemInstruction: string;
  inputText: string;
  intent: AdvisorIntentFlags;
}

export function buildOptimizedAskPrompt(params: {
  question: string;
  history: unknown;
  coreContextObj: Record<string, unknown>;
  inventoryCatalog: unknown;
  matchedProductsActivity: unknown;
  saleCandidates?: unknown;
  actionContext?: unknown;
  systemContext: unknown;
  streamingPlainText?: boolean;
}): BuiltAskPrompt {
  const question = params.question.trim().slice(0, 800);
  const hasMatchedProducts =
    Array.isArray(params.matchedProductsActivity) && params.matchedProductsActivity.length > 0;
  const compactSaleCandidates = formatCompactSaleCandidates(params.saleCandidates);
  const compactActionContext = formatCompactActionContext(params.actionContext);
  const intent = classifyAdvisorIntent(
    question,
    hasMatchedProducts,
    compactSaleCandidates.length > 0,
    compactActionContext.length > 0
  );

  const sysCtxRaw =
    params.systemContext && typeof params.systemContext === 'object'
      ? (params.systemContext as Record<string, unknown>)
      : {};
  const sysStr = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const sysAccessible = Array.isArray(sysCtxRaw.accessiblePages)
    ? sysCtxRaw.accessiblePages
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        .slice(0, 16)
    : [];

  const sessionSummary = [
    sysStr(sysCtxRaw.currentPage, 60) ? `Page: ${sysStr(sysCtxRaw.currentPage, 60)}` : '',
    sysStr(sysCtxRaw.userRole, 32) ? `Role: ${sysStr(sysCtxRaw.userRole, 32)}` : '',
    sysStr(sysCtxRaw.planName, 32) ? `Plan: ${sysStr(sysCtxRaw.planName, 32)}` : '',
    sysStr(sysCtxRaw.industry, 48) ? `Industry: ${sysStr(sysCtxRaw.industry, 48)}` : '',
    sysStr(sysCtxRaw.branchName, 60) ? `Branch: ${sysStr(sysCtxRaw.branchName, 60)}` : '',
    intent.includeSystemMap && sysAccessible.length > 0
      ? `Visible pages: ${sysAccessible.join(', ')}`
      : '',
  ]
    .filter(Boolean)
    .join(' | ');

  const rawHistory = Array.isArray(params.history) ? params.history.slice(-6) : [];
  const historyLines = rawHistory
    .map((turn) => {
      const t = (turn || {}) as { role?: unknown; text?: unknown };
      const roleLabel = t.role === 'assistant' ? 'Advisor' : 'Owner';
      const text = typeof t.text === 'string' ? t.text.trim().slice(0, 500) : '';
      return text ? `${roleLabel}: ${text}` : '';
    })
    .filter(Boolean);

  const parts: string[] = [];
  if (sessionSummary) parts.push(`Session: ${sessionSummary}`);

  if (intent.includeSystemMap) {
    parts.push(`App Guide Map:\n${formatSystemMapForPrompt()}`);
  }

  parts.push(
    `Business Snapshot:\n${buildCompactCoreSnapshot(params.coreContextObj, intent.includeFinancialDetails)}`
  );

  if (compactSaleCandidates) {
    parts.push(
      `Sale Candidates (real IDs, live prices, and sellable stock for staging a POS sale up to checkout):\n${compactSaleCandidates}`
    );
  }

  if (compactActionContext) {
    parts.push(
      `Action Context (real workspace IDs for executing operational actions):\n${compactActionContext}`
    );
  }

  const compactMatched = formatCompactMatchedProducts(params.matchedProductsActivity);
  if (compactMatched) {
    parts.push(`Matched Product Activity Dossiers (authoritative batches, sales, adjustments, POs):\n${compactMatched}`);
  }

  if (params.inventoryCatalog && !intent.isSaleIntent) {
    const compactCat = formatCompactCatalog(params.inventoryCatalog, {
      includeProducts: intent.includeFullCatalog,
      maxProducts: intent.isCatalogBrowse ? 220 : 120,
    });
    if (compactCat) {
      parts.push(
        intent.includeFullCatalog
          ? `Inventory Catalogue (compact pipe-separated):\n${compactCat}`
          : `Inventory Catalogue Overview:\n${compactCat}`
      );
    }
  }

  if (historyLines.length > 0) {
    parts.push(`Recent Chat:\n${historyLines.join('\n')}`);
  }

  parts.push(`Question: ${question}`);

  const navIdsList = ALLOWED_NAV_TARGETS.join(', ');
  const baseSystemInstruction =
    'You are a fast, sharp business advisor, embedded system guide, POS sales assistant, and safe operational action executor for a Kenyan POS & Inventory app (currency: KSh). ' +
    'Answer strictly from the provided live data and app guide—never invent products, IDs, figures, receipts, or features. ' +
    'Write crisp, direct plain text with short numbered or bulleted lines (no markdown **bold** or ## headings). ' +
    'Keep answers concise (under ~220 words unless the user asks for detailed history). ' +
    'When citing product activity, include exact stock, price/margin, batches/expiry, sales totals, adjustments, and POs present in the dossier. ' +
    'When the user asks to execute, ring up, sell, add to cart, or checkout products: list the matched items, qty, unit price, estimated total in KSh, any discount/customer/payment method, and clearly note if any item is out of stock or short—and clarify that checkout opens for final review & payment confirmation (never claim payment is already settled). ' +
    'STRICT SECURITY BOUNDARY: NEVER emit an action or claim to edit/enter M-Pesa Daraja consumer key/secret/passkey/shortcode/till/paybill, KRA eTIMS CMC key/TIN/deviceSerial/scuId/bhfId, SMTP/Resend/Paystack API keys or secrets, staff roles/invites/passwords/PINs, billing/subscription overrides, or delete a branch/workspace. If asked, politely refuse and direct the user to Settings or Staff Management to handle sensitive credentials directly.';

  const saleDraftRule =
    compactSaleCandidates
      ? ' SALE_DRAFT RULE: If the user wants to stage or execute a sale using products from Sale Candidates, end your reply on a new final line with EXACT single-line JSON: [[SALE_DRAFT:{"items":[{"productId":"<exactId>","name":"<name>","qty":<number>}],"customerId":"<optionalId>","customerName":"<optionalName>","paymentMethod":"cash|mpesa|card|credit|insurance","discountPct":0,"discountKes":0,"cashTendered":0,"mode":"add|replace","openCheckout":true}]] (omit optional empty fields; set openCheckout:true for sell/checkout/ring-up commands, false if only quoting; use mode:"replace" only if user asked to clear/replace the cart). Include only real products from Sale Candidates.'
      : '';

  const productReportRule =
    hasMatchedProducts || intent.isReportIntent
      ? ' PRODUCT_REPORT RULE: If the user asks for a tabled/tabular/timestamped report, ledger, timeline, CSV, or printable breakdown of a specific matched product, write a crisp 2-4 line summary and end with EXACT single-line JSON: [[PRODUCT_REPORT:{"productId":"<exactId>","name":"<productName>"}]] so the app renders the live interactive timestamped table directly below your message.'
      : '';

  const actionRule =
    intent.isActionIntent
      ? ' ACTION RULE: For any safe operational request (NOT credentials/roles/billing/deleting branches), end your reply on a new final line with EXACT single-line JSON: [[ACTION:{"type":"<actionType>","summary":"<short human summary>","params":{...}}]]. ' +
        'Valid actionType & params: ' +
        'add_product {brandName,genericName?,category?,sku?,barcode?,unitOfMeasure?,sellingPrice,costPrice?,reorderLevel?,openingQty?,batchNumber?,expiryDate?,taxCategory?:standard|exempt|zero_rated} | ' +
        'update_product {productId,name?,brandName?,genericName?,category?,sku?,barcode?,unitOfMeasure?,sellingPrice?,reorderLevel?,active?} | ' +
        'archive_product {productId,name?} | ' +
        'delete_product {productId,name?} (requires user confirm button—never claim deleted yet) | ' +
        'receive_stock {productId,name?,qty,costPrice,sellingPrice?,batchNumber?,expiryDate?,supplierName?} | ' +
        'adjust_stock {productId,name?,delta,reason:expired_writeoff|damaged|recount|return_restock|transfer_out|transfer_in,notes?} | ' +
        'add_requested_item {itemName,genericName?,qtyRequested?,customerName?,customerPhone?,urgency?:low|normal|high,notes?} | ' +
        'update_requested_item {id?,itemName?,status?:pending|ordered|stocked|notified,urgency?:low|normal|high,qtyRequested?,notes?} | ' +
        'delete_requested_item {id?,itemName?} (requires user confirm) | ' +
        'add_customer {fullName,phone?,email?,gender?:Female|Male|Other,notes?,allergies?} | ' +
        'update_customer {patientId?,name?,fullName?,phone?,email?,notes?} | ' +
        'delete_customer {patientId?,name?} (requires user confirm) | ' +
        'record_credit_payment {patientId?,name?,amount,type:repayment|charge,method?:cash|mpesa|card|bank|credit,reference?,notes?} (requires user confirm) | ' +
        'add_expense {title,amount,category?:utilities|logistics|supplies|payroll|maintenance|other,paymentMethod?:cash|mpesa|bank,dateStr?,notes?} | ' +
        'delete_expense {id?,title?} (requires user confirm) | ' +
        'add_supplier {name,phone?,email?,contactPerson?,address?,notes?} | ' +
        'delete_supplier {supplierId?,name?} (requires user confirm) | ' +
        'create_purchase_order {supplierId?,supplierName?,items:[{productId?,name?,qtyOrdered,unitCost}],status?:draft|ordered,notes?} | ' +
        'update_po_status {poId?,poNumber?,status:draft|ordered|cancelled} (cancelled requires user confirm) | ' +
        'hold_cart {label?} | ' +
        'clear_cart {} (requires user confirm) | ' +
        'toggle_theme {theme:light|dark} | ' +
        'open_shift {} | ' +
        'update_store_setting {key:pharmacyName|phone|address|receiptFooter|lowStockDefaultThreshold|expiryAlertDays|dailyRevenueGoal|autoPrintMpesaReceipt|businessDayEndTime,value}. ' +
        'Only emit one directive tag per reply (prefer SALE_DRAFT for sales, PRODUCT_REPORT for tabled reports, ACTION for mutations). Use real IDs from Action Context whenever updating/deleting existing records. For actions that require confirmation (delete_*, record_credit_payment, clear_cart, cancel PO), say a Confirm button is shown below—do not claim it is already completed.'
      : '';

  const systemInstruction = params.streamingPlainText
    ? `${baseSystemInstruction}${saleDraftRule}${productReportRule}${actionRule} If jumping to one app page immediately helps the user act (and no SALE_DRAFT, PRODUCT_REPORT, or ACTION tag is emitted), end your reply on a new final line with exactly: [[NAV:<pageId>|<Short Button Label>]] using one valid pageId from (${navIdsList}). Omit tags if not needed.`
    : `${baseSystemInstruction} Return valid JSON with answer, suggestedNav (one of ${navIdsList} or ""), and suggestedLabel (short button label or "").`;

  return {
    systemInstruction,
    inputText: parts.join('\n\n'),
    intent,
  };
}

const ALLOWED_PAYMENT_METHODS = new Set<AiSalePaymentMethod>([
  'cash',
  'mpesa',
  'card',
  'credit',
  'insurance',
]);

export function sanitizeSaleDraft(raw: unknown): AiSaleDraft | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.items) || obj.items.length === 0) return undefined;

  const items: AiSaleDraftItem[] = [];
  for (const rawIt of obj.items.slice(0, 25)) {
    if (!rawIt || typeof rawIt !== 'object') continue;
    const it = rawIt as Record<string, unknown>;
    const productId = typeof it.productId === 'string' ? it.productId.trim().slice(0, 120) : '';
    const name = typeof it.name === 'string' ? it.name.trim().slice(0, 100) : undefined;
    const qtyNum = Number(it.qty);
    if ((!productId && !name) || !Number.isFinite(qtyNum) || qtyNum <= 0 || qtyNum > 10_000) {
      continue;
    }
    items.push({
      productId: productId || name || '',
      ...(name ? { name } : {}),
      qty: Math.round(qtyNum * 1000) / 1000,
    });
  }
  if (items.length === 0) return undefined;

  const rawMethod = typeof obj.paymentMethod === 'string' ? obj.paymentMethod.trim().toLowerCase() : '';
  const paymentMethod = ALLOWED_PAYMENT_METHODS.has(rawMethod as AiSalePaymentMethod)
    ? (rawMethod as AiSalePaymentMethod)
    : undefined;

  const discountPctNum = Number(obj.discountPct);
  const discountPct =
    Number.isFinite(discountPctNum) && discountPctNum > 0
      ? Math.min(100, Math.round(discountPctNum * 100) / 100)
      : undefined;

  const discountKesNum = Number(obj.discountKes);
  const discountKes =
    Number.isFinite(discountKesNum) && discountKesNum > 0
      ? Math.min(1_000_000, Math.round(discountKesNum * 100) / 100)
      : undefined;

  const cashTenderedNum = Number(obj.cashTendered);
  const cashTendered =
    Number.isFinite(cashTenderedNum) && cashTenderedNum > 0
      ? Math.min(10_000_000, Math.round(cashTenderedNum * 100) / 100)
      : undefined;

  const customerId =
    typeof obj.customerId === 'string' && obj.customerId.trim()
      ? obj.customerId.trim().slice(0, 120)
      : undefined;
  const customerName =
    typeof obj.customerName === 'string' && obj.customerName.trim()
      ? obj.customerName.trim().slice(0, 100)
      : undefined;

  const mode: 'add' | 'replace' = obj.mode === 'replace' ? 'replace' : 'add';
  const openCheckout = obj.openCheckout !== false;

  return {
    items,
    ...(customerId ? { customerId } : {}),
    ...(customerName ? { customerName } : {}),
    ...(paymentMethod ? { paymentMethod } : {}),
    ...(discountPct ? { discountPct } : {}),
    ...(discountKes ? { discountKes } : {}),
    ...(cashTendered ? { cashTendered } : {}),
    mode,
    openCheckout,
  };
}

const ALLOWED_AI_ACTION_TYPES = new Set<AiActionType>([
  'add_product',
  'update_product',
  'delete_product',
  'archive_product',
  'receive_stock',
  'adjust_stock',
  'add_requested_item',
  'update_requested_item',
  'delete_requested_item',
  'add_customer',
  'update_customer',
  'delete_customer',
  'record_credit_payment',
  'add_expense',
  'delete_expense',
  'add_supplier',
  'delete_supplier',
  'create_purchase_order',
  'update_po_status',
  'hold_cart',
  'clear_cart',
  'toggle_theme',
  'open_shift',
  'update_store_setting',
]);

// Mirror of SAFE_STORE_SETTING_KEYS in src/lib/aiActions.ts (kept standalone so server avoids client Firebase imports)
const SERVER_SAFE_STORE_SETTING_KEYS = new Set([
  'pharmacyName',
  'phone',
  'address',
  'receiptFooter',
  'lowStockDefaultThreshold',
  'expiryAlertDays',
  'dailyRevenueGoal',
  'autoPrintMpesaReceipt',
  'businessDayEndTime',
]);

const FORBIDDEN_CREDENTIAL_KEY_RE =
  /daraja|consumer.?key|consumer.?secret|passkey|shortcode|paybill|till|etims|kra|cmc.?key|scu.?id|bhf.?id|device.?serial|tin|smtp|resend|paystack|api.?key|secret|password|token|pin|webhook|private|role|uid|subscription|plan|billing/i;

export function sanitizeAiAction(raw: unknown): AiActionPayload | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const rawType = typeof obj.type === 'string' ? obj.type.trim() : '';
  if (!ALLOWED_AI_ACTION_TYPES.has(rawType as AiActionType)) return undefined;
  const type = rawType as AiActionType;

  const rawParams =
    obj.params && typeof obj.params === 'object' && !Array.isArray(obj.params)
      ? (obj.params as Record<string, unknown>)
      : {};

  // Hard security guard for update_store_setting
  if (type === 'update_store_setting') {
    const key = typeof rawParams.key === 'string' ? rawParams.key.trim() : '';
    if (!key || !SERVER_SAFE_STORE_SETTING_KEYS.has(key) || FORBIDDEN_CREDENTIAL_KEY_RE.test(key)) {
      return undefined;
    }
  }

  // Strip any unexpected credential-like keys from params before relaying to client
  const cleanParams: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawParams).slice(0, 24)) {
    if (FORBIDDEN_CREDENTIAL_KEY_RE.test(k) && k !== 'phone' && k !== 'address' && k !== 'pharmacyName') {
      continue;
    }
    if (typeof v === 'string') {
      cleanParams[k] = v.slice(0, 400);
    } else if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
      cleanParams[k] = v;
    } else if (Array.isArray(v)) {
      cleanParams[k] = v.slice(0, 25);
    }
  }

  const summary =
    typeof obj.summary === 'string' && obj.summary.trim()
      ? obj.summary.trim().slice(0, 180)
      : `Execute ${type.replace(/_/g, ' ')}`;

  return { type, summary, params: cleanParams };
}

export function sanitizeProductReportRequest(raw: unknown): AiProductReportRequest | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const productId = typeof obj.productId === 'string' ? obj.productId.trim().slice(0, 120) : undefined;
  const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 120) : undefined;
  if (!productId && !name) return undefined;
  return {
    ...(productId ? { productId } : {}),
    ...(name ? { name } : {}),
  };
}

const NAV_TAG_COMPLETE_RE = /\[\[NAV:\s*([a-z0-9_-]+)\s*(?:\|\s*([^\]]{1,48}))?\s*\]\]/i;
const SALE_TAG_COMPLETE_RE = /\[\[SALE_DRAFT:\s*(\{[\s\S]*?\})\s*\]\]/i;
const ACTION_TAG_COMPLETE_RE = /\[\[ACTION:\s*(\{[\s\S]*?\})\s*\]\]/i;
const REPORT_TAG_COMPLETE_RE = /\[\[PRODUCT_REPORT:\s*(\{[\s\S]*?\})\s*\]\]/i;
const ANY_ACTION_TAG_TRAILING_RE = /\[\[(?:NAV|SALE_DRAFT|ACTION|PRODUCT_REPORT):[\s\S]*$/i;

export function parseNavAction(
  rawNavId?: string,
  rawLabel?: string
): { navId: SystemNavTarget; label: string } | undefined {
  const navRaw = String(rawNavId || '').trim().toLowerCase();
  if (!ALLOWED_NAV_TARGETS.includes(navRaw as SystemNavTarget)) return undefined;
  const navId = navRaw as SystemNavTarget;
  const label = rawLabel && rawLabel.trim() ? rawLabel.trim().slice(0, 40) : `Open ${NAV_TARGET_LABELS[navId]}`;
  return { navId, label };
}

/**
 * Incremental filter that streams clean text chunks while holding back any
 * partial trailing `[[NAV:...]]`, `[[SALE_DRAFT:{...}]]`, `[[ACTION:{...}]]`,
 * or `[[PRODUCT_REPORT:{...}]]` directive so raw tags never flash in chat.
 */
export function createNavTagStreamFilter() {
  let pending = '';
  let capturedNav: { navId: SystemNavTarget; label: string } | undefined;
  let capturedSaleDraft: AiSaleDraft | undefined;
  let capturedAction: AiActionPayload | undefined;
  let capturedReport: AiProductReportRequest | undefined;

  const PREFIXES = ['[[NAV:', '[[SALE_DRAFT:', '[[ACTION:', '[[PRODUCT_REPORT:'];

  function couldStartActionTag(tailUpper: string): boolean {
    for (const prefix of PREFIXES) {
      if (prefix.startsWith(tailUpper) || tailUpper.startsWith(prefix)) {
        return true;
      }
    }
    return false;
  }

  function stripCompleteTags(): boolean {
    const saleMatch = SALE_TAG_COMPLETE_RE.exec(pending);
    if (saleMatch) {
      try {
        const parsed = JSON.parse(saleMatch[1]);
        const draft = sanitizeSaleDraft(parsed);
        if (draft) capturedSaleDraft = draft;
      } catch {
        // Ignore malformed JSON tag cleanly without leaking it to UI
      }
      pending =
        pending.slice(0, saleMatch.index) +
        pending.slice(saleMatch.index + saleMatch[0].length);
      return true;
    }

    const actionMatch = ACTION_TAG_COMPLETE_RE.exec(pending);
    if (actionMatch) {
      try {
        const parsed = JSON.parse(actionMatch[1]);
        const act = sanitizeAiAction(parsed);
        if (act) capturedAction = act;
      } catch {
        // Ignore malformed JSON tag cleanly without leaking it to UI
      }
      pending =
        pending.slice(0, actionMatch.index) +
        pending.slice(actionMatch.index + actionMatch[0].length);
      return true;
    }

    const reportMatch = REPORT_TAG_COMPLETE_RE.exec(pending);
    if (reportMatch) {
      try {
        const parsed = JSON.parse(reportMatch[1]);
        const rep = sanitizeProductReportRequest(parsed);
        if (rep) capturedReport = rep;
      } catch {
        // Ignore malformed JSON tag cleanly without leaking it to UI
      }
      pending =
        pending.slice(0, reportMatch.index) +
        pending.slice(reportMatch.index + reportMatch[0].length);
      return true;
    }

    const navMatch = NAV_TAG_COMPLETE_RE.exec(pending);
    if (navMatch) {
      const action = parseNavAction(navMatch[1], navMatch[2]);
      if (action) capturedNav = action;
      pending =
        pending.slice(0, navMatch.index) +
        pending.slice(navMatch.index + navMatch[0].length);
      return true;
    }

    return false;
  }

  function drain(): string {
    let out = '';
    while (pending.length > 0) {
      if (stripCompleteTags()) continue;

      const bracketIdx = pending.indexOf('[');
      if (bracketIdx === -1) {
        out += pending;
        pending = '';
        break;
      }

      const tail = pending.slice(bracketIdx);
      const tailUpper = tail.toUpperCase();
      // Hold up to 3,500 chars for multi-item [[SALE_DRAFT:{...}]] or [[ACTION:{...}]] JSON tags
      const maxHold =
        tailUpper.startsWith('[[SALE_DRAFT:') || tailUpper.startsWith('[[ACTION:')
          ? 3500
          : tailUpper.startsWith('[[PRODUCT_REPORT:')
          ? 500
          : 96;

      if (couldStartActionTag(tailUpper) && tail.length < maxHold) {
        out += pending.slice(0, bracketIdx);
        pending = tail;
        break;
      }

      out += pending.slice(0, bracketIdx + 1);
      pending = pending.slice(bracketIdx + 1);
    }
    return out;
  }

  function push(chunk: string): string {
    if (!chunk) return '';
    pending += chunk;
    return drain();
  }

  function finish(): {
    tailText: string;
    suggestedAction?: { navId: SystemNavTarget; label: string };
    saleDraft?: AiSaleDraft;
    action?: AiActionPayload;
    productReport?: AiProductReportRequest;
  } {
    if (pending) {
      while (stripCompleteTags()) {
        // strip all complete directives
      }
      pending = pending.replace(ANY_ACTION_TAG_TRAILING_RE, '');
    }
    const tailText = pending.replace(/[ \t]+$/g, '');
    pending = '';
    return {
      tailText,
      suggestedAction: capturedNav,
      saleDraft: capturedSaleDraft,
      action: capturedAction,
      productReport: capturedReport,
    };
  }

  return { push, finish };
}
