import React, { useMemo } from 'react';
import { Barcode, Search, X } from 'lucide-react';
import { ProductImage } from './ProductMedia';
import { daysUntilExpiry, formatKES, getFefoBatches, matchesMedicineQuery } from '../lib/clinical';
import { type IndustryId, resolveIndustryDefinition } from '../lib/industryRegistry';
import { useSessionState } from '../lib/sessionProgress';
import { InventoryBatch, Product } from '../types/pharmacy';

interface GlobalStockSearchModalProps {
  products: Product[];
  batches: InventoryBatch[];
  industryId?: IndustryId;
  onSelectProduct: (product: Product) => void;
  onClose: () => void;
}

export const GlobalStockSearchModal: React.FC<GlobalStockSearchModalProps> = ({
  products,
  batches,
  industryId = 'pharmacy',
  onSelectProduct,
  onClose,
}) => {
  const [query, setQuery] = useSessionState<string>('global_search_query', '');
  const activeIndustry = resolveIndustryDefinition(industryId);
  const isPharmacy = activeIndustry.id === 'pharmacy';

  const results = useMemo(() => {
    return products
      .filter((p) => p.active && matchesMedicineQuery(p, query))
      .slice(0, 24);
  }, [products, query]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-start justify-center p-4 pt-14 sm:pt-20">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-2xl overflow-hidden shadow-xl">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-3">
          <Search className="w-5 h-5 text-blue-700 dark:text-blue-400 shrink-0" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              isPharmacy
                ? 'Smart search (e.g. Para 500, generic, active ingredient, SKU, barcode)…'
                : `Search ${activeIndustry.itemNoun.toLowerCase()} name, variant, category, SKU, barcode…`
            }
            className="flex-1 bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
          />
          <Barcode className="w-4 h-4 text-slate-400 shrink-0" />
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
          {results.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500 dark:text-slate-400">
              {isPharmacy
                ? 'No matching medicines or stock found.'
                : `No matching ${activeIndustry.itemNounPlural.toLowerCase()} found.`}
            </div>
          ) : (
            results.map((prod) => {
              const fefo = getFefoBatches(prod.id, batches);
              const totalStock = fefo.reduce((s, b) => s + b.qtyRemaining, 0);
              const nextBatch = fefo[0];
              const expDays = nextBatch ? daysUntilExpiry(nextBatch.expiryDate) : 0;

              return (
                <button
                  key={prod.id}
                  type="button"
                  onClick={() => {
                    onClose();
                    onSelectProduct(prod);
                  }}
                  className="w-full text-left px-5 py-3.5 hover:bg-blue-50/70 dark:hover:bg-blue-950/40 flex items-center justify-between gap-4 transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <ProductImage
                      product={prod}
                      industryId={activeIndustry.id}
                      objectFit="contain"
                      className="w-10 h-10 rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-display font-bold text-slate-900 dark:text-slate-100 leading-snug break-words">
                        {prod.brandName}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed break-words mt-0.5">
                        {prod.genericName}
                        {prod.strength ? ` · ${prod.strength}` : ''} · <span className="font-mono-num">{prod.sku}</span>
                      </div>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono-num text-sm font-bold text-blue-700 dark:text-blue-400">
                      {formatKES(nextBatch?.sellingPrice || prod.defaultSellingPrice)}
                    </div>
                    <div className="text-[11px] font-mono-num mt-0.5">
                      {totalStock > 0 && nextBatch ? (
                        <span className={totalStock <= prod.reorderLevel ? 'text-amber-600 font-semibold' : 'text-emerald-600 font-semibold'}>
                          {totalStock} left · {expDays <= 60 ? `Exp ${nextBatch.expiryDate}` : nextBatch.expiryDate}
                        </span>
                      ) : (
                        <span className="text-red-600 font-semibold">Out of stock</span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
        <div className="px-5 py-2.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 flex justify-between">
          <span>
            Click any {isPharmacy ? 'medicine' : activeIndustry.itemNoun.toLowerCase()} for New Sale or Add Stock actions
          </span>
          <span>ESC to close</span>
        </div>
      </div>
    </div>
  );
};
