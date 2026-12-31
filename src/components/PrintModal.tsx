import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Edit3,
  FileDown,
  Lock,
  Mail,
  MessageCircle,
  Printer,
  Receipt,
  RotateCcw,
  ShoppingCart,
  Tag,
  X,
} from 'lucide-react';
import {
  buildWhatsAppReceiptText,
  formatKES,
  formatTimestamp,
  getSaleCashSummary,
  normalizePhoneForWhatsApp,
  sanitizeProductPhotoUrl,
} from '../lib/clinical';
import { computeEtimsTaxSummary, generateEtimsQrDataUrl, getEtimsStatusBadgeInfo } from '../lib/etims';
import { downloadPdfBlob, generateDosageLabelsPdf, generateReceiptPdf } from '../lib/receiptPdf';
import { useSessionState } from '../lib/sessionProgress';
import { Patient, Sale, StoreSettings } from '../types/pharmacy';
import { resolveIndustryDefinition } from '../lib/industryRegistry';
import { BrandLogo } from './BrandLogo';

interface PrintModalProps {
  sale: Sale;
  settings: StoreSettings;
  patient?: Patient | null;
  isOffline?: boolean;
  autoPrintOnOpen?: boolean;
  onNewSale?: () => void;
  onClose: () => void;
}

interface ReceiptMetadataOverrides {
  pharmacyName?: string;
  branchName?: string;
  phone?: string;
  address?: string;
  ppbLicense?: string;
  kraPin?: string;
  cashierName?: string;
  patientName?: string;
  receiptFooter?: string;
  paymentReferences?: Record<number, string>;
}

export const PrintModal: React.FC<PrintModalProps> = ({
  sale,
  settings,
  patient,
  isOffline = false,
  autoPrintOnOpen = false,
  onNewSale,
  onClose,
}) => {
  const [mode, setMode] = useSessionState<'receipt' | 'labels'>('print_modal_mode', 'receipt');
  const [waPhone, setWaPhone] = useSessionState<string>(
    `print_modal_wa_phone_${sale.id}`,
    patient?.phone || ''
  );
  const [customerEmail, setCustomerEmail] = useSessionState<string>(
    `print_modal_email_${sale.id}`,
    patient?.email || ''
  );
  const [editorExpanded, setEditorExpanded] = useSessionState<boolean>(
    'print_modal_editor_open',
    true
  );
  const [overrides, setOverrides] = useSessionState<ReceiptMetadataOverrides>(
    `print_modal_overrides_${sale.id}`,
    {}
  );

  const [copied, setCopied] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [etimsQrDataUrl, setEtimsQrDataUrl] = useState<string>('');
  const [emailStatus, setEmailStatus] = useState<{
    tone: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  const autoPrintedSaleRef = useRef<string | null>(null);
  const mpesaPayment = useMemo(
    () => sale.payments.find((p) => p.method === 'mpesa' && p.amount > 0) || null,
    [sale.payments]
  );

  useEffect(() => {
    if (!autoPrintOnOpen || !mpesaPayment) return;
    if (settings.autoPrintMpesaReceipt === false) return;
    if (autoPrintedSaleRef.current === sale.id) return;
    autoPrintedSaleRef.current = sale.id;
    const timer = window.setTimeout(() => {
      try {
        window.print();
      } catch {
        // Browser print dialog may be blocked in restricted contexts; banner button remains available
      }
    }, 650);
    return () => window.clearTimeout(timer);
  }, [autoPrintOnOpen, mpesaPayment, sale.id, settings.autoPrintMpesaReceipt]);

  const isPharmacy = resolveIndustryDefinition(settings.industryId).id === 'pharmacy';
  const baseBranchName = sale.branchName || settings.branchName;
  const baseCustomerName = sale.patientName || 'Walk-in Customer';
  const baseFooter = settings.receiptFooter || 'Thank you for choosing Insight POS.';

  const effectiveSettings = useMemo<StoreSettings>(
    () => ({
      ...settings,
      pharmacyName:
        overrides.pharmacyName !== undefined ? overrides.pharmacyName : settings.pharmacyName,
      branchName: overrides.branchName !== undefined ? overrides.branchName : baseBranchName,
      phone: overrides.phone !== undefined ? overrides.phone : settings.phone,
      address: overrides.address !== undefined ? overrides.address : settings.address,
      ppbLicense:
        overrides.ppbLicense !== undefined ? overrides.ppbLicense : settings.ppbLicense || '',
      kraPin: overrides.kraPin !== undefined ? overrides.kraPin : settings.kraPin || '',
      receiptFooter: overrides.receiptFooter !== undefined ? overrides.receiptFooter : baseFooter,
    }),
    [settings, overrides, baseBranchName, baseFooter]
  );

  // Strictly preserve all goods, quantities, prices, taxes, totals, and tender amounts
  const effectiveSale = useMemo<Sale>(
    () => ({
      ...sale,
      branchName: effectiveSettings.branchName,
      cashierName:
        overrides.cashierName !== undefined ? overrides.cashierName : sale.cashierName,
      patientName:
        overrides.patientName !== undefined ? overrides.patientName : sale.patientName,
      payments: sale.payments.map((p, idx) => ({
        ...p,
        reference:
          overrides.paymentReferences?.[idx] !== undefined
            ? overrides.paymentReferences[idx]
            : p.reference,
      })),
    }),
    [sale, effectiveSettings.branchName, overrides]
  );

  const hasOverrides = useMemo(() => {
    const hasRefOverride =
      overrides.paymentReferences !== undefined &&
      Object.keys(overrides.paymentReferences).length > 0;
    return (
      overrides.pharmacyName !== undefined ||
      overrides.branchName !== undefined ||
      overrides.phone !== undefined ||
      overrides.address !== undefined ||
      overrides.ppbLicense !== undefined ||
      overrides.kraPin !== undefined ||
      overrides.cashierName !== undefined ||
      overrides.patientName !== undefined ||
      overrides.receiptFooter !== undefined ||
      hasRefOverride
    );
  }, [overrides]);

  const safeLogo = sanitizeProductPhotoUrl(effectiveSettings.logoUrl);
  const receiptText = useMemo(
    () => buildWhatsAppReceiptText(effectiveSale, effectiveSettings),
    [effectiveSale, effectiveSettings]
  );
  const cashSummary = useMemo(
    () => getSaleCashSummary(effectiveSale.payments),
    [effectiveSale.payments]
  );
  const etimsSummary = useMemo(
    () => computeEtimsTaxSummary(effectiveSale.items),
    [effectiveSale.items]
  );
  const etimsBadge = useMemo(
    () => getEtimsStatusBadgeInfo(effectiveSale.etims),
    [effectiveSale.etims]
  );

  useEffect(() => {
    let active = true;
    const qrUrl =
      effectiveSale.etims?.status === 'fiscalized' ? effectiveSale.etims.qrUrl || '' : '';
    if (!qrUrl) {
      setEtimsQrDataUrl('');
      return () => {
        active = false;
      };
    }
    void generateEtimsQrDataUrl(qrUrl).then((dataUrl) => {
      if (active) setEtimsQrDataUrl(dataUrl);
    });
    return () => {
      active = false;
    };
  }, [effectiveSale.etims?.status, effectiveSale.etims?.qrUrl]);

  const waHref = useMemo(() => {
    const cleanPhone = normalizePhoneForWhatsApp(waPhone);
    const encoded = encodeURIComponent(receiptText);
    return cleanPhone ? `https://wa.me/${cleanPhone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
  }, [waPhone, receiptText]);

  const mailHref = useMemo(() => {
    const subject = encodeURIComponent(
      `${effectiveSettings.pharmacyName} Receipt ${effectiveSale.receiptNumber}`
    );
    const body = encodeURIComponent(receiptText.replace(/\*/g, ''));
    return `mailto:${encodeURIComponent(customerEmail.trim())}?subject=${subject}&body=${body}`;
  }, [customerEmail, receiptText, effectiveSale.receiptNumber, effectiveSettings.pharmacyName]);

  const handleCopyText = async () => {
    await navigator.clipboard.writeText(receiptText);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    setPdfError(null);
    try {
      const pdf =
        mode === 'labels'
          ? await generateDosageLabelsPdf(effectiveSale, effectiveSettings)
          : await generateReceiptPdf(effectiveSale, effectiveSettings);
      downloadPdfBlob(pdf.blob, pdf.filename);
    } catch {
      setPdfError('Could not generate PDF. Try Print instead.');
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handleSendEmailReceipt = async () => {
    const targetEmail = customerEmail.trim().toLowerCase();
    if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
      setEmailStatus({ tone: 'error', message: 'Enter a valid customer email address.' });
      return;
    }
    setSendingEmail(true);
    setEmailStatus(null);
    try {
      const pdf = await generateReceiptPdf(effectiveSale, effectiveSettings);
      const res = await fetch('/api/email/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: targetEmail,
          subject: `${effectiveSettings.pharmacyName} Receipt ${effectiveSale.receiptNumber}`,
          text: receiptText.replace(/\*/g, ''),
          brandName: effectiveSettings.pharmacyName,
          brandSubtitle: effectiveSettings.branchName,
          logoUrl: safeLogo || pdf.logoDataUrl || '',
          attachment: pdf.base64
            ? {
                filename: pdf.filename,
                content: pdf.base64,
                encoding: 'base64',
              }
            : undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        sent?: boolean;
        configured?: boolean;
        error?: string;
        message?: string;
      };
      if (data.sent) {
        setEmailStatus({ tone: 'success', message: `PDF receipt sent to ${targetEmail}.` });
      } else if (data.configured === false) {
        setEmailStatus({
          tone: 'info',
          message: 'Email server not configured — opening Mail App draft.',
        });
        window.location.href = mailHref;
      } else {
        setEmailStatus({
          tone: 'error',
          message:
            data.error || data.message || 'Email delivery failed. Check email configuration.',
        });
      }
    } catch {
      setEmailStatus({ tone: 'error', message: 'Could not reach email service.' });
    } finally {
      setSendingEmail(false);
    }
  };

  const updateField = <K extends Exclude<keyof ReceiptMetadataOverrides, 'paymentReferences'>>(
    key: K,
    val: string
  ) => {
    setOverrides((prev) => ({
      ...prev,
      [key]: val,
    }));
  };

  const updatePaymentRef = (idx: number, refVal: string) => {
    setOverrides((prev) => ({
      ...prev,
      paymentReferences: {
        ...(prev.paymentReferences || {}),
        [idx]: refVal,
      },
    }));
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
        {/* M-Pesa Payment Confirmed Print Prompt */}
        {autoPrintOnOpen && mpesaPayment && (
          <div className="px-5 py-3 bg-emerald-600 text-white flex flex-wrap items-center justify-between gap-2 print:hidden">
            <div className="flex items-center gap-2 text-xs font-semibold">
              <Check className="w-4 h-4 shrink-0" />
              <span>
                M-Pesa payment received ({formatKES(mpesaPayment.amount)}
                {mpesaPayment.reference ? ` · Ref ${mpesaPayment.reference}` : ''}) — ready to print receipt.
              </span>
            </div>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white text-emerald-700 hover:bg-emerald-50 text-xs font-bold rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Receipt Now
            </button>
          </div>
        )}
        {/* Top Toolbar */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
            <button
              type="button"
              onClick={() => setMode('receipt')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                mode === 'receipt'
                  ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Receipt className="w-3.5 h-3.5" />
              POS Receipt
            </button>
            {isPharmacy && (
              <button
                type="button"
                onClick={() => setMode('labels')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  mode === 'labels'
                    ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Tag className="w-3.5 h-3.5" />
                Dosage Labels
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={downloadingPdf}
              onClick={handleDownloadPdf}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-60 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <FileDown className="w-3.5 h-3.5" />
              {downloadingPdf ? 'Generating PDF…' : 'Download PDF'}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[#102A43] dark:text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Receipt
            </button>
            {onNewSale && (
              <button
                type="button"
                onClick={onNewSale}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#16A36A] hover:bg-[#15803D] text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <ShoppingCart className="w-3.5 h-3.5" />
                New Sale
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 text-slate-500 hover:text-slate-900 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="Close print preview"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {pdfError && (
          <div className="px-5 py-2 bg-red-50 dark:bg-red-950/60 border-b border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300">
            {pdfError}
          </div>
        )}

        {/* Receipt / Labels + Customize Details + WhatsApp & Email Dispatch */}
        <div className="p-5 overflow-y-auto bg-slate-50 dark:bg-slate-950 flex-1 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left: Live Printable Document */}
          <div className="lg:col-span-6 flex justify-center">
            <div
              id="printable-receipt-area"
              className="w-full max-w-sm bg-white border border-slate-200 rounded-xl p-5 text-slate-900 shadow-xs"
            >
              {mode === 'receipt' ? (
                <div className="text-xs space-y-3 font-mono-num">
                  <div className="text-center border-b border-dashed border-slate-300 pb-3">
                    <div className="flex justify-center mb-2">
                      <BrandLogo
                        size="lg"
                        logoUrl={effectiveSettings.logoUrl}
                        alt={effectiveSettings.pharmacyName}
                      />
                    </div>
                    <div className="text-sm font-bold text-blue-900 font-display">
                      {effectiveSettings.pharmacyName || 'Insight POS'}
                    </div>
                    <div className="text-[11px] text-slate-600">
                      {[effectiveSettings.branchName, effectiveSettings.address]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                    {effectiveSettings.phone && (
                      <div className="text-[11px] text-slate-600">
                        Tel: {effectiveSettings.phone}
                      </div>
                    )}
                    {(effectiveSettings.ppbLicense || effectiveSettings.kraPin) && (
                      <div className="text-[11px] text-slate-600 mt-1">
                        {effectiveSettings.ppbLicense ? `PPB: ${effectiveSettings.ppbLicense}` : ''}
                        {effectiveSettings.ppbLicense && effectiveSettings.kraPin ? ' · ' : ''}
                        {effectiveSettings.kraPin ? `PIN: ${effectiveSettings.kraPin}` : ''}
                      </div>
                    )}
                  </div>

                  <div className="flex justify-between text-[11px] text-slate-600 gap-2">
                    <div className="min-w-0">
                      <div>
                        Receipt:{' '}
                        <span className="font-semibold text-slate-900">
                          {effectiveSale.receiptNumber}
                        </span>
                      </div>
                      <div className="truncate">Attendant: {effectiveSale.cashierName || '—'}</div>
                      <div className="truncate">
                        Customer: {effectiveSale.patientName || 'Walk-in Customer'}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div>{formatTimestamp(effectiveSale.createdAt)}</div>
                      <div>Status: {effectiveSale.status.toUpperCase()}</div>
                    </div>
                  </div>

                  {/* Strictly Locked Line Items */}
                  <div className="border-t border-b border-dashed border-slate-300 py-2 space-y-2">
                    {effectiveSale.items.map((item, idx) => (
                      <div key={`${item.batchId}-${idx}`} className="space-y-0.5">
                        <div className="flex justify-between font-medium text-slate-900">
                          <span className="pr-2">{item.name}</span>
                          <span>{formatKES(item.lineTotal)}</span>
                        </div>
                        <div className="flex justify-between text-[11px] text-slate-500">
                          <span>
                            {item.qty} x {formatKES(item.unitPrice)} · Batch {item.batchNumber}
                          </span>
                          {item.discount > 0 && <span>Disc -{formatKES(item.discount)}</span>}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Strictly Locked Totals */}
                  <div className="space-y-1 text-[11px]">
                    <div className="flex justify-between text-slate-600">
                      <span>Subtotal</span>
                      <span>{formatKES(effectiveSale.subtotal)}</span>
                    </div>
                    {effectiveSale.discountTotal > 0 && (
                      <div className="flex justify-between text-slate-600">
                        <span>Discounts</span>
                        <span>-{formatKES(effectiveSale.discountTotal)}</span>
                      </div>
                    )}
                    {effectiveSale.etims?.buyerPin && (
                      <div className="flex justify-between text-slate-600">
                        <span>Buyer KRA PIN</span>
                        <span className="font-semibold text-slate-800">{effectiveSale.etims.buyerPin}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-slate-600">
                      <span>Tax A (Exempt 0%)</span>
                      <span>{formatKES(etimsSummary.taxblAmtA)}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>Tax B (16% VAT)</span>
                      <span>{formatKES(etimsSummary.taxAmtB)}</span>
                    </div>
                    {etimsSummary.taxAmtE > 0 && (
                      <div className="flex justify-between text-slate-600">
                        <span>Tax E (8% VAT)</span>
                        <span>{formatKES(etimsSummary.taxAmtE)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-sm font-bold text-slate-900 pt-1.5 border-t border-slate-300">
                      <span>TOTAL (KES)</span>
                      <span>{formatKES(effectiveSale.grandTotal)}</span>
                    </div>
                  </div>

                  <div className="border-t border-dashed border-slate-300 pt-2 space-y-1 text-[11px]">
                    <div className="font-semibold text-slate-700">Payments Settled</div>
                    {effectiveSale.payments.map((p, idx) => (
                      <div key={idx} className="space-y-0.5">
                        <div className="flex justify-between text-slate-600">
                          <span>
                            {p.method.toUpperCase()}
                            {p.reference ? ` (${p.reference})` : ''}
                          </span>
                          <span>{formatKES(p.amount)}</span>
                        </div>
                        {p.payerName && (
                          <div className="text-[10px] font-medium text-emerald-700 pl-2">
                            Paid by: {p.payerName}
                          </div>
                        )}
                      </div>
                    ))}
                    {cashSummary.cashTendered > 0 && (
                      <div className="pt-1 mt-1 border-t border-dotted border-slate-200 space-y-0.5">
                        <div className="flex justify-between text-slate-600">
                          <span>Cash Tendered</span>
                          <span>{formatKES(cashSummary.cashTendered)}</span>
                        </div>
                        <div className="flex justify-between font-bold text-[#102A43]">
                          <span>Change Given</span>
                          <span>{formatKES(cashSummary.changeGiven)}</span>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* KRA eTIMS Fiscal Tax Invoice Verification */}
                  <div className="border-t border-dashed border-slate-300 pt-2.5 space-y-1 text-[11px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-800">KRA eTIMS Fiscal Tax Invoice</span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          etimsBadge.tone === 'emerald'
                            ? 'bg-emerald-100 text-emerald-800'
                            : etimsBadge.tone === 'amber'
                            ? 'bg-amber-100 text-amber-800'
                            : etimsBadge.tone === 'rose'
                            ? 'bg-rose-100 text-rose-800'
                            : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {etimsBadge.label}
                      </span>
                    </div>
                    {effectiveSale.etims?.status === 'fiscalized' && effectiveSale.etims.rcptSign ? (
                      <div className="space-y-1 text-[10px] text-slate-600">
                        {effectiveSale.etims.cuInvoiceNo && (
                          <div className="flex justify-between gap-2">
                            <span>CU Invoice No</span>
                            <span className="font-semibold text-slate-900">
                              {effectiveSale.etims.cuInvoiceNo}
                            </span>
                          </div>
                        )}
                        {effectiveSale.etims.scuId && (
                          <div className="flex justify-between gap-2">
                            <span>SCU ID</span>
                            <span className="font-semibold text-slate-900">
                              {effectiveSale.etims.scuId}
                            </span>
                          </div>
                        )}
                        <div className="flex justify-between gap-2">
                          <span>Receipt Sign</span>
                          <span className="font-semibold text-slate-900 break-all text-right">
                            {effectiveSale.etims.rcptSign}
                          </span>
                        </div>
                        {effectiveSale.etims.sdcDateTime && (
                          <div className="flex justify-between gap-2">
                            <span>SDC Time</span>
                            <span className="text-slate-800">{effectiveSale.etims.sdcDateTime}</span>
                          </div>
                        )}
                        {effectiveSale.etims.creditNoteNo && (
                          <div className="flex justify-between gap-2 text-rose-700 font-semibold">
                            <span>Credit Note No</span>
                            <span>{effectiveSale.etims.creditNoteNo}</span>
                          </div>
                        )}
                        {etimsQrDataUrl && (
                          <div className="pt-1.5 flex flex-col items-center gap-1">
                            <img
                              src={etimsQrDataUrl}
                              alt="KRA eTIMS Verification QR"
                              className="w-24 h-24 border border-slate-200 rounded p-0.5 bg-white"
                            />
                            {effectiveSale.etims.qrUrl && (
                              <a
                                href={effectiveSale.etims.qrUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[10px] text-blue-700 underline"
                              >
                                Verify on KRA Portal
                              </a>
                            )}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="text-[10px] text-slate-500">
                        {effectiveSale.etims?.status === 'queued_offline'
                          ? 'Queued offline — receipt will submit to KRA OSCU once connection syncs.'
                          : effectiveSale.etims?.errorMessage ||
                            'Not yet fiscalized with KRA OSCU.'}
                      </div>
                    )}
                  </div>

                  <div className="text-center text-[11px] text-slate-500 pt-2 border-t border-dashed border-slate-300">
                    {effectiveSettings.receiptFooter || 'Thank you for choosing Insight POS.'}
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {effectiveSale.items.map((item, idx) => (
                    <div
                      key={`${item.batchId}-${idx}`}
                      className="border border-slate-300 rounded-lg p-3.5 space-y-1.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-1.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <BrandLogo
                            size="sm"
                            logoUrl={effectiveSettings.logoUrl}
                            alt={effectiveSettings.pharmacyName}
                          />
                          <span className="font-bold text-blue-900 font-display truncate">
                            {effectiveSettings.pharmacyName}
                          </span>
                        </div>
                        <span className="font-mono-num text-[11px] text-slate-500 shrink-0">
                          {effectiveSettings.phone}
                        </span>
                      </div>
                      <div className="font-bold text-sm text-slate-900">{item.name}</div>
                      <div className="text-[11px] text-slate-600">
                        Generic: {item.genericName} · Qty: {item.qty} · Batch: {item.batchNumber}
                      </div>
                      <div className="bg-blue-50 border border-blue-200 rounded p-2 text-xs text-slate-900 font-medium">
                        {item.dosageLabel || 'Take as directed by your pharmacist or physician.'}
                      </div>
                      <div className="flex justify-between text-[11px] text-slate-500 pt-1">
                        <span>Patient: {effectiveSale.patientName || 'Walk-in Patient'}</span>
                        <span>{effectiveSale.receiptNumber}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right: Customize Receipt Metadata + WhatsApp & Email Dispatch */}
          <div className="lg:col-span-6 space-y-4">
            {/* Editable Receipt Header & Metadata (Goods & Totals Strictly Locked) */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden text-xs">
              <div className="px-4 py-3 flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditorExpanded((v) => !v)}
                  className="flex items-center gap-2 font-bold text-slate-900 dark:text-slate-100 cursor-pointer text-left"
                >
                  <Edit3 className="w-4 h-4 text-[#1565C0]" />
                  <span>Edit Receipt Details Before Sending</span>
                  {editorExpanded ? (
                    <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  )}
                </button>
                {hasOverrides && (
                  <button
                    type="button"
                    onClick={() => setOverrides({})}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold text-[#1565C0] hover:bg-blue-50 dark:hover:bg-blue-950/60 cursor-pointer"
                    title="Restore saved sale and pharmacy details"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset
                  </button>
                )}
              </div>

              <div className="px-4 py-2 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-100 dark:border-slate-800 flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-400">
                <Lock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span>
                  Goods, quantities, unit prices, VAT &amp; grand total ({formatKES(sale.grandTotal)}) are locked to{' '}
                  <span className="font-mono-num font-semibold text-slate-800 dark:text-slate-200">
                    {sale.receiptNumber}
                  </span>
                  .
                </span>
              </div>

              {editorExpanded && (
                <div className="p-4 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                        {isPharmacy ? 'Pharmacy Name' : 'Business Name'}
                      </label>
                      <input
                        type="text"
                        value={effectiveSettings.pharmacyName}
                        onChange={(e) => updateField('pharmacyName', e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                        Branch Name
                      </label>
                      <input
                        type="text"
                        value={effectiveSettings.branchName}
                        onChange={(e) => updateField('branchName', e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                        Attendant / Cashier
                      </label>
                      <input
                        type="text"
                        value={effectiveSale.cashierName}
                        onChange={(e) => updateField('cashierName', e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                        {isPharmacy ? 'Customer / Patient' : 'Customer'}
                      </label>
                      <input
                        type="text"
                        value={effectiveSale.patientName ?? baseCustomerName}
                        onChange={(e) => updateField('patientName', e.target.value)}
                        placeholder="Walk-in Customer"
                        className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                        Phone
                      </label>
                      <input
                        type="text"
                        value={effectiveSettings.phone}
                        onChange={(e) => updateField('phone', e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                        Address / Location
                      </label>
                      <input
                        type="text"
                        value={effectiveSettings.address}
                        onChange={(e) => updateField('address', e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    {isPharmacy && (
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                        PPB License
                      </label>
                      <input
                        type="text"
                        value={effectiveSettings.ppbLicense || ''}
                        onChange={(e) => updateField('ppbLicense', e.target.value)}
                        placeholder="Optional"
                        className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 font-mono-num"
                      />
                    </div>
                    )}
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                        KRA PIN
                      </label>
                      <input
                        type="text"
                        value={effectiveSettings.kraPin || ''}
                        onChange={(e) => updateField('kraPin', e.target.value)}
                        placeholder="Optional"
                        className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 font-mono-num"
                      />
                    </div>
                  </div>

                  {effectiveSale.payments.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        Payment Reference(s) (amounts locked)
                      </div>
                      {effectiveSale.payments.map((p, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <span className="px-2 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono-num text-[11px] font-semibold text-slate-700 dark:text-slate-300 shrink-0">
                            {p.method.toUpperCase()} · {formatKES(p.amount)}
                          </span>
                          <input
                            type="text"
                            value={p.reference || ''}
                            onChange={(e) => updatePaymentRef(idx, e.target.value)}
                            placeholder="Reference / M-Pesa code / Claim #"
                            className="flex-1 min-w-0 px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 font-mono-num"
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                      Receipt Footer Note
                    </label>
                    <input
                      type="text"
                      value={effectiveSettings.receiptFooter || ''}
                      onChange={(e) => updateField('receiptFooter', e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* WhatsApp Dispatch */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3 text-xs">
              <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-slate-100">
                <MessageCircle className="w-4 h-4 text-emerald-600" />
                <span>Send Receipt to WhatsApp</span>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  {isPharmacy ? 'Patient / Customer Phone' : 'Customer Phone'}
                </label>
                <input
                  type="tel"
                  value={waPhone}
                  onChange={(e) => setWaPhone(e.target.value)}
                  placeholder="+254 712 345 678"
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 font-mono-num"
                />
              </div>
              <div className="flex flex-col gap-2">
                {isOffline ? (
                  <button
                    type="button"
                    disabled
                    title="Unavailable offline"
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-200 dark:bg-slate-800 text-slate-400 font-semibold rounded-lg cursor-not-allowed"
                  >
                    <MessageCircle className="w-4 h-4" />
                    WhatsApp (Offline)
                  </button>
                ) : (
                  <a
                    href={waHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-lg transition-colors"
                  >
                    <MessageCircle className="w-4 h-4" />
                    Open in WhatsApp
                  </a>
                )}
                <button
                  type="button"
                  onClick={handleCopyText}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 font-medium rounded-lg transition-colors cursor-pointer"
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copied ? 'Receipt Copied' : 'Copy Receipt Message'}
                </button>
              </div>
            </div>

            {/* Email PDF Receipt Dispatch */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3 text-xs">
              <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-slate-100">
                <Mail className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                <span>Email PDF Receipt</span>
              </div>
              <input
                type="email"
                disabled={isOffline}
                value={customerEmail}
                onChange={(e) => {
                  setCustomerEmail(e.target.value);
                  if (emailStatus) setEmailStatus(null);
                }}
                placeholder="customer@email.com"
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 disabled:opacity-50"
              />
              {emailStatus && (
                <div
                  className={`text-[11px] font-medium rounded-lg px-2.5 py-2 border ${
                    emailStatus.tone === 'success'
                      ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                      : emailStatus.tone === 'error'
                      ? 'bg-red-50 dark:bg-red-950/60 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300'
                      : 'bg-blue-50 dark:bg-blue-950/60 border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300'
                  }`}
                >
                  {emailStatus.message}
                </div>
              )}
              <button
                type="button"
                disabled={sendingEmail || isOffline}
                title={isOffline ? 'Unavailable offline' : undefined}
                onClick={handleSendEmailReceipt}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 text-white font-semibold rounded-lg transition-colors cursor-pointer"
              >
                <Mail className="w-3.5 h-3.5" />
                {isOffline
                  ? 'Email Unavailable Offline'
                  : sendingEmail
                  ? 'Sending PDF Receipt…'
                  : 'Send PDF Receipt'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
