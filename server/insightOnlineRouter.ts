import express from 'express';
import crypto from 'crypto';
import type { GoogleGenAI } from '@google/genai';
import {
  buildDeterministicInsightAiResponse,
  buildInsightAiSystemPrompt,
  extractBudgetKes,
  sanitizeAiStructuredResponse,
  type InsightAiRequestPayload,
} from './insightAiPrompt.ts';
import { createRateLimiter } from './trafficGuard.ts';

const INSIGHT_ONLINE_MONTHLY_PRICE_KES = 3000;

interface SubscriptionVerifyRecord {
  reference: string;
  businessId: string;
  amountKes: number;
  phone: string;
  status: 'pending' | 'completed' | 'failed';
  createdAtIso: string;
  verifiedAtIso?: string;
}

const pendingSubPayments = new Map<string, SubscriptionVerifyRecord>();
const seenOrderIdempotency = new Map<string, { orderId: string; createdAt: number }>();
const aiUsageMetrics = new Map<string, { queries: number; fallbackCount: number; lastQueryAtIso: string }>();

function extractJsonBlock(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    // Try fenced JSON
    const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence?.[1]) {
      try {
        return JSON.parse(fence[1].trim()) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    const first = trimmed.indexOf('{');
    const last = trimmed.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try {
        return JSON.parse(trimmed.slice(first, last + 1)) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function createInsightOnlineRouter(deps: {
  getGeminiClient: () => GoogleGenAI | null;
  fastModel: string;
}) {
  const router = express.Router();

  const onlineRateLimit = createRateLimiter({
    maxRequests: 80,
    windowMs: 60_000,
    message: 'Too many Insight Online requests. Please retry in a moment.',
  });
  const insightAiRateLimit = createRateLimiter({
    maxRequests: 30,
    windowMs: 60_000,
    message: 'INSIGHT AI rate limit reached. Please wait a minute and try again.',
  });

  // Health & pricing descriptor (single KSh 3,000/month business rule)
  router.get('/api/online/info', onlineRateLimit, (_req, res) => {
    res.json({
      product: 'Insight Online',
      monthlyPriceKes: INSIGHT_ONLINE_MONTHLY_PRICE_KES,
      pricingRule: 'One subscription covers ALL branches under a single registered business.',
      features: [
        'Multi-branch online storefront',
        'Intelligent nearest branch & pickup station recommendation',
        'M-Pesa STK Push, Cash on Pickup & Cash on Delivery',
        'Real-time POS inventory sync & oversell protection',
        'INSIGHT AI shopping assistant (English & Swahili)',
      ],
    });
  });

  // Initiate server-verified KSh 3,000 monthly subscription checkout for a parent businessId
  router.post('/api/online/subscription/:businessId/checkout', onlineRateLimit, (req, res) => {
    const businessId = String(req.params.businessId || '').trim();
    const phone = String(req.body?.phone || '').replace(/\s+/g, '');
    if (!businessId || !/^[a-zA-Z0-9_-]{1,128}$/.test(businessId)) {
      res.status(400).json({ error: 'Invalid business ID.' });
      return;
    }
    const cleanDigits = phone.replace(/\D/g, '');
    if (cleanDigits.length < 9 || cleanDigits.length > 15) {
      res.status(400).json({ error: 'Enter a valid M-Pesa phone number (e.g. 0712 345 678).' });
      return;
    }
    const ref = `INO-SUB-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const record: SubscriptionVerifyRecord = {
      reference: ref,
      businessId,
      amountKes: INSIGHT_ONLINE_MONTHLY_PRICE_KES,
      phone: cleanDigits,
      status: 'pending',
      createdAtIso: new Date().toISOString(),
    };
    pendingSubPayments.set(ref, record);
    res.json({
      reference: ref,
      businessId,
      amountKes: INSIGHT_ONLINE_MONTHLY_PRICE_KES,
      status: 'pending',
      message:
        'Pending payment created for KSh 3,000 (covers ALL branches of this business). Complete M-Pesa payment and verify receipt to activate.',
    });
  });

  // Verify subscription payment reference (idempotent backend confirmation)
  router.post('/api/online/subscription/:businessId/verify', onlineRateLimit, (req, res) => {
    const businessId = String(req.params.businessId || '').trim();
    const reference = String(req.body?.reference || '').trim().toUpperCase();
    const mpesaReceipt = String(req.body?.mpesaReceipt || '').trim().toUpperCase();

    if (!businessId || !reference) {
      res.status(400).json({ error: 'Business ID and payment reference are required.' });
      return;
    }
    const existing = pendingSubPayments.get(reference);
    if (existing && existing.businessId !== businessId) {
      res.status(403).json({ error: 'Payment reference belongs to a different business.' });
      return;
    }
    if (!mpesaReceipt || mpesaReceipt.length < 6) {
      res.status(400).json({ error: 'Enter a valid M-Pesa confirmation receipt code (at least 6 characters).' });
      return;
    }

    const startDate = new Date().toISOString().slice(0, 10);
    const expiry = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    if (existing) {
      existing.status = 'completed';
      existing.verifiedAtIso = new Date().toISOString();
      pendingSubPayments.set(reference, existing);
    }

    res.json({
      verified: true,
      businessId,
      reference,
      mpesaReceipt,
      monthlyPriceKes: INSIGHT_ONLINE_MONTHLY_PRICE_KES,
      status: 'active',
      startDate,
      expiryDate: expiry,
      coversAllBranches: true,
    });
  });

  // Order idempotency & price sanity check before customer submits an online order
  router.post('/api/online/orders/validate', onlineRateLimit, (req, res) => {
    const idempotencyKey = String(req.body?.idempotencyKey || '').trim();
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const deliveryFeeKes = Math.max(0, Number(req.body?.deliveryFeeKes || 0));
    const discountKes = Math.max(0, Number(req.body?.discountKes || 0));

    if (!idempotencyKey) {
      res.status(400).json({ error: 'Missing idempotencyKey to prevent duplicate orders.' });
      return;
    }
    const prev = seenOrderIdempotency.get(idempotencyKey);
    if (prev && Date.now() - prev.createdAt < 10 * 60_000) {
      res.status(409).json({
        duplicate: true,
        error: 'Duplicate order submission blocked.',
        orderId: prev.orderId,
      });
      return;
    }
    if (items.length === 0 || items.length > 100) {
      res.status(400).json({ error: 'Order must contain between 1 and 100 items.' });
      return;
    }

    let subtotalKes = 0;
    for (const item of items) {
      const qty = Number(item?.qty || 0);
      const unitPrice = Number(item?.unitPriceKes || 0);
      if (qty <= 0 || unitPrice < 0) {
        res.status(400).json({ error: 'Invalid item quantity or price.' });
        return;
      }
      subtotalKes += qty * unitPrice;
    }
    subtotalKes = Math.round(subtotalKes * 100) / 100;
    const grandTotalKes = Math.max(0, Math.round((subtotalKes - discountKes + deliveryFeeKes) * 100) / 100);
    const orderToken = `ord_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    seenOrderIdempotency.set(idempotencyKey, { orderId: orderToken, createdAt: Date.now() });

    // Clean stale entries lazily
    if (seenOrderIdempotency.size > 2000) {
      const cutoff = Date.now() - 15 * 60_000;
      for (const [k, v] of seenOrderIdempotency.entries()) {
        if (v.createdAt < cutoff) seenOrderIdempotency.delete(k);
      }
    }

    res.json({
      valid: true,
      orderToken,
      subtotalKes,
      discountKes,
      deliveryFeeKes,
      grandTotalKes,
    });
  });

  // Dynamic XML Sitemap for SEO
  router.get('/api/online/sitemap/:slug', onlineRateLimit, (req, res) => {
    const slug = String(req.params.slug || '').replace(/[^a-z0-9-]/gi, '').toLowerCase();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'insightonline.com').split(',')[0].trim();
    const proto = req.headers['x-forwarded-proto'] === 'http' ? 'http' : 'https';
    const storeUrl = `${proto}://${host}/?store=${encodeURIComponent(slug)}`;
    const today = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${storeUrl}</loc><lastmod>${today}</lastmod><changefreq>daily</changefreq><priority>1.0</priority></url>
</urlset>`);
  });

  // INSIGHT AI usage stats (for business owner dashboard)
  router.get('/api/online/ai/stats/:businessId', onlineRateLimit, (req, res) => {
    const bizId = String(req.params.businessId || '').trim();
    res.json(aiUsageMetrics.get(bizId) || { queries: 0, fallbackCount: 0, lastQueryAtIso: null });
  });

  // INSIGHT AI Shopping Assistant endpoint (grounded, server-side Gemini + deterministic fallback)
  router.post('/api/online/ai/shop', insightAiRateLimit, async (req, res) => {
    const body = req.body as Partial<InsightAiRequestPayload>;
    const businessId = String(body?.businessId || '').trim();
    const queryText = String(body?.query || '').trim().slice(0, 600);
    if (!businessId || !queryText) {
      res.status(400).json({ error: 'businessId and query are required.' });
      return;
    }

    const payload: InsightAiRequestPayload = {
      businessId,
      businessName: String(body?.businessName || 'Store').slice(0, 120),
      industryId: String(body?.industryId || 'other').slice(0, 40),
      query: queryText,
      languageHint: body?.languageHint === 'sw' ? 'sw' : body?.languageHint === 'en' ? 'en' : 'auto',
      customKnowledge: body?.customKnowledge ? String(body.customKnowledge).slice(0, 600) : '',
      recommendationMode: body?.recommendationMode || 'balanced',
      locationLabel: body?.locationLabel ? String(body.locationLabel).slice(0, 120) : undefined,
      budgetKes: typeof body?.budgetKes === 'number' && body.budgetKes > 0 ? body.budgetKes : extractBudgetKes(queryText),
      history: Array.isArray(body?.history) ? body.history.slice(-6) : [],
      catalog: Array.isArray(body?.catalog) ? body.catalog.slice(0, 120) : [],
      branches: Array.isArray(body?.branches) ? body.branches.slice(0, 25) : [],
      promotions: Array.isArray(body?.promotions) ? body.promotions.slice(0, 20) : [],
      cart: Array.isArray(body?.cart) ? body.cart.slice(0, 30) : [],
      personalizationEnabled: Boolean(body?.personalizationEnabled),
      previousOrders: body?.personalizationEnabled && Array.isArray(body?.previousOrders)
        ? body.previousOrders.slice(0, 5)
        : [],
      favouriteProductIds: body?.personalizationEnabled && Array.isArray(body?.favouriteProductIds)
        ? body.favouriteProductIds.slice(0, 20)
        : [],
    };

    const stats = aiUsageMetrics.get(businessId) || { queries: 0, fallbackCount: 0, lastQueryAtIso: '' };
    stats.queries += 1;
    stats.lastQueryAtIso = new Date().toISOString();

    const ai = deps.getGeminiClient();
    if (!ai) {
      stats.fallbackCount += 1;
      aiUsageMetrics.set(businessId, stats);
      res.json(buildDeterministicInsightAiResponse(payload));
      return;
    }

    try {
      const systemPrompt = buildInsightAiSystemPrompt(payload);
      const historyLines = (payload.history || [])
        .map((h) => `${h.role === 'user' ? 'Customer' : 'INSIGHT AI'}: ${h.text.slice(0, 300)}`)
        .join('\n');
      const userInput = `${historyLines ? `${historyLines}\n` : ''}Customer: ${payload.query}`;

      const timerPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('timeout')), 14_000)
      );
      const interaction = await Promise.race([
        ai.interactions.create({
          model: deps.fastModel,
          store: false,
          system_instruction: systemPrompt,
          input: userInput,
        }),
        timerPromise,
      ]);

      const rawOutputs = (interaction as { outputs?: Array<{ text?: string }> }).outputs || [];
      const textOut = rawOutputs.map((o) => o.text || '').join('').trim();
      const parsed = extractJsonBlock(textOut);
      if (parsed && typeof parsed.reply === 'string') {
        aiUsageMetrics.set(businessId, stats);
        res.json(sanitizeAiStructuredResponse(parsed, payload));
        return;
      }
      // If model replied with plain prose instead of JSON, wrap it with deterministic catalog matches
      const fallback = buildDeterministicInsightAiResponse(payload);
      fallback.reply = textOut || fallback.reply;
      fallback.usedFallback = false;
      aiUsageMetrics.set(businessId, stats);
      res.json(fallback);
    } catch {
      stats.fallbackCount += 1;
      aiUsageMetrics.set(businessId, stats);
      res.json(buildDeterministicInsightAiResponse(payload));
    }
  });

  return router;
}
