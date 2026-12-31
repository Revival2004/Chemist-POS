import React, { useEffect, useState } from 'react';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  ExternalLink,
  Globe,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import {
  executeBusinessTransfer,
  previewBusinessTransfer,
  TRANSFER_COLLECTIONS,
  type TransferPreview,
  type TransferProgress,
  type TransferResult,
} from '../lib/businessTransfer';
import { generateDocId, MAIN_BRANCH_ID, sanitizeString } from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  INDUSTRY_OPTIONS,
  IndustryId,
  resolveIndustryDefinition,
} from '../lib/industryRegistry';
import { LEGACY_ROOT_BUSINESS_ID } from '../lib/tenantScope';
import {
  INSIGHT_ONLINE_MONTHLY_PRICE_KES,
  isOnlineLifetimeSubscription,
  isOnlineSubscriptionActive,
} from '../lib/insightOnline';
import type { OnlineSubscription } from '../types/insightOnline';
import { BLUEPRINT_LIMITS, BusinessAccount, StaffMember } from '../types/pharmacy';

interface BusinessSwitcherModalProps {
  businesses: BusinessAccount[];
  activeBusinessId: string;
  staff: StaffMember;
  isAdmin: boolean;
  isOffline: boolean;
  onlineSubscription?: OnlineSubscription | null;
  onlineStoreSlug?: string;
  onOpenInsightOnline?: () => void;
  onOpenPublicStorefront?: (slug: string) => void;
  onSwitchBusiness: (businessId: string) => void;
  onNotify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  onClose: () => void;
}

export const BusinessSwitcherModal: React.FC<BusinessSwitcherModalProps> = ({
  businesses,
  activeBusinessId,
  staff,
  isAdmin,
  isOffline,
  onlineSubscription,
  onlineStoreSlug,
  onOpenInsightOnline,
  onOpenPublicStorefront,
  onSwitchBusiness,
  onNotify,
  onClose,
}) => {
  const [mode, setMode] = useState<'list' | 'create' | 'transfer'>('list');
  const [businessName, setBusinessName] = useState('');
  const [industryId, setIndustryId] = useState<IndustryId>('hardware');
  const [phone, setPhone] = useState('+254 700 000 000');
  const [address, setAddress] = useState('Nairobi, Kenya');
  const [mainBranchName, setMainBranchName] = useState('Main Branch');
  const [creating, setCreating] = useState(false);

  // Transfer operations state
  const [sourceBizId, setSourceBizId] = useState<string>(() => {
    const martBiz = businesses.find((b) => b.industryId === 'mart');
    return martBiz?.id || activeBusinessId || businesses[0]?.id || '';
  });
  const [targetBizId, setTargetBizId] = useState<string>(() => {
    const martBiz = businesses.find((b) => b.industryId === 'mart');
    const retailBiz = businesses.find((b) => b.industryId === 'other' && b.id !== (martBiz?.id || activeBusinessId));
    if (retailBiz) return retailBiz.id;
    const otherBiz = businesses.find((b) => b.id !== (martBiz?.id || activeBusinessId));
    return otherBiz?.id || '';
  });
  const [copySettings, setCopySettings] = useState(true);
  const [moveMode, setMoveMode] = useState(false);
  const [confirmMove, setConfirmMove] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [preview, setPreview] = useState<TransferPreview | null>(null);
  const [transferring, setTransferring] = useState(false);
  const [transferProgress, setTransferProgress] = useState<TransferProgress | null>(null);
  const [transferResult, setTransferResult] = useState<TransferResult | null>(null);

  const selectedIndustry = resolveIndustryDefinition(industryId);

  useEffect(() => {
    if (mode !== 'transfer' || !sourceBizId || isOffline) return;
    let cancelled = false;
    setPreviewLoading(true);
    setPreview(null);
    previewBusinessTransfer(sourceBizId)
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, sourceBizId, isOffline]);

  const handleRunTransfer = async () => {
    if (!isAdmin) {
      onNotify('Only Administrators can transfer business operations.', 'error');
      return;
    }
    if (isOffline) {
      onNotify('Connect to the internet to transfer cloud business data.', 'error');
      return;
    }
    if (!sourceBizId || !targetBizId || sourceBizId === targetBizId) {
      onNotify('Select two different businesses.', 'error');
      return;
    }
    if (moveMode && !confirmMove) {
      onNotify('Tick the confirmation box before moving and clearing the source business.', 'error');
      return;
    }

    setTransferring(true);
    setTransferResult(null);
    setTransferProgress({
      phase: 'scanning',
      label: 'Preparing transfer…',
      completedSteps: 0,
      totalSteps: TRANSFER_COLLECTIONS.length + 2,
    });

    try {
      const res = await executeBusinessTransfer({
        sourceBusinessId: sourceBizId,
        targetBusinessId: targetBizId,
        actorUid: staff.uid,
        actorName: staff.displayName || 'Admin',
        actorRole: staff.role || 'admin',
        copySettings,
        moveAndClearSource: moveMode,
        onProgress: setTransferProgress,
      });
      setTransferResult(res);
      onNotify(
        `${moveMode ? 'Moved' : 'Copied'} ${res.copiedCount} operational record(s) successfully${
          res.warnings.length > 0 ? ` (${res.warnings.length} warning(s))` : ''
        }.`,
        res.warnings.length > 0 ? 'info' : 'success'
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Transfer failed. Please retry.',
        'error'
      );
    } finally {
      setTransferring(false);
    }
  };

  const handleCreateBusiness = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) {
      onNotify('Only Administrators can register a new business.', 'error');
      return;
    }
    if (isOffline) {
      onNotify('Connect to the internet to register a new cloud business workspace.', 'info');
      return;
    }

    const cleanName = sanitizeString(businessName.trim(), BLUEPRINT_LIMITS.pharmacyNameMax);
    if (!cleanName) {
      onNotify('Enter a business trading name.', 'error');
      return;
    }
    const cleanPhone = sanitizeString(phone.trim() || '+254 700 000 000', BLUEPRINT_LIMITS.phoneMax);
    const cleanAddress = sanitizeString(address.trim() || 'Nairobi, Kenya', BLUEPRINT_LIMITS.addressMax);
    const cleanBranch = sanitizeString(mainBranchName.trim() || 'Main Branch', BLUEPRINT_LIMITS.branchNameMax);

    setCreating(true);
    const businessId = generateDocId('biz');
    const now = serverTimestamp();

    try {
      const wb = writeBatch(db);

      wb.set(doc(db, 'businesses', businessId), {
        name: cleanName,
        industryId,
        ownerUid: staff.uid,
        ownerName: sanitizeString(staff.displayName || 'Owner', BLUEPRINT_LIMITS.displayNameMax),
        ownerEmail: sanitizeString(staff.email || 'owner@insightpos.local', BLUEPRINT_LIMITS.emailMax),
        phone: cleanPhone,
        address: cleanAddress,
        mainBranchName: cleanBranch,
        status: 'active',
        isDefaultLegacy: false,
        createdAt: now,
        updatedAt: now,
      });

      wb.set(doc(db, 'businesses', businessId, 'settings', 'store'), {
        pharmacyName: cleanName,
        industryId,
        branchName: cleanBranch,
        phone: cleanPhone,
        address: cleanAddress,
        kraPin: '',
        ppbLicense: '',
        logoUrl: '',
        currency: 'KES',
        defaultVatRate: 16,
        mpesaPaybill: '',
        mpesaTill: '',
        receiptFooter: `Thank you for shopping at ${cleanName}.`,
        lowStockDefaultThreshold: 15,
        expiryAlertDays: 90,
        dailyRevenueGoal: 50000,
        autoEmailReportsEnabled: false,
        autoReportEmail: '',
        autoReportCadence: 'on_eod_close',
        autoReportTime: '20:00',
        lastAutoReportDate: '',
        loyaltyEnabled: true,
        loyaltyPointsPer100Kes: 1,
        loyaltyRedeemKesPerPoint: 1,
        loyaltyTierSilverThreshold: 10000,
        loyaltyTierGoldThreshold: 50000,
        updatedByUid: staff.uid,
        updatedAt: now,
      });

      wb.set(doc(db, 'businesses', businessId, 'branches', MAIN_BRANCH_ID), {
        name: cleanBranch,
        code: 'MAIN',
        phone: cleanPhone,
        address: cleanAddress,
        kraPin: '',
        ppbLicense: '',
        isMainBranch: true,
        active: true,
        createdByUid: staff.uid,
        createdAt: now,
        updatedAt: now,
      });

      await wb.commit();
      onNotify(`Created ${cleanName} (${selectedIndustry.productIdentity}). Switching now…`, 'success');
      onSwitchBusiness(businessId);
      onClose();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `businesses/${businessId}`);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-2xl overflow-hidden shadow-xl flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#102A43] dark:bg-blue-950 text-white flex items-center justify-center shrink-0">
              <Building2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-display font-bold text-[#102A43] dark:text-slate-100 truncate">
                {mode === 'list'
                  ? 'Business Workspaces'
                  : mode === 'create'
                  ? 'Create New Business'
                  : 'Transfer Business Operations'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {mode === 'list'
                  ? 'Switch instantly between isolated businesses without signing out.'
                  : mode === 'create'
                  ? 'Select an industry product identity and register a dedicated workspace.'
                  : 'Safely copy or move products, stock, sales, customers, suppliers & settings.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={transferring}
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-lg cursor-pointer shrink-0 disabled:opacity-40"
            aria-label="Close business switcher"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="px-6 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setMode('list')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                mode === 'list'
                  ? 'bg-[#102A43] dark:bg-blue-600 text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-white dark:hover:bg-slate-800'
              }`}
            >
              Businesses ({businesses.length})
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setMode('create')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                  mode === 'create'
                    ? 'bg-[#102A43] dark:bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-white dark:hover:bg-slate-800'
                }`}
              >
                <Plus className="w-3.5 h-3.5" />
                New Business
              </button>
            )}
            {isAdmin && businesses.length >= 2 && (
              <button
                type="button"
                onClick={() => {
                  setTransferResult(null);
                  setMode('transfer');
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                  mode === 'transfer'
                    ? 'bg-[#102A43] dark:bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-white dark:hover:bg-slate-800'
                }`}
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
                Transfer Data
              </button>
            )}
          </div>
          <span className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 hidden sm:inline">
            Insight POS Multi-Tenant
          </span>
        </div>

        {/* Body */}
        {mode === 'list' ? (
          <div className="p-6 space-y-3 overflow-y-auto">
            {/* INSIGHT ONLINE — Always visible & clickable inside Switch Business */}
            {onOpenInsightOnline && (
              <div className="p-4 rounded-xl border border-teal-200 dark:border-teal-800/70 bg-gradient-to-r from-[#0B2545] to-[#0D9488] text-white flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div className="w-9 h-9 rounded-lg bg-white/15 flex items-center justify-center shrink-0">
                    <Globe className="w-4 h-4 text-amber-300" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-extrabold tracking-tight flex items-center gap-1">
                        <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                        INSIGHT ONLINE
                      </span>
                      {isOnlineLifetimeSubscription(onlineSubscription, staff.email) ? (
                        <span className="px-2 py-0.5 rounded bg-emerald-400/25 text-emerald-100 text-[10px] font-bold">
                          Lifetime · All Branches
                        </span>
                      ) : isOnlineSubscriptionActive(onlineSubscription, staff.email) ? (
                        <span className="px-2 py-0.5 rounded bg-emerald-400/20 text-emerald-100 text-[10px] font-bold">
                          Active · All Branches
                        </span>
                      ) : onlineSubscription?.status === 'expired' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-400/25 text-rose-100 text-[10px] font-bold">
                          <Lock className="w-3 h-3" />
                          Expired · Renew
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/20 text-white text-[10px] font-bold">
                          <Lock className="w-3 h-3" />
                          KSh {INSIGHT_ONLINE_MONTHLY_PRICE_KES.toLocaleString()}/mo
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-blue-100 mt-0.5">
                      Online storefront, pickup stations, delivery &amp; INSIGHT AI — one subscription covers every branch.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {isOnlineSubscriptionActive(onlineSubscription, staff.email) && onlineStoreSlug && onOpenPublicStorefront && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenPublicStorefront(onlineStoreSlug);
                        onClose();
                      }}
                      className="inline-flex items-center gap-1 px-3 py-2 bg-white/15 hover:bg-white/25 text-white text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Storefront
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onOpenInsightOnline();
                      onClose();
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white text-[#0B2545] hover:bg-blue-50 text-xs font-bold rounded-lg cursor-pointer whitespace-nowrap"
                  >
                    {isOnlineSubscriptionActive(onlineSubscription, staff.email)
                      ? 'Manage Online'
                      : `Subscribe — KSh ${INSIGHT_ONLINE_MONTHLY_PRICE_KES.toLocaleString()}/mo`}
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {businesses.map((biz) => {
              const ind = resolveIndustryDefinition(biz.industryId);
              const isCurrent = biz.id === activeBusinessId;
              const isSuspended = biz.status === 'suspended';
              return (
                <div
                  key={biz.id}
                  className={`p-4 rounded-xl border transition-colors flex flex-wrap items-center justify-between gap-4 ${
                    isCurrent
                      ? 'bg-blue-50/60 dark:bg-blue-950/30 border-blue-300 dark:border-blue-800'
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center gap-3.5 min-w-0 flex-1">
                    <BrandLogo size="sm" industryId={biz.industryId} alt={biz.name} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[10px] font-mono-num font-bold tracking-wider uppercase text-blue-700 dark:text-blue-400">
                          {ind.productIdentity}
                        </span>
                        <span className="text-slate-300 dark:text-slate-700">·</span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          {ind.label}
                        </span>
                        {biz.id === LEGACY_ROOT_BUSINESS_ID && (
                          <>
                            <span className="text-slate-300 dark:text-slate-700">·</span>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              Primary Legacy Store
                            </span>
                          </>
                        )}
                      </div>
                      <div className="text-sm font-bold text-[#102A43] dark:text-white truncate mt-0.5">
                        {biz.name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5 flex items-center gap-1.5">
                        <span>{biz.mainBranchName || 'Main Branch'}</span>
                        <span>·</span>
                        <span>{biz.ownerEmail}</span>
                        {isSuspended && (
                          <>
                            <span>·</span>
                            <span className="inline-flex items-center gap-1 font-semibold text-red-600 dark:text-red-400">
                              <ShieldAlert className="w-3 h-3" />
                              Suspended
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {isCurrent ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-400 shrink-0 whitespace-nowrap">
                      <Check className="w-4 h-4" />
                      Active Workspace
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        onSwitchBusiness(biz.id);
                        onClose();
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#102A43] hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-700 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      <span>Switch</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })}

            {isAdmin && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => setMode('create')}
                  className="w-full py-3 px-4 border border-dashed border-slate-300 dark:border-slate-700 hover:border-blue-500 dark:hover:border-blue-500 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-300 hover:text-blue-700 dark:hover:text-blue-400 flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Register Another Business under Insight POS
                </button>
              </div>
            )}
          </div>
        ) : mode === 'transfer' ? (
          <div className="flex flex-col min-h-0 flex-1">
            <div className="p-6 space-y-4 overflow-y-auto text-xs">
              {/* Source & Destination Pickers */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    From (Source Business)
                  </label>
                  <select
                    disabled={transferring}
                    value={sourceBizId}
                    onChange={(e) => {
                      const next = e.target.value;
                      setSourceBizId(next);
                      setTransferResult(null);
                      if (next === targetBizId) {
                        const alt = businesses.find((b) => b.id !== next);
                        setTargetBizId(alt?.id || '');
                      }
                    }}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    {businesses.map((b) => {
                      const ind = resolveIndustryDefinition(b.industryId);
                      return (
                        <option key={b.id} value={b.id}>
                          {b.name} ({ind.label})
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    To (Destination Business)
                  </label>
                  <select
                    disabled={transferring}
                    value={targetBizId}
                    onChange={(e) => {
                      setTargetBizId(e.target.value);
                      setTransferResult(null);
                    }}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    {businesses
                      .filter((b) => b.id !== sourceBizId)
                      .map((b) => {
                        const ind = resolveIndustryDefinition(b.industryId);
                        return (
                          <option key={b.id} value={b.id}>
                            {b.name} ({ind.label})
                          </option>
                        );
                      })}
                  </select>
                </div>
              </div>

              {/* Preview Counts */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-800 dark:text-slate-100">
                    Records Found in Source Business
                  </span>
                  <button
                    type="button"
                    disabled={previewLoading || transferring || isOffline}
                    onClick={() => {
                      setPreviewLoading(true);
                      previewBusinessTransfer(sourceBizId)
                        .then(setPreview)
                        .finally(() => setPreviewLoading(false));
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${previewLoading ? 'animate-spin' : ''}`} />
                    Rescan
                  </button>
                </div>

                {previewLoading ? (
                  <div className="py-4 flex items-center justify-center gap-2 text-slate-500">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Scanning source workspace records…
                  </div>
                ) : preview ? (
                  <>
                    <div className="flex flex-wrap gap-1.5">
                      {TRANSFER_COLLECTIONS.filter((c) => (preview.counts[c.name] || 0) > 0).map(
                        (c) => (
                          <span
                            key={c.name}
                            className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono-num text-[11px] text-slate-700 dark:text-slate-200"
                          >
                            {c.label}: <strong>{preview.counts[c.name]}</strong>
                          </span>
                        )
                      )}
                      {preview.hasSettings && (
                        <span className="px-2.5 py-1 rounded-md bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-[11px] font-semibold text-blue-700 dark:text-blue-300">
                          Store Settings
                        </span>
                      )}
                    </div>
                    {preview.totalDocs === 0 && !preview.hasSettings && (
                      <p className="text-[11px] text-slate-500">
                        No operational records found in the selected source business.
                      </p>
                    )}
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Total operational records: <strong className="font-mono-num text-slate-800 dark:text-slate-100">{preview.totalDocs}</strong> (existing matching IDs in destination are safely skipped).
                    </div>
                  </>
                ) : (
                  <p className="text-[11px] text-slate-500">
                    Select a source business while online to preview records.
                  </p>
                )}
              </div>

              {/* Transfer Options */}
              <div className="space-y-2.5 rounded-xl border border-slate-200 dark:border-slate-800 p-4">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    disabled={transferring}
                    checked={copySettings}
                    onChange={(e) => setCopySettings(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div>
                    <div className="font-semibold text-slate-800 dark:text-slate-100">
                      Copy operational store settings
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Copies VAT, M-Pesa Paybill/Till, receipt footer, loyalty, eTIMS, alert thresholds, and email settings while keeping the destination trading name &amp; General Retail industry intact.
                    </div>
                  </div>
                </label>

                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={transferring}
                    onClick={() => {
                      setMoveMode(false);
                      setConfirmMove(false);
                    }}
                    className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                      !moveMode
                        ? 'bg-emerald-50/70 dark:bg-emerald-950/40 border-emerald-500'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <div className="font-bold text-slate-900 dark:text-white">
                      Copy Only (Recommended)
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Keeps source Mart intact as a backup until you verify the retail shop.
                    </div>
                  </button>
                  <button
                    type="button"
                    disabled={transferring}
                    onClick={() => setMoveMode(true)}
                    className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                      moveMode
                        ? 'bg-amber-50/70 dark:bg-amber-950/40 border-amber-500'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <div className="font-bold text-slate-900 dark:text-white">
                      Move (Copy + Clear Source)
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Clears copied records from the source ONLY if zero copy errors occur.
                    </div>
                  </button>
                </div>

                {moveMode && (
                  <label className="flex items-start gap-2 pt-1 text-[11px] text-amber-800 dark:text-amber-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      disabled={transferring}
                      checked={confirmMove}
                      onChange={(e) => setConfirmMove(e.target.checked)}
                      className="mt-0.5 rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                    />
                    <span>
                      I understand this will clear copied operational records from the source business after transferring them to the destination.
                    </span>
                  </label>
                )}
              </div>

              {/* Progress Bar */}
              {transferring && transferProgress && (
                <div className="p-3.5 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 space-y-2">
                  <div className="flex items-center justify-between text-blue-800 dark:text-blue-200 font-semibold">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      {transferProgress.label}
                    </span>
                    <span className="font-mono-num">
                      {Math.round(
                        (transferProgress.completedSteps / Math.max(1, transferProgress.totalSteps)) * 100
                      )}
                      %
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-blue-200/70 dark:bg-blue-900 overflow-hidden">
                    <div
                      className="h-full bg-blue-700 dark:bg-blue-400 transition-all duration-300"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round(
                            (transferProgress.completedSteps /
                              Math.max(1, transferProgress.totalSteps)) *
                              100
                          )
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Result Banner */}
              {transferResult && (
                <div
                  className={`p-4 rounded-xl border space-y-1.5 ${
                    transferResult.warnings.length > 0
                      ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                      : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                  }`}
                >
                  <div className="flex items-center gap-2 font-bold">
                    {transferResult.warnings.length > 0 ? (
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    )}
                    Transfer finished
                  </div>
                  <div className="text-[11px]">
                    Copied <strong>{transferResult.copiedCount}</strong> record(s)
                    {transferResult.skippedCount > 0 ? `, skipped ${transferResult.skippedCount} already present` : ''}
                    {transferResult.restoredCount > 0 ? `, restored ${transferResult.restoredCount} status(es)` : ''}
                    {transferResult.settingsCopied ? ', copied store settings' : ''}
                    {transferResult.deletedFromSourceCount > 0
                      ? `, cleared ${transferResult.deletedFromSourceCount} record(s) from source`
                      : ''}
                    .
                  </div>
                  {transferResult.warnings.length > 0 && (
                    <ul className="list-disc pl-4 text-[11px] space-y-0.5 max-h-24 overflow-y-auto">
                      {transferResult.warnings.slice(0, 8).map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
              <button
                type="button"
                disabled={transferring}
                onClick={() => setMode('list')}
                className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer disabled:opacity-50"
              >
                Back
              </button>
              <div className="flex items-center gap-2">
                {transferResult ? (
                  <button
                    type="button"
                    onClick={() => {
                      onSwitchBusiness(targetBizId);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1.5 px-5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
                  >
                    Switch to Destination
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={
                      transferring ||
                      previewLoading ||
                      isOffline ||
                      !sourceBizId ||
                      !targetBizId ||
                      sourceBizId === targetBizId ||
                      (moveMode && !confirmMove) ||
                      ((preview?.totalDocs || 0) === 0 && !preview?.hasSettings)
                    }
                    onClick={() => void handleRunTransfer()}
                    className="inline-flex items-center gap-1.5 px-5 py-2 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
                  >
                    {transferring ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Transferring…
                      </>
                    ) : (
                      <>
                        <ArrowLeftRight className="w-3.5 h-3.5" />
                        {moveMode ? 'Move All Operations' : 'Copy All Operations'}
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreateBusiness} className="flex flex-col min-h-0 flex-1">
            <div className="p-6 space-y-5 overflow-y-auto text-xs">
              {/* Live Identity Preview */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className={`px-4 py-2 flex items-center justify-between text-[11px] font-bold tracking-widest uppercase ${selectedIndustry.topBarBgClass}`}>
                  <span>{selectedIndustry.productIdentity}</span>
                  <span className="opacity-75 font-mono-num">Locked Platform Identity</span>
                </div>
                <div className="px-4 py-3 bg-slate-50 dark:bg-slate-950 flex items-center gap-3">
                  <BrandLogo size="sm" industryId={industryId} alt={businessName || 'Preview'} />
                  <div className="min-w-0">
                    <div className="text-sm font-extrabold text-[#102A43] dark:text-white truncate uppercase">
                      {businessName.trim() || `Example ${selectedIndustry.label.split('&')[0].trim()} Name`}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      Welcome, {staff.displayName} · {mainBranchName || 'Main Branch'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Industry Selection Grid */}
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-2">
                  Select Industry *
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {INDUSTRY_OPTIONS.map((ind) => {
                    const selected = ind.id === industryId;
                    return (
                      <button
                        key={ind.id}
                        type="button"
                        onClick={() => setIndustryId(ind.id)}
                        className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                          selected
                            ? 'bg-blue-50 dark:bg-blue-950/50 border-blue-600 dark:border-blue-500'
                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                        }`}
                      >
                        <div className="text-[10px] font-mono-num font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
                          {ind.productIdentity}
                        </div>
                        <div className="text-xs font-semibold text-[#102A43] dark:text-slate-100 mt-0.5 truncate">
                          {ind.label}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Business Trading Name *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={BLUEPRINT_LIMITS.pharmacyNameMax}
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    placeholder="e.g. Revival Hardware"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Main Branch Name *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={BLUEPRINT_LIMITS.branchNameMax}
                    value={mainBranchName}
                    onChange={(e) => setMainBranchName(e.target.value)}
                    placeholder="Main Branch"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Business Phone *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={BLUEPRINT_LIMITS.phoneMax}
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Location / Address *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={BLUEPRINT_LIMITS.addressMax}
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
            </div>

            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setMode('list')}
                className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={creating || isOffline}
                className="px-5 py-2 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
              >
                {creating ? 'Creating Workspace…' : 'Create & Switch Workspace'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
