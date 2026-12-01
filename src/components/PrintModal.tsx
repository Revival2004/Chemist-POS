import React, { useMemo, useState } from 'react';
import { Check, Copy, FileDown, Mail, MessageCircle, Printer, Receipt, Tag, X } from 'lucide-react';
import {
  buildWhatsAppReceiptText,
  formatKES,
  formatTimestamp,
  normalizePhoneForWhatsApp,
  sanitizeProductPhotoUrl,
} from '../lib/clinical';
import { downloadPdfBlob, generateDosageLabelsPdf, generateReceiptPdf } from '../lib/receiptPdf';
import { useSessionState } from '../lib/sessionProgress';
import { Patient, Sale, StoreSettings } from '../types/pharmacy';
import { BrandLogo } from './BrandLogo';

interface PrintModalProps {
  sale: Sale;
  settings: StoreSettings;
  patient?: Patient | null;
  isOffline?: boolean;
  onClose: () => void;
}

export const PrintModal: React.FC<PrintModalProps> = ({
  sale,
  settings,
  patient,
  isOffline = false,
  onClose,
}) => {
  const [mode, setMode] = useSessionState<'receipt' | 'labels'>('print_modal_mode', 'receipt');
  const [waPhone, setWaPhone] = useSessionState<string>('print_modal_wa_phone', patient?.phone || '');
  const [customerEmail, setCustomerEmail] = useSessionState<string>('print_modal_email', '');
  const [copied, setCopied] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [emailStatus, setEmailStatus] = useState<{ tone: 'success' | 'error' | 'info'; message: string } | null>(null);

  const safeLogo = sanitizeProductPhotoUrl(settings.logoUrl);
  const receiptText = useMemo(() => buildWhatsAppReceiptText(sale, settings), [sale, settings]);

  const waHref = useMemo(() => {
    const cleanPhone = normalizePhoneForWhatsApp(waPhone);
    const encoded = encodeURIComponent(receiptText);
    return cleanPhone ? `https://wa.me/${cleanPhone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
  }, [waPhone, receiptText]);

  const mailHref = useMemo(() => {
    const subject = encodeURIComponent(`${settings.pharmacyName} Receipt ${sale.receiptNumber}`);
    const body = encodeURIComponent(receiptText.replace(/\*/g, ''));
    return `mailto:${encodeURIComponent(customerEmail.trim())}?subject=${subject}&body=${body}`;
  }, [customerEmail, receiptText, sale.receiptNumber, settings.pharmacyName]);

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
          ? await generateDosageLabelsPdf(sale, settings)
          : await generateReceiptPdf(sale, settings);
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
      const pdf = await generateReceiptPdf(sale, settings);
      const res = await fetch('/api/email/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: targetEmail,
          subject: `${settings.pharmacyName} Receipt ${sale.receiptNumber}`,
          text: receiptText.replace(/\*/g, ''),
          brandName: settings.pharmacyName,
          brandSubtitle: settings.branchName,
          logoUrl: safeLogo,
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
          message: data.error || data.message || 'Email delivery failed. Check email configuration.',
        });
      }
    } catch {
      setEmailStatus({ tone: 'error', message: 'Could not reach email service.' });
    } finally {
      setSendingEmail(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden">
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
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={downloadingPdf}
              onClick={handleDownloadPdf}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <FileDown className="w-3.5 h-3.5" />
              {downloadingPdf ? 'Generating PDF…' : 'Download PDF'}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Printer className="w-3.5 h-3.5" />
              Print
            </button>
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

        {/* Receipt / Labels + WhatsApp & Email Dispatch */}
        <div className="p-5 overflow-y-auto bg-slate-50 dark:bg-slate-950 flex-1 grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
          {/* Left: Printable Document */}
          <div className="md:col-span-7 flex justify-center">
            <div
              id="printable-receipt-area"
              className="w-full max-w-sm bg-white border border-slate-200 rounded-xl p-5 text-slate-900 shadow-xs"
            >
              {mode === 'receipt' ? (
                <div className="text-xs space-y-3 font-mono-num">
                  <div className="text-center border-b border-dashed border-slate-300 pb-3">
                    <div className="flex justify-center mb-2">
                      <BrandLogo size="lg" logoUrl={settings.logoUrl} alt={settings.pharmacyName} />
                    </div>
                    <div className="text-sm font-bold text-blue-900 font-display">{settings.pharmacyName}</div>
                    <div className="text-[11px] text-slate-600">
                      {settings.branchName} · {settings.address}
                    </div>
                    <div className="text-[11px] text-slate-600">Tel: {settings.phone}</div>
                    {(settings.ppbLicense || settings.kraPin) && (
                      <div className="text-[11px] text-slate-600 mt-1">
                        {settings.ppbLicense ? `PPB: ${settings.ppbLicense}` : ''}
                        {settings.ppbLicense && settings.kraPin ? ' · ' : ''}
                        {settings.kraPin ? `PIN: ${settings.kraPin}` : ''}
                      </div>
                    )}
                  </div>

                  <div className="flex justify-between text-[11px] text-slate-600">
                    <div>
                      <div>
                        Receipt: <span className="font-semibold text-slate-900">{sale.receiptNumber}</span>
                      </div>
                      <div>Cashier: {sale.cashierName}</div>
                      {sale.patientName && <div>Patient: {sale.patientName}</div>}
                    </div>
                    <div className="text-right">
                      <div>{formatTimestamp(sale.createdAt)}</div>
                      <div>Status: {sale.status.toUpperCase()}</div>
                    </div>
                  </div>

                  <div className="border-t border-b border-dashed border-slate-300 py-2 space-y-2">
                    {sale.items.map((item, idx) => (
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

                  <div className="space-y-1 text-[11px]">
                    <div className="flex justify-between text-slate-600">
                      <span>Subtotal</span>
                      <span>{formatKES(sale.subtotal)}</span>
                    </div>
                    {sale.discountTotal > 0 && (
                      <div className="flex justify-between text-slate-600">
                        <span>Discounts</span>
                        <span>-{formatKES(sale.discountTotal)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-slate-600">
                      <span>VAT Exempt Supply</span>
                      <span>{formatKES(sale.exemptTotal)}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>Included VAT ({settings.defaultVatRate}%)</span>
                      <span>{formatKES(sale.vatTotal)}</span>
                    </div>
                    <div className="flex justify-between text-sm font-bold text-slate-900 pt-1.5 border-t border-slate-300">
                      <span>TOTAL (KES)</span>
                      <span>{formatKES(sale.grandTotal)}</span>
                    </div>
                  </div>

                  <div className="border-t border-dashed border-slate-300 pt-2 space-y-1 text-[11px]">
                    <div className="font-semibold text-slate-700">Payments Settled</div>
                    {sale.payments.map((p, idx) => (
                      <div key={idx} className="flex justify-between text-slate-600">
                        <span>
                          {p.method.toUpperCase()}
                          {p.reference ? ` (${p.reference})` : ''}
                        </span>
                        <span>{formatKES(p.amount)}</span>
                      </div>
                    ))}
                  </div>

                  <div className="text-center text-[11px] text-slate-500 pt-2 border-t border-dashed border-slate-300">
                    {settings.receiptFooter || 'Thank you for choosing BlueCross POS.'}
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {sale.items.map((item, idx) => (
                    <div key={`${item.batchId}-${idx}`} className="border border-slate-300 rounded-lg p-3.5 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-1.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <BrandLogo size="sm" logoUrl={settings.logoUrl} alt={settings.pharmacyName} />
                          <span className="font-bold text-blue-900 font-display truncate">{settings.pharmacyName}</span>
                        </div>
                        <span className="font-mono-num text-[11px] text-slate-500 shrink-0">{settings.phone}</span>
                      </div>
                      <div className="font-bold text-sm text-slate-900">{item.name}</div>
                      <div className="text-[11px] text-slate-600">
                        Generic: {item.genericName} · Qty: {item.qty} · Batch: {item.batchNumber}
                      </div>
                      <div className="bg-blue-50 border border-blue-200 rounded p-2 text-xs text-slate-900 font-medium">
                        {item.dosageLabel || 'Take as directed by your pharmacist or physician.'}
                      </div>
                      <div className="flex justify-between text-[11px] text-slate-500 pt-1">
                        <span>Patient: {sale.patientName || 'Walk-in Patient'}</span>
                        <span>{sale.receiptNumber}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right: PDF, WhatsApp & Email Receipt Dispatch */}
          <div className="md:col-span-5 space-y-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3 text-xs">
              <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-slate-100">
                <MessageCircle className="w-4 h-4 text-emerald-600" />
                <span>Send Receipt to WhatsApp</span>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Patient / Customer Phone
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
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Receipt Copied' : 'Copy Receipt Message'}
                </button>
              </div>
            </div>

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
                {isOffline ? 'Email Unavailable Offline' : sendingEmail ? 'Sending PDF Receipt…' : 'Send PDF Receipt'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

