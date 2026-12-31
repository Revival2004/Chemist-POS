import React, { useEffect, useMemo, useRef, useState } from 'react';
import { addDoc, serverTimestamp } from 'firebase/firestore';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ClipboardList,
  Loader2,
  MapPin,
  MessageCircle,
  Scale,
  Send,
  ShieldCheck,
  ShoppingCart,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { db } from '../../lib/firebase';
import { scopedCollection } from '../../lib/tenantScope';
import type {
  InsightAiCartAction,
  InsightAiChatMessage,
  InsightAiCustomerPrefs,
  OnlineOrder,
  OnlineOrderItem,
  OnlinePromotion,
  PickupStation,
} from '../../types/insightOnline';

export interface AiCatalogEntry {
  productId: string;
  name: string;
  category: string;
  brand?: string;
  description?: string;
  priceKes: number;
  originalPriceKes: number;
  hasPromo: boolean;
  promoLabel?: string;
  imageUrl?: string;
  unitOfMeasure?: string;
  isRxRestricted?: boolean;
  totalStock: number;
  branchStock: Record<string, number>;
}

interface InsightAiAssistantProps {
  businessId: string;
  businessName: string;
  industryId: string;
  assistantName?: string;
  customKnowledge?: string;
  recommendationMode?: 'balanced' | 'budget' | 'bestsellers' | 'complementary';
  reviewLogsEnabled?: boolean;
  escalationMessage?: string;
  whatsappNumber?: string;
  catalog: AiCatalogEntry[];
  branches: Array<{ id: string; name: string; address?: string; town?: string }>;
  stations: PickupStation[];
  promotions: OnlinePromotion[];
  cart: OnlineOrderItem[];
  customerOrders: OnlineOrder[];
  favouriteProductIds: string[];
  locationLabel?: string;
  prefs: InsightAiCustomerPrefs;
  onUpdatePrefs: (next: InsightAiCustomerPrefs) => void;
  onDeletePrefs: () => void;
  onSelectProduct: (productId: string) => void;
  onConfirmCartAction: (action: InsightAiCartAction) => void;
  mode?: 'floating' | 'embedded';
  externalPrompt?: string | null;
  onClearExternalPrompt?: () => void;
  openSignal?: number;
}

const STARTER_PROMPTS = [
  'Show me affordable items under KSh 1,000',
  'What is currently discounted?',
  'Order my previous shopping again',
  'Prepare a shopping list with KSh 5,000',
  'Nionyeshe bidhaa zilizo karibu nami',
];

export const InsightAiAssistant: React.FC<InsightAiAssistantProps> = ({
  businessId,
  businessName,
  industryId,
  assistantName = 'INSIGHT AI',
  customKnowledge = '',
  recommendationMode = 'balanced',
  reviewLogsEnabled = true,
  escalationMessage = '',
  whatsappNumber = '',
  catalog,
  branches,
  stations,
  promotions,
  cart,
  customerOrders,
  favouriteProductIds,
  locationLabel = '',
  prefs,
  onUpdatePrefs,
  onDeletePrefs,
  onSelectProduct,
  onConfirmCartAction,
  mode = 'floating',
  externalPrompt,
  onClearExternalPrompt,
  openSignal = 0,
}) => {
  const [open, setOpen] = useState(mode === 'embedded');
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState<InsightAiChatMessage[]>(() => [
    {
      id: 'welcome',
      role: 'assistant',
      text: `Hi! I'm ${assistantName} for ${businessName}. Ask me in English or Swahili to search real stock, compare products, plan a budget list, reorder past purchases, or manage your cart.`,
      createdAtIso: new Date().toISOString(),
    },
  ]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const catalogById = useMemo(() => new Map(catalog.map((c) => [c.productId, c])), [catalog]);

  useEffect(() => {
    if (mode === 'floating' && openSignal > 0) setOpen(true);
  }, [openSignal, mode]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, loading]);

  const sendQuery = async (rawQuery: string) => {
    const query = rawQuery.trim();
    if (!query || loading) return;

    const userMsg: InsightAiChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: query,
      createdAtIso: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setLoading(true);
    if (mode === 'floating') setOpen(true);

    try {
      const resp = await fetch('/api/online/ai/shop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessId,
          businessName,
          industryId,
          query,
          languageHint: prefs.preferredLanguage,
          customKnowledge,
          recommendationMode,
          locationLabel,
          history: messages.slice(-6).map((m) => ({ role: m.role, text: m.text })),
          catalog: catalog.map((c) => ({
            id: c.productId,
            name: c.name,
            category: c.category,
            brand: c.brand,
            description: c.description?.slice(0, 180),
            priceKes: c.priceKes,
            originalPriceKes: c.originalPriceKes,
            promoLabel: c.promoLabel,
            inStock: c.totalStock > 0,
            totalStock: c.totalStock,
            branchStock: c.branchStock,
            isRxRestricted: Boolean(c.isRxRestricted),
          })),
          branches: branches.map((b) => ({
            id: b.id,
            name: b.name,
            town: b.town || b.address || '',
          })),
          promotions: promotions
            .filter((p) => p.active)
            .map((p) => ({ code: p.code, title: p.title, type: p.type, value: p.value })),
          cart: cart.map((i) => ({
            productId: i.productId,
            name: i.name,
            qty: i.qty,
            priceKes: i.unitPriceKes,
          })),
          personalizationEnabled: prefs.personalizationEnabled,
          previousOrders: prefs.personalizationEnabled
            ? customerOrders.slice(0, 5).map((o) => ({
                orderNumber: o.orderNumber,
                date: o.createdAtIso.slice(0, 10),
                items: o.items.map((it) => ({
                  productId: it.productId,
                  name: it.name,
                  qty: it.qty,
                  paidPriceKes: it.unitPriceKes,
                })),
              }))
            : [],
          favouriteProductIds: prefs.personalizationEnabled ? favouriteProductIds : [],
        }),
      });

      const data = (await resp.json()) as {
        reply?: string;
        language?: 'en' | 'sw' | 'other';
        recommendedProductIds?: string[];
        comparisonProductIds?: string[];
        shoppingList?: InsightAiChatMessage['shoppingList'];
        shoppingListBudgetKes?: number | null;
        cartActions?: InsightAiCartAction[];
        branchNotice?: string;
        medicalEscalation?: boolean;
        supportEscalation?: boolean;
      };

      const aiMsg: InsightAiChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        text: data.reply || 'I checked the store catalogue for you. Please let me know what you need!',
        language: data.language || 'en',
        recommendedProductIds: Array.isArray(data.recommendedProductIds)
          ? data.recommendedProductIds.filter((id) => catalogById.has(id))
          : [],
        comparisonProductIds: Array.isArray(data.comparisonProductIds)
          ? data.comparisonProductIds.filter((id) => catalogById.has(id))
          : [],
        shoppingList: Array.isArray(data.shoppingList) ? data.shoppingList : undefined,
        shoppingListBudgetKes: data.shoppingListBudgetKes ?? null,
        cartActions: Array.isArray(data.cartActions) ? data.cartActions : undefined,
        branchNotice: data.branchNotice,
        medicalEscalation: Boolean(data.medicalEscalation),
        supportEscalation: Boolean(data.supportEscalation),
        createdAtIso: new Date().toISOString(),
        status: Array.isArray(data.cartActions) && data.cartActions.length > 0 ? 'pending_confirm' : undefined,
      };
      setMessages((prev) => [...prev, aiMsg]);

      if (reviewLogsEnabled && businessId) {
        addDoc(scopedCollection(db, 'insightAiLogs', businessId), {
          query: query.slice(0, 240),
          language: aiMsg.language || 'en',
          matchedCount: aiMsg.recommendedProductIds?.length || 0,
          hadBudget: Boolean(aiMsg.shoppingListBudgetKes),
          hadMedicalEscalation: Boolean(aiMsg.medicalEscalation),
          hadSupportEscalation: Boolean(aiMsg.supportEscalation),
          createdAtIso: new Date().toISOString(),
          createdAt: serverTimestamp(),
        }).catch(() => {});
      }
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          text: 'I could not reach the assistant right now. You can keep browsing the live catalogue or contact branch support on WhatsApp.',
          supportEscalation: true,
          createdAtIso: new Date().toISOString(),
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (externalPrompt && externalPrompt.trim()) {
      const p = externalPrompt;
      onClearExternalPrompt?.();
      void sendQuery(p);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalPrompt]);

  const handleActionDecision = (msgId: string, decision: 'apply' | 'dismiss', actions?: InsightAiCartAction[]) => {
    if (decision === 'apply' && actions) {
      for (const act of actions) onConfirmCartAction(act);
    }
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, status: decision === 'apply' ? 'applied' : 'dismissed' } : m))
    );
  };

  const whatsappHref = whatsappNumber
    ? `https://wa.me/${whatsappNumber.replace(/\D/g, '')}?text=${encodeURIComponent(`Hi ${businessName}, I need help with an online order.`)}`
    : null;

  const content = (
    <div className="flex flex-col h-full bg-white dark:bg-slate-900">
      {/* Header */}
      <div className="px-4 py-3 bg-gradient-to-r from-[#0B2545] to-[#0D9488] text-white flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-white/15 flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4 text-amber-300" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold truncate flex items-center gap-1.5">
              {assistantName}
              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white/20">EN / SW</span>
            </div>
            <div className="text-[11px] text-blue-100 truncate">
              Grounded in {businessName} live stock &amp; prices
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setShowPrivacy((s) => !s)}
            className="p-1.5 rounded-lg hover:bg-white/15 text-blue-100 hover:text-white cursor-pointer"
            title="AI Privacy & Preferences"
          >
            <ShieldCheck className="w-4 h-4" />
          </button>
          {mode === 'floating' && (
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="p-1.5 rounded-lg hover:bg-white/15 text-blue-100 hover:text-white cursor-pointer"
              aria-label="Close AI assistant"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Privacy & Memory Panel */}
      {showPrivacy && (
        <div className="px-4 py-3 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 space-y-2.5 text-xs shrink-0">
          <div className="flex items-center justify-between">
            <span className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
              Personalization &amp; Privacy Controls
            </span>
            <button
              type="button"
              onClick={() => setShowPrivacy(false)}
              className="text-[11px] text-slate-500 hover:underline cursor-pointer"
            >
              Done
            </button>
          </div>
          <label className="flex items-center justify-between gap-2 cursor-pointer">
            <span className="text-slate-600 dark:text-slate-300">
              Use my purchase history for personalized recommendations
            </span>
            <input
              type="checkbox"
              checked={prefs.personalizationEnabled}
              onChange={(e) =>
                onUpdatePrefs({
                  ...prefs,
                  personalizationEnabled: e.target.checked,
                  updatedAtIso: new Date().toISOString(),
                })
              }
              className="rounded border-slate-300 text-blue-600"
            />
          </label>
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-600 dark:text-slate-300">Language preference</span>
            <select
              value={prefs.preferredLanguage}
              onChange={(e) =>
                onUpdatePrefs({
                  ...prefs,
                  preferredLanguage: e.target.value as 'en' | 'sw' | 'auto',
                  updatedAtIso: new Date().toISOString(),
                })
              }
              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
            >
              <option value="auto">Auto (English / Swahili)</option>
              <option value="en">English</option>
              <option value="sw">Kiswahili</option>
            </select>
          </div>
          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-slate-500">
              Saved categories: {prefs.preferredCategories.length > 0 ? prefs.preferredCategories.join(', ') : 'None'}
            </span>
            <button
              type="button"
              onClick={() => {
                onDeletePrefs();
                setShowPrivacy(false);
              }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-600 hover:underline cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              Delete preferences
            </button>
          </div>
        </div>
      )}

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.map((msg) => {
          const isUser = msg.role === 'user';
          const recItems = (msg.recommendedProductIds || [])
            .map((id) => catalogById.get(id))
            .filter((x): x is AiCatalogEntry => Boolean(x));
          const cmpItems = (msg.comparisonProductIds || [])
            .map((id) => catalogById.get(id))
            .filter((x): x is AiCatalogEntry => Boolean(x));

          return (
            <div key={msg.id} className={`flex flex-col gap-2 ${isUser ? 'items-end' : 'items-start'}`}>
              <div
                className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-line ${
                  isUser
                    ? 'bg-[#1565C0] text-white rounded-br-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-bl-sm'
                }`}
              >
                {msg.text}
              </div>

              {msg.medicalEscalation && (
                <div className="max-w-[95%] rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 p-3 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                  <div>
                    <div className="font-bold">PPB Pharmacist Safety Notice</div>
                    <p className="mt-0.5">
                      INSIGHT AI cannot diagnose or prescribe prescription-only (Rx) medicines. Please consult a licensed pharmacist.
                    </p>
                  </div>
                </div>
              )}

              {msg.branchNotice && (
                <div className="max-w-[95%] rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 px-3 py-2 text-[11px] text-blue-800 dark:text-blue-200 flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 shrink-0" />
                  {msg.branchNotice}
                </div>
              )}

              {/* Grounded Product Cards */}
              {recItems.length > 0 && (
                <div className="w-full grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {recItems.slice(0, 6).map((item) => (
                    <button
                      key={item.productId}
                      type="button"
                      onClick={() => onSelectProduct(item.productId)}
                      className="flex items-center gap-2.5 p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-blue-500 text-left transition-colors cursor-pointer"
                    >
                      <div className="w-11 h-11 rounded-lg bg-slate-100 dark:bg-slate-800 overflow-hidden shrink-0 flex items-center justify-center">
                        {item.imageUrl ? (
                          <img src={item.imageUrl} alt={item.name} className="w-full h-full object-cover" />
                        ) : (
                          <ShoppingCart className="w-4 h-4 text-slate-400" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] font-bold text-slate-900 dark:text-white truncate">
                          {item.name}
                        </div>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span className="text-[11px] font-mono-num font-bold text-[#1565C0] dark:text-blue-400">
                            KSh {item.priceKes.toLocaleString()}
                          </span>
                          {item.hasPromo && (
                            <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300">
                              {item.promoLabel || 'DEAL'}
                            </span>
                          )}
                        </div>
                        <div className={`text-[10px] font-semibold ${item.totalStock > 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                          {item.totalStock > 0 ? `${item.totalStock} in stock` : 'Out of stock'}
                          {item.isRxRestricted ? ' · Rx' : ''}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {/* Verified Comparison Table */}
              {cmpItems.length >= 2 && (
                <div className="w-full rounded-xl border border-slate-200 dark:border-slate-700 overflow-x-auto bg-white dark:bg-slate-900">
                  <div className="px-3 py-1.5 bg-slate-50 dark:bg-slate-800/70 text-[11px] font-bold flex items-center gap-1.5">
                    <Scale className="w-3.5 h-3.5 text-blue-600" />
                    Verified Product Comparison
                  </div>
                  <table className="w-full text-[11px] text-left">
                    <thead className="border-b border-slate-200 dark:border-slate-700 text-slate-500">
                      <tr>
                        <th className="p-2">Product</th>
                        <th className="p-2">Price</th>
                        <th className="p-2">Stock</th>
                        <th className="p-2">Category</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {cmpItems.map((it) => (
                        <tr key={it.productId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="p-2 font-semibold text-blue-700 dark:text-blue-400">
                            <button type="button" onClick={() => onSelectProduct(it.productId)} className="hover:underline text-left cursor-pointer">
                              {it.name}
                            </button>
                          </td>
                          <td className="p-2 font-mono-num font-bold">KSh {it.priceKes.toLocaleString()}</td>
                          <td className="p-2 font-mono-num">{it.totalStock}</td>
                          <td className="p-2">{it.category}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Smart Shopping List */}
              {msg.shoppingList && msg.shoppingList.length > 0 && (
                <div className="w-full rounded-xl border border-emerald-200 dark:border-emerald-800 overflow-hidden bg-white dark:bg-slate-900">
                  <div className="px-3 py-2 bg-emerald-50 dark:bg-emerald-950/40 flex items-center justify-between text-[11px] font-bold text-emerald-900 dark:text-emerald-200">
                    <span className="flex items-center gap-1.5">
                      <ClipboardList className="w-3.5 h-3.5" />
                      Smart Shopping List
                    </span>
                    {msg.shoppingListBudgetKes ? (
                      <span className="font-mono-num">Budget: KSh {msg.shoppingListBudgetKes.toLocaleString()}</span>
                    ) : null}
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 text-[11px]">
                    {msg.shoppingList.map((row, idx) => (
                      <div key={`${row.name}-${idx}`} className="px-3 py-2 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 dark:text-white truncate">
                            {row.suggestedQty}x {row.name}
                          </div>
                          {row.note && <div className="text-[10px] text-slate-500">{row.note}</div>}
                        </div>
                        <div className="text-right font-mono-num shrink-0">
                          {row.estimatedTotalKes !== null ? (
                            <span className="font-bold">
                              KSh {row.estimatedTotalKes.toLocaleString()}
                              {row.isEstimate ? <span className="text-[9px] text-amber-600 ml-1">est.</span> : null}
                            </span>
                          ) : (
                            <span className="text-slate-400">Check price</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Confirmable Cart Actions (NEVER auto-places an order) */}
              {msg.cartActions && msg.cartActions.length > 0 && (
                <div className="w-full rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/40 p-3 space-y-2 text-xs">
                  <div className="font-bold text-blue-900 dark:text-blue-200">
                    Confirm cart action before applying:
                  </div>
                  {msg.cartActions.map((act, i) => (
                    <div key={i} className="text-[11px] text-blue-800 dark:text-blue-100">
                      • {act.summary}
                    </div>
                  ))}
                  {msg.status === 'applied' ? (
                    <div className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Applied to cart
                    </div>
                  ) : msg.status === 'dismissed' ? (
                    <div className="text-[11px] text-slate-500">Dismissed — no changes made.</div>
                  ) : (
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => handleActionDecision(msg.id, 'apply', msg.cartActions)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#1565C0] hover:bg-[#104E96] text-white text-[11px] font-bold rounded-lg cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                        Confirm &amp; Update Cart
                      </button>
                      <button
                        type="button"
                        onClick={() => handleActionDecision(msg.id, 'dismiss')}
                        className="px-3 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold rounded-lg cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Support / WhatsApp Escalation */}
              {(msg.supportEscalation || msg.medicalEscalation) && whatsappHref && (
                <a
                  href={whatsappHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  Chat with Branch Support on WhatsApp
                </a>
              )}
              {(msg.supportEscalation || msg.medicalEscalation) && escalationMessage && !whatsappHref && (
                <div className="text-[11px] text-slate-500">{escalationMessage}</div>
              )}
            </div>
          );
        })}

        {loading && (
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-[#1565C0]" />
            Checking live catalogue across {branches.length || 1} branch(es) &amp; {stations.length} pickup point(s)…
          </div>
        )}
      </div>

      {/* Quick Starters */}
      {messages.length <= 2 && (
        <div className="px-3 py-2 border-t border-slate-100 dark:border-slate-800 flex gap-1.5 overflow-x-auto shrink-0">
          {STARTER_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => void sendQuery(prompt)}
              className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:border-blue-400 text-[11px] font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap cursor-pointer"
            >
              {prompt}
            </button>
          ))}
        </div>
      )}

      {/* Input */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendQuery(input);
        }}
        className="p-3 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2 shrink-0"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask in English or Swahili… e.g. 'Find cement under 800'"
          className="flex-1 px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <button
          type="submit"
          disabled={loading || !input.trim()}
          className="p-2.5 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white rounded-xl cursor-pointer shrink-0"
          aria-label="Send message"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );

  if (mode === 'embedded') {
    return (
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-sm h-[620px]">
        {content}
      </div>
    );
  }

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 px-4 py-3 rounded-full bg-gradient-to-r from-[#0B2545] to-[#0D9488] hover:brightness-110 text-white text-xs font-bold shadow-xl cursor-pointer"
        >
          <Bot className="w-4 h-4 text-amber-300" />
          <span>Ask {assistantName}</span>
        </button>
      )}
      {open && (
        <div className="fixed inset-x-3 bottom-3 sm:inset-auto sm:right-5 sm:bottom-5 z-50 sm:w-[410px] h-[560px] max-h-[82vh] rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden flex flex-col">
          {content}
        </div>
      )}
    </>
  );
};
