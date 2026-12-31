import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  BarChart3,
  Download,
  Eye,
  FileSpreadsheet,
  History,
  Package,
  PackagePlus,
  Search,
  Tag,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { formatKES } from '../../lib/clinical';
import { resolveIndustryDefinition } from '../../lib/industryRegistry';
import { formatQty, roundQty } from '../../lib/quantity';
import {
  buildStockMovementLedger,
  buildUnifiedPurchaseHistory,
  buildUnifiedSellingHistory,
  computeProductCosting,
  exportAdvancedInventoryCsv,
  exportAdvancedInventoryExcel,
  type ProductCostingSummary,
} from '../../lib/weightedCosting';
import type {
  Branch,
  InventoryBatch,
  PriceHistoryEntry,
  Product,
  Sale,
  StaffMember,
  StockAdjustment,
  StoreSettings,
  Supplier,
} from '../../types/pharmacy';
import { ProductImage } from '../ProductMedia';
import { ProductPriceHistoryModal } from './ProductPriceHistoryModal';
import { ReceiveStockCostingModal } from './ReceiveStockCostingModal';
import { UpdateSellingPriceModal } from './UpdateSellingPriceModal';

interface AdvancedInventoryPanelProps {
  products: Product[];
  batches: InventoryBatch[];
  priceHistory: PriceHistoryEntry[];
  sales: Sale[];
  adjustments: StockAdjustment[];
  suppliers: Supplier[];
  branches: Branch[];
  activeBranchId: string;
  settings: StoreSettings;
  staff: StaffMember;
  isOffline?: boolean;
  onInspectProduct: (product: Product) => void;
  onOpenLegacyAddProduct?: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

type SortKey = 'name' | 'stock' | 'latestBuy' | 'wac' | 'selling' | 'value' | 'profit' | 'change';
type QuickFilter = 'all' | 'low' | 'out' | 'price_changed';
type ViewMode = 'stock' | 'reports';
type ReportTab = 'valuation' | 'purchases' | 'selling' | 'movements' | 'performance';

export const AdvancedInventoryPanel: React.FC<AdvancedInventoryPanelProps> = ({
  products,
  batches,
  priceHistory,
  sales,
  adjustments,
  suppliers,
  branches,
  activeBranchId,
  settings,
  staff,
  isOffline = false,
  onInspectProduct,
  onNotify,
}) => {
  const industry = useMemo(() => resolveIndustryDefinition(settings.industryId), [settings.industryId]);
  const canEdit = staff.role === 'admin' || staff.role === 'pharmacist';

  const [viewMode, setViewMode] = useState<ViewMode>('stock');
  const [reportTab, setReportTab] = useState<ReportTab>('valuation');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all');
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortAsc, setSortAsc] = useState(true);

  const [receiveModalOpen, setReceiveModalOpen] = useState(false);
  const [receiveTarget, setReceiveTarget] = useState<Product | null>(null);
  const [priceModalProduct, setPriceModalProduct] = useState<Product | null>(null);
  const [historyModalProduct, setHistoryModalProduct] = useState<Product | null>(null);

  const costingMap = useMemo(() => {
    const map = new Map<string, ProductCostingSummary>();
    for (const p of products) {
      map.set(p.id, computeProductCosting(p, batches, priceHistory, sales, suppliers));
    }
    return map;
  }, [products, batches, priceHistory, sales, suppliers]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const p of products) {
      if (p.category?.trim()) set.add(p.category.trim());
    }
    return ['All', ...Array.from(set).sort()];
  }, [products]);

  const kpis = useMemo(() => {
    let totalUnits = 0;
    let totalValue = 0;
    let lowCount = 0;
    let outCount = 0;
    let changedCount = 0;

    for (const p of products) {
      const c = costingMap.get(p.id);
      if (!c) continue;
      totalUnits = roundQty(totalUnits + c.availableQty);
      totalValue += c.totalInventoryValue;
      if (c.availableQty <= 0) outCount += 1;
      else if (c.availableQty <= p.reorderLevel) lowCount += 1;
      if (c.hasRecentPriceChange) changedCount += 1;
    }

    return {
      totalProducts: products.length,
      totalUnits,
      totalValue: Math.round(totalValue * 100) / 100,
      lowCount,
      outCount,
      changedCount,
    };
  }, [products, costingMap]);

  const filteredAndSorted = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = products.filter((p) => {
      if (categoryFilter !== 'All' && (p.category || '').trim() !== categoryFilter) return false;
      const c = costingMap.get(p.id);
      if (quickFilter === 'out' && (c?.availableQty ?? 0) > 0) return false;
      if (quickFilter === 'low' && ((c?.availableQty ?? 0) <= 0 || (c?.availableQty ?? 0) > p.reorderLevel)) return false;
      if (quickFilter === 'price_changed' && !c?.hasRecentPriceChange) return false;
      if (!q) return true;
      return (
        p.brandName.toLowerCase().includes(q) ||
        (p.genericName || '').toLowerCase().includes(q) ||
        (p.sku || '').toLowerCase().includes(q) ||
        (p.barcode || '').toLowerCase().includes(q)
      );
    });

    list.sort((a, b) => {
      const ca = costingMap.get(a.id)!;
      const cb = costingMap.get(b.id)!;
      let cmp = 0;
      switch (sortKey) {
        case 'name':
          cmp = a.brandName.localeCompare(b.brandName);
          break;
        case 'stock':
          cmp = ca.availableQty - cb.availableQty;
          break;
        case 'latestBuy':
          cmp = ca.latestBuyingPrice - cb.latestBuyingPrice;
          break;
        case 'wac':
          cmp = ca.weightedAvgCost - cb.weightedAvgCost;
          break;
        case 'selling':
          cmp = ca.currentSellingPrice - cb.currentSellingPrice;
          break;
        case 'value':
          cmp = ca.totalInventoryValue - cb.totalInventoryValue;
          break;
        case 'profit':
          cmp = ca.potentialGrossProfitPerUnit - cb.potentialGrossProfitPerUnit;
          break;
        case 'change':
          cmp = (ca.recentPriceChangePct ?? 0) - (cb.recentPriceChangePct ?? 0);
          break;
      }
      return sortAsc ? cmp : -cmp;
    });
    return list;
  }, [products, costingMap, categoryFilter, quickFilter, search, sortKey, sortAsc]);

  const allPurchaseHistory = useMemo(
    () => buildUnifiedPurchaseHistory({ products, batches, priceHistory, suppliers }),
    [products, batches, priceHistory, suppliers]
  );

  const allSellingHistory = useMemo(
    () => buildUnifiedSellingHistory({ products, priceHistory }),
    [products, priceHistory]
  );

  const allMovements = useMemo(
    () => buildStockMovementLedger({ products, batches, sales, adjustments, suppliers }),
    [products, batches, sales, adjustments, suppliers]
  );

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc((prev) => !prev);
    else {
      setSortKey(key);
      setSortAsc(key === 'name');
    }
  };

  const handleExportCsv = () => {
    exportAdvancedInventoryCsv({
      storeName: settings.pharmacyName || 'Store',
      branchName: settings.branchName || 'Main Branch',
      industrySlug: industry.id,
      products: filteredAndSorted,
      costingMap,
      filterLabel: `Filter: ${quickFilter} · Category: ${categoryFilter}`,
    });
    onNotify('Exported inventory valuation report (CSV).', 'success');
  };

  const handleExportExcel = () => {
    exportAdvancedInventoryExcel({
      storeName: settings.pharmacyName || 'Store',
      branchName: settings.branchName || 'Main Branch',
      industryLabel: industry.label,
      products: filteredAndSorted,
      costingMap,
      purchaseHistory: allPurchaseHistory,
      sellingHistory: allSellingHistory,
      stockMovements: allMovements,
    });
    onNotify('Exported multi-sheet Excel inventory workbook (.xlsx).', 'success');
  };

  const branchName =
    activeBranchId === 'all'
      ? 'All Branches'
      : branches.find((b) => b.id === activeBranchId)?.name || settings.branchName || 'Main Branch';

  return (
    <div className="space-y-4">
      {/* KPI Dashboard Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          {
            label: 'Total Products',
            value: String(kpis.totalProducts),
            filter: 'all' as QuickFilter,
            tone: 'text-slate-900 dark:text-white',
          },
          {
            label: 'Units in Stock',
            value: formatQty(kpis.totalUnits),
            filter: 'all' as QuickFilter,
            tone: 'text-slate-900 dark:text-white',
          },
          {
            label: 'Inventory Valuation',
            value: formatKES(kpis.totalValue),
            filter: 'all' as QuickFilter,
            tone: 'text-blue-700 dark:text-blue-400',
          },
          {
            label: 'Running Low',
            value: String(kpis.lowCount),
            filter: 'low' as QuickFilter,
            tone: kpis.lowCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-700 dark:text-slate-300',
          },
          {
            label: 'Out of Stock',
            value: String(kpis.outCount),
            filter: 'out' as QuickFilter,
            tone: kpis.outCount > 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-700 dark:text-slate-300',
          },
          {
            label: 'Price Changes',
            value: String(kpis.changedCount),
            filter: 'price_changed' as QuickFilter,
            tone: kpis.changedCount > 0 ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-700 dark:text-slate-300',
          },
        ].map((card) => (
          <button
            key={card.label}
            type="button"
            onClick={() => {
              setQuickFilter(card.filter);
              setViewMode('stock');
            }}
            className={`text-left p-3.5 rounded-xl bg-white dark:bg-slate-900 border transition-all cursor-pointer ${
              quickFilter === card.filter && card.filter !== 'all'
                ? 'border-blue-500 ring-2 ring-blue-500/20'
                : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
              {card.label}
            </div>
            <div className={`text-base sm:text-lg font-extrabold font-mono-num mt-1 truncate ${card.tone}`}>
              {card.value}
            </div>
          </button>
        ))}
      </div>

      {/* Action Toolbar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex p-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setViewMode('stock')}
                className={`px-3 py-1.5 rounded-md cursor-pointer inline-flex items-center gap-1.5 ${
                  viewMode === 'stock'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Package className="w-3.5 h-3.5" /> Costing &amp; Stock
              </button>
              <button
                type="button"
                onClick={() => setViewMode('reports')}
                className={`px-3 py-1.5 rounded-md cursor-pointer inline-flex items-center gap-1.5 ${
                  viewMode === 'reports'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <BarChart3 className="w-3.5 h-3.5" /> Reports &amp; History
              </button>
            </div>

            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Weighted Average Costing · {branchName}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> Export Inventory (CSV)
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" /> Export Excel (.xlsx)
            </button>
            {canEdit && (
              <button
                type="button"
                onClick={() => {
                  setReceiveTarget(null);
                  setReceiveModalOpen(true);
                }}
                style={{ backgroundColor: industry.primaryHex }}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-white text-xs font-semibold hover:opacity-95 cursor-pointer"
              >
                <PackagePlus className="w-3.5 h-3.5" /> Receive Stock
              </button>
            )}
          </div>
        </div>

        {viewMode === 'stock' && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="relative flex-1 min-w-[200px] max-w-sm">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={`Search ${industry.itemNoun.toLowerCase()}, SKU, barcode…`}
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/40"
              />
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
            >
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat === 'All' ? 'All Categories' : cat}
                </option>
              ))}
            </select>

            <select
              value={quickFilter}
              onChange={(e) => setQuickFilter(e.target.value as QuickFilter)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
            >
              <option value="all">All Status</option>
              <option value="low">Running Low</option>
              <option value="out">Out of Stock</option>
              <option value="price_changed">Recent Price Changes</option>
            </select>
          </div>
        )}
      </div>

      {/* Main Content */}
      {viewMode === 'stock' ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs min-w-[920px]">
              <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                <tr>
                  {(
                    [
                      { key: 'name', label: 'Product', align: 'left' },
                      { key: 'stock', label: 'Available Stock', align: 'right' },
                      { key: 'latestBuy', label: 'Latest Buy / Unit', align: 'right' },
                      { key: 'wac', label: 'Weighted Avg Buy', align: 'right' },
                      { key: 'selling', label: 'Selling Price', align: 'right' },
                      { key: 'value', label: 'Total Inv. Value', align: 'right' },
                      { key: 'profit', label: 'Gross Profit / Unit', align: 'right' },
                    ] as Array<{ key: SortKey; label: string; align: 'left' | 'right' }>
                  ).map((col) => (
                    <th key={col.key} className={`py-3 px-3 ${col.align === 'right' ? 'text-right' : ''}`}>
                      <button
                        type="button"
                        onClick={() => toggleSort(col.key)}
                        className={`inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white cursor-pointer ${
                          col.align === 'right' ? 'flex-row-reverse' : ''
                        }`}
                      >
                        <span>{col.label}</span>
                        <ArrowUpDown className="w-3 h-3 opacity-60" />
                      </button>
                    </th>
                  ))}
                  <th className="py-3 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredAndSorted.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-slate-500">
                      <Package className="w-7 h-7 mx-auto mb-2 opacity-40" />
                      No products match the current filter.
                    </td>
                  </tr>
                ) : (
                  filteredAndSorted.map((prod) => {
                    const c = costingMap.get(prod.id)!;
                    const isOut = c.availableQty <= 0;
                    const isLow = !isOut && c.availableQty <= prod.reorderLevel;
                    return (
                      <tr
                        key={prod.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-2.5">
                            <div className="w-9 h-9 rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 shrink-0">
                              <ProductImage
                                product={prod}
                                industryId={industry.id}
                                objectFit="cover"
                                className="w-full h-full"
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() => setHistoryModalProduct(prod)}
                              className="text-left min-w-0 group cursor-pointer"
                            >
                              <div className="font-semibold text-slate-900 dark:text-slate-100 group-hover:underline truncate max-w-[180px]">
                                {prod.brandName}
                              </div>
                              <div className="text-[10px] text-slate-500 truncate max-w-[180px]">
                                {prod.sku} · {prod.category}
                              </div>
                            </button>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num whitespace-nowrap">
                          <span
                            className={`font-bold ${
                              isOut
                                ? 'text-red-600'
                                : isLow
                                ? 'text-amber-600'
                                : 'text-emerald-600 dark:text-emerald-400'
                            }`}
                          >
                            {formatQty(c.availableQty)} {prod.unitOfMeasure}
                          </span>
                          {(isOut || isLow) && (
                            <div className="text-[10px] flex items-center justify-end gap-0.5 text-amber-600">
                              <AlertTriangle className="w-2.5 h-2.5" />
                              {isOut ? 'Out of stock' : `Min ${prod.reorderLevel}`}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num whitespace-nowrap">
                          <div className="font-semibold">{formatKES(c.latestBuyingPrice)}</div>
                          {c.recentPriceChangePct !== null && (
                            <div
                              className={`text-[10px] inline-flex items-center gap-0.5 font-semibold ${
                                c.recentPriceChangePct > 0 ? 'text-red-600' : 'text-emerald-600'
                              }`}
                            >
                              {c.recentPriceChangePct > 0 ? (
                                <TrendingUp className="w-2.5 h-2.5" />
                              ) : (
                                <TrendingDown className="w-2.5 h-2.5" />
                              )}
                              {c.recentPriceChangePct > 0 ? '+' : ''}
                              {c.recentPriceChangePct.toFixed(1)}%
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num font-bold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                          {formatKES(c.weightedAvgCost)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num font-semibold whitespace-nowrap">
                          {formatKES(c.currentSellingPrice)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num font-semibold whitespace-nowrap">
                          {formatKES(c.totalInventoryValue)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num whitespace-nowrap">
                          <div
                            className={`font-bold ${
                              c.potentialGrossProfitPerUnit >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-red-600'
                            }`}
                          >
                            {formatKES(c.potentialGrossProfitPerUnit)}
                          </div>
                          <div className="text-[10px] text-slate-500">{c.potentialGrossMarginPct}% margin</div>
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            {canEdit && (
                              <>
                                <button
                                  type="button"
                                  title="Receive Stock"
                                  onClick={() => {
                                    setReceiveTarget(prod);
                                    setReceiveModalOpen(true);
                                  }}
                                  className="px-2 py-1 rounded-md text-[10px] font-semibold text-white cursor-pointer"
                                  style={{ backgroundColor: industry.primaryHex }}
                                >
                                  Receive
                                </button>
                                <button
                                  type="button"
                                  title="Update Selling Price"
                                  onClick={() => setPriceModalProduct(prod)}
                                  className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                >
                                  <Tag className="w-3 h-3" />
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              title="View Price History"
                              onClick={() => setHistoryModalProduct(prod)}
                              className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <History className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              title="View Stock Details"
                              onClick={() => onInspectProduct(prod)}
                              className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <Eye className="w-3 h-3" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* Reports Sub-View */
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap gap-1.5 bg-slate-50 dark:bg-slate-950">
            {(
              [
                { id: 'valuation', label: 'Stock Valuation' },
                { id: 'purchases', label: `Purchase Price History (${allPurchaseHistory.length})` },
                { id: 'selling', label: `Selling Price History (${allSellingHistory.length})` },
                { id: 'movements', label: `Stock Movement (${allMovements.length})` },
                { id: 'performance', label: 'Gross Profit Performance' },
              ] as const
            ).map((rt) => (
              <button
                key={rt.id}
                type="button"
                onClick={() => setReportTab(rt.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                  reportTab === rt.id
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs border border-slate-200 dark:border-slate-700'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {rt.label}
              </button>
            ))}
          </div>

          <div className="overflow-x-auto max-h-[520px]">
            {reportTab === 'valuation' && (
              <table className="w-full text-left border-collapse text-xs min-w-[720px]">
                <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400">
                  <tr>
                    <th className="py-2.5 px-4">Product</th>
                    <th className="py-2.5 px-3 text-right">Stock Qty</th>
                    <th className="py-2.5 px-3 text-right">WAC</th>
                    <th className="py-2.5 px-3 text-right">Cost Value</th>
                    <th className="py-2.5 px-3 text-right">Retail Value</th>
                    <th className="py-2.5 px-4 text-right">Potential Gross Profit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredAndSorted.map((p) => {
                    const c = costingMap.get(p.id)!;
                    const retailVal = c.availableQty * c.currentSellingPrice;
                    const estProfit = retailVal - c.totalInventoryValue;
                    return (
                      <tr key={p.id}>
                        <td className="py-2 px-4 font-semibold">{p.brandName}</td>
                        <td className="py-2 px-3 text-right font-mono-num">{c.availableQty}</td>
                        <td className="py-2 px-3 text-right font-mono-num">{formatKES(c.weightedAvgCost)}</td>
                        <td className="py-2 px-3 text-right font-mono-num font-bold">{formatKES(c.totalInventoryValue)}</td>
                        <td className="py-2 px-3 text-right font-mono-num">{formatKES(retailVal)}</td>
                        <td className="py-2 px-4 text-right font-mono-num font-bold text-emerald-600">{formatKES(estProfit)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {reportTab === 'purchases' && (
              <table className="w-full text-left border-collapse text-xs min-w-[740px]">
                <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400">
                  <tr>
                    <th className="py-2.5 px-4">Date</th>
                    <th className="py-2.5 px-3">Product</th>
                    <th className="py-2.5 px-3 text-right">Qty</th>
                    <th className="py-2.5 px-3 text-right">Buying Price</th>
                    <th className="py-2.5 px-3 text-right">Total Cost</th>
                    <th className="py-2.5 px-3">Supplier</th>
                    <th className="py-2.5 px-4">Reference</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {allPurchaseHistory.map((r) => (
                    <tr key={r.id}>
                      <td className="py-2 px-4 font-mono-num whitespace-nowrap">{r.timestampDisplay}</td>
                      <td className="py-2 px-3 font-semibold">{r.productName}</td>
                      <td className="py-2 px-3 text-right font-mono-num">{r.qtyPurchased}</td>
                      <td className="py-2 px-3 text-right font-mono-num font-bold">{formatKES(r.buyingPrice)}</td>
                      <td className="py-2 px-3 text-right font-mono-num">{formatKES(r.totalPurchaseCost)}</td>
                      <td className="py-2 px-3">{r.supplier}</td>
                      <td className="py-2 px-4 font-mono-num text-[11px]">{r.reference}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {reportTab === 'selling' && (
              <table className="w-full text-left border-collapse text-xs min-w-[660px]">
                <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400">
                  <tr>
                    <th className="py-2.5 px-4">Date</th>
                    <th className="py-2.5 px-3">Product</th>
                    <th className="py-2.5 px-3 text-right">Previous</th>
                    <th className="py-2.5 px-3 text-right">New Price</th>
                    <th className="py-2.5 px-3 text-right">Change</th>
                    <th className="py-2.5 px-4">By</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {allSellingHistory.map((r) => (
                    <tr key={r.id}>
                      <td className="py-2 px-4 font-mono-num whitespace-nowrap">{r.timestampDisplay}</td>
                      <td className="py-2 px-3 font-semibold">{r.productName}</td>
                      <td className="py-2 px-3 text-right font-mono-num">{formatKES(r.oldPrice)}</td>
                      <td className="py-2 px-3 text-right font-mono-num font-bold">{formatKES(r.newPrice)}</td>
                      <td className={`py-2 px-3 text-right font-mono-num font-semibold ${r.deltaKes >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                        {r.deltaKes > 0 ? '+' : ''}
                        {formatKES(r.deltaKes)}
                      </td>
                      <td className="py-2 px-4">{r.updatedBy}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {reportTab === 'movements' && (
              <table className="w-full text-left border-collapse text-xs min-w-[720px]">
                <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400">
                  <tr>
                    <th className="py-2.5 px-4">Date</th>
                    <th className="py-2.5 px-3">Product</th>
                    <th className="py-2.5 px-3">Type</th>
                    <th className="py-2.5 px-3 text-right">Qty Change</th>
                    <th className="py-2.5 px-3 text-right">Cost / Unit</th>
                    <th className="py-2.5 px-4">Reference</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {allMovements.slice(0, 200).map((r) => (
                    <tr key={r.id}>
                      <td className="py-2 px-4 font-mono-num whitespace-nowrap">{r.timestampDisplay}</td>
                      <td className="py-2 px-3 font-semibold">{r.productName}</td>
                      <td className="py-2 px-3">{r.movementType}</td>
                      <td className={`py-2 px-3 text-right font-mono-num font-bold ${r.qtyDelta > 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                        {r.qtyDelta > 0 ? `+${r.qtyDelta}` : r.qtyDelta}
                      </td>
                      <td className="py-2 px-3 text-right font-mono-num">
                        {r.unitCost !== null ? formatKES(r.unitCost) : '—'}
                      </td>
                      <td className="py-2 px-4 font-mono-num text-[11px]">{r.reference}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {reportTab === 'performance' && (
              <table className="w-full text-left border-collapse text-xs min-w-[700px]">
                <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400">
                  <tr>
                    <th className="py-2.5 px-4">Product</th>
                    <th className="py-2.5 px-3 text-right">Units Sold</th>
                    <th className="py-2.5 px-3 text-right">Revenue</th>
                    <th className="py-2.5 px-3 text-right">Historical COGS</th>
                    <th className="py-2.5 px-3 text-right">Realized Profit</th>
                    <th className="py-2.5 px-4 text-right">Margin %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredAndSorted.map((p) => {
                    const c = costingMap.get(p.id)!;
                    const margin = c.salesRevenue > 0 ? (c.realizedGrossProfit / c.salesRevenue) * 100 : 0;
                    return (
                      <tr key={p.id}>
                        <td className="py-2 px-4 font-semibold">{p.brandName}</td>
                        <td className="py-2 px-3 text-right font-mono-num">{c.unitsSold}</td>
                        <td className="py-2 px-3 text-right font-mono-num">{formatKES(c.salesRevenue)}</td>
                        <td className="py-2 px-3 text-right font-mono-num">{formatKES(c.salesCogs)}</td>
                        <td className={`py-2 px-3 text-right font-mono-num font-bold ${c.realizedGrossProfit >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                          {formatKES(c.realizedGrossProfit)}
                        </td>
                        <td className="py-2 px-4 text-right font-mono-num">{margin.toFixed(1)}%</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* Modals */}
      {receiveModalOpen && (
        <ReceiveStockCostingModal
          open={receiveModalOpen}
          initialProduct={receiveTarget}
          products={products}
          batches={batches}
          priceHistory={priceHistory}
          suppliers={suppliers}
          branches={branches}
          activeBranchId={activeBranchId}
          settings={settings}
          staff={staff}
          isOffline={isOffline}
          onClose={() => {
            setReceiveModalOpen(false);
            setReceiveTarget(null);
          }}
          onNotify={onNotify}
        />
      )}

      {priceModalProduct && (
        <UpdateSellingPriceModal
          open={Boolean(priceModalProduct)}
          product={priceModalProduct}
          batches={batches}
          priceHistory={priceHistory}
          settings={settings}
          staff={staff}
          activeBranchId={activeBranchId}
          isOffline={isOffline}
          onClose={() => setPriceModalProduct(null)}
          onNotify={onNotify}
        />
      )}

      {historyModalProduct && (
        <ProductPriceHistoryModal
          open={Boolean(historyModalProduct)}
          product={historyModalProduct}
          batches={batches}
          priceHistory={priceHistory}
          sales={sales}
          adjustments={adjustments}
          suppliers={suppliers}
          settings={settings}
          canEdit={canEdit}
          onReceiveStock={(prod) => {
            setHistoryModalProduct(null);
            setReceiveTarget(prod);
            setReceiveModalOpen(true);
          }}
          onUpdateSellingPrice={(prod) => {
            setHistoryModalProduct(null);
            setPriceModalProduct(prod);
          }}
          onClose={() => setHistoryModalProduct(null)}
        />
      )}
    </div>
  );
};
