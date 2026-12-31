import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import nodemailer from 'nodemailer';
import { createBillingRouter } from './server/billingRouter.ts';
import { createInsightOnlineRouter } from './server/insightOnlineRouter.ts';
import { BillingNotFoundError } from './server/billingStore.ts';
import { createFirebaseAuthMiddleware, type AuthedRequest } from './server/firebaseAuth.ts';
import { dispatchSaleToEtims, type EtimsCredentialsInput, testEtimsConnection } from './server/etimsService.ts';
import { normalizePlanId, PLAN_CATALOG } from './src/lib/subscriptionPolicy.ts';
import {
  ALLOWED_NAV_TARGETS,
  type SystemNavTarget,
} from './src/lib/systemGuideKnowledge.ts';
import {
  buildOptimizedAskPrompt,
  createNavTagStreamFilter,
  formatCompactCatalog,
  parseNavAction,
} from './server/aiAdvisorPrompt.ts';
import { BoundedCacheMap, createRateLimiter } from './server/trafficGuard.ts';
import { lookupAutoProductImage } from './server/productImageLookup.ts';
import type { SaleItem } from './src/types/pharmacy.ts';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
// Trust single reverse proxy hop (Cloud Run LB) so req.ip reflects the real client for rate limiting
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use(express.json({ limit: '4mb' }));

// Instant liveness/readiness probes for Cloud Run & load balancers (zero DB overhead)
app.get(['/healthz', '/api/health'], (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ status: 'ok', uptimeSec: Math.floor(process.uptime()) });
});

// Isolate noisy/runaway clients per IP so 10,000+ businesses stay responsive under traffic spikes
const billingRateLimit = createRateLimiter({
  maxRequests: 120,
  windowMs: 60_000,
  message: 'Billing request rate exceeded. Please retry in a moment.',
});
const gatewayProxyRateLimit = createRateLimiter({
  maxRequests: 90,
  windowMs: 60_000,
  message: 'Payment/fiscal gateway rate limit reached. Please retry shortly.',
});
const productImageRateLimit = createRateLimiter({
  maxRequests: 120,
  windowMs: 60_000,
  message: 'Product image lookup rate limit reached. Please retry shortly.',
});
const packageScanRateLimit = createRateLimiter({
  maxRequests: 30,
  windowMs: 60_000,
  message: 'Package scanner rate limit reached. Please wait a minute and retry.',
});
const aiAdvisorRateLimit = createRateLimiter({
  maxRequests: 25,
  windowMs: 60_000,
  message: 'AI Business Advisor rate limit reached. Please wait a minute before asking again.',
});
let cachedGeminiClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  if (!cachedGeminiClient) {
    cachedGeminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedGeminiClient;
}
const GEMINI_FAST_MODEL = 'gemini-3.5-flash-lite';
async function runGeminiWithTimeout(
  ai: GoogleGenAI,
  params: Parameters<GoogleGenAI['interactions']['create']>[0],
  timeoutMs = 20_000
): Promise<Awaited<ReturnType<GoogleGenAI['interactions']['create']>>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      ai.interactions.create(params),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`AI request timed out after ${Math.round(timeoutMs / 1000)}s. Please try again.`)),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
const emailRateLimit = createRateLimiter({
  maxRequests: 30,
  windowMs: 60_000,
  message: 'Email dispatch rate limit reached. Please wait a minute before sending again.',
});
const callbackRateLimit = createRateLimiter({
  maxRequests: 600,
  windowMs: 60_000,
  message: 'Callback rate limit exceeded.',
});

app.use('/api/billing', billingRateLimit);
app.use('/api/email/send', emailRateLimit);
app.use('/api/paystack', gatewayProxyRateLimit);
app.use('/api/mpesa/callback', callbackRateLimit);
app.use('/api/mpesa/c2b/validation', callbackRateLimit);
app.use('/api/mpesa/c2b/confirmation', callbackRateLimit);
app.use('/api/mpesa/c2b', gatewayProxyRateLimit);
app.use('/api/mpesa/stkpush', gatewayProxyRateLimit);
app.use('/api/mpesa/stkquery', gatewayProxyRateLimit);
app.use('/api/mpesa/sandbox', gatewayProxyRateLimit);
app.use('/api/etims', gatewayProxyRateLimit);

const requireFirebaseAuth = createFirebaseAuthMiddleware();

const billingBundle = createBillingRouter();
app.use(billingBundle.router);

const insightOnlineRouter = createInsightOnlineRouter({
  getGeminiClient,
  fastModel: GEMINI_FAST_MODEL,
});
app.use(insightOnlineRouter);

const PLAN_PRICING_KOBO: Record<'standard' | 'premium', number> = {
  standard: PLAN_CATALOG.standard.priceKes * 100,
  premium: PLAN_CATALOG.premium.priceKes * 100,
};

interface DarajaInput {
  stkEnabled?: boolean;
  darajaEnv?: string;
  transactionType?: string;
  shortCode?: string;
  tillNumber?: string;
  consumerKey?: string;
  consumerSecret?: string;
  passkey?: string;
  callbackUrl?: string;
}

interface StoredBusinessDaraja extends DarajaInput {
  businessId: string;
  updatedByUid: string;
  updatedAt: string;
}

const BUSINESS_MPESA_FILE = path.join(process.cwd(), 'data', 'business-mpesa.enc');
const BUSINESS_MPESA_KEY = crypto
  .createHash('sha256')
  .update(process.env.BILLING_TOKEN_SECRET?.trim() || crypto.randomBytes(32))
  .digest();
const businessMpesaCache = new Map<string, StoredBusinessDaraja>();

function sanitizeBusinessKey(raw: unknown): string {
  const clean = String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  return clean.slice(0, 80) || 'default_pharmacy';
}

function loadBusinessMpesaStore(): void {
  try {
    if (!fs.existsSync(BUSINESS_MPESA_FILE)) return;
    const raw = fs.readFileSync(BUSINESS_MPESA_FILE, 'utf8');
    const [ivHex, tagHex, dataHex] = raw.split(':');
    if (!ivHex || !tagHex || !dataHex) return;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      BUSINESS_MPESA_KEY,
      Buffer.from(ivHex, 'hex')
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]).toString('utf8');
    const parsed = JSON.parse(decrypted) as Record<string, StoredBusinessDaraja>;
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v === 'object') businessMpesaCache.set(k, v);
    }
  } catch {
    // Ignore unreadable encrypted store (e.g., rotated secret)
  }
}

function persistBusinessMpesaStore(): void {
  try {
    if (!process.env.BILLING_TOKEN_SECRET?.trim()) {
      // Keep purely in memory when no persistent encryption secret is configured.
      return;
    }
    const dir = path.dirname(BUSINESS_MPESA_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const payload = JSON.stringify(Object.fromEntries(businessMpesaCache.entries()));
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', BUSINESS_MPESA_KEY, iv);
    const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    fs.writeFileSync(
      BUSINESS_MPESA_FILE,
      `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`,
      { mode: 0o600 }
    );
  } catch {
    // Ignore write failure
  }
}

loadBusinessMpesaStore();

// Non-secret status endpoint so ANY staff member knows if STK Push is ready and sees the till number only.
app.get('/api/business/mpesa/status', requireFirebaseAuth, (req: AuthedRequest, res) => {
  const bizId = sanitizeBusinessKey(req.query.businessId);
  const stored = businessMpesaCache.get(bizId);
  const configured = Boolean(
    stored?.consumerKey && stored?.consumerSecret && stored?.shortCode && stored?.passkey
  );
  res.json({
    businessId: bizId,
    configured,
    stkEnabled: configured ? stored?.stkEnabled !== false : false,
    transactionType:
      stored?.transactionType === 'CustomerBuyGoodsOnline'
        ? 'CustomerBuyGoodsOnline'
        : 'CustomerPayBillOnline',
    tillNumber:
      stored?.transactionType === 'CustomerBuyGoodsOnline'
        ? stored?.tillNumber || ''
        : stored?.shortCode || '',
  });
});

app.post('/api/business/mpesa/config', requireFirebaseAuth, (req: AuthedRequest, res) => {
  const user = req.firebaseUser!;
  const body = (req.body || {}) as DarajaInput & { businessId?: string };
  const bizId = sanitizeBusinessKey(body.businessId);
  const record: StoredBusinessDaraja = {
    businessId: bizId,
    stkEnabled: Boolean(body.stkEnabled),
    darajaEnv: body.darajaEnv === 'production' ? 'production' : 'sandbox',
    transactionType:
      body.transactionType === 'CustomerBuyGoodsOnline'
        ? 'CustomerBuyGoodsOnline'
        : 'CustomerPayBillOnline',
    shortCode: String(body.shortCode || '').trim().slice(0, 30),
    tillNumber: String(body.tillNumber || '').trim().slice(0, 30),
    consumerKey: String(body.consumerKey || '').trim().slice(0, 200),
    consumerSecret: String(body.consumerSecret || '').trim().slice(0, 200),
    passkey: String(body.passkey || '').trim().slice(0, 240),
    callbackUrl: String(body.callbackUrl || '').trim().slice(0, 240),
    updatedByUid: user.uid,
    updatedAt: new Date().toISOString(),
  };
  businessMpesaCache.set(bizId, record);
  persistBusinessMpesaStore();
  res.json({
    ok: true,
    businessId: bizId,
    configured: Boolean(
      record.consumerKey && record.consumerSecret && record.shortCode && record.passkey
    ),
    stkEnabled: record.stkEnabled,
    tillNumber:
      record.transactionType === 'CustomerBuyGoodsOnline'
        ? record.tillNumber || ''
        : record.shortCode || '',
  });
});

app.delete('/api/business/mpesa/config', requireFirebaseAuth, (req: AuthedRequest, res) => {
  const bizId = sanitizeBusinessKey(req.query.businessId);
  businessMpesaCache.delete(bizId);
  persistBusinessMpesaStore();
  res.json({ ok: true, businessId: bizId });
});

function normalizeKenyanPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('254') && digits.length === 12) return digits;
  if (digits.startsWith('0') && digits.length === 10) return `254${digits.slice(1)}`;
  if ((digits.startsWith('7') || digits.startsWith('1')) && digits.length === 9) return `254${digits}`;
  return digits;
}

function getDarajaBaseUrl(env: string): string {
  return env === 'production'
    ? 'https://api.safaricom.co.ke'
    : 'https://sandbox.safaricom.co.ke';
}

function formatDarajaTimestampEAT(): string {
  // Safaricom Daraja expects East Africa Time (Africa/Nairobi, UTC+3) in YYYYMMDDHHmmss
  return new Date(Date.now() + 3 * 60 * 60 * 1000)
    .toISOString()
    .replace(/[-:TZ.]/g, '')
    .slice(0, 14);
}

function sanitizeDarajaRef(value: string | undefined, fallback: string, maxLen: number): string {
  const cleaned = String(value || '')
    .replace(/[^a-zA-Z0-9 -]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || fallback).slice(0, maxLen);
}

function isPublicHttpsHost(host: string): boolean {
  const h = host.toLowerCase().split(':')[0];
  if (!h || h === 'localhost' || h === '127.0.0.1' || h === '169.254.169.254' || h === '0.0.0.0') {
    return false;
  }
  if (h.startsWith('10.') || h.startsWith('192.168.') || /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)) {
    return false;
  }
  return h.includes('.');
}

function resolveSafeCallbackUrl(rawUrl: string | undefined, req?: express.Request): string {
  const reqHostRaw = req ? String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim() : '';
  const derivedFallback =
    reqHostRaw && isPublicHttpsHost(reqHostRaw)
      ? `https://${reqHostRaw}/api/mpesa/callback`
      : '';
  const envFallback = process.env.APP_URL?.trim()
    ? `${process.env.APP_URL.trim().replace(/\/+$/, '')}/api/mpesa/callback`
    : '';
  const fallback = derivedFallback || envFallback || 'https://example.com/api/mpesa/callback';

  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol !== 'https:' || !isPublicHttpsHost(host)) {
      return fallback;
    }
    return parsed.toString();
  } catch {
    return fallback;
  }
}

async function safeReadJson<T>(response: Response): Promise<{ ok: boolean; data: T | null; rawText: string }> {
  const rawText = await response.text();
  if (!rawText.trim()) return { ok: false, data: null, rawText: '' };
  try {
    return { ok: true, data: JSON.parse(rawText) as T, rawText };
  } catch {
    return { ok: false, data: null, rawText };
  }
}

const darajaTokenCache = new BoundedCacheMap<string, { token: string; expiresAt: number }>({
  maxEntries: 100,
  ttlMs: 55 * 60_000,
});

async function fetchDarajaAccessToken(params: {
  baseUrl: string;
  env: string;
  consumerKey: string;
  consumerSecret: string;
  source: string;
}): Promise<{ ok: true; token: string } | { ok: false; status: number; error: string }> {
  const cacheKey = `${params.env}:${params.consumerKey.slice(0, 16)}:${params.consumerSecret.length}`;
  const cached = darajaTokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60_000) {
    return { ok: true, token: cached.token };
  }

  const authToken = Buffer.from(`${params.consumerKey}:${params.consumerSecret}`).toString('base64');
  const tokenRes = await fetch(
    `${params.baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
    { headers: { Authorization: `Basic ${authToken}` }, signal: AbortSignal.timeout(10000) }
  );

  const parsed = await safeReadJson<{
    access_token?: string;
    expires_in?: string | number;
    errorMessage?: string;
    error_description?: string;
  }>(tokenRes);

  if (!tokenRes.ok || !parsed.data?.access_token) {
    const detail = parsed.data?.errorMessage || parsed.data?.error_description || '';
    const envHint =
      params.env === 'production'
        ? 'Confirm you are using Production (Live) Consumer Key/Secret, not Sandbox keys.'
        : 'Confirm your Sandbox Consumer Key/Secret are valid.';
    return {
      ok: false,
      status: tokenRes.status || 502,
      error: detail
        ? `Daraja authentication failed (${detail}). ${envHint}`
        : `Daraja authentication failed (HTTP ${tokenRes.status}). ${envHint}`,
    };
  }

  const ttlSec = Math.max(300, Math.min(3500, Number(parsed.data.expires_in) || 3000));
  darajaTokenCache.set(cacheKey, {
    token: parsed.data.access_token,
    expiresAt: Date.now() + ttlSec * 1000,
  });
  return { ok: true, token: parsed.data.access_token };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isValidEmail(email: string): boolean {
  return email.length >= 3 && email.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function getEmailProvider(): {
  configured: boolean;
  provider: 'resend' | 'smtp' | 'none';
  hasSmtpBackup: boolean;
  hasResendBackup: boolean;
  preferredOrder: Array<'resend' | 'smtp'>;
  resendUsesSandbox: boolean;
} {
  const hasResend = Boolean(process.env.RESEND_API_KEY?.trim());
  const rawResendFrom = process.env.RESEND_FROM?.trim() || '';
  const rawSmtpFrom = process.env.SMTP_FROM?.trim() || '';
  const isFreeWebmail = /@(gmail|yahoo|hotmail|outlook|live)\./i.test(rawSmtpFrom);
  const hasVerifiedCustomResendFrom = Boolean(
    (rawResendFrom && !/onboarding@resend\.dev/i.test(rawResendFrom)) ||
      (rawSmtpFrom && !isFreeWebmail && !/onboarding@resend\.dev/i.test(rawSmtpFrom))
  );
  const hasSmtp = Boolean(
    process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim() && process.env.SMTP_PASS?.trim()
  );

  // If SMTP is configured and Resend would only send from onboarding@resend.dev
  // (which rejects every recipient except the Resend account owner), send via SMTP first.
  let preferredOrder: Array<'resend' | 'smtp'> = [];
  if (hasResend && hasSmtp) {
    preferredOrder = hasVerifiedCustomResendFrom ? ['resend', 'smtp'] : ['smtp', 'resend'];
  } else if (hasSmtp) {
    preferredOrder = ['smtp'];
  } else if (hasResend) {
    preferredOrder = ['resend'];
  }

  return {
    configured: preferredOrder.length > 0,
    provider: preferredOrder[0] || 'none',
    hasSmtpBackup: hasSmtp,
    hasResendBackup: hasResend,
    preferredOrder,
    resendUsesSandbox: hasResend && !hasVerifiedCustomResendFrom,
  };
}

function resolveSafePaystackCallback(rawUrl: string | undefined): string | undefined {
  const candidate = String(rawUrl || process.env.APP_URL || '').trim();
  if (!candidate) return undefined;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function parseSafeDataImageUrl(rawUrl?: string): { mime: string; ext: string; base64: string } | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 100_000) return null;
  const match = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(trimmed);
  if (!match) return null;
  const rawSubtype = match[1].toLowerCase();
  const ext = rawSubtype === 'jpeg' || rawSubtype === 'jpg' ? 'jpg' : rawSubtype;
  return {
    mime: `image/${rawSubtype === 'jpg' ? 'jpeg' : rawSubtype}`,
    ext,
    base64: match[2],
  };
}

function resolveSafeHttpsImageUrl(rawUrl?: string): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 500) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') return parsed.toString();
  } catch {
    return null;
  }
  return null;
}

function buildSafeBrandedEmailHtml(
  subject: string,
  text: string,
  actionLabel?: string,
  actionUrl?: string,
  brandName?: string,
  brandSubtitle?: string,
  logoImgSrc?: string | null
): string {
  const escapedSubject = escapeHtml(subject);
  const escapedBody = escapeHtml(text).replace(/\n/g, '<br/>');
  const safeBrand = escapeHtml(String(brandName || 'Insight POS').trim().slice(0, 120) || 'Insight POS');
  const safeSub = escapeHtml(
    String(brandSubtitle || 'Multi-Industry Point of Sale Cloud').trim().slice(0, 120) ||
      'Multi-Industry Point of Sale Cloud'
  );

  let logoHtml = '';
  if (logoImgSrc && (logoImgSrc.startsWith('https://') || logoImgSrc === 'cid:store-logo')) {
    logoHtml = `<img src="${escapeHtml(logoImgSrc)}" alt="${safeBrand}" width="42" height="42" style="width:42px;height:42px;border-radius:10px;object-fit:cover;background:#ffffff;border:1px solid rgba(255,255,255,0.28);display:block;flex-shrink:0;" />`;
  }

  let safeButtonHtml = '';
  if (actionLabel && actionUrl) {
    try {
      const parsed = new URL(actionUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        safeButtonHtml = `<div style="margin:24px 0;"><a href="${escapeHtml(
          parsed.toString()
        )}" style="display:inline-block;background:#1d4ed8;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:12px 22px;border-radius:10px;">${escapeHtml(
          actionLabel
        )}</a></div>`;
      }
    } catch {
      safeButtonHtml = '';
    }
  }

  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
      <div style="background:#1e3a8a;color:#ffffff;padding:18px 24px;">
        <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="width:100%;">
          <tr>
            ${logoHtml ? `<td style="width:54px;vertical-align:middle;">${logoHtml}</td>` : ''}
            <td style="vertical-align:middle;">
              <div style="font-size:16px;font-weight:700;color:#ffffff;">${safeBrand}</div>
              <div style="font-size:12px;color:#bfdbfe;margin-top:2px;">${safeSub}</div>
            </td>
          </tr>
        </table>
      </div>
      <div style="padding:24px;">
        <h2 style="margin:0 0 12px 0;font-size:18px;color:#0f172a;">${escapedSubject}</h2>
        <div style="font-size:14px;line-height:1.6;color:#334155;">${escapedBody}</div>
        ${safeButtonHtml}
      </div>
      <div style="padding:14px 24px;background:#f1f5f9;font-size:11px;color:#64748b;border-top:1px solid #e2e8f0;">
        Sent via ${safeBrand}
      </div>
    </div>
  </body>
</html>`;
}

// --- Transactional Email Endpoints (Resend / Nodemailer SMTP) ---
app.get('/api/email/config', (_req, res) => {
  res.json(getEmailProvider());
});

app.post('/api/email/send', async (req, res) => {
  const { to, subject, text, actionLabel, actionUrl, brandName, brandSubtitle, logoUrl, attachment } = (req.body || {}) as {
    to?: string;
    subject?: string;
    text?: string;
    actionLabel?: string;
    actionUrl?: string;
    brandName?: string;
    brandSubtitle?: string;
    logoUrl?: string;
    attachment?: { filename?: string; content?: string; encoding?: 'utf8' | 'base64' };
  };

  const cleanTo = String(to || '').trim().toLowerCase();
  const cleanSubject = String(subject || '').trim().slice(0, 180);
  const cleanText = String(text || '').trim().slice(0, 12000);

  if (!isValidEmail(cleanTo)) {
    res.status(400).json({ sent: false, error: 'Valid recipient email address is required.' });
    return;
  }
  if (!cleanSubject || !cleanText) {
    res.status(400).json({ sent: false, error: 'Email subject and message are required.' });
    return;
  }

  let validatedAttachment: {
    filename: string;
    content: string;
    encoding: 'utf8' | 'base64';
    contentType: string;
  } | null = null;
  if (attachment && typeof attachment.content === 'string' && attachment.content.length > 0) {
    if (attachment.content.length > 2_200_000) {
      res.status(400).json({ sent: false, error: 'Email attachment exceeds 2MB size limit.' });
      return;
    }
    const rawName = String(attachment.filename || 'insight-pos-report.csv').trim();
    const safeName = /^[a-zA-Z0-9._-]{1,80}\.(csv|txt|pdf)$/i.test(rawName)
      ? rawName
      : 'insight-pos-report.csv';
    const isPdf = safeName.toLowerCase().endsWith('.pdf');
    const encoding: 'utf8' | 'base64' =
      attachment.encoding === 'base64' || isPdf ? 'base64' : 'utf8';

    let cleanContent = attachment.content;
    if (encoding === 'base64') {
      cleanContent = cleanContent.replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/=]+$/.test(cleanContent)) {
        res.status(400).json({ sent: false, error: 'Invalid base64 attachment payload.' });
        return;
      }
    }

    validatedAttachment = {
      filename: safeName,
      content: cleanContent,
      encoding,
      contentType: isPdf
        ? 'application/pdf'
        : safeName.toLowerCase().endsWith('.txt')
        ? 'text/plain; charset=utf-8'
        : 'text/csv; charset=utf-8',
    };
  }

  const emailProvider = getEmailProvider();
  if (!emailProvider.configured) {
    res.json({
      sent: false,
      configured: false,
      message: 'Email server not configured. Add RESEND_API_KEY or SMTP secrets.',
    });
    return;
  }

  const cleanBrand = String(brandName || 'Insight POS').trim().slice(0, 120) || 'Insight POS';
  const cleanSubtitle = String(brandSubtitle || 'Multi-Industry Point of Sale Cloud').trim().slice(0, 120);
  const parsedDataLogo = parseSafeDataImageUrl(logoUrl);
  const rawAppUrl = String(process.env.APP_URL || '').trim().replace(/\/+$/, '');
  const defaultBulbLogo = resolveSafeHttpsImageUrl(rawAppUrl ? `${rawAppUrl}/pwa-192x192.png` : undefined);
  const safeHttpsLogo = resolveSafeHttpsImageUrl(logoUrl) || (!parsedDataLogo ? defaultBulbLogo : null);

  const smtpHost = process.env.SMTP_HOST?.trim() || '';
  const smtpUser = process.env.SMTP_USER?.trim() || '';
  const rawSmtpPass = process.env.SMTP_PASS?.trim() || '';
  const smtpPass = /gmail\.com/i.test(smtpHost) ? rawSmtpPass.replace(/\s+/g, '') : rawSmtpPass;
  const rawSmtpFrom = process.env.SMTP_FROM?.trim() || '';
  const isFreeWebmailSender = /@(gmail|yahoo|hotmail|outlook|live)\./i.test(rawSmtpFrom);
  const resendFrom =
    process.env.RESEND_FROM?.trim() ||
    (rawSmtpFrom && !isFreeWebmailSender ? rawSmtpFrom : `${cleanBrand} <onboarding@resend.dev>`);
  const smtpFrom = rawSmtpFrom || `${cleanBrand} <${smtpUser}>`;

  const trySendViaResend = async (): Promise<{ ok: true; id?: string } | { ok: false; error: string }> => {
    try {
      const resendHtml = buildSafeBrandedEmailHtml(
        cleanSubject,
        cleanText,
        actionLabel ? String(actionLabel).slice(0, 80) : undefined,
        actionUrl ? String(actionUrl).slice(0, 500) : undefined,
        cleanBrand,
        cleanSubtitle,
        safeHttpsLogo
      );

      const resendRes = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        signal: AbortSignal.timeout(12000),
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY?.trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: resendFrom,
          to: [cleanTo],
          subject: cleanSubject,
          text: cleanText,
          html: resendHtml,
          ...(validatedAttachment
            ? {
                attachments: [
                  {
                    filename: validatedAttachment.filename,
                    content:
                      validatedAttachment.encoding === 'base64'
                        ? validatedAttachment.content
                        : Buffer.from(validatedAttachment.content, 'utf8').toString('base64'),
                  },
                ],
              }
            : {}),
        }),
      });
      const resendJson = (await resendRes.json().catch(() => ({}))) as { id?: string; message?: string };
      if (resendRes.ok) {
        return { ok: true, id: resendJson.id };
      }
      return { ok: false, error: resendJson.message || `Resend returned HTTP ${resendRes.status}` };
    } catch (resendErr) {
      return {
        ok: false,
        error: resendErr instanceof Error ? resendErr.message : 'Resend API request failed.',
      };
    }
  };

  const trySendViaSmtp = async (): Promise<{ ok: true; id?: string } | { ok: false; error: string }> => {
    const smtpAttachments: Array<{
      filename: string;
      content: Buffer | string;
      contentType?: string;
      cid?: string;
      contentDisposition?: 'inline' | 'attachment';
    }> = [];

    let smtpLogoSrc: string | null = safeHttpsLogo;
    if (!smtpLogoSrc && parsedDataLogo) {
      smtpLogoSrc = 'cid:store-logo';
      smtpAttachments.push({
        filename: `store-logo.${parsedDataLogo.ext}`,
        content: Buffer.from(parsedDataLogo.base64, 'base64'),
        contentType: parsedDataLogo.mime,
        cid: 'store-logo',
        contentDisposition: 'inline',
      });
    }

    if (validatedAttachment) {
      smtpAttachments.push({
        filename: validatedAttachment.filename,
        content:
          validatedAttachment.encoding === 'base64'
            ? Buffer.from(validatedAttachment.content, 'base64')
            : validatedAttachment.content,
        contentType: validatedAttachment.contentType,
        contentDisposition: 'attachment',
      });
    }

    const smtpHtml = buildSafeBrandedEmailHtml(
      cleanSubject,
      cleanText,
      actionLabel ? String(actionLabel).slice(0, 80) : undefined,
      actionUrl ? String(actionUrl).slice(0, 500) : undefined,
      cleanBrand,
      cleanSubtitle,
      smtpLogoSrc
    );

    const configuredPort = Number(process.env.SMTP_PORT || 465);
    const portsToTry = configuredPort === 465 ? [465, 587] : configuredPort === 587 ? [587, 465] : [configuredPort];
    let lastError = 'SMTP dispatch failed.';

    for (const port of portsToTry) {
      try {
        const transporter = nodemailer.createTransport({
          host: smtpHost,
          port,
          secure: port === 465,
          requireTLS: port === 587,
          connectionTimeout: 10000,
          greetingTimeout: 10000,
          socketTimeout: 15000,
          auth: {
            user: smtpUser,
            pass: smtpPass,
          },
        });

        const info = await transporter.sendMail({
          from: smtpFrom,
          to: cleanTo,
          subject: cleanSubject,
          text: cleanText,
          html: smtpHtml,
          ...(smtpAttachments.length > 0 ? { attachments: smtpAttachments } : {}),
        });
        return { ok: true, id: info.messageId };
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'SMTP dispatch failed.';
        const isAuthFailure = /535|auth|invalid login|username and password/i.test(lastError);
        if (isAuthFailure) break;
      }
    }
    return { ok: false, error: lastError };
  };

  const errors: string[] = [];
  for (const method of emailProvider.preferredOrder) {
    const result = method === 'resend' ? await trySendViaResend() : await trySendViaSmtp();
    if (result.ok) {
      res.json({ sent: true, configured: true, provider: method, id: result.id });
      return;
    }
    errors.push(`${method === 'resend' ? 'Resend' : 'SMTP'}: ${result.error}`);
  }

  res.status(502).json({
    sent: false,
    configured: true,
    error: errors.join('; ') || 'Email delivery failed.',
  });
});

// --- Paystack Subscription Billing Endpoints ---
app.get('/api/paystack/config', (_req, res) => {
  res.json({
    configured: Boolean(process.env.PAYSTACK_SECRET_KEY?.trim()),
  });
});

app.post('/api/paystack/initialize', async (req, res) => {
  const { email, plan, callbackUrl } = (req.body || {}) as {
    email?: string;
    plan?: string;
    callbackUrl?: string;
  };

  const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
  if (!secretKey) {
    res.status(400).json({
      configured: false,
      error: 'Paystack gateway is not configured on this server. Use M-Pesa STK Push instead.',
    });
    return;
  }

  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!isValidEmail(cleanEmail)) {
    res.status(400).json({ error: 'Enter a valid billing email address.' });
    return;
  }

  if (
    plan !== 'standard' &&
    plan !== 'premium' &&
    plan !== 'basic' &&
    plan !== 'pro' &&
    plan !== 'professional'
  ) {
    res.status(400).json({ error: 'Select Standard (KSh 950/mo) or Premium (KSh 1,350/mo) plan.' });
    return;
  }

  const normalizedPlan = normalizePlanId(plan);
  const amountKobo = PLAN_PRICING_KOBO[normalizedPlan];
  const safeCallback = resolveSafePaystackCallback(callbackUrl);

  try {
    const initRes = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      signal: AbortSignal.timeout(12000),
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: cleanEmail,
        amount: amountKobo,
        currency: 'KES',
        channels: ['card', 'mobile_money', 'bank'],
        ...(safeCallback ? { callback_url: safeCallback } : {}),
        metadata: {
          plan,
          product: 'Insight POS',
        },
      }),
    });

    const initJson = (await initRes.json()) as {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string; access_code?: string; reference?: string };
    };

    if (!initRes.ok || !initJson.status || !initJson.data?.authorization_url) {
      res.status(502).json({
        error: initJson.message || 'Paystack checkout initialization failed.',
      });
      return;
    }

    res.json({
      configured: true,
      authorizationUrl: initJson.data.authorization_url,
      reference: initJson.data.reference,
      amountKes: amountKobo / 100,
      plan,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Paystack gateway unreachable.',
    });
  }
});

app.get('/api/paystack/verify/:reference', async (req, res) => {
  const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
  if (!secretKey) {
    res.status(400).json({ error: 'PAYSTACK_SECRET_KEY is not configured.' });
    return;
  }

  const reference = String(req.params.reference || '').trim();
  if (!/^[a-zA-Z0-9._-]{4,120}$/.test(reference)) {
    res.status(400).json({ error: 'Invalid Paystack transaction reference.' });
    return;
  }

  try {
    const verifyRes = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      {
        signal: AbortSignal.timeout(12000),
        headers: {
          Authorization: `Bearer ${secretKey}`,
        },
      }
    );

    const verifyJson = (await verifyRes.json()) as {
      status?: boolean;
      message?: string;
      data?: {
        status?: string;
        reference?: string;
        amount?: number;
        currency?: string;
        channel?: string;
        paid_at?: string;
        metadata?: { plan?: string };
        customer?: { email?: string };
      };
    };

    const data = verifyJson.data;
    if (!verifyRes.ok || !verifyJson.status || !data || data.status !== 'success') {
      res.status(400).json({
        verified: false,
        error: data?.status
          ? `Payment status is "${data.status}". Complete checkout first.`
          : verifyJson.message || 'Paystack verification failed.',
      });
      return;
    }

    if (data.currency !== 'KES') {
      res.status(400).json({ verified: false, error: 'Invalid payment currency.' });
      return;
    }

    const amountPaid = Number(data.amount || 0);
    const metaPlan = data.metadata?.plan;
    const plan: 'standard' | 'premium' =
      metaPlan === 'premium' ||
      metaPlan === 'professional' ||
      metaPlan === 'pro' ||
      amountPaid >= PLAN_PRICING_KOBO.premium
        ? 'premium'
        : 'standard';
    const expectedAmount = PLAN_PRICING_KOBO[plan];

    if (amountPaid < expectedAmount) {
      res.status(400).json({
        verified: false,
        error: `Paid amount (${amountPaid / 100} KES) is below plan minimum.`,
      });
      return;
    }

    res.json({
      verified: true,
      reference: data.reference || reference,
      plan,
      amountKes: Math.round(amountPaid / 100),
      channel: data.channel || 'paystack',
      customerEmail: data.customer?.email || '',
      paidAt: data.paid_at || new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({
      verified: false,
      error: err instanceof Error ? err.message : 'Paystack verification failed.',
    });
  }
});

// --- POS Card Checkout via Paystack (when PAYSTACK_SECRET_KEY is configured) ---
app.post('/api/paystack/pos/initialize', async (req, res) => {
  const { email, amountKes, receiptRef, callbackUrl } = (req.body || {}) as {
    email?: string;
    amountKes?: number;
    receiptRef?: string;
    callbackUrl?: string;
  };

  const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
  if (!secretKey) {
    res.json({
      configured: false,
      message: 'Paystack API key not configured. Process card on PDQ terminal and enter Auth Code.',
    });
    return;
  }

  const numericKes = Number(amountKes || 0);
  if (!Number.isFinite(numericKes) || numericKes < 1 || numericKes > 10000000) {
    res.status(400).json({ error: 'Valid payment amount in KSh is required.' });
    return;
  }

  const cleanEmail = isValidEmail(String(email || '').trim().toLowerCase())
    ? String(email).trim().toLowerCase()
    : 'counter@bluecrosspos.local';
  const safeCallback = resolveSafePaystackCallback(callbackUrl);

  try {
    const initRes = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      signal: AbortSignal.timeout(12000),
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: cleanEmail,
        amount: Math.round(numericKes * 100),
        currency: 'KES',
        channels: ['card'],
        ...(safeCallback ? { callback_url: safeCallback } : {}),
        metadata: {
          purpose: 'pos_sale',
          receiptRef: String(receiptRef || 'POS').slice(0, 40),
          product: 'Insight POS',
        },
      }),
    });

    const initJson = (await initRes.json()) as {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string; reference?: string };
    };

    if (!initRes.ok || !initJson.status || !initJson.data?.authorization_url) {
      res.status(502).json({
        error: initJson.message || 'Paystack card checkout initialization failed.',
      });
      return;
    }

    res.json({
      configured: true,
      authorizationUrl: initJson.data.authorization_url,
      reference: initJson.data.reference,
      amountKes: numericKes,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Paystack gateway unreachable.',
    });
  }
});

app.get('/api/paystack/pos/verify/:reference', async (req, res) => {
  const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
  if (!secretKey) {
    res.status(400).json({ verified: false, error: 'PAYSTACK_SECRET_KEY is not configured.' });
    return;
  }

  const reference = String(req.params.reference || '').trim();
  if (!/^[a-zA-Z0-9._-]{4,120}$/.test(reference)) {
    res.status(400).json({ verified: false, error: 'Invalid Paystack transaction reference.' });
    return;
  }
  const minAmountKes = Math.max(0, Number(req.query.amountKes || 0));

  try {
    const verifyRes = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      {
        signal: AbortSignal.timeout(12000),
        headers: { Authorization: `Bearer ${secretKey}` },
      }
    );
    const verifyJson = (await verifyRes.json()) as {
      status?: boolean;
      message?: string;
      data?: {
        status?: string;
        reference?: string;
        amount?: number;
        currency?: string;
        channel?: string;
        paid_at?: string;
      };
    };

    const data = verifyJson.data;
    if (!verifyRes.ok || !verifyJson.status || !data || data.status !== 'success') {
      res.status(400).json({
        verified: false,
        error: data?.status
          ? `Card payment status is "${data.status}". Complete checkout before confirming.`
          : verifyJson.message || 'Card payment not verified.',
      });
      return;
    }
    if (data.currency !== 'KES') {
      res.status(400).json({ verified: false, error: 'Invalid payment currency.' });
      return;
    }
    const paidKes = Number(data.amount || 0) / 100;
    if (minAmountKes > 0 && paidKes + 0.01 < minAmountKes) {
      res.status(400).json({
        verified: false,
        error: `Verified card amount (KSh ${paidKes.toFixed(2)}) is below payable amount.`,
      });
      return;
    }

    res.json({
      verified: true,
      reference: data.reference || reference,
      amountKes: paidKes,
      channel: data.channel || 'card',
      paidAt: data.paid_at || new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({
      verified: false,
      error: err instanceof Error ? err.message : 'Paystack card verification failed.',
    });
  }
});

// --- Per-User M-Pesa Daraja STK Push & Verification ---
interface MpesaStkState {
  checkoutRequestId: string;
  status: 'pending' | 'completed' | 'failed';
  mpesaReceiptNumber?: string;
  payerName?: string;
  resultCode?: number;
  resultDesc?: string;
  env?: 'sandbox' | 'production';
  simulated?: boolean;
  phone?: string;
  amount?: number;
  accountReference?: string;
  updatedAt: number;
}

const mpesaStkStatusMap = new BoundedCacheMap<string, MpesaStkState>({
  maxEntries: 20_000,
  ttlMs: 30 * 60 * 1000,
});

function pruneMpesaStatusCache() {
  mpesaStkStatusMap.prune();
}

function getEffectiveDarajaEnv(rawEnv?: string): 'sandbox' | 'production' {
  if (rawEnv === 'production') return 'production';
  if (rawEnv === 'sandbox') return 'sandbox';
  return process.env.MPESA_ENV === 'production' ? 'production' : 'sandbox';
}

function resolveEffectiveDarajaCreds(daraja?: DarajaInput) {
  const clientKey = String(daraja?.consumerKey || '').trim();
  const clientSecret = String(daraja?.consumerSecret || '').trim();
  const clientShortCode = String(daraja?.shortCode || '').trim();
  const clientTillNumber = String(daraja?.tillNumber || '').trim();
  const clientPasskey = String(daraja?.passkey || '').trim();
  const hasAllClient = Boolean(clientKey && clientSecret && clientShortCode && clientPasskey);

  const env = getEffectiveDarajaEnv(daraja?.darajaEnv);
  if (hasAllClient) {
    return {
      env,
      source: 'settings' as const,
      consumerKey: clientKey,
      consumerSecret: clientSecret,
      shortCode: clientShortCode,
      tillNumber: clientTillNumber,
      passkey: clientPasskey,
      callbackUrl: daraja?.callbackUrl,
      transactionType:
        daraja?.transactionType === 'CustomerBuyGoodsOnline'
          ? ('CustomerBuyGoodsOnline' as const)
          : ('CustomerPayBillOnline' as const),
    };
  }

  // Only allow server env fallback when both requested env and server env are sandbox
  const serverEnv = process.env.MPESA_ENV === 'production' ? 'production' : 'sandbox';
  const envKey = String(process.env.MPESA_CONSUMER_KEY || '').trim();
  const envSecret = String(process.env.MPESA_CONSUMER_SECRET || '').trim();
  const envShortCode = String(process.env.MPESA_SHORTCODE || '').trim();
  const envTillNumber = String(process.env.MPESA_TILL_NUMBER || '').trim();
  const envPasskey = String(process.env.MPESA_PASSKEY || '').trim();
  if (
    env === 'sandbox' &&
    serverEnv === 'sandbox' &&
    envKey &&
    envSecret &&
    envShortCode &&
    envPasskey
  ) {
    return {
      env: 'sandbox' as const,
      source: 'server_env' as const,
      consumerKey: envKey,
      consumerSecret: envSecret,
      shortCode: envShortCode,
      tillNumber: envTillNumber,
      passkey: envPasskey,
      callbackUrl: daraja?.callbackUrl || process.env.MPESA_CALLBACK_URL,
      transactionType:
        daraja?.transactionType === 'CustomerBuyGoodsOnline'
          ? ('CustomerBuyGoodsOnline' as const)
          : ('CustomerPayBillOnline' as const),
    };
  }

  return {
    env,
    source: 'missing' as const,
    consumerKey: '',
    consumerSecret: '',
    shortCode: '',
    tillNumber: '',
    passkey: '',
    callbackUrl: daraja?.callbackUrl,
    transactionType:
      daraja?.transactionType === 'CustomerBuyGoodsOnline'
        ? ('CustomerBuyGoodsOnline' as const)
        : ('CustomerPayBillOnline' as const),
  };
}

function generateSimReceiptCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 7; i += 1) {
    suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `SIM${suffix}`;
}

function sanitizeMpesaName(raw?: unknown): string | undefined {
  const cleaned = String(raw ?? '')
    .replace(/[^\p{L}\p{N}\s.'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  return cleaned || undefined;
}

interface StkCallbackPayload {
  CheckoutRequestID?: string;
  MerchantRequestID?: string;
  ResultCode?: number;
  ResultDesc?: string;
  FirstName?: string;
  MiddleName?: string;
  LastName?: string;
  FullName?: string;
  CustomerName?: string;
  PayerName?: string;
  CallbackMetadata?: { Item?: Array<{ Name?: string; Value?: unknown }> };
}

function extractMpesaPayerName(
  cb?: StkCallbackPayload,
  rootBody?: Record<string, unknown>
): string | undefined {
  const items = cb?.CallbackMetadata?.Item || [];
  const getItem = (key: string) =>
    items.find((i) => String(i.Name || '').toLowerCase() === key.toLowerCase())?.Value;

  const directFull =
    getItem('FullName') ||
    getItem('CustomerName') ||
    getItem('PayerName') ||
    cb?.FullName ||
    cb?.CustomerName ||
    cb?.PayerName ||
    rootBody?.FullName ||
    rootBody?.CustomerName ||
    rootBody?.PayerName;
  const cleanedFull = sanitizeMpesaName(directFull);
  if (cleanedFull) return cleanedFull;

  const first = getItem('FirstName') || cb?.FirstName || rootBody?.FirstName;
  const middle = getItem('MiddleName') || cb?.MiddleName || rootBody?.MiddleName;
  const last = getItem('LastName') || cb?.LastName || rootBody?.LastName;
  const joined = [first, middle, last]
    .map((p) => sanitizeMpesaName(p))
    .filter(Boolean)
    .join(' ');
  return sanitizeMpesaName(joined);
}

async function applyMpesaStkCallbackPayload(
  cb: StkCallbackPayload | undefined,
  options?: { skipSubscription?: boolean; simulated?: boolean; rootBody?: Record<string, unknown> }
): Promise<MpesaStkState | null> {
  if (!cb?.CheckoutRequestID) return null;
  pruneMpesaStatusCache();
  const existing = mpesaStkStatusMap.get(cb.CheckoutRequestID);
  const receiptItem = cb.CallbackMetadata?.Item?.find((i) => i.Name === 'MpesaReceiptNumber');
  const receiptCode = receiptItem?.Value ? String(receiptItem.Value) : undefined;
  const payerName = extractMpesaPayerName(cb, options?.rootBody) || existing?.payerName;
  const resultCode = Number(cb.ResultCode);
  const nextState: MpesaStkState = {
    checkoutRequestId: cb.CheckoutRequestID,
    status: resultCode === 0 ? 'completed' : 'failed',
    mpesaReceiptNumber: receiptCode,
    ...(payerName ? { payerName } : {}),
    resultCode,
    resultDesc: cb.ResultDesc || undefined,
    env: options?.simulated ? 'sandbox' : existing?.env,
    simulated: options?.simulated ?? existing?.simulated,
    phone: existing?.phone,
    amount: existing?.amount,
    accountReference: existing?.accountReference,
    updatedAt: Date.now(),
  };
  mpesaStkStatusMap.set(cb.CheckoutRequestID, nextState);
  if (!options?.skipSubscription && !nextState.simulated) {
    await billingBundle.processSubscriptionMpesaCallback({
      CheckoutRequestID: cb.CheckoutRequestID,
      ResultCode: cb.ResultCode,
      ResultDesc: cb.ResultDesc,
      receiptCode,
    });
  }
  return nextState;
}

app.get('/api/mpesa/sandbox/status', (_req, res) => {
  const serverEnv = process.env.MPESA_ENV === 'production' ? 'production' : 'sandbox';
  const hasServerSandboxEnv =
    serverEnv === 'sandbox' &&
    Boolean(
      process.env.MPESA_CONSUMER_KEY?.trim() &&
        process.env.MPESA_CONSUMER_SECRET?.trim() &&
        process.env.MPESA_SHORTCODE?.trim() &&
        process.env.MPESA_PASSKEY?.trim()
    );
  res.json({
    serverSandboxConfigured: hasServerSandboxEnv,
    callbackEndpoint: '/api/mpesa/callback',
  });
});

app.post('/api/mpesa/sandbox/stkpush', (req, res) => {
  const { phone, amount, accountReference, transactionDesc, shortCode } = (req.body || {}) as {
    phone?: string;
    amount?: number;
    accountReference?: string;
    transactionDesc?: string;
    shortCode?: string;
  };

  const startedAt = Date.now();
  const normalizedPhone = normalizeKenyanPhone(String(phone || ''));
  const numericAmount = Math.ceil(Number(amount) || 0);

  if (!/^254[17]\d{8}$/.test(normalizedPhone)) {
    res.status(400).json({ error: 'Enter a valid Kenyan M-Pesa number (e.g. 0712345678).' });
    return;
  }
  if (numericAmount < 1 || numericAmount > 1_000_000) {
    res.status(400).json({ error: 'Simulated amount must be between KSh 1 and KSh 1,000,000.' });
    return;
  }

  const cleanRef = String(accountReference || 'SANDBOX-POS').replace(/[^\w\s-]/g, '').slice(0, 12) || 'SANDBOX-POS';
  const cleanDesc = String(transactionDesc || 'POS Sim Sale').replace(/[^\w\s-]/g, '').slice(0, 13) || 'POS Sim Sale';
  const cleanShortCode = String(shortCode || '174379').replace(/\D/g, '').slice(0, 12) || '174379';
  const timestamp = new Date()
    .toISOString()
    .replace(/[-:TZ.]/g, '')
    .slice(0, 14);
  const randSuffix = Math.random().toString(36).slice(2, 8).toUpperCase();
  const merchantRequestId = `SIM-${timestamp.slice(-6)}-${randSuffix}`;
  const checkoutRequestId = `ws_CO_SIM_${timestamp}_${randSuffix}`;

  pruneMpesaStatusCache();
  mpesaStkStatusMap.set(checkoutRequestId, {
    checkoutRequestId,
    status: 'pending',
    resultDesc: 'Simulated STK Push sent. Enter PIN on the virtual phone prompt.',
    env: 'sandbox',
    simulated: true,
    phone: normalizedPhone,
    amount: numericAmount,
    accountReference: cleanRef,
    updatedAt: Date.now(),
  });

  const latencyMs = Math.max(12, Date.now() - startedAt + 18);
  res.json({
    configured: true,
    simulated: true,
    mode: 'sandbox_sim',
    env: 'sandbox',
    phone: normalizedPhone,
    amount: numericAmount,
    shortCode: cleanShortCode,
    checkoutRequestId,
    merchantRequestId,
    message: 'Sandbox prompt dispatched. Confirm or cancel on the virtual phone below.',
    diagnostics: {
      endpoint: '/api/mpesa/sandbox/stkpush',
      env: 'sandbox',
      httpStatus: 200,
      latencyMs,
      responseCode: '0',
      merchantRequestId,
      checkoutRequestId,
      timestamp,
      callbackUrl: resolveSafeCallbackUrl(undefined),
      requestPreview: {
        BusinessShortCode: cleanShortCode,
        Password: '[REDACTED_BASE64]',
        Timestamp: timestamp,
        TransactionType: 'CustomerPayBillOnline',
        Amount: numericAmount,
        PartyA: normalizedPhone,
        PartyB: cleanShortCode,
        PhoneNumber: normalizedPhone,
        AccountReference: cleanRef,
        TransactionDesc: cleanDesc,
      },
    },
  });
});

app.post('/api/mpesa/sandbox/simulate-callback', async (req, res) => {
  const { checkoutRequestId, outcome, pin, customerName } = (req.body || {}) as {
    checkoutRequestId?: string;
    outcome?: 'success' | 'cancelled' | 'insufficient_funds' | 'wrong_pin' | 'timeout';
    pin?: string;
    customerName?: string;
  };

  const startedAt = Date.now();
  const cleanId = String(checkoutRequestId || '').trim();
  if (!cleanId || cleanId.length > 80 || !/^[\w-]+$/.test(cleanId)) {
    res.status(400).json({ error: 'Valid CheckoutRequestID is required.' });
    return;
  }

  const existing = mpesaStkStatusMap.get(cleanId);
  if (!existing) {
    res.status(404).json({ error: 'No active STK Push session found for this CheckoutRequestID. Send a new prompt first.' });
    return;
  }

  // Strictly block simulation against live production requests
  if (existing.env === 'production') {
    res.status(403).json({ error: 'Cannot simulate phone PIN confirmation on a production M-Pesa transaction.' });
    return;
  }

  const chosenOutcome = outcome || 'success';
  if (chosenOutcome === 'success' && pin !== undefined && String(pin).trim().length > 0) {
    if (!/^\d{4}$/.test(String(pin).trim())) {
      res.status(400).json({ error: 'Enter a 4-digit sandbox PIN (e.g. 1234).' });
      return;
    }
  }

  const receiptCode = generateSimReceiptCode();
  const txDate = Number(
    new Date()
      .toISOString()
      .replace(/[-:TZ.]/g, '')
      .slice(0, 14)
  );

  const outcomeMap: Record<
    NonNullable<typeof outcome>,
    { code: number; desc: string; withMetadata: boolean }
  > = {
    success: {
      code: 0,
      desc: 'The service request is processed successfully. (Sandbox simulation)',
      withMetadata: true,
    },
    cancelled: {
      code: 1032,
      desc: 'Request cancelled by user on handset.',
      withMetadata: false,
    },
    insufficient_funds: {
      code: 1,
      desc: 'The balance is insufficient for the transaction.',
      withMetadata: false,
    },
    wrong_pin: {
      code: 2001,
      desc: 'The initiator information is invalid (wrong M-Pesa PIN).',
      withMetadata: false,
    },
    timeout: {
      code: 1037,
      desc: 'DS timeout user cannot be reached.',
      withMetadata: false,
    },
  };

  const selected = outcomeMap[chosenOutcome];
  if (!selected) {
    res.status(400).json({ error: 'Unsupported simulation outcome.' });
    return;
  }

  const cleanCustomerName = sanitizeMpesaName(customerName);
  const nameParts = cleanCustomerName ? cleanCustomerName.split(' ') : [];
  const nameMetadataItems: Array<{ Name: string; Value: string }> =
    nameParts.length === 1
      ? [{ Name: 'FirstName', Value: nameParts[0] }]
      : nameParts.length === 2
      ? [
          { Name: 'FirstName', Value: nameParts[0] },
          { Name: 'LastName', Value: nameParts[1] },
        ]
      : nameParts.length >= 3
      ? [
          { Name: 'FirstName', Value: nameParts[0] },
          { Name: 'MiddleName', Value: nameParts.slice(1, -1).join(' ') },
          { Name: 'LastName', Value: nameParts[nameParts.length - 1] },
        ]
      : [];

  const stkCallback: StkCallbackPayload = {
    MerchantRequestID: `SIM-MR-${cleanId.slice(-8)}`,
    CheckoutRequestID: cleanId,
    ResultCode: selected.code,
    ResultDesc: selected.desc,
    ...(selected.withMetadata
      ? {
          CallbackMetadata: {
            Item: [
              { Name: 'Amount', Value: existing.amount || 1 },
              { Name: 'MpesaReceiptNumber', Value: receiptCode },
              { Name: 'TransactionDate', Value: txDate },
              { Name: 'PhoneNumber', Value: existing.phone || '254708374149' },
              ...nameMetadataItems,
            ],
          },
        }
      : {}),
  };

  const callbackPayload = { Body: { stkCallback } };
  const nextState = await applyMpesaStkCallbackPayload(stkCallback, {
    skipSubscription: true,
    simulated: true,
  });

  res.json({
    ok: true,
    simulated: true,
    outcome: chosenOutcome,
    state: nextState,
    callbackPayload,
    diagnostics: {
      endpoint: '/api/mpesa/callback',
      simulatedVia: '/api/mpesa/sandbox/simulate-callback',
      env: 'sandbox',
      httpStatus: 200,
      latencyMs: Math.max(8, Date.now() - startedAt),
      resultCode: selected.code,
      resultDesc: selected.desc,
      mpesaReceiptNumber: selected.withMetadata ? receiptCode : undefined,
      payerName: selected.withMetadata ? nextState?.payerName : undefined,
    },
  });
});

app.post('/api/mpesa/stkpush', async (req, res) => {
  const { phone, amount, accountReference, transactionDesc, daraja, businessId } = (req.body || {}) as {
    phone?: string;
    amount?: number;
    accountReference?: string;
    transactionDesc?: string;
    daraja?: DarajaInput;
    businessId?: string;
  };

  const startedAt = Date.now();
  const serverBizDaraja = businessId
    ? businessMpesaCache.get(sanitizeBusinessKey(businessId))
    : undefined;
  const effectiveInput: DarajaInput | undefined =
    daraja && (daraja.consumerKey || daraja.consumerSecret || daraja.shortCode || daraja.passkey)
      ? daraja
      : serverBizDaraja;

  if (effectiveInput && effectiveInput.stkEnabled === false) {
    res.status(400).json({ error: 'M-Pesa STK Push is deactivated. Ask the business owner to enable it.' });
    return;
  }

  const normalizedPhone = normalizeKenyanPhone(String(phone || ''));
  const numericAmount = Math.ceil(Number(amount) || 0);

  if (!/^254[17]\d{8}$/.test(normalizedPhone)) {
    res.status(400).json({ error: 'Enter a valid M-Pesa number (e.g. 0712345678).' });
    return;
  }
  if (numericAmount < 1) {
    res.status(400).json({ error: 'Amount must be at least KSh 1.' });
    return;
  }

  const creds = resolveEffectiveDarajaCreds(effectiveInput);
  const { consumerKey, consumerSecret, shortCode, tillNumber, passkey, env, transactionType } = creds;
  const partyB =
    transactionType === 'CustomerBuyGoodsOnline' && tillNumber ? tillNumber : shortCode;

  if (!consumerKey || !consumerSecret || !shortCode || !passkey) {
    res.json({
      configured: false,
      mode: 'manual_till',
      env,
      phone: normalizedPhone,
      amount: numericAmount,
      checkoutRequestId: `TILL-${Date.now()}`,
      message: 'Daraja credentials missing. Pay manually or run the Sandbox Simulator.',
      diagnostics: {
        endpoint: '/api/mpesa/stkpush',
        env,
        httpStatus: 200,
        latencyMs: Date.now() - startedAt,
        credentialSource: 'missing',
      },
    });
    return;
  }

  try {
    const baseUrl = getDarajaBaseUrl(env);
    const tokenResult = await fetchDarajaAccessToken({
      baseUrl,
      env,
      consumerKey,
      consumerSecret,
      source: creds.source,
    });
    if (!tokenResult.ok) {
      res.status(502).json({
        error: tokenResult.error,
        diagnostics: {
          endpoint: `${baseUrl}/oauth/v1/generate`,
          env,
          httpStatus: tokenResult.status,
          latencyMs: Date.now() - startedAt,
          credentialSource: creds.source,
        },
      });
      return;
    }

    const timestamp = formatDarajaTimestampEAT();
    const password = Buffer.from(`${shortCode}${passkey}${timestamp}`).toString('base64');
    const callbackUrl = resolveSafeCallbackUrl(creds.callbackUrl, req);
    const cleanAccountRef = sanitizeDarajaRef(accountReference, 'InsightPOS', 12);
    const cleanTxDesc = sanitizeDarajaRef(transactionDesc, 'POS Payment', 13);

    const stkRes = await fetch(`${baseUrl}/mpesa/stkpush/v1/processrequest`, {
      method: 'POST',
      signal: AbortSignal.timeout(12000),
      headers: {
        Authorization: `Bearer ${tokenResult.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        BusinessShortCode: shortCode,
        Password: password,
        Timestamp: timestamp,
        TransactionType: transactionType,
        Amount: numericAmount,
        PartyA: normalizedPhone,
        PartyB: partyB,
        PhoneNumber: normalizedPhone,
        CallBackURL: callbackUrl,
        AccountReference: cleanAccountRef,
        TransactionDesc: cleanTxDesc,
      }),
    });

    const parsedStk = await safeReadJson<{
      MerchantRequestID?: string;
      CheckoutRequestID?: string;
      ResponseCode?: string;
      ResponseDescription?: string;
      CustomerMessage?: string;
      errorMessage?: string;
      errorCode?: string;
    }>(stkRes);
    const stkData = parsedStk.data || {};

    const latencyMs = Date.now() - startedAt;

    if (!parsedStk.ok) {
      res.status(502).json({
        error: `Safaricom gateway returned an unexpected response (HTTP ${stkRes.status}). Please retry or enter the M-Pesa code manually.`,
        diagnostics: {
          endpoint: `${baseUrl}/mpesa/stkpush/v1/processrequest`,
          env,
          httpStatus: stkRes.status,
          latencyMs,
          credentialSource: creds.source,
        },
      });
      return;
    }

    if (!stkRes.ok || stkData.ResponseCode !== '0') {
      const code = stkData.errorCode || stkData.ResponseCode || '';
      const rawMsg =
        stkData.errorMessage ||
        stkData.CustomerMessage ||
        stkData.ResponseDescription ||
        `Safaricom STK Push rejected (HTTP ${stkRes.status}).`;
      const isAgentStoreMismatch = /agent number|store number/i.test(rawMsg);
      const hint = isAgentStoreMismatch
        ? ' For Buy Goods Till: open Settings → M-Pesa Daraja, put your Store / Head Office number in "Store Shortcode", and put your Buy Goods Till number in "Till Number (PartyB)". If you use Paybill, switch Channel Type to Paybill.'
        : code === '404.001.03'
        ? ' Verify your Shortcode, Passkey, and Production/Sandbox mode match.'
        : code === '400.002.02'
        ? ' Check your Callback URL (must be public HTTPS) and Shortcode.'
        : '';
      res.status(502).json({
        error: `${rawMsg}${hint}`,
        diagnostics: {
          endpoint: `${baseUrl}/mpesa/stkpush/v1/processrequest`,
          env,
          httpStatus: stkRes.status,
          latencyMs,
          responseCode: code,
          credentialSource: creds.source,
          rawResponse: {
            errorCode: stkData.errorCode,
            errorMessage: stkData.errorMessage,
            ResponseCode: stkData.ResponseCode,
            ResponseDescription: stkData.ResponseDescription,
            CustomerMessage: stkData.CustomerMessage,
          },
        },
      });
      return;
    }

    if (stkData.CheckoutRequestID) {
      pruneMpesaStatusCache();
      mpesaStkStatusMap.set(stkData.CheckoutRequestID, {
        checkoutRequestId: stkData.CheckoutRequestID,
        status: 'pending',
        resultDesc: 'Awaiting M-Pesa PIN confirmation on customer phone.',
        env,
        simulated: false,
        phone: normalizedPhone,
        amount: numericAmount,
        accountReference: cleanAccountRef,
        updatedAt: Date.now(),
      });
    }

    res.json({
      configured: true,
      mode: 'daraja_stk',
      env,
      phone: normalizedPhone,
      amount: numericAmount,
      shortCode,
      merchantRequestId: stkData.MerchantRequestID,
      checkoutRequestId: stkData.CheckoutRequestID,
      message: stkData.CustomerMessage || 'STK Push sent. Enter M-Pesa PIN on phone.',
      diagnostics: {
        endpoint: `${baseUrl}/mpesa/stkpush/v1/processrequest`,
        env,
        httpStatus: stkRes.status,
        latencyMs,
        credentialSource: creds.source,
        responseCode: stkData.ResponseCode,
        merchantRequestId: stkData.MerchantRequestID,
        checkoutRequestId: stkData.CheckoutRequestID,
        callbackUrl,
        timestamp,
        requestPreview: {
          BusinessShortCode: shortCode,
          Password: '[REDACTED_BASE64]',
          Timestamp: timestamp,
          TransactionType: transactionType,
          Amount: numericAmount,
          PartyA: normalizedPhone,
          PartyB: partyB,
          PhoneNumber: normalizedPhone,
          CallBackURL: callbackUrl,
          AccountReference: cleanAccountRef,
          TransactionDesc: cleanTxDesc,
        },
      },
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'M-Pesa request failed.',
      diagnostics: {
        endpoint: '/api/mpesa/stkpush',
        env,
        httpStatus: 500,
        latencyMs: Date.now() - startedAt,
      },
    });
  }
});

app.post('/api/mpesa/stkquery', async (req, res) => {
  const { checkoutRequestId, daraja, businessId } = (req.body || {}) as {
    checkoutRequestId?: string;
    daraja?: DarajaInput;
    businessId?: string;
  };

  const startedAt = Date.now();
  const cleanId = String(checkoutRequestId || '').trim();
  if (!cleanId) {
    res.status(400).json({ status: 'failed', error: 'CheckoutRequestID is required.' });
    return;
  }

  const cached = mpesaStkStatusMap.get(cleanId);
  if (cached && cached.status !== 'pending') {
    res.json({
      ...cached,
      latencyMs: Date.now() - startedAt,
    });
    return;
  }

  // Simulated sandbox requests resolve via the virtual phone callback endpoint
  if (cached?.simulated || cleanId.startsWith('ws_CO_SIM_')) {
    res.json({
      checkoutRequestId: cleanId,
      status: 'pending',
      simulated: true,
      env: 'sandbox',
      resultDesc: 'Awaiting simulated customer phone PIN confirmation.',
      latencyMs: Date.now() - startedAt,
    });
    return;
  }

  const serverBizDaraja = businessId
    ? businessMpesaCache.get(sanitizeBusinessKey(businessId))
    : undefined;
  const effectiveInput: DarajaInput | undefined =
    daraja && (daraja.consumerKey || daraja.consumerSecret || daraja.shortCode || daraja.passkey)
      ? daraja
      : serverBizDaraja;
  const creds = resolveEffectiveDarajaCreds(effectiveInput);
  const { consumerKey, consumerSecret, shortCode, passkey, env } = creds;

  if (!consumerKey || !consumerSecret || !shortCode || !passkey) {
    res.json({
      checkoutRequestId: cleanId,
      status: 'pending',
      resultDesc: 'Daraja credentials missing — enter M-Pesa confirmation code manually.',
      latencyMs: Date.now() - startedAt,
    });
    return;
  }

  try {
    const baseUrl = getDarajaBaseUrl(env);
    const tokenResult = await fetchDarajaAccessToken({
      baseUrl,
      env,
      consumerKey,
      consumerSecret,
      source: creds.source,
    });
    if (!tokenResult.ok) {
      res.status(502).json({ status: 'pending', error: tokenResult.error });
      return;
    }
    const timestamp = formatDarajaTimestampEAT();
    const password = Buffer.from(`${shortCode}${passkey}${timestamp}`).toString('base64');

    const qRes = await fetch(`${baseUrl}/mpesa/stkpushquery/v1/query`, {
      method: 'POST',
      signal: AbortSignal.timeout(12000),
      headers: {
        Authorization: `Bearer ${tokenResult.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        BusinessShortCode: shortCode,
        Password: password,
        Timestamp: timestamp,
        CheckoutRequestID: cleanId,
      }),
    });

    const parsedQ = await safeReadJson<{
      ResultCode?: string | number;
      ResultDesc?: string;
      errorCode?: string;
      errorMessage?: string;
    }>(qRes);
    const qJson = parsedQ.data || {};

    const latencyMs = Date.now() - startedAt;

    if (!parsedQ.ok) {
      res.json({
        checkoutRequestId: cleanId,
        status: 'pending',
        resultDesc: `Safaricom query returned HTTP ${qRes.status}. Try checking again shortly.`,
        latencyMs,
      });
      return;
    }

    if (qJson.errorCode === '500.001.1001') {
      res.json({
        checkoutRequestId: cleanId,
        status: 'pending',
        resultDesc: 'Customer still entering M-Pesa PIN. Try verifying again shortly.',
        latencyMs,
      });
      return;
    }

    if (String(qJson.ResultCode) === '0') {
      const next: MpesaStkState = {
        checkoutRequestId: cleanId,
        status: 'completed',
        resultCode: 0,
        mpesaReceiptNumber: cached?.mpesaReceiptNumber || cleanId,
        resultDesc: qJson.ResultDesc || 'Payment confirmed by Safaricom M-Pesa.',
        env,
        updatedAt: Date.now(),
      };
      mpesaStkStatusMap.set(cleanId, next);
      res.json({ ...next, latencyMs });
      return;
    }

    if (qJson.ResultCode !== undefined) {
      const next: MpesaStkState = {
        checkoutRequestId: cleanId,
        status: 'failed',
        resultCode: Number(qJson.ResultCode),
        resultDesc: qJson.ResultDesc || 'M-Pesa transaction was cancelled or failed.',
        env,
        updatedAt: Date.now(),
      };
      mpesaStkStatusMap.set(cleanId, next);
      res.json({ ...next, latencyMs });
      return;
    }

    res.json({
      checkoutRequestId: cleanId,
      status: 'pending',
      resultDesc: qJson.errorMessage || 'Awaiting confirmation from Safaricom.',
      latencyMs,
    });
  } catch (err) {
    res.status(502).json({
      status: 'pending',
      error: err instanceof Error ? err.message : 'Could not verify M-Pesa STK status.',
      latencyMs: Date.now() - startedAt,
    });
  }
});

app.post('/api/mpesa/callback', async (req, res) => {
  const rootBody = (req.body || {}) as Record<string, unknown>;
  const cb = (rootBody as {
    Body?: {
      stkCallback?: StkCallbackPayload;
    };
  })?.Body?.stkCallback;

  await applyMpesaStkCallbackPayload(cb, { rootBody });
  res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
});

// --- M-Pesa C2B Paybill / Till Live Auto-Detection & Matching Feed ---
interface MpesaC2bPayment {
  transId: string;
  transType: string;
  transTime: string;
  amount: number;
  businessShortCode: string;
  billRefNumber: string;
  msisdn: string;
  payerName: string;
  env: 'sandbox' | 'production';
  simulated: boolean;
  receivedAt: number;
  claimed: boolean;
  claimedAt?: number;
  claimedByReceipt?: string;
  claimedByCashier?: string;
}

const M_PESA_C2B_MAX_ENTRIES = 5_000;
const M_PESA_C2B_TTL_MS = 24 * 60 * 60 * 1000;
const mpesaC2bPaymentsMap = new Map<string, MpesaC2bPayment>();

function pruneMpesaC2bPayments() {
  const cutoff = Date.now() - M_PESA_C2B_TTL_MS;
  for (const [key, item] of mpesaC2bPaymentsMap.entries()) {
    if (item.receivedAt < cutoff) {
      mpesaC2bPaymentsMap.delete(key);
    }
  }
  while (mpesaC2bPaymentsMap.size > M_PESA_C2B_MAX_ENTRIES) {
    const oldestKey = mpesaC2bPaymentsMap.keys().next().value;
    if (oldestKey === undefined) break;
    mpesaC2bPaymentsMap.delete(oldestKey);
  }
}

function sanitizeC2bId(raw: unknown, maxLen = 40): string {
  return String(raw ?? '')
    .replace(/[^\w-]/g, '')
    .trim()
    .slice(0, maxLen)
    .toUpperCase();
}

function recordIncomingC2bPayment(
  body: Record<string, unknown>,
  options?: { simulated?: boolean; env?: 'sandbox' | 'production' }
): MpesaC2bPayment | null {
  pruneMpesaC2bPayments();
  const transId = sanitizeC2bId(body.TransID || body.transId, 32);
  const numericAmount = Number(body.TransAmount ?? body.amount ?? 0);
  if (!transId || !Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 5_000_000) {
    return null;
  }

  const existing = mpesaC2bPaymentsMap.get(transId);
  if (existing) return existing;

  const first = sanitizeMpesaName(body.FirstName) || '';
  const middle = sanitizeMpesaName(body.MiddleName) || '';
  const last = sanitizeMpesaName(body.LastName) || '';
  const direct = sanitizeMpesaName(body.payerName || body.CustomerName || body.FullName) || '';
  const payerName = direct || [first, middle, last].filter(Boolean).join(' ') || 'M-Pesa Customer';

  const entry: MpesaC2bPayment = {
    transId,
    transType: String(body.TransactionType || body.transType || 'Pay Bill / Buy Goods').trim().slice(0, 40),
    transTime: String(body.TransTime || new Date().toISOString()).trim().slice(0, 32),
    amount: Number(numericAmount.toFixed(2)),
    businessShortCode: String(body.BusinessShortCode || body.shortCode || '').replace(/\D/g, '').slice(0, 14),
    billRefNumber: String(body.BillRefNumber || body.billRefNumber || '').replace(/[^\w\s.-]/g, '').trim().slice(0, 40),
    msisdn: String(body.MSISDN || body.msisdn || '').replace(/[^\d*+]/g, '').slice(0, 24),
    payerName,
    env: options?.env || (process.env.MPESA_ENV === 'production' ? 'production' : 'sandbox'),
    simulated: Boolean(options?.simulated),
    receivedAt: Date.now(),
    claimed: false,
  };

  mpesaC2bPaymentsMap.set(transId, entry);
  return entry;
}

// Safaricom C2B Validation webhook (must reply with ResultCode 0 to accept payment)
app.post('/api/mpesa/c2b/validation', (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const amount = Number(body.TransAmount ?? 0);
  if (!Number.isFinite(amount) || amount <= 0) {
    res.json({ ResultCode: 'C2B00013', ResultDesc: 'Invalid Amount' });
    return;
  }
  res.json({ ResultCode: '0', ResultDesc: 'Accepted' });
});

// Safaricom C2B Confirmation webhook (records real-time incoming Paybill / Till payment + payer name)
app.post('/api/mpesa/c2b/confirmation', (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  recordIncomingC2bPayment(body, { simulated: false });
  res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
});

// POS Feed: list recent incoming Paybill/Till payments for auto-matching
app.get('/api/mpesa/c2b/feed', (req, res) => {
  pruneMpesaC2bPayments();
  const shortCode = String(req.query.shortCode || '').replace(/\D/g, '').slice(0, 14);
  const unclaimedOnly = String(req.query.unclaimedOnly || 'false') === 'true';
  const rawLimit = Number(req.query.limit || 25);
  const maxItems = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.floor(rawLimit))) : 25;

  const list: MpesaC2bPayment[] = [];
  for (const payment of mpesaC2bPaymentsMap.values()) {
    if (shortCode && payment.businessShortCode && payment.businessShortCode !== shortCode && !payment.simulated) {
      continue;
    }
    if (unclaimedOnly && payment.claimed) continue;
    list.push(payment);
  }
  list.sort((a, b) => b.receivedAt - a.receivedAt);

  res.json({
    items: list.slice(0, maxItems),
    total: list.length,
    validationUrl: `${process.env.APP_URL || ''}/api/mpesa/c2b/validation`,
    confirmationUrl: `${process.env.APP_URL || ''}/api/mpesa/c2b/confirmation`,
  });
});

// Atomically claim a C2B payment for a completed sale so it cannot be reused on another receipt
app.post('/api/mpesa/c2b/claim', (req, res) => {
  pruneMpesaC2bPayments();
  const { transId, receiptNumber, cashierName } = (req.body || {}) as {
    transId?: string;
    receiptNumber?: string;
    cashierName?: string;
  };
  const cleanId = sanitizeC2bId(transId, 32);
  if (!cleanId) {
    res.status(400).json({ error: 'Valid M-Pesa TransID is required.' });
    return;
  }
  const existing = mpesaC2bPaymentsMap.get(cleanId);
  if (!existing) {
    res.status(404).json({ error: 'Payment not found in live C2B feed.' });
    return;
  }
  if (existing.claimed) {
    res.status(409).json({
      error: `Payment ${cleanId} was already matched to receipt ${existing.claimedByReceipt || 'another sale'}.`,
      payment: existing,
    });
    return;
  }
  const updated: MpesaC2bPayment = {
    ...existing,
    claimed: true,
    claimedAt: Date.now(),
    claimedByReceipt: String(receiptNumber || '').trim().slice(0, 60) || undefined,
    claimedByCashier: String(cashierName || '').trim().slice(0, 100) || undefined,
  };
  mpesaC2bPaymentsMap.set(cleanId, updated);
  res.json({ ok: true, payment: updated });
});

// Sandbox C2B Simulator: inject a realistic walk-in Paybill/Till payment into the live POS feed
app.post('/api/mpesa/c2b/sandbox-simulate', (req, res) => {
  const { amount, customerName, phone, billRefNumber, shortCode, transType } = (req.body || {}) as {
    amount?: number;
    customerName?: string;
    phone?: string;
    billRefNumber?: string;
    shortCode?: string;
    transType?: string;
  };

  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount < 1 || numericAmount > 1_000_000) {
    res.status(400).json({ error: 'Amount must be between KSh 1 and KSh 1,000,000.' });
    return;
  }
  const cleanName = sanitizeMpesaName(customerName) || 'Mary Wanjiku Kamau';
  const nameParts = cleanName.split(' ');
  const normalizedPhone = normalizeKenyanPhone(String(phone || '0708374149'));
  const cleanShortCode = String(shortCode || '174379').replace(/\D/g, '').slice(0, 12) || '174379';
  const cleanRef = String(billRefNumber || 'WALK-IN').replace(/[^\w\s.-]/g, '').trim().slice(0, 24) || 'WALK-IN';
  const transId = generateSimReceiptCode();

  const payment = recordIncomingC2bPayment(
    {
      TransID: transId,
      TransactionType: transType === 'Buy Goods' ? 'Buy Goods' : 'Pay Bill',
      TransTime: new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14),
      TransAmount: Number(numericAmount.toFixed(2)),
      BusinessShortCode: cleanShortCode,
      BillRefNumber: cleanRef,
      MSISDN: normalizedPhone,
      FirstName: nameParts[0] || cleanName,
      MiddleName: nameParts.length >= 3 ? nameParts.slice(1, -1).join(' ') : '',
      LastName: nameParts.length >= 2 ? nameParts[nameParts.length - 1] : '',
    },
    { simulated: true, env: 'sandbox' }
  );

  res.json({ ok: true, payment });
});

// Register Validation & Confirmation URLs with Safaricom Daraja for real Paybill/Till C2B detection
app.post('/api/mpesa/c2b/register', async (req, res) => {
  const { daraja, validationUrl, confirmationUrl, responseType } = (req.body || {}) as {
    daraja?: DarajaInput;
    validationUrl?: string;
    confirmationUrl?: string;
    responseType?: 'Completed' | 'Cancelled';
  };

  const creds = resolveEffectiveDarajaCreds(daraja);
  if (!creds.consumerKey || !creds.consumerSecret || !creds.shortCode) {
    res.status(400).json({ error: 'Enter Consumer Key, Consumer Secret, and Shortcode in Settings first.' });
    return;
  }

  const safeValidation = resolveSafeCallbackUrl(
    validationUrl || (process.env.APP_URL ? `${process.env.APP_URL}/api/mpesa/c2b/validation` : undefined)
  );
  const safeConfirmation = resolveSafeCallbackUrl(
    confirmationUrl || (process.env.APP_URL ? `${process.env.APP_URL}/api/mpesa/c2b/confirmation` : undefined)
  );

  try {
    const baseUrl = getDarajaBaseUrl(creds.env);
    const authToken = Buffer.from(`${creds.consumerKey}:${creds.consumerSecret}`).toString('base64');
    const tokenRes = await fetch(`${baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
      headers: { Authorization: `Basic ${authToken}` },
      signal: AbortSignal.timeout(12000),
    });
    if (!tokenRes.ok) {
      res.status(502).json({ error: 'Daraja authentication failed. Check Consumer Key and Secret.' });
      return;
    }
    const tokenJson = (await tokenRes.json()) as { access_token: string };

    const regEndpoint =
      creds.env === 'production'
        ? `${baseUrl}/mpesa/c2b/v2/registerurl`
        : `${baseUrl}/mpesa/c2b/v1/registerurl`;
    const regRes = await fetch(regEndpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: `Bearer ${tokenJson.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ShortCode: creds.shortCode,
        ResponseType: responseType === 'Cancelled' ? 'Cancelled' : 'Completed',
        ConfirmationURL: safeConfirmation,
        ValidationURL: safeValidation,
      }),
    });
    const regData = (await regRes.json().catch(() => ({}))) as {
      ResponseCode?: string;
      ResponseDescription?: string;
      errorMessage?: string;
    };

    if (!regRes.ok) {
      res.status(502).json({
        error: regData.errorMessage || regData.ResponseDescription || 'Failed to register C2B URLs with Safaricom.',
      });
      return;
    }

    res.json({
      ok: true,
      env: creds.env,
      shortCode: creds.shortCode,
      validationUrl: safeValidation,
      confirmationUrl: safeConfirmation,
      response: regData,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'C2B registration request failed.',
    });
  }
});

// --- KRA eTIMS (OSCU / VSCU) Fiscalization Proxy Routes ---
app.post('/api/etims/test-connection', async (req, res) => {
  const credentials = (req.body || {}) as EtimsCredentialsInput;
  const result = await testEtimsConnection(credentials);
  res.json(result);
});

app.post('/api/etims/submit-sale', async (req, res) => {
  const body = (req.body || {}) as {
    receiptNumber?: string;
    buyerPin?: string;
    buyerName?: string;
    cashierName?: string;
    paymentMethod?: string;
    industryId?: string;
    items?: SaleItem[];
    credentials?: EtimsCredentialsInput;
  };

  const receiptNumber = String(body.receiptNumber || '').trim();
  const items = Array.isArray(body.items) ? body.items : [];
  if (!receiptNumber || items.length === 0) {
    res.status(400).json({
      fiscalized: false,
      status: 'failed',
      errorMessage: 'Valid receiptNumber and non-empty items array are required.',
    });
    return;
  }

  const result = await dispatchSaleToEtims({
    receiptNumber,
    receiptType: 'S',
    buyerPin: body.buyerPin,
    buyerName: body.buyerName,
    cashierName: body.cashierName,
    paymentMethod: body.paymentMethod,
    industryId: body.industryId,
    items,
    credentials: body.credentials,
  });

  if (result.status === 'failed') {
    res.status(502).json(result);
    return;
  }
  res.json(result);
});

app.post('/api/etims/credit-note', async (req, res) => {
  const body = (req.body || {}) as {
    creditReceiptNumber?: string;
    originalReceiptNumber?: string;
    buyerPin?: string;
    buyerName?: string;
    cashierName?: string;
    paymentMethod?: string;
    industryId?: string;
    items?: SaleItem[];
    credentials?: EtimsCredentialsInput;
  };

  const creditReceiptNumber = String(body.creditReceiptNumber || '').trim();
  const originalReceiptNumber = String(body.originalReceiptNumber || '').trim();
  const items = Array.isArray(body.items) ? body.items : [];
  if (!creditReceiptNumber || !originalReceiptNumber || items.length === 0) {
    res.status(400).json({
      fiscalized: false,
      status: 'failed',
      errorMessage: 'creditReceiptNumber, originalReceiptNumber, and items are required.',
    });
    return;
  }

  const result = await dispatchSaleToEtims({
    receiptNumber: creditReceiptNumber,
    receiptType: 'R',
    orgReceiptNumber: originalReceiptNumber,
    buyerPin: body.buyerPin,
    buyerName: body.buyerName,
    cashierName: body.cashierName,
    paymentMethod: body.paymentMethod,
    industryId: body.industryId,
    items,
    credentials: body.credentials,
  });

  if (result.status === 'failed') {
    res.status(502).json(result);
    return;
  }
  res.json(result);
});

app.post('/api/product-image', productImageRateLimit, async (req, res) => {
  const body = (req.body || {}) as {
    brandName?: unknown;
    genericName?: unknown;
    category?: unknown;
    barcode?: unknown;
    industryId?: unknown;
    strength?: unknown;
    dosageForm?: unknown;
  };
  const brandName = typeof body.brandName === 'string' ? body.brandName.trim().slice(0, 120) : '';
  const genericName = typeof body.genericName === 'string' ? body.genericName.trim().slice(0, 120) : '';
  const barcode = typeof body.barcode === 'string' ? body.barcode.trim().slice(0, 40) : '';
  const category = typeof body.category === 'string' ? body.category.trim().slice(0, 80) : '';
  const industryId = typeof body.industryId === 'string' ? body.industryId.trim().slice(0, 32) : 'general';
  const strength = typeof body.strength === 'string' ? body.strength.trim().slice(0, 40) : '';
  const dosageForm = typeof body.dosageForm === 'string' ? body.dosageForm.trim().slice(0, 40) : '';

  if (!brandName && !genericName && !barcode) {
    res.status(400).json({ photoUrl: '', source: 'none' });
    return;
  }

  try {
    const result = await lookupAutoProductImage({
      brandName,
      genericName,
      category,
      barcode,
      industryId,
      strength,
      dosageForm,
    });
    res.setHeader('Cache-Control', result.photoUrl ? 'public, max-age=21600' : 'no-store');
    res.json(result);
  } catch {
    res.json({ photoUrl: '', source: 'none' });
  }
});

app.post('/api/scan-product-package', packageScanRateLimit, async (req, res) => {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      ok: false,
      error: 'Product package scanner service is not configured yet.',
    });
    return;
  }

  const body = (req.body || {}) as {
    imageDataUrl?: unknown;
    detectedBarcode?: unknown;
    industryId?: unknown;
    industryLabel?: unknown;
    categoryOptions?: unknown;
  };

  const rawDataUrl = typeof body.imageDataUrl === 'string' ? body.imageDataUrl.trim() : '';
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(rawDataUrl);
  if (!match) {
    res.status(400).json({ ok: false, error: 'A valid JPEG, PNG, or WebP package image is required.' });
    return;
  }
  const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const base64Data = match[2].replace(/\s+/g, '');
  if (!base64Data || base64Data.length > 3_800_000) {
    res.status(400).json({ ok: false, error: 'Image is too large. Please capture a smaller photo.' });
    return;
  }

  const detectedBarcode =
    typeof body.detectedBarcode === 'string' ? body.detectedBarcode.trim().slice(0, 64) : '';
  const industryLabel =
    typeof body.industryLabel === 'string' ? body.industryLabel.trim().slice(0, 60) : 'Retail';
  const categoryOptions = Array.isArray(body.categoryOptions)
    ? body.categoryOptions
        .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
        .map((c) => c.trim().slice(0, 60))
        .slice(0, 80)
    : [];

  try {
    const promptLines = [
      `Read the product package/label photo carefully for a ${industryLabel} point-of-sale inventory catalog.`,
      'Extract only clearly visible or strongly inferred product identity details from the packaging. Leave a field as an empty string "" if it is not visible.',
      detectedBarcode ? `A barcode reader also detected this barcode on the image: ${detectedBarcode}.` : '',
      categoryOptions.length > 0
        ? `If applicable, choose the single closest category from this exact list: ${categoryOptions.join(', ')}. Otherwise suggest a short clean category name.`
        : 'Suggest a short, clean product category name.',
      'Format expiryDate strictly as YYYY-MM-DD if a full or month/year expiry is visible (use the last day of the month if only MM/YYYY is printed). Leave expiryDate as "" if not visible.',
      'Set isRxRequired to true only if the packaging clearly marks Prescription Only / POM / Rx Only.',
    ].filter(Boolean);

    const interaction = (await runGeminiWithTimeout(
      ai,
      {
        model: GEMINI_FAST_MODEL,
        system_instruction:
          'You are a fast, accurate retail and pharmacy packaging OCR assistant. Return clean, concise product catalog metadata strictly matching the JSON schema.',
        input: [
          {
            type: 'image',
            mime_type: mimeType,
            data: base64Data,
          },
          {
            type: 'text',
            text: promptLines.join(' '),
          },
        ],
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              brandName: { type: 'string', description: 'Main product or brand name printed on the front.' },
            genericName: { type: 'string', description: 'Generic, descriptive, or variant name.' },
            activeIngredient: { type: 'string', description: 'Active ingredient, material, flavor, or key spec.' },
            manufacturer: { type: 'string', description: 'Manufacturer, brand owner, or distributor.' },
            barcode: { type: 'string', description: 'EAN/UPC barcode digits if visible on package.' },
            category: { type: 'string', description: 'Best matching product category.' },
            dosageForm: { type: 'string', description: 'Form or pack type (e.g. Tablet, Syrup, Bottle, Box, Tube, Packet, Can, Piece).' },
            strength: { type: 'string', description: 'Strength, net weight, volume, or size (e.g. 500mg, 250ml, 1kg, XL).' },
            unitOfMeasure: { type: 'string', description: 'Selling unit (e.g. Pack, Bottle, Strip (10s), Piece, Tin).' },
            batchNumber: { type: 'string', description: 'Lot or batch number if printed.' },
            expiryDate: { type: 'string', description: 'Expiry / best-before date in YYYY-MM-DD format if visible, else empty string.' },
            isRxRequired: { type: 'boolean', description: 'True only if marked POM / Rx Only.' },
            drugClass: { type: 'string', description: 'Therapeutic class or subcategory if printed/obvious.' },
            notes: { type: 'string', description: 'One short sentence summarizing what was read or any uncertain field.' },
          },
          required: [
            'brandName',
            'genericName',
            'activeIngredient',
            'manufacturer',
            'barcode',
            'category',
            'dosageForm',
            'strength',
            'unitOfMeasure',
            'batchNumber',
            'expiryDate',
            'isRxRequired',
            'drugClass',
            'notes',
          ],
        },
      },
    },
      22_000
    )) as { output_text?: string };

    const rawText = (interaction.output_text || '').trim();
    if (!rawText) {
      res.status(502).json({ ok: false, error: 'Scanner returned an empty response. Try a clearer photo.' });
      return;
    }

    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    const str = (key: string, max: number) =>
      typeof parsed[key] === 'string' ? (parsed[key] as string).trim().slice(0, max) : '';
    const rawExpiry = str('expiryDate', 20);
    const safeExpiry = /^\d{4}-\d{2}-\d{2}$/.test(rawExpiry) ? rawExpiry : '';

    res.json({
      ok: true,
      details: {
        brandName: str('brandName', 140),
        genericName: str('genericName', 140),
        activeIngredient: str('activeIngredient', 140),
        manufacturer: str('manufacturer', 120),
        barcode: str('barcode', 64) || detectedBarcode,
        category: str('category', 60),
        dosageForm: str('dosageForm', 60),
        strength: str('strength', 60),
        unitOfMeasure: str('unitOfMeasure', 40),
        batchNumber: str('batchNumber', 60),
        expiryDate: safeExpiry,
        isRxRequired: Boolean(parsed.isRxRequired),
        drugClass: str('drugClass', 80),
        notes: str('notes', 240),
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Package scan failed.';
    res.status(502).json({
      ok: false,
      error: `Could not read package photo: ${msg.slice(0, 160)}`,
    });
  }
});

async function authorizeAiAdvisorRequest(
  req: AuthedRequest,
  res: express.Response,
  rawTenantId?: string
): Promise<GoogleGenAI | null> {
  const tenantId = billingBundle.resolveTenantId(req, rawTenantId);
  let featureCheck: ReturnType<typeof billingBundle.store.checkFeature>;
  try {
    featureCheck = billingBundle.store.checkFeature(tenantId, 'ai_advisor');
  } catch (err) {
    if (err instanceof BillingNotFoundError && req.firebaseUser) {
      await billingBundle.store.syncTenant({
        tenantId,
        ownerUid: req.firebaseUser.uid,
        ownerName: req.firebaseUser.name,
        ownerEmail: req.firebaseUser.email,
      });
      featureCheck = billingBundle.store.checkFeature(tenantId, 'ai_advisor');
    } else {
      throw err;
    }
  }

  if (!featureCheck.allowed) {
    res.status(featureCheck.statusCode).json({
      ok: false,
      error:
        featureCheck.reason ||
        'AI Business Advisor requires an active Premium Plan subscription.',
      upgradeRequired: featureCheck.statusCode === 402 || featureCheck.statusCode === 403,
    });
    return null;
  }

  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      ok: false,
      error: 'AI Business Advisor service is not configured yet.',
    });
    return null;
  }
  return ai;
}

function classifyAiErrorStatus(msg: string): number {
  if (/PERMISSION_DENIED|API_KEY_INVALID/i.test(msg)) return 503;
  if (/timed out/i.test(msg)) return 504;
  if (/RESOURCE_EXHAUSTED|429/i.test(msg)) return 429;
  return 502;
}

function extractAdvisorContext(rawContext: unknown): {
  coreContextObj: Record<string, unknown>;
  inventoryCatalog: unknown;
  matchedProductsActivity: unknown;
  saleCandidates: unknown;
  actionContext: unknown;
} {
  const rawContextObj =
    rawContext && typeof rawContext === 'object' ? (rawContext as Record<string, unknown>) : {};
  const { inventoryCatalog, matchedProductsActivity, saleCandidates, actionContext, ...coreContextObj } =
    rawContextObj;
  return { coreContextObj, inventoryCatalog, matchedProductsActivity, saleCandidates, actionContext };
}

// Streaming SSE endpoint for rapid word-by-word AI System Guide & Business Advisor answers
app.post(
  '/api/ai/advisor/stream',
  aiAdvisorRateLimit,
  billingBundle.requireAuth,
  async (req: AuthedRequest, res) => {
    let clientClosed = false;
    let ttftTimer: ReturnType<typeof setTimeout> | undefined;
    let totalTimer: ReturnType<typeof setTimeout> | undefined;
    let activeStream: AsyncIterable<unknown> & { return?: () => Promise<unknown> } | null = null;
    let abortedReason = '';

    const writeEvent = (payload: Record<string, unknown>) => {
      if (clientClosed || res.writableEnded || res.destroyed) return;
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const stopTimers = () => {
      if (ttftTimer) {
        clearTimeout(ttftTimer);
        ttftTimer = undefined;
      }
      if (totalTimer) {
        clearTimeout(totalTimer);
        totalTimer = undefined;
      }
    };

    const cancelUpstream = () => {
      if (activeStream && typeof activeStream.return === 'function') {
        void activeStream.return().catch(() => {});
      }
    };

    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        stopTimers();
        cancelUpstream();
      }
    });

    try {
      const body = (req.body || {}) as {
        tenantId?: unknown;
        question?: unknown;
        history?: unknown;
        context?: unknown;
        systemContext?: unknown;
      };

      const rawTenantId = typeof body.tenantId === 'string' ? body.tenantId.trim() : undefined;
      const ai = await authorizeAiAdvisorRequest(req, res, rawTenantId);
      if (!ai) return;

      const question = typeof body.question === 'string' ? body.question.trim().slice(0, 800) : '';
      if (!question) {
        res.status(400).json({ ok: false, error: 'Please enter a question for the AI Business Advisor.' });
        return;
      }

      const {
        coreContextObj,
        inventoryCatalog,
        matchedProductsActivity,
        saleCandidates,
        actionContext,
      } = extractAdvisorContext(body.context);
      const builtPrompt = buildOptimizedAskPrompt({
        question,
        history: body.history,
        coreContextObj,
        inventoryCatalog,
        matchedProductsActivity,
        saleCandidates,
        actionContext,
        systemContext: body.systemContext,
        streamingPlainText: true,
      });

      // Flush SSE headers immediately so the client exits "waiting for response headers" right away
      req.setTimeout(0);
      res.setTimeout(32_000);
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();

      writeEvent({ type: 'status', phase: 'thinking' });

      const TTFT_TIMEOUT_MS = 12_000;
      const TOTAL_TIMEOUT_MS = 25_000;

      const timeoutPromise = new Promise<never>((_, reject) => {
        ttftTimer = setTimeout(() => {
          abortedReason = 'AI response took too long to start. Please try again.';
          cancelUpstream();
          reject(new Error(abortedReason));
        }, TTFT_TIMEOUT_MS);
        totalTimer = setTimeout(() => {
          abortedReason = 'AI response timed out before finishing. Please retry.';
          cancelUpstream();
          reject(new Error(abortedReason));
        }, TOTAL_TIMEOUT_MS);
      });

      const streamCreatePromise = ai.interactions.create({
        model: GEMINI_FAST_MODEL,
        system_instruction: builtPrompt.systemInstruction,
        input: builtPrompt.inputText,
        stream: true,
        store: false,
      });

      const streamObj = (await Promise.race([streamCreatePromise, timeoutPromise])) as AsyncIterable<{
        event_type?: string;
        delta?: { type?: string; text?: string };
      }> & { return?: () => Promise<unknown> };

      activeStream = streamObj;
      if (clientClosed) {
        cancelUpstream();
        return;
      }

      const tagFilter = createNavTagStreamFilter();
      let gotFirstToken = false;
      let emittedAnyText = false;

      const consume = async () => {
        for await (const event of streamObj) {
          if (clientClosed || abortedReason) break;
          if (event.event_type === 'step.delta' && event.delta?.type === 'text' && event.delta.text) {
            if (!gotFirstToken) {
              gotFirstToken = true;
              if (ttftTimer) {
                clearTimeout(ttftTimer);
                ttftTimer = undefined;
              }
            }
            const cleanDelta = tagFilter.push(event.delta.text);
            if (cleanDelta) {
              emittedAnyText = true;
              writeEvent({ type: 'delta', text: cleanDelta });
            }
          }
        }
      };

      await Promise.race([consume(), timeoutPromise]);
      if (clientClosed) return;

      const finished = tagFilter.finish();
      if (finished.tailText) {
        emittedAnyText = true;
        writeEvent({ type: 'delta', text: finished.tailText });
      }

      if (!emittedAnyText) {
        writeEvent({
          type: 'error',
          error: 'AI Business Advisor returned an empty response. Please try again.',
        });
      } else {
        writeEvent({
          type: 'meta',
          suggestedAction: finished.suggestedAction,
          ...(finished.saleDraft ? { saleDraft: finished.saleDraft } : {}),
          ...(finished.action ? { action: finished.action } : {}),
          ...(finished.productReport ? { productReport: finished.productReport } : {}),
          generatedAt: new Date().toISOString(),
        });
      }
      writeEvent({ type: 'done' });
      res.end();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI Business Advisor request failed.';
      if (!res.headersSent) {
        res.status(classifyAiErrorStatus(msg)).json({
          ok: false,
          error: `AI Business Advisor error: ${msg.slice(0, 200)}`,
        });
        return;
      }
      if (!clientClosed && !res.writableEnded) {
        writeEvent({
          type: 'error',
          error: msg.slice(0, 200),
        });
        writeEvent({ type: 'done' });
        res.end();
      }
    } finally {
      stopTimers();
      if (clientClosed) cancelUpstream();
    }
  }
);

app.post(
  '/api/ai/advisor',
  aiAdvisorRateLimit,
  billingBundle.requireAuth,
  async (req: AuthedRequest, res) => {
    try {
      const body = (req.body || {}) as {
        tenantId?: unknown;
        mode?: unknown;
        question?: unknown;
        history?: unknown;
        context?: unknown;
        systemContext?: unknown;
      };

      const rawTenantId = typeof body.tenantId === 'string' ? body.tenantId.trim() : undefined;
      const ai = await authorizeAiAdvisorRequest(req, res, rawTenantId);
      if (!ai) return;

      const mode = body.mode === 'ask' ? 'ask' : 'brief';
      const {
        coreContextObj,
        inventoryCatalog,
        matchedProductsActivity,
        saleCandidates,
        actionContext,
      } = extractAdvisorContext(body.context);

      if (mode === 'brief') {
        const safeContextJson = JSON.stringify(coreContextObj).slice(0, 12_000);
        const compactCat = formatCompactCatalog(inventoryCatalog, {
          includeProducts: true,
          maxProducts: 160,
        });
        const briefInputParts = [
          `Generate an executive business brief from this live POS snapshot JSON:\n${safeContextJson}`,
          compactCat
            ? `Inventory Catalogue Summary (pipe-separated: name|generic|sku|cat|stock/reorder|price|cost|status):\n${compactCat}`
            : '',
        ].filter(Boolean);
        const interaction = (await runGeminiWithTimeout(
          ai,
          {
            model: GEMINI_FAST_MODEL,
            system_instruction:
              'You are a sharp, practical business advisor for Kenyan retail, pharmacy, and SME shop owners using a POS system. ' +
              'All currency is Kenyan Shillings (KSh). You have both the period financial snapshot and the compact inventory catalogue summary. ' +
              'Analyze strictly the provided live business snapshot—never invent figures or sales that are not present. ' +
              'If data is sparse or zero, acknowledge it constructively and give practical setup/sales-tracking next steps. ' +
              'Return concise, high-signal executive insights strictly matching the JSON schema.',
            input: [
              {
                type: 'text',
                text: briefInputParts.join('\n\n'),
              },
            ],
            store: false,
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: {
                type: 'object',
                properties: {
                  headline: { type: 'string', description: 'Short 6-12 word headline summarizing business status.' },
                  summary: { type: 'string', description: '2-3 concise sentences explaining revenue, margin, stock, and cash flow.' },
                  healthScore: { type: 'integer', description: 'Overall operational health score from 1 to 100 based strictly on data.' },
                  highlights: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        title: { type: 'string' },
                        detail: { type: 'string' },
                        priority: { type: 'string', enum: ['high', 'medium', 'low'] },
                        category: {
                          type: 'string',
                          enum: ['revenue', 'margin', 'stock', 'expiry', 'credit', 'opportunity'],
                        },
                      },
                      required: ['title', 'detail', 'priority', 'category'],
                    },
                  },
                  actionPlan: {
                    type: 'array',
                    items: { type: 'string' },
                    description: '3 to 5 specific, actionable steps the owner can execute this week.',
                  },
                  restockFocus: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        product: { type: 'string' },
                        reason: { type: 'string' },
                        suggestedAction: { type: 'string' },
                      },
                      required: ['product', 'reason', 'suggestedAction'],
                    },
                  },
                },
                required: ['headline', 'summary', 'healthScore', 'highlights', 'actionPlan', 'restockFocus'],
              },
            },
          },
          20_000
        )) as { output_text?: string };

        const rawText = (interaction.output_text || '').trim();
        if (!rawText) {
          res.status(502).json({
            ok: false,
            error: 'AI Business Advisor returned an empty brief. Please try again.',
          });
          return;
        }
        const parsed = JSON.parse(rawText) as Record<string, unknown>;
        const str = (v: unknown, max: number) =>
          typeof v === 'string' ? v.trim().slice(0, max) : '';
        const scoreNum = Number(parsed.healthScore);
        const safeScore = Number.isFinite(scoreNum)
          ? Math.max(1, Math.min(100, Math.round(scoreNum)))
          : 50;
        const allowedPriority = new Set(['high', 'medium', 'low']);
        const allowedCat = new Set(['revenue', 'margin', 'stock', 'expiry', 'credit', 'opportunity']);
        const highlights = Array.isArray(parsed.highlights)
          ? parsed.highlights
              .slice(0, 6)
              .map((h) => {
                const rec = (h || {}) as Record<string, unknown>;
                const pr = str(rec.priority, 12).toLowerCase();
                const cat = str(rec.category, 20).toLowerCase();
                return {
                  title: str(rec.title, 100),
                  detail: str(rec.detail, 320),
                  priority: allowedPriority.has(pr) ? (pr as 'high' | 'medium' | 'low') : 'medium',
                  category: allowedCat.has(cat)
                    ? (cat as 'revenue' | 'margin' | 'stock' | 'expiry' | 'credit' | 'opportunity')
                    : 'opportunity',
                };
              })
              .filter((h) => h.title && h.detail)
          : [];
        const actionPlan = Array.isArray(parsed.actionPlan)
          ? parsed.actionPlan
              .slice(0, 6)
              .map((a) => str(a, 240))
              .filter(Boolean)
          : [];
        const restockFocus = Array.isArray(parsed.restockFocus)
          ? parsed.restockFocus
              .slice(0, 6)
              .map((r) => {
                const rec = (r || {}) as Record<string, unknown>;
                return {
                  product: str(rec.product, 120),
                  reason: str(rec.reason, 220),
                  suggestedAction: str(rec.suggestedAction, 180),
                };
              })
              .filter((r) => r.product && r.reason)
          : [];

        res.json({
          ok: true,
          brief: {
            headline: str(parsed.headline, 140) || 'Business Performance Summary',
            summary: str(parsed.summary, 600),
            healthScore: safeScore,
            highlights,
            actionPlan,
            restockFocus,
            generatedAt: new Date().toISOString(),
          },
        });
        return;
      }

      // Ask mode (non-streaming JSON fallback with compact intent-scoped prompt)
      const question = typeof body.question === 'string' ? body.question.trim().slice(0, 800) : '';
      if (!question) {
        res.status(400).json({ ok: false, error: 'Please enter a question for the AI Business Advisor.' });
        return;
      }

      const builtPrompt = buildOptimizedAskPrompt({
        question,
        history: body.history,
        coreContextObj,
        inventoryCatalog,
        matchedProductsActivity,
        saleCandidates,
        actionContext,
        systemContext: body.systemContext,
        streamingPlainText: false,
      });

      const interaction = (await runGeminiWithTimeout(
        ai,
        {
          model: GEMINI_FAST_MODEL,
          system_instruction: builtPrompt.systemInstruction,
          input: builtPrompt.inputText,
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                answer: {
                  type: 'string',
                  description: 'Clear, practical plain-text answer with exact page/button names or KSh metrics.',
                },
                suggestedNav: {
                  type: 'string',
                  description: `Optional page ID to jump to (${ALLOWED_NAV_TARGETS.join(', ')}), or empty string "".`,
                },
                suggestedLabel: {
                  type: 'string',
                  description: 'Short button label like "Open Customers" or "Open Settings", or empty string "".',
                },
              },
              required: ['answer', 'suggestedNav', 'suggestedLabel'],
            },
          },
        },
        18_000
      )) as { output_text?: string };

      const rawText = (interaction.output_text || '').trim();
      if (!rawText) {
        res.status(502).json({
          ok: false,
          error: 'AI Business Advisor returned an empty response. Please retry.',
        });
        return;
      }

      let answer = rawText;
      let suggestedAction: { navId: SystemNavTarget; label: string } | undefined;
      try {
        const parsed = JSON.parse(rawText) as {
          answer?: unknown;
          suggestedNav?: unknown;
          suggestedLabel?: unknown;
        };
        if (typeof parsed.answer === 'string' && parsed.answer.trim()) {
          answer = parsed.answer.trim();
        }
        suggestedAction = parseNavAction(
          typeof parsed.suggestedNav === 'string' ? parsed.suggestedNav : undefined,
          typeof parsed.suggestedLabel === 'string' ? parsed.suggestedLabel : undefined
        );
      } catch {
        // Fallback if model returned plain text
      }

      res.json({
        ok: true,
        answer,
        suggestedAction,
        generatedAt: new Date().toISOString(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI Business Advisor request failed.';
      res.status(classifyAiErrorStatus(msg)).json({
        ok: false,
        error: `AI Business Advisor error: ${msg.slice(0, 200)}`,
      });
    }
  }
);

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  const httpServer = http.createServer(app);
  const distPath = path.resolve(__dirname, 'dist');

  app.get('/.well-known/assetlinks.json', (_req, res) => {
    const envJson = process.env.ASSETLINKS_JSON?.trim();
    if (envJson) {
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.type('application/json').send(envJson);
      return;
    }

    const pkg = process.env.TWA_PACKAGE_NAME?.trim();
    const fingerprintsRaw = process.env.TWA_SHA256_FINGERPRINTS?.trim();
    if (pkg && fingerprintsRaw) {
      const fingerprints = fingerprintsRaw
        .split(',')
        .map((fp) => fp.trim())
        .filter(Boolean);
      if (fingerprints.length > 0) {
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.type('application/json').json([
          {
            relation: ['delegate_permission/common.handle_all_urls'],
            target: {
              namespace: 'android_app',
              package_name: pkg,
              sha256_cert_fingerprints: fingerprints,
            },
          },
        ]);
        return;
      }
    }

    const candidates = [
      path.join(distPath, '.well-known', 'assetlinks.json'),
      path.resolve(__dirname, 'public', '.well-known', 'assetlinks.json'),
    ];
    for (const filePath of candidates) {
      if (fs.existsSync(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.type('application/json').send(fs.readFileSync(filePath, 'utf8'));
        return;
      }
    }

    res.setHeader('Cache-Control', 'public, max-age=300');
    res.type('application/json').json([]);
  });

  app.get('/manifest.webmanifest', (_req, res, next) => {
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    next();
  });

  app.get('/dev-sw.js', (_req, res, next) => {
    res.setHeader('Service-Worker-Allowed', '/');
    res.setHeader('Cache-Control', 'no-cache');
    next();
  });

  app.get('/sw.js', (_req, res, next) => {
    res.setHeader('Service-Worker-Allowed', '/');
    res.setHeader('Cache-Control', 'no-cache');
    next();
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(
      '/.well-known',
      express.static(path.join(distPath, '.well-known'), { dotfiles: 'allow' })
    );
    // Hashed Vite bundles are immutable — cache aggressively at browser/CDN level
    app.use(
      '/assets',
      express.static(path.join(distPath, 'assets'), {
        maxAge: '1y',
        immutable: true,
        etag: true,
      })
    );
    app.use(
      express.static(distPath, {
        maxAge: '1h',
        etag: true,
        setHeaders: (res, servedPath) => {
          if (servedPath.endsWith('manifest.webmanifest')) {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
          } else if (servedPath.endsWith('sw.js')) {
            res.setHeader('Service-Worker-Allowed', '/');
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (/workbox-[^/]+\.js$/i.test(servedPath)) {
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
          } else if (servedPath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Tune HTTP timeouts for Cloud Run / GCP load balancer (avoids 502s & hung sockets)
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;
  httpServer.requestTimeout = 30_000;

  let shuttingDown = false;
  const gracefulShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; draining connections and flushing billing ledger...`);
    const forceExitTimer = setTimeout(() => process.exit(1), 10_000);
    forceExitTimer.unref();

    httpServer.close(() => {
      void billingBundle.store
        .flush()
        .catch(() => {})
        .finally(() => {
          clearTimeout(forceExitTimer);
          process.exit(0);
        });
    });
  };
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Insight POS server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
