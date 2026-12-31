import { auth } from './firebase';
import type {
  AiInventoryCatalogPayload,
  AiProductActivityDossier,
} from './aiCatalogContext';
import type {
  AiActionContextPayload,
  AiActionExecutionResult,
  AiActionPayload,
  AiProductReportRequest,
  AiStructuredProductReport,
} from './aiActions';
import type { AiSaleCandidatesPayload, AiSaleDraft } from './aiSaleDraft';
import type { SystemNavTarget } from './systemGuideKnowledge';

export interface AiAdvisorHighlight {
  title: string;
  detail: string;
  priority: 'high' | 'medium' | 'low';
  category: 'revenue' | 'margin' | 'stock' | 'expiry' | 'credit' | 'opportunity';
}

export interface AiAdvisorRestockItem {
  product: string;
  reason: string;
  suggestedAction: string;
}

export interface AiBusinessBrief {
  headline: string;
  summary: string;
  healthScore: number;
  highlights: AiAdvisorHighlight[];
  actionPlan: string[];
  restockFocus: AiAdvisorRestockItem[];
  generatedAt: string;
}

export interface AiSuggestedAction {
  navId: SystemNavTarget;
  label: string;
}

export interface AiChatTurn {
  role: 'user' | 'assistant';
  text: string;
  suggestedAction?: AiSuggestedAction;
  saleDraft?: AiSaleDraft;
  action?: AiActionPayload;
  actionStatus?: 'pending_confirm' | 'running' | 'done' | 'failed' | 'cancelled';
  actionResult?: AiActionExecutionResult;
  productReport?: AiStructuredProductReport;
  createdAt?: string;
}

export interface AiSystemContext {
  currentPage?: string;
  userRole?: string;
  planName?: string;
  industry?: string;
  branchName?: string;
  accessiblePages?: string[];
}

export interface AiBusinessContextPayload {
  businessName: string;
  industry: string;
  branchName: string;
  periodLabel: string;
  dailyRevenueGoalKes: number;
  financials: {
    revenueKes: number;
    prevRevenueKes: number;
    revenuePctChange: number | null;
    grossProfitKes: number;
    grossMarginPct: number;
    netProfitKes: number;
    netMarginPct: number;
    cogsKes: number;
    expensesKes: number;
    discountsKes: number;
    transactions: number;
    unitsSold: number;
    avgBasketKes: number;
    refundedCount: number;
  };
  tenderMix: Array<{ method: string; amountKes: number; sharePct: number; txns: number }>;
  topProducts: Array<{ name: string; unitsSold: number; revenueKes: number; marginPct: number; stock: number }>;
  lowStockAndRestock: Array<{
    name: string;
    currentStock: number;
    reorderLevel: number;
    suggestedOrderQty: number;
    daysOfCover: number | null;
    estimatedCostKes: number;
  }>;
  expiringSoonBatches: Array<{
    product: string;
    batch: string;
    qty: number;
    daysLeft: number;
    retailValueKes: number;
  }>;
  customerDebt: {
    debtorCount: number;
    totalBalanceKes: number;
    topDebtors: Array<{ name: string; balanceKes: number }>;
  };
  requestedUnavailableGoods: Array<{
    itemName: string;
    requestCount: number;
    status: string;
  }>;
  branchSummary: Array<{
    name: string;
    revenueKes: number;
    netProfitKes: number;
    txns: number;
  }>;
  inventoryCatalog?: AiInventoryCatalogPayload;
  matchedProductsActivity?: AiProductActivityDossier[];
  saleCandidates?: AiSaleCandidatesPayload;
  actionContext?: AiActionContextPayload;
}

export class AiAuthRequiredError extends Error {
  constructor(message = 'Your Google sign-in session has expired. Sign in again to continue using the AI Assistant.') {
    super(message);
    this.name = 'AiAuthRequiredError';
  }
}

export function isAiAuthError(err: unknown): boolean {
  if (err instanceof AiAuthRequiredError) return true;
  const msg = err instanceof Error ? err.message : String(err || '');
  return /authentication token required|session expired|sign in again|google sign-in/i.test(msg);
}

async function waitForAuthReady(timeoutMs = 2500): Promise<void> {
  if (typeof auth.authStateReady !== 'function') return;
  await Promise.race([
    auth.authStateReady().catch(() => {}),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

async function getBearerToken(forceRefresh = false): Promise<string> {
  await waitForAuthReady();
  const user = auth.currentUser;
  if (!user) return '';
  try {
    return (await user.getIdToken(forceRefresh)) || '';
  } catch {
    if (forceRefresh) return '';
    try {
      return (await user.getIdToken(true)) || '';
    } catch {
      return '';
    }
  }
}

async function postAdvisorJson<T extends { ok?: boolean; error?: string }>(
  payload: Record<string, unknown>,
  fallbackError: string
): Promise<T> {
  let token = await getBearerToken(false);
  if (!token) {
    throw new AiAuthRequiredError();
  }

  const doFetch = async (bearer: string) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 26_000);
    try {
      return await fetch('/api/ai/advisor', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bearer}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('The AI request took too long to respond. Please try again.');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  let res = await doFetch(token);
  if (res.status === 401) {
    const refreshed = await getBearerToken(true);
    if (refreshed && refreshed !== token) {
      token = refreshed;
      res = await doFetch(token);
    }
  }

  const data = (await res.json().catch(() => ({}))) as T;
  if (res.status === 401) {
    throw new AiAuthRequiredError(
      data.error || 'Your Google sign-in session has expired. Sign in again to use the AI Assistant.'
    );
  }
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `${fallbackError} (${res.status}).`);
  }
  return data;
}

export async function generateAiBriefApi(params: {
  tenantId?: string;
  context: AiBusinessContextPayload;
}): Promise<AiBusinessBrief> {
  const data = await postAdvisorJson<{
    ok?: boolean;
    brief?: AiBusinessBrief;
    error?: string;
  }>(
    {
      tenantId: params.tenantId,
      mode: 'brief',
      context: params.context,
    },
    'Failed to generate AI brief'
  );
  if (!data.brief) {
    throw new Error(data.error || 'Failed to generate AI brief.');
  }
  return data.brief;
}

export function isAiAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

export async function askAiAdvisorApi(params: {
  tenantId?: string;
  question: string;
  history: AiChatTurn[];
  context: AiBusinessContextPayload;
  systemContext?: AiSystemContext;
  signal?: AbortSignal;
}): Promise<{ answer: string; suggestedAction?: AiSuggestedAction; generatedAt: string }> {
  const data = await postAdvisorJson<{
    ok?: boolean;
    answer?: string;
    suggestedAction?: AiSuggestedAction;
    generatedAt?: string;
    error?: string;
  }>(
    {
      tenantId: params.tenantId,
      mode: 'ask',
      question: params.question,
      history: params.history.map((h) => ({ role: h.role, text: h.text })),
      context: params.context,
      systemContext: params.systemContext,
    },
    'AI Business Advisor failed'
  );
  if (!data.answer) {
    throw new Error(data.error || 'AI Business Advisor failed.');
  }
  return {
    answer: data.answer,
    suggestedAction: data.suggestedAction,
    generatedAt: data.generatedAt || new Date().toISOString(),
  };
}

interface StreamAdvisorEvent {
  type?: 'status' | 'delta' | 'meta' | 'error' | 'done';
  phase?: string;
  text?: string;
  error?: string;
  suggestedAction?: AiSuggestedAction;
  saleDraft?: AiSaleDraft;
  action?: AiActionPayload;
  productReport?: AiProductReportRequest;
  generatedAt?: string;
}

export async function streamAiAdvisorApi(params: {
  tenantId?: string;
  question: string;
  history: AiChatTurn[];
  context: AiBusinessContextPayload;
  systemContext?: AiSystemContext;
  signal?: AbortSignal;
  onStatus?: (phase: string) => void;
  onDelta: (chunk: string) => void;
  onMeta?: (meta: {
    suggestedAction?: AiSuggestedAction;
    saleDraft?: AiSaleDraft;
    action?: AiActionPayload;
    productReport?: AiProductReportRequest;
    generatedAt: string;
  }) => void;
}): Promise<{
  answer: string;
  suggestedAction?: AiSuggestedAction;
  saleDraft?: AiSaleDraft;
  action?: AiActionPayload;
  productReport?: AiProductReportRequest;
  generatedAt: string;
}> {
  let token = await getBearerToken(false);
  if (!token) {
    throw new AiAuthRequiredError();
  }

  const bodyJson = JSON.stringify({
    tenantId: params.tenantId,
    question: params.question,
    history: params.history.slice(-6).map((h) => ({ role: h.role, text: h.text })),
    context: params.context,
    systemContext: params.systemContext,
  });

  const internalController = new AbortController();
  let timedOutReason = '';

  const onCallerAbort = () => {
    internalController.abort();
  };
  if (params.signal) {
    if (params.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    params.signal.addEventListener('abort', onCallerAbort, { once: true });
  }

  const IDLE_TIMEOUT_MS = 14_000;
  const TOTAL_TIMEOUT_MS = 32_000;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let totalTimer: ReturnType<typeof setTimeout> | undefined;

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOutReason = 'The AI response stalled while streaming. Please try again.';
      internalController.abort();
    }, IDLE_TIMEOUT_MS);
  };

  totalTimer = setTimeout(() => {
    timedOutReason = 'The AI request took too long to finish. Please try again.';
    internalController.abort();
  }, TOTAL_TIMEOUT_MS);

  const clearTimers = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
    if (totalTimer) {
      clearTimeout(totalTimer);
      totalTimer = undefined;
    }
  };

  const doStreamFetch = (bearer: string) =>
    fetch('/api/ai/advisor/stream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${bearer}`,
      },
      body: bodyJson,
      signal: internalController.signal,
    });

  try {
    resetIdleTimer();
    let res = await doStreamFetch(token);
    if (res.status === 401) {
      const refreshed = await getBearerToken(true);
      if (refreshed && refreshed !== token) {
        token = refreshed;
        resetIdleTimer();
        res = await doStreamFetch(token);
      }
    }

    const contentType = res.headers.get('content-type') || '';

    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: string };
      if (res.status === 401) {
        throw new AiAuthRequiredError(
          errJson.error || 'Your Google sign-in session has expired. Sign in again to use the AI Assistant.'
        );
      }
      // Only fall back to non-streaming endpoint if streaming route is missing (404/405)
      if (res.status === 404 || res.status === 405) {
        const fallback = await askAiAdvisorApi(params);
        params.onDelta(fallback.answer);
        params.onMeta?.({
          suggestedAction: fallback.suggestedAction,
          generatedAt: fallback.generatedAt,
        });
        return fallback;
      }
      throw new Error(errJson.error || `AI Business Advisor failed (${res.status}).`);
    }

    if (!contentType.includes('text/event-stream') || !res.body) {
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        answer?: string;
        suggestedAction?: AiSuggestedAction;
        generatedAt?: string;
        error?: string;
      };
      if (!data.answer) {
        throw new Error(data.error || 'AI Business Advisor returned an empty response.');
      }
      const generatedAt = data.generatedAt || new Date().toISOString();
      params.onDelta(data.answer);
      params.onMeta?.({ suggestedAction: data.suggestedAction, generatedAt });
      return { answer: data.answer, suggestedAction: data.suggestedAction, generatedAt };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let suggestedAction: AiSuggestedAction | undefined;
    let saleDraft: AiSaleDraft | undefined;
    let action: AiActionPayload | undefined;
    let productReport: AiProductReportRequest | undefined;
    let generatedAt = new Date().toISOString();
    let streamError = '';

    const handleFrame = (rawFrame: string) => {
      const dataLines = rawFrame
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart());
      if (dataLines.length === 0) return;

      const jsonStr = dataLines.join('\n').trim();
      if (!jsonStr || jsonStr === '[DONE]') return;

      let evt: StreamAdvisorEvent;
      try {
        evt = JSON.parse(jsonStr) as StreamAdvisorEvent;
      } catch {
        return;
      }

      if (evt.type === 'status' && evt.phase) {
        params.onStatus?.(evt.phase);
      } else if (evt.type === 'delta' && evt.text) {
        fullText += evt.text;
        params.onDelta(evt.text);
      } else if (evt.type === 'meta') {
        suggestedAction = evt.suggestedAction;
        if (evt.saleDraft) saleDraft = evt.saleDraft;
        if (evt.action) action = evt.action;
        if (evt.productReport) productReport = evt.productReport;
        if (evt.generatedAt) generatedAt = evt.generatedAt;
        params.onMeta?.({ suggestedAction, saleDraft, action, productReport, generatedAt });
      } else if (evt.type === 'error' && evt.error) {
        streamError = evt.error;
      }
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        resetIdleTimer();
        buffer += decoder.decode(value, { stream: true });

        let boundaryIdx = buffer.search(/\r?\n\r?\n/);
        while (boundaryIdx !== -1) {
          const frame = buffer.slice(0, boundaryIdx);
          const sepMatch = buffer.slice(boundaryIdx).match(/^\r?\n\r?\n/);
          buffer = buffer.slice(boundaryIdx + (sepMatch ? sepMatch[0].length : 2));
          handleFrame(frame);
          boundaryIdx = buffer.search(/\r?\n\r?\n/);
        }
      }

      buffer += decoder.decode();
      if (buffer.trim()) {
        handleFrame(buffer);
      }
    } finally {
      reader.releaseLock();
    }

    if (streamError) {
      throw new Error(streamError);
    }

    const cleanedAnswer = fullText.trimEnd();
    if (!cleanedAnswer) {
      throw new Error('AI Business Advisor returned an empty response. Please try again.');
    }

    return {
      answer: cleanedAnswer,
      suggestedAction,
      saleDraft,
      action,
      productReport,
      generatedAt,
    };
  } catch (err) {
    if (timedOutReason) {
      throw new Error(timedOutReason);
    }
    throw err;
  } finally {
    clearTimers();
    if (params.signal) {
      params.signal.removeEventListener('abort', onCallerAbort);
    }
  }
}
