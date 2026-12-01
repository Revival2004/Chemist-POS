import React, { useMemo } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  Flame,
  PackageX,
  ShoppingCart,
  TrendingUp,
} from 'lucide-react';
import {
  computeFastMovingStock,
  daysUntilExpiry,
  formatKES,
  getExpiryTier,
  getFefoBatches,
  getTimeBasedGreeting,
} from '../lib/clinical';
import {
  InventoryBatch,
  Prescription,
  Product,
  Sale,
  Shift,
  StaffMember,
  StoreSettings,
} from '../types/pharmacy';

interface HomeDashboardViewProps {
  staff: StaffMember;
  settings: StoreSettings;
  products: Product[];
  batches: InventoryBatch[];
  sales: Sale[];
  prescriptions: Prescription[];
  activeShift: Shift | null;
  onInspectProduct: (product: Product) => void;
  onNavigate: (tab: 'pos' | 'prescriptions' | 'inventory' | 'analytics' | 'billing') => void;
}

export const HomeDashboardView: React.FC<HomeDashboardViewProps> = ({
  staff,
  settings,
  products,
  batches,
  sales,
  prescriptions,
  activeShift,
  onInspectProduct,
  onNavigate,
}) => {
  const summary = useMemo(() => {
    const activeSales = sales.filter((s) => s.status !== 'refunded');
    const totalRevenue = activeSales.reduce((s, x) => s + x.grandTotal, 0);
    const pendingRx = prescriptions.filter((r) => r.status === 'pending').length;

    const lowStockItems: Array<{ product: Product; sellable: number; suggestedReorder: number }> = [];
    for (const p of products) {
      if (!p.active) continue;
      const fefo = getFefoBatches(p.id, batches);
      const sellable = fefo.reduce((sum, b) => sum + b.qtyRemaining, 0);
      if (sellable <= p.reorderLevel) {
        lowStockItems.push({
          product: p,
          sellable,
          suggestedReorder: Math.max(p.reorderLevel, p.reorderLevel * 2 - sellable),
        });
      }
    }
    lowStockItems.sort((a, b) => a.sellable - b.sellable);

    const expiringBatches: Array<{
      batch: InventoryBatch;
      product: Product;
      daysLeft: number;
      tier: 'expired' | 'critical' | 'warning';
    }> = [];
    for (const b of batches) {
      if (b.qtyRemaining <= 0) continue;
      const tier = getExpiryTier(b.expiryDate, settings.expiryAlertDays);
      if (tier === 'healthy') continue;
      const prod = products.find((p) => p.id === b.productId);
      if (!prod) continue;
      expiringBatches.push({
        batch: b,
        product: prod,
        daysLeft: daysUntilExpiry(b.expiryDate),
        tier,
      });
    }
    expiringBatches.sort((a, b) => a.daysLeft - b.daysLeft);

    const fastMovers = computeFastMovingStock(sales, products, batches).slice(0, 6);

    return {
      totalRevenue,
      salesCount: activeSales.length,
      pendingRx,
      lowStockItems,
      expiringBatches,
      fastMovers,
    };
  }, [sales, prescriptions, products, batches, settings.expiryAlertDays]);

  return (
    <div className="space-y-6">
      {/* Top Blue Banner: Greeting + POS Name + Business Name Only */}
      <div className="bg-gradient-to-r from-blue-800 via-blue-900 to-slate-900 text-white rounded-2xl p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4 border border-blue-700/40">
        <div className="min-w-0">
          <div className="text-xs sm:text-sm font-medium text-blue-100 truncate">
            {getTimeBasedGreeting(staff.displayName)}
          </div>
          <div className="text-[11px] font-semibold tracking-wider uppercase text-blue-200/90 mt-1.5">
            BlueCross POS
          </div>
          <h2 className="font-display text-2xl sm:text-3xl md:text-4xl font-extrabold tracking-tight leading-tight mt-0.5 text-white truncate">
            {settings.pharmacyName}
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('pos')}
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-white text-blue-900 hover:bg-blue-50 text-xs font-extrabold rounded-xl transition-colors cursor-pointer whitespace-nowrap"
          >
            <ShoppingCart className="w-4 h-4" />
            New Sale
          </button>
          <button
            type="button"
            onClick={() => onNavigate('inventory')}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-blue-700/60 hover:bg-blue-700 border border-blue-400/30 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer whitespace-nowrap"
          >
            Stock
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 4 Key KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-slate-400">
            <span>Total Sales Revenue</span>
            <TrendingUp className="w-4 h-4 text-blue-700 dark:text-blue-400" />
          </div>
          <div className="font-mono-num text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-slate-100 mt-2">
            {formatKES(summary.totalRevenue)}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
            {summary.salesCount} receipts · {activeShift ? `Drawer ${formatKES(activeShift.expectedCash)}` : 'Shift closed'}
          </div>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('inventory')}
          className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-amber-400 rounded-2xl p-5 transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Low Stock Alerts</span>
            <PackageX className="w-4 h-4 text-amber-600" />
          </div>
          <div className="font-mono-num text-xl sm:text-2xl font-bold text-amber-600 mt-2">
            {summary.lowStockItems.length}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
            SKUs at or below reorder level
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('inventory')}
          className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-red-400 rounded-2xl p-5 transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Expiry Radar</span>
            <Clock className="w-4 h-4 text-red-600" />
          </div>
          <div className="font-mono-num text-xl sm:text-2xl font-bold text-red-600 mt-2">
            {summary.expiringBatches.length}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
            Batches expired or &le;{settings.expiryAlertDays} days
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('prescriptions')}
          className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-blue-400 rounded-2xl p-5 transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Pending Rx Queue</span>
            <AlertTriangle className="w-4 h-4 text-blue-700 dark:text-blue-400" />
          </div>
          <div className="font-mono-num text-xl sm:text-2xl font-bold text-blue-700 dark:text-blue-400 mt-2">
            {summary.pendingRx}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
            Awaiting pharmacist verification
          </div>
        </button>
      </div>

      {/* Main 3-Column Operational Grids */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Fast Moving Stock */}
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Flame className="w-4 h-4 text-blue-700 dark:text-blue-400" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Fast-Moving Stock</h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('analytics')}
              className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
            >
              CSV Reports
            </button>
          </div>
          {summary.fastMovers.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              Add medicines to catalog to track SKU velocity.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {summary.fastMovers.map((fm) => (
                <button
                  key={fm.product.id}
                  type="button"
                  onClick={() => onInspectProduct(fm.product)}
                  className="w-full text-left px-5 py-3.5 hover:bg-blue-50/60 dark:hover:bg-blue-950/30 flex items-center justify-between gap-3 transition-colors cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {fm.product.brandName}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {fm.unitsSold} sold · Stock: {fm.sellableStock}
                      {fm.daysOfCover !== null ? ` (~${fm.daysOfCover}d cover)` : ''}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono-num text-xs font-bold text-blue-700 dark:text-blue-400">
                      {formatKES(fm.revenueKes)}
                    </div>
                    <div className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                      {fm.nextExpiry ? `Exp ${fm.nextExpiry}` : 'No stock'}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Low Stock Alert List */}
        <div className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Low Stock Alerts</h3>
            <span className="font-mono-num text-xs font-bold text-amber-600">{summary.lowStockItems.length}</span>
          </div>
          {summary.lowStockItems.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              All active SKUs are above reorder thresholds.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
              {summary.lowStockItems.map((item) => (
                <button
                  key={item.product.id}
                  type="button"
                  onClick={() => onInspectProduct(item.product)}
                  className="w-full text-left px-5 py-3 hover:bg-amber-50/50 dark:hover:bg-amber-950/20 flex items-center justify-between gap-3 transition-colors cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {item.product.brandName}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Min {item.product.reorderLevel} · Suggested order +{item.suggestedReorder}
                    </div>
                  </div>
                  <div className={`font-mono-num text-xs font-bold shrink-0 ${item.sellable === 0 ? 'text-red-600' : 'text-amber-600'}`}>
                    {item.sellable} left
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Expiry Watchlist */}
        <div className="lg:col-span-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Expiry Dates</h3>
            <span className="font-mono-num text-xs font-bold text-red-600">{summary.expiringBatches.length}</span>
          </div>
          {summary.expiringBatches.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No batches expiring within {settings.expiryAlertDays} days.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
              {summary.expiringBatches.map((item) => (
                <button
                  key={item.batch.id}
                  type="button"
                  onClick={() => onInspectProduct(item.product)}
                  className="w-full text-left px-4 py-3 hover:bg-red-50/50 dark:hover:bg-red-950/20 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {item.product.brandName}
                    </div>
                    <div className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                      {item.batch.batchNumber} · {item.batch.qtyRemaining} units
                    </div>
                  </div>
                  <div className={`text-right font-mono-num text-[11px] font-bold shrink-0 ${item.daysLeft <= 0 ? 'text-red-600' : 'text-amber-600'}`}>
                    {item.daysLeft <= 0 ? 'Expired' : `${item.daysLeft}d`}
                    <div className="font-normal text-slate-500 dark:text-slate-400">{item.batch.expiryDate}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
