import React, { useEffect, useMemo, useRef, useState } from 'react';
import { signInWithPopup } from 'firebase/auth';
import { getDocs, limit, query } from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  LogIn,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { auth, db, googleProvider } from '../../lib/firebase';
import { scopedCollection } from '../../lib/tenantScope';
import {
  generateAiBriefApi,
  isAiAbortError,
  isAiAuthError,
  streamAiAdvisorApi,
  type AiBusinessBrief,
  type AiBusinessContextPayload,
  type AiChatTurn,
} from '../../lib/aiAdvisorApi';
import {
  buildProductReportData,
  isProductReportIntentQuery,
} from '../../lib/aiActions';
import {
  buildInventoryCatalogPayload,
  findMatchedProductsActivity,
} from '../../lib/aiCatalogContext';
import type { ReportsSnapshot } from '../../lib/analyticsEngine';
import { formatKES } from '../../lib/clinical';
import { resolveIndustryDefinition } from '../../lib/industryRegistry';
import type { SystemNavTarget } from '../../lib/systemGuideKnowledge';
import type {
  InventoryBatch,
  Patient,
  Product,
  PurchaseOrder,
  RequestedItem,
  Sale,
  StockAdjustment,
  StoreSettings,
} from '../../types/pharmacy';
import { AiProductReportCard } from '../AiProductReportCard';
import { PlanUpgradeGate } from '../PlanUpgradeGate';

interface AiAdvisorPanelProps {
  tenantId?: string;
  settings: StoreSettings;
  branchName: string;
  snapshot: ReportsSnapshot;
  patients: Patient[];
  products?: Product[];
  batches?: InventoryBatch[];
  sales?: Sale[];
  adjustments?: StockAdjustment[];
  purchaseOrders?: PurchaseOrder[];
  requestedItems?: RequestedItem[];
  canUseAiAdvisor: boolean;
  isOffline?: boolean;
  canCreatePo?: boolean;
  userRole?: string;
  planName?: string;
  onOpenBilling?: () => void;
  onNavigateToView?: (navId: SystemNavTarget) => void;
  onCreatePurchaseOrderFromRestock?: (
    draftItems: Array<{
      productId: string;
      productName: string;
      qtyOrdered: number;
      unitCost: number;
      supplierId?: string;
    }>
  ) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

const QUICK_PROMPTS = [
  'Which products are out of stock or running low?',
  'Which products should I restock first and why?',
  'How can I improve net profit margin this period?',
  'What stock is at risk of expiring soon and how should I clear it?',
  'Where is the debtor book ledger and how do I use it?',
  'How do I sell fractions like 0.5 or 1/4 of a product?',
];

export const AiAdvisorPanel: React.FC<AiAdvisorPanelProps> = ({
  tenantId,
  settings,
  branchName,
  snapshot,
  patients,
  products = [],
  batches = [],
  sales = [],
  adjustments = [],
  purchaseOrders = [],
  requestedItems = [],
  canUseAiAdvisor,
  isOffline = false,
  canCreatePo = false,
  userRole,
  planName,
  onOpenBilling,
  onNavigateToView,
  onCreatePurchaseOrderFromRestock,
  onNotify,
}) => {
  const industry = useMemo(() => resolveIndustryDefinition(settings.industryId), [settings.industryId]);
  const quickPrompts = useMemo(() => {
    const sampleProduct = products.find((p) => p.active !== false && p.brandName?.trim());
    if (!sampleProduct) return QUICK_PROMPTS;
    return [
      `Show sales and stock activity for ${sampleProduct.brandName}`,
      ...QUICK_PROMPTS.slice(0, 5),
    ];
  }, [products]);
  const cacheKey = useMemo(
    () => `insight_ai_brief_${tenantId || 'default'}_${branchName}_${snapshot.period.label}`,
    [tenantId, branchName, snapshot.period.label]
  );

  const [brief, setBrief] = useState<AiBusinessBrief | null>(() => {
    try {
      const raw = sessionStorage.getItem(cacheKey);
      return raw ? (JSON.parse(raw) as AiBusinessBrief) : null;
    } catch {
      return null;
    }
  });
  const [generatingBrief, setGeneratingBrief] = useState(false);
  const [briefError, setBriefError] = useState('');

  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState<AiChatTurn[]>([]);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState('');
  const [needsReauth, setNeedsReauth] = useState(false);
  const [reauthing, setReauthing] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [loadedRequests, setLoadedRequests] = useState<RequestedItem[]>(requestedItems);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const lastScrollAtRef = useRef(0);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(cacheKey);
      setBrief(raw ? (JSON.parse(raw) as AiBusinessBrief) : null);
    } catch {
      setBrief(null);
    }
    setBriefError('');
  }, [cacheKey]);

  useEffect(() => {
    if (!canUseAiAdvisor || isOffline) return;
    if (requestedItems.length > 0) {
      setLoadedRequests(requestedItems);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const snap = await getDocs(query(scopedCollection(db, 'requestedItems'), limit(100)));
        if (cancelled) return;
        const rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<RequestedItem, 'id'>) }));
        setLoadedRequests(rows);
      } catch {
        // Non-blocking: AI Advisor still works with sales, inventory, and debt snapshots
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canUseAiAdvisor, isOffline, requestedItems]);

  const contextPayload: AiBusinessContextPayload = useMemo(() => {
    const debtors = patients
      .filter((p) => Number(p.creditBalance || 0) > 0)
      .sort((a, b) => Number(b.creditBalance || 0) - Number(a.creditBalance || 0));
    const totalDebt = debtors.reduce((sum, p) => sum + Number(p.creditBalance || 0), 0);

    const openRequests = loadedRequests
      .filter((r) => r.status === 'pending' || r.status === 'ordered')
      .sort((a, b) => (b.requestCount || 1) - (a.requestCount || 1))
      .slice(0, 8)
      .map((r) => ({
        itemName: r.itemName,
        requestCount: Number(r.requestCount || 1),
        status: r.status,
      }));

    return {
      businessName: settings.pharmacyName || 'Business',
      industry: industry.label,
      branchName,
      periodLabel: snapshot.period.label,
      dailyRevenueGoalKes: Number(settings.dailyRevenueGoal || 50000),
      financials: {
        revenueKes: Number(snapshot.financial.netSalesRevenue.toFixed(2)),
        prevRevenueKes: Number(snapshot.kpis.totalRevenue.previous.toFixed(2)),
        revenuePctChange: snapshot.kpis.totalRevenue.pctChange,
        grossProfitKes: Number(snapshot.financial.grossProfit.toFixed(2)),
        grossMarginPct: Number(snapshot.financial.grossMarginPct.toFixed(1)),
        netProfitKes: Number(snapshot.financial.netProfit.toFixed(2)),
        netMarginPct: Number(snapshot.financial.netMarginPct.toFixed(1)),
        cogsKes: Number(snapshot.financial.cogs.toFixed(2)),
        expensesKes: Number(snapshot.financial.expensesTotal.toFixed(2)),
        discountsKes: Number(snapshot.financial.discounts.toFixed(2)),
        transactions: snapshot.completedSales.length,
        unitsSold: snapshot.kpis.totalProductsSold.current,
        avgBasketKes: Number(snapshot.kpis.avgTransactionValue.current.toFixed(2)),
        refundedCount: snapshot.financial.refundedCount,
      },
      tenderMix: snapshot.paymentBreakdown.map((pm) => ({
        method: pm.label,
        amountKes: Number(pm.collectedAmount.toFixed(2)),
        sharePct: pm.sharePct,
        txns: pm.transactionCount,
      })),
      topProducts: snapshot.productPerformance.highestRevenue.slice(0, 10).map((r) => ({
        name: r.product.brandName,
        unitsSold: r.unitsSold,
        revenueKes: Number(r.revenue.toFixed(2)),
        marginPct: Number(r.marginPct.toFixed(1)),
        stock: r.sellableStock,
      })),
      lowStockAndRestock: snapshot.restockSuggestions.slice(0, 10).map((r) => ({
        name: r.product.brandName,
        currentStock: r.sellableStock,
        reorderLevel: r.reorderLevel,
        suggestedOrderQty: r.recommendedQty,
        daysOfCover: r.daysOfCover,
        estimatedCostKes: Number(r.estimatedOrderCost.toFixed(2)),
      })),
      expiringSoonBatches: snapshot.inventoryReport.expiring30.slice(0, 8).map((e) => ({
        product: e.product?.brandName || e.batch.productId,
        batch: e.batch.batchNumber,
        qty: e.batch.qtyRemaining,
        daysLeft: e.daysRemaining,
        retailValueKes: Number(e.retailValue.toFixed(2)),
      })),
      customerDebt: {
        debtorCount: debtors.length,
        totalBalanceKes: Number(totalDebt.toFixed(2)),
        topDebtors: debtors.slice(0, 5).map((d) => ({
          name: d.fullName,
          balanceKes: Number((d.creditBalance || 0).toFixed(2)),
        })),
      },
      requestedUnavailableGoods: openRequests,
      branchSummary: snapshot.branchReport.rows.slice(0, 8).map((b) => ({
        name: b.branchName,
        revenueKes: Number(b.revenue.toFixed(2)),
        netProfitKes: Number(b.netProfit.toFixed(2)),
        txns: b.transactionsCount,
      })),
      ...(products.length > 0
        ? {
            inventoryCatalog: buildInventoryCatalogPayload(
              products,
              batches,
              Number(settings.lowStockDefaultThreshold || 10)
            ),
          }
        : {}),
    };
  }, [settings, industry.label, branchName, snapshot, patients, products, batches, loadedRequests]);

  if (!canUseAiAdvisor && onOpenBilling) {
    return (
      <PlanUpgradeGate
        mode="upgrade"
        featureKey="ai_advisor"
        title="AI Business Advisor Requires the Premium Plan"
        description="Upgrade to the Premium Plan to unlock AI-powered executive briefs, health scoring, smart restock priorities, and interactive Q&A based on your live sales, stock, credit ledger, and customer requests."
        onOpenBilling={onOpenBilling}
      />
    );
  }

  const handleGenerateBrief = async () => {
    if (isOffline) {
      onNotify('AI Business Advisor requires an internet connection.', 'info');
      return;
    }
    setGeneratingBrief(true);
    setBriefError('');
    setNeedsReauth(false);
    try {
      const nextBrief = await generateAiBriefApi({ tenantId, context: contextPayload });
      setBrief(nextBrief);
      try {
        sessionStorage.setItem(cacheKey, JSON.stringify(nextBrief));
      } catch {
        // Ignore sessionStorage quota issues
      }
      onNotify('AI Executive Brief updated from live business figures.', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to generate AI brief.';
      setNeedsReauth(isAiAuthError(err));
      setBriefError(msg);
      if (/Premium Plan|subscription/i.test(msg) && onOpenBilling) {
        onNotify(msg, 'error');
      }
    } finally {
      setGeneratingBrief(false);
    }
  };

  const handleGoogleReauth = async () => {
    setReauthing(true);
    try {
      await signInWithPopup(auth, googleProvider);
      setNeedsReauth(false);
      setBriefError('');
      setAskError('');
      onNotify('Signed in with Google. You can retry now.', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in cancelled.';
      onNotify(msg, 'error');
    } finally {
      setReauthing(false);
    }
  };

  const handleStopStream = () => {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
  };

  const scrollStreamBottom = (force = false) => {
    const now = Date.now();
    if (!force && now - lastScrollAtRef.current < 140) return;
    lastScrollAtRef.current = now;
    requestAnimationFrame(() => {
      chatEndRef.current?.scrollIntoView({ behavior: force ? 'smooth' : 'auto', block: 'nearest' });
    });
  };

  const handleAsk = async (rawPrompt?: string) => {
    const q = (rawPrompt ?? question).trim();
    if (!q || asking) return;
    if (isOffline) {
      onNotify('AI Business Advisor requires an internet connection.', 'info');
      return;
    }
    setAskError('');
    setNeedsReauth(false);
    const nowIso = new Date().toISOString();
    const nextUserTurn: AiChatTurn = { role: 'user', text: q, createdAt: nowIso };
    const placeholderAssistant: AiChatTurn = { role: 'assistant', text: '', createdAt: nowIso };
    const priorHistory = messages.slice(-6);
    setMessages((prev) => [...prev, nextUserTurn, placeholderAssistant]);
    if (!rawPrompt) setQuestion('');
    setAsking(true);
    scrollStreamBottom(true);

    const controller = new AbortController();
    streamAbortRef.current = controller;
    let receivedAnyText = false;

    try {
      const matchedProductsActivity =
        products.length > 0
          ? findMatchedProductsActivity({
              question: q,
              history: priorHistory,
              products,
              batches,
              sales,
              adjustments,
              purchaseOrders,
              requestedItems: loadedRequests,
              defaultReorderThreshold: Number(settings.lowStockDefaultThreshold || 10),
            })
          : [];

      const finalRes = await streamAiAdvisorApi({
        tenantId,
        question: q,
        history: priorHistory,
        signal: controller.signal,
        context: {
          ...contextPayload,
          ...(matchedProductsActivity.length > 0 ? { matchedProductsActivity } : {}),
        },
        systemContext: {
          currentPage: 'Reports & Analytics → AI Advisor',
          userRole,
          planName,
          industry: industry.label,
          branchName,
        },
        onDelta: (chunk) => {
          receivedAnyText = true;
          setMessages((prev) => {
            if (prev.length === 0) return prev;
            const lastIdx = prev.length - 1;
            const last = prev[lastIdx];
            if (last.role !== 'assistant') return prev;
            const next = [...prev];
            next[lastIdx] = { ...last, text: last.text + chunk };
            return next;
          });
          scrollStreamBottom(false);
        },
        onMeta: (meta) => {
          setMessages((prev) => {
            if (prev.length === 0) return prev;
            const lastIdx = prev.length - 1;
            const last = prev[lastIdx];
            if (last.role !== 'assistant') return prev;
            const next = [...prev];
            next[lastIdx] = {
              ...last,
              text: last.text.trimEnd(),
              suggestedAction: meta.suggestedAction,
              createdAt: meta.generatedAt,
            };
            return next;
          });
        },
      });

      let reportData = undefined;
      if (finalRes.productReport || (isProductReportIntentQuery(q) && matchedProductsActivity.length > 0)) {
        let targetProduct = finalRes.productReport?.productId
          ? products.find((p) => p.id === finalRes.productReport!.productId)
          : undefined;
        if (!targetProduct && finalRes.productReport?.name) {
          const needle = finalRes.productReport.name.trim().toLowerCase();
          targetProduct =
            products.find((p) => p.brandName.toLowerCase() === needle) ||
            products.find((p) => p.brandName.toLowerCase().includes(needle));
        }
        if (!targetProduct && matchedProductsActivity.length > 0) {
          targetProduct = products.find((p) => p.id === matchedProductsActivity[0].productId);
        }
        if (targetProduct) {
          reportData = buildProductReportData(targetProduct, {
            batches,
            sales,
            adjustments,
            purchaseOrders,
            requestedItems: loadedRequests,
          });
        }
      }

      setMessages((prev) => {
        if (prev.length === 0) return prev;
        const lastIdx = prev.length - 1;
        const last = prev[lastIdx];
        if (last.role !== 'assistant') return prev;
        const next = [...prev];
        next[lastIdx] = {
          ...last,
          text: finalRes.answer,
          suggestedAction: finalRes.suggestedAction ?? last.suggestedAction,
          productReport: reportData ?? last.productReport,
          createdAt: finalRes.generatedAt,
        };
        return next;
      });
      scrollStreamBottom(true);
    } catch (err) {
      if (isAiAbortError(err)) {
        if (!receivedAnyText) {
          setMessages((prev) => {
            if (prev.length > 0 && prev[prev.length - 1].role === 'assistant' && !prev[prev.length - 1].text) {
              return prev.slice(0, -1);
            }
            return prev;
          });
        }
        return;
      }
      if (!receivedAnyText) {
        setMessages((prev) => {
          if (prev.length > 0 && prev[prev.length - 1].role === 'assistant' && !prev[prev.length - 1].text) {
            return prev.slice(0, -1);
          }
          return prev;
        });
      }
      const msg = err instanceof Error ? err.message : 'AI Business Advisor could not answer.';
      setNeedsReauth(isAiAuthError(err));
      setAskError(msg);
    } finally {
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null;
      }
      setAsking(false);
    }
  };

  const handleCopy = async (text: string, idx: number) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIdx(idx);
      setTimeout(() => setCopiedIdx((curr) => (curr === idx ? null : curr)), 1800);
    } catch {
      onNotify('Could not copy response.', 'error');
    }
  };

  const handleDraftPo = () => {
    if (!onCreatePurchaseOrderFromRestock || snapshot.restockSuggestions.length === 0) return;
    const draft = snapshot.restockSuggestions.slice(0, 12).map((r) => ({
      productId: r.product.id,
      productName: r.product.brandName,
      qtyOrdered: r.recommendedQty,
      unitCost: r.estimatedUnitCost,
      supplierId: r.preferredSupplierId,
    }));
    onCreatePurchaseOrderFromRestock(draft);
  };

  const scoreColor =
    !brief
      ? 'text-[#1565C0]'
      : brief.healthScore >= 75
      ? 'text-[#16A36A] dark:text-emerald-400'
      : brief.healthScore >= 50
      ? 'text-[#B45309] dark:text-amber-400'
      : 'text-[#E5484D] dark:text-red-400';

  const scoreBar =
    !brief
      ? 'bg-[#1565C0]'
      : brief.healthScore >= 75
      ? 'bg-[#16A36A]'
      : brief.healthScore >= 50
      ? 'bg-[#F5A623]'
      : 'bg-[#E5484D]';

  return (
    <div className="space-y-6">
      {/* AI Executive Brief Card */}
      <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950/70 border border-blue-200 dark:border-blue-800 flex items-center justify-center shrink-0">
              <Sparkles className="w-5 h-5 text-[#1565C0] dark:text-blue-400" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-bold text-[#102A43] dark:text-white">
                  AI Business Advisor
                </h3>
                <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-[#1565C0] dark:text-blue-300 border border-blue-200 dark:border-blue-800">
                  Premium
                </span>
              </div>
              <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
                Executive brief and smart Q&amp;A grounded in {branchName} · {snapshot.period.label}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={generatingBrief || isOffline}
            onClick={() => void handleGenerateBrief()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
          >
            {generatingBrief ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            {brief ? 'Refresh Brief' : 'Generate AI Brief'}
          </button>
        </div>

        {/* Live Context Snapshot Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
          <div className="p-3 rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800">
            <div className="text-[11px] text-[#64748B] dark:text-slate-400">Revenue Analyzed</div>
            <div className="font-mono-num font-bold text-[#102A43] dark:text-white mt-0.5 truncate">
              {formatKES(contextPayload.financials.revenueKes)}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800">
            <div className="text-[11px] text-[#64748B] dark:text-slate-400">Restock Alerts</div>
            <div className="font-mono-num font-bold text-[#102A43] dark:text-white mt-0.5">
              {contextPayload.lowStockAndRestock.length} SKUs
            </div>
          </div>
          <div className="p-3 rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800">
            <div className="text-[11px] text-[#64748B] dark:text-slate-400">Customer Credit</div>
            <div className="font-mono-num font-bold text-[#102A43] dark:text-white mt-0.5 truncate">
              {formatKES(contextPayload.customerDebt.totalBalanceKes)}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800">
            <div className="text-[11px] text-[#64748B] dark:text-slate-400">Catalog Indexed</div>
            <div className="font-mono-num font-bold text-[#102A43] dark:text-white mt-0.5">
              {contextPayload.inventoryCatalog?.activeProducts ?? contextPayload.lowStockAndRestock.length} SKUs
            </div>
          </div>
        </div>

        {briefError && (
          <div className="flex flex-col gap-2.5 p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-xs text-red-700 dark:text-red-300">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{briefError}</span>
            </div>
            {needsReauth && (
              <button
                type="button"
                disabled={reauthing}
                onClick={() => void handleGoogleReauth()}
                className="self-start inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer"
              >
                {reauthing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogIn className="w-3.5 h-3.5" />}
                Sign in with Google
              </button>
            )}
          </div>
        )}

        {!brief && !generatingBrief && (
          <div className="p-6 text-center rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-dashed border-[#CBD5E1] dark:border-slate-700 space-y-2">
            <TrendingUp className="w-6 h-6 text-[#1565C0] dark:text-blue-400 mx-auto" />
            <div className="text-sm font-bold text-[#102A43] dark:text-slate-100">
              Ready to analyze your live business performance
            </div>
            <p className="text-xs text-[#64748B] dark:text-slate-400 max-w-lg mx-auto">
              Click <strong>Generate AI Brief</strong> to get a health score, key profit and margin findings, expiring stock warnings, customer credit check, and prioritized restock recommendations.
            </p>
          </div>
        )}

        {generatingBrief && !brief && (
          <div className="p-8 flex flex-col items-center justify-center gap-2.5 rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800 text-xs text-[#64748B] dark:text-slate-400">
            <Loader2 className="w-6 h-6 animate-spin text-[#1565C0]" />
            <span>Analyzing sales, margins, batches, credit balances, and customer requests…</span>
          </div>
        )}

        {brief && (
          <div className="space-y-5">
            {/* Headline + Score */}
            <div className="p-4 rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1 min-w-0">
                <div className="text-sm sm:text-base font-extrabold text-[#102A43] dark:text-white leading-snug">
                  {brief.headline}
                </div>
                <p className="text-xs text-[#475569] dark:text-slate-300 leading-relaxed">
                  {brief.summary}
                </p>
                <div className="text-[11px] text-[#64748B] dark:text-slate-500 pt-0.5">
                  Generated {new Date(brief.generatedAt).toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit' })}
                </div>
              </div>
              <div className="shrink-0 sm:w-36 sm:text-right space-y-1.5">
                <div className="text-[11px] font-semibold text-[#64748B] dark:text-slate-400 uppercase tracking-wider">
                  Health Score
                </div>
                <div className={`font-mono-num text-3xl font-extrabold leading-none ${scoreColor}`}>
                  {brief.healthScore}
                  <span className="text-sm font-semibold text-[#64748B]">/100</span>
                </div>
                <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div className={`h-full rounded-full ${scoreBar}`} style={{ width: `${brief.healthScore}%` }} />
                </div>
              </div>
            </div>

            {/* Prioritized Highlights */}
            {brief.highlights.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {brief.highlights.map((h, idx) => {
                  const badgeCls =
                    h.priority === 'high'
                      ? 'bg-red-50 dark:bg-red-950/60 text-[#E5484D] dark:text-red-400 border-red-200 dark:border-red-900/60'
                      : h.priority === 'medium'
                      ? 'bg-amber-50 dark:bg-amber-950/60 text-[#B45309] dark:text-amber-300 border-amber-200 dark:border-amber-900/60'
                      : 'bg-emerald-50 dark:bg-emerald-950/60 text-[#16A36A] dark:text-emerald-400 border-emerald-200 dark:border-emerald-900/60';
                  return (
                    <div
                      key={`${h.title}-${idx}`}
                      className="p-3.5 rounded-xl bg-white dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded border ${badgeCls}`}>
                          {h.priority} · {h.category}
                        </span>
                      </div>
                      <div className="text-xs font-bold text-[#102A43] dark:text-slate-100 leading-snug">
                        {h.title}
                      </div>
                      <p className="text-[11px] text-[#64748B] dark:text-slate-400 leading-relaxed">
                        {h.detail}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Action Plan & Restock Focus */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {brief.actionPlan.length > 0 && (
                <div className="p-4 rounded-xl bg-[#F4F7FB]/80 dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800 space-y-2.5">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-[#102A43] dark:text-slate-200">
                    Recommended Action Plan
                  </h4>
                  <ul className="space-y-2">
                    {brief.actionPlan.map((step, idx) => (
                      <li key={idx} className="flex items-start gap-2 text-xs text-[#334155] dark:text-slate-300">
                        <CheckCircle2 className="w-4 h-4 text-[#16A36A] shrink-0 mt-0.5" />
                        <span className="leading-relaxed">{step}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {brief.restockFocus.length > 0 && (
                <div className="p-4 rounded-xl bg-[#F4F7FB]/80 dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-[#102A43] dark:text-slate-200">
                      Restock &amp; Stock Priority
                    </h4>
                    {canCreatePo && onCreatePurchaseOrderFromRestock && snapshot.restockSuggestions.length > 0 && (
                      <button
                        type="button"
                        onClick={handleDraftPo}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1565C0] dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        Draft PO <ArrowRight className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                  <div className="space-y-2">
                    {brief.restockFocus.map((item, idx) => (
                      <div
                        key={`${item.product}-${idx}`}
                        className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 text-xs space-y-0.5"
                      >
                        <div className="font-bold text-[#102A43] dark:text-slate-100">{item.product}</div>
                        <div className="text-[11px] text-[#64748B] dark:text-slate-400">{item.reason}</div>
                        {item.suggestedAction && (
                          <div className="text-[11px] font-semibold text-[#1565C0] dark:text-blue-400">
                            {item.suggestedAction}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Interactive Ask AI Advisor Card */}
      <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
              Ask Your Business Advisor
            </h3>
            <p className="text-[11px] text-[#64748B] dark:text-slate-400">
              Ask about any product by name, SKU, or barcode—plus sales history, stock adjustments, purchase orders, margins, or expiry risk
            </p>
          </div>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                handleStopStream();
                setMessages([]);
                setAskError('');
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#F4F7FB] dark:bg-slate-800 text-[11px] font-semibold text-[#64748B] dark:text-slate-300 hover:text-red-600 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              Clear chat
            </button>
          )}
        </div>

        {/* Starter Question Chips */}
        <div className="flex flex-wrap gap-2">
          {quickPrompts.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={asking || isOffline}
              onClick={() => void handleAsk(prompt)}
              className="px-3 py-1.5 rounded-xl bg-[#F4F7FB] dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-blue-950/50 border border-[#E5EAF0] dark:border-slate-700 hover:border-blue-300 text-[11px] font-semibold text-[#102A43] dark:text-slate-200 transition-colors cursor-pointer disabled:opacity-50 text-left"
            >
              {prompt}
            </button>
          ))}
        </div>

        {/* Conversation Thread */}
        {messages.length > 0 && (
          <div className="max-h-96 overflow-y-auto space-y-3 p-3 rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800">
            {messages.map((m, idx) => {
              const isActiveStream = asking && m.role === 'assistant' && idx === messages.length - 1;
              return (
                <div
                  key={idx}
                  className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[90%] sm:max-w-[82%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                      m.role === 'user'
                        ? 'bg-[#1565C0] text-white'
                        : 'bg-white dark:bg-slate-900 text-[#102A43] dark:text-slate-100 border border-[#E5EAF0] dark:border-slate-800'
                    }`}
                  >
                    {isActiveStream && !m.text ? (
                      <span className="inline-flex items-center gap-2 text-[#64748B]">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1565C0]" />
                        Thinking…
                      </span>
                    ) : (
                      <div>
                        {m.text}
                        {isActiveStream && (
                          <span
                            aria-hidden="true"
                            className="inline-block w-1.5 h-3.5 ml-0.5 align-middle bg-[#1565C0] dark:bg-blue-400 animate-pulse rounded-xs"
                          />
                        )}
                      </div>
                    )}
                    {m.role === 'assistant' && !isActiveStream && m.productReport && (
                      <div className="whitespace-normal">
                        <AiProductReportCard
                          report={m.productReport}
                          storeName={settings.pharmacyName || 'Store'}
                        />
                      </div>
                    )}
                    {m.role === 'assistant' && !isActiveStream && m.text && (
                      <div className="mt-2 pt-1.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                        {m.suggestedAction && onNavigateToView ? (
                          <button
                            type="button"
                            onClick={() => onNavigateToView(m.suggestedAction!.navId)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#1565C0] hover:bg-[#104E96] text-white text-[11px] font-semibold cursor-pointer"
                          >
                            <span>{m.suggestedAction.label}</span>
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        ) : (
                          <span />
                        )}
                        <button
                          type="button"
                          onClick={() => void handleCopy(m.text, idx)}
                          className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#64748B] hover:text-[#1565C0] cursor-pointer"
                        >
                          {copiedIdx === idx ? (
                            <>
                              <Check className="w-3 h-3 text-[#16A36A]" /> Copied
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" /> Copy
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            <div ref={chatEndRef} />
          </div>
        )}

        {askError && (
          <div className="flex flex-col gap-2 p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-xs text-red-700 dark:text-red-300">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{askError}</span>
            </div>
            {needsReauth && (
              <button
                type="button"
                disabled={reauthing}
                onClick={() => void handleGoogleReauth()}
                className="self-start inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer"
              >
                {reauthing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogIn className="w-3.5 h-3.5" />}
                Sign in with Google
              </button>
            )}
          </div>
        )}

        {/* Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleAsk();
          }}
          className="flex items-end gap-2"
        >
          <textarea
            rows={2}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleAsk();
              }
            }}
            placeholder="Ask about a specific product name (e.g. sales, batches, adjustments, POs) or your business…"
            className="flex-1 px-3.5 py-2.5 rounded-xl bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 text-xs text-[#102A43] dark:text-slate-100 placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#1565C0]/30 resize-none"
          />
          {asking ? (
            <button
              type="button"
              onClick={handleStopStream}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition-colors cursor-pointer shrink-0 h-11"
              aria-label="Stop generating response"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span className="hidden sm:inline">Stop</span>
            </button>
          ) : (
            <button
              type="submit"
              disabled={isOffline || !question.trim()}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer shrink-0 h-11"
            >
              <Send className="w-4 h-4" />
              <span className="hidden sm:inline">Ask</span>
            </button>
          )}
        </form>
      </div>
    </div>
  );
};
