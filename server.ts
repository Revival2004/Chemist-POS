import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import nodemailer from 'nodemailer';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '4mb' }));

const OWNER_BILLING_MPESA = '+254 713289710';

const PLAN_PRICING_KOBO: Record<'basic' | 'pro', number> = {
  basic: 12000 * 100,
  pro: 20000 * 100,
};

interface DarajaInput {
  stkEnabled?: boolean;
  darajaEnv?: string;
  transactionType?: string;
  shortCode?: string;
  consumerKey?: string;
  consumerSecret?: string;
  passkey?: string;
  callbackUrl?: string;
}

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

function resolveSafeCallbackUrl(rawUrl: string | undefined): string {
  const fallback = `${process.env.APP_URL || 'https://example.com'}/api/mpesa/callback`;
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (
      parsed.protocol !== 'https:' ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '169.254.169.254' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return fallback;
    }
    return parsed.toString();
  } catch {
    return fallback;
  }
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
} {
  const hasResend = Boolean(process.env.RESEND_API_KEY?.trim());
  const hasSmtp = Boolean(
    process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim() && process.env.SMTP_PASS?.trim()
  );
  if (hasResend) {
    return { configured: true, provider: 'resend', hasSmtpBackup: hasSmtp };
  }
  if (hasSmtp) {
    return { configured: true, provider: 'smtp', hasSmtpBackup: true };
  }
  return { configured: false, provider: 'none', hasSmtpBackup: false };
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
  const safeBrand = escapeHtml(String(brandName || 'BlueCross POS').trim().slice(0, 120) || 'BlueCross POS');
  const safeSub = escapeHtml(
    String(brandSubtitle || 'Clinical Pharmacy & Dispensary Cloud').trim().slice(0, 120) ||
      'Clinical Pharmacy & Dispensary Cloud'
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
    const rawName = String(attachment.filename || 'bluecross-report.csv').trim();
    const safeName = /^[a-zA-Z0-9._-]{1,80}\.(csv|txt|pdf)$/i.test(rawName)
      ? rawName
      : 'bluecross-report.csv';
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

  const cleanBrand = String(brandName || 'BlueCross POS').trim().slice(0, 120) || 'BlueCross POS';
  const cleanSubtitle = String(brandSubtitle || 'Clinical Pharmacy & Dispensary Cloud').trim().slice(0, 120);
  const safeHttpsLogo = resolveSafeHttpsImageUrl(logoUrl);
  const parsedDataLogo = parseSafeDataImageUrl(logoUrl);

  const rawSmtpFrom = process.env.SMTP_FROM?.trim() || '';
  const isFreeWebmailSender = /@(gmail|yahoo|hotmail|outlook|live)\./i.test(rawSmtpFrom);
  const resendFrom =
    process.env.RESEND_FROM?.trim() ||
    (rawSmtpFrom && !isFreeWebmailSender ? rawSmtpFrom : `${cleanBrand} <onboarding@resend.dev>`);
  const smtpFrom = rawSmtpFrom || `${cleanBrand} <${process.env.SMTP_USER?.trim()}>`;
  const hasSmtpBackup = emailProvider.hasSmtpBackup;

  let resendFailureReason = '';

  if (emailProvider.provider === 'resend') {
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
        res.json({ sent: true, configured: true, provider: 'resend', id: resendJson.id });
        return;
      }
      resendFailureReason = resendJson.message || `Resend returned HTTP ${resendRes.status}`;
      if (!hasSmtpBackup) {
        res.status(502).json({
          sent: false,
          configured: true,
          error: resendFailureReason,
        });
        return;
      }
    } catch (resendErr) {
      resendFailureReason =
        resendErr instanceof Error ? resendErr.message : 'Resend API request failed.';
      if (!hasSmtpBackup) {
        res.status(502).json({
          sent: false,
          configured: true,
          error: resendFailureReason,
        });
        return;
      }
    }
  }

  try {
    const smtpPort = Number(process.env.SMTP_PORT || 465);
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST?.trim(),
      port: smtpPort,
      secure: smtpPort === 465,
      requireTLS: smtpPort === 587,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      auth: {
        user: process.env.SMTP_USER?.trim(),
        pass: process.env.SMTP_PASS?.trim(),
      },
    });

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

    const info = await transporter.sendMail({
      from: smtpFrom,
      to: cleanTo,
      subject: cleanSubject,
      text: cleanText,
      html: smtpHtml,
      ...(smtpAttachments.length > 0 ? { attachments: smtpAttachments } : {}),
    });

    res.json({ sent: true, configured: true, provider: 'smtp', id: info.messageId });
    return;
  } catch (err) {
    const smtpMsg = err instanceof Error ? err.message : 'SMTP dispatch failed.';
    res.status(500).json({
      sent: false,
      configured: true,
      error: resendFailureReason ? `Resend: ${resendFailureReason}; SMTP: ${smtpMsg}` : smtpMsg,
    });
  }
});

// --- Paystack Subscription Billing Endpoints ---
app.get('/api/paystack/config', (_req, res) => {
  res.json({
    configured: Boolean(process.env.PAYSTACK_SECRET_KEY?.trim()),
    ownerMpesa: OWNER_BILLING_MPESA,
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
      error: 'Paystack key not configured. Set PAYSTACK_SECRET_KEY or pay via M-Pesa +254 713289710.',
    });
    return;
  }

  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!isValidEmail(cleanEmail)) {
    res.status(400).json({ error: 'Enter a valid billing email address.' });
    return;
  }

  if (plan !== 'basic' && plan !== 'pro') {
    res.status(400).json({ error: 'Select Basic or Pro plan.' });
    return;
  }

  const amountKobo = PLAN_PRICING_KOBO[plan];
  const safeCallback = resolveSafePaystackCallback(callbackUrl);

  try {
    const initRes = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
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
          product: 'BlueCross POS',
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
    const plan: 'basic' | 'pro' =
      metaPlan === 'pro' || amountPaid >= PLAN_PRICING_KOBO.pro ? 'pro' : 'basic';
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

// --- Per-User M-Pesa Daraja STK Push ---
app.post('/api/mpesa/stkpush', async (req, res) => {
  const { phone, amount, accountReference, transactionDesc, daraja } = (req.body || {}) as {
    phone?: string;
    amount?: number;
    accountReference?: string;
    transactionDesc?: string;
    daraja?: DarajaInput;
  };

  if (daraja && daraja.stkEnabled === false) {
    res.status(400).json({ error: 'M-Pesa STK Push is deactivated. Enable it in Settings.' });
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

  const consumerKey = String(daraja?.consumerKey || '').trim();
  const consumerSecret = String(daraja?.consumerSecret || '').trim();
  const shortCode = String(daraja?.shortCode || '').trim();
  const passkey = String(daraja?.passkey || '').trim();

  if (!consumerKey || !consumerSecret || !shortCode || !passkey) {
    res.json({
      configured: false,
      mode: 'manual_till',
      phone: normalizedPhone,
      amount: numericAmount,
      checkoutRequestId: `TILL-${Date.now()}`,
      message: 'Daraja credentials missing. Pay manually and enter M-Pesa code.',
    });
    return;
  }

  const env = daraja?.darajaEnv === 'production' ? 'production' : 'sandbox';
  const transactionType =
    daraja?.transactionType === 'CustomerBuyGoodsOnline'
      ? 'CustomerBuyGoodsOnline'
      : 'CustomerPayBillOnline';

  try {
    const baseUrl = getDarajaBaseUrl(env);
    const authToken = Buffer.from(`${consumerKey}:${consumerSecret}`).toString('base64');

    const tokenRes = await fetch(
      `${baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
      { headers: { Authorization: `Basic ${authToken}` } }
    );
    if (!tokenRes.ok) {
      res.status(502).json({ error: 'Daraja authentication failed. Check Consumer Key and Secret.' });
      return;
    }
    const tokenJson = (await tokenRes.json()) as { access_token: string };

    const timestamp = new Date()
      .toISOString()
      .replace(/[-:TZ.]/g, '')
      .slice(0, 14);
    const password = Buffer.from(`${shortCode}${passkey}${timestamp}`).toString('base64');
    const callbackUrl = resolveSafeCallbackUrl(daraja?.callbackUrl);

    const stkRes = await fetch(`${baseUrl}/mpesa/stkpush/v1/processrequest`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenJson.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        BusinessShortCode: shortCode,
        Password: password,
        Timestamp: timestamp,
        TransactionType: transactionType,
        Amount: numericAmount,
        PartyA: normalizedPhone,
        PartyB: shortCode,
        PhoneNumber: normalizedPhone,
        CallBackURL: callbackUrl,
        AccountReference: String(accountReference || 'BlueCrossPOS').slice(0, 12),
        TransactionDesc: String(transactionDesc || 'Pharmacy').slice(0, 13),
      }),
    });

    const stkData = (await stkRes.json()) as {
      CheckoutRequestID?: string;
      ResponseCode?: string;
      CustomerMessage?: string;
      errorMessage?: string;
    };

    if (!stkRes.ok || stkData.ResponseCode !== '0') {
      res.status(502).json({
        error: stkData.errorMessage || stkData.CustomerMessage || 'Safaricom STK Push rejected.',
      });
      return;
    }

    res.json({
      configured: true,
      mode: 'daraja_stk',
      phone: normalizedPhone,
      amount: numericAmount,
      checkoutRequestId: stkData.CheckoutRequestID,
      message: stkData.CustomerMessage || 'STK Push sent. Enter M-Pesa PIN on phone.',
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'M-Pesa request failed.',
    });
  }
});

app.post('/api/mpesa/callback', (_req, res) => {
  res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
});

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  const httpServer = http.createServer(app);
  const distPath = path.resolve(__dirname, 'dist');

  app.get('/.well-known/assetlinks.json', (_req, res, next) => {
    const envJson = process.env.ASSETLINKS_JSON?.trim();
    if (envJson) {
      res.type('application/json').send(envJson);
      return;
    }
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
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`BlueCross POS server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
