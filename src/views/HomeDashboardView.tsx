import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Calendar,
  CheckCircle2,
  Clock,
  Layers,
  Package,
  PackagePlus,
  PackageX,
  PlusCircle,
  Receipt,
  ShoppingCart,
  Sparkles,
  TrendingUp,
  Truck,
  UserPlus,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AnimatedCounter } from '../components/AnimatedCounter';
import { ProductImage } from '../components/ProductMedia';
import {
  daysUntilExpiry,
  formatKES,
  formatTimestamp,
  getBusinessDayKey,
  getExpiryTier,
  getFefoBatches,
  getPreviousBusinessDayKey,
  getTimeBasedGreeting,
  matchesBranchFilter,
  normalizeBusinessDayEndTime,
  parseTimestamp,
  toLocalDateKey,
} from '../lib/clinical';
import { useSessionState } from '../lib/sessionProgress';
import { resolveIndustryDefinition } from '../lib/industryRegistry';
import {
  InventoryBatch,
  Patient,
  Prescription,
  Product,
  Sale,
  Shift,
  StaffMember,
  StoreSettings,
} from '../types/pharmacy';

export type TopSellingPeriod = 'today' | 'week' | 'month';

export type DashboardQuickRoute =
  | { view: 'pos' }
  | { view: 'inventory'; tab?: 'all' | 'low_stock' | 'expiring' | 'expired'; openAddProduct?: boolean }
  | { view: 'patients'; openAddPatient?: boolean }
  | { view: 'suppliers' }
  | { view: 'shifts' }
  | { view: 'analytics' }
  | { view: 'prescriptions' };

interface HomeDashboardViewProps {
  staff: StaffMember;
  settings: StoreSettings;
  products: Product[];
  batches: InventoryBatch[];
  sales: Sale[];
  patients: Patient[];
  prescriptions: Prescription[];
  activeShift: Shift | null;
  activeBranchId?: string;
  branches?: Array<{ id: string; name: string; code: string; active: boolean }>;
  onInspectProduct: (product: Product) => void;
  onQuickAddToPos: (product: Product) => void;
  onPrintSale: (sale: Sale) => void;
  onRoute: (route: DashboardQuickRoute) => void;
  onOpenAiGuide?: () => void;
}

function getStartOfPeriod(period: TopSellingPeriod, now: Date): Date {
  if (period === 'today') {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  }
  if (period === 'week') {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const day = d.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + diff);
    return d;
  }
  return new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
}

function formatPaymentSummary(sale: Sale): string {
  if (!sale.payments || sale.payments.length === 0) return 'Cash';
  const labels = Array.from(
    new Set(
      sale.payments.map((p) => {
        if (p.method === 'mpesa') return 'M-Pesa';
        if (p.method === 'card') return 'Card';
        if (p.method === 'insurance') return 'Insurance';
        if (p.method === 'credit') return 'Credit';
        return 'Cash';
      })
    )
  );
  return labels.join(' + ');
}

export const HomeDashboardView: React.FC<HomeDashboardViewProps> = ({
  staff,
  settings,
  products,
  batches,
  sales,
  patients,
  prescriptions,
  activeShift,
  activeBranchId = 'all',
  branches = [],
  onInspectProduct,
  onQuickAddToPos,
  onPrintSale,
  onRoute,
  onOpenAiGuide,
}) => {
  const [period, setPeriod] = useSessionState<TopSellingPeriod>('home_top_selling_period', 'week');

  const activeIndustry = useMemo(
    () => resolveIndustryDefinition(settings.industryId),
    [settings.industryId]
  );
  const isPharmacy = activeIndustry.id === 'pharmacy';
  const isPharmacistOrAdmin = staff.role === 'admin' || staff.role === 'pharmacist';
  const activeBranchLabel =
    activeBranchId === 'all'
      ? 'All Branches (Consolidated)'
      : branches.find((b) => b.id === activeBranchId)?.name || settings.branchName || 'Main Branch';

  const [clockTick, setClockTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setClockTick((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const businessDayEndTime = normalizeBusinessDayEndTime(settings.businessDayEndTime);
  const now = new Date();
  const todayFormatted = now.toLocaleDateString('en-KE', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const analytics = useMemo(() => {
    const branchSales = sales.filter((s) => matchesBranchFilter(s.branchId, activeBranchId));
    const branchBatches = batches.filter((b) => matchesBranchFilter(b.branchId, activeBranchId));
    const activeSales = branchSales.filter((s) => s.status !== 'refunded');
    const todayDate = new Date();
    const todayKey = getBusinessDayKey(todayDate, businessDayEndTime);
    const yesterdayKey = getPreviousBusinessDayKey(todayDate, businessDayEndTime);

    let todayRevenue = 0;
    let todayCogs = 0;
    let todayReceipts = 0;
    let yesterdayRevenue = 0;

    // 7-day rolling revenue & receipt counts for sparkline + chart
    const sevenDays: Array<{ key: string; label: string; revenue: number; receipts: number }> = [];
    const dayIndexMap = new Map<string, number>();
    for (let offset = 6; offset >= 0; offset--) {
      const d = new Date(todayDate);
      d.setDate(todayDate.getDate() - offset);
      const key = toLocalDateKey(d);
      const label = d.toLocaleDateString('en-KE', { weekday: 'short', day: 'numeric' });
      dayIndexMap.set(key, sevenDays.length);
      sevenDays.push({ key, label, revenue: 0, receipts: 0 });
    }

    const batchCostMap = new Map<string, number>();
    for (const b of batches) {
      batchCostMap.set(b.id, Number(b.costPrice || 0));
    }

    for (const s of activeSales) {
      const dt = parseTimestamp(s.createdAt);
      if (!dt) continue;
      const key = getBusinessDayKey(dt, businessDayEndTime);
      if (key === todayKey) {
        todayRevenue += s.grandTotal;
        todayReceipts++;
        for (const item of s.items) {
          const unitCost =
            Number(item.costPrice || 0) > 0
              ? Number(item.costPrice)
              : Number(batchCostMap.get(item.batchId) || 0);
          todayCogs += unitCost * item.qty;
        }
      } else if (key === yesterdayKey) {
        yesterdayRevenue += s.grandTotal;
      }
      const idx = dayIndexMap.get(key);
      if (idx !== undefined) {
        sevenDays[idx].revenue = Number((sevenDays[idx].revenue + s.grandTotal).toFixed(2));
        sevenDays[idx].receipts++;
      }
    }
    const todayGrossProfit = Number((todayRevenue - todayCogs).toFixed(2));
    const todayGrossMarginPct =
      todayRevenue > 0 ? Number(((todayGrossProfit / todayRevenue) * 100).toFixed(1)) : 0;

    let pctChange: number | null = null;
    if (yesterdayRevenue > 0) {
      pctChange = Number((((todayRevenue - yesterdayRevenue) / yesterdayRevenue) * 100).toFixed(1));
    } else if (todayRevenue > 0) {
      pctChange = 100;
    }

    const activeProducts = products.filter((p) => p.active);
    const categoryCount = new Set(activeProducts.map((p) => p.category)).size;

    // Precompute sellable stock per product (strictly non-expired active batches)
    const sellableMap = new Map<string, number>();
    const lowStockItems: Array<{
      product: Product;
      sellable: number;
      suggestedReorder: number;
    }> = [];

    for (const p of activeProducts) {
      const fefo = getFefoBatches(p.id, branchBatches);
      const sellable = fefo.reduce((sum, b) => sum + b.qtyRemaining, 0);
      sellableMap.set(p.id, sellable);
      if (sellable <= p.reorderLevel) {
        lowStockItems.push({
          product: p,
          sellable,
          suggestedReorder: Math.max(p.reorderLevel, p.reorderLevel * 2 - sellable),
        });
      }
    }
    lowStockItems.sort((a, b) => a.sellable - b.sellable);

    // Expiring & Expired batches
    const productById = new Map<string, Product>();
    for (const p of products) productById.set(p.id, p);

    const expiringBatches: Array<{
      batch: InventoryBatch;
      product: Product;
      daysLeft: number;
      tier: 'expired' | 'critical' | 'warning';
    }> = [];
    let criticalOrExpiredCount = 0;

    for (const b of branchBatches) {
      if (b.qtyRemaining <= 0) continue;
      const tier = getExpiryTier(b.expiryDate, settings.expiryAlertDays);
      if (tier === 'healthy' && b.status !== 'expired') continue;
      const effectiveTier: 'expired' | 'critical' | 'warning' =
        b.status === 'expired' ? 'expired' : (tier as 'expired' | 'critical' | 'warning');
      const prod = productById.get(b.productId);
      if (!prod) continue;
      if (effectiveTier === 'expired' || effectiveTier === 'critical') {
        criticalOrExpiredCount++;
      }
      expiringBatches.push({
        batch: b,
        product: prod,
        daysLeft: daysUntilExpiry(b.expiryDate),
        tier: effectiveTier,
      });
    }
    expiringBatches.sort((a, b) => a.daysLeft - b.daysLeft);

    // Top 5 Selling Medicines for Selected Period (Today / This Week / This Month)
    const periodStart = getStartOfPeriod(period, todayDate);
    const salesInPeriod = activeSales.filter((s) => {
      const dt = parseTimestamp(s.createdAt);
      return dt ? dt.getTime() >= periodStart.getTime() : false;
    });

    const periodAgg = new Map<string, { units: number; revenue: number }>();
    for (const s of salesInPeriod) {
      for (const item of s.items) {
        const prev = periodAgg.get(item.productId) || { units: 0, revenue: 0 };
        prev.units += item.qty;
        prev.revenue += item.lineTotal;
        periodAgg.set(item.productId, prev);
      }
    }

    const top5Products = activeProducts
      .map((product) => {
        const agg = periodAgg.get(product.id) || { units: 0, revenue: 0 };
        const sellableStock = sellableMap.get(product.id) ?? 0;
        const fefo = getFefoBatches(product.id, branchBatches);
        const activePrice = fefo[0]?.sellingPrice || product.defaultSellingPrice;
        return {
          product,
          unitsSold: agg.units,
          revenueKes: Number(agg.revenue.toFixed(2)),
          sellableStock,
          activePrice,
        };
      })
      .sort(
        (a, b) =>
          b.unitsSold - a.unitsSold ||
          b.revenueKes - a.revenueKes ||
          b.sellableStock - a.sellableStock
      )
      .slice(0, 5);

    const hasSalesInPeriod = top5Products.some((item) => item.unitsSold > 0);
    const recentSales = branchSales.slice(0, 8);
    const pendingRxCount = prescriptions.filter((r) => r.status === 'pending').length;

    return {
      todayRevenue: Number(todayRevenue.toFixed(2)),
      todayGrossProfit,
      todayGrossMarginPct,
      todayReceipts,
      totalActiveReceipts: activeSales.length,
      pctChange,
      sevenDays,
      totalProducts: products.length,
      activeProductsCount: activeProducts.length,
      categoryCount,
      lowStockItems,
      expiringBatches,
      criticalOrExpiredCount,
      top5Products,
      hasSalesInPeriod,
      recentSales,
      pendingRxCount,
    };
  }, [sales, products, batches, prescriptions, settings.expiryAlertDays, period, activeBranchId, businessDayEndTime, clockTick]);

  const periodLabel = period === 'today' ? 'Today' : period === 'week' ? 'This Week' : 'This Month';

  const quickActions = [
    {
      label: 'New Sale',
      sub: 'Open POS register',
      icon: ShoppingCart,
      accent: 'bg-[#1565C0] text-white',
      onClick: () => onRoute({ view: 'pos' }),
    },
    {
      label: `Add ${activeIndustry.itemNoun}`,
      sub: `Register ${activeIndustry.itemNoun.toLowerCase()} SKU`,
      icon: PlusCircle,
      accent: 'bg-[#EFF6FF] dark:bg-blue-950/60 text-[#1565C0] dark:text-blue-300',
      onClick: () => onRoute({ view: 'inventory', tab: 'all', openAddProduct: true }),
    },
    {
      label: 'Receive Stock',
      sub: isPharmacistOrAdmin ? 'PO & stock intake' : 'View stock batches',
      icon: PackagePlus,
      accent: 'bg-[#ECFEFF] dark:bg-cyan-950/50 text-[#0E7490] dark:text-cyan-300',
      onClick: () => onRoute(isPharmacistOrAdmin ? { view: 'suppliers' } : { view: 'inventory', tab: 'all' }),
    },
    {
      label: `Add ${activeIndustry.customerNoun}`,
      sub: `${patients.length} ${activeIndustry.customerNoun.toLowerCase()} profiles`,
      icon: UserPlus,
      accent: 'bg-[#ECFDF5] dark:bg-emerald-950/50 text-[#16A36A] dark:text-emerald-300',
      onClick: () => onRoute({ view: 'patients', openAddPatient: true }),
    },
    {
      label: isPharmacistOrAdmin ? 'Manage Suppliers' : 'View Inventory',
      sub: isPharmacistOrAdmin ? 'Vendors & PO balances' : 'Stock lots & shelf life',
      icon: isPharmacistOrAdmin ? Truck : Layers,
      accent: 'bg-[#F4F7FB] dark:bg-slate-800 text-[#102A43] dark:text-slate-200',
      onClick: () => onRoute(isPharmacistOrAdmin ? { view: 'suppliers' } : { view: 'inventory', tab: 'all' }),
    },
    {
      label: 'Generate Report',
      sub: 'BI, PDF & Excel exports',
      icon: BarChart3,
      accent: 'bg-[#FFFBEB] dark:bg-amber-950/40 text-[#B45309] dark:text-amber-300',
      onClick: () => onRoute({ view: 'analytics' }),
    },
  ];

  const firstName = (staff.displayName || '').trim().split(/\s+/)[0] || 'there';

  return (
    <div className="space-y-6">
      {/* ANDROID / MOBILE-FIRST FRIENDLY DASHBOARD (distinct from PC, Main Actions first!) */}
      <div className="lg:hidden space-y-5">
        {/* Clean Greeting + Prominent Top AI Guide Icon */}
        <div className="px-0.5 flex items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400 truncate">
              {now.toLocaleDateString('en-KE', { weekday: 'short', month: 'short', day: 'numeric' })}
              <span aria-hidden="true"> · </span>
              {activeBranchLabel}
              <span aria-hidden="true"> · </span>
              <span className="font-mono-num">Ends {businessDayEndTime}</span>
            </div>
            <h2 className="font-display text-2xl font-extrabold tracking-tight text-[#102A43] dark:text-white leading-tight truncate">
              Hi, {firstName}
            </h2>
          </div>
          {onOpenAiGuide && (
            <button
              type="button"
              onClick={onOpenAiGuide}
              aria-label="Open AI System Guide & Business Advisor"
              title="AI System Guide & Business Advisor"
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-2 bg-[#1565C0] hover:bg-[#104E96] text-white rounded-xl text-xs font-bold shadow-xs transition-colors cursor-pointer shrink-0"
            >
              <Sparkles className="w-4 h-4 shrink-0" />
              <span>AI</span>
            </button>
          )}
        </div>

        {/* Hero Today Snapshot Card */}
        <section className="rounded-2xl border border-[#E5EAF0] dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-xs">
          <div className="p-5 pb-4">
            <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400">
              Today&apos;s Sales
            </div>
            <div className="font-display text-3xl font-extrabold tracking-tight text-[#102A43] dark:text-white tabular-nums mt-1 leading-none">
              <AnimatedCounter value={analytics.todayRevenue} formatter={formatKES} />
            </div>
            <div className="mt-2 text-xs font-medium text-[#64748B] dark:text-slate-400">
              {analytics.pctChange !== null ? (
                <span
                  className={
                    analytics.pctChange >= 0
                      ? 'font-semibold text-[#16A36A]'
                      : 'font-semibold text-[#E5484D]'
                  }
                >
                  {analytics.pctChange >= 0 ? `+${analytics.pctChange}%` : `${analytics.pctChange}%`} vs yesterday
                </span>
              ) : (
                <span>
                  {activeShift ? `Drawer ${formatKES(activeShift.expectedCash)}` : `Day ends at ${businessDayEndTime}`}
                </span>
              )}
            </div>
          </div>
          <div className="grid grid-cols-3 divide-x divide-[#E5EAF0] dark:divide-slate-800 border-t border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB]/60 dark:bg-slate-950/60">
            <button
              type="button"
              onClick={() => onRoute({ view: 'shifts' })}
              className="py-3 px-2 text-center cursor-pointer"
            >
              <div className="text-[11px] font-medium text-[#64748B] dark:text-slate-400 leading-none">
                Sales
              </div>
              <div className="font-mono-num text-base font-extrabold text-[#102A43] dark:text-white mt-1 leading-none">
                {analytics.todayReceipts}
              </div>
            </button>
            <button
              type="button"
              onClick={() => onRoute({ view: 'analytics' })}
              className="py-3 px-2 text-center cursor-pointer"
            >
              <div className="text-[11px] font-medium text-[#64748B] dark:text-slate-400 leading-none">
                Profit
              </div>
              <div className="font-mono-num text-base font-extrabold text-[#16A36A] mt-1 leading-none truncate">
                {analytics.todayGrossMarginPct}%
              </div>
            </button>
            <button
              type="button"
              onClick={() => onRoute({ view: 'inventory', tab: 'low_stock' })}
              className="py-3 px-2 text-center cursor-pointer"
            >
              <div className="text-[11px] font-medium text-[#64748B] dark:text-slate-400 leading-none">
                Low Stock
              </div>
              <div
                className={`font-mono-num text-base font-extrabold mt-1 leading-none ${
                  analytics.lowStockItems.length > 0 ? 'text-[#D97706] dark:text-amber-400' : 'text-[#16A36A]'
                }`}
              >
                {analytics.lowStockItems.length}
              </div>
            </button>
          </div>
        </section>

        {/* MAIN ACTIONS — FIRST & FRONT-AND-CENTER ON ANDROID */}
        <section className="space-y-3">
          <h3 className="font-display text-sm font-bold text-[#102A43] dark:text-white px-0.5">
            Main Actions
          </h3>
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => onRoute({ view: 'pos' })}
              className="min-h-[104px] rounded-2xl bg-[#1565C0] hover:bg-[#104E96] text-white p-4 text-left flex flex-col justify-between shadow-xs cursor-pointer"
            >
              <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center">
                <ShoppingCart className="w-5 h-5" />
              </div>
              <div>
                <div className="font-display text-base font-extrabold leading-tight">New Sale</div>
                <div className="text-xs text-white/80 mt-0.5 leading-snug">Open counter</div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onRoute({ view: 'inventory', tab: 'all', openAddProduct: true })}
              className="min-h-[104px] rounded-2xl bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 p-4 text-left flex flex-col justify-between shadow-xs cursor-pointer"
            >
              <div className="w-10 h-10 rounded-xl bg-[#EFF6FF] dark:bg-blue-950/60 text-[#1565C0] dark:text-blue-300 flex items-center justify-center">
                <PlusCircle className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="font-display text-base font-extrabold text-[#102A43] dark:text-white leading-tight truncate">
                  Add {activeIndustry.itemNoun}
                </div>
                <div className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5 leading-snug">
                  New stock item
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() =>
                onRoute(isPharmacistOrAdmin ? { view: 'suppliers' } : { view: 'inventory', tab: 'all' })
              }
              className="min-h-[104px] rounded-2xl bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 p-4 text-left flex flex-col justify-between shadow-xs cursor-pointer"
            >
              <div className="w-10 h-10 rounded-xl bg-[#ECFEFF] dark:bg-cyan-950/50 text-[#0E7490] dark:text-cyan-300 flex items-center justify-center">
                <PackagePlus className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="font-display text-base font-extrabold text-[#102A43] dark:text-white leading-tight truncate">
                  Receive Stock
                </div>
                <div className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5 leading-snug">
                  Stock &amp; suppliers
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onRoute({ view: 'analytics' })}
              className="min-h-[104px] rounded-2xl bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 p-4 text-left flex flex-col justify-between shadow-xs cursor-pointer"
            >
              <div className="w-10 h-10 rounded-xl bg-[#FFFBEB] dark:bg-amber-950/40 text-[#B45309] dark:text-amber-300 flex items-center justify-center">
                <BarChart3 className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="font-display text-base font-extrabold text-[#102A43] dark:text-white leading-tight truncate">
                  Reports
                </div>
                <div className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5 leading-snug">
                  Sales &amp; profit
                </div>
              </div>
            </button>
          </div>

          {/* Secondary Quick Row */}
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => onRoute({ view: 'patients', openAddPatient: true })}
              className="rounded-xl bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 px-3.5 py-3 flex items-center gap-2.5 text-left cursor-pointer"
            >
              <UserPlus className="w-4 h-4 text-[#16A36A] shrink-0" />
              <span className="text-sm font-bold text-[#102A43] dark:text-white truncate">
                Add {activeIndustry.customerNoun}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onRoute({ view: 'shifts' })}
              className="rounded-xl bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 px-3.5 py-3 flex items-center gap-2.5 text-left cursor-pointer"
            >
              <Receipt className="w-4 h-4 text-[#1565C0] dark:text-blue-400 shrink-0" />
              <span className="text-sm font-bold text-[#102A43] dark:text-white truncate">
                Sales History
              </span>
            </button>
          </div>
        </section>

        {/* Actionable Alerts (only shown when attention is needed) */}
        {(analytics.lowStockItems.length > 0 || analytics.expiringBatches.length > 0 || (isPharmacy && analytics.pendingRxCount > 0)) && (
          <section className="rounded-2xl border border-[#E5EAF0] dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-[#E5EAF0] dark:divide-slate-800 overflow-hidden">
            {isPharmacy && analytics.pendingRxCount > 0 && (
              <button
                type="button"
                onClick={() => onRoute({ view: 'prescriptions' })}
                className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer"
              >
                <span className="text-sm font-semibold text-[#102A43] dark:text-white">
                  {analytics.pendingRxCount} prescription{analytics.pendingRxCount === 1 ? '' : 's'} to verify
                </span>
                <ArrowRight className="w-4 h-4 text-[#1565C0] shrink-0" />
              </button>
            )}
            {analytics.lowStockItems.length > 0 && (
              <button
                type="button"
                onClick={() => onRoute({ view: 'inventory', tab: 'low_stock' })}
                className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5 text-sm font-semibold text-[#102A43] dark:text-white min-w-0">
                  <PackageX className="w-4 h-4 text-[#D97706] shrink-0" />
                  <span className="truncate">{analytics.lowStockItems.length} low stock item(s)</span>
                </span>
                <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
              </button>
            )}
            {analytics.expiringBatches.length > 0 && (
              <button
                type="button"
                onClick={() => onRoute({ view: 'inventory', tab: 'expiring' })}
                className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5 text-sm font-semibold text-[#102A43] dark:text-white min-w-0">
                  <AlertTriangle className="w-4 h-4 text-[#E5484D] shrink-0" />
                  <span className="truncate">{analytics.expiringBatches.length} expiring batch(es)</span>
                </span>
                <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
              </button>
            )}
          </section>
        )}

        {/* Top Selling Items — Clean Vertical Mobile Rows */}
        {analytics.top5Products.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between px-0.5">
              <h3 className="font-display text-sm font-bold text-[#102A43] dark:text-white">
                Top Sellers
              </h3>
              <button
                type="button"
                onClick={() => onRoute({ view: 'pos' })}
                className="text-xs font-bold text-[#1565C0] dark:text-blue-400 cursor-pointer"
              >
                Open POS
              </button>
            </div>
            <div className="rounded-2xl border border-[#E5EAF0] dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-[#E5EAF0] dark:divide-slate-800 overflow-hidden">
              {analytics.top5Products.slice(0, 4).map(({ product, sellableStock, activePrice }) => {
                const isOut = sellableStock <= 0;
                return (
                  <div key={product.id} className="p-3.5 flex items-center gap-3">
                    <ProductImage
                      product={product}
                      objectFit="contain"
                      className="w-12 h-12 rounded-xl border border-[#E5EAF0] dark:border-slate-700 bg-[#F4F7FB] dark:bg-slate-950 p-1 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-bold text-[#102A43] dark:text-white truncate">
                        {product.brandName}
                      </div>
                      <div className="text-xs text-[#64748B] dark:text-slate-400 tabular-nums mt-0.5">
                        {formatKES(activePrice)} · {isOut ? 'Out of stock' : `${sellableStock} left`}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isOut}
                      onClick={() => onQuickAddToPos(product)}
                      className="px-3.5 py-2 rounded-xl bg-[#1565C0] hover:bg-[#104E96] disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 text-white text-xs font-bold shrink-0 cursor-pointer"
                    >
                      Sell
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Recent Sales — Clean 2-Line Receipt Cards (No horizontal overflow) */}
        <section className="space-y-3">
          <div className="flex items-center justify-between px-0.5">
            <h3 className="font-display text-sm font-bold text-[#102A43] dark:text-white">
              Recent Sales
            </h3>
            <button
              type="button"
              onClick={() => onRoute({ view: 'shifts' })}
              className="text-xs font-bold text-[#1565C0] dark:text-blue-400 cursor-pointer"
            >
              View All
            </button>
          </div>
          {analytics.recentSales.length === 0 ? (
            <div className="rounded-2xl border border-[#E5EAF0] dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center text-sm text-[#64748B] dark:text-slate-400">
              No sales recorded yet today.
            </div>
          ) : (
            <div className="rounded-2xl border border-[#E5EAF0] dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-[#E5EAF0] dark:divide-slate-800 overflow-hidden">
              {analytics.recentSales.slice(0, 5).map((sale) => (
                <button
                  key={sale.id}
                  type="button"
                  onClick={() => onPrintSale(sale)}
                  className="w-full p-4 flex items-center justify-between gap-3 text-left cursor-pointer"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold text-[#102A43] dark:text-white truncate">
                      {sale.patientName || 'Walk-in Customer'}
                    </div>
                    <div className="text-xs text-[#64748B] dark:text-slate-400 truncate mt-0.5">
                      {sale.receiptNumber} · {formatPaymentSummary(sale)}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono-num text-sm font-extrabold text-[#102A43] dark:text-white">
                      {formatKES(sale.grandTotal)}
                    </div>
                    <div
                      className={`text-[11px] font-semibold mt-0.5 ${
                        sale.status === 'refunded'
                          ? 'text-[#E5484D]'
                          : sale.status === 'partially_returned'
                          ? 'text-[#D97706]'
                          : 'text-[#16A36A]'
                      }`}
                    >
                      {sale.status === 'refunded'
                        ? 'Refunded'
                        : sale.status === 'partially_returned'
                        ? 'Partial'
                        : 'Paid'}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* DESKTOP PC DASHBOARD */}
      <div className="hidden lg:block space-y-6">
      {/* 1. Welcome Banner & Pharmacy Command Header */}
      <section className="relative overflow-hidden bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-6 sm:p-7">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="min-w-0 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[#64748B] dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[#1565C0] dark:text-blue-400">
                <Calendar className="w-3.5 h-3.5" />
                {todayFormatted}
              </span>
              <span aria-hidden="true">·</span>
              <span>{settings.pharmacyName}</span>
              <span aria-hidden="true">·</span>
              <span className="font-semibold text-[#102A43] dark:text-slate-200">{activeBranchLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 font-mono-num text-[11px] text-[#64748B] dark:text-slate-400">
                <Clock className="w-3 h-3" />
                Day ends {businessDayEndTime}
              </span>
            </div>

            <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-[#102A43] dark:text-white tracking-tight mt-2 text-balance">
              {getTimeBasedGreeting(staff.displayName)}!
            </h2>
            <p className="text-sm text-[#64748B] dark:text-slate-400 mt-1.5">
              Here&apos;s what&apos;s happening at your {isPharmacy ? 'pharmacy' : activeIndustry.label.toLowerCase()} today.
              {isPharmacy && analytics.pendingRxCount > 0 && (
                <button
                  type="button"
                  onClick={() => onRoute({ view: 'prescriptions' })}
                  className="ml-2 font-semibold text-[#1565C0] dark:text-blue-400 hover:underline cursor-pointer"
                >
                  {analytics.pendingRxCount} prescription{analytics.pendingRxCount === 1 ? '' : 's'} awaiting verification →
                </button>
              )}
            </p>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            {/* Subtle Medical Cross + ECG Vector Accent (pharmacy only) */}
            {isPharmacy && (
            <div className="hidden xl:flex items-center justify-center w-24 h-16 rounded-xl bg-[#F4F7FB] dark:bg-slate-800/80 border border-[#E5EAF0] dark:border-slate-700">
              <svg viewBox="0 0 96 56" fill="none" className="w-20 h-12" aria-hidden="true">
                <rect x="10" y="14" width="28" height="28" rx="7" fill="#EFF6FF" stroke="#1565C0" strokeWidth="1.6" />
                <path d="M24 20V36M16 28H32" stroke="#1565C0" strokeWidth="3.2" strokeLinecap="round" />
                <path
                  d="M44 28H54L59 17L65 39L71 23L75 28H88"
                  stroke="#21B6D7"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5">
              {onOpenAiGuide && (
                <button
                  type="button"
                  onClick={onOpenAiGuide}
                  className="inline-flex items-center gap-2 px-4 py-2.5 bg-[#EFF6FF] dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 border border-blue-200 dark:border-blue-800 text-[#1565C0] dark:text-blue-300 text-xs sm:text-sm font-bold rounded-xl transition-colors cursor-pointer whitespace-nowrap"
                  aria-label="Open AI System Guide & Business Advisor"
                  title="Ask AI where any feature is or how to use the system"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>Ask AI Guide</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onRoute({ view: 'pos' })}
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#1565C0] hover:bg-[#104E96] text-white text-xs sm:text-sm font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap"
              >
                <ShoppingCart className="w-4 h-4" />
                New Sale
              </button>
              <button
                type="button"
                onClick={() => onRoute({ view: 'inventory', tab: 'all' })}
                className="inline-flex items-center gap-2 px-4 py-2.5 bg-white dark:bg-slate-800 hover:bg-[#F4F7FB] dark:hover:bg-slate-700 border border-[#E5EAF0] dark:border-slate-700 text-[#102A43] dark:text-slate-100 text-xs sm:text-sm font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap"
              >
                Add Stock
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Six Business Overview Statistic Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
        {/* Card 1: Today's Sales + Yesterday Comparison + Trend Sparkline */}
        <div className="sm:col-span-2 xl:col-span-2 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="text-xs font-semibold text-[#64748B] dark:text-slate-400">Today&apos;s Sales</span>
              <div className="font-display text-2xl font-extrabold text-[#102A43] dark:text-white mt-1.5">
                <AnimatedCounter value={analytics.todayRevenue} formatter={formatKES} />
              </div>
            </div>
            <div className="w-9 h-9 rounded-xl bg-[#EFF6FF] dark:bg-blue-950/60 flex items-center justify-center shrink-0">
              <TrendingUp className="w-4 h-4 text-[#1565C0] dark:text-blue-400" />
            </div>
          </div>

          <div className="mt-3 flex items-end justify-between gap-2">
            <div className="text-xs">
              {analytics.pctChange !== null ? (
                <span
                  className={`inline-flex items-center gap-1 font-semibold ${
                    analytics.pctChange >= 0 ? 'text-[#16A36A]' : 'text-[#E5484D]'
                  }`}
                >
                  {analytics.pctChange >= 0 ? (
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  ) : (
                    <ArrowDownRight className="w-3.5 h-3.5" />
                  )}
                  {analytics.pctChange >= 0 ? `+${analytics.pctChange}%` : `${analytics.pctChange}%`} vs yesterday
                </span>
              ) : (
                <span className="text-[#64748B] dark:text-slate-400">
                  {analytics.todayReceipts} receipt{analytics.todayReceipts === 1 ? '' : 's'} today
                </span>
              )}
              <div className="text-[11px] text-[#64748B] dark:text-slate-400 mt-0.5 tabular-nums">
                {activeShift ? `Drawer ${formatKES(activeShift.expectedCash)}` : `Day ends at ${businessDayEndTime}`}
              </div>
            </div>

            <div className="w-24 h-11 shrink-0" aria-hidden="true">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={analytics.sevenDays}>
                  <defs>
                    <linearGradient id="bcSparkGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#16A36A" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#16A36A" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <Area
                    type="monotone"
                    dataKey="revenue"
                    stroke="#16A36A"
                    strokeWidth={2}
                    fill="url(#bcSparkGrad)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        {/* Card 2: Gross Profit Today */}
        <button
          type="button"
          onClick={() => onRoute({ view: 'analytics' })}
          className="text-left bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 hover:border-[#16A36A]/60 rounded-2xl p-5 transition-colors cursor-pointer flex flex-col justify-between"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="text-xs font-semibold text-[#64748B] dark:text-slate-400">Gross Profit (Today)</span>
              <div className="font-display text-xl font-extrabold text-[#16A36A] mt-1.5 tabular-nums">
                <AnimatedCounter value={analytics.todayGrossProfit} formatter={formatKES} />
              </div>
            </div>
            <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 flex items-center justify-center shrink-0">
              <TrendingUp className="w-4 h-4 text-[#16A36A]" />
            </div>
          </div>
          <div className="mt-4 flex items-center justify-between text-xs">
            <span className="text-[#16A36A] font-semibold tabular-nums">
              {analytics.todayGrossMarginPct}% margin
            </span>
            <span className="text-[#1565C0] dark:text-blue-400 font-medium inline-flex items-center gap-1">
              P&amp;L <ArrowRight className="w-3 h-3" />
            </span>
          </div>
        </button>

        {/* Card 3: Total Transactions */}
        <button
          type="button"
          onClick={() => onRoute({ view: 'shifts' })}
          className="text-left bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 hover:border-[#1565C0]/60 rounded-2xl p-5 transition-colors cursor-pointer flex flex-col justify-between"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="text-xs font-semibold text-[#64748B] dark:text-slate-400">Total Transactions</span>
              <div className="font-display text-2xl font-extrabold text-[#102A43] dark:text-white mt-1.5">
                <AnimatedCounter value={analytics.todayReceipts} />
              </div>
            </div>
            <div className="w-9 h-9 rounded-xl bg-[#EFF6FF] dark:bg-blue-950/60 flex items-center justify-center shrink-0">
              <Receipt className="w-4 h-4 text-[#1565C0] dark:text-blue-400" />
            </div>
          </div>
          <div className="mt-4 flex items-center justify-between text-xs">
            <span className="text-[#64748B] dark:text-slate-400 tabular-nums">
              {analytics.totalActiveReceipts} all-time
            </span>
            <span className="text-[#1565C0] dark:text-blue-400 font-medium inline-flex items-center gap-1">
              History <ArrowRight className="w-3 h-3" />
            </span>
          </div>
        </button>

        {/* Card 4: Total Products */}
        <button
          type="button"
          onClick={() => onRoute({ view: 'inventory', tab: 'all' })}
          className="text-left bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 hover:border-[#1565C0]/60 rounded-2xl p-5 transition-colors cursor-pointer flex flex-col justify-between"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="text-xs font-semibold text-[#64748B] dark:text-slate-400">Total Products</span>
              <div className="font-display text-2xl font-extrabold text-[#102A43] dark:text-white mt-1.5">
                <AnimatedCounter value={analytics.totalProducts} />
              </div>
            </div>
            <div className="w-9 h-9 rounded-xl bg-[#ECFEFF] dark:bg-cyan-950/50 flex items-center justify-center shrink-0">
              <Package className="w-4 h-4 text-[#21B6D7]" />
            </div>
          </div>
          <div className="mt-4 flex items-center justify-between text-xs">
            <span className="text-[#16A36A] font-semibold tabular-nums">
              {analytics.activeProductsCount} active
            </span>
            <span className="text-[#64748B] dark:text-slate-400 tabular-nums">
              {analytics.categoryCount} cats
            </span>
          </div>
        </button>

        {/* Card 5: Low Stock & Card 6: Expiring Soon stacked or side-by-side */}
        <div className="grid grid-cols-2 sm:grid-cols-2 xl:grid-cols-1 gap-3 sm:col-span-2 lg:col-span-2 xl:col-span-1">
          <button
            type="button"
            onClick={() => onRoute({ view: 'inventory', tab: 'low_stock' })}
            className="text-left bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 hover:border-[#F5A623] rounded-2xl px-4 py-3 transition-colors cursor-pointer flex items-center justify-between gap-2"
          >
            <div>
              <div className="text-[11px] font-semibold text-[#64748B] dark:text-slate-400">Low Stock</div>
              <div
                className={`font-display text-lg font-extrabold tabular-nums ${
                  analytics.lowStockItems.length > 0 ? 'text-[#D97706] dark:text-amber-400' : 'text-[#16A36A]'
                }`}
              >
                {analytics.lowStockItems.length}
              </div>
            </div>
            <div
              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                analytics.lowStockItems.length > 0
                  ? 'bg-amber-50 dark:bg-amber-950/50 text-[#F5A623]'
                  : 'bg-emerald-50 dark:bg-emerald-950/50 text-[#16A36A]'
              }`}
            >
              {analytics.lowStockItems.length > 0 ? (
                <PackageX className="w-4 h-4" />
              ) : (
                <CheckCircle2 className="w-4 h-4" />
              )}
            </div>
          </button>

          <button
            type="button"
            onClick={() => onRoute({ view: 'inventory', tab: 'expiring' })}
            className="text-left bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 hover:border-[#E5484D] rounded-2xl px-4 py-3 transition-colors cursor-pointer flex items-center justify-between gap-2"
          >
            <div>
              <div className="text-[11px] font-semibold text-[#64748B] dark:text-slate-400">Expiring Soon</div>
              <div
                className={`font-display text-lg font-extrabold tabular-nums ${
                  analytics.criticalOrExpiredCount > 0
                    ? 'text-[#E5484D]'
                    : analytics.expiringBatches.length > 0
                    ? 'text-[#D97706] dark:text-amber-400'
                    : 'text-[#16A36A]'
                }`}
              >
                {analytics.expiringBatches.length}
              </div>
            </div>
            <div
              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                analytics.criticalOrExpiredCount > 0
                  ? 'bg-red-50 dark:bg-red-950/50 text-[#E5484D]'
                  : analytics.expiringBatches.length > 0
                  ? 'bg-amber-50 dark:bg-amber-950/50 text-[#F5A623]'
                  : 'bg-emerald-50 dark:bg-emerald-950/50 text-[#16A36A]'
              }`}
            >
              {analytics.criticalOrExpiredCount > 0 ? (
                <AlertTriangle className="w-4 h-4" />
              ) : (
                <Clock className="w-4 h-4" />
              )}
            </div>
          </button>
        </div>
      </section>

      {/* 3. CENTERPIECE: Top 5 Selling Medicines */}
      <section className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-display text-lg sm:text-xl font-bold text-[#102A43] dark:text-white">
                Top Selling {activeIndustry.itemNounPlural}
              </h3>
            </div>
            <p className="text-xs sm:text-sm text-[#64748B] dark:text-slate-400 mt-0.5">
              Your {isPharmacy ? 'pharmacy' : 'store'}&apos;s most popular {isPharmacy ? 'products' : activeIndustry.itemNounPlural.toLowerCase()}.
              {!analytics.hasSalesInPeriod && analytics.top5Products.length > 0 && (
                <span className="ml-1.5 text-[#1565C0] dark:text-blue-400">
                  No sales recorded for {periodLabel.toLowerCase()} yet — ranked by sellable stock.
                </span>
              )}
            </p>
          </div>

          {/* Period Filter Segmented Control */}
          <div className="inline-flex items-center gap-1 p-1 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl self-start sm:self-auto">
            {(
              [
                { id: 'today', label: 'Today' },
                { id: 'week', label: 'This Week' },
                { id: 'month', label: 'This Month' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPeriod(opt.id)}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  period === opt.id
                    ? 'bg-[#1565C0] text-white'
                    : 'text-[#64748B] dark:text-slate-300 hover:text-[#102A43] dark:hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {analytics.top5Products.length === 0 ? (
          <div className="py-12 px-4 text-center bg-[#F4F7FB] dark:bg-slate-950 rounded-xl border border-dashed border-[#E5EAF0] dark:border-slate-800">
            <Package className="w-8 h-8 text-[#64748B] mx-auto mb-2" />
            <p className="text-sm font-semibold text-[#102A43] dark:text-slate-100">
              No active products in catalog yet
            </p>
            <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1">
              Add your {activeIndustry.itemNounPlural.toLowerCase()} or load starter stock to track top sellers automatically.
            </p>
            <button
              type="button"
              onClick={() => onRoute({ view: 'inventory', tab: 'all', openAddProduct: true })}
              className="mt-4 inline-flex items-center gap-2 px-4 py-2 bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-semibold rounded-lg cursor-pointer"
            >
              <PlusCircle className="w-4 h-4" />
              Add First {activeIndustry.itemNoun}
            </button>
          </div>
        ) : (
          <div className="flex gap-4 overflow-x-auto snap-x snap-mandatory pb-2 xl:grid xl:grid-cols-5 xl:overflow-visible xl:pb-0">
            {analytics.top5Products.map((entry, idx) => {
              const { product, unitsSold, sellableStock, activePrice } = entry;
              const isOut = sellableStock <= 0;
              const isLow = sellableStock > 0 && sellableStock <= product.reorderLevel;
              const isTopBestseller = idx === 0 && unitsSold > 0;

              return (
                <div
                  key={product.id}
                  className="snap-start shrink-0 w-[240px] sm:w-[250px] xl:w-auto flex flex-col bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 hover:border-[#1565C0]/60 rounded-xl overflow-hidden transition-colors"
                >
                  {/* Product Studio Image Stage (object-contain) */}
                  <button
                    type="button"
                    onClick={() => onInspectProduct(product)}
                    className="relative w-full aspect-[4/3] bg-white dark:bg-slate-950 border-b border-[#E5EAF0] dark:border-slate-800 p-3 cursor-pointer group"
                    aria-label={`Inspect ${product.brandName}`}
                  >
                    <ProductImage
                      product={product}
                      objectFit="contain"
                      className="w-full h-full rounded-lg"
                      imgClassName="transition-transform duration-200 group-hover:scale-[1.03]"
                    />
                  </button>

                  {/* Product Card Content */}
                  <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                    <div>
                      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold">
                        <span
                          className={
                            isTopBestseller
                              ? 'text-[#1565C0] dark:text-blue-400 inline-flex items-center gap-1'
                              : 'text-[#64748B] dark:text-slate-400'
                          }
                        >
                          {isTopBestseller && <Sparkles className="w-3 h-3" />}
                          {isTopBestseller ? '#1 Bestseller' : `#${idx + 1} Rank`}
                        </span>
                        <span className="font-mono-num text-[#64748B] dark:text-slate-400">
                          {unitsSold} sold
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => onInspectProduct(product)}
                        className="mt-1.5 text-left w-full cursor-pointer group"
                      >
                        <h4 className="font-display text-sm font-bold text-[#102A43] dark:text-white group-hover:text-[#1565C0] dark:group-hover:text-blue-400 leading-snug line-clamp-1">
                          {product.brandName}
                        </h4>
                      </button>

                      <div className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5 line-clamp-1">
                        {product.strength || product.dosageForm}
                        <span aria-hidden="true"> · </span>
                        {product.category}
                      </div>
                    </div>

                    <div className="space-y-2.5 pt-2 border-t border-[#E5EAF0] dark:border-slate-800">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-mono-num text-base font-extrabold text-[#102A43] dark:text-white">
                          {formatKES(activePrice)}
                        </span>
                        <span
                          className={`font-mono-num text-[11px] font-semibold ${
                            isOut
                              ? 'text-[#E5484D]'
                              : isLow
                              ? 'text-[#D97706] dark:text-amber-400'
                              : 'text-[#16A36A]'
                          }`}
                        >
                          {isOut ? 'Out of stock' : `${sellableStock} in stock`}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          if (isOut) {
                            onInspectProduct(product);
                          } else {
                            onQuickAddToPos(product);
                          }
                        }}
                        className={`w-full py-2 px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                          isOut
                            ? 'bg-slate-100 dark:bg-slate-800 text-[#64748B] dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                            : 'bg-[#1565C0] hover:bg-[#104E96] text-white'
                        }`}
                      >
                        {isOut ? (
                          <>
                            <PackagePlus className="w-3.5 h-3.5" />
                            Restock Batch
                          </>
                        ) : (
                          <>
                            <ShoppingCart className="w-3.5 h-3.5" />
                            Add to Sale
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 4. Quick Actions */}
      <section className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 sm:p-6">
        <div className="flex items-center justify-between gap-3 mb-4">
          <div>
            <h3 className="font-display text-base font-bold text-[#102A43] dark:text-white">Quick Actions</h3>
            <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
              Jump directly to daily counter, stock, and customer tasks.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {quickActions.map((action) => {
            const Icon = action.icon;
            return (
              <button
                key={action.label}
                type="button"
                onClick={action.onClick}
                className="text-left p-4 rounded-xl border border-[#E5EAF0] dark:border-slate-800 hover:border-[#1565C0]/60 hover:bg-[#F4F7FB]/70 dark:hover:bg-slate-800/60 transition-colors cursor-pointer flex flex-col gap-3"
              >
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${action.accent}`}>
                  <Icon className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs sm:text-sm font-bold text-[#102A43] dark:text-white truncate">
                    {action.label}
                  </div>
                  <div className="text-[11px] text-[#64748B] dark:text-slate-400 mt-0.5 truncate">
                    {action.sub}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 5. 7-Day Revenue & Volume Overview Chart */}
      <section className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h3 className="font-display text-base font-bold text-[#102A43] dark:text-white">
              7-Day Sales Performance
            </h3>
            <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
              Daily {isPharmacy ? 'pharmacy' : 'store'} revenue (KSh) and receipt count from live POS transactions.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onRoute({ view: 'analytics' })}
            className="text-xs font-semibold text-[#1565C0] dark:text-blue-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            Full Analytics &amp; CSV <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="h-60 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={analytics.sevenDays} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#E5EAF0" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 11, fill: '#64748B' }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                yAxisId="rev"
                tick={{ fontSize: 11, fill: '#64748B' }}
                axisLine={false}
                tickLine={false}
                tickFormatter={(v: number) => (v >= 1000 ? `${Math.round(v / 1000)}k` : String(v))}
              />
              <YAxis
                yAxisId="cnt"
                orientation="right"
                allowDecimals={false}
                tick={{ fontSize: 11, fill: '#64748B' }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                formatter={(value, name) => {
                  const num = Number(value ?? 0);
                  const label = String(name ?? '');
                  return label === 'Revenue (KSh)' ? [formatKES(num), label] : [num, label];
                }}
                contentStyle={{
                  borderRadius: '12px',
                  border: '1px solid #E5EAF0',
                  fontSize: '12px',
                }}
              />
              <Legend wrapperStyle={{ fontSize: '12px' }} />
              <Bar
                yAxisId="rev"
                dataKey="revenue"
                name="Revenue (KSh)"
                fill="var(--brand-primary)"
                radius={[6, 6, 0, 0]}
                barSize={28}
              />
              <Line
                yAxisId="cnt"
                type="monotone"
                dataKey="receipts"
                name="Receipts"
                stroke="var(--brand-accent)"
                strokeWidth={2.5}
                dot={{ r: 3.5, fill: 'var(--brand-accent)' }}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </section>

      {/* 6. Inventory Alerts (Low Stock + Expiring Products) */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* A. Low Stock Alerts */}
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-bold text-[#102A43] dark:text-white">
                Low Stock Alerts
              </h3>
              <p className="text-xs text-[#64748B] dark:text-slate-400">
                Items at or below minimum reorder quantity
              </p>
            </div>
            <button
              type="button"
              onClick={() => onRoute({ view: 'inventory', tab: 'low_stock' })}
              className="text-xs font-semibold text-[#1565C0] dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
            >
              View All ({analytics.lowStockItems.length})
            </button>
          </div>

          {analytics.lowStockItems.length === 0 ? (
            <div className="p-10 text-center text-xs text-[#64748B] dark:text-slate-400">
              All active {activeIndustry.itemNounPlural.toLowerCase()} are stocked above their minimum reorder levels.
            </div>
          ) : (
            <div className="divide-y divide-[#E5EAF0] dark:divide-slate-800 max-h-96 overflow-y-auto">
              {analytics.lowStockItems.slice(0, 6).map((item) => {
                const isZero = item.sellable === 0;
                return (
                  <div
                    key={item.product.id}
                    className="px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-[#F4F7FB]/70 dark:hover:bg-slate-800/50 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <ProductImage
                        product={item.product}
                        objectFit="contain"
                        className="w-11 h-11 rounded-lg border border-[#E5EAF0] dark:border-slate-700 p-1 shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs sm:text-sm font-bold text-[#102A43] dark:text-white truncate">
                          {item.product.brandName}
                        </div>
                        <div className="text-[11px] text-[#64748B] dark:text-slate-400 tabular-nums mt-0.5">
                          Stock: <span className="font-semibold text-[#102A43] dark:text-slate-200">{item.sellable}</span>
                          <span aria-hidden="true"> · </span>
                          Min: {item.product.reorderLevel}
                          <span aria-hidden="true"> · </span>
                          <span className={`font-semibold ${isZero ? 'text-[#E5484D]' : 'text-[#D97706] dark:text-amber-400'}`}>
                            {isZero ? 'Out of Stock' : 'Low Stock'}
                          </span>
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onInspectProduct(item.product)}
                      className="px-3 py-1.5 text-xs font-semibold text-[#1565C0] dark:text-blue-300 bg-[#EFF6FF] dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 border border-blue-200 dark:border-blue-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Restock
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* B. Expiring Products */}
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-bold text-[#102A43] dark:text-white">
                Expiring Products
              </h3>
              <p className="text-xs text-[#64748B] dark:text-slate-400">
                Expired items are automatically blocked from normal POS sale
              </p>
            </div>
            <button
              type="button"
              onClick={() => onRoute({ view: 'inventory', tab: 'expiring' })}
              className="text-xs font-semibold text-[#1565C0] dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
            >
              Manage ({analytics.expiringBatches.length})
            </button>
          </div>

          {analytics.expiringBatches.length === 0 ? (
            <div className="p-10 text-center text-xs text-[#16A36A] font-semibold">
              No batches expired or expiring within {settings.expiryAlertDays} days.
            </div>
          ) : (
            <div className="divide-y divide-[#E5EAF0] dark:divide-slate-800 max-h-96 overflow-y-auto">
              {analytics.expiringBatches.slice(0, 6).map((item) => {
                const isExpiredOrCritical = item.tier === 'expired' || item.tier === 'critical';
                return (
                  <button
                    key={item.batch.id}
                    type="button"
                    onClick={() => onInspectProduct(item.product)}
                    className="w-full text-left px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-[#F4F7FB]/70 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <ProductImage
                        product={item.product}
                        objectFit="contain"
                        className="w-11 h-11 rounded-lg border border-[#E5EAF0] dark:border-slate-700 p-1 shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs sm:text-sm font-bold text-[#102A43] dark:text-white truncate">
                          {item.product.brandName}
                        </div>
                        <div className="text-[11px] font-mono-num text-[#64748B] dark:text-slate-400 mt-0.5 truncate">
                          Batch {item.batch.batchNumber} · {item.batch.qtyRemaining} units · Exp {item.batch.expiryDate}
                        </div>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div
                        className={`font-mono-num text-xs font-bold ${
                          isExpiredOrCritical ? 'text-[#E5484D]' : 'text-[#D97706] dark:text-amber-400'
                        }`}
                      >
                        {item.daysLeft <= 0 ? 'Expired' : `${item.daysLeft}d left`}
                      </div>
                      <div
                        className={`text-[11px] font-semibold ${
                          isExpiredOrCritical ? 'text-[#E5484D]' : 'text-[#D97706] dark:text-amber-400'
                        }`}
                      >
                        {item.daysLeft <= 0
                          ? 'Blocked from sale'
                          : item.tier === 'critical'
                          ? 'Urgent action'
                          : 'Approaching expiry'}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* 7. Recent Sales Table */}
      <section className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-bold text-[#102A43] dark:text-white">Recent Sales</h3>
            <p className="text-xs text-[#64748B] dark:text-slate-400">
              {isPharmacy
                ? 'Latest completed counter and prescription transactions'
                : 'Latest completed sales transactions'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onRoute({ view: 'shifts' })}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-[#1565C0] dark:text-blue-400 hover:bg-[#EFF6FF] dark:hover:bg-blue-950/50 border border-[#E5EAF0] dark:border-slate-700 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            View All
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {analytics.recentSales.length === 0 ? (
          <div className="p-12 text-center">
            <Receipt className="w-8 h-8 text-[#64748B] mx-auto mb-2" />
            <p className="text-sm font-semibold text-[#102A43] dark:text-slate-100">No transactions yet</p>
            <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1">
              Complete your first sale at the counter to see live receipts and top sellers here.
            </p>
            <button
              type="button"
              onClick={() => onRoute({ view: 'pos' })}
              className="mt-4 inline-flex items-center gap-2 px-4 py-2 bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-semibold rounded-lg cursor-pointer"
            >
              <ShoppingCart className="w-4 h-4" />
              Start First Sale
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-semibold text-[#64748B] dark:text-slate-400">
                  <th className="py-3 px-4 whitespace-nowrap">Transaction ID</th>
                  <th className="py-3 px-4 whitespace-nowrap">Date &amp; Time</th>
                  <th className="py-3 px-4 whitespace-nowrap">Customer</th>
                  <th className="py-3 px-4 whitespace-nowrap">Attendant</th>
                  <th className="py-3 px-4 whitespace-nowrap">Items Purchased</th>
                  <th className="py-3 px-4 whitespace-nowrap">Payment Method</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Total Amount</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800 text-xs">
                {analytics.recentSales.map((sale) => {
                  const totalQty = sale.items.reduce((sum, item) => sum + item.qty, 0);
                  const firstItemName = sale.items[0]?.name || activeIndustry.itemNoun;
                  const itemsSummary =
                    sale.items.length > 1
                      ? `${firstItemName} + ${sale.items.length - 1} more (${totalQty} units)`
                      : `${firstItemName} (${totalQty})`;

                  return (
                    <tr
                      key={sale.id}
                      onClick={() => onPrintSale(sale)}
                      className="hover:bg-[#F4F7FB] dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
                    >
                      <td className="py-3 px-4 font-mono-num font-bold text-[#1565C0] dark:text-blue-400 whitespace-nowrap">
                        {sale.receiptNumber}
                      </td>
                      <td className="py-3 px-4 font-mono-num text-[#64748B] dark:text-slate-400 whitespace-nowrap">
                        {formatTimestamp(sale.createdAt)}
                      </td>
                      <td className="py-3 px-4 font-medium text-[#102A43] dark:text-slate-100 whitespace-nowrap">
                        {sale.patientName || 'Walk-in Customer'}
                      </td>
                      <td className="py-3 px-4 text-[#64748B] dark:text-slate-300 whitespace-nowrap">
                        {sale.cashierName}
                      </td>
                      <td className="py-3 px-4 text-[#64748B] dark:text-slate-300 max-w-xs truncate">
                        {itemsSummary}
                      </td>
                      <td className="py-3 px-4 text-[#102A43] dark:text-slate-200 whitespace-nowrap">
                        {formatPaymentSummary(sale)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num font-bold text-[#102A43] dark:text-white whitespace-nowrap">
                        {formatKES(sale.grandTotal)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <span
                          className={`font-semibold ${
                            sale.status === 'refunded'
                              ? 'text-[#E5484D]'
                              : sale.status === 'partially_returned'
                              ? 'text-[#D97706] dark:text-amber-400'
                              : 'text-[#16A36A]'
                          }`}
                        >
                          {sale.status === 'refunded'
                            ? 'Refunded'
                            : sale.status === 'partially_returned'
                            ? 'Partial Return'
                            : 'Completed'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      </div>
    </div>
  );
};
