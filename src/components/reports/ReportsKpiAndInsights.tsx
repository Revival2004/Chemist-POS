import React from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Coins,
  CreditCard,
  Layers,
  Minus,
  Package,
  Percent,
  Receipt,
  Sparkles,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { PeriodKpiMetric, ReportsSnapshot } from '../../lib/analyticsEngine';
import { formatKES } from '../../lib/clinical';
import { PlanUpgradeGate } from '../PlanUpgradeGate';

export type ReportSubTab =
  | 'overview'
  | 'ai_advisor'
  | 'sales'
  | 'profit'
  | 'products'
  | 'inventory'
  | 'purchases'
  | 'customers'
  | 'staff'
  | 'payments'
  | 'branches'
  | 'sheets';

interface ReportsKpiGridProps {
  snapshot: ReportsSnapshot;
}

function renderDeltaBadge(metric: PeriodKpiMetric, invertPositive = false) {
  if (metric.pctChange === null) {
    return (
      <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[#64748B] dark:text-slate-400 font-mono-num">
        <Minus className="w-3 h-3" /> No prior baseline
      </span>
    );
  }
  const isUp = metric.pctChange > 0.2;
  const isDown = metric.pctChange < -0.2;
  const good = invertPositive ? isDown : isUp;
  const bad = invertPositive ? isUp : isDown;

  const colorClass = good
    ? 'text-[#16A36A] dark:text-emerald-400'
    : bad
    ? 'text-[#E5484D] dark:text-red-400'
    : 'text-[#64748B] dark:text-slate-400';

  const Icon = isUp ? ArrowUpRight : isDown ? ArrowDownRight : Minus;
  const sign = metric.pctChange > 0 ? '+' : '';

  return (
    <span className={`inline-flex items-center gap-0.5 text-[11px] font-semibold font-mono-num tabular-nums ${colorClass}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" />
      {sign}
      {metric.pctChange.toFixed(1)}%
    </span>
  );
}

export const ReportsKpiGrid: React.FC<ReportsKpiGridProps> = ({ snapshot }) => {
  const { kpis, period, financial } = snapshot;

  const cards: Array<{
    id: string;
    label: string;
    value: string;
    prevValue: string;
    metric: PeriodKpiMetric;
    icon: React.ComponentType<{ className?: string }>;
    iconBg: string;
    iconText: string;
    invert?: boolean;
    subNote?: string;
  }> = [
    {
      id: 'revenue',
      label: 'Total Revenue',
      value: formatKES(kpis.totalRevenue.current),
      prevValue: formatKES(kpis.totalRevenue.previous),
      metric: kpis.totalRevenue,
      icon: Wallet,
      iconBg: 'bg-blue-50 dark:bg-blue-950/60',
      iconText: 'text-[#1565C0] dark:text-blue-400',
    },
    {
      id: 'gross_profit',
      label: 'Gross Profit',
      value: formatKES(kpis.grossProfit.current),
      prevValue: formatKES(kpis.grossProfit.previous),
      metric: kpis.grossProfit,
      icon: TrendingUp,
      iconBg: 'bg-emerald-50 dark:bg-emerald-950/60',
      iconText: 'text-[#16A36A] dark:text-emerald-400',
      subNote: `${financial.grossMarginPct.toFixed(1)}% margin`,
    },
    {
      id: 'net_profit',
      label: 'Net Profit',
      value: formatKES(kpis.netProfit.current),
      prevValue: formatKES(kpis.netProfit.previous),
      metric: kpis.netProfit,
      icon: Coins,
      iconBg: 'bg-cyan-50 dark:bg-cyan-950/60',
      iconText: 'text-[#0E7490] dark:text-cyan-400',
      subNote: financial.hasRecordedExpenses
        ? `After ${formatKES(financial.expensesTotal)} expenses`
        : 'No expenses logged in period',
    },
    {
      id: 'transactions',
      label: 'Total Transactions',
      value: kpis.totalTransactions.current.toLocaleString('en-KE'),
      prevValue: kpis.totalTransactions.previous.toLocaleString('en-KE'),
      metric: kpis.totalTransactions,
      icon: Receipt,
      iconBg: 'bg-slate-100 dark:bg-slate-800',
      iconText: 'text-[#102A43] dark:text-slate-200',
      subNote:
        financial.refundedCount > 0 ? `${financial.refundedCount} refunded excluded` : 'Completed receipts',
    },
    {
      id: 'units_sold',
      label: 'Total Products Sold',
      value: kpis.totalProductsSold.current.toLocaleString('en-KE'),
      prevValue: kpis.totalProductsSold.previous.toLocaleString('en-KE'),
      metric: kpis.totalProductsSold,
      icon: Package,
      iconBg: 'bg-indigo-50 dark:bg-indigo-950/60',
      iconText: 'text-indigo-700 dark:text-indigo-400',
      subNote: 'Units sold',
    },
    {
      id: 'atv',
      label: 'Avg Transaction Value',
      value: formatKES(kpis.avgTransactionValue.current),
      prevValue: formatKES(kpis.avgTransactionValue.previous),
      metric: kpis.avgTransactionValue,
      icon: BarChart3,
      iconBg: 'bg-blue-50 dark:bg-blue-950/60',
      iconText: 'text-[#1565C0] dark:text-blue-400',
      subNote: 'Per completed basket',
    },
    {
      id: 'cogs',
      label: 'Cost of Goods Sold',
      value: formatKES(kpis.cogs.current),
      prevValue: formatKES(kpis.cogs.previous),
      metric: kpis.cogs,
      icon: Layers,
      iconBg: 'bg-amber-50 dark:bg-amber-950/60',
      iconText: 'text-[#B45309] dark:text-amber-400',
      invert: true,
      subNote: 'FEFO batch cost basis',
    },
    {
      id: 'discounts',
      label: 'Total Discounts',
      value: formatKES(kpis.totalDiscounts.current),
      prevValue: formatKES(kpis.totalDiscounts.previous),
      metric: kpis.totalDiscounts,
      icon: Percent,
      iconBg: 'bg-rose-50 dark:bg-rose-950/60',
      iconText: 'text-[#E5484D] dark:text-red-400',
      invert: true,
      subNote: 'Promos & loyalty redeemed',
    },
  ];

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {cards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.id}
              className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 shadow-xs flex flex-col justify-between gap-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400 truncate">
                    {card.label}
                  </div>
                  <div className="font-mono-num tabular-nums text-xl sm:text-2xl font-extrabold text-[#102A43] dark:text-white mt-1 truncate">
                    {card.value}
                  </div>
                </div>
                <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${card.iconBg}`}>
                  <Icon className={`w-4 h-4 ${card.iconText}`} />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800/80 text-[11px]">
                <div className="flex items-center gap-1.5 min-w-0">
                  {renderDeltaBadge(card.metric, card.invert)}
                  <span className="text-[#64748B] dark:text-slate-400 truncate">
                    vs {card.prevValue} ({period.prevLabel})
                  </span>
                </div>
              </div>
              {card.subNote && (
                <div className="text-[11px] text-[#64748B] dark:text-slate-400 -mt-1 truncate">
                  {card.subNote}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {(financial.missingCostLineCount > 0 || !financial.hasRecordedExpenses) && (
        <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/70 rounded-xl text-xs text-amber-900 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 text-[#F5A623] shrink-0" />
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {financial.missingCostLineCount > 0 && (
              <span>
                <strong className="font-semibold">{financial.missingCostLineCount}</strong> sold line item(s) had zero
                recorded batch cost — COGS &amp; Gross Profit reflect stored batch costs only.
              </span>
            )}
            {!financial.hasRecordedExpenses && (
              <span>
                No operating expenses are logged for this period; Net Profit currently equals Gross Profit.
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

interface OverviewTabProps {
  snapshot: ReportsSnapshot;
  dailyRevenueGoal: number;
  canViewBranches: boolean;
  canViewSmartInsights?: boolean;
  canUseAiAdvisor?: boolean;
  onOpenBilling?: () => void;
  onOpenAiAdvisor?: () => void;
  onSelectReportTab: (tab: ReportSubTab) => void;
}

export const OverviewAndInsightsTab: React.FC<OverviewTabProps> = ({
  snapshot,
  dailyRevenueGoal,
  canViewBranches,
  canViewSmartInsights = true,
  canUseAiAdvisor = true,
  onOpenBilling,
  onOpenAiAdvisor,
  onSelectReportTab,
}) => {
  const { salesTimeSeries, paymentBreakdown, insights, financial, inventoryReport, restockSuggestions } = snapshot;

  const avgDailyRevenue =
    snapshot.period.daysCount > 0 ? financial.netSalesRevenue / snapshot.period.daysCount : financial.netSalesRevenue;
  const goalPct = dailyRevenueGoal > 0 ? Math.min(100, Math.round((avgDailyRevenue / dailyRevenueGoal) * 100)) : 0;

  return (
    <div className="space-y-6">
      {/* BlueCross Business Insights (Professional Plan) */}
      {!canViewSmartInsights && onOpenBilling ? (
        <PlanUpgradeGate
          mode="upgrade"
          featureKey="smart_insights"
          compact
          onOpenBilling={onOpenBilling}
        />
      ) : (
      <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-blue-50 dark:bg-blue-950/70 flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-[#1565C0] dark:text-blue-400" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
                Insight Business Insights
              </h3>
              <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                Automated observations derived from live transactions, batches, and payment records
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2.5">
            <span className="text-[11px] font-medium text-[#64748B] dark:text-slate-400">
              {insights.length} observation{insights.length === 1 ? '' : 's'}
            </span>
            {onOpenAiAdvisor && (
              <button
                type="button"
                onClick={onOpenAiAdvisor}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Open AI Advisor{!canUseAiAdvisor ? ' · Pro' : ''}
              </button>
            )}
          </div>
        </div>

        {insights.length === 0 ? (
          <div className="p-6 text-center rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800 text-xs text-[#64748B] dark:text-slate-400">
            No completed transactions or risk alerts recorded for the selected period and filters.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {insights.map((ins) => {
              const badgeCls =
                ins.severity === 'critical'
                  ? 'bg-red-50 dark:bg-red-950/60 text-[#E5484D] dark:text-red-400 border-red-200 dark:border-red-900/60'
                  : ins.severity === 'warning'
                  ? 'bg-amber-50 dark:bg-amber-950/60 text-[#B45309] dark:text-amber-300 border-amber-200 dark:border-amber-900/60'
                  : ins.severity === 'positive'
                  ? 'bg-emerald-50 dark:bg-emerald-950/60 text-[#16A36A] dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/60'
                  : 'bg-blue-50 dark:bg-blue-950/60 text-[#1565C0] dark:text-blue-300 border-blue-200 dark:border-blue-900/60';

              return (
                <div
                  key={ins.id}
                  className="p-4 rounded-xl bg-[#F4F7FB]/80 dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800 flex flex-col justify-between gap-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded border ${badgeCls}`}>
                      {ins.isForecast ? 'Forecast / Estimate' : ins.category}
                    </span>
                  </div>
                  <div className="text-xs font-bold text-[#102A43] dark:text-slate-100 leading-snug">
                    {ins.title}
                  </div>
                  <p className="text-[11px] text-[#64748B] dark:text-slate-400 leading-relaxed">
                    {ins.detail}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>
      )}

      {/* Main Overview Charts: Revenue vs Gross Profit + Settlement Mix & Health */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
                Revenue &amp; Gross Profit Trend
              </h3>
              <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                {snapshot.period.label} · All amounts in Kenyan Shillings (KSh)
              </p>
            </div>
            <button
              type="button"
              onClick={() => onSelectReportTab('sales')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#1565C0] dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
            >
              Open Sales Breakdown <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {salesTimeSeries.length === 0 ? (
            <div className="h-64 flex items-center justify-center rounded-xl bg-[#F4F7FB] dark:bg-slate-950 text-xs text-[#64748B] dark:text-slate-400">
              No completed sales data points in this date window.
            </div>
          ) : (
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={salesTimeSeries} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="bcRevGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="var(--brand-primary)" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="var(--brand-primary)" stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="bcProfGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#16A36A" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#16A36A" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" opacity={0.6} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`}
                  />
                  <Tooltip
                    formatter={(value, name) => [
                      formatKES(Number(value ?? 0)),
                      name === 'revenue' ? 'Revenue' : 'Gross Profit',
                    ]}
                    contentStyle={{
                      borderRadius: '12px',
                      borderColor: '#E5EAF0',
                      fontSize: '12px',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="revenue"
                    name="revenue"
                    stroke="var(--brand-primary)"
                    strokeWidth={2.2}
                    fill="url(#bcRevGrad)"
                  />
                  <Area
                    type="monotone"
                    dataKey="grossProfit"
                    name="grossProfit"
                    stroke="#16A36A"
                    strokeWidth={2.2}
                    fill="url(#bcProfGrad)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Tender Mix + Target + Operational Health */}
        <div className="lg:col-span-4 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 shadow-xs flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100 flex items-center gap-2">
                <CreditCard className="w-4 h-4 text-[#1565C0] dark:text-blue-400" />
                Tender Mix
              </h3>
              <button
                type="button"
                onClick={() => onSelectReportTab('payments')}
                className="text-xs font-semibold text-[#1565C0] dark:text-blue-400 hover:underline cursor-pointer"
              >
                Reconcile →
              </button>
            </div>

            <div className="space-y-3 pt-1">
              {paymentBreakdown.map((pm) => {
                const barColor =
                  pm.method === 'mpesa'
                    ? 'bg-[#16A36A]'
                    : pm.method === 'cash'
                    ? 'bg-[#1565C0]'
                    : pm.method === 'card'
                    ? 'bg-[#21B6D7]'
                    : 'bg-[#F5A623]';
                return (
                  <div key={pm.method} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#102A43] dark:text-slate-200">
                        {pm.label}{' '}
                        <span className="text-[11px] font-normal text-[#64748B] dark:text-slate-400">
                          ({pm.transactionCount})
                        </span>
                      </span>
                      <span className="font-mono-num tabular-nums font-bold text-[#102A43] dark:text-slate-100">
                        {formatKES(pm.collectedAmount)}{' '}
                        <span className="text-[11px] font-medium text-[#64748B] dark:text-slate-400">
                          {pm.sharePct}%
                        </span>
                      </span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${barColor}`}
                        style={{ width: `${Math.max(pm.collectedAmount > 0 ? 3 : 0, pm.sharePct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-3">
            <div>
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="font-semibold text-[#64748B] dark:text-slate-400">
                  Daily Avg vs Target ({formatKES(dailyRevenueGoal)})
                </span>
                <span className="font-mono-num font-bold text-[#1565C0] dark:text-blue-400">{goalPct}%</span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#1565C0]"
                  style={{ width: `${goalPct}%` }}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <button
                type="button"
                onClick={() => onSelectReportTab('inventory')}
                className="p-2.5 rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800 text-left hover:border-blue-300 cursor-pointer"
              >
                <div className="text-[11px] text-[#64748B] dark:text-slate-400">Restock Alerts</div>
                <div className="font-mono-num font-bold text-[#102A43] dark:text-white mt-0.5">
                  {restockSuggestions.length} SKUs
                </div>
              </button>
              <button
                type="button"
                onClick={() => onSelectReportTab(canViewBranches ? 'branches' : 'products')}
                className="p-2.5 rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800 text-left hover:border-blue-300 cursor-pointer"
              >
                <div className="text-[11px] text-[#64748B] dark:text-slate-400">Expiring ≤ 30d</div>
                <div className="font-mono-num font-bold text-[#E5484D] mt-0.5">
                  {inventoryReport.expiring30.length} batches
                </div>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
