import React from 'react';
import { ArrowUpRight, Lock, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  PLAN_CATALOG,
  PRO_FEATURE_LABELS,
  type ProFeatureKey,
} from '../lib/subscriptionPolicy';

interface PlanUpgradeGateProps {
  mode: 'expired' | 'upgrade';
  featureKey?: ProFeatureKey;
  title?: string;
  description?: string;
  onOpenBilling: () => void;
  compact?: boolean;
}

export const PlanUpgradeGate: React.FC<PlanUpgradeGateProps> = ({
  mode,
  featureKey,
  title,
  description,
  onOpenBilling,
  compact = false,
}) => {
  const isExpired = mode === 'expired';
  const featureName = featureKey ? PRO_FEATURE_LABELS[featureKey] : 'Premium Feature';
  const standardPrice = PLAN_CATALOG.standard.priceKes.toLocaleString();
  const premiumPrice = PLAN_CATALOG.premium.priceKes.toLocaleString();
  const heading =
    title ||
    (isExpired
      ? 'Subscription Inactive — Business Data Preserved'
      : `${featureName} Requires the Premium Plan`);
  const body =
    description ||
    (isExpired
      ? `Your business records, inventory, customer profiles, and sales history remain safely preserved. Activate or renew a plan (Standard KSh ${standardPrice}/month or Premium KSh ${premiumPrice}/month) to resume operations.`
      : `You are currently on the Standard Plan (KSh ${standardPrice}/month). Upgrade to the Premium Plan (KSh ${premiumPrice}/month) to unlock ${featureName}.`);

  if (compact) {
    return (
      <div className="rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/90 dark:bg-amber-950/40 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">{heading}</div>
            <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">{body}</div>
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenBilling}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1565C0] hover:bg-blue-800 text-white text-xs font-semibold shrink-0 transition-colors cursor-pointer"
        >
          {isExpired ? <RefreshCw className="w-3.5 h-3.5" /> : <ArrowUpRight className="w-3.5 h-3.5" />}
          <span>{isExpired ? 'Renew Subscription' : `Upgrade · KSh ${premiumPrice}/mo`}</span>
        </button>
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 sm:p-8 max-w-2xl mx-auto my-6">
      <div className="flex items-start gap-4">
        <div
          className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 ${
            isExpired
              ? 'bg-red-50 dark:bg-red-950/60 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900'
              : 'bg-blue-50 dark:bg-blue-950/60 text-[#1565C0] dark:text-blue-400 border border-blue-200 dark:border-blue-900'
          }`}
        >
          {isExpired ? <RefreshCw className="w-6 h-6" /> : <Lock className="w-6 h-6" />}
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-xs font-semibold tracking-wide text-slate-500 dark:text-slate-400">
            {isExpired ? 'Subscription Action Required' : 'Premium Plan Entitlement'}
          </div>
          <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100 mt-1">
            {heading}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300 mt-2 leading-relaxed">{body}</p>

          <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>Standard KSh {standardPrice}/mo · Premium KSh {premiumPrice}/mo</span>
            </div>
            <button
              type="button"
              onClick={onOpenBilling}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#1565C0] hover:bg-blue-800 text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              {isExpired ? (
                <>
                  <RefreshCw className="w-4 h-4" />
                  <span>Renew Subscription</span>
                </>
              ) : (
                <>
                  <ArrowUpRight className="w-4 h-4" />
                  <span>Upgrade to Premium</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
