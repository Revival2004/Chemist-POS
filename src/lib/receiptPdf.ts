import { jsPDF } from 'jspdf';
import { formatKES, formatTimestamp, getSaleCashSummary, sanitizeProductPhotoUrl } from './clinical';
import { computeEtimsTaxSummary, generateEtimsQrDataUrl } from './etims';
import { Sale, StoreSettings } from '../types/pharmacy';

const FALLBACK_POS_BULB_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160" width="160" height="160">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="160" y2="160" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#1D4ED8"/>
      <stop offset="100%" stop-color="#0F172A"/>
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="54%" r="36%">
      <stop offset="0%" stop-color="#FEF08A" stop-opacity="0.65"/>
      <stop offset="100%" stop-color="#FEF08A" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect x="0" y="0" width="160" height="160" rx="34" fill="url(#bg)"/>
  <circle cx="80" cy="85" r="52" fill="url(#glow)"/>
  <g transform="scale(0.3125)">
    <path d="M256 36V88" stroke="#FDE68A" stroke-width="22" stroke-linecap="round"/>
    <rect x="196" y="84" width="120" height="56" rx="20" fill="#E2E8F0"/>
    <path d="M206 162H306" stroke="#CBD5E1" stroke-width="24" stroke-linecap="round"/>
    <path d="M202 170H310L320 208C348 228 366 260 364 296C360 350 314 390 256 390C198 390 152 350 148 296C146 260 164 228 192 208L202 170Z" fill="#FEF08A" stroke="#FFFFFF" stroke-width="20" stroke-linejoin="round"/>
    <path d="M232 204V256L256 294L280 256V204" stroke="#B45309" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M256 424V468" stroke="#FEF08A" stroke-width="24" stroke-linecap="round"/>
    <path d="M148 398L114 432" stroke="#FEF08A" stroke-width="24" stroke-linecap="round"/>
    <path d="M364 398L398 432" stroke="#FEF08A" stroke-width="24" stroke-linecap="round"/>
    <path d="M98 296H56" stroke="#FEF08A" stroke-width="24" stroke-linecap="round"/>
    <path d="M456 296H414" stroke="#FEF08A" stroke-width="24" stroke-linecap="round"/>
  </g>
</svg>`;

function loadImage(src: string, crossOrigin?: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = crossOrigin;
    const timer = window.setTimeout(() => reject(new Error('Image load timeout')), 3500);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error('Image load failed'));
    };
    img.src = src;
  });
}

function renderImageToSquarePng(img: HTMLImageElement): string {
  const size = 180;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);

  // Rounded clip for clean receipt badge
  const r = 28;
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.lineTo(size - r, 0);
  ctx.quadraticCurveTo(size, 0, size, r);
  ctx.lineTo(size, size - r);
  ctx.quadraticCurveTo(size, size, size - r, size);
  ctx.lineTo(r, size);
  ctx.quadraticCurveTo(0, size, 0, size - r);
  ctx.lineTo(0, r);
  ctx.quadraticCurveTo(0, 0, r, 0);
  ctx.closePath();
  ctx.clip();

  // Cover-fit centered crop
  const srcW = img.naturalWidth || img.width || size;
  const srcH = img.naturalHeight || img.height || size;
  const scale = Math.max(size / srcW, size / srcH);
  const drawW = srcW * scale;
  const drawH = srcH * scale;
  const dx = (size - drawW) / 2;
  const dy = (size - drawH) / 2;
  ctx.drawImage(img, dx, dy, drawW, drawH);

  return canvas.toDataURL('image/png');
}

async function resolveBusinessLogoPng(logoUrl?: string): Promise<string | null> {
  if (typeof document === 'undefined') return null;

  const safeUrl = sanitizeProductPhotoUrl(logoUrl);
  if (safeUrl) {
    try {
      const img = await loadImage(
        safeUrl,
        safeUrl.startsWith('https://') ? 'anonymous' : undefined
      );
      const png = renderImageToSquarePng(img);
      if (png) return png;
    } catch {
      // Fall through to SVG emblem if remote URL blocks CORS canvas readback
    }
  }

  try {
    const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(FALLBACK_POS_BULB_SVG)}`;
    const img = await loadImage(svgDataUrl);
    const png = renderImageToSquarePng(img);
    return png || null;
  } catch {
    return null;
  }
}

export interface GeneratedPdfResult {
  blob: Blob;
  base64: string;
  filename: string;
  logoDataUrl?: string | null;
}

function pdfToResult(doc: jsPDF, filename: string, logoDataUrl?: string | null): GeneratedPdfResult {
  const blob = doc.output('blob');
  const dataUri = doc.output('datauristring');
  const commaIdx = dataUri.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUri.slice(commaIdx + 1) : '';
  return { blob, base64, filename, logoDataUrl };
}

export function downloadPdfBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function generateReceiptPdf(
  sale: Sale,
  settings: StoreSettings
): Promise<GeneratedPdfResult> {
  const pageWidth = 104; // Crisp mobile- & thermal-friendly receipt sheet (mm)
  const marginX = 7;
  const contentWidth = pageWidth - marginX * 2;
  const logoPng = await resolveBusinessLogoPng(settings.logoUrl);

  // Measure lines using a scratch doc first so the receipt fits cleanly on a single page
  const measurer = new jsPDF({ unit: 'mm', format: [pageWidth, 297] });

  measurer.setFont('helvetica', 'bold');
  measurer.setFontSize(12);
  const nameLines = measurer.splitTextToSize(settings.pharmacyName || 'Insight POS', contentWidth);

  measurer.setFont('helvetica', 'normal');
  measurer.setFontSize(8);
  const branchAddr = [sale.branchName || settings.branchName, settings.address].filter(Boolean).join(' · ');
  const branchLines = branchAddr ? measurer.splitTextToSize(branchAddr, contentWidth) : [];
  const licenseText = [
    settings.ppbLicense ? `PPB: ${settings.ppbLicense}` : '',
    settings.kraPin ? `PIN: ${settings.kraPin}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const licenseLines = licenseText ? measurer.splitTextToSize(licenseText, contentWidth) : [];

  const footerLines = measurer.splitTextToSize(
    settings.receiptFooter || 'Thank you for choosing Insight POS.',
    contentWidth
  );

  const cashSummary = getSaleCashSummary(sale.payments);
  const etimsSummary = computeEtimsTaxSummary(sale.items);
  const isFiscalized = Boolean(
    sale.etims?.status === 'fiscalized' && sale.etims.rcptSign
  );
  const etimsQrPng =
    isFiscalized && sale.etims?.qrUrl
      ? await generateEtimsQrDataUrl(sale.etims.qrUrl)
      : '';

  // Estimate required height accurately
  let estimatedH = 12; // top padding
  if (logoPng) estimatedH += 19;
  estimatedH += nameLines.length * 5.2;
  estimatedH += branchLines.length * 3.8;
  estimatedH += 4.2; // phone
  if (licenseLines.length > 0) estimatedH += licenseLines.length * 3.8;
  estimatedH += 6; // header dashed divider
  estimatedH += 20 + (sale.etims?.buyerPin ? 4.2 : 0); // receipt meta block
  estimatedH += 5; // meta divider
  for (const item of sale.items) {
    measurer.setFont('helvetica', 'bold');
    measurer.setFontSize(8.5);
    const titleLines = measurer.splitTextToSize(item.name, contentWidth - 26);
    estimatedH += titleLines.length * 4 + 5.2;
  }
  estimatedH += 6; // items divider
  estimatedH +=
    26 +
    (sale.discountTotal > 0 ? 4.2 : 0) +
    (etimsSummary.taxAmtE > 0 ? 4.2 : 0); // totals + KRA tax buckets
  const payerExtraLines = sale.payments.filter((p) => p.payerName).length;
  estimatedH += 8 + sale.payments.length * 4.5 + payerExtraLines * 3.8 + (cashSummary.cashTendered > 0 ? 9 : 0); // payments + payer names + cash tendered/change block
  if (isFiscalized) {
    estimatedH += 22 + (etimsQrPng ? 32 : 0) + (sale.etims?.creditNoteNo ? 4.5 : 0);
  } else if (sale.etims || settings.etimsEnabled) {
    estimatedH += 12;
  }
  estimatedH += 8 + footerLines.length * 4 + 8; // footer + bottom padding

  const pageHeight = Math.max(130, Math.ceil(estimatedH));
  const doc = new jsPDF({ unit: 'mm', format: [pageWidth, pageHeight] });

  let y = 8;
  const centerX = pageWidth / 2;

  const drawDashedLine = (yPos: number) => {
    doc.setDrawColor(180, 188, 200);
    doc.setLineWidth(0.25);
    doc.setLineDashPattern([1.2, 1.2], 0);
    doc.line(marginX, yPos, pageWidth - marginX, yPos);
    doc.setLineDashPattern([], 0);
  };

  // Logo centered
  if (logoPng) {
    const logoSize = 15;
    doc.addImage(logoPng, 'PNG', centerX - logoSize / 2, y, logoSize, logoSize);
    y += logoSize + 3.2;
  }

  // Pharmacy header
  doc.setTextColor(30, 58, 138); // Blue-900
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(nameLines, centerX, y, { align: 'center' });
  y += nameLines.length * 4.8 + 0.5;

  doc.setTextColor(71, 85, 105);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  if (branchLines.length > 0) {
    doc.text(branchLines, centerX, y, { align: 'center' });
    y += branchLines.length * 3.6;
  }
  if (settings.phone) {
    doc.text(`Tel: ${settings.phone}`, centerX, y, { align: 'center' });
    y += 3.8;
  }
  if (licenseLines.length > 0) {
    doc.text(licenseLines, centerX, y, { align: 'center' });
    y += licenseLines.length * 3.6;
  }

  y += 2;
  drawDashedLine(y);
  y += 4.5;

  // Receipt metadata
  doc.setFontSize(7.8);
  const metaLeftY = y;
  doc.setTextColor(71, 85, 105);
  doc.setFont('helvetica', 'normal');
  doc.text('Receipt:', marginX, y);
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.text(sale.receiptNumber, marginX + 12.5, y);
  y += 3.8;

  doc.setTextColor(71, 85, 105);
  doc.setFont('helvetica', 'normal');
  doc.text(`Attendant: ${sale.cashierName}`, marginX, y);
  y += 3.8;
  doc.text(`Customer: ${sale.patientName || 'Walk-in Customer'}`, marginX, y);
  y += 3.8;
  if (sale.etims?.buyerPin) {
    doc.text(`Buyer KRA PIN: ${sale.etims.buyerPin}`, marginX, y);
    y += 3.8;
  }

  // Right column metadata
  doc.text(formatTimestamp(sale.createdAt), pageWidth - marginX, metaLeftY, { align: 'right' });
  doc.text(`Status: ${sale.status.toUpperCase()}`, pageWidth - marginX, metaLeftY + 3.8, {
    align: 'right',
  });

  y += 1.8;
  drawDashedLine(y);
  y += 4.5;

  // Line items
  for (const item of sale.items) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    const titleLines = doc.splitTextToSize(item.name, contentWidth - 26);
    doc.text(titleLines, marginX, y);
    doc.text(formatKES(item.lineTotal), pageWidth - marginX, y, { align: 'right' });
    y += titleLines.length * 3.8;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`${item.qty} x ${formatKES(item.unitPrice)} · Batch ${item.batchNumber}`, marginX, y);
    if (item.discount > 0) {
      doc.text(`Disc -${formatKES(item.discount)}`, pageWidth - marginX, y, { align: 'right' });
    }
    y += 4.5;
  }

  drawDashedLine(y);
  y += 4.5;

  // Totals breakdown
  const drawSummaryRow = (label: string, value: string, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(bold ? 10 : 8);
    doc.setTextColor(bold ? 15 : 71, bold ? 23 : 85, bold ? 42 : 105);
    doc.text(label, marginX, y);
    doc.text(value, pageWidth - marginX, y, { align: 'right' });
    y += bold ? 5.2 : 4;
  };

  drawSummaryRow('Subtotal', formatKES(sale.subtotal));
  if (sale.discountTotal > 0) {
    drawSummaryRow('Discounts', `-${formatKES(sale.discountTotal)}`);
  }
  drawSummaryRow('Tax A (Exempt 0%)', formatKES(etimsSummary.taxblAmtA));
  drawSummaryRow('Tax B (16% VAT)', formatKES(etimsSummary.taxAmtB));
  if (etimsSummary.taxAmtE > 0) {
    drawSummaryRow('Tax E (8% VAT)', formatKES(etimsSummary.taxAmtE));
  }

  y += 0.5;
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.35);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 4.5;

  drawSummaryRow('TOTAL (KES)', formatKES(sale.grandTotal), true);

  y += 1;
  drawDashedLine(y);
  y += 4.5;

  // Payments settled
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.8);
  doc.setTextColor(51, 65, 85);
  doc.text('Payments Settled', marginX, y);
  y += 4;

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(71, 85, 105);
  for (const p of sale.payments) {
    const label = `${p.method.toUpperCase()}${p.reference ? ` (${p.reference})` : ''}`;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(71, 85, 105);
    doc.text(label, marginX, y);
    doc.text(formatKES(p.amount), pageWidth - marginX, y, { align: 'right' });
    y += 3.9;
    if (p.payerName) {
      doc.setFontSize(7.2);
      doc.setTextColor(4, 120, 87);
      doc.text(`Paid by: ${p.payerName}`, marginX + 2, y);
      y += 3.6;
    }
  }

  if (cashSummary.cashTendered > 0) {
    y += 0.8;
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(71, 85, 105);
    doc.text('Cash Tendered', marginX, y);
    doc.text(formatKES(cashSummary.cashTendered), pageWidth - marginX, y, { align: 'right' });
    y += 3.9;

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(16, 42, 67);
    doc.text('Change Given', marginX, y);
    doc.text(formatKES(cashSummary.changeGiven), pageWidth - marginX, y, { align: 'right' });
    y += 4.1;
  }

  if (isFiscalized && sale.etims) {
    y += 2;
    drawDashedLine(y);
    y += 4.5;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(15, 23, 42);
    doc.text('KRA eTIMS FISCAL TAX INVOICE', centerX, y, { align: 'center' });
    y += 4;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(71, 85, 105);
    if (sale.etims.cuInvoiceNo) {
      doc.text('CU Invoice No:', marginX, y);
      doc.text(sale.etims.cuInvoiceNo, pageWidth - marginX, y, { align: 'right' });
      y += 3.6;
    }
    if (sale.etims.scuId) {
      doc.text('SCU ID:', marginX, y);
      doc.text(sale.etims.scuId, pageWidth - marginX, y, { align: 'right' });
      y += 3.6;
    }
    doc.text('Receipt Sign:', marginX, y);
    doc.text(sale.etims.rcptSign || '', pageWidth - marginX, y, { align: 'right' });
    y += 3.6;
    if (sale.etims.sdcDateTime) {
      doc.text('SDC Timestamp:', marginX, y);
      doc.text(sale.etims.sdcDateTime, pageWidth - marginX, y, { align: 'right' });
      y += 3.6;
    }
    if (sale.etims.creditNoteNo) {
      doc.text('Credit Note No:', marginX, y);
      doc.text(sale.etims.creditNoteNo, pageWidth - marginX, y, { align: 'right' });
      y += 3.6;
    }
    if (etimsQrPng) {
      y += 1.2;
      const qrSize = 26;
      doc.addImage(etimsQrPng, 'PNG', centerX - qrSize / 2, y, qrSize, qrSize);
      y += qrSize + 2.5;
    }
  } else if (sale.etims || settings.etimsEnabled) {
    y += 2;
    drawDashedLine(y);
    y += 4.2;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.4);
    doc.setTextColor(100, 116, 139);
    const statusLabel =
      sale.etims?.status === 'queued_offline'
        ? 'KRA eTIMS: Queued Offline (Pending Sync)'
        : sale.etims?.status === 'failed'
        ? 'KRA eTIMS: Pending Retry (Submission Failed)'
        : 'KRA eTIMS: Pending OSCU Submission';
    doc.text(statusLabel, centerX, y, { align: 'center' });
    y += 3.5;
  }

  y += 2;
  drawDashedLine(y);
  y += 4.5;

  // Footer
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.6);
  doc.setTextColor(100, 116, 139);
  doc.text(footerLines, centerX, y, { align: 'center' });

  const safeReceipt = sale.receiptNumber.replace(/[^a-zA-Z0-9_-]/g, '_');
  return pdfToResult(doc, `Receipt-${safeReceipt}.pdf`, logoPng);
}

export async function generateDosageLabelsPdf(
  sale: Sale,
  settings: StoreSettings
): Promise<GeneratedPdfResult> {
  const doc = new jsPDF({ unit: 'mm', format: 'a5' }); // 148 x 210 mm
  const pageWidth = 148;
  const pageHeight = 210;
  const marginX = 12;
  const cardWidth = pageWidth - marginX * 2;
  const logoPng = await resolveBusinessLogoPng(settings.logoUrl);

  let y = 12;

  for (const item of sale.items) {
    const dosageText = item.dosageLabel || 'Take as directed by your pharmacist or physician.';
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    const dosageLines = doc.splitTextToSize(dosageText, cardWidth - 12);
    const cardHeight = 32 + dosageLines.length * 4.6;

    if (y + cardHeight > pageHeight - 12) {
      doc.addPage();
      y = 12;
    }

    doc.setDrawColor(203, 213, 225);
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(marginX, y, cardWidth, cardHeight, 3, 3, 'FD');

    let innerY = y + 5;
    if (logoPng) {
      doc.addImage(logoPng, 'PNG', marginX + 4, innerY - 1.5, 8, 8);
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(30, 58, 138);
    doc.text(settings.pharmacyName || 'Insight POS', marginX + (logoPng ? 14 : 4), innerY + 3.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(settings.phone || '', pageWidth - marginX - 4, innerY + 3.5, { align: 'right' });

    innerY += 9;
    doc.setDrawColor(226, 232, 240);
    doc.line(marginX + 4, innerY, pageWidth - marginX - 4, innerY);
    innerY += 5;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text(item.name, marginX + 4, innerY);
    innerY += 4.5;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    doc.text(`Generic: ${item.genericName} · Qty: ${item.qty} · Batch: ${item.batchNumber}`, marginX + 4, innerY);
    innerY += 4;

    const boxH = dosageLines.length * 4.6 + 4;
    doc.setFillColor(239, 246, 255);
    doc.setDrawColor(191, 219, 254);
    doc.roundedRect(marginX + 4, innerY, cardWidth - 8, boxH, 1.5, 1.5, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text(dosageLines, marginX + 6.5, innerY + 4.5);
    innerY += boxH + 4.5;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(100, 116, 139);
    doc.text(`Patient: ${sale.patientName || 'Walk-in Patient'}`, marginX + 4, innerY);
    doc.text(sale.receiptNumber, pageWidth - marginX - 4, innerY, { align: 'right' });

    y += cardHeight + 6;
  }

  const safeReceipt = sale.receiptNumber.replace(/[^a-zA-Z0-9_-]/g, '_');
  return pdfToResult(doc, `Dosage-Labels-${safeReceipt}.pdf`);
}
