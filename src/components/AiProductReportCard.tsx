import React, { useState } from 'react';
import { Download, Printer } from 'lucide-react';
import {
  exportProductReportCsv,
  printProductReport,
  type AiStructuredProductReport,
} from '../lib/aiActions';
import { formatKES } from '../lib/clinical';

interface AiProductReportCardProps {
  report: AiStructuredProductReport;
  storeName: string;
}

export const AiProductReportCard: React.FC<AiProductReportCardProps> = ({
  report,
  storeName,
}) => {
  const [tab, setTab] = useState<'activity' | 'batches'>('activity');

  const typeBadgeCls = (type: string) => {
    switch (type) {
      case 'Sale':
        return 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800';
      case 'Refund':
        return 'bg-red-50 text-red-700 dark:bg-red-950/60 dark:text-red-300 border-red-200 dark:border-red-800';
      case 'Batch In':
        return 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300 border-blue-200 dark:border-blue-800';
      case 'Adjustment':
        return 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300 border-amber-200 dark:border-amber-800';
      case 'Purchase Order':
        return 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800';
      default:
        return 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-700';
    }
  };

  return (
    <div className="mt-2.5 rounded-xl bg-white dark:bg-slate-900 border border-[#CBD5E1] dark:border-slate-700 overflow-hidden text-[#102A43] dark:text-slate-100">
      {/* Header */}
      <div className="px-3 py-2.5 bg-[#F4F7FB] dark:bg-slate-950 border-b border-[#E5EAF0] dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-extrabold truncate">
            {report.name} {report.sku ? <span className="font-mono-num text-[10px] font-semibold text-[#64748B]">· {report.sku}</span> : null}
          </div>
          <div className="text-[10px] text-[#64748B] dark:text-slate-400">
            Generated {report.generatedAtDisplay}
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => exportProductReportCsv(report)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white dark:bg-slate-800 border border-[#CBD5E1] dark:border-slate-700 hover:bg-blue-50 text-[10px] font-semibold text-[#102A43] dark:text-slate-200 cursor-pointer"
          >
            <Download className="w-3 h-3" /> CSV
          </button>
          <button
            type="button"
            onClick={() => printProductReport(report, storeName)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1565C0] hover:bg-[#104E96] text-[10px] font-semibold text-white cursor-pointer"
          >
            <Printer className="w-3 h-3" /> Print
          </button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-[#E5EAF0] dark:bg-slate-800 text-[10px]">
        <div className="bg-white dark:bg-slate-900 p-2">
          <div className="text-[#64748B] dark:text-slate-400">Sellable Stock</div>
          <div className="font-mono-num font-bold text-xs mt-0.5">
            {report.sellableStock} {report.unitOfMeasure}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 p-2">
          <div className="text-[#64748B] dark:text-slate-400">Price / Cost</div>
          <div className="font-mono-num font-bold text-xs mt-0.5">
            {formatKES(report.sellingPriceKes)}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 p-2">
          <div className="text-[#64748B] dark:text-slate-400">Sold / Revenue</div>
          <div className="font-mono-num font-bold text-xs mt-0.5">
            {report.totalUnitsSold} · {formatKES(report.totalRevenueKes)}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 p-2">
          <div className="text-[#64748B] dark:text-slate-400">Profit / Margin</div>
          <div className="font-mono-num font-bold text-xs mt-0.5 text-[#16A36A] dark:text-emerald-400">
            {formatKES(report.totalGrossProfitKes)} ({report.unitMarginPct}%)
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="px-3 pt-2 flex items-center gap-1.5 border-b border-[#E5EAF0] dark:border-slate-800 bg-white dark:bg-slate-900">
        <button
          type="button"
          onClick={() => setTab('activity')}
          className={`px-2.5 py-1.5 text-[10px] font-bold border-b-2 transition-colors cursor-pointer ${
            tab === 'activity'
              ? 'border-[#1565C0] text-[#1565C0] dark:text-blue-400'
              : 'border-transparent text-[#64748B] hover:text-[#102A43]'
          }`}
        >
          Activity Timeline ({report.activity.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('batches')}
          className={`px-2.5 py-1.5 text-[10px] font-bold border-b-2 transition-colors cursor-pointer ${
            tab === 'batches'
              ? 'border-[#1565C0] text-[#1565C0] dark:text-blue-400'
              : 'border-transparent text-[#64748B] hover:text-[#102A43]'
          }`}
        >
          Batches &amp; Expiry ({report.batches.length})
        </button>
      </div>

      {/* Scrollable Table */}
      <div className="max-h-64 overflow-auto">
        {tab === 'activity' ? (
          <table className="w-full text-[10px] border-collapse min-w-[540px]">
            <thead className="sticky top-0 bg-[#F4F7FB] dark:bg-slate-950 text-[#475569] dark:text-slate-300 uppercase tracking-wide">
              <tr>
                <th className="text-left px-2.5 py-1.5 border-b border-[#E5EAF0] dark:border-slate-800">Date &amp; Time</th>
                <th className="text-left px-2 py-1.5 border-b border-[#E5EAF0] dark:border-slate-800">Type</th>
                <th className="text-left px-2 py-1.5 border-b border-[#E5EAF0] dark:border-slate-800">Ref</th>
                <th className="text-right px-2 py-1.5 border-b border-[#E5EAF0] dark:border-slate-800">Qty</th>
                <th className="text-right px-2 py-1.5 border-b border-[#E5EAF0] dark:border-slate-800">Total</th>
                <th className="text-left px-2 py-1.5 border-b border-[#E5EAF0] dark:border-slate-800">Party</th>
                <th className="text-left px-2 py-1.5 border-b border-[#E5EAF0] dark:border-slate-800">Status / Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
              {report.activity.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-3 py-4 text-center text-[#64748B]">
                    No recorded activity yet for this product.
                  </td>
                </tr>
              ) : (
                report.activity.map((row, i) => (
                  <tr key={i} className="hover:bg-blue-50/40 dark:hover:bg-slate-800/40">
                    <td className="px-2.5 py-1.5 font-mono-num whitespace-nowrap text-[#334155] dark:text-slate-300">
                      {row.timestampDisplay}
                    </td>
                    <td className="px-2 py-1.5 whitespace-nowrap">
                      <span className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${typeBadgeCls(row.type)}`}>
                        {row.type}
                      </span>
                    </td>
                    <td className="px-2 py-1.5 font-mono-num whitespace-nowrap">{row.reference}</td>
                    <td className={`px-2 py-1.5 text-right font-mono-num font-bold whitespace-nowrap ${
                      row.qtyLabel.startsWith('+') ? 'text-[#16A36A] dark:text-emerald-400' : row.qtyLabel.startsWith('-') ? 'text-[#E5484D] dark:text-red-400' : ''
                    }`}>
                      {row.qtyLabel}
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono-num whitespace-nowrap">
                      {row.totalAmountKes != null ? formatKES(row.totalAmountKes) : '—'}
                    </td>
                    <td className="px-2 py-1.5 max-w-[110px] truncate" title={row.party}>
                      {row.party}
                    </td>
                    <td className="px-2 py-1.5 text-[#64748B] dark:text-slate-400">
                      <div>{row.status}</div>
                      {row.notes && <div className="text-[9px] opacity-80">{row.notes}</div>}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        ) : (
          <table className="w-full text-[10px] border-collapse min-w-[460px]">
            <thead className="sticky top-0 bg-[#F4F7FB] dark:bg-slate-950 text-[#475569] dark:text-slate-300 uppercase tracking-wide">
              <tr>
                <th className="text-left px-2.5 py-1.5 border-b border-[#E5EAF0] dark:border-slate-800">Batch #</th>
                <th className="text-left px-2 py-1.5 border-b border-[#E5EAF0] dark:border-slate-800">Branch</th>
                <th className="text-left px-2 py-1.5 border-b border-[#E5EAF0] dark:border-slate-800">Expiry</th>
                <th className="text-right px-2 py-1.5 border-b border-[#E5EAF0] dark:border-slate-800">Rem / Rec</th>
                <th className="text-right px-2 py-1.5 border-b border-[#E5EAF0] dark:border-slate-800">Cost</th>
                <th className="text-right px-2 py-1.5 border-b border-[#E5EAF0] dark:border-slate-800">Sell</th>
                <th className="text-left px-2 py-1.5 border-b border-[#E5EAF0] dark:border-slate-800">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
              {report.batches.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-3 py-4 text-center text-[#64748B]">
                    No batches recorded yet.
                  </td>
                </tr>
              ) : (
                report.batches.map((b, i) => (
                  <tr key={i} className="hover:bg-blue-50/40 dark:hover:bg-slate-800/40">
                    <td className="px-2.5 py-1.5 font-mono-num font-semibold whitespace-nowrap">{b.batchNumber}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{b.branchName}</td>
                    <td className="px-2 py-1.5 font-mono-num whitespace-nowrap">
                      {b.expiryDate}{' '}
                      <span className={b.daysLeft <= 30 ? 'text-[#E5484D] font-bold' : 'text-[#64748B]'}>
                        ({b.daysLeft}d)
                      </span>
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono-num whitespace-nowrap">
                      {b.qtyRemaining}/{b.qtyReceived}
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono-num whitespace-nowrap">
                      {formatKES(b.costPriceKes)}
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono-num whitespace-nowrap">
                      {formatKES(b.sellingPriceKes)}
                    </td>
                    <td className="px-2 py-1.5 whitespace-nowrap capitalize">{b.status}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
