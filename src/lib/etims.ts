import QRCode from 'qrcode';
import type { EtimsTaxSummary, EtimsTaxType, SaleEtimsRecord, TaxCategory } from '../types/pharmacy.ts';

export const KRA_PIN_REGEX = /^[AP]\d{9}[A-Z]$/i;

export const ETIMS_TAX_LABELS: Record<EtimsTaxType, string> = {
  A: 'A — Exempt (0%)',
  B: 'B — VAT Standard (16%)',
  C: 'C — Zero-Rated (0%)',
  D: 'D — Non-VAT (0%)',
  E: 'E — Special Rate (8%)',
};

export function normalizeKraPin(pin?: string | null): string {
  return String(pin || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export function isValidKraPin(pin?: string | null): boolean {
  const clean = normalizeKraPin(pin);
  if (!clean) return false;
  return KRA_PIN_REGEX.test(clean);
}

export function resolveItemEtimsTaxType(item: {
  etimsTaxTyCd?: EtimsTaxType | string;
  taxCategory?: TaxCategory;
}): EtimsTaxType {
  const raw = String(item.etimsTaxTyCd || '')
    .trim()
    .toUpperCase();
  if (raw === 'A' || raw === 'B' || raw === 'C' || raw === 'D' || raw === 'E') {
    return raw;
  }
  return item.taxCategory === 'standard' ? 'B' : 'A';
}

export function getEtimsTaxRatePct(taxTyCd: EtimsTaxType): number {
  if (taxTyCd === 'B') return 16;
  if (taxTyCd === 'E') return 8;
  return 0;
}

function round2(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

export function computeEtimsTaxSummary(
  items: Array<{
    lineTotal: number;
    vatAmount?: number;
    taxCategory?: TaxCategory;
    etimsTaxTyCd?: EtimsTaxType;
  }>
): EtimsTaxSummary {
  const acc: EtimsTaxSummary = {
    taxblAmtA: 0,
    taxblAmtB: 0,
    taxblAmtC: 0,
    taxblAmtD: 0,
    taxblAmtE: 0,
    taxAmtA: 0,
    taxAmtB: 0,
    taxAmtC: 0,
    taxAmtD: 0,
    taxAmtE: 0,
    totTaxblAmt: 0,
    totTaxAmt: 0,
  };

  for (const item of items) {
    const gross = Math.max(0, Number(item.lineTotal || 0));
    const code = resolveItemEtimsTaxType(item);
    const rate = getEtimsTaxRatePct(code);
    const taxAmt = rate > 0 ? round2((gross * rate) / (100 + rate)) : 0;
    const taxblAmt = round2(gross - taxAmt);

    if (code === 'A') {
      acc.taxblAmtA = round2(acc.taxblAmtA + taxblAmt);
      acc.taxAmtA = round2(acc.taxAmtA + taxAmt);
    } else if (code === 'B') {
      acc.taxblAmtB = round2(acc.taxblAmtB + taxblAmt);
      acc.taxAmtB = round2(acc.taxAmtB + taxAmt);
    } else if (code === 'C') {
      acc.taxblAmtC = round2(acc.taxblAmtC + taxblAmt);
      acc.taxAmtC = round2(acc.taxAmtC + taxAmt);
    } else if (code === 'D') {
      acc.taxblAmtD = round2(acc.taxblAmtD + taxblAmt);
      acc.taxAmtD = round2(acc.taxAmtD + taxAmt);
    } else {
      acc.taxblAmtE = round2(acc.taxblAmtE + taxblAmt);
      acc.taxAmtE = round2(acc.taxAmtE + taxAmt);
    }
  }

  acc.totTaxblAmt = round2(
    acc.taxblAmtA + acc.taxblAmtB + acc.taxblAmtC + acc.taxblAmtD + acc.taxblAmtE
  );
  acc.totTaxAmt = round2(acc.taxAmtA + acc.taxAmtB + acc.taxAmtC + acc.taxAmtD + acc.taxAmtE);
  return acc;
}

export function buildEtimsQrUrl(params: {
  tin: string;
  bhfId?: string;
  rcptSign: string;
  env?: 'sandbox' | 'production';
}): string {
  const tin = normalizeKraPin(params.tin);
  const bhfId = String(params.bhfId || '00')
    .trim()
    .padStart(2, '0')
    .slice(0, 10);
  const sign = String(params.rcptSign || '').trim();
  const base =
    params.env === 'production'
      ? 'https://etims.kra.go.ke'
      : 'https://etims-sbx.kra.go.ke';
  return `${base}/common/link/etims/receipt/indexEtimsReceiptData?Data=${encodeURIComponent(
    `${tin}${bhfId}${sign}`
  )}`;
}

export async function generateEtimsQrDataUrl(qrText: string): Promise<string> {
  const clean = String(qrText || '').trim();
  if (!clean) return '';
  try {
    return await QRCode.toDataURL(clean, {
      width: 180,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    });
  } catch {
    return '';
  }
}

export function deriveNumericInvoiceNo(receiptNumber: string): number {
  const digits = String(receiptNumber || '').replace(/\D/g, '');
  if (digits.length >= 4 && digits.length <= 12) {
    const parsed = Number(digits);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  let hash = 0;
  for (let i = 0; i < receiptNumber.length; i += 1) {
    hash = (hash * 31 + receiptNumber.charCodeAt(i)) % 900000000;
  }
  return Math.max(1, hash + 100000);
}

export function suggestEtimsItemClsCd(category?: string, industryId?: string): string {
  const cat = String(category || '').toLowerCase();
  if (cat.includes('cement') || cat.includes('timber') || cat.includes('iron')) return '30111601';
  if (cat.includes('paint')) return '31211500';
  if (cat.includes('tool')) return '27110000';
  if (cat.includes('cosmetic') || cat.includes('skin') || cat.includes('beauty')) return '53131600';
  if (cat.includes('food') || cat.includes('meal') || cat.includes('beverage')) return '50200000';

  switch (industryId) {
    case 'pharmacy':
      return '51101500';
    case 'hardware':
      return '30111600';
    case 'beauty':
      return '53131600';
    case 'dining':
      return '90101500';
    case 'mart':
      return '50000000';
    case 'fashion':
      return '53101500';
    case 'tech':
      return '43211500';
    default:
      return '51101500';
  }
}

export function getEtimsStatusBadgeInfo(etims?: SaleEtimsRecord): {
  label: string;
  tone: 'emerald' | 'amber' | 'rose' | 'slate';
} {
  if (!etims || etims.status === 'not_submitted') {
    return { label: 'eTIMS Pending', tone: 'slate' };
  }
  if (etims.status === 'fiscalized') {
    return { label: 'KRA Fiscalized', tone: 'emerald' };
  }
  if (etims.status === 'queued_offline') {
    return { label: 'eTIMS Queued', tone: 'amber' };
  }
  return { label: 'eTIMS Failed', tone: 'rose' };
}
