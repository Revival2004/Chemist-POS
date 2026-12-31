import React, { useMemo, useState } from 'react';
import {
  addDoc,
  deleteDoc,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import {
  BarChart3,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  FileSpreadsheet,
  FileText,
  Filter,
  Mail,
  Package,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShoppingBag,
  Sparkles,
  TrendingUp,
  Truck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import {
  OverviewAndInsightsTab,
  ReportsKpiGrid,
  ReportSubTab,
} from '../components/reports/ReportsKpiAndInsights';
import { AiAdvisorPanel } from '../components/reports/AiAdvisorPanel';
import { ProfitAndFinancialTab, SalesReportTab } from '../components/reports/SalesAndProfitTabs';
import {
  InventoryAndExpiryTab,
  ProductPerformanceTab,
} from '../components/reports/ProductAndInventoryTabs';
import { GoogleSheetsPanel } from '../components/GoogleSheetsPanel';
import type { RealtimeSheetsController } from '../hooks/useRealtimeSheetsSync';
import {
  CustomersReportTab,
  MultiBranchReportTab,
  PaymentReconciliationTab,
  PurchasesAndSuppliersTab,
  StaffAndShiftsReportTab,
} from '../components/reports/OperationsAndBranchTabs';
import {
  computeReportsSnapshot,
  ReportFilterState,
  ReportPeriodPreset,
  SalesGrouping,
} from '../lib/analyticsEngine';
import {
  buildReportEmailPayload,
  computeHighMarginProducts,
  daysUntilExpiry,
  downloadExcelCsv,
  formatKES,
  formatTimestamp,
  generateDocId,
  getExpiryTier,
  logAuditEvent,
  MAIN_BRANCH_ID,
  matchesBranchFilter,
  parseTimestamp,
  resolveBranchId,
  sanitizeProductPhotoUrl,
  sanitizeString,
  toLocalDateKey,
} from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { isNetworkOrOfflineError, OfflineQueuedOp } from '../lib/offlineCache';
import { isRootLegacyBusiness, scopedCollection, scopedDoc } from '../lib/tenantScope';
import { authorizeReportExportApi } from '../lib/billingApi';
import { exportReportToExcelXml, exportReportToPdf, ReportExportPayload } from '../lib/reportExports';
import { useSessionState } from '../lib/sessionProgress';
import { hasFeatureAccess, isSubscriptionOperational } from '../lib/subscriptionPolicy';
import { PlanUpgradeGate } from '../components/PlanUpgradeGate';
import {
  BLUEPRINT_LIMITS,
  Branch,
  BranchTransfer,
  DailyClosure,
  Expense,
  ExpenseCategory,
  InventoryBatch,
  MpesaTransaction,
  Patient,
  PaymentMethod,
  Prescription,
  Product,
  PurchaseOrder,
  Sale,
  SaleStatus,
  Shift,
  StaffMember,
  StockAdjustment,
  StoreSettings,
  SubscriptionPlan,
  Supplier,
  SupplierPayment,
  AuditLogEntry,
  BusinessAccount,
} from '../types/pharmacy';

interface AnalyticsViewProps {
  staff: StaffMember;
  settings: StoreSettings;
  sales: Sale[];
  products: Product[];
  batches: InventoryBatch[];
  shifts: Shift[];
  expenses: Expense[];
  dailyClosures: DailyClosure[];
  suppliers?: Supplier[];
  purchaseOrders?: PurchaseOrder[];
  supplierPayments?: SupplierPayment[];
  adjustments?: StockAdjustment[];
  patients?: Patient[];
  prescriptions?: Prescription[];
  mpesaTransactions?: MpesaTransaction[];
  branches?: Branch[];
  branchTransfers?: BranchTransfer[];
  staffList?: StaffMember[];
  activeBranchId?: string;
  onChangeBranchId?: (id: string) => void;
  subscription?: SubscriptionPlan | null;
  onOpenBilling?: () => void;
  isOffline?: boolean;
  activeBusinessId?: string;
  businessesList?: BusinessAccount[];
  auditLogs?: AuditLogEntry[];
  sheetsRealtime?: RealtimeSheetsController;
  onQueueOfflineOp?: (op: OfflineQueuedOp) => void;
  onInspectProduct?: (product: Product) => void;
  onOpenSettings?: () => void;
  onNavigateToView?: (
    tab:
      | 'home'
      | 'pos'
      | 'prescriptions'
      | 'patients'
      | 'requested'
      | 'inventory'
      | 'suppliers'
      | 'shifts'
      | 'analytics'
      | 'billing'
      | 'settings'
  ) => void;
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

const EXPENSE_CATEGORIES: Array<{ value: ExpenseCategory; label: string }> = [
  { value: 'utilities', label: 'Utilities & Power' },
  { value: 'logistics', label: 'Courier & Delivery' },
  { value: 'supplies', label: 'Packaging & Supplies' },
  { value: 'payroll', label: 'Staff / Allowances' },
  { value: 'maintenance', label: 'Repairs & Maintenance' },
  { value: 'other', label: 'Other Operating' },
];

const PERIOD_PRESETS: Array<{ id: ReportPeriodPreset; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'this_week', label: 'This Week' },
  { id: 'last_week', label: 'Last Week' },
  { id: 'this_month', label: 'This Month' },
  { id: 'last_month', label: 'Last Month' },
  { id: 'this_quarter', label: 'This Quarter' },
  { id: 'this_year', label: 'This Year' },
  { id: 'last_year', label: 'Last Year' },
  { id: 'custom', label: 'Custom Dates' },
];

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({
  staff,
  settings,
  sales,
  products,
  batches,
  shifts,
  expenses,
  dailyClosures,
  suppliers = [],
  purchaseOrders = [],
  supplierPayments = [],
  adjustments = [],
  patients = [],
  prescriptions = [],
  mpesaTransactions = [],
  branches = [],
  branchTransfers = [],
  staffList = [],
  activeBranchId = 'all',
  onChangeBranchId,
  subscription,
  onOpenBilling,
  isOffline = false,
  activeBusinessId = '',
  businessesList = [],
  auditLogs = [],
  sheetsRealtime,
  onQueueOfflineOp,
  onInspectProduct,
  onNavigateToView,
  onCreatePurchaseOrderFromRestock,
  onNotify,
}) => {
  const todayKey = toLocalDateKey(new Date());
  const isPharmacistOrAdmin = staff.role === 'admin' || staff.role === 'pharmacist';
  const isAccountant = staff.role === 'accountant';
  const isFinanceOrManager = isPharmacistOrAdmin || isAccountant;
  const canAccessGoogleSheets = staff.role === 'admin' || isAccountant;
  const isSubActive = subscription ? isSubscriptionOperational(subscription) : true;
  const canAdvancedExports = subscription ? hasFeatureAccess(subscription, 'advanced_exports') : true;
  const canSmartInsights = subscription ? hasFeatureAccess(subscription, 'smart_insights') : true;
  const canAiAdvisor = subscription ? hasFeatureAccess(subscription, 'ai_advisor') : true;
  const tenantKey = useMemo(
    () => (activeBusinessId && !isRootLegacyBusiness(activeBusinessId) ? `biz_${activeBusinessId}` : undefined),
    [activeBusinessId]
  );
  const canProfitLoss = subscription ? hasFeatureAccess(subscription, 'profit_loss') : true;
  const canAdvancedFinancial = subscription ? hasFeatureAccess(subscription, 'advanced_financial_reports') : true;
  const canCustomerLoyalty = subscription ? hasFeatureAccess(subscription, 'customer_loyalty') : true;
  const canStaffPerformance = subscription ? hasFeatureAccess(subscription, 'staff_performance') : true;
  const canBranchReports = subscription ? hasFeatureAccess(subscription, 'consolidated_branch_reports') : true;
  const canRestockSuggestions = subscription ? hasFeatureAccess(subscription, 'restock_suggestions') : true;
  const canSwitchBranch =
    isFinanceOrManager && canBranchReports && typeof onChangeBranchId === 'function';

  // BI Navigation & Filter State
  const [activeTab, setActiveTab] = useSessionState<ReportSubTab>('bi_active_tab', 'overview');
  const [preset, setPreset] = useSessionState<ReportPeriodPreset>('bi_preset', 'this_month');
  const [customStart, setCustomStart] = useSessionState<string>('bi_custom_start', todayKey);
  const [customEnd, setCustomEnd] = useSessionState<string>('bi_custom_end', todayKey);
  const [grouping, setGrouping] = useSessionState<SalesGrouping>('bi_grouping', 'daily');
  const [filtersExpanded, setFiltersExpanded] = useSessionState<boolean>('bi_filters_open', false);
  const [attendantUid, setAttendantUid] = useSessionState<string>('bi_attendant', 'all');
  const [productId, setProductId] = useSessionState<string>('bi_product', 'all');
  const [productQuery, setProductQuery] = useSessionState<string>('bi_product_query', '');
  const [category, setCategory] = useSessionState<string>('bi_category', 'all');
  const [supplierId, setSupplierId] = useSessionState<string>('bi_supplier', 'all');
  const [paymentMethod, setPaymentMethod] = useSessionState<'all' | PaymentMethod>('bi_pay_method', 'all');
  const [saleStatus, setSaleStatus] = useSessionState<'all' | SaleStatus>('bi_sale_status', 'all');
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string>(() =>
    new Date().toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  );
  const [refreshTick, setRefreshTick] = useState(0);

  // Add Expense Modal
  const [expenseModalOpen, setExpenseModalOpen] = useSessionState<boolean>('ana_exp_modal_open', false);
  const [expTitle, setExpTitle] = useSessionState<string>('ana_exp_title', '');
  const [expCategory, setExpCategory] = useSessionState<ExpenseCategory>('ana_exp_cat', 'supplies');
  const [expAmount, setExpAmount] = useSessionState<string>('ana_exp_amount', '');
  const [expMethod, setExpMethod] = useSessionState<'cash' | 'mpesa' | 'bank'>('ana_exp_method', 'cash');
  const [expDate, setExpDate] = useSessionState<string>('ana_exp_date', todayKey);
  const [expNotes, setExpNotes] = useSessionState<string>('ana_exp_notes', '');
  const [savingExpense, setSavingExpense] = useState(false);

  // End-of-Day Reset Modal
  const [eodModalOpen, setEodModalOpen] = useSessionState<boolean>('ana_eod_modal_open', false);
  const [eodNotes, setEodNotes] = useSessionState<string>('ana_eod_notes', '');
  const [closingDay, setClosingDay] = useState(false);

  // Manual Email Report Modal
  const [emailModalOpen, setEmailModalOpen] = useSessionState<boolean>('ana_email_modal_open', false);
  const [reportRecipient, setReportRecipient] = useSessionState<string>(
    'ana_report_recipient',
    () => settings.autoReportEmail || staff.email
  );
  const [sendingEmail, setSendingEmail] = useState(false);

  const effectiveBranchId = useMemo(() => {
    if (isPharmacistOrAdmin) return activeBranchId || 'all';
    return resolveBranchId(staff.branchId || activeBranchId);
  }, [isPharmacistOrAdmin, activeBranchId, staff.branchId]);

  const activeBranchName = useMemo(() => {
    if (effectiveBranchId === 'all') return 'All Branches (Consolidated)';
    if (effectiveBranchId === MAIN_BRANCH_ID) return settings.branchName || 'Main Branch';
    return branches.find((b) => b.id === effectiveBranchId)?.name || settings.branchName || 'Main Branch';
  }, [effectiveBranchId, branches, settings.branchName]);

  const operationalBranchId =
    effectiveBranchId === 'all' ? resolveBranchId(staff.branchId) : effectiveBranchId;
  const operationalBranchName =
    branches.find((b) => b.id === operationalBranchId)?.name || settings.branchName || 'Main Branch';

  const categoriesList = useMemo(() => {
    const set = new Set<string>();
    for (const p of products) {
      if (p.category) set.add(p.category);
    }
    return Array.from(set).sort();
  }, [products]);

  const activeEntityFilterCount = [
    attendantUid !== 'all',
    productId !== 'all',
    productQuery.trim().length > 0,
    category !== 'all',
    supplierId !== 'all',
    paymentMethod !== 'all',
    saleStatus !== 'all',
  ].filter(Boolean).length;

  const filterState: ReportFilterState = useMemo(
    () => ({
      branchId: effectiveBranchId,
      preset,
      customStart,
      customEnd,
      attendantUid,
      productId,
      productQuery,
      category,
      supplierId,
      paymentMethod,
      saleStatus,
      grouping: preset === 'today' || preset === 'yesterday' ? (grouping === 'daily' ? 'hourly' : grouping) : grouping,
    }),
    [
      effectiveBranchId,
      preset,
      customStart,
      customEnd,
      attendantUid,
      productId,
      productQuery,
      category,
      supplierId,
      paymentMethod,
      saleStatus,
      grouping,
      refreshTick,
    ]
  );

  const snapshot = useMemo(
    () =>
      computeReportsSnapshot({
        sales,
        products,
        batches,
        shifts,
        expenses,
        purchaseOrders,
        supplierPayments,
        adjustments,
        suppliers,
        patients,
        prescriptions,
        mpesaTransactions,
        branches,
        branchTransfers,
        staffList,
        settings,
        filters: filterState,
      }),
    [
      sales,
      products,
      batches,
      shifts,
      expenses,
      purchaseOrders,
      supplierPayments,
      adjustments,
      suppliers,
      patients,
      prescriptions,
      mpesaTransactions,
      branches,
      branchTransfers,
      staffList,
      settings,
      filterState,
    ]
  );

  const expensesInPeriod = useMemo(() => {
    const startKey = toLocalDateKey(snapshot.period.start);
    const endKey = toLocalDateKey(snapshot.period.end);
    return expenses.filter((e) => {
      if (!matchesBranchFilter(e.branchId, effectiveBranchId)) return false;
      return e.dateStr >= startKey && e.dateStr <= endKey;
    });
  }, [expenses, snapshot.period.start, snapshot.period.end, effectiveBranchId]);

  const branchClosures = useMemo(() => {
    return dailyClosures.filter((c) => matchesBranchFilter(c.branchId, effectiveBranchId));
  }, [dailyClosures, effectiveBranchId]);

  const topHighMarginProducts = useMemo(
    () => computeHighMarginProducts(products, batches, 5),
    [products, batches]
  );

  // Latest End-of-Day closure timestamp for today (for Active Day Counter & EOD modal)
  const latestTodayClosureMs = useMemo(() => {
    let maxMs = 0;
    for (const c of branchClosures) {
      if (c.closedDate !== todayKey) continue;
      const dt = parseTimestamp(c.closedAt);
      if (dt && dt.getTime() > maxMs) {
        maxMs = dt.getTime();
      }
    }
    return maxMs;
  }, [branchClosures, todayKey]);

  const todayActiveMetrics = useMemo(() => {
    const todayActiveSales = sales.filter((s) => {
      if (s.status === 'refunded') return false;
      if (!matchesBranchFilter(s.branchId, operationalBranchId)) return false;
      const dt = parseTimestamp(s.createdAt);
      if (!dt || toLocalDateKey(dt) !== todayKey) return false;
      if (latestTodayClosureMs > 0 && dt.getTime() <= latestTodayClosureMs) return false;
      return true;
    });

    const todayActiveExpenses = expenses.filter((e) => {
      if (e.dateStr !== todayKey) return false;
      if (!matchesBranchFilter(e.branchId, operationalBranchId)) return false;
      if (latestTodayClosureMs > 0) {
        const dt = parseTimestamp(e.createdAt);
        if (dt && dt.getTime() <= latestTodayClosureMs) return false;
      }
      return true;
    });

    const batchCostMap = new Map<string, number>();
    for (const b of batches) {
      batchCostMap.set(b.id, Number(b.costPrice || 0));
    }

    let revenue = 0;
    let cogs = 0;
    let vat = 0;
    let units = 0;
    for (const s of todayActiveSales) {
      revenue += Number(s.grandTotal || 0);
      vat += Number(s.vatTotal || 0);
      for (const item of s.items) {
        const unitCost =
          Number(item.costPrice || 0) > 0
            ? Number(item.costPrice)
            : Number(batchCostMap.get(item.batchId) || 0);
        cogs += unitCost * item.qty;
        units += item.qty;
      }
    }
    const grossProfit = revenue - cogs;
    const expensesTotal = todayActiveExpenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);
    const netProfit = grossProfit - expensesTotal;

    return {
      salesCount: todayActiveSales.length,
      units,
      revenue: Number(revenue.toFixed(2)),
      cogs: Number(cogs.toFixed(2)),
      vat: Number(vat.toFixed(2)),
      grossProfit: Number(grossProfit.toFixed(2)),
      expensesCount: todayActiveExpenses.length,
      expensesTotal: Number(expensesTotal.toFixed(2)),
      netProfit: Number(netProfit.toFixed(2)),
    };
  }, [sales, expenses, batches, todayKey, latestTodayClosureMs, operationalBranchId]);

  const buildMasterExportPayload = (): ReportExportPayload => {
    const filterParts: string[] = [];
    if (attendantUid !== 'all') {
      filterParts.push(`Staff: ${staffList.find((s) => s.uid === attendantUid)?.displayName || attendantUid}`);
    }
    if (category !== 'all') filterParts.push(`Category: ${category}`);
    if (paymentMethod !== 'all') filterParts.push(`Payment: ${paymentMethod.toUpperCase()}`);
    if (saleStatus !== 'all') filterParts.push(`Status: ${saleStatus}`);

    return {
      title: 'Business Intelligence & Financial Report',
      pharmacyName: settings.pharmacyName,
      branchName: activeBranchName,
      periodLabel: snapshot.period.label,
      filterSummary: filterParts.length > 0 ? filterParts.join(' · ') : 'All Attendants & Categories',
      generatedBy: staff.displayName,
      filenameSlug: `bluecross-bi-report-${todayKey}`,
      summaryRows: [
        ['Total Revenue', formatKES(snapshot.financial.netSalesRevenue)],
        ['Gross Profit', `${formatKES(snapshot.financial.grossProfit)} (${snapshot.financial.grossMarginPct}%)`],
        ['Net Profit', `${formatKES(snapshot.financial.netProfit)} (${snapshot.financial.netMarginPct}%)`],
        ['Cost of Goods Sold', formatKES(snapshot.financial.cogs)],
        ['Operating Expenses', formatKES(snapshot.financial.expensesTotal)],
        ['Total Transactions', String(snapshot.completedSales.length)],
        ['Products Sold', String(snapshot.kpis.totalProductsSold.current)],
        ['Avg Transaction Value', formatKES(snapshot.kpis.avgTransactionValue.current)],
      ],
      sections: [
        {
          sheetName: 'Sales Receipts',
          headers: ['Receipt #', 'Date', 'Branch', 'Cashier', 'Customer', 'Total (KES)', 'COGS (KES)', 'Status'],
          rows: snapshot.salesFiltered.slice(0, 150).map((s) => [
            s.receiptNumber,
            formatTimestamp(s.createdAt),
            s.branchName || 'Main Branch',
            s.cashierName,
            s.patientName || 'Walk-in',
            Number(s.grandTotal || 0),
            Number(s.items.reduce((acc, i) => acc + Number(i.costPrice || 0) * i.qty, 0).toFixed(2)),
            s.status.toUpperCase(),
          ]),
          totalsRow: [
            'TOTAL',
            '',
            '',
            '',
            `${snapshot.completedSales.length} completed`,
            snapshot.financial.netSalesRevenue,
            snapshot.financial.cogs,
            '',
          ],
        },
        {
          sheetName: 'Product Performance',
          headers: ['Product', 'Generic', 'Units Sold', 'Revenue (KES)', 'COGS (KES)', 'Gross Profit (KES)', 'Margin %', 'Stock'],
          rows: snapshot.productPerformance.all.slice(0, 100).map((r) => [
            r.product.brandName,
            r.product.genericName,
            r.unitsSold,
            r.revenue,
            r.cogs,
            r.grossProfit,
            `${r.marginPct.toFixed(1)}%`,
            r.sellableStock,
          ]),
        },
        {
          sheetName: 'Branch Summary',
          headers: ['Branch', 'Txns', 'Revenue (KES)', 'Gross Profit', 'Expenses', 'Net Profit', 'Live Stock Cost'],
          rows: snapshot.branchReport.rows.map((b) => [
            b.branchName,
            b.transactionsCount,
            b.revenue,
            b.grossProfit,
            b.expenses,
            b.netProfit,
            b.inventoryCostValue,
          ]),
        },
      ],
    };
  };

  const handleExportPdf = async () => {
    if (!canAdvancedExports) {
      onNotify('PDF & Excel report exports require the Professional Plan (KSh 1,500/month).', 'info');
      onOpenBilling?.();
      return;
    }
    try {
      await authorizeReportExportApi('pdf');
    } catch (err) {
      if (!isOffline) {
        onNotify(err instanceof Error ? err.message : 'PDF export requires Professional Plan.', 'error');
        onOpenBilling?.();
        return;
      }
    }
    exportReportToPdf(buildMasterExportPayload());
    void logAuditEvent({
      action: 'export_pdf_report',
      category: 'reports',
      summary: `Exported PDF BI Report (${snapshot.period.label}) for ${activeBranchName}`,
      staff,
      branchId: operationalBranchId,
    });
    onNotify('PDF report downloaded.', 'success');
  };

  const handleExportExcel = async () => {
    if (!canAdvancedExports) {
      onNotify('PDF & Excel report exports require the Professional Plan (KSh 1,500/month).', 'info');
      onOpenBilling?.();
      return;
    }
    try {
      await authorizeReportExportApi('excel');
    } catch (err) {
      if (!isOffline) {
        onNotify(err instanceof Error ? err.message : 'Excel export requires Professional Plan.', 'error');
        onOpenBilling?.();
        return;
      }
    }
    exportReportToExcelXml(buildMasterExportPayload());
    void logAuditEvent({
      action: 'export_excel_report',
      category: 'reports',
      summary: `Exported Excel (.xls) BI Report (${snapshot.period.label}) for ${activeBranchName}`,
      staff,
      branchId: operationalBranchId,
    });
    onNotify('Excel (.xls) multi-sheet report downloaded.', 'success');
  };

  const exportSalesCsv = () => {
    downloadExcelCsv({
      filename: `bluecross-sales-${todayKey}.csv`,
      reportTitle: 'SALES & BATCH COSTING LEDGER',
      pharmacyName: settings.pharmacyName,
      branchName: activeBranchName,
      filterLabel: snapshot.period.label,
      summaryRows: [
        ['Completed Receipts', snapshot.completedSales.length],
        ['Net Sales Revenue (KES)', snapshot.financial.netSalesRevenue.toFixed(2)],
        ['Total Batch COGS (KES)', snapshot.financial.cogs.toFixed(2)],
        ['Gross Profit (KES)', snapshot.financial.grossProfit.toFixed(2)],
      ],
      headers: [
        'Receipt #',
        'Date & Time',
        'Branch',
        'Cashier',
        'Customer',
        'Units',
        'Discount (KES)',
        'Grand Total (KES)',
        'Batch COGS (KES)',
        'Status',
      ],
      rows: snapshot.salesFiltered.map((s) => {
        const units = s.items.reduce((acc, i) => acc + i.qty, 0);
        const cogs = s.items.reduce((acc, i) => acc + Number(i.costPrice || 0) * i.qty, 0);
        return [
          s.receiptNumber,
          formatTimestamp(s.createdAt),
          s.branchName || 'Main Branch',
          s.cashierName,
          s.patientName || 'Walk-in',
          units,
          s.discountTotal.toFixed(2),
          s.grandTotal.toFixed(2),
          cogs.toFixed(2),
          s.status.toUpperCase(),
        ];
      }),
    });
  };

  const exportProfitCsv = () => {
    downloadExcelCsv({
      filename: `bluecross-profit-loss-${todayKey}.csv`,
      reportTitle: 'PROFIT & LOSS INCOME STATEMENT',
      pharmacyName: settings.pharmacyName,
      branchName: activeBranchName,
      filterLabel: snapshot.period.label,
      summaryRows: [
        ['Net Sales Revenue (KES)', snapshot.financial.netSalesRevenue.toFixed(2)],
        ['Batch COGS (KES)', snapshot.financial.cogs.toFixed(2)],
        ['Gross Profit (KES)', snapshot.financial.grossProfit.toFixed(2)],
        ['Operating Expenses (KES)', snapshot.financial.expensesTotal.toFixed(2)],
        ['Net Operating Profit (KES)', snapshot.financial.netProfit.toFixed(2)],
      ],
      headers: ['Period Bucket', 'Transactions', 'Units Sold', 'Revenue (KES)', 'COGS (KES)', 'Gross Profit (KES)'],
      rows: snapshot.salesTimeSeries.map((r) => [
        r.label,
        r.transactions,
        r.units,
        r.revenue.toFixed(2),
        r.cogs.toFixed(2),
        r.grossProfit.toFixed(2),
      ]),
    });
  };

  const exportExpensesCsv = () => {
    downloadExcelCsv({
      filename: `bluecross-expenses-${todayKey}.csv`,
      reportTitle: 'OPERATING EXPENSES LEDGER',
      pharmacyName: settings.pharmacyName,
      branchName: activeBranchName,
      filterLabel: snapshot.period.label,
      summaryRows: [
        ['Entries', expensesInPeriod.length],
        ['Total Expenses (KES)', snapshot.financial.expensesTotal.toFixed(2)],
      ],
      headers: ['Date', 'Branch', 'Title', 'Category', 'Method', 'Amount (KES)', 'Recorded By'],
      rows: expensesInPeriod.map((e) => [
        e.dateStr,
        e.branchName || 'Main Branch',
        e.title,
        e.category,
        e.paymentMethod.toUpperCase(),
        e.amount.toFixed(2),
        e.recordedByName,
      ]),
    });
  };

  const exportClosuresCsv = () => {
    downloadExcelCsv({
      filename: `bluecross-eod-closures-${todayKey}.csv`,
      reportTitle: 'END-OF-DAY CLOSURES LEDGER',
      pharmacyName: settings.pharmacyName,
      branchName: activeBranchName,
      filterLabel: 'All Recorded EOD Closures',
      headers: ['Date', 'Branch', 'Closed By', 'Receipts', 'Revenue (KES)', 'COGS (KES)', 'Expenses (KES)', 'Net Profit (KES)'],
      rows: branchClosures.map((c) => [
        c.closedDate,
        c.branchName || 'Main Branch',
        c.closedByName,
        c.salesCount,
        c.revenue.toFixed(2),
        c.cogs.toFixed(2),
        c.expensesTotal.toFixed(2),
        c.netProfit.toFixed(2),
      ]),
    });
  };

  const exportProductsCsv = () => {
    downloadExcelCsv({
      filename: `bluecross-product-performance-${todayKey}.csv`,
      reportTitle: 'PRODUCT PERFORMANCE & MARGIN ANALYSIS',
      pharmacyName: settings.pharmacyName,
      branchName: activeBranchName,
      filterLabel: snapshot.period.label,
      headers: ['SKU', 'Brand Name', 'Generic Name', 'Units Sold', 'Revenue (KES)', 'COGS (KES)', 'Gross Profit (KES)', 'Margin %', 'Stock'],
      rows: snapshot.productPerformance.all.map((r) => [
        r.product.sku,
        r.product.brandName,
        r.product.genericName,
        r.unitsSold,
        r.revenue.toFixed(2),
        r.cogs.toFixed(2),
        r.grossProfit.toFixed(2),
        `${r.marginPct.toFixed(1)}%`,
        r.sellableStock,
      ]),
    });
  };

  const exportInventoryCsv = () => {
    const branchBatches = batches.filter((b) => matchesBranchFilter(b.branchId, effectiveBranchId));
    downloadExcelCsv({
      filename: `bluecross-inventory-valuation-${todayKey}.csv`,
      reportTitle: 'BATCH INVENTORY VALUATION & EXPIRY REPORT',
      pharmacyName: settings.pharmacyName,
      branchName: activeBranchName,
      filterLabel: 'Live Stock Snapshot',
      summaryRows: [
        ['Sellable Units', snapshot.inventoryReport.sellableUnits],
        ['Stock Cost Valuation (KES)', snapshot.inventoryReport.costValuation.toFixed(2)],
        ['Stock Retail Valuation (KES)', snapshot.inventoryReport.retailValuation.toFixed(2)],
      ],
      headers: ['SKU', 'Brand Name', 'Batch #', 'Expiry Date', 'Days Left', 'Qty', 'Cost (KES)', 'Retail (KES)', 'Status'],
      rows: branchBatches.map((b) => {
        const prod = products.find((p) => p.id === b.productId);
        return [
          prod?.sku || '',
          prod?.brandName || b.productId,
          b.batchNumber,
          b.expiryDate,
          daysUntilExpiry(b.expiryDate),
          b.qtyRemaining,
          b.costPrice.toFixed(2),
          b.sellingPrice.toFixed(2),
          getExpiryTier(b.expiryDate, settings.expiryAlertDays).toUpperCase(),
        ];
      }),
    });
  };

  // Add Daily Expense
  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(expAmount);
    if (!expTitle.trim() || !Number.isFinite(amt) || amt <= 0) {
      onNotify('Enter a valid expense description and amount.', 'error');
      return;
    }
    setSavingExpense(true);
    const expenseId = generateDocId('exp');
    const now = serverTimestamp();
    const cleanTitle = sanitizeString(expTitle, 120);
    const cleanDateStr = BLUEPRINT_LIMITS.expiryPattern.test(expDate) ? expDate : todayKey;
    const cleanNotes = sanitizeString(expNotes, BLUEPRINT_LIMITS.adjNotesMax);
    const cleanRecordedBy = sanitizeString(staff.displayName, BLUEPRINT_LIMITS.displayNameMax);
    const roundedAmt = Number(amt.toFixed(2));

    const queueExpenseOffline = () => {
      if (!onQueueOfflineOp) {
        onNotify('Offline expense queueing is unavailable right now.', 'error');
        return;
      }
      onQueueOfflineOp({
        id: generateDocId('qop'),
        type: 'expense_create',
        createdAtIso: new Date().toISOString(),
        expenseId,
        title: cleanTitle,
        category: expCategory,
        amount: roundedAmt,
        paymentMethod: expMethod,
        dateStr: cleanDateStr,
        notes: cleanNotes,
        branchId: operationalBranchId,
        branchName: operationalBranchName,
        recordedByUid: staff.uid,
        recordedByName: cleanRecordedBy,
      });
      setExpenseModalOpen(false);
      setExpTitle('');
      setExpAmount('');
      setExpNotes('');
      onNotify(`Offline Mode: Expense "${cleanTitle}" (${formatKES(roundedAmt)}) queued for sync.`, 'info');
    };

    if (isOffline || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      queueExpenseOffline();
      setSavingExpense(false);
      return;
    }

    try {
      await setDoc(scopedDoc(db, 'expenses', expenseId), {
        title: cleanTitle,
        category: expCategory,
        amount: roundedAmt,
        paymentMethod: expMethod,
        dateStr: cleanDateStr,
        notes: cleanNotes,
        branchId: operationalBranchId,
        branchName: operationalBranchName,
        recordedByUid: staff.uid,
        recordedByName: cleanRecordedBy,
        createdAt: now,
        updatedAt: now,
      });
      void logAuditEvent({
        action: 'create_expense',
        category: 'reports',
        summary: `Logged expense "${cleanTitle}" (${formatKES(roundedAmt)}) at ${operationalBranchName}`,
        entityId: expenseId,
        staff,
        branchId: operationalBranchId,
      });
      setExpenseModalOpen(false);
      setExpTitle('');
      setExpAmount('');
      setExpNotes('');
      onNotify(`Expense logged: ${cleanTitle} (${formatKES(roundedAmt)}).`, 'success');
    } catch (error) {
      if (isNetworkOrOfflineError(error)) {
        queueExpenseOffline();
      } else {
        handleFirestoreError(error, OperationType.CREATE, `expenses/${expenseId}`);
      }
    } finally {
      setSavingExpense(false);
    }
  };

  const handleDeleteExpense = async (exp: Expense) => {
    if (staff.role !== 'admin' || isOffline) return;
    try {
      await deleteDoc(scopedDoc(db, 'expenses', exp.id));
      void logAuditEvent({
        action: 'delete_expense',
        category: 'reports',
        summary: `Deleted expense "${exp.title}" (${formatKES(exp.amount)})`,
        entityId: exp.id,
        staff,
        branchId: exp.branchId || operationalBranchId,
      });
      onNotify(`Removed expense "${exp.title}".`, 'info');
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `expenses/${exp.id}`);
    }
  };

  const dispatchFinancialReportEmail = async (params: {
    to: string;
    periodLabel: string;
    dateSlug: string;
    salesCount: number;
    unitsSold: number;
    revenue: number;
    cogs: number;
    vat: number;
    grossProfit: number;
    expensesTotal: number;
    expensesCount: number;
    netProfit: number;
    notes?: string;
  }) => {
    const emailPayload = buildReportEmailPayload({
      pharmacyName: settings.pharmacyName,
      branchName: activeBranchName,
      periodLabel: params.periodLabel,
      dateSlug: params.dateSlug,
      salesCount: params.salesCount,
      unitsSold: params.unitsSold,
      revenue: params.revenue,
      cogs: params.cogs,
      vat: params.vat,
      grossProfit: params.grossProfit,
      expensesTotal: params.expensesTotal,
      expensesCount: params.expensesCount,
      netProfit: params.netProfit,
      dailyGoal: settings.dailyRevenueGoal || 50000,
      topHighMargin: topHighMarginProducts,
      notes: params.notes,
    });

    const res = await fetch('/api/email/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: params.to,
        subject: emailPayload.subject,
        text: emailPayload.text,
        brandName: settings.pharmacyName,
        brandSubtitle: activeBranchName,
        logoUrl: sanitizeProductPhotoUrl(settings.logoUrl),
        attachment: emailPayload.attachment,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      sent?: boolean;
      configured?: boolean;
      message?: string;
      error?: string;
    };
    return { ...data, subject: emailPayload.subject, text: emailPayload.text };
  };

  const handleManualEmailReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isOffline) {
      onNotify('Sending email reports requires an internet connection.', 'info');
      return;
    }
    const targetEmail = reportRecipient.trim().toLowerCase();
    if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
      onNotify('Enter a valid recipient email address.', 'error');
      return;
    }
    setSendingEmail(true);
    try {
      const result = await dispatchFinancialReportEmail({
        to: targetEmail,
        periodLabel: snapshot.period.label,
        dateSlug: todayKey,
        salesCount: snapshot.completedSales.length,
        unitsSold: snapshot.kpis.totalProductsSold.current,
        revenue: snapshot.financial.netSalesRevenue,
        cogs: snapshot.financial.cogs,
        vat: snapshot.financial.vatCollected,
        grossProfit: snapshot.financial.grossProfit,
        expensesTotal: snapshot.financial.expensesTotal,
        expensesCount: snapshot.financial.expensesCount,
        netProfit: snapshot.financial.netProfit,
      });

      if (result.sent) {
        setEmailModalOpen(false);
        void logAuditEvent({
          action: 'email_report',
          category: 'reports',
          summary: `Emailed BI Financial Report (${snapshot.period.label}) to ${targetEmail}`,
          staff,
          branchId: operationalBranchId,
        });
        onNotify(`Financial report & CSV emailed to ${targetEmail}.`, 'success');
      } else if (result.configured === false) {
        onNotify('Email server secrets not configured. Opening Mail App draft instead.', 'info');
        window.location.href = `mailto:${encodeURIComponent(targetEmail)}?subject=${encodeURIComponent(
          result.subject
        )}&body=${encodeURIComponent(result.text)}`;
      } else {
        onNotify(result.error || 'Email delivery failed.', 'error');
      }
    } catch {
      onNotify('Could not reach email service.', 'error');
    } finally {
      setSendingEmail(false);
    }
  };

  const handleConfirmEndOfDay = async (e: React.FormEvent) => {
    e.preventDefault();
    if (staff.role !== 'admin') {
      onNotify('Only the Business Owner can end the day.', 'error');
      return;
    }
    if (isOffline) {
      onNotify('End of Day close requires an active Firestore connection.', 'info');
      return;
    }
    setClosingDay(true);
    const snapshotSummary = { ...todayActiveMetrics };
    const cleanNotes = sanitizeString(eodNotes, 300);

    try {
      const payload = {
        closedDate: todayKey,
        branchId: operationalBranchId,
        branchName: operationalBranchName,
        revenue: Math.max(0, snapshotSummary.revenue),
        cogs: Math.max(0, snapshotSummary.cogs),
        grossProfit: snapshotSummary.grossProfit,
        expensesTotal: Math.max(0, snapshotSummary.expensesTotal),
        netProfit: snapshotSummary.netProfit,
        salesCount: Math.max(0, snapshotSummary.salesCount),
        expensesCount: Math.max(0, snapshotSummary.expensesCount),
        notes: cleanNotes,
        closedByUid: staff.uid,
        closedByName: sanitizeString(staff.displayName || 'Staff', BLUEPRINT_LIMITS.displayNameMax),
        closedAt: serverTimestamp(),
      };
      const closureRef = await addDoc(scopedCollection(db, 'dailyClosures'), payload);

      void logAuditEvent({
        action: 'end_of_day_close',
        category: 'reports',
        summary: `Closed EOD (${todayKey}) for ${operationalBranchName}: Net ${formatKES(snapshotSummary.netProfit)}`,
        entityId: closureRef.id,
        staff,
        branchId: operationalBranchId,
      });

      let autoEmailNote = '';
      const cadence = settings.autoReportCadence || 'on_eod_close';
      const targetEmail = (settings.autoReportEmail || staff.email || '').trim().toLowerCase();
      if (
        settings.autoEmailReportsEnabled &&
        (cadence === 'on_eod_close' || cadence === 'both') &&
        targetEmail
      ) {
        try {
          const emailRes = await dispatchFinancialReportEmail({
            to: targetEmail,
            periodLabel: `End of Day Closure (${todayKey})`,
            dateSlug: `${todayKey}-eod`,
            salesCount: snapshotSummary.salesCount,
            unitsSold: snapshotSummary.units,
            revenue: snapshotSummary.revenue,
            cogs: snapshotSummary.cogs,
            vat: snapshotSummary.vat,
            grossProfit: snapshotSummary.grossProfit,
            expensesTotal: snapshotSummary.expensesTotal,
            expensesCount: snapshotSummary.expensesCount,
            netProfit: snapshotSummary.netProfit,
            notes: cleanNotes,
          });
          if (emailRes.sent) {
            autoEmailNote = ` Auto-report emailed to ${targetEmail}.`;
          }
        } catch {
          // Non-blocking EOD email
        }
      }

      setEodModalOpen(false);
      setEodNotes('');
      onNotify(
        `Day closed for ${operationalBranchName} and daily counters reset to KSh 0.00.${autoEmailNote}`,
        'success'
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'dailyClosures');
    } finally {
      setClosingDay(false);
    }
  };

  const reportTabs: Array<{
    id: ReportSubTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    hidden?: boolean;
  }> = [
    { id: 'overview', label: 'Overview & Insights', icon: Sparkles },
    { id: 'ai_advisor', label: canAiAdvisor ? 'AI Advisor' : 'AI Advisor · Pro', icon: Sparkles },
    { id: 'sales', label: 'Sales Reports', icon: BarChart3 },
    { id: 'profit', label: 'Profit & Financial', icon: TrendingUp },
    { id: 'products', label: 'Product Performance', icon: Package },
    { id: 'inventory', label: 'Inventory & Expiry', icon: Clock },
    { id: 'purchases', label: 'Purchases & Suppliers', icon: Truck, hidden: !isFinanceOrManager },
    { id: 'customers', label: 'Customers', icon: Users },
    { id: 'staff', label: 'Staff & Shifts', icon: Wallet },
    { id: 'payments', label: 'Payment Reconciliation', icon: CreditCard },
    { id: 'branches', label: 'Multi-Branch', icon: Building2, hidden: !isFinanceOrManager },
    {
      id: 'sheets',
      label: 'Google Sheets',
      icon: FileSpreadsheet,
      hidden: !canAccessGoogleSheets || !sheetsRealtime,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Reports Header + Branch + Date Selector + Export Suite */}
      <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-xl sm:text-2xl font-extrabold tracking-tight text-[#102A43] dark:text-white">
                Reports &amp; Analytics
              </h2>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-[#EFF6FF] dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-[11px] font-bold text-[#1565C0] dark:text-blue-300">
                <Building2 className="w-3 h-3" />
                {activeBranchName}
              </span>
            </div>
            <p className="text-xs text-[#64748B] dark:text-slate-400">
              {snapshot.period.label} · Last updated {lastRefreshedAt} · All currency in Kenyan Shillings (KSh)
            </p>
          </div>

          {/* Export Suite & Quick Actions */}
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <button
              type="button"
              onClick={() => {
                setRefreshTick((t) => t + 1);
                setLastRefreshedAt(
                  new Date().toLocaleTimeString('en-KE', {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })
                );
                onNotify('Reports recalculated from live Firestore records.', 'info');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-[#E5EAF0] dark:border-slate-700 text-[#102A43] dark:text-slate-100 text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap"
              title="Refresh live figures"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[#1565C0]" />
              Refresh
            </button>

            <button
              type="button"
              onClick={() => void handleExportPdf()}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#1565C0] hover:bg-[#104E96] text-white text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap"
            >
              <FileText className="w-3.5 h-3.5" />
              Export PDF{!canAdvancedExports ? ' · Pro' : ''}
            </button>

            <button
              type="button"
              onClick={() => void handleExportExcel()}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#16A36A] hover:bg-[#128758] text-white text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Excel (.xls){!canAdvancedExports ? ' · Pro' : ''}
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-[#E5EAF0] dark:border-slate-700 text-[#102A43] dark:text-slate-100 text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5 text-[#64748B]" />
              Print
            </button>

            <button
              type="button"
              disabled={isOffline}
              onClick={() => {
                setReportRecipient(settings.autoReportEmail || staff.email);
                setEmailModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 border border-[#E5EAF0] dark:border-slate-700 text-[#102A43] dark:text-slate-100 text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap"
            >
              <Mail className="w-3.5 h-3.5 text-[#1565C0]" />
              Email
            </button>
          </div>
        </div>

        {/* Controls Bar: Branch Selector, Date Range Presets, Custom Dates, Entity Filters Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#E5EAF0] dark:border-slate-800 print:hidden">
          <div className="flex flex-wrap items-center gap-2.5">
            {canSwitchBranch && (
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-xs">
                <Building2 className="w-3.5 h-3.5 text-[#1565C0]" />
                <select
                  aria-label="Filter reports by branch"
                  value={effectiveBranchId}
                  onChange={(e) => onChangeBranchId?.(e.target.value)}
                  className="bg-transparent text-xs font-semibold text-[#102A43] dark:text-slate-100 focus:outline-none cursor-pointer"
                >
                  <option value="all" className="dark:bg-slate-900">
                    All Branches
                  </option>
                  {branches.map((br) => (
                    <option key={br.id} value={br.id} className="dark:bg-slate-900">
                      {br.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-xs">
              <Calendar className="w-3.5 h-3.5 text-[#1565C0]" />
              <select
                aria-label="Select date range preset"
                value={preset}
                onChange={(e) => setPreset(e.target.value as ReportPeriodPreset)}
                className="bg-transparent text-xs font-semibold text-[#102A43] dark:text-slate-100 focus:outline-none cursor-pointer"
              >
                {PERIOD_PRESETS.map((p) => (
                  <option key={p.id} value={p.id} className="dark:bg-slate-900">
                    {p.label}
                  </option>
                ))}
              </select>
            </div>

            {preset === 'custom' && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <input
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className="px-2.5 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl font-mono-num text-[#102A43] dark:text-slate-100"
                />
                <span className="text-[#64748B]">to</span>
                <input
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className="px-2.5 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl font-mono-num text-[#102A43] dark:text-slate-100"
                />
              </div>
            )}

            {/* Direct Product Name Search */}
            <div className="relative flex items-center min-w-[200px] sm:w-60">
              <Search className="w-3.5 h-3.5 text-[#1565C0] dark:text-blue-400 absolute left-3 pointer-events-none" />
              <input
                type="text"
                list="report-product-suggestions"
                value={productQuery}
                onChange={(e) => {
                  const val = e.target.value;
                  setProductQuery(val);
                  if (val.trim() && productId !== 'all') setProductId('all');
                }}
                placeholder="Search product name…"
                aria-label="Search reports by product name"
                className="w-full pl-8 pr-7 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-xl text-xs text-[#102A43] dark:text-slate-100 placeholder:text-[#64748B] focus:outline-none focus:ring-2 focus:ring-[#1565C0]"
              />
              <datalist id="report-product-suggestions">
                {products.map((p) => (
                  <option key={p.id} value={p.brandName} />
                ))}
              </datalist>
              {productQuery && (
                <button
                  type="button"
                  onClick={() => setProductQuery('')}
                  aria-label="Clear product search"
                  className="absolute right-2 p-0.5 text-[#64748B] hover:text-[#102A43] dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setFiltersExpanded((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer whitespace-nowrap ${
                filtersExpanded || activeEntityFilterCount > 0
                  ? 'bg-[#EFF6FF] dark:bg-blue-950/60 border-blue-300 dark:border-blue-800 text-[#1565C0] dark:text-blue-300'
                  : 'bg-[#F4F7FB] dark:bg-slate-800 border-[#E5EAF0] dark:border-slate-700 text-[#102A43] dark:text-slate-200'
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              Entity Filters
              {activeEntityFilterCount > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-[#1565C0] text-white text-[10px] font-mono-num">
                  {activeEntityFilterCount}
                </span>
              )}
            </button>
          </div>

          {/* Active Today Operations Controls */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="px-3 py-1.5 rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800 text-xs flex items-center gap-2">
              <span className="text-[#64748B] dark:text-slate-400">Today Active Net:</span>
              <span className="font-mono-num font-bold text-[#102A43] dark:text-white">
                {formatKES(todayActiveMetrics.netProfit)}
              </span>
            </div>
            {staff.role !== 'accountant' && (
              <button
                type="button"
                onClick={() => setExpenseModalOpen(true)}
                className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-[#E5EAF0] dark:border-slate-700 text-[#102A43] dark:text-slate-100 text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5 text-[#1565C0]" />
                Add Expense
              </button>
            )}
            {staff.role === 'admin' && (
              <button
                type="button"
                disabled={isOffline}
                onClick={() => setEodModalOpen(true)}
                className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#102A43] hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                End the Day
              </button>
            )}
          </div>
        </div>

        {/* Collapsible Entity Filters */}
        {filtersExpanded && (
          <div className="pt-3 border-t border-[#E5EAF0] dark:border-slate-800 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs print:hidden">
            <div>
              <label className="block text-[11px] font-semibold text-[#64748B] dark:text-slate-400 mb-1">
                Attendant
              </label>
              <select
                value={attendantUid}
                onChange={(e) => setAttendantUid(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100"
              >
                <option value="all">All Staff</option>
                {staffList.map((s) => (
                  <option key={s.uid} value={s.uid}>
                    {s.displayName}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#64748B] dark:text-slate-400 mb-1">
                Product
              </label>
              <select
                value={productId}
                onChange={(e) => setProductId(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100"
              >
                <option value="all">All Products</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.brandName}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#64748B] dark:text-slate-400 mb-1">
                Category
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100"
              >
                <option value="all">All Categories</option>
                {categoriesList.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#64748B] dark:text-slate-400 mb-1">
                Supplier
              </label>
              <select
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100"
              >
                <option value="all">All Suppliers</option>
                {suppliers.map((sup) => (
                  <option key={sup.id} value={sup.id}>
                    {sup.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#64748B] dark:text-slate-400 mb-1">
                Payment Method
              </label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as 'all' | PaymentMethod)}
                className="w-full px-2.5 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100"
              >
                <option value="all">All Tenders</option>
                <option value="cash">Cash</option>
                <option value="mpesa">M-Pesa</option>
                <option value="card">Card / POS</option>
                <option value="insurance">Insurance</option>
                <option value="credit">Credit (Lipa Pole Pole)</option>
              </select>
            </div>
            <div className="flex flex-col justify-between">
              <div>
                <label className="block text-[11px] font-semibold text-[#64748B] dark:text-slate-400 mb-1">
                  Sale Status
                </label>
                <select
                  value={saleStatus}
                  onChange={(e) => setSaleStatus(e.target.value as 'all' | SaleStatus)}
                  className="w-full px-2.5 py-1.5 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100"
                >
                  <option value="all">All Statuses</option>
                  <option value="completed">Completed</option>
                  <option value="partially_returned">Partially Returned</option>
                  <option value="refunded">Refunded</option>
                </select>
              </div>
              {activeEntityFilterCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setAttendantUid('all');
                    setProductId('all');
                    setProductQuery('');
                    setCategory('all');
                    setSupplierId('all');
                    setPaymentMethod('all');
                    setSaleStatus('all');
                  }}
                  className="mt-2 text-[11px] font-semibold text-[#E5484D] hover:underline text-left cursor-pointer"
                >
                  Clear All Filters
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 8 Period-over-Period KPI Summary Cards */}
      <ReportsKpiGrid snapshot={snapshot} />

      {/* BI Report Section Tabs */}
      <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-2 shadow-xs overflow-x-auto print:hidden">
        <div className="flex items-center gap-1 min-w-max">
          {reportTabs
            .filter((t) => !t.hidden)
            .map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    isActive
                      ? 'bg-[#1565C0] text-white shadow-xs'
                      : 'text-[#64748B] dark:text-slate-300 hover:bg-[#F4F7FB] dark:hover:bg-slate-800 hover:text-[#102A43] dark:hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  {tab.label}
                </button>
              );
            })}
        </div>
      </div>

      {/* Active Report Tab Content */}
      {!isSubActive && onOpenBilling ? (
        <PlanUpgradeGate mode="expired" onOpenBilling={onOpenBilling} />
      ) : (
      <>
      {activeTab === 'overview' && (
        <OverviewAndInsightsTab
          snapshot={snapshot}
          dailyRevenueGoal={settings.dailyRevenueGoal || 50000}
          canViewBranches={isFinanceOrManager && canBranchReports}
          canViewSmartInsights={canSmartInsights}
          canUseAiAdvisor={canAiAdvisor}
          onOpenBilling={onOpenBilling}
          onOpenAiAdvisor={() => setActiveTab('ai_advisor')}
          onSelectReportTab={setActiveTab}
        />
      )}

      {activeTab === 'ai_advisor' && (
        <AiAdvisorPanel
          tenantId={tenantKey}
          settings={settings}
          branchName={activeBranchName}
          snapshot={snapshot}
          patients={patients}
          products={products}
          batches={batches}
          sales={sales}
          adjustments={adjustments}
          purchaseOrders={purchaseOrders}
          canUseAiAdvisor={canAiAdvisor}
          isOffline={isOffline}
          canCreatePo={isPharmacistOrAdmin && canRestockSuggestions}
          userRole={staff.role}
          planName={canAiAdvisor ? 'Premium Plan' : 'Standard Plan'}
          onOpenBilling={onOpenBilling}
          onNavigateToView={onNavigateToView}
          onCreatePurchaseOrderFromRestock={onCreatePurchaseOrderFromRestock}
          onNotify={onNotify}
        />
      )}

      {activeTab === 'sales' && (
        <SalesReportTab
          snapshot={snapshot}
          grouping={filterState.grouping}
          onChangeGrouping={setGrouping}
          onExportSalesCsv={exportSalesCsv}
        />
      )}

      {activeTab === 'profit' && (
        !canProfitLoss && onOpenBilling ? (
          <PlanUpgradeGate mode="upgrade" featureKey="profit_loss" onOpenBilling={onOpenBilling} />
        ) : (
        <ProfitAndFinancialTab
          snapshot={snapshot}
          expensesInPeriod={expensesInPeriod}
          dailyClosures={branchClosures}
          staffRole={staff.role}
          isOffline={isOffline}
          dailyRevenueGoal={settings.dailyRevenueGoal || 50000}
          onInspectProduct={onInspectProduct}
          onAddExpense={() => setExpenseModalOpen(true)}
          onDeleteExpense={handleDeleteExpense}
          onOpenEndOfDay={() => setEodModalOpen(true)}
          onExportProfitCsv={exportProfitCsv}
          onExportExpensesCsv={exportExpensesCsv}
          onExportClosuresCsv={exportClosuresCsv}
        />
        )
      )}

      {activeTab === 'products' && (
        <ProductPerformanceTab
          snapshot={snapshot}
          salesFiltered={snapshot.salesFiltered}
          batches={batches}
          adjustments={adjustments}
          branchTransfers={branchTransfers}
          activeBranchId={effectiveBranchId}
          onInspectProduct={onInspectProduct}
          onExportProductsCsv={exportProductsCsv}
        />
      )}

      {activeTab === 'inventory' && (
        <InventoryAndExpiryTab
          snapshot={snapshot}
          canCreatePo={isPharmacistOrAdmin && canRestockSuggestions}
          onInspectProduct={onInspectProduct}
          onCreatePurchaseOrderFromRestock={onCreatePurchaseOrderFromRestock}
          onExportInventoryCsv={exportInventoryCsv}
        />
      )}

      {activeTab === 'purchases' && isFinanceOrManager && (
        !canAdvancedFinancial && onOpenBilling ? (
          <PlanUpgradeGate mode="upgrade" featureKey="advanced_financial_reports" onOpenBilling={onOpenBilling} />
        ) : (
          <PurchasesAndSuppliersTab snapshot={snapshot} />
        )
      )}

      {activeTab === 'customers' && (
        !canCustomerLoyalty && onOpenBilling ? (
          <PlanUpgradeGate mode="upgrade" featureKey="customer_loyalty" onOpenBilling={onOpenBilling} />
        ) : (
          <CustomersReportTab snapshot={snapshot} />
        )
      )}

      {activeTab === 'staff' && (
        !canStaffPerformance && onOpenBilling ? (
          <PlanUpgradeGate mode="upgrade" featureKey="staff_performance" onOpenBilling={onOpenBilling} />
        ) : (
          <StaffAndShiftsReportTab snapshot={snapshot} />
        )
      )}

      {activeTab === 'payments' && (
        !canAdvancedFinancial && onOpenBilling ? (
          <PlanUpgradeGate mode="upgrade" featureKey="advanced_financial_reports" onOpenBilling={onOpenBilling} />
        ) : (
          <PaymentReconciliationTab snapshot={snapshot} />
        )
      )}

      {activeTab === 'branches' && isFinanceOrManager && (
        !canBranchReports && onOpenBilling ? (
          <PlanUpgradeGate mode="upgrade" featureKey="consolidated_branch_reports" onOpenBilling={onOpenBilling} />
        ) : (
          <MultiBranchReportTab snapshot={snapshot} />
        )
      )}

      {activeTab === 'sheets' && canAccessGoogleSheets && sheetsRealtime && (
        <GoogleSheetsPanel
          activeBusinessId={activeBusinessId}
          businessesList={businessesList}
          settings={settings}
          products={products}
          batches={batches}
          sales={sales}
          patients={patients}
          expenses={expenses}
          branches={branches}
          auditLogs={auditLogs}
          isOffline={isOffline}
          realtime={sheetsRealtime}
          onNotify={onNotify}
        />
      )}
      </>
      )}

      {/* Add Operating Expense Modal */}
      {expenseModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleAddExpense}
            className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-xl"
          >
            <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-[#102A43] dark:text-slate-100">
                Log Operating Expense ({operationalBranchName})
              </h3>
              <button
                type="button"
                onClick={() => setExpenseModalOpen(false)}
                className="p-1.5 text-[#64748B] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-[#102A43] dark:text-slate-300 mb-1">
                  Expense Description *
                </label>
                <input
                  type="text"
                  required
                  value={expTitle}
                  onChange={(e) => setExpTitle(e.target.value)}
                  placeholder="e.g. Rider delivery fee / Electricity token"
                  className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#102A43] dark:text-slate-300 mb-1">Category *</label>
                  <select
                    value={expCategory}
                    onChange={(e) => setExpCategory(e.target.value as ExpenseCategory)}
                    className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100"
                  >
                    {EXPENSE_CATEGORIES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[#102A43] dark:text-slate-300 mb-1">Amount (KSh) *</label>
                  <input
                    type="number"
                    min={1}
                    step="0.01"
                    required
                    value={expAmount}
                    onChange={(e) => setExpAmount(e.target.value)}
                    placeholder="500"
                    className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg font-mono-num text-[#102A43] dark:text-slate-100"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#102A43] dark:text-slate-300 mb-1">Paid Via *</label>
                  <select
                    value={expMethod}
                    onChange={(e) => setExpMethod(e.target.value as 'cash' | 'mpesa' | 'bank')}
                    className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100"
                  >
                    <option value="cash">Cash Drawer</option>
                    <option value="mpesa">M-Pesa</option>
                    <option value="bank">Bank Transfer</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[#102A43] dark:text-slate-300 mb-1">Date *</label>
                  <input
                    type="date"
                    required
                    value={expDate}
                    onChange={(e) => setExpDate(e.target.value)}
                    className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg font-mono-num text-[#102A43] dark:text-slate-100"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-[#102A43] dark:text-slate-300 mb-1">Notes</label>
                <input
                  type="text"
                  value={expNotes}
                  onChange={(e) => setExpNotes(e.target.value)}
                  placeholder="Receipt / reference info"
                  className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100"
                />
              </div>
            </div>
            <div className="px-6 py-4 bg-[#F4F7FB] dark:bg-slate-950 border-t border-[#E5EAF0] dark:border-slate-800 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setExpenseModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-[#102A43] dark:text-slate-300 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingExpense}
                className="px-5 py-2 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                {savingExpense ? 'Saving…' : 'Save Expense'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* End-of-Day Reset Confirmation Modal */}
      {eodModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmEndOfDay}
            className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-xl"
          >
            <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-[#102A43] dark:text-slate-100">
                End the Day ({operationalBranchName})
              </h3>
              <button
                type="button"
                onClick={() => setEodModalOpen(false)}
                className="p-1.5 text-[#64748B] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-xs">
              <p className="text-[#64748B] dark:text-slate-400 leading-relaxed">
                This saves today&apos;s financial summary into the End-of-Day Closures ledger and resets active daily
                counters to <span className="font-semibold text-[#102A43] dark:text-slate-100">KSh 0.00</span>. All
                historical receipts remain searchable across every BI report.
              </p>

              <div className="p-4 rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800 space-y-2">
                <div className="flex justify-between">
                  <span className="text-[#64748B]">Daily Receipts</span>
                  <span className="font-mono-num font-bold text-[#102A43] dark:text-slate-100">
                    {todayActiveMetrics.salesCount} ({todayActiveMetrics.units} units)
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#64748B]">Daily Revenue</span>
                  <span className="font-mono-num font-bold text-[#1565C0] dark:text-blue-400">
                    {formatKES(todayActiveMetrics.revenue)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#64748B]">Batch Cost (COGS)</span>
                  <span className="font-mono-num text-[#102A43] dark:text-slate-300">
                    {formatKES(todayActiveMetrics.cogs)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#64748B]">Gross Profit</span>
                  <span className="font-mono-num font-semibold text-[#16A36A] dark:text-emerald-400">
                    {formatKES(todayActiveMetrics.grossProfit)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#64748B]">Daily Expenses</span>
                  <span className="font-mono-num font-semibold text-[#B45309] dark:text-amber-400">
                    -{formatKES(todayActiveMetrics.expensesTotal)}
                  </span>
                </div>
                <div className="flex justify-between pt-2 border-t border-[#E5EAF0] dark:border-slate-800 text-sm">
                  <span className="font-bold text-[#102A43] dark:text-slate-100">Net Profit</span>
                  <span className="font-mono-num font-bold text-[#1565C0] dark:text-blue-400">
                    {formatKES(todayActiveMetrics.netProfit)}
                  </span>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-[#102A43] dark:text-slate-300 mb-1">
                  Closing Handover Notes (Optional)
                </label>
                <input
                  type="text"
                  value={eodNotes}
                  onChange={(e) => setEodNotes(e.target.value)}
                  placeholder="Cash banked, pending deliveries, etc."
                  className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100"
                />
              </div>
            </div>
            <div className="px-6 py-4 bg-[#F4F7FB] dark:bg-slate-950 border-t border-[#E5EAF0] dark:border-slate-800 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setEodModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-[#102A43] dark:text-slate-300 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={closingDay || isOffline}
                className="inline-flex items-center gap-1.5 px-5 py-2 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                {closingDay ? 'Closing Day…' : 'Confirm End of Day & Reset'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Manual Email Financial Report Modal */}
      {emailModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleManualEmailReport}
            className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-xl"
          >
            <div className="px-6 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-[#102A43] dark:text-slate-100">
                Email Profit &amp; Loss Report
              </h3>
              <button
                type="button"
                onClick={() => setEmailModalOpen(false)}
                className="p-1.5 text-[#64748B] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-xs">
              <p className="text-[#64748B] dark:text-slate-400 leading-relaxed">
                Dispatches the <span className="font-semibold text-[#102A43] dark:text-slate-100">{snapshot.period.label}</span>{' '}
                summary for {activeBranchName} (Revenue {formatKES(snapshot.financial.netSalesRevenue)}, Expenses{' '}
                {formatKES(snapshot.financial.expensesTotal)}, Net Profit {formatKES(snapshot.financial.netProfit)}) with
                CSV attached.
              </p>
              <div>
                <label className="block font-semibold text-[#102A43] dark:text-slate-300 mb-1">
                  Recipient Email *
                </label>
                <input
                  type="email"
                  required
                  value={reportRecipient}
                  onChange={(e) => setReportRecipient(e.target.value)}
                  placeholder="manager@business.co.ke"
                  className="w-full px-3 py-2 bg-[#F4F7FB] dark:bg-slate-800 border border-[#E5EAF0] dark:border-slate-700 rounded-lg text-[#102A43] dark:text-slate-100"
                />
              </div>
            </div>
            <div className="px-6 py-4 bg-[#F4F7FB] dark:bg-slate-950 border-t border-[#E5EAF0] dark:border-slate-800 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setEmailModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-[#102A43] dark:text-slate-300 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={sendingEmail || isOffline}
                className="inline-flex items-center gap-1.5 px-5 py-2 bg-[#1565C0] hover:bg-[#104E96] disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                {sendingEmail ? 'Sending…' : 'Send Report & CSV'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
