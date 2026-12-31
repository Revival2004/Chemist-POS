import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpDown,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  Package,
  Search,
  ShoppingBag,
} from 'lucide-react';
import { ExpiryBucketItem, ProductPerformanceRow, ReportsSnapshot } from '../../lib/analyticsEngine';
import {
  formatKES,
  formatTimestamp,
  matchesBranchFilter,
  matchesMedicineQuery,
  parseTimestamp,
  toLocalDateKey,
} from '../../lib/clinical';
import {
  BranchTransfer,
  InventoryBatch,
  Product,
  Sale,
  StockAdjustment,
} from '../../types/pharmacy';
import { ProductImage } from '../ProductMedia';

type ProductSubMode =
  | 'all'
  | 'top10'
  | 'top20'
  | 'least'
  | 'revenue'
  | 'profit'
  | 'margin'
  | 'slow'
  | 'zero'
  | 'declining';

type ProductSortKey =
  | 'name_asc'
  | 'name_desc'
  | 'date_desc'
  | 'date_asc'
  | 'profit_desc'
  | 'profit_asc'
  | 'revenue_desc'
  | 'units_desc'
  | 'margin_desc'
  | 'stock_asc';

interface ProductPerformanceTabProps {
  snapshot: ReportsSnapshot;
  salesFiltered?: Sale[];
  batches?: InventoryBatch[];
  adjustments?: StockAdjustment[];
  branchTransfers?: BranchTransfer[];
  activeBranchId?: string;
  onInspectProduct?: (product: Product) => void;
  onExportProductsCsv: () => void;
}

interface ProductLineSaleEntry {
  saleId: string;
  receiptNumber: string;
  branchName: string;
  cashierName: string;
  dateMs: number;
  dateLabel: string;
  qty: number;
  revenue: number;
  cogs: number;
  profit: number;
}

export const ProductPerformanceTab: React.FC<ProductPerformanceTabProps> = ({
  snapshot,
  salesFiltered = [],
  batches = [],
  adjustments = [],
  branchTransfers = [],
  activeBranchId = 'all',
  onInspectProduct,
  onExportProductsCsv,
}) => {
  const [mode, setMode] = useState<ProductSubMode>('all');
  const [sortBy, setSortBy] = useState<ProductSortKey>('name_asc');
  const [search, setSearch] = useState('');
  const [expandedProductIds, setExpandedProductIds] = useState<Record<string, boolean>>({});

  const toggleExpanded = (id: string) => {
    setExpandedProductIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  // Pre-compute per-product line sales, last sold date, and branch totals from active filtered sales
  const productDetailIndex = useMemo(() => {
    const batchCostMap = new Map<string, number>();
    for (const b of batches) {
      batchCostMap.set(b.id, Number(b.costPrice || 0));
    }

    const salesByProd = new Map<string, ProductLineSaleEntry[]>();
    const lastSoldByProd = new Map<string, { ms: number; dateStr: string }>();
    const branchStatsByProd = new Map<
      string,
      Map<string, { branchName: string; units: number; revenue: number; profit: number }>
    >();

    for (const s of salesFiltered) {
      if (s.status === 'refunded') continue;
      const dt = parseTimestamp(s.createdAt);
      const ms = dt ? dt.getTime() : 0;
      const dateStr = dt ? toLocalDateKey(dt) : '—';
      const dateLabel = formatTimestamp(s.createdAt);
      const brName = s.branchName || 'Main Branch';

      for (const item of s.items || []) {
        const pid = item.productId;
        if (!pid) continue;
        const qty = Number(item.qty || 0);
        const revenue = Number(item.lineTotal || (item.unitPrice || 0) * qty);
        const unitCost =
          Number(item.costPrice || 0) > 0
            ? Number(item.costPrice)
            : Number(batchCostMap.get(item.batchId) || 0);
        const cogs = unitCost * qty;
        const profit = revenue - cogs;

        const list = salesByProd.get(pid) || [];
        list.push({
          saleId: s.id,
          receiptNumber: s.receiptNumber,
          branchName: brName,
          cashierName: s.cashierName || '—',
          dateMs: ms,
          dateLabel,
          qty,
          revenue,
          cogs,
          profit,
        });
        salesByProd.set(pid, list);

        const prevLast = lastSoldByProd.get(pid);
        if (!prevLast || ms > prevLast.ms) {
          lastSoldByProd.set(pid, { ms, dateStr });
        }

        const brMap = branchStatsByProd.get(pid) || new Map();
        const curBr = brMap.get(brName) || { branchName: brName, units: 0, revenue: 0, profit: 0 };
        curBr.units += qty;
        curBr.revenue += revenue;
        curBr.profit += profit;
        brMap.set(brName, curBr);
        branchStatsByProd.set(pid, brMap);
      }
    }

    // Sort each product's sale lines newest first
    salesByProd.forEach((arr) => arr.sort((a, b) => b.dateMs - a.dateMs));

    const batchesByProd = new Map<string, InventoryBatch[]>();
    for (const b of batches) {
      if (!matchesBranchFilter(b.branchId, activeBranchId)) continue;
      const list = batchesByProd.get(b.productId) || [];
      list.push(b);
      batchesByProd.set(b.productId, list);
    }
    batchesByProd.forEach((arr) => arr.sort((a, b) => a.expiryDate.localeCompare(b.expiryDate)));

    const adjByProd = new Map<string, StockAdjustment[]>();
    for (const a of adjustments) {
      if (!matchesBranchFilter(a.branchId, activeBranchId)) continue;
      const list = adjByProd.get(a.productId) || [];
      list.push(a);
      adjByProd.set(a.productId, list);
    }

    const trfByProd = new Map<string, BranchTransfer[]>();
    for (const tr of branchTransfers) {
      const list = trfByProd.get(tr.productId) || [];
      list.push(tr);
      trfByProd.set(tr.productId, list);
    }

    return {
      salesByProd,
      lastSoldByProd,
      branchStatsByProd,
      batchesByProd,
      adjByProd,
      trfByProd,
    };
  }, [salesFiltered, batches, adjustments, branchTransfers, activeBranchId]);

  const baseRows: ProductPerformanceRow[] = useMemo(() => {
    const pp = snapshot.productPerformance;
    switch (mode) {
      case 'all':
        return pp.all;
      case 'top10':
        return pp.top10ByUnits;
      case 'top20':
        return pp.top20ByUnits;
      case 'least':
        return pp.leastSelling;
      case 'revenue':
        return pp.highestRevenue;
      case 'profit':
        return pp.highestProfit;
      case 'margin':
        return pp.highestMargin;
      case 'slow':
        return pp.slowMoving;
      case 'zero':
        return pp.zeroSales;
      case 'declining':
        return pp.decliningSales;
      default:
        return pp.all;
    }
  }, [snapshot.productPerformance, mode]);

  const rows = useMemo(() => {
    const filtered = search.trim()
      ? baseRows.filter((r) => matchesMedicineQuery(r.product, search))
      : [...baseRows];

    filtered.sort((a, b) => {
      switch (sortBy) {
        case 'name_asc':
          return a.product.brandName.localeCompare(b.product.brandName);
        case 'name_desc':
          return b.product.brandName.localeCompare(a.product.brandName);
        case 'date_desc': {
          const am = productDetailIndex.lastSoldByProd.get(a.product.id)?.ms || 0;
          const bm = productDetailIndex.lastSoldByProd.get(b.product.id)?.ms || 0;
          return bm - am || a.product.brandName.localeCompare(b.product.brandName);
        }
        case 'date_asc': {
          const am = productDetailIndex.lastSoldByProd.get(a.product.id)?.ms || Number.MAX_SAFE_INTEGER;
          const bm = productDetailIndex.lastSoldByProd.get(b.product.id)?.ms || Number.MAX_SAFE_INTEGER;
          return am - bm || a.product.brandName.localeCompare(b.product.brandName);
        }
        case 'profit_desc':
          return b.grossProfit - a.grossProfit || a.product.brandName.localeCompare(b.product.brandName);
        case 'profit_asc':
          return a.grossProfit - b.grossProfit || a.product.brandName.localeCompare(b.product.brandName);
        case 'revenue_desc':
          return b.revenue - a.revenue || a.product.brandName.localeCompare(b.product.brandName);
        case 'units_desc':
          return b.unitsSold - a.unitsSold || a.product.brandName.localeCompare(b.product.brandName);
        case 'margin_desc':
          return b.marginPct - a.marginPct || b.grossProfit - a.grossProfit;
        case 'stock_asc':
          return a.sellableStock - b.sellableStock || a.product.brandName.localeCompare(b.product.brandName);
        default:
          return 0;
      }
    });

    return filtered;
  }, [baseRows, search, sortBy, productDetailIndex]);

  const toggleColumnSort = (col: 'name' | 'date' | 'profit' | 'revenue' | 'units' | 'margin' | 'stock') => {
    setSortBy((prev) => {
      if (col === 'name') return prev === 'name_asc' ? 'name_desc' : 'name_asc';
      if (col === 'date') return prev === 'date_desc' ? 'date_asc' : 'date_desc';
      if (col === 'profit') return prev === 'profit_desc' ? 'profit_asc' : 'profit_desc';
      if (col === 'revenue') return 'revenue_desc';
      if (col === 'units') return 'units_desc';
      if (col === 'margin') return 'margin_desc';
      return 'stock_asc';
    });
  };

  const modeTabs: Array<{ id: ProductSubMode; label: string; count: number }> = [
    { id: 'all', label: 'All Products', count: snapshot.productPerformance.all.length },
    { id: 'top10', label: 'Top 10', count: snapshot.productPerformance.top10ByUnits.length },
    { id: 'top20', label: 'Top 20', count: snapshot.productPerformance.top20ByUnits.length },
    { id: 'profit', label: 'Highest Profit', count: snapshot.productPerformance.highestProfit.length },
    { id: 'revenue', label: 'Highest Revenue', count: snapshot.productPerformance.highestRevenue.length },
    { id: 'margin', label: 'Highest Margin %', count: snapshot.productPerformance.highestMargin.length },
    { id: 'least', label: 'Least Selling', count: snapshot.productPerformance.leastSelling.length },
    { id: 'slow', label: 'Slow-Moving', count: snapshot.productPerformance.slowMoving.length },
    { id: 'zero', label: 'Zero Sales', count: snapshot.productPerformance.zeroSales.length },
    { id: 'declining', label: 'Declining Sales', count: snapshot.productPerformance.decliningSales.length },
  ];

  const renderExpandedDetail = (row: ProductPerformanceRow) => {
    const pid = row.product.id;
    const saleLines = productDetailIndex.salesByProd.get(pid) || [];
    const brList = Array.from(productDetailIndex.branchStatsByProd.get(pid)?.values() || []).sort(
      (a, b) => b.profit - a.profit
    );
    const prodBatches = productDetailIndex.batchesByProd.get(pid) || [];
    const prodAdj = productDetailIndex.adjByProd.get(pid) || [];
    const prodTrf = productDetailIndex.trfByProd.get(pid) || [];
    const avgUnitPrice = row.unitsSold > 0 ? row.revenue / row.unitsSold : row.product.defaultSellingPrice;

    return (
      <div className="p-4 sm:p-5 space-y-4 bg-[#F8FAFC] dark:bg-slate-950/70 border-t border-[#E5EAF0] dark:border-slate-800">
        {/* Product Profit & Key Metrics Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#102A43] dark:text-slate-100">
              {row.product.brandName} — Full Product Report
            </h4>
            <p className="text-[11px] text-[#64748B] dark:text-slate-400">
              SKU: <span className="font-mono-num">{row.product.sku}</span> · {row.product.category} · {snapshot.period.label}
            </p>
          </div>
          {onInspectProduct && (
            <button
              type="button"
              onClick={() => onInspectProduct(row.product)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 text-[#1565C0] dark:text-blue-400 text-[11px] font-semibold rounded-lg cursor-pointer whitespace-nowrap"
            >
              <ExternalLink className="w-3 h-3" />
              Open Full Item Card
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 text-xs">
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-xl p-3">
            <div className="text-[10px] font-bold uppercase text-[#64748B] dark:text-slate-400">Product Profit</div>
            <div className="font-mono-num text-sm font-extrabold text-[#16A36A] dark:text-emerald-400 mt-0.5">
              {formatKES(row.grossProfit)}
            </div>
            <div className="text-[10px] text-[#64748B] font-mono-num">{row.marginPct.toFixed(1)}% margin</div>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-xl p-3">
            <div className="text-[10px] font-bold uppercase text-[#64748B] dark:text-slate-400">Revenue</div>
            <div className="font-mono-num text-sm font-extrabold text-[#1565C0] dark:text-blue-400 mt-0.5">
              {formatKES(row.revenue)}
            </div>
            <div className="text-[10px] text-[#64748B] font-mono-num">Avg {formatKES(avgUnitPrice)}/u</div>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-xl p-3">
            <div className="text-[10px] font-bold uppercase text-[#64748B] dark:text-slate-400">Cost (COGS)</div>
            <div className="font-mono-num text-sm font-extrabold text-[#102A43] dark:text-slate-100 mt-0.5">
              {formatKES(row.cogs)}
            </div>
            <div className="text-[10px] text-[#64748B]">Batch cost basis</div>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-xl p-3">
            <div className="text-[10px] font-bold uppercase text-[#64748B] dark:text-slate-400">Units Sold</div>
            <div className="font-mono-num text-sm font-extrabold text-[#102A43] dark:text-slate-100 mt-0.5">
              {row.unitsSold}
            </div>
            <div className={`text-[10px] font-mono-num font-semibold ${row.unitsDelta > 0 ? 'text-[#16A36A]' : row.unitsDelta < 0 ? 'text-[#E5484D]' : 'text-[#64748B]'}`}>
              {row.unitsDelta > 0 ? `+${row.unitsDelta}` : row.unitsDelta} vs prior
            </div>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-xl p-3">
            <div className="text-[10px] font-bold uppercase text-[#64748B] dark:text-slate-400">Stock Left</div>
            <div className={`font-mono-num text-sm font-extrabold mt-0.5 ${row.sellableStock === 0 ? 'text-[#E5484D]' : row.sellableStock <= row.product.reorderLevel ? 'text-[#B45309]' : 'text-[#16A36A]'}`}>
              {row.sellableStock}
            </div>
            <div className="text-[10px] text-[#64748B] font-mono-num">Min {row.product.reorderLevel}</div>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-xl p-3">
            <div className="text-[10px] font-bold uppercase text-[#64748B] dark:text-slate-400">Velocity / Cover</div>
            <div className="font-mono-num text-sm font-extrabold text-[#102A43] dark:text-slate-100 mt-0.5">
              {row.avgDailySales.toFixed(1)}/d
            </div>
            <div className="text-[10px] text-[#64748B] font-mono-num">
              {row.daysOfCover !== null ? `${row.daysOfCover}d cover` : 'No forecast'}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Sales By Date Under This Product */}
          <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase text-[#102A43] dark:text-slate-200">
                Sales History By Date ({saleLines.length})
              </span>
              <span className="text-[10px] text-[#64748B] dark:text-slate-400">Newest first</span>
            </div>
            {saleLines.length === 0 ? (
              <div className="p-4 text-[11px] text-[#64748B] dark:text-slate-400">
                No sales recorded for this product in {snapshot.period.label}.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-56 overflow-y-auto">
                <table className="w-full text-left border-collapse text-[11px]">
                  <thead>
                    <tr className="bg-[#F4F7FB] dark:bg-slate-950 border-b border-[#E5EAF0] dark:border-slate-800 text-[#64748B] dark:text-slate-400 font-bold uppercase">
                      <th className="py-2 px-3">Date &amp; Receipt</th>
                      <th className="py-2 px-3">Branch / Staff</th>
                      <th className="py-2 px-2 text-right">Qty</th>
                      <th className="py-2 px-3 text-right">Revenue</th>
                      <th className="py-2 px-3 text-right">Profit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                    {saleLines.slice(0, 40).map((sl, idx) => (
                      <tr key={`${sl.saleId}-${idx}`}>
                        <td className="py-2 px-3">
                          <div className="font-mono-num font-semibold text-[#102A43] dark:text-slate-100">{sl.receiptNumber}</div>
                          <div className="text-[10px] text-[#64748B] dark:text-slate-400">{sl.dateLabel}</div>
                        </td>
                        <td className="py-2 px-3 text-[#64748B] dark:text-slate-300">
                          <div>{sl.branchName}</div>
                          <div className="text-[10px]">{sl.cashierName}</div>
                        </td>
                        <td className="py-2 px-2 text-right font-mono-num font-bold text-[#102A43] dark:text-slate-100">{sl.qty}</td>
                        <td className="py-2 px-3 text-right font-mono-num text-[#1565C0] dark:text-blue-400">{formatKES(sl.revenue)}</td>
                        <td className="py-2 px-3 text-right font-mono-num font-bold text-[#16A36A] dark:text-emerald-400">{formatKES(sl.profit)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Branch Breakdown, Batches & Adjustments */}
          <div className="lg:col-span-5 space-y-3">
            {brList.length > 0 && (
              <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="px-3.5 py-2 border-b border-[#E5EAF0] dark:border-slate-800 text-[11px] font-bold uppercase text-[#102A43] dark:text-slate-200">
                  Profit By Branch
                </div>
                <div className="divide-y divide-[#E5EAF0] dark:divide-slate-800 text-[11px]">
                  {brList.map((br) => (
                    <div key={br.branchName} className="px-3.5 py-2 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-[#102A43] dark:text-slate-100">{br.branchName}</div>
                        <div className="text-[10px] text-[#64748B] font-mono-num">{br.units} units · Rev {formatKES(br.revenue)}</div>
                      </div>
                      <div className="font-mono-num font-bold text-[#16A36A] dark:text-emerald-400">
                        {formatKES(br.profit)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="px-3.5 py-2 border-b border-[#E5EAF0] dark:border-slate-800 text-[11px] font-bold uppercase text-[#102A43] dark:text-slate-200">
                Stock Batches ({prodBatches.length})
              </div>
              {prodBatches.length === 0 ? (
                <div className="p-3 text-[11px] text-[#64748B] dark:text-slate-400">No batches recorded.</div>
              ) : (
                <div className="divide-y divide-[#E5EAF0] dark:divide-slate-800 text-[11px] max-h-36 overflow-y-auto">
                  {prodBatches.map((bt) => (
                    <div key={bt.id} className="px-3.5 py-2 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-mono-num font-semibold text-[#102A43] dark:text-slate-100">
                          {bt.batchNumber} · <span className="font-normal text-[#64748B]">Exp {bt.expiryDate}</span>
                        </div>
                        <div className="text-[10px] text-[#64748B] dark:text-slate-400">
                          Cost {formatKES(bt.costPrice)} · Sell {formatKES(bt.sellingPrice)}
                        </div>
                      </div>
                      <div className="font-mono-num font-bold text-[#102A43] dark:text-slate-100">
                        {bt.qtyRemaining} / {bt.qtyReceived}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {(prodAdj.length > 0 || prodTrf.length > 0) && (
              <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="px-3.5 py-2 border-b border-[#E5EAF0] dark:border-slate-800 text-[11px] font-bold uppercase text-[#102A43] dark:text-slate-200">
                  Adjustments &amp; Transfers ({prodAdj.length + prodTrf.length})
                </div>
                <div className="divide-y divide-[#E5EAF0] dark:divide-slate-800 text-[11px] max-h-32 overflow-y-auto">
                  {prodAdj.slice(0, 6).map((adj) => (
                    <div key={adj.id} className="px-3.5 py-2 flex items-center justify-between gap-2">
                      <span className="capitalize text-[#64748B] dark:text-slate-300">
                        {adj.reason.replace(/_/g, ' ')} ({adj.batchNumber})
                      </span>
                      <span className={`font-mono-num font-bold ${adj.qtyDelta < 0 ? 'text-[#E5484D]' : 'text-[#16A36A]'}`}>
                        {adj.qtyDelta > 0 ? `+${adj.qtyDelta}` : adj.qtyDelta}
                      </span>
                    </div>
                  ))}
                  {prodTrf.slice(0, 4).map((tr) => (
                    <div key={tr.id} className="px-3.5 py-2 flex items-center justify-between gap-2">
                      <span className="text-[#64748B] dark:text-slate-300 truncate">
                        {tr.fromBranchName} → {tr.toBranchName}
                      </span>
                      <span className="font-mono-num font-bold text-[#1565C0] dark:text-blue-400">
                        {tr.qtyTransferred}u
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
      <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
              Product Reports &amp; Profitability Analysis
            </h3>
            <p className="text-[11px] text-[#64748B] dark:text-slate-400">
              Sort by product name or date, then tap any product to view its profit, sales, batches, and branch report underneath
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search product or SKU…"
                className="pl-8 pr-3 py-1.5 text-xs bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1565C0]"
              />
            </div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-xs">
              <ArrowUpDown className="w-3.5 h-3.5 text-[#1565C0]" />
              <select
                aria-label="Sort product reports"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as ProductSortKey)}
                className="bg-transparent text-xs font-semibold text-[#102A43] dark:text-slate-100 focus:outline-none cursor-pointer"
              >
                <option value="name_asc" className="dark:bg-slate-900">Product Name (A → Z)</option>
                <option value="name_desc" className="dark:bg-slate-900">Product Name (Z → A)</option>
                <option value="date_desc" className="dark:bg-slate-900">Last Sold Date (Newest)</option>
                <option value="date_asc" className="dark:bg-slate-900">Last Sold Date (Oldest)</option>
                <option value="profit_desc" className="dark:bg-slate-900">Gross Profit (Highest)</option>
                <option value="profit_asc" className="dark:bg-slate-900">Gross Profit (Lowest)</option>
                <option value="revenue_desc" className="dark:bg-slate-900">Revenue (Highest)</option>
                <option value="units_desc" className="dark:bg-slate-900">Units Sold (Highest)</option>
                <option value="margin_desc" className="dark:bg-slate-900">Margin % (Highest)</option>
                <option value="stock_asc" className="dark:bg-slate-900">Stock Left (Lowest)</option>
              </select>
            </div>
            <button
              type="button"
              onClick={onExportProductsCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-[#E5EAF0] dark:border-slate-700 text-[#102A43] dark:text-slate-100 text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-[#1565C0]" />
              Product CSV
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {modeTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setMode(t.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                mode === t.id
                  ? 'bg-[#1565C0] text-white'
                  : 'bg-[#F4F7FB] dark:bg-slate-800 text-[#64748B] dark:text-slate-300 hover:text-[#102A43] dark:hover:text-white'
              }`}
            >
              {t.label}{' '}
              <span className={`ml-1 font-mono-num text-[10px] ${mode === t.id ? 'text-blue-100' : 'opacity-75'}`}>
                ({t.count})
              </span>
            </button>
          ))}
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="p-10 text-center text-xs text-[#64748B] dark:text-slate-400">
          No products match this performance segment and filter.
        </div>
      ) : (
        <>
          {/* Mobile Friendly Stacked Cards */}
          <div className="md:hidden divide-y divide-[#E5EAF0] dark:divide-slate-800">
            {rows.map((row) => {
              const expanded = Boolean(expandedProductIds[row.product.id]);
              const lastDate = productDetailIndex.lastSoldByProd.get(row.product.id)?.dateStr || '—';
              return (
                <div key={row.product.id}>
                  <button
                    type="button"
                    onClick={() => toggleExpanded(row.product.id)}
                    className="w-full text-left p-4 flex items-start justify-between gap-3 cursor-pointer hover:bg-blue-50/40 dark:hover:bg-blue-950/20"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2">
                        {expanded ? (
                          <ChevronDown className="w-4 h-4 text-[#1565C0] shrink-0" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-[#64748B] shrink-0" />
                        )}
                        <span className="font-bold text-sm text-[#102A43] dark:text-slate-100 truncate">
                          {row.product.brandName}
                        </span>
                      </div>
                      <div className="pl-6 text-[11px] text-[#64748B] dark:text-slate-400 font-mono-num">
                        Last sold: {lastDate} · {row.unitsSold} sold · Stock: {row.sellableStock}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="font-mono-num text-sm font-extrabold text-[#16A36A] dark:text-emerald-400">
                        {formatKES(row.grossProfit)}
                      </div>
                      <div className="font-mono-num text-[10px] text-[#64748B] dark:text-slate-400">
                        {row.marginPct.toFixed(1)}% margin
                      </div>
                    </div>
                  </button>
                  {expanded && renderExpandedDetail(row)}
                </div>
              );
            })}
          </div>

          {/* Desktop Sortable Table with Expandable Product Reports */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold uppercase text-[#64748B] dark:text-slate-400">
                  <th className="py-2.5 px-3 w-8"></th>
                  <th className="py-2.5 px-3">
                    <button type="button" onClick={() => toggleColumnSort('name')} className="inline-flex items-center gap-1 hover:text-[#102A43] dark:hover:text-white cursor-pointer uppercase">
                      Product Name
                      {sortBy === 'name_asc' ? ' ↑' : sortBy === 'name_desc' ? ' ↓' : ''}
                    </button>
                  </th>
                  <th className="py-2.5 px-3">
                    <button type="button" onClick={() => toggleColumnSort('date')} className="inline-flex items-center gap-1 hover:text-[#102A43] dark:hover:text-white cursor-pointer uppercase whitespace-nowrap">
                      Last Sold Date
                      {sortBy === 'date_desc' ? ' ↓' : sortBy === 'date_asc' ? ' ↑' : ''}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 text-right">
                    <button type="button" onClick={() => toggleColumnSort('units')} className="inline-flex items-center gap-1 hover:text-[#102A43] dark:hover:text-white cursor-pointer uppercase">
                      Units{sortBy === 'units_desc' ? ' ↓' : ''}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 text-right">vs Prior</th>
                  <th className="py-2.5 px-3 text-right">
                    <button type="button" onClick={() => toggleColumnSort('revenue')} className="inline-flex items-center gap-1 hover:text-[#102A43] dark:hover:text-white cursor-pointer uppercase">
                      Revenue{sortBy === 'revenue_desc' ? ' ↓' : ''}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 text-right">COGS</th>
                  <th className="py-2.5 px-3 text-right">
                    <button type="button" onClick={() => toggleColumnSort('profit')} className="inline-flex items-center gap-1 hover:text-[#102A43] dark:hover:text-white cursor-pointer uppercase">
                      Profit{sortBy === 'profit_desc' ? ' ↓' : sortBy === 'profit_asc' ? ' ↑' : ''}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 text-right">
                    <button type="button" onClick={() => toggleColumnSort('margin')} className="inline-flex items-center gap-1 hover:text-[#102A43] dark:hover:text-white cursor-pointer uppercase">
                      Margin %{sortBy === 'margin_desc' ? ' ↓' : ''}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 text-right">
                    <button type="button" onClick={() => toggleColumnSort('stock')} className="inline-flex items-center gap-1 hover:text-[#102A43] dark:hover:text-white cursor-pointer uppercase">
                      Stock{sortBy === 'stock_asc' ? ' ↑' : ''}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                {rows.map((row) => {
                  const expanded = Boolean(expandedProductIds[row.product.id]);
                  const lastDate = productDetailIndex.lastSoldByProd.get(row.product.id)?.dateStr || '—';
                  return (
                    <React.Fragment key={row.product.id}>
                      <tr
                        onClick={() => toggleExpanded(row.product.id)}
                        className={`cursor-pointer transition-colors ${
                          expanded
                            ? 'bg-blue-50/70 dark:bg-blue-950/35'
                            : 'hover:bg-blue-50/40 dark:hover:bg-blue-950/20'
                        }`}
                      >
                        <td className="py-2.5 px-3 text-[#64748B]">
                          {expanded ? (
                            <ChevronDown className="w-4 h-4 text-[#1565C0]" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-3">
                            <ProductImage
                              product={row.product}
                              objectFit="contain"
                              className="w-8 h-8 rounded-lg border border-[#E5EAF0] dark:border-slate-700 bg-[#F4F7FB] dark:bg-slate-800 p-0.5 shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="font-semibold text-[#102A43] dark:text-slate-100 truncate">
                                {row.product.brandName}
                              </div>
                              <div className="text-[11px] text-[#64748B] dark:text-slate-400 truncate">
                                {row.product.genericName}
                                {row.product.category ? ` · ${row.product.category}` : ''}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono-num text-[#64748B] dark:text-slate-300 whitespace-nowrap">
                          {lastDate}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num tabular-nums font-bold text-[#102A43] dark:text-slate-100">
                          {row.unitsSold}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-mono-num tabular-nums font-semibold ${
                            row.unitsDelta > 0
                              ? 'text-[#16A36A] dark:text-emerald-400'
                              : row.unitsDelta < 0
                              ? 'text-[#E5484D]'
                              : 'text-[#64748B]'
                          }`}
                        >
                          {row.unitsDelta > 0 ? `+${row.unitsDelta}` : row.unitsDelta}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num tabular-nums font-semibold text-[#1565C0] dark:text-blue-400">
                          {formatKES(row.revenue)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num tabular-nums text-[#64748B] dark:text-slate-400">
                          {formatKES(row.cogs)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num tabular-nums font-bold text-[#16A36A] dark:text-emerald-400">
                          {formatKES(row.grossProfit)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num tabular-nums font-semibold text-[#102A43] dark:text-slate-200">
                          {row.marginPct.toFixed(1)}%
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-mono-num tabular-nums font-bold ${
                            row.sellableStock === 0
                              ? 'text-[#E5484D]'
                              : row.sellableStock <= row.product.reorderLevel
                              ? 'text-[#B45309] dark:text-amber-400'
                              : 'text-[#16A36A] dark:text-emerald-400'
                          }`}
                        >
                          {row.sellableStock}
                        </td>
                      </tr>
                      {expanded && (
                        <tr>
                          <td colSpan={10} className="p-0">
                            {renderExpandedDetail(row)}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};

interface InventoryAndExpiryTabProps {
  snapshot: ReportsSnapshot;
  canCreatePo: boolean;
  onInspectProduct?: (product: Product) => void;
  onCreatePurchaseOrderFromRestock?: (
    items: Array<{
      productId: string;
      productName: string;
      qtyOrdered: number;
      unitCost: number;
      supplierId?: string;
    }>
  ) => void;
  onExportInventoryCsv: () => void;
}

export const InventoryAndExpiryTab: React.FC<InventoryAndExpiryTabProps> = ({
  snapshot,
  canCreatePo,
  onInspectProduct,
  onCreatePurchaseOrderFromRestock,
  onExportInventoryCsv,
}) => {
  const [expiryBucket, setExpiryBucket] = useState<'30' | '60' | '90' | 'expired'>('30');
  const { inventoryReport, restockSuggestions } = snapshot;

  const activeExpiryItems: ExpiryBucketItem[] =
    expiryBucket === '30'
      ? inventoryReport.expiring30
      : expiryBucket === '60'
      ? inventoryReport.expiring60
      : expiryBucket === '90'
      ? inventoryReport.expiring90
      : inventoryReport.expiredBatches;

  return (
    <div className="space-y-6">
      {/* Stock Valuation Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400">Active SKUs / Units</div>
          <div className="font-mono-num text-xl font-extrabold text-[#102A43] dark:text-white mt-1">
            {inventoryReport.activeSkus}{' '}
            <span className="text-xs font-semibold text-[#64748B]">
              ({inventoryReport.sellableUnits.toLocaleString('en-KE')} u)
            </span>
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400">Stock Valuation (Cost)</div>
          <div className="font-mono-num text-xl font-extrabold text-[#102A43] dark:text-white mt-1">
            {formatKES(inventoryReport.costValuation)}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400">Stock Valuation (Retail)</div>
          <div className="font-mono-num text-xl font-extrabold text-[#1565C0] dark:text-blue-400 mt-1">
            {formatKES(inventoryReport.retailValuation)}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400">Projected Margin</div>
          <div className="font-mono-num text-xl font-extrabold text-[#16A36A] dark:text-emerald-400 mt-1">
            {formatKES(inventoryReport.potentialMargin)}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400">Low / Out-of-Stock</div>
          <div className="font-mono-num text-xl font-extrabold text-[#E5484D] mt-1">
            {inventoryReport.lowStockProducts.length} / {inventoryReport.outOfStockProducts.length}
          </div>
        </div>
      </div>

      {/* Expiry Risk Buckets + Automated Restock Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100 flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#F5A623]" />
                Expiry Risk Buckets
              </h3>
              <button
                type="button"
                onClick={onExportInventoryCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 text-xs font-semibold rounded-lg text-[#102A43] dark:text-slate-100 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[#1565C0]" />
                Valuation CSV
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: '30', label: '≤ 30 Days', count: inventoryReport.expiring30.length },
                  { id: '60', label: '31–60 Days', count: inventoryReport.expiring60.length },
                  { id: '90', label: '61–90 Days', count: inventoryReport.expiring90.length },
                  { id: 'expired', label: 'Expired', count: inventoryReport.expiredBatches.length },
                ] as const
              ).map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setExpiryBucket(b.id)}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${
                    expiryBucket === b.id
                      ? b.id === 'expired'
                        ? 'bg-[#E5484D] text-white'
                        : 'bg-[#1565C0] text-white'
                      : 'bg-[#F4F7FB] dark:bg-slate-800 text-[#64748B] dark:text-slate-300'
                  }`}
                >
                  {b.label} ({b.count})
                </button>
              ))}
            </div>
          </div>

          {activeExpiryItems.length === 0 ? (
            <div className="p-10 text-center text-xs text-[#64748B] dark:text-slate-400">
              Zero batches in this expiry bucket.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                    <th className="py-2.5 px-4">Product &amp; Batch</th>
                    <th className="py-2.5 px-3">Expiry</th>
                    <th className="py-2.5 px-3 text-right">Qty</th>
                    <th className="py-2.5 px-4 text-right">Cost at Risk</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                  {activeExpiryItems.map((item) => (
                    <tr
                      key={item.batch.id}
                      onClick={() => item.product && onInspectProduct?.(item.product)}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 cursor-pointer"
                    >
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-[#102A43] dark:text-slate-100">
                          {item.product?.brandName || item.batch.productId}
                        </div>
                        <div className="text-[11px] font-mono-num text-[#64748B] dark:text-slate-400">
                          Batch {item.batch.batchNumber}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono-num">
                        <div className="text-[#102A43] dark:text-slate-200">{item.batch.expiryDate}</div>
                        <div className={`text-[11px] font-bold ${item.daysRemaining <= 0 ? 'text-[#E5484D]' : 'text-[#B45309] dark:text-amber-400'}`}>
                          {item.daysRemaining <= 0 ? `${Math.abs(item.daysRemaining)}d overdue` : `${item.daysRemaining}d left`}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num font-semibold">
                        {item.batch.qtyRemaining}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-num font-bold text-[#E5484D]">
                        {formatKES(item.costValue)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Automated Restocking Suggestions */}
        <div className="lg:col-span-6 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-[#F5A623]" />
                Reorder &amp; Stockout Forecast ({restockSuggestions.length})
              </h3>
              <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                Estimated quantities based on 30-day velocity &amp; supplier lead times
              </p>
            </div>
            {canCreatePo && restockSuggestions.length > 0 && onCreatePurchaseOrderFromRestock && (
              <button
                type="button"
                onClick={() =>
                  onCreatePurchaseOrderFromRestock(
                    restockSuggestions.slice(0, 15).map((r) => ({
                      productId: r.product.id,
                      productName: r.product.brandName,
                      qtyOrdered: r.recommendedQty,
                      unitCost: r.estimatedUnitCost,
                      supplierId: r.preferredSupplierId,
                    }))
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
              >
                <ShoppingBag className="w-3.5 h-3.5" />
                Create PO ({Math.min(15, restockSuggestions.length)})
              </button>
            )}
          </div>

          {restockSuggestions.length === 0 ? (
            <div className="p-10 text-center text-xs text-[#64748B] dark:text-slate-400">
              All active catalog products are adequately stocked above safety cover.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                    <th className="py-2.5 px-4">Product</th>
                    <th className="py-2.5 px-3 text-right">Stock</th>
                    <th className="py-2.5 px-3 text-right">Est. Cover</th>
                    <th className="py-2.5 px-3 text-right">Rec. Qty</th>
                    <th className="py-2.5 px-4 text-right">Est. Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                  {restockSuggestions.slice(0, 25).map((r) => (
                    <tr
                      key={r.product.id}
                      onClick={() => onInspectProduct?.(r.product)}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 cursor-pointer"
                    >
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-[#102A43] dark:text-slate-100">
                          {r.product.brandName}
                        </div>
                        <div className="text-[11px] text-[#64748B] dark:text-slate-400">
                          {r.preferredSupplierName}
                        </div>
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-mono-num font-bold ${
                          r.urgency === 'critical' ? 'text-[#E5484D]' : 'text-[#B45309] dark:text-amber-400'
                        }`}
                      >
                        {r.sellableStock}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num text-[#64748B] dark:text-slate-400">
                        {r.daysOfCover !== null ? `${r.daysOfCover}d` : 'Low'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num font-bold text-[#1565C0] dark:text-blue-400">
                        +{r.recommendedQty}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-num font-semibold text-[#102A43] dark:text-slate-200">
                        {formatKES(r.estimatedOrderCost)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Unified Stock Movements History */}
      <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
        <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100 flex items-center gap-2">
              <Package className="w-4 h-4 text-[#1565C0]" />
              Stock Movement History ({inventoryReport.movements.length})
            </h3>
            <p className="text-[11px] text-[#64748B] dark:text-slate-400">
              Combined trail across POS sales, GRN batch receipts, stock adjustments, and branch transfers
            </p>
          </div>
        </div>
        {inventoryReport.movements.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#64748B] dark:text-slate-400">
            No stock movements recorded in this period.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-80 overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                  <th className="py-2.5 px-4">Date &amp; Time</th>
                  <th className="py-2.5 px-4">Type</th>
                  <th className="py-2.5 px-4">Product &amp; Batch</th>
                  <th className="py-2.5 px-3 text-right">Qty Delta</th>
                  <th className="py-2.5 px-4">Actor &amp; Ref</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                {inventoryReport.movements.slice(0, 80).map((mv) => (
                  <tr key={mv.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-4 font-mono-num text-[#64748B] dark:text-slate-400 whitespace-nowrap">
                      {mv.dateLabel}
                    </td>
                    <td className="py-2.5 px-4">
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase text-[#102A43] dark:text-slate-200">
                        {mv.qtyDelta >= 0 ? (
                          <ArrowDownLeft className="w-3 h-3 text-[#16A36A]" />
                        ) : (
                          <ArrowUpRight className="w-3 h-3 text-[#E5484D]" />
                        )}
                        {mv.type.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-[#102A43] dark:text-slate-100">{mv.productName}</div>
                      <div className="text-[11px] font-mono-num text-[#64748B] dark:text-slate-400">
                        Batch {mv.batchNumber}
                      </div>
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono-num font-bold ${
                        mv.qtyDelta >= 0 ? 'text-[#16A36A] dark:text-emerald-400' : 'text-[#E5484D]'
                      }`}
                    >
                      {mv.qtyDelta > 0 ? `+${mv.qtyDelta}` : mv.qtyDelta}
                    </td>
                    <td className="py-2.5 px-4 text-[#64748B] dark:text-slate-300">
                      {mv.actorName} · <span className="font-mono-num">{mv.reference}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
