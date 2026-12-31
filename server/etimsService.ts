import {
  buildEtimsQrUrl,
  computeEtimsTaxSummary,
  deriveNumericInvoiceNo,
  getEtimsTaxRatePct,
  isValidKraPin,
  normalizeKraPin,
  resolveItemEtimsTaxType,
  suggestEtimsItemClsCd,
} from '../src/lib/etims.ts';
import type { EtimsTaxType, SaleItem, TaxCategory } from '../src/types/pharmacy.ts';

export interface EtimsCredentialsInput {
  etimsEnabled?: boolean;
  etimsEnv?: string;
  tin?: string;
  bhfId?: string;
  deviceSerial?: string;
  scuId?: string;
  cmcKey?: string;
}

export interface ResolvedEtimsCredentials {
  env: 'sandbox' | 'production';
  tin: string;
  bhfId: string;
  deviceSerial: string;
  scuId: string;
  cmcKey: string;
  configured: boolean;
}

const ETIMS_BASE_URLS: Record<'sandbox' | 'production', string> = {
  sandbox: 'https://etims-api-sbx.kra.go.ke/etims-api',
  production: 'https://etims-api.kra.go.ke/etims-api',
};

export function formatKraDate14(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

export function formatKraDate8(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('');
}

export function resolveEtimsCredentials(input?: EtimsCredentialsInput): ResolvedEtimsCredentials {
  const rawEnv = String(input?.etimsEnv || process.env.ETIMS_ENV || 'sandbox')
    .trim()
    .toLowerCase();
  const env: 'sandbox' | 'production' = rawEnv === 'production' ? 'production' : 'sandbox';

  const tin = normalizeKraPin(input?.tin || process.env.ETIMS_TIN || '');
  const bhfId =
    String(input?.bhfId || process.env.ETIMS_BHF_ID || '00')
      .trim()
      .padStart(2, '0')
      .slice(0, 10) || '00';
  const deviceSerial = String(input?.deviceSerial || process.env.ETIMS_DEVICE_SERIAL || '').trim();
  const scuId = String(input?.scuId || '').trim();
  const cmcKey = String(input?.cmcKey || process.env.ETIMS_CMC_KEY || '').trim();

  const configured = Boolean(tin && isValidKraPin(tin) && bhfId && deviceSerial && cmcKey);
  return {
    env,
    tin,
    bhfId,
    deviceSerial,
    scuId,
    cmcKey,
    configured,
  };
}

export function mapPaymentMethodToEtimsCode(method?: string): string {
  const m = String(method || '').toLowerCase();
  if (m === 'mpesa') return '06'; // Mobile Money
  if (m === 'card') return '05'; // Debit/Credit Card
  if (m === 'insurance') return '02'; // Credit / Insurance
  return '01'; // Cash
}

export interface OscuSalePayloadInput {
  tin: string;
  bhfId: string;
  invcNo: number;
  orgInvcNo?: number;
  receiptType: 'S' | 'R'; // S = Sale, R = Credit Note / Refund
  buyerPin?: string;
  buyerName?: string;
  cashierName?: string;
  paymentMethod?: string;
  industryId?: string;
  items: Array<{
    productId: string;
    name: string;
    qty: number;
    unitPrice: number;
    discount: number;
    taxCategory: TaxCategory;
    etimsTaxTyCd?: EtimsTaxType;
    etimsItemClsCd?: string;
    lineTotal: number;
  }>;
  now?: Date;
}

export function buildOsuSalePayload(input: OscuSalePayloadInput) {
  const now = input.now || new Date();
  const taxSummary = computeEtimsTaxSummary(input.items);
  const totalAmt = Number(
    (taxSummary.totTaxblAmt + taxSummary.totTaxAmt).toFixed(2)
  );
  const cleanBuyerPin = isValidKraPin(input.buyerPin) ? normalizeKraPin(input.buyerPin) : null;

  const itemList = input.items.map((item, idx) => {
    const taxTyCd = resolveItemEtimsTaxType(item);
    const rate = getEtimsTaxRatePct(taxTyCd);
    const gross = Number(Math.max(0, item.lineTotal).toFixed(2));
    const splyAmt = Number((Math.max(0, item.unitPrice) * Math.max(0, item.qty)).toFixed(2));
    const dcAmt = Number(Math.max(0, item.discount || 0).toFixed(2));
    const dcRt = splyAmt > 0 ? Number(((dcAmt / splyAmt) * 100).toFixed(2)) : 0;
    const taxAmt = rate > 0 ? Number(((gross * rate) / (100 + rate)).toFixed(2)) : 0;
    const taxblAmt = Number((gross - taxAmt).toFixed(2));

    return {
      itemSeq: idx + 1,
      itemCd: String(item.productId || `ITEM${idx + 1}`).slice(0, 20),
      itemClsCd:
        String(item.etimsItemClsCd || '').trim() ||
        suggestEtimsItemClsCd(undefined, input.industryId),
      itemNm: String(item.name || 'Item').slice(0, 200),
      pkgUnitCd: 'NT',
      pkg: Math.max(1, Number(item.qty || 1)),
      qtyUnitCd: 'U',
      qty: Number(item.qty || 1),
      prc: Number(item.unitPrice || 0),
      splyAmt,
      dcRt,
      dcAmt,
      taxTyCd,
      taxblAmt,
      taxAmt,
      totAmt: gross,
    };
  });

  const cfmDt = formatKraDate14(now);
  const salesDt = formatKraDate8(now);

  return {
    tin: normalizeKraPin(input.tin),
    bhfId: input.bhfId || '00',
    invcNo: input.invcNo,
    orgInvcNo: input.receiptType === 'R' ? Number(input.orgInvcNo || 0) : 0,
    custTin: cleanBuyerPin,
    custNm: String(input.buyerName || 'Walk-in Customer').slice(0, 60),
    salesTyCd: 'N',
    rcptTyCd: input.receiptType,
    pmtTyCd: mapPaymentMethodToEtimsCode(input.paymentMethod),
    salesSttsCd: '02',
    cfmDt,
    salesDt,
    stockRlsDt: cfmDt,
    totItemCnt: itemList.length,
    taxblAmtA: taxSummary.taxblAmtA,
    taxblAmtB: taxSummary.taxblAmtB,
    taxblAmtC: taxSummary.taxblAmtC,
    taxblAmtD: taxSummary.taxblAmtD,
    taxblAmtE: taxSummary.taxblAmtE,
    taxRtA: 0,
    taxRtB: 16,
    taxRtC: 0,
    taxRtD: 0,
    taxRtE: 8,
    taxAmtA: taxSummary.taxAmtA,
    taxAmtB: taxSummary.taxAmtB,
    taxAmtC: taxSummary.taxAmtC,
    taxAmtD: taxSummary.taxAmtD,
    taxAmtE: taxSummary.taxAmtE,
    totTaxblAmt: taxSummary.totTaxblAmt,
    totTaxAmt: taxSummary.totTaxAmt,
    totAmt: totalAmt,
    remark: null,
    regrId: String(input.cashierName || 'POS').slice(0, 20),
    regrNm: String(input.cashierName || 'POS').slice(0, 60),
    modrId: String(input.cashierName || 'POS').slice(0, 20),
    modrNm: String(input.cashierName || 'POS').slice(0, 60),
    receipt: {
      custTin: cleanBuyerPin,
      rcptPbctDt: cfmDt,
      prchrAcptcYn: 'N',
    },
    itemList,
    _taxSummary: taxSummary,
  };
}

export async function testEtimsConnection(input?: EtimsCredentialsInput) {
  const creds = resolveEtimsCredentials(input);
  if (!creds.tin || !isValidKraPin(creds.tin)) {
    return {
      configured: false,
      ok: false,
      env: creds.env,
      message: 'Valid Seller KRA PIN (e.g. P051234567X) is required.',
    };
  }
  if (!creds.deviceSerial || !creds.cmcKey) {
    return {
      configured: false,
      ok: false,
      env: creds.env,
      message:
        'KRA eTIMS OSCU Device Serial and CMC Key are not configured yet. Obtain them from KRA eTIMS Portal.',
    };
  }

  const baseUrl = ETIMS_BASE_URLS[creds.env];
  try {
    const kraRes = await fetch(`${baseUrl}/selectInitOsdcInfo`, {
      method: 'POST',
      signal: AbortSignal.timeout(12000),
      headers: {
        'Content-Type': 'application/json',
        tin: creds.tin,
        bhfId: creds.bhfId,
        cmcKey: creds.cmcKey,
      },
      body: JSON.stringify({
        tin: creds.tin,
        bhfId: creds.bhfId,
        dvcSrlNo: creds.deviceSerial,
      }),
    });

    const json = (await kraRes.json().catch(() => ({}))) as {
      resultCd?: string;
      resultMsg?: string;
      data?: {
        info?: {
          sdcId?: string;
          mrcNo?: string;
          taxprNm?: string;
          bhfNm?: string;
        };
      };
    };

    if (!kraRes.ok || json.resultCd !== '000') {
      return {
        configured: true,
        ok: false,
        env: creds.env,
        message: json.resultMsg || `KRA eTIMS returned HTTP ${kraRes.status}. Check TIN, BHF ID, and CMC Key.`,
      };
    }

    return {
      configured: true,
      ok: true,
      env: creds.env,
      scuId: json.data?.info?.sdcId || creds.scuId || '',
      mrcNo: json.data?.info?.mrcNo || '',
      taxpayerName: json.data?.info?.taxprNm || '',
      branchName: json.data?.info?.bhfNm || '',
      message: `Connected to KRA eTIMS (${creds.env.toUpperCase()}) successfully.`,
    };
  } catch (err) {
    return {
      configured: true,
      ok: false,
      env: creds.env,
      message:
        err instanceof Error
          ? `Could not reach KRA eTIMS OSCU gateway: ${err.message}`
          : 'KRA eTIMS gateway unreachable.',
    };
  }
}

export async function dispatchSaleToEtims(params: {
  receiptNumber: string;
  receiptType?: 'S' | 'R';
  orgReceiptNumber?: string;
  buyerPin?: string;
  buyerName?: string;
  cashierName?: string;
  paymentMethod?: string;
  industryId?: string;
  items: SaleItem[];
  credentials?: EtimsCredentialsInput;
}) {
  const creds = resolveEtimsCredentials(params.credentials);
  const receiptType: 'S' | 'R' = params.receiptType === 'R' ? 'R' : 'S';
  const invcNo = deriveNumericInvoiceNo(params.receiptNumber);
  const orgInvcNo =
    receiptType === 'R' && params.orgReceiptNumber
      ? deriveNumericInvoiceNo(params.orgReceiptNumber)
      : undefined;

  const built = buildOsuSalePayload({
    tin: creds.tin || 'P000000000A',
    bhfId: creds.bhfId,
    invcNo,
    orgInvcNo,
    receiptType,
    buyerPin: params.buyerPin,
    buyerName: params.buyerName,
    cashierName: params.cashierName,
    paymentMethod: params.paymentMethod,
    industryId: params.industryId,
    items: params.items,
  });

  if (params.credentials?.etimsEnabled === false) {
    return {
      configured: creds.configured,
      fiscalized: false,
      status: 'not_submitted' as const,
      env: creds.env,
      invcNo,
      totTaxblAmt: built._taxSummary.totTaxblAmt,
      totTaxAmt: built._taxSummary.totTaxAmt,
      taxSummary: built._taxSummary,
      message: 'KRA eTIMS integration is disabled in Settings.',
    };
  }

  if (!creds.configured) {
    return {
      configured: false,
      fiscalized: false,
      status: 'not_submitted' as const,
      env: creds.env,
      invcNo,
      totTaxblAmt: built._taxSummary.totTaxblAmt,
      totTaxAmt: built._taxSummary.totTaxAmt,
      taxSummary: built._taxSummary,
      message:
        'KRA eTIMS OSCU credentials (TIN, Device Serial, CMC Key) are missing. Sale saved locally with eTIMS Pending status.',
    };
  }

  const { _taxSummary: taxSummary, ...oscuBody } = built;
  const baseUrl = ETIMS_BASE_URLS[creds.env];

  try {
    const kraRes = await fetch(`${baseUrl}/saveTrnsSalesOsdc`, {
      method: 'POST',
      signal: AbortSignal.timeout(15000),
      headers: {
        'Content-Type': 'application/json',
        tin: creds.tin,
        bhfId: creds.bhfId,
        cmcKey: creds.cmcKey,
      },
      body: JSON.stringify(oscuBody),
    });

    const json = (await kraRes.json().catch(() => ({}))) as {
      resultCd?: string;
      resultMsg?: string;
      data?: {
        curRcptNo?: number;
        totRcptNo?: number;
        intrlData?: string;
        rcptSign?: string;
        sdcDateTime?: string;
        scuId?: string;
        sdcId?: string;
      };
    };

    if (!kraRes.ok || json.resultCd !== '000' || !json.data?.rcptSign) {
      return {
        configured: true,
        fiscalized: false,
        status: 'failed' as const,
        env: creds.env,
        invcNo,
        totTaxblAmt: taxSummary.totTaxblAmt,
        totTaxAmt: taxSummary.totTaxAmt,
        taxSummary,
        errorMessage:
          json.resultMsg || `KRA eTIMS submission failed (HTTP ${kraRes.status}). Retry from Sales Ledger.`,
      };
    }

    const resolvedScuId = json.data.sdcId || json.data.scuId || creds.scuId || creds.deviceSerial;
    const cuInvoiceNo = `${resolvedScuId}/${json.data.curRcptNo ?? invcNo}`;
    const qrUrl = buildEtimsQrUrl({
      tin: creds.tin,
      bhfId: creds.bhfId,
      rcptSign: json.data.rcptSign,
      env: creds.env,
    });

    return {
      configured: true,
      fiscalized: true,
      status: 'fiscalized' as const,
      env: creds.env,
      invcNo,
      cuInvoiceNo,
      rcptSign: json.data.rcptSign,
      intrlData: json.data.intrlData || '',
      sdcDateTime: json.data.sdcDateTime || oscuBody.cfmDt,
      scuId: resolvedScuId,
      bhfId: creds.bhfId,
      qrUrl,
      buyerPin: isValidKraPin(params.buyerPin) ? normalizeKraPin(params.buyerPin) : '',
      totTaxblAmt: taxSummary.totTaxblAmt,
      totTaxAmt: taxSummary.totTaxAmt,
      taxSummary,
      submittedAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      configured: true,
      fiscalized: false,
      status: 'failed' as const,
      env: creds.env,
      invcNo,
      totTaxblAmt: taxSummary.totTaxblAmt,
      totTaxAmt: taxSummary.totTaxAmt,
      taxSummary,
      errorMessage:
        err instanceof Error
          ? `KRA eTIMS gateway unreachable: ${err.message}`
          : 'KRA eTIMS gateway timeout.',
    };
  }
}
