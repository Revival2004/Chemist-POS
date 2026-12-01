import { jsPDF } from 'jspdf';
import { formatKES, formatTimestamp, sanitizeProductPhotoUrl } from './clinical';
import { Sale, StoreSettings } from '../types/pharmacy';

const FALLBACK_BLUECROSS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160" width="160" height="160">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#2563EB"/>
      <stop offset="100%" stop-color="#1E3A8A"/>
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="160" height="160" rx="34" fill="url(#bg)"/>
  <g transform="translate(22,22) scale(3.22)">
    <path d="M13.5 5.5C13.5 4.67157 14.1716 4 15 4H21C21.8284 4 22.5 4.67157 22.5 5.5V13.5H30.5C31.3284 13.5 32 14.1716 32 15V21C32 21.8284 31.3284 22.5 30.5 22.5H22.5V30.5C22.5 31.3284 21.8284 32 21 32H15C14.1716 32 13.5 31.3284 13.5 30.5V22.5H5.5C4.67157 22.5 4 21.8284 4 21V15C4 14.1716 4.67157 13.5 5.5 13.5H13.5V5.5Z" fill="#FFFFFF"/>
    <path d="M19.5 6.5C19.5 4.2 21.3 2.5 23.6 2.5C25.9 2.5 27.5 4.2 27.5 6.5V9.5C27.5 12.2 25.4 14.2 22.8 14.2" fill="none" stroke="#1E3A8A" stroke-width="2.1" stroke-linecap="round"/>
    <circle cx="19.5" cy="7.2" r="1.2" fill="#1D4ED8"/>
    <circle cx="27.5" cy="7.2" r="1.2" fill="#1D4ED8"/>
    <path d="M22.8 14.2C20 14.2 18 16.3 18 19.2V22.8C18 25.5 15.8 27.3 13.3 27.3C10.9 27.3 9.2 25.6 9.2 23.3V21.5" fill="none" stroke="#1E3A8A" stroke-width="2.1" stroke-linecap="round"/>
    <circle cx="9.2" cy="19.2" r="2.7" fill="#3B82F6" stroke="#1E3A8A" stroke-width="1.6"/>
    <circle cx="9.2" cy="19.2" r="0.9" fill="#FFFFFF"/>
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
    const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(FALLBACK_BLUECROSS_SVG)}`;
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
}

function pdfToResult(doc: jsPDF, filename: string): GeneratedPdfResult {
  const blob = doc.output('blob');
  const dataUri = doc.output('datauristring');
  const commaIdx = dataUri.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUri.slice(commaIdx + 1) : '';
  return { blob, base64, filename };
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
  const nameLines = measurer.splitTextToSize(settings.pharmacyName || 'BlueCross POS', contentWidth);

  measurer.setFont('helvetica', 'normal');
  measurer.setFontSize(8);
  const branchAddr = [settings.branchName, settings.address].filter(Boolean).join(' · ');
  const branchLines = branchAddr ? measurer.splitTextToSize(branchAddr, contentWidth) : [];
  const licenseText = [
    settings.ppbLicense ? `PPB: ${settings.ppbLicense}` : '',
    settings.kraPin ? `PIN: ${settings.kraPin}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const licenseLines = licenseText ? measurer.splitTextToSize(licenseText, contentWidth) : [];

  const footerLines = measurer.splitTextToSize(
    settings.receiptFooter || 'Thank you for choosing BlueCross POS.',
    contentWidth
  );

  // Estimate required height accurately
  let estimatedH = 10; // top padding
  if (logoPng) estimatedH += 19;
  estimatedH += nameLines.length * 5.2;
  estimatedH += branchLines.length * 3.8;
  estimatedH += 4.2; // phone
  if (licenseLines.length > 0) estimatedH += licenseLines.length * 3.8;
  estimatedH += 6; // header dashed divider
  estimatedH += 16; // receipt meta block (receipt, cashier, patient, date, status)
  estimatedH += 5; // meta divider
  for (const item of sale.items) {
    measurer.setFont('helvetica', 'bold');
    measurer.setFontSize(8.5);
    const titleLines = measurer.splitTextToSize(item.name, contentWidth - 26);
    estimatedH += titleLines.length * 4 + 5.2;
  }
  estimatedH += 6; // items divider
  estimatedH += 24 + (sale.discountTotal > 0 ? 4.2 : 0); // totals block
  estimatedH += 7 + sale.payments.length * 4.5; // payments block
  estimatedH += 8 + footerLines.length * 4 + 8; // footer + bottom padding

  const pageHeight = Math.max(125, Math.ceil(estimatedH));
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
  doc.text(`Cashier: ${sale.cashierName}`, marginX, y);
  y += 3.8;
  if (sale.patientName) {
    doc.text(`Patient: ${sale.patientName}`, marginX, y);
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
  drawSummaryRow('VAT Exempt Supply', formatKES(sale.exemptTotal));
  drawSummaryRow(`Included VAT (${settings.defaultVatRate}%)`, formatKES(sale.vatTotal));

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
    doc.text(label, marginX, y);
    doc.text(formatKES(p.amount), pageWidth - marginX, y, { align: 'right' });
    y += 3.9;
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
  return pdfToResult(doc, `Receipt-${safeReceipt}.pdf`);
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
    doc.text(settings.pharmacyName || 'BlueCross POS', marginX + (logoPng ? 14 : 4), innerY + 3.5);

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
