import React, { useMemo, useState } from 'react';
import {
  ArrowUpDown,
  CheckCircle2,
  Download,
  Plus,
  RotateCcw,
  Search,
  Target,
  Trash2,
  TrendingDown,
} from 'lucide-react';
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ReportsSnapshot, SalesGrouping } from '../../lib/analyticsEngine';
import { formatKES, formatTimestamp, parseTimestamp } from '../../lib/clinical';
import { computeEtimsTaxSummary, getEtimsStatusBadgeInfo } from '../../lib/etims';
import { DailyClosure, Expense, Product, StaffRole } from '../../types/pharmacy';

interface SalesReportTabProps {
  snapshot: ReportsSnapshot;
  grouping: SalesGrouping;
  onChangeGrouping: (g: SalesGrouping) => void;
  onExportSalesCsv: () => void;
}

const PIE_COLORS = ['#1565C0', '#16A36A', '#21B6D7', '#F5A623'];

export const SalesReportTab: React.FC<SalesReportTabProps> = ({
  snapshot,
  grouping,
  onChangeGrouping,
  onExportSalesCsv,
}) => {
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'date_desc' | 'date_asc' | 'item_asc' | 'item_desc' | 'total_desc'>('date_desc');
  const [page, setPage] = useState(1);
  const pageSize = 15;

  const filteredReceipts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = !q
      ? [...snapshot.salesFiltered]
      : snapshot.salesFiltered.filter(
          (s) =>
            s.receiptNumber.toLowerCase().includes(q) ||
            s.cashierName.toLowerCase().includes(q) ||
            (s.patientName || '').toLowerCase().includes(q) ||
            (s.branchName || '').toLowerCase().includes(q) ||
            s.items.some((i) => i.name.toLowerCase().includes(q) || i.genericName.toLowerCase().includes(q))
        );

    list.sort((a, b) => {
      if (sortBy === 'date_desc' || sortBy === 'date_asc') {
        const am = parseTimestamp(a.createdAt)?.getTime() || 0;
        const bm = parseTimestamp(b.createdAt)?.getTime() || 0;
        return sortBy === 'date_desc' ? bm - am : am - bm;
      }
      if (sortBy === 'item_asc' || sortBy === 'item_desc') {
        const ai = (a.items[0]?.name || '').toLowerCase();
        const bi = (b.items[0]?.name || '').toLowerCase();
        return sortBy === 'item_asc' ? ai.localeCompare(bi) : bi.localeCompare(ai);
      }
      return (b.grandTotal || 0) - (a.grandTotal || 0);
    });

    return list;
  }, [snapshot.salesFiltered, search, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filteredReceipts.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const visibleReceipts = filteredReceipts.slice((safePage - 1) * pageSize, safePage * pageSize);

  const activePaymentSlices = snapshot.paymentBreakdown.filter((p) => p.collectedAmount > 0);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Time-series Sales Chart */}
        <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
                Sales Revenue &amp; Gross Profit Breakdown
              </h3>
              <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                Grouped by {grouping} buckets across {snapshot.completedSales.length} completed receipts
              </p>
            </div>
            <div className="inline-flex items-center gap-1 p-1 bg-[#F4F7FB] dark:bg-slate-800 rounded-xl border border-[#E5EAF0] dark:border-slate-700">
              {(['hourly', 'daily', 'weekly', 'monthly', 'annual'] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => onChangeGrouping(g)}
                  className={`px-2.5 py-1 text-[11px] font-semibold rounded-lg capitalize cursor-pointer whitespace-nowrap transition-colors ${
                    grouping === g
                      ? 'bg-[#1565C0] text-white'
                      : 'text-[#64748B] dark:text-slate-300 hover:text-[#102A43] dark:hover:text-white'
                  }`}
                >
                  {g}
                </button>
              ))}
            </div>
          </div>

          {snapshot.salesTimeSeries.length === 0 ? (
            <div className="h-72 flex items-center justify-center rounded-xl bg-[#F4F7FB] dark:bg-slate-950 text-xs text-[#64748B] dark:text-slate-400">
              No completed receipts match the current filters.
            </div>
          ) : (
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={snapshot.salesTimeSeries} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" opacity={0.6} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`}
                  />
                  <Tooltip
                    formatter={(value, name) => [
                      formatKES(Number(value ?? 0)),
                      name === 'revenue' ? 'Revenue' : name === 'cogs' ? 'Batch COGS' : 'Gross Profit',
                    ]}
                    contentStyle={{ borderRadius: '12px', borderColor: '#E5EAF0', fontSize: '12px' }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Bar dataKey="revenue" name="Revenue" fill="var(--brand-primary)" radius={[6, 6, 0, 0]} maxBarSize={36} />
                  <Line
                    type="monotone"
                    dataKey="grossProfit"
                    name="Gross Profit"
                    stroke="#16A36A"
                    strokeWidth={2.4}
                    dot={{ r: 3 }}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Payment Method Donut */}
        <div className="lg:col-span-4 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-3">
          <div>
            <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">Sales by Payment Method</h3>
            <p className="text-[11px] text-[#64748B] dark:text-slate-400">
              Confirmed non-refunded tender collection
            </p>
          </div>
          {activePaymentSlices.length === 0 ? (
            <div className="h-56 flex items-center justify-center rounded-xl bg-[#F4F7FB] dark:bg-slate-950 text-xs text-[#64748B] dark:text-slate-400">
              No payment data for this window.
            </div>
          ) : (
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={activePaymentSlices}
                    dataKey="collectedAmount"
                    nameKey="label"
                    cx="50%"
                    cy="50%"
                    innerRadius={48}
                    outerRadius={78}
                    paddingAngle={3}
                  >
                    {activePaymentSlices.map((entry, idx) => (
                      <Cell key={entry.method} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(value) => [formatKES(Number(value ?? 0)), 'Collected']}
                    contentStyle={{ borderRadius: '12px', borderColor: '#E5EAF0', fontSize: '12px' }}
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
          <div className="space-y-1.5 text-xs pt-1 border-t border-slate-100 dark:border-slate-800">
            {snapshot.paymentBreakdown.map((pm, idx) => (
              <div key={pm.method} className="flex items-center justify-between">
                <span className="inline-flex items-center gap-2 text-[#102A43] dark:text-slate-200 font-medium">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: PIE_COLORS[idx % PIE_COLORS.length] }}
                  />
                  {pm.label} ({pm.transactionCount})
                </span>
                <span className="font-mono-num tabular-nums font-bold text-[#102A43] dark:text-white">
                  {formatKES(pm.collectedAmount)}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Searchable Receipts Table */}
      <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
        <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
              Sales Receipts Ledger ({filteredReceipts.length})
            </h3>
            <p className="text-[11px] text-[#64748B] dark:text-slate-400">
              Detailed line costing, VAT split, discounts, and tender methods
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search receipt, item, cashier…"
                className="pl-8 pr-3 py-1.5 text-xs bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1565C0]"
              />
            </div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-xs">
              <ArrowUpDown className="w-3.5 h-3.5 text-[#1565C0]" />
              <select
                aria-label="Sort sales receipts"
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value as typeof sortBy);
                  setPage(1);
                }}
                className="bg-transparent text-xs font-semibold text-[#102A43] dark:text-slate-100 focus:outline-none cursor-pointer"
              >
                <option value="date_desc" className="dark:bg-slate-900">Date (Newest First)</option>
                <option value="date_asc" className="dark:bg-slate-900">Date (Oldest First)</option>
                <option value="item_asc" className="dark:bg-slate-900">Item Name (A → Z)</option>
                <option value="item_desc" className="dark:bg-slate-900">Item Name (Z → A)</option>
                <option value="total_desc" className="dark:bg-slate-900">Total (Highest)</option>
              </select>
            </div>
            <button
              type="button"
              onClick={onExportSalesCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-[#E5EAF0] dark:border-slate-700 text-[#102A43] dark:text-slate-100 text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-[#1565C0]" />
              Sales CSV
            </button>
          </div>
        </div>

        {visibleReceipts.length === 0 ? (
          <div className="p-10 text-center text-xs text-[#64748B] dark:text-slate-400">
            No sales receipts match your filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                  <th className="py-2.5 px-4">Receipt &amp; Time</th>
                  <th className="py-2.5 px-4">Attendant &amp; Branch</th>
                  <th className="py-2.5 px-4">Customer</th>
                  <th className="py-2.5 px-3 text-right">Units</th>
                  <th className="py-2.5 px-4 text-right">Discount</th>
                  <th className="py-2.5 px-4 text-right">Total (KSh)</th>
                  <th className="py-2.5 px-4 text-right">COGS</th>
                  <th className="py-2.5 px-4">Tender</th>
                  <th className="py-2.5 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800 text-xs">
                {visibleReceipts.map((sale) => {
                  const units = sale.items.reduce((s, i) => s + i.qty, 0);
                  const cogs = sale.items.reduce((s, i) => s + Number(i.costPrice || 0) * i.qty, 0);
                  return (
                    <tr key={sale.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-4">
                        <div className="font-mono-num font-bold text-[#102A43] dark:text-slate-100">
                          {sale.receiptNumber}
                        </div>
                        <div className="text-[11px] text-[#64748B] dark:text-slate-400">
                          {formatTimestamp(sale.createdAt)}
                        </div>
                        <div className="text-[10px] text-[#1565C0] dark:text-blue-400 font-medium truncate max-w-[200px]">
                          {sale.items.map((i) => `${i.name} x${i.qty}`).join(', ')}
                        </div>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-[#102A43] dark:text-slate-200">{sale.cashierName}</div>
                        <div className="text-[11px] text-[#64748B] dark:text-slate-400">
                          {sale.branchName || 'Main Branch'}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-[#102A43] dark:text-slate-200">
                        {sale.patientName || 'Walk-in'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num tabular-nums">{units}</td>
                      <td className="py-2.5 px-4 text-right font-mono-num tabular-nums text-[#64748B] dark:text-slate-400">
                        {formatKES(sale.discountTotal)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-num tabular-nums font-bold text-[#1565C0] dark:text-blue-400">
                        {formatKES(sale.grandTotal)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-num tabular-nums text-[#64748B] dark:text-slate-400">
                        {formatKES(cogs)}
                      </td>
                      <td className="py-2.5 px-4 text-[11px] text-[#102A43] dark:text-slate-300">
                        {sale.payments.map((p) => p.method.toUpperCase()).join(' + ')}
                      </td>
                      <td className="py-2.5 px-4 space-y-1">
                        <span
                          className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                            sale.status === 'refunded'
                              ? 'bg-red-50 dark:bg-red-950/60 text-[#E5484D]'
                              : sale.status === 'partially_returned'
                              ? 'bg-amber-50 dark:bg-amber-950/60 text-[#B45309] dark:text-amber-300'
                              : 'bg-emerald-50 dark:bg-emerald-950/60 text-[#16A36A] dark:text-emerald-400'
                          }`}
                        >
                          {sale.status.replace('_', ' ')}
                        </span>
                        <div className="text-[10px] text-[#64748B] dark:text-slate-400 font-semibold">
                          {getEtimsStatusBadgeInfo(sale.etims).label}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {totalPages > 1 && (
          <div className="px-5 py-3 border-t border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between text-xs text-[#64748B] dark:text-slate-400">
            <span>
              Page {safePage} of {totalPages}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1 rounded-lg border border-[#E5EAF0] dark:border-slate-700 disabled:opacity-40 cursor-pointer"
              >
                Prev
              </button>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-3 py-1 rounded-lg border border-[#E5EAF0] dark:border-slate-700 disabled:opacity-40 cursor-pointer"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

interface ProfitAndFinancialTabProps {
  snapshot: ReportsSnapshot;
  expensesInPeriod: Expense[];
  dailyClosures: DailyClosure[];
  staffRole: StaffRole;
  isOffline: boolean;
  dailyRevenueGoal: number;
  onInspectProduct?: (product: Product) => void;
  onAddExpense: () => void;
  onDeleteExpense: (exp: Expense) => void;
  onOpenEndOfDay: () => void;
  onExportProfitCsv: () => void;
  onExportExpensesCsv: () => void;
  onExportClosuresCsv: () => void;
}

export const ProfitAndFinancialTab: React.FC<ProfitAndFinancialTabProps> = ({
  snapshot,
  expensesInPeriod,
  dailyClosures,
  staffRole,
  isOffline,
  dailyRevenueGoal,
  onInspectProduct,
  onAddExpense,
  onDeleteExpense,
  onOpenEndOfDay,
  onExportProfitCsv,
  onExportExpensesCsv,
  onExportClosuresCsv,
}) => {
  const { financial, productPerformance } = snapshot;

  const plLines: Array<{ label: string; value: string; note: string; emphasize?: boolean; negative?: boolean }> = [
    {
      label: 'Gross Sales Revenue (Before Discounts)',
      value: formatKES(financial.grossRevenueBeforeDiscount),
      note: 'Gross invoiced amount on completed receipts',
    },
    {
      label: 'Less: Line Discounts & Loyalty Redeemed',
      value: `-${formatKES(financial.discounts)}`,
      note: 'Promotional + points discounts',
      negative: true,
    },
    {
      label: 'Net Sales Revenue (Collected)',
      value: formatKES(financial.netSalesRevenue),
      note: `${snapshot.completedSales.length} active receipts (${financial.refundedCount} refunded excluded)`,
      emphasize: true,
    },
    {
      label: 'Output VAT Included / Exempt Sales',
      value: `${formatKES(financial.vatCollected)} VAT · ${formatKES(financial.exemptTotal)} Exempt`,
      note: 'KRA eTIMS tax split',
    },
    {
      label: 'Less: Cost of Goods Sold (Batch COGS)',
      value: `-${formatKES(financial.cogs)}`,
      note: 'Actual FEFO batch cost basis',
      negative: true,
    },
    {
      label: 'Gross Profit',
      value: formatKES(financial.grossProfit),
      note: `${financial.grossMarginPct.toFixed(1)}% Gross Margin`,
      emphasize: true,
    },
    {
      label: `Less: Operating Expenses (${financial.expensesCount} entries)`,
      value: `-${formatKES(financial.expensesTotal)}`,
      note: financial.hasRecordedExpenses ? 'Recorded branch operating costs' : 'No expenses logged for range',
      negative: true,
    },
    {
      label: 'Net Operating Profit',
      value: formatKES(financial.netProfit),
      note: `${financial.netMarginPct.toFixed(1)}% Net Margin`,
      emphasize: true,
    },
  ];

  const avgDaily = snapshot.period.daysCount > 0 ? financial.netSalesRevenue / snapshot.period.daysCount : 0;
  const targetPct = dailyRevenueGoal > 0 ? Math.min(100, Math.round((avgDaily / dailyRevenueGoal) * 100)) : 0;

  const etimsMetrics = useMemo(() => {
    const items = snapshot.completedSales.flatMap((s) => s.items);
    const summary = computeEtimsTaxSummary(items);
    let fiscalizedCount = 0;
    let fiscalizedValue = 0;
    let pendingCount = 0;
    let pendingValue = 0;
    for (const s of snapshot.completedSales) {
      if (s.etims?.status === 'fiscalized') {
        fiscalizedCount += 1;
        fiscalizedValue += s.grandTotal;
      } else {
        pendingCount += 1;
        pendingValue += s.grandTotal;
      }
    }
    return {
      summary,
      fiscalizedCount,
      fiscalizedValue: Number(fiscalizedValue.toFixed(2)),
      pendingCount,
      pendingValue: Number(pendingValue.toFixed(2)),
    };
  }, [snapshot.completedSales]);

  return (
    <div className="space-y-6">
      {/* P&L Statement + Top Profitable Products */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
                Profit &amp; Loss Income Statement
              </h3>
              <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                {snapshot.period.label} · Strictly calculated from Firestore records
              </p>
            </div>
            <button
              type="button"
              onClick={onExportProfitCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-[#E5EAF0] dark:border-slate-700 text-xs font-semibold rounded-lg text-[#102A43] dark:text-slate-100 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-[#1565C0]" />
              P&amp;L CSV
            </button>
          </div>
          <div className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
            {plLines.map((row) => (
              <div
                key={row.label}
                className={`px-5 py-3 flex items-center justify-between gap-4 text-xs ${
                  row.emphasize ? 'bg-[#F4F7FB]/80 dark:bg-slate-950 font-bold' : ''
                }`}
              >
                <div className="min-w-0">
                  <div className="text-[#102A43] dark:text-slate-100">{row.label}</div>
                  <div className="text-[11px] font-normal text-[#64748B] dark:text-slate-400">{row.note}</div>
                </div>
                <div
                  className={`font-mono-num tabular-nums text-right shrink-0 ${
                    row.negative
                      ? 'text-[#B45309] dark:text-amber-400'
                      : row.emphasize
                      ? 'text-[#1565C0] dark:text-blue-400 text-sm'
                      : 'text-[#102A43] dark:text-slate-200'
                  }`}
                >
                  {row.value}
                </div>
              </div>
            ))}
          </div>

          <div className="px-5 py-4 border-t border-[#E5EAF0] dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-[#102A43] dark:text-slate-100">
                KRA eTIMS Tax &amp; Fiscalization Compliance
              </span>
              <span className="font-mono-num text-[11px] font-semibold text-[#1565C0] dark:text-blue-400">
                {etimsMetrics.fiscalizedCount} Fiscalized · {etimsMetrics.pendingCount} Pending
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800">
                <div className="text-[10px] text-[#64748B] dark:text-slate-400">Tax A (Exempt)</div>
                <div className="font-mono-num font-bold text-[#102A43] dark:text-slate-100">
                  {formatKES(etimsMetrics.summary.taxblAmtA)}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800">
                <div className="text-[10px] text-[#64748B] dark:text-slate-400">Tax B (16% VAT)</div>
                <div className="font-mono-num font-bold text-[#102A43] dark:text-slate-100">
                  {formatKES(etimsMetrics.summary.taxAmtB)}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800">
                <div className="text-[10px] text-[#64748B] dark:text-slate-400">Tax E (8% VAT)</div>
                <div className="font-mono-num font-bold text-[#102A43] dark:text-slate-100">
                  {formatKES(etimsMetrics.summary.taxAmtE)}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B] dark:text-slate-400">
              <span>Fiscalized Total: {formatKES(etimsMetrics.fiscalizedValue)}</span>
              <span>Unfiscalized / Pending Total: {formatKES(etimsMetrics.pendingValue)}</span>
            </div>
          </div>
        </div>

        {/* Product Profitability Ranking + Daily Target */}
        <div className="lg:col-span-6 space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Target className="w-4 h-4 text-[#1565C0] dark:text-blue-400" />
                <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
                  Daily Revenue Goal Benchmark
                </h3>
              </div>
              <span className="font-mono-num text-xs font-bold text-[#1565C0] dark:text-blue-400">
                {formatKES(avgDaily)} / day avg ({targetPct}%)
              </span>
            </div>
            <div className="w-full h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div className="h-full rounded-full bg-[#16A36A]" style={{ width: `${targetPct}%` }} />
            </div>
            <p className="text-[11px] text-[#64748B] dark:text-slate-400">
              Configured daily target: {formatKES(dailyRevenueGoal)} over {snapshot.period.daysCount} day(s)
            </p>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
            <div className="px-5 py-3.5 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
                Top Profit-Generating Products
              </h3>
              <span className="text-[11px] text-[#64748B] dark:text-slate-400">By Gross Profit (KSh)</span>
            </div>
            {productPerformance.highestProfit.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#64748B] dark:text-slate-400">
                No product profit data in selected range.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                      <th className="py-2 px-4">Product</th>
                      <th className="py-2 px-3 text-right">Units</th>
                      <th className="py-2 px-3 text-right">Margin %</th>
                      <th className="py-2 px-4 text-right">Gross Profit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                    {productPerformance.highestProfit.slice(0, 7).map((row) => (
                      <tr
                        key={row.product.id}
                        onClick={() => onInspectProduct?.(row.product)}
                        className="hover:bg-blue-50/50 dark:hover:bg-blue-950/30 cursor-pointer"
                      >
                        <td className="py-2.5 px-4 font-semibold text-[#102A43] dark:text-slate-100">
                          {row.product.brandName}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num">{row.unitsSold}</td>
                        <td className="py-2.5 px-3 text-right font-mono-num text-[#16A36A] dark:text-emerald-400 font-semibold">
                          {row.marginPct.toFixed(1)}%
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono-num font-bold text-[#1565C0] dark:text-blue-400">
                          {formatKES(row.grossProfit)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Operating Expenses Ledger & End-of-Day Closures */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs flex flex-col">
          <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
                Operating Expenses ({expensesInPeriod.length})
              </h3>
              <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                Deducted from Gross Profit to compute Net Profit
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onExportExpensesCsv}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 text-[11px] font-semibold rounded-lg text-[#102A43] dark:text-slate-200 cursor-pointer"
              >
                <Download className="w-3 h-3" /> CSV
              </button>
              <button
                type="button"
                disabled={isOffline}
                onClick={onAddExpense}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Expense
              </button>
            </div>
          </div>

          {expensesInPeriod.length === 0 ? (
            <div className="p-10 text-center text-xs text-[#64748B] dark:text-slate-400 flex-1 flex flex-col items-center justify-center gap-2">
              <TrendingDown className="w-6 h-6 text-slate-300 dark:text-slate-600" />
              <span>No expenses logged for the selected period &amp; branch.</span>
            </div>
          ) : (
            <div className="overflow-x-auto max-h-72 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                    <th className="py-2.5 px-4">Expense</th>
                    <th className="py-2.5 px-4">Date &amp; Method</th>
                    <th className="py-2.5 px-4 text-right">Amount</th>
                    {staffRole === 'admin' && <th className="py-2.5 px-3 text-right">Del</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                  {expensesInPeriod.map((exp) => (
                    <tr key={exp.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-4 font-medium text-[#102A43] dark:text-slate-100">
                        {exp.title}
                        <div className="text-[11px] text-[#64748B] dark:text-slate-400">
                          {exp.category} · {exp.recordedByName}
                          {exp.branchName ? ` · ${exp.branchName}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 font-mono-num text-[#64748B] dark:text-slate-300">
                        {exp.dateStr} · {exp.paymentMethod.toUpperCase()}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-num font-bold text-[#B45309] dark:text-amber-400">
                        {formatKES(exp.amount)}
                      </td>
                      {staffRole === 'admin' && (
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            disabled={isOffline}
                            onClick={() => onDeleteExpense(exp)}
                            className="p-1 text-slate-400 hover:text-[#E5484D] disabled:opacity-40 cursor-pointer"
                            title="Delete expense"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* End-of-Day Closures Audit Table */}
        <div className="lg:col-span-6 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs flex flex-col">
          <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
                End-of-Day Closures ({dailyClosures.length})
              </h3>
              <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                Signed financial snapshots &amp; daily counter resets
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onExportClosuresCsv}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 text-[11px] font-semibold rounded-lg text-[#102A43] dark:text-slate-200 cursor-pointer"
              >
                <Download className="w-3 h-3" /> CSV
              </button>
              {staffRole === 'admin' ? (
                <button
                  type="button"
                  disabled={isOffline}
                  onClick={onOpenEndOfDay}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#16A36A] hover:bg-[#128758] disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  End the Day
                </button>
              ) : (
                <span className="text-[11px] font-medium text-[#64748B] dark:text-slate-400">
                  Owner only
                </span>
              )}
            </div>
          </div>

          {dailyClosures.length === 0 ? (
            <div className="p-10 text-center text-xs text-[#64748B] dark:text-slate-400 flex-1 flex flex-col items-center justify-center gap-2">
              <CheckCircle2 className="w-6 h-6 text-slate-300 dark:text-slate-600" />
              <span>No days closed yet. Click &ldquo;End the Day&rdquo; at closing time.</span>
            </div>
          ) : (
            <div className="overflow-x-auto max-h-72 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                    <th className="py-2.5 px-4">Date &amp; Staff</th>
                    <th className="py-2.5 px-3 text-right">Revenue</th>
                    <th className="py-2.5 px-3 text-right">Expenses</th>
                    <th className="py-2.5 px-4 text-right">Net Profit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                  {dailyClosures.slice(0, 20).map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-4">
                        <div className="font-mono-num font-semibold text-[#102A43] dark:text-slate-100">
                          {c.closedDate}
                        </div>
                        <div className="text-[11px] text-[#64748B] dark:text-slate-400">
                          {c.closedByName} · {c.salesCount} sales
                          {c.branchName ? ` · ${c.branchName}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num text-[#1565C0] dark:text-blue-400">
                        {formatKES(c.revenue)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num text-[#B45309] dark:text-amber-400">
                        {formatKES(c.expensesTotal)}
                      </td>
                      <td
                        className={`py-2.5 px-4 text-right font-mono-num font-bold ${
                          c.netProfit >= 0 ? 'text-[#16A36A] dark:text-emerald-400' : 'text-[#E5484D]'
                        }`}
                      >
                        {formatKES(c.netProfit)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
