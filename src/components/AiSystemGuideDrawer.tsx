import React, { useEffect, useMemo, useRef, useState } from 'react';
import { signInWithPopup } from 'firebase/auth';
import { getDocs, limit, query } from 'firebase/firestore';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  LogIn,
  Send,
  ShoppingCart,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  isAiAbortError,
  isAiAuthError,
  streamAiAdvisorApi,
  type AiBusinessContextPayload,
  type AiChatTurn,
} from '../lib/aiAdvisorApi';
import {
  buildInventoryCatalogPayload,
  findMatchedProductsActivity,
} from '../lib/aiCatalogContext';
import {
  actionRequiresConfirmation,
  buildAiActionContext,
  buildProductReportData,
  executeAiAction,
  getActionButtonLabel,
  isProductReportIntentQuery,
  type AiActionPayload,
  type AiStructuredProductReport,
} from '../lib/aiActions';
import {
  buildSaleCandidatesPayload,
  type AiSaleDraft,
} from '../lib/aiSaleDraft';
import { daysUntilExpiry, getFefoBatches } from '../lib/clinical';
import { auth, db, googleProvider } from '../lib/firebase';
import { resolveIndustryDefinition } from '../lib/industryRegistry';
import type { SystemNavTarget } from '../lib/systemGuideKnowledge';
import { scopedCollection } from '../lib/tenantScope';
import type {
  Branch,
  CartItem,
  Expense,
  HeldCart,
  InventoryBatch,
  Patient,
  Product,
  PurchaseOrder,
  RequestedItem,
  Sale,
  Shift,
  StaffMember,
  StockAdjustment,
  StoreSettings,
  Supplier,
} from '../types/pharmacy';
import { AiProductReportCard } from './AiProductReportCard';
import { PlanUpgradeGate } from './PlanUpgradeGate';

interface AiSystemGuideDrawerProps {
  open: boolean;
  onClose: () => void;
  tenantId?: string;
  currentPage: SystemNavTarget;
  currentPageLabel: string;
  userRole: string;
  planName: string;
  accessiblePages: string[];
  settings: StoreSettings;
  branchName: string;
  activeBranchId?: string;
  staff?: StaffMember;
  branches?: Branch[];
  sales: Sale[];
  products: Product[];
  batches: InventoryBatch[];
  patients: Patient[];
  expenses: Expense[];
  suppliers?: Supplier[];
  adjustments?: StockAdjustment[];
  purchaseOrders?: PurchaseOrder[];
  cart?: CartItem[];
  setCart?: React.Dispatch<React.SetStateAction<CartItem[]>>;
  heldCarts?: HeldCart[];
  setHeldCarts?: React.Dispatch<React.SetStateAction<HeldCart[]>>;
  selectedPatientId?: string;
  setSelectedPatientId?: React.Dispatch<React.SetStateAction<string>>;
  activeShift?: Shift | null;
  onOpenShiftModal?: () => void;
  setTheme?: (theme: 'light' | 'dark') => void;
  canUseAiAdvisor: boolean;
  isOffline?: boolean;
  onNavigate: (navId: SystemNavTarget) => void;
  onOpenBilling: () => void;
  onExecuteSaleDraft?: (draft: AiSaleDraft) => boolean;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

const BASE_GUIDE_QUICK_PROMPTS = [
  'Which products are currently out of stock or running low?',
  'Where is the debtor book ledger and how do I record a payment?',
  'How do I sell fractions or decimals like 0.5 or 1/4?',
  'How do I scan a product package to auto-fill details?',
  'How do I set up M-Pesa STK Push or test email?',
];

export const AiSystemGuideDrawer: React.FC<AiSystemGuideDrawerProps> = ({
  open,
  onClose,
  tenantId,
  currentPage,
  currentPageLabel,
  userRole,
  planName,
  accessiblePages,
  settings,
  branchName,
  activeBranchId = 'main',
  staff,
  branches = [],
  sales,
  products,
  batches,
  patients,
  expenses,
  suppliers = [],
  adjustments = [],
  purchaseOrders = [],
  cart = [],
  setCart,
  heldCarts = [],
  setHeldCarts,
  selectedPatientId = '',
  setSelectedPatientId,
  activeShift = null,
  onOpenShiftModal,
  setTheme,
  canUseAiAdvisor,
  isOffline = false,
  onNavigate,
  onOpenBilling,
  onExecuteSaleDraft,
  onNotify,
}) => {
  const industry = useMemo(() => resolveIndustryDefinition(settings.industryId), [settings.industryId]);
  const quickPrompts = useMemo(() => {
    const sampleProduct = products.find((p) => p.active !== false && p.brandName?.trim());
    if (!sampleProduct) return BASE_GUIDE_QUICK_PROMPTS;
    const inStockProduct =
      products.find(
        (p) =>
          p.active !== false &&
          p.brandName?.trim() &&
          getFefoBatches(p.id, batches).reduce((s, b) => s + Number(b.qtyRemaining || 0), 0) > 0
      ) || sampleProduct;
    return [
      `Give me a tabled report for ${sampleProduct.brandName} with timestamps`,
      `Sell 1 ${inStockProduct.brandName} via M-Pesa`,
      `Add requested item: Vitamin C 1000mg for walk-in customer`,
      ...BASE_GUIDE_QUICK_PROMPTS.slice(0, 4),
    ];
  }, [products, batches]);
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState<AiChatTurn[]>([]);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const [needsReauth, setNeedsReauth] = useState(false);
  const [reauthing, setReauthing] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [loadedRequests, setLoadedRequests] = useState<RequestedItem[]>([]);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const lastScrollAtRef = useRef(0);

  useEffect(() => {
    if (!open && streamAbortRef.current) {
      streamAbortRef.current.abort();
      streamAbortRef.current = null;
    }
  }, [open]);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!open || !canUseAiAdvisor || isOffline) return;
    let cancelled = false;
    void (async () => {
      try {
        const snap = await getDocs(query(scopedCollection(db, 'requestedItems'), limit(50)));
        if (cancelled) return;
        setLoadedRequests(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<RequestedItem, 'id'>) })));
      } catch {
        // Non-blocking
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, canUseAiAdvisor, isOffline]);

  const contextPayload: AiBusinessContextPayload = useMemo(() => {
    const completed = sales.filter((s) => s.status !== 'refunded');
    const revenue = completed.reduce((sum, s) => sum + Number(s.grandTotal || 0), 0);
    let cogs = 0;
    let units = 0;
    const productStats = new Map<string, { name: string; units: number; revenue: number; stock: number }>();

    for (const s of completed) {
      for (const item of s.items) {
        cogs += Number(item.costPrice || 0) * Number(item.qty || 0);
        units += Number(item.qty || 0);
        const cur = productStats.get(item.productId) || {
          name: item.name,
          units: 0,
          revenue: 0,
          stock: 0,
        };
        cur.units += Number(item.qty || 0);
        cur.revenue += Number(item.lineTotal || 0);
        productStats.set(item.productId, cur);
      }
    }
    const grossProfit = revenue - cogs;
    const expTotal = expenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);
    const netProfit = grossProfit - expTotal;

    const tenderTotals = new Map<string, { amount: number; txns: number }>();
    for (const s of completed) {
      for (const p of s.payments || []) {
        const prev = tenderTotals.get(p.method) || { amount: 0, txns: 0 };
        prev.amount += Number(p.amount || 0);
        prev.txns += 1;
        tenderTotals.set(p.method, prev);
      }
    }

    const lowStock = products
      .filter((p) => p.active !== false)
      .map((p) => {
        const stock = getFefoBatches(p.id, batches).reduce((s, b) => s + Number(b.qtyRemaining || 0), 0);
        return { p, stock };
      })
      .filter((x) => x.stock <= Number(x.p.reorderLevel || settings.lowStockDefaultThreshold || 10))
      .slice(0, 8)
      .map((x) => ({
        name: x.p.brandName,
        currentStock: Math.round(x.stock * 1000) / 1000,
        reorderLevel: Number(x.p.reorderLevel || settings.lowStockDefaultThreshold || 10),
        suggestedOrderQty: Math.max(10, Number(x.p.reorderLevel || 10) * 2),
        daysOfCover: null,
        estimatedCostKes: 0,
      }));

    const expiringSoon = batches
      .filter((b) => b.status === 'active' && b.qtyRemaining > 0)
      .map((b) => ({ b, days: daysUntilExpiry(b.expiryDate) }))
      .filter((x) => x.days > 0 && x.days <= 30)
      .sort((a, b) => a.days - b.days)
      .slice(0, 6)
      .map((x) => ({
        product: products.find((p) => p.id === x.b.productId)?.brandName || x.b.productId,
        batch: x.b.batchNumber,
        qty: x.b.qtyRemaining,
        daysLeft: x.days,
        retailValueKes: Number((x.b.qtyRemaining * x.b.sellingPrice).toFixed(2)),
      }));

    const debtors = patients
      .filter((p) => Number(p.creditBalance || 0) > 0)
      .sort((a, b) => Number(b.creditBalance || 0) - Number(a.creditBalance || 0));

    return {
      businessName: settings.pharmacyName || 'Business',
      industry: industry.label,
      branchName,
      periodLabel: 'All Recorded Workspace Activity',
      dailyRevenueGoalKes: Number(settings.dailyRevenueGoal || 50000),
      financials: {
        revenueKes: Number(revenue.toFixed(2)),
        prevRevenueKes: 0,
        revenuePctChange: null,
        grossProfitKes: Number(grossProfit.toFixed(2)),
        grossMarginPct: revenue > 0 ? Number(((grossProfit / revenue) * 100).toFixed(1)) : 0,
        netProfitKes: Number(netProfit.toFixed(2)),
        netMarginPct: revenue > 0 ? Number(((netProfit / revenue) * 100).toFixed(1)) : 0,
        cogsKes: Number(cogs.toFixed(2)),
        expensesKes: Number(expTotal.toFixed(2)),
        discountsKes: Number(completed.reduce((sum, s) => sum + Number(s.discountTotal || 0), 0).toFixed(2)),
        transactions: completed.length,
        unitsSold: Math.round(units * 1000) / 1000,
        avgBasketKes: completed.length > 0 ? Number((revenue / completed.length).toFixed(2)) : 0,
        refundedCount: sales.filter((s) => s.status === 'refunded').length,
      },
      tenderMix: Array.from(tenderTotals.entries()).map(([method, v]) => ({
        method: method.toUpperCase(),
        amountKes: Number(v.amount.toFixed(2)),
        sharePct: revenue > 0 ? Math.round((v.amount / revenue) * 100) : 0,
        txns: v.txns,
      })),
      topProducts: Array.from(productStats.values())
        .sort((a, b) => b.revenue - a.revenue)
        .slice(0, 6)
        .map((r) => ({
          name: r.name,
          unitsSold: Math.round(r.units * 1000) / 1000,
          revenueKes: Number(r.revenue.toFixed(2)),
          marginPct: 0,
          stock: r.stock,
        })),
      lowStockAndRestock: lowStock,
      expiringSoonBatches: expiringSoon,
      customerDebt: {
        debtorCount: debtors.length,
        totalBalanceKes: Number(debtors.reduce((s, p) => s + Number(p.creditBalance || 0), 0).toFixed(2)),
        topDebtors: debtors.slice(0, 5).map((d) => ({
          name: d.fullName,
          balanceKes: Number((d.creditBalance || 0).toFixed(2)),
        })),
      },
      requestedUnavailableGoods: loadedRequests
        .filter((r) => r.status === 'pending' || r.status === 'ordered')
        .slice(0, 6)
        .map((r) => ({
          itemName: r.itemName,
          requestCount: Number(r.requestCount || 1),
          status: r.status,
        })),
      branchSummary: [],
      inventoryCatalog: buildInventoryCatalogPayload(
        products,
        batches,
        Number(settings.lowStockDefaultThreshold || 10)
      ),
    };
  }, [sales, products, batches, patients, expenses, settings, industry.label, branchName, loadedRequests]);

  const hasAnyReport = useMemo(() => messages.some((m) => Boolean(m.productReport)), [messages]);

  if (!open) return null;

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

  const refreshLoadedRequests = async () => {
    if (isOffline) return;
    try {
      const snap = await getDocs(query(scopedCollection(db, 'requestedItems'), limit(50)));
      setLoadedRequests(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<RequestedItem, 'id'>) })));
    } catch {
      // Non-blocking
    }
  };

  const runActionOnMessage = async (msgIdx: number, actionToRun: AiActionPayload) => {
    if (!staff || !setCart || !setHeldCarts || !setSelectedPatientId || !onOpenShiftModal || !setTheme) {
      setMessages((prev) => {
        const next = [...prev];
        if (next[msgIdx]) {
          next[msgIdx] = {
            ...next[msgIdx],
            actionStatus: 'failed',
            actionResult: { ok: false, message: 'Action executor is not ready in this view.' },
          };
        }
        return next;
      });
      return;
    }

    setMessages((prev) => {
      const next = [...prev];
      if (next[msgIdx]) {
        next[msgIdx] = { ...next[msgIdx], action: actionToRun, actionStatus: 'running' };
      }
      return next;
    });

    const result = await executeAiAction(actionToRun, {
      staff,
      settings,
      activeBranchId,
      activeBranchName: branchName,
      isOffline,
      products,
      batches,
      patients,
      suppliers,
      requestedItems: loadedRequests,
      expenses,
      purchaseOrders,
      cart,
      setCart,
      heldCarts,
      setHeldCarts,
      selectedPatientId,
      setSelectedPatientId,
      activeShift,
      onOpenShiftModal,
      setTheme,
    });

    setMessages((prev) => {
      const next = [...prev];
      if (next[msgIdx]) {
        next[msgIdx] = {
          ...next[msgIdx],
          action: actionToRun,
          actionStatus: result.ok ? 'done' : 'failed',
          actionResult: result,
        };
      }
      return next;
    });

    onNotify(result.message, result.ok ? 'success' : result.blocked ? 'info' : 'error');
    if (result.ok && actionToRun.type.includes('requested_item')) {
      void refreshLoadedRequests();
    }
  };

  const resolveProductReport = (
    req: { productId?: string; name?: string } | undefined,
    matchedDossiers: Array<{ productId?: string; name?: string }>
  ): AiStructuredProductReport | undefined => {
    let targetProduct: Product | undefined;
    if (req?.productId) {
      targetProduct = products.find((p) => p.id === req.productId);
    }
    if (!targetProduct && req?.name) {
      const needle = req.name.trim().toLowerCase();
      targetProduct =
        products.find((p) => p.brandName.toLowerCase() === needle) ||
        products.find((p) => p.brandName.toLowerCase().includes(needle) || needle.includes(p.brandName.toLowerCase()));
    }
    if (!targetProduct && matchedDossiers.length > 0) {
      const d = matchedDossiers[0];
      if (d.productId) {
        targetProduct = products.find((p) => p.id === d.productId);
      }
    }
    if (!targetProduct) return undefined;
    return buildProductReportData(targetProduct, {
      batches,
      sales,
      adjustments,
      purchaseOrders,
      requestedItems: loadedRequests,
    });
  };

  const handleAsk = async (rawPrompt?: string) => {
    const q = (rawPrompt ?? question).trim();
    if (!q || asking) return;
    if (isOffline) {
      onNotify('AI System Guide requires an internet connection.', 'info');
      return;
    }
    setError('');
    setNeedsReauth(false);
    const nowIso = new Date().toISOString();
    const nextUser: AiChatTurn = { role: 'user', text: q, createdAt: nowIso };
    const placeholderAssistant: AiChatTurn = { role: 'assistant', text: '', createdAt: nowIso };
    const history = messages.slice(-6);
    const targetAssistantIdx = messages.length + 1;
    setMessages((prev) => [...prev, nextUser, placeholderAssistant]);
    if (!rawPrompt) setQuestion('');
    setAsking(true);
    scrollStreamBottom(true);

    const controller = new AbortController();
    streamAbortRef.current = controller;
    let receivedAnyText = false;

    try {
      const matchedProductsActivity = findMatchedProductsActivity({
        question: q,
        history,
        products,
        batches,
        sales,
        adjustments,
        purchaseOrders,
        requestedItems: loadedRequests,
        defaultReorderThreshold: Number(settings.lowStockDefaultThreshold || 10),
      });
      const saleCandidates = buildSaleCandidatesPayload({
        question: q,
        history,
        products,
        batches,
        patients,
      });
      const actionContext = buildAiActionContext({
        question: q,
        products,
        batches,
        patients,
        suppliers,
        requestedItems: loadedRequests,
        expenses,
        purchaseOrders,
        branches,
      });

      const finalRes = await streamAiAdvisorApi({
        tenantId,
        question: q,
        history,
        signal: controller.signal,
        context: {
          ...contextPayload,
          ...(matchedProductsActivity.length > 0 ? { matchedProductsActivity } : {}),
          ...(saleCandidates ? { saleCandidates } : {}),
          ...(actionContext ? { actionContext } : {}),
        },
        systemContext: {
          currentPage: currentPageLabel,
          userRole,
          planName,
          industry: industry.label,
          branchName,
          accessiblePages,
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
              saleDraft: meta.saleDraft ?? last.saleDraft,
              action: meta.action ?? last.action,
              createdAt: meta.generatedAt,
            };
            return next;
          });
        },
      });

      const shouldBuildReport = Boolean(finalRes.productReport) || (isProductReportIntentQuery(q) && matchedProductsActivity.length > 0);
      const reportData = shouldBuildReport
        ? resolveProductReport(finalRes.productReport, matchedProductsActivity)
        : undefined;

      const resolvedAction = finalRes.action;
      const needsConfirm = resolvedAction ? actionRequiresConfirmation(resolvedAction) : false;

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
          saleDraft: finalRes.saleDraft ?? last.saleDraft,
          action: resolvedAction ?? last.action,
          actionStatus: resolvedAction ? (needsConfirm ? 'pending_confirm' : 'running') : last.actionStatus,
          productReport: reportData ?? last.productReport,
          createdAt: finalRes.generatedAt,
        };
        return next;
      });
      scrollStreamBottom(true);

      // Automatically stage & open POS checkout when the user gave an explicit sale command
      if (finalRes.saleDraft?.openCheckout && onExecuteSaleDraft) {
        onExecuteSaleDraft(finalRes.saleDraft);
      }

      // Automatically run safe operational actions (destructive/money actions stay pending user confirmation)
      if (resolvedAction && !needsConfirm) {
        void runActionOnMessage(targetAssistantIdx, resolvedAction);
      }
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
      setNeedsReauth(isAiAuthError(err));
      setError(err instanceof Error ? err.message : 'Could not reach AI System Guide.');
    } finally {
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null;
      }
      setAsking(false);
    }
  };

  const handleGoogleReauth = async () => {
    setReauthing(true);
    try {
      await signInWithPopup(auth, googleProvider);
      setNeedsReauth(false);
      setError('');
      onNotify('Signed in with Google. You can ask your question again.', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in cancelled.';
      onNotify(msg, 'error');
    } finally {
      setReauthing(false);
    }
  };

  const handleCopy = async (text: string, idx: number) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIdx(idx);
      setTimeout(() => setCopiedIdx((curr) => (curr === idx ? null : curr)), 1800);
    } catch {
      onNotify('Could not copy answer.', 'error');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        className={`relative z-10 w-full ${
          hasAnyReport ? 'max-w-2xl' : 'max-w-md'
        } transition-all bg-white dark:bg-slate-900 border-l border-[#E5EAF0] dark:border-slate-800 shadow-2xl flex flex-col h-full`}
        aria-label="AI System Guide & Business Advisor"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/70 border border-blue-200 dark:border-blue-800 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-[#1565C0] dark:text-blue-400" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-[#102A43] dark:text-white truncate">
                AI System Guide &amp; Advisor
              </h2>
              <p className="text-[11px] text-[#64748B] dark:text-slate-400 truncate">
                Viewing: {currentPageLabel} · {planName}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  handleStopStream();
                  setMessages([]);
                  setError('');
                }}
                title="Clear conversation"
                className="p-2 rounded-lg text-[#64748B] hover:text-red-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close AI System Guide"
              className="p-2 rounded-lg text-[#64748B] hover:text-[#102A43] dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        {!canUseAiAdvisor ? (
          <div className="flex-1 overflow-y-auto p-5">
            <PlanUpgradeGate
              mode="upgrade"
              featureKey="ai_advisor"
              title="AI System Guide & Business Advisor"
              description="Upgrade to the Premium Plan to ask where any feature lives, get step-by-step guidance with one-click page links, and analyze your live sales, stock, expiry, and credit ledger."
              onOpenBilling={() => {
                onClose();
                onOpenBilling();
              }}
            />
          </div>
        ) : (
          <>
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {messages.length === 0 && (
                <div className="space-y-3">
                  <div className="p-3.5 rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800 text-xs text-[#475569] dark:text-slate-300 leading-relaxed">
                    Ask me to <strong>stage a sale up to checkout</strong>, generate a <strong>tabled product report with timestamps</strong> (CSV &amp; Print), or run <strong>safe system actions</strong> (add/update/archive/delete products, requested items, customers, expenses, suppliers, POs, stock adjustments). Credentials like Daraja &amp; eTIMS remain protected in Settings.
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                      Try asking
                    </div>
                    <div className="flex flex-col gap-1.5">
                      {quickPrompts.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          disabled={asking || isOffline}
                          onClick={() => void handleAsk(prompt)}
                          className="w-full text-left px-3 py-2 rounded-xl bg-white dark:bg-slate-800/80 hover:bg-blue-50 dark:hover:bg-blue-950/50 border border-[#E5EAF0] dark:border-slate-700 hover:border-blue-300 text-xs font-medium text-[#102A43] dark:text-slate-200 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {messages.map((m, idx) => {
                const isActiveStream = asking && m.role === 'assistant' && idx === messages.length - 1;
                return (
                  <div
                    key={idx}
                    className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`${
                        m.productReport ? 'max-w-[98%] w-full' : 'max-w-[90%]'
                      } rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                        m.role === 'user'
                          ? 'bg-[#1565C0] text-white'
                          : 'bg-[#F4F7FB] dark:bg-slate-950 text-[#102A43] dark:text-slate-100 border border-[#E5EAF0] dark:border-slate-800'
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

                      {/* Live Interactive Timestamped Product Report Card */}
                      {m.role === 'assistant' && !isActiveStream && m.productReport && (
                        <div className="whitespace-normal">
                          <AiProductReportCard
                            report={m.productReport}
                            storeName={settings.pharmacyName || 'Store'}
                          />
                        </div>
                      )}

                      {/* Action Confirmation / Execution Status Card */}
                      {m.role === 'assistant' && !isActiveStream && m.action && (
                        <div className="mt-2.5 whitespace-normal rounded-xl border border-[#CBD5E1] dark:border-slate-700 bg-white dark:bg-slate-900 p-2.5 text-[11px]">
                          {m.actionStatus === 'pending_confirm' && (
                            <div className="space-y-2">
                              <div className="flex items-start gap-2 text-amber-800 dark:text-amber-300">
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                <div>
                                  <div className="font-bold">Confirm Action</div>
                                  <div className="text-[10px] text-[#475569] dark:text-slate-300">
                                    {m.action.summary}
                                  </div>
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void runActionOnMessage(idx, m.action!)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[10px] font-semibold cursor-pointer"
                                >
                                  <Check className="w-3 h-3" />
                                  {getActionButtonLabel(m.action)}
                                </button>
                                {m.action.type === 'delete_product' && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void runActionOnMessage(idx, {
                                        type: 'archive_product',
                                        summary: `Archive product instead of deleting`,
                                        params: m.action!.params,
                                      })
                                    }
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-semibold cursor-pointer"
                                  >
                                    <Archive className="w-3 h-3" />
                                    Archive Instead
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setMessages((prev) => {
                                      const next = [...prev];
                                      if (next[idx]) next[idx] = { ...next[idx], actionStatus: 'cancelled' };
                                      return next;
                                    })
                                  }
                                  className="px-2.5 py-1 rounded-lg border border-[#CBD5E1] dark:border-slate-700 text-[#475569] dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-[10px] font-semibold cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          )}

                          {m.actionStatus === 'running' && (
                            <div className="flex items-center gap-2 text-[#1565C0] dark:text-blue-400">
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              <span>Running: {m.action.summary}…</span>
                            </div>
                          )}

                          {m.actionStatus === 'cancelled' && (
                            <div className="text-[#64748B] dark:text-slate-400">
                              Action cancelled. No changes were made.
                            </div>
                          )}

                          {(m.actionStatus === 'done' || m.actionStatus === 'failed') && m.actionResult && (
                            <div
                              className={`flex flex-wrap items-center justify-between gap-2 ${
                                m.actionResult.ok
                                  ? 'text-[#16A36A] dark:text-emerald-400'
                                  : 'text-red-600 dark:text-red-400'
                              }`}
                            >
                              <div className="flex items-start gap-1.5 min-w-0">
                                {m.actionResult.ok ? (
                                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                ) : (
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                )}
                                <span className="font-medium">{m.actionResult.message}</span>
                              </div>
                              {m.actionResult.navTarget && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onNavigate(m.actionResult!.navTarget!);
                                    onClose();
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#1565C0] hover:bg-[#104E96] text-white text-[10px] font-semibold cursor-pointer shrink-0"
                                >
                                  <span>{m.actionResult.navLabel || 'Open'}</span>
                                  <ArrowRight className="w-2.5 h-2.5" />
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {m.role === 'assistant' && !isActiveStream && m.text && (
                        <div className="mt-2.5 pt-2 border-t border-[#E5EAF0] dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {m.saleDraft && onExecuteSaleDraft && (
                              <button
                                type="button"
                                onClick={() => onExecuteSaleDraft({ ...m.saleDraft!, openCheckout: true })}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#16A36A] hover:bg-[#128A58] text-white text-[11px] font-semibold cursor-pointer"
                              >
                                <ShoppingCart className="w-3 h-3" />
                                <span>Open Checkout in POS</span>
                              </button>
                            )}
                            {m.suggestedAction && !m.saleDraft && !m.actionResult?.navTarget && (
                              <button
                                type="button"
                                onClick={() => {
                                  onNavigate(m.suggestedAction!.navId);
                                  onClose();
                                }}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1565C0] hover:bg-[#104E96] text-white text-[11px] font-semibold cursor-pointer"
                              >
                                <span>{m.suggestedAction.label}</span>
                                <ArrowRight className="w-3 h-3" />
                              </button>
                            )}
                          </div>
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

              {error && (
                <div className="flex flex-col gap-2 p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-xs text-red-700 dark:text-red-300">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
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
              <div ref={chatEndRef} />
            </div>

            {/* Composer */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleAsk();
              }}
              className="p-4 border-t border-[#E5EAF0] dark:border-slate-800 flex items-end gap-2 shrink-0 bg-white dark:bg-slate-900"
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
                placeholder="Sell items, request a tabled product report, or run any safe action…"
                className="flex-1 px-3 py-2 rounded-xl bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 text-xs text-[#102A43] dark:text-slate-100 placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#1565C0]/30 resize-none"
              />
              {asking ? (
                <button
                  type="button"
                  onClick={handleStopStream}
                  className="inline-flex items-center justify-center px-3.5 h-11 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer shrink-0"
                  aria-label="Stop generating response"
                  title="Stop response"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={isOffline || !question.trim()}
                  className="inline-flex items-center justify-center px-3.5 h-11 rounded-xl bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer shrink-0"
                  aria-label="Ask AI System Guide"
                >
                  <Send className="w-4 h-4" />
                </button>
              )}
            </form>
          </>
        )}
      </aside>
    </div>
  );
};
