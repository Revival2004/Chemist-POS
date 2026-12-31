import React, { useMemo, useState } from 'react';
import { Download, FileSpreadsheet, History, PackagePlus, Tag, X } from 'lucide-react';
import { formatKES } from '../../lib/clinical';
import { resolveIndustryDefinition } from '../../lib/industryRegistry';
import {
  buildStockMovementLedger,
  buildUnifiedPurchaseHistory,
  buildUnifiedSellingHistory,
  computeProductCosting,
  exportAdvancedInventoryCsv,
  exportAdvancedInventoryExcel,
} from '../../lib/weightedCosting';
import type {
  InventoryBatch,
  PriceHistoryEntry,
  Product,
  Sale,
  StockAdjustment,
  StoreSettings,
  Supplier,
} from '../../types/pharmacy';
import { ProductImage } from '../ProductMedia';

interface ProductPriceHistoryModalProps {
  open: boolean;
  product: Product | null;
  batches: InventoryBatch[];
  priceHistory: PriceHistoryEntry[];
  sales: Sale[];
  adjustments: StockAdjustment[];
  suppliers: Supplier[];
  settings: StoreSettings;
  canEdit?: boolean;
  onReceiveStock?: (product: Product) => void;
  onUpdateSellingPrice?: (product: Product) => void;
  onClose: () => void;
}

export const ProductPriceHistoryModal: React.FC<ProductPriceHistoryModalProps> = ({
  open,
  product,
  batches,
  priceHistory,
  sales,
  adjustments,
  suppliers,
  settings,
  canEdit = false,
  onReceiveStock,
  onUpdateSellingPrice,
  onClose,
}) => {
  const [tab, setTab] = useState<'purchases' | 'selling' | 'movements'>('purchases');
  const industry = useMemo(() => resolveIndustryDefinition(settings.industryId), [settings.industryId]);

  const costing = useMemo(
    () => (product ? computeProductCosting(product, batches, priceHistory, sales, suppliers) : null),
    [product, batches, priceHistory, sales, suppliers]
  );

  const purchaseRows = useMemo(
    () =>
      product
        ? buildUnifiedPurchaseHistory({
            productId: product.id,
            products: [product],
            batches,
            priceHistory,
            suppliers,
          })
        : [],
    [product, batches, priceHistory, suppliers]
  );

  const sellingRows = useMemo(
    () =>
      product
        ? buildUnifiedSellingHistory({
            productId: product.id,
            products: [product],
            priceHistory,
          })
        : [],
    [product, priceHistory]
  );

  const movementRows = useMemo(
    () =>
      product
        ? buildStockMovementLedger({
            productId: product.id,
            products: [product],
            batches,
            sales,
            adjustments,
            suppliers,
          })
        : [],
    [product, batches, sales, adjustments, suppliers]
  );

  if (!open || !product || !costing) return null;

  const costingMap = new Map([[product.id, costing]]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 shrink-0">
              <ProductImage product={product} industryId={industry.id} objectFit="cover" className="w-full h-full" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 truncate">
                {product.brandName}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {product.sku} · {product.category} · {product.unitOfMeasure}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {canEdit && onReceiveStock && (
              <button
                type="button"
                onClick={() => onReceiveStock(product)}
                style={{ backgroundColor: industry.primaryHex }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-white text-[11px] font-semibold cursor-pointer"
              >
                <PackagePlus className="w-3.5 h-3.5" /> Receive Stock
              </button>
            )}
            {canEdit && onUpdateSellingPrice && (
              <button
                type="button"
                onClick={() => onUpdateSellingPrice(product)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold cursor-pointer"
              >
                <Tag className="w-3.5 h-3.5" /> Update Selling Price
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* KPI Summary Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-px bg-slate-200 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-800 text-[11px] shrink-0">
          <div className="bg-slate-50 dark:bg-slate-950 p-3">
            <div className="text-slate-500">Available Stock</div>
            <div className="font-mono-num font-bold text-sm mt-0.5">
              {costing.availableQty} {product.unitOfMeasure}
            </div>
          </div>
          <div className="bg-slate-50 dark:bg-slate-950 p-3">
            <div className="text-slate-500">Latest Buy Price</div>
            <div className="font-mono-num font-bold text-sm mt-0.5">
              {formatKES(costing.latestBuyingPrice)}
            </div>
          </div>
          <div className="bg-slate-50 dark:bg-slate-950 p-3">
            <div className="text-slate-500">Weighted Avg Cost</div>
            <div className="font-mono-num font-bold text-sm mt-0.5 text-blue-700 dark:text-blue-400">
              {formatKES(costing.weightedAvgCost)}
            </div>
          </div>
          <div className="bg-slate-50 dark:bg-slate-950 p-3">
            <div className="text-slate-500">Selling Price</div>
            <div className="font-mono-num font-bold text-sm mt-0.5">
              {formatKES(costing.currentSellingPrice)}
            </div>
          </div>
          <div className="bg-slate-50 dark:bg-slate-950 p-3">
            <div className="text-slate-500">Inventory Value</div>
            <div className="font-mono-num font-bold text-sm mt-0.5">
              {formatKES(costing.totalInventoryValue)}
            </div>
          </div>
          <div className="bg-slate-50 dark:bg-slate-950 p-3">
            <div className="text-slate-500">Gross Profit / Unit</div>
            <div
              className={`font-mono-num font-bold text-sm mt-0.5 ${
                costing.potentialGrossProfitPerUnit >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-red-600'
              }`}
            >
              {formatKES(costing.potentialGrossProfitPerUnit)} ({costing.potentialGrossMarginPct}%)
            </div>
          </div>
        </div>

        {/* Tabs & Exports */}
        <div className="px-5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg text-xs font-semibold">
            <button
              type="button"
              onClick={() => setTab('purchases')}
              className={`px-3 py-1.5 rounded-md cursor-pointer inline-flex items-center gap-1 ${
                tab === 'purchases' ? 'bg-white dark:bg-slate-900 shadow-xs' : 'text-slate-500'
              }`}
            >
              <History className="w-3.5 h-3.5" /> Purchase History ({purchaseRows.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('selling')}
              className={`px-3 py-1.5 rounded-md cursor-pointer ${
                tab === 'selling' ? 'bg-white dark:bg-slate-900 shadow-xs' : 'text-slate-500'
              }`}
            >
              Selling Price Changes ({sellingRows.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('movements')}
              className={`px-3 py-1.5 rounded-md cursor-pointer ${
                tab === 'movements' ? 'bg-white dark:bg-slate-900 shadow-xs' : 'text-slate-500'
              }`}
            >
              Stock Movement ({movementRows.length})
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                exportAdvancedInventoryCsv({
                  storeName: settings.pharmacyName || 'Store',
                  branchName: settings.branchName || 'Main Branch',
                  industrySlug: industry.id,
                  products: [product],
                  costingMap,
                  filterLabel: `Product: ${product.brandName}`,
                })
              }
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> CSV
            </button>
            <button
              type="button"
              onClick={() =>
                exportAdvancedInventoryExcel({
                  filename: `${product.brandName}-price-history-${new Date().toISOString().slice(0, 10)}.xlsx`,
                  storeName: settings.pharmacyName || 'Store',
                  branchName: settings.branchName || 'Main Branch',
                  industryLabel: industry.label,
                  products: [product],
                  costingMap,
                  purchaseHistory: purchaseRows,
                  sellingHistory: sellingRows,
                  stockMovements: movementRows,
                })
              }
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" /> Excel (.xlsx)
            </button>
          </div>
        </div>

        {/* Table Content */}
        <div className="overflow-auto flex-1">
          {tab === 'purchases' && (
            <table className="w-full text-left border-collapse text-xs min-w-[680px]">
              <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-600 dark:text-slate-400">
                <tr className="border-b border-slate-200 dark:border-slate-800">
                  <th className="py-2.5 px-4">Date of Purchase</th>
                  <th className="py-2.5 px-3 text-right">Qty</th>
                  <th className="py-2.5 px-3 text-right">Buying Price / Unit</th>
                  <th className="py-2.5 px-3 text-right">Total Cost</th>
                  <th className="py-2.5 px-3 text-right">Resulting WAC</th>
                  <th className="py-2.5 px-3">Supplier</th>
                  <th className="py-2.5 px-4">Reference / Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {purchaseRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-500">
                      No purchase records yet for this product. Use <strong>Receive Stock</strong> to log the first purchase.
                    </td>
                  </tr>
                ) : (
                  purchaseRows.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-4 font-mono-num whitespace-nowrap">{r.timestampDisplay}</td>
                      <td className="py-2.5 px-3 text-right font-mono-num font-semibold">{r.qtyPurchased}</td>
                      <td className="py-2.5 px-3 text-right font-mono-num font-bold">{formatKES(r.buyingPrice)}</td>
                      <td className="py-2.5 px-3 text-right font-mono-num">{formatKES(r.totalPurchaseCost)}</td>
                      <td className="py-2.5 px-3 text-right font-mono-num text-blue-700 dark:text-blue-400">
                        {r.newWeightedAvgCost !== null ? formatKES(r.newWeightedAvgCost) : '—'}
                      </td>
                      <td className="py-2.5 px-3">{r.supplier}</td>
                      <td className="py-2.5 px-4">
                        <div className="font-mono-num text-[11px]">{r.reference}</div>
                        {r.notes && <div className="text-[10px] text-slate-500">{r.notes}</div>}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {tab === 'selling' && (
            <table className="w-full text-left border-collapse text-xs min-w-[600px]">
              <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-600 dark:text-slate-400">
                <tr className="border-b border-slate-200 dark:border-slate-800">
                  <th className="py-2.5 px-4">Date &amp; Time</th>
                  <th className="py-2.5 px-3 text-right">Previous Price</th>
                  <th className="py-2.5 px-3 text-right">New Price</th>
                  <th className="py-2.5 px-3 text-right">Change</th>
                  <th className="py-2.5 px-3">Updated By</th>
                  <th className="py-2.5 px-4">Reference / Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {sellingRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-500">
                      No selling price changes recorded yet. Current selling price: {formatKES(costing.currentSellingPrice)}.
                    </td>
                  </tr>
                ) : (
                  sellingRows.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-4 font-mono-num whitespace-nowrap">{r.timestampDisplay}</td>
                      <td className="py-2.5 px-3 text-right font-mono-num text-slate-500">{formatKES(r.oldPrice)}</td>
                      <td className="py-2.5 px-3 text-right font-mono-num font-bold">{formatKES(r.newPrice)}</td>
                      <td
                        className={`py-2.5 px-3 text-right font-mono-num font-semibold ${
                          r.deltaKes > 0 ? 'text-emerald-600' : r.deltaKes < 0 ? 'text-red-600' : ''
                        }`}
                      >
                        {r.deltaKes > 0 ? '+' : ''}
                        {formatKES(r.deltaKes)}
                        {r.deltaPct !== null ? ` (${r.deltaPct > 0 ? '+' : ''}${r.deltaPct}%)` : ''}
                      </td>
                      <td className="py-2.5 px-3">{r.updatedBy}</td>
                      <td className="py-2.5 px-4">
                        <div className="font-mono-num text-[11px]">{r.reference}</div>
                        {r.notes && <div className="text-[10px] text-slate-500">{r.notes}</div>}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {tab === 'movements' && (
            <table className="w-full text-left border-collapse text-xs min-w-[660px]">
              <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-600 dark:text-slate-400">
                <tr className="border-b border-slate-200 dark:border-slate-800">
                  <th className="py-2.5 px-4">Date &amp; Time</th>
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3 text-right">Qty Change</th>
                  <th className="py-2.5 px-3 text-right">Preserved Cost</th>
                  <th className="py-2.5 px-3 text-right">Sale / Unit Price</th>
                  <th className="py-2.5 px-3">Party</th>
                  <th className="py-2.5 px-4">Ref / Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {movementRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-500">
                      No stock movement history recorded yet.
                    </td>
                  </tr>
                ) : (
                  movementRows.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-4 font-mono-num whitespace-nowrap">{r.timestampDisplay}</td>
                      <td className="py-2.5 px-3 font-semibold">{r.movementType}</td>
                      <td
                        className={`py-2.5 px-3 text-right font-mono-num font-bold ${
                          r.qtyDelta > 0 ? 'text-emerald-600' : 'text-red-600'
                        }`}
                      >
                        {r.qtyDelta > 0 ? `+${r.qtyDelta}` : r.qtyDelta}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num">
                        {r.unitCost !== null ? formatKES(r.unitCost) : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num">
                        {r.unitPrice !== null ? formatKES(r.unitPrice) : '—'}
                      </td>
                      <td className="py-2.5 px-3">{r.party}</td>
                      <td className="py-2.5 px-4">
                        <div className="font-mono-num text-[11px]">{r.reference}</div>
                        {r.notes && <div className="text-[10px] text-slate-500">{r.notes}</div>}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
