import React, { useMemo, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import {
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  Mail,
  Plus,
  RotateCcw,
  Search,
  Send,
  Settings,
  Target,
  Trash2,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  buildReportEmailPayload,
  computeFastMovingStock,
  computeHighMarginProducts,
  daysUntilExpiry,
  downloadExcelCsv,
  formatKES,
  formatTimestamp,
  generateDocId,
  getExpiryTier,
  getFefoBatches,
  getStockCategoryGroup,
  parseTimestamp,
  sanitizeProductPhotoUrl,
  sanitizeString,
  STOCK_CATEGORY_GROUPS,
  toLocalDateKey,
  toLocalTimeHHMM,
} from '../lib/clinical';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { useSessionState } from '../lib/sessionProgress';
import {
  BLUEPRINT_LIMITS,
  DailyClosure,
  Expense,
  ExpenseCategory,
  InventoryBatch,
  Product,
  Sale,
  Shift,
  StaffMember,
  StoreSettings,
} from '../types/pharmacy';

type PeriodFilter = 'today' | 'week' | 'month' | 'date';
type TimePreset = 'all' | 'morning' | 'afternoon' | 'evening' | 'custom';

interface AnalyticsViewProps {
  staff: StaffMember;
  settings: StoreSettings;
  sales: Sale[];
  products: Product[];
  batches: InventoryBatch[];
  shifts: Shift[];
  expenses: Expense[];
  dailyClosures: DailyClosure[];
  isOffline?: boolean;
  onInspectProduct?: (product: Product) => void;
  onOpenSettings?: () => void;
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

function getWeekStartMonday(d: Date): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = copy.getDay(); // 0 = Sun, 1 = Mon...
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({
  staff,
  settings,
  sales,
  products,
  batches,
  shifts,
  expenses,
  dailyClosures,
  isOffline = false,
  onInspectProduct,
  onOpenSettings,
  onNotify,
}) => {
  const todayKey = toLocalDateKey(new Date());

  // Report Filters: Today by time, This Week, This Month, Search by Date
  const [period, setPeriod] = useSessionState<PeriodFilter>('ana_period', 'today');
  const [timePreset, setTimePreset] = useSessionState<TimePreset>('ana_time_preset', 'all');
  const [startTime, setStartTime] = useSessionState<string>('ana_start_time', '00:00');
  const [endTime, setEndTime] = useSessionState<string>('ana_end_time', '23:59');
  const [fromDate, setFromDate] = useSessionState<string>('ana_from_date', todayKey);
  const [toDate, setToDate] = useSessionState<string>('ana_to_date', todayKey);
  const [searchQuery, setSearchQuery] = useSessionState<string>('ana_search', '');
  const [includeClosedToday, setIncludeClosedToday] = useSessionState<boolean>('ana_include_closed', false);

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

  // Top 5 High Margin Products (difference between current batch cost and selling price)
  const topHighMarginProducts = useMemo(
    () => computeHighMarginProducts(products, batches, 5),
    [products, batches]
  );

  // Map batchId -> batch costPrice & productId -> Product
  const batchCostMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of batches) {
      map.set(b.id, b.costPrice);
    }
    return map;
  }, [batches]);

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    for (const p of products) {
      map.set(p.id, p);
    }
    return map;
  }, [products]);

  // Latest End-of-Day closure timestamp for today (allows instant reset to 0 for tomorrow/next session)
  const latestTodayClosureMs = useMemo(() => {
    let maxMs = 0;
    for (const c of dailyClosures) {
      if (c.closedDate !== todayKey) continue;
      const dt = parseTimestamp(c.closedAt);
      if (dt && dt.getTime() > maxMs) {
        maxMs = dt.getTime();
      }
    }
    return maxMs;
  }, [dailyClosures, todayKey]);

  const applyTimePreset = (preset: TimePreset) => {
    setTimePreset(preset);
    if (preset === 'all') {
      setStartTime('00:00');
      setEndTime('23:59');
    } else if (preset === 'morning') {
      setStartTime('06:00');
      setEndTime('11:59');
    } else if (preset === 'afternoon') {
      setStartTime('12:00');
      setEndTime('16:59');
    } else if (preset === 'evening') {
      setStartTime('17:00');
      setEndTime('23:59');
    }
  };

  // Compute Sale financial breakdown using batch costPrice vs retail price
  const computeSaleMetrics = (sale: Sale) => {
    let cogs = 0;
    let units = 0;
    for (const item of sale.items) {
      const batchCost = batchCostMap.get(item.batchId) ?? item.costPrice;
      cogs += batchCost * item.qty;
      units += item.qty;
    }
    const netExclVat = sale.grandTotal - sale.vatTotal;
    const grossProfit = netExclVat - cogs;
    return {
      revenue: sale.grandTotal,
      vat: sale.vatTotal,
      exempt: sale.exemptTotal,
      cogs: Number(cogs.toFixed(2)),
      grossProfit: Number(grossProfit.toFixed(2)),
      units,
    };
  };

  // Today's active (post-EOD-reset) snapshot for the Daily Counter & End-of-Day summary
  const todayActiveMetrics = useMemo(() => {
    const todayActiveSales = sales.filter((s) => {
      if (s.status === 'refunded') return false;
      const dt = parseTimestamp(s.createdAt);
      if (!dt) return false;
      if (toLocalDateKey(dt) !== todayKey) return false;
      if (latestTodayClosureMs > 0 && dt.getTime() <= latestTodayClosureMs) return false;
      return true;
    });

    const todayActiveExpenses = expenses.filter((e) => {
      if (e.dateStr !== todayKey) return false;
      if (latestTodayClosureMs > 0) {
        const dt = parseTimestamp(e.createdAt);
        if (dt && dt.getTime() <= latestTodayClosureMs) return false;
      }
      return true;
    });

    let revenue = 0;
    let cogs = 0;
    let vat = 0;
    let units = 0;
    for (const s of todayActiveSales) {
      const m = computeSaleMetrics(s);
      revenue += m.revenue;
      cogs += m.cogs;
      vat += m.vat;
      units += m.units;
    }
    const grossProfit = revenue - vat - cogs;
    const expensesTotal = todayActiveExpenses.reduce((sum, e) => sum + e.amount, 0);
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
  }, [sales, expenses, todayKey, latestTodayClosureMs, batchCostMap]);

  // Active Filter Label for UI & Excel CSV exports
  const filterLabel = useMemo(() => {
    if (period === 'today') {
      return `Today (${todayKey}) · ${startTime}–${endTime}`;
    }
    if (period === 'week') {
      const mon = getWeekStartMonday(new Date());
      const sun = new Date(mon);
      sun.setDate(mon.getDate() + 6);
      return `This Week (${toLocalDateKey(mon)} to ${toLocalDateKey(sun)})`;
    }
    if (period === 'month') {
      const now = new Date();
      return `This Month (${now.toLocaleString('en-KE', { month: 'long', year: 'numeric' })})`;
    }
    return fromDate === toDate ? `Date: ${fromDate}` : `Date Range: ${fromDate} to ${toDate}`;
  }, [period, todayKey, startTime, endTime, fromDate, toDate]);

  // Filtered Sales & Expenses according to period + time window + search
  const { filteredSales, filteredExpenses } = useMemo(() => {
    const now = new Date();
    const weekStart = getWeekStartMonday(now);
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekStart.getDate() + 6);
    weekEnd.setHours(23, 59, 59, 999);

    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

    const q = searchQuery.trim().toLowerCase();

    const matchesDateFilter = (dt: Date | null, explicitDateStr?: string): boolean => {
      if (period === 'today') {
        if (!dt) return explicitDateStr === todayKey;
        if (toLocalDateKey(dt) !== todayKey) return false;
        if (!includeClosedToday && latestTodayClosureMs > 0 && dt.getTime() <= latestTodayClosureMs) {
          return false;
        }
        const hhmm = toLocalTimeHHMM(dt);
        if (startTime && hhmm < startTime) return false;
        if (endTime && hhmm > endTime) return false;
        return true;
      }
      if (period === 'week') {
        if (dt) return dt >= weekStart && dt <= weekEnd;
        if (explicitDateStr) {
          return explicitDateStr >= toLocalDateKey(weekStart) && explicitDateStr <= toLocalDateKey(weekEnd);
        }
        return false;
      }
      if (period === 'month') {
        if (dt) return dt >= monthStart && dt <= monthEnd;
        if (explicitDateStr) {
          return explicitDateStr >= toLocalDateKey(monthStart) && explicitDateStr <= toLocalDateKey(monthEnd);
        }
        return false;
      }
      // 'date' search
      const key = dt ? toLocalDateKey(dt) : explicitDateStr || '';
      if (!key) return false;
      if (fromDate && key < fromDate) return false;
      if (toDate && key > toDate) return false;
      return true;
    };

    const nextSales = sales.filter((s) => {
      const dt = parseTimestamp(s.createdAt);
      if (!matchesDateFilter(dt)) return false;
      if (!q) return true;
      return (
        s.receiptNumber.toLowerCase().includes(q) ||
        s.cashierName.toLowerCase().includes(q) ||
        (s.patientName || '').toLowerCase().includes(q) ||
        s.items.some((it) => it.name.toLowerCase().includes(q) || it.genericName.toLowerCase().includes(q))
      );
    });

    const nextExpenses = expenses.filter((e) => {
      const dt = parseTimestamp(e.createdAt);
      if (period === 'today') {
        if (e.dateStr !== todayKey) return false;
        if (!includeClosedToday && latestTodayClosureMs > 0 && dt && dt.getTime() <= latestTodayClosureMs) {
          return false;
        }
        if (dt) {
          const hhmm = toLocalTimeHHMM(dt);
          if (startTime && hhmm < startTime) return false;
          if (endTime && hhmm > endTime) return false;
        }
      } else if (!matchesDateFilter(dt, e.dateStr)) {
        return false;
      }
      if (!q) return true;
      return (
        e.title.toLowerCase().includes(q) ||
        e.category.toLowerCase().includes(q) ||
        e.recordedByName.toLowerCase().includes(q) ||
        (e.notes || '').toLowerCase().includes(q)
      );
    });

    return { filteredSales: nextSales, filteredExpenses: nextExpenses };
  }, [
    sales,
    expenses,
    period,
    todayKey,
    startTime,
    endTime,
    fromDate,
    toDate,
    searchQuery,
    includeClosedToday,
    latestTodayClosureMs,
  ]);

  // Period KPI Summary
  const analytics = useMemo(() => {
    const activeSales = filteredSales.filter((s) => s.status !== 'refunded');
    let totalRevenue = 0;
    let totalCost = 0;
    let totalVat = 0;
    let totalExempt = 0;
    let totalUnits = 0;
    const methodTotals = { cash: 0, mpesa: 0, card: 0, insurance: 0 };

    for (const sale of activeSales) {
      const m = computeSaleMetrics(sale);
      totalRevenue += m.revenue;
      totalCost += m.cogs;
      totalVat += m.vat;
      totalExempt += m.exempt;
      totalUnits += m.units;

      for (const p of sale.payments) {
        methodTotals[p.method] += p.amount;
      }
    }

    const grossProfit = Number((totalRevenue - totalVat - totalCost).toFixed(2));
    const totalExpenses = Number(filteredExpenses.reduce((s, e) => s + e.amount, 0).toFixed(2));
    const netProfit = Number((grossProfit - totalExpenses).toFixed(2));
    const marginPct = totalRevenue > 0 ? (grossProfit / totalRevenue) * 100 : 0;

    let inventoryValuationCost = 0;
    let inventoryValuationRetail = 0;
    let expiringCapitalRisk = 0;
    for (const b of batches) {
      if (b.qtyRemaining <= 0) continue;
      const val = b.qtyRemaining * b.costPrice;
      const tier = getExpiryTier(b.expiryDate, settings.expiryAlertDays);
      if (tier !== 'expired' && b.status === 'active') {
        inventoryValuationCost += val;
        inventoryValuationRetail += b.qtyRemaining * b.sellingPrice;
      }
      if (tier === 'warning' || tier === 'critical' || tier === 'expired') {
        expiringCapitalRisk += val;
      }
    }

    const fastMovers = computeFastMovingStock(activeSales, products, batches);

    const expenseByCat = new Map<string, number>();
    for (const cat of EXPENSE_CATEGORIES) {
      expenseByCat.set(cat.label, 0);
    }
    for (const exp of filteredExpenses) {
      const label = EXPENSE_CATEGORIES.find((c) => c.value === exp.category)?.label || exp.category;
      expenseByCat.set(label, Number(((expenseByCat.get(label) || 0) + exp.amount).toFixed(2)));
    }

    return {
      salesCount: activeSales.length,
      totalUnits,
      totalRevenue: Number(totalRevenue.toFixed(2)),
      totalCost: Number(totalCost.toFixed(2)),
      grossProfit,
      totalExpenses,
      netProfit,
      marginPct,
      totalVat: Number(totalVat.toFixed(2)),
      totalExempt: Number(totalExempt.toFixed(2)),
      methodTotals,
      inventoryValuationCost,
      inventoryValuationRetail,
      expiringCapitalRisk,
      fastMovers,
      totalCatalogSkus: products.length,
      expenseChartData: Array.from(expenseByCat.entries())
        .map(([category, amount]) => ({ category, amount }))
        .filter((d) => d.amount > 0),
    };
  }, [filteredSales, filteredExpenses, batches, products, settings.expiryAlertDays, batchCostMap]);

  // RECHARTS #1: Weekly Profit vs. Sales Volume Line Chart (Last 8 Weeks, Batch Cost vs Retail Price)
  const weeklyProfitVsVolumeData = useMemo(() => {
    const now = new Date();
    const currentMon = getWeekStartMonday(now);
    const weeks: Array<{
      weekKey: string;
      weekLabel: string;
      revenue: number;
      batchCost: number;
      profit: number;
      salesVolume: number;
      receipts: number;
    }> = [];

    const weekMap = new Map<string, (typeof weeks)[number]>();
    for (let i = 7; i >= 0; i--) {
      const start = new Date(currentMon);
      start.setDate(currentMon.getDate() - i * 7);
      const weekKey = toLocalDateKey(start);
      const label = start.toLocaleDateString('en-KE', { day: '2-digit', month: 'short' });
      const bucket = {
        weekKey,
        weekLabel: `Wk ${label}`,
        revenue: 0,
        batchCost: 0,
        profit: 0,
        salesVolume: 0,
        receipts: 0,
      };
      weeks.push(bucket);
      weekMap.set(weekKey, bucket);
    }

    for (const s of sales) {
      if (s.status === 'refunded') continue;
      const dt = parseTimestamp(s.createdAt);
      if (!dt) continue;
      const monKey = toLocalDateKey(getWeekStartMonday(dt));
      const bucket = weekMap.get(monKey);
      if (!bucket) continue;
      const m = computeSaleMetrics(s);
      bucket.revenue = Number((bucket.revenue + m.revenue).toFixed(2));
      bucket.batchCost = Number((bucket.batchCost + m.cogs).toFixed(2));
      bucket.profit = Number((bucket.profit + m.grossProfit).toFixed(2));
      bucket.salesVolume += m.units;
      bucket.receipts += 1;
    }

    return weeks;
  }, [sales, batchCostMap]);

  // RECHARTS #2: Daily (or Hourly when 'today') Revenue, Expenses & Net Profit Breakdown
  const dailyFinancialSeries = useMemo(() => {
    if (period === 'today') {
      const hourMap = new Map<
        string,
        { label: string; revenue: number; expenses: number; grossProfit: number; netProfit: number; salesCount: number }
      >();
      for (let h = 6; h <= 22; h++) {
        const key = `${String(h).padStart(2, '0')}:00`;
        hourMap.set(key, { label: key, revenue: 0, expenses: 0, grossProfit: 0, netProfit: 0, salesCount: 0 });
      }
      for (const s of filteredSales) {
        if (s.status === 'refunded') continue;
        const dt = parseTimestamp(s.createdAt);
        if (!dt) continue;
        const hKey = `${String(dt.getHours()).padStart(2, '0')}:00`;
        const row = hourMap.get(hKey) || {
          label: hKey,
          revenue: 0,
          expenses: 0,
          grossProfit: 0,
          netProfit: 0,
          salesCount: 0,
        };
        const m = computeSaleMetrics(s);
        row.revenue = Number((row.revenue + m.revenue).toFixed(2));
        row.grossProfit = Number((row.grossProfit + m.grossProfit).toFixed(2));
        row.netProfit = Number((row.grossProfit - row.expenses).toFixed(2));
        row.salesCount += 1;
        hourMap.set(hKey, row);
      }
      for (const exp of filteredExpenses) {
        const dt = parseTimestamp(exp.createdAt);
        const hKey = dt ? `${String(dt.getHours()).padStart(2, '0')}:00` : '12:00';
        const row = hourMap.get(hKey);
        if (row) {
          row.expenses = Number((row.expenses + exp.amount).toFixed(2));
          row.netProfit = Number((row.grossProfit - row.expenses).toFixed(2));
        }
      }
      return Array.from(hourMap.values()).filter(
        (r) => r.revenue > 0 || r.expenses > 0 || (r.label >= '08:00' && r.label <= '20:00')
      );
    }

    // Multi-day breakdown
    const dayMap = new Map<
      string,
      { label: string; revenue: number; cogs: number; expenses: number; grossProfit: number; netProfit: number; salesCount: number }
    >();

    for (const s of filteredSales) {
      if (s.status === 'refunded') continue;
      const dt = parseTimestamp(s.createdAt);
      if (!dt) continue;
      const dayKey = toLocalDateKey(dt);
      const row = dayMap.get(dayKey) || {
        label: dayKey,
        revenue: 0,
        cogs: 0,
        expenses: 0,
        grossProfit: 0,
        netProfit: 0,
        salesCount: 0,
      };
      const m = computeSaleMetrics(s);
      row.revenue = Number((row.revenue + m.revenue).toFixed(2));
      row.cogs = Number((row.cogs + m.cogs).toFixed(2));
      row.grossProfit = Number((row.grossProfit + m.grossProfit).toFixed(2));
      row.netProfit = Number((row.grossProfit - row.expenses).toFixed(2));
      row.salesCount += 1;
      dayMap.set(dayKey, row);
    }

    for (const exp of filteredExpenses) {
      const dayKey = exp.dateStr;
      const row = dayMap.get(dayKey) || {
        label: dayKey,
        revenue: 0,
        cogs: 0,
        expenses: 0,
        grossProfit: 0,
        netProfit: 0,
        salesCount: 0,
      };
      row.expenses = Number((row.expenses + exp.amount).toFixed(2));
      row.netProfit = Number((row.grossProfit - row.expenses).toFixed(2));
      dayMap.set(dayKey, row);
    }

    return Array.from(dayMap.values()).sort((a, b) => a.label.localeCompare(b.label));
  }, [period, filteredSales, filteredExpenses, batchCostMap]);

  // RECHARTS #3: Settlement Mix Chart Data
  const settlementChartData = useMemo(
    () => [
      { method: 'Cash', amount: Number(analytics.methodTotals.cash.toFixed(2)) },
      { method: 'M-Pesa', amount: Number(analytics.methodTotals.mpesa.toFixed(2)) },
      { method: 'Card', amount: Number(analytics.methodTotals.card.toFixed(2)) },
      { method: 'Insurance', amount: Number(analytics.methodTotals.insurance.toFixed(2)) },
    ],
    [analytics.methodTotals]
  );

  // RECHARTS #4: Current Month Daily Revenue Trend Line Chart (Day 1 to End of Current Month)
  const { currentMonthLabel, currentMonthDailyRevenueData, currentMonthTotalRevenue } = useMemo(() => {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const label = now.toLocaleString('en-KE', { month: 'long', year: 'numeric' });

    const days: Array<{
      dateKey: string;
      dayLabel: string;
      revenue: number;
      grossProfit: number;
      receipts: number;
    }> = [];
    const dayMap = new Map<string, (typeof days)[number]>();

    for (let day = 1; day <= daysInMonth; day++) {
      const dt = new Date(year, month, day);
      const dateKey = toLocalDateKey(dt);
      const row = {
        dateKey,
        dayLabel: String(day).padStart(2, '0'),
        revenue: 0,
        grossProfit: 0,
        receipts: 0,
      };
      days.push(row);
      dayMap.set(dateKey, row);
    }

    let monthTotal = 0;
    for (const s of sales) {
      if (s.status === 'refunded') continue;
      const dt = parseTimestamp(s.createdAt);
      if (!dt) continue;
      if (dt.getFullYear() !== year || dt.getMonth() !== month) continue;
      const key = toLocalDateKey(dt);
      const row = dayMap.get(key);
      if (!row) continue;
      const m = computeSaleMetrics(s);
      row.revenue = Number((row.revenue + m.revenue).toFixed(2));
      row.grossProfit = Number((row.grossProfit + m.grossProfit).toFixed(2));
      row.receipts += 1;
      monthTotal += m.revenue;
    }

    return {
      currentMonthLabel: label,
      currentMonthDailyRevenueData: days,
      currentMonthTotalRevenue: Number(monthTotal.toFixed(2)),
    };
  }, [sales, batchCostMap]);

  // RECHARTS #5: Sales Revenue & Units by Stock Category (Medicine, Medical Tools, etc.)
  const categorySalesData = useMemo(() => {
    const map = new Map<string, { category: string; units: number; revenue: number; cogs: number; profit: number }>();
    for (const grp of STOCK_CATEGORY_GROUPS) {
      map.set(grp, { category: grp, units: 0, revenue: 0, cogs: 0, profit: 0 });
    }

    let totalRev = 0;
    for (const s of filteredSales) {
      if (s.status === 'refunded') continue;
      for (const item of s.items) {
        const prod = productMap.get(item.productId);
        const grp = getStockCategoryGroup(prod?.category, prod?.dosageForm);
        const entry = map.get(grp) || { category: grp, units: 0, revenue: 0, cogs: 0, profit: 0 };
        const batchCost = batchCostMap.get(item.batchId) ?? item.costPrice;
        const itemCogs = batchCost * item.qty;
        const itemProfit = item.lineTotal - item.vatAmount - itemCogs;
        entry.units += item.qty;
        entry.revenue = Number((entry.revenue + item.lineTotal).toFixed(2));
        entry.cogs = Number((entry.cogs + itemCogs).toFixed(2));
        entry.profit = Number((entry.profit + itemProfit).toFixed(2));
        totalRev += item.lineTotal;
        map.set(grp, entry);
      }
    }

    return Array.from(map.values())
      .map((row) => ({
        ...row,
        sharePct: totalRev > 0 ? Number(((row.revenue / totalRev) * 100).toFixed(1)) : 0,
      }))
      .sort((a, b) => b.revenue - a.revenue);
  }, [filteredSales, productMap, batchCostMap]);

  // Add Daily Expense
  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isOffline) {
      onNotify('Logging expenses is disabled while offline.', 'info');
      return;
    }
    const amt = Number(expAmount);
    if (!expTitle.trim() || !Number.isFinite(amt) || amt <= 0) {
      onNotify('Enter a valid expense description and amount.', 'error');
      return;
    }
    setSavingExpense(true);
    const expenseId = generateDocId('exp');
    const now = serverTimestamp();

    try {
      await setDoc(doc(db, 'expenses', expenseId), {
        title: sanitizeString(expTitle, 120),
        category: expCategory,
        amount: Number(amt.toFixed(2)),
        paymentMethod: expMethod,
        dateStr: BLUEPRINT_LIMITS.expiryPattern.test(expDate) ? expDate : todayKey,
        notes: sanitizeString(expNotes, BLUEPRINT_LIMITS.adjNotesMax),
        recordedByUid: staff.uid,
        recordedByName: sanitizeString(staff.displayName, BLUEPRINT_LIMITS.displayNameMax),
        createdAt: now,
        updatedAt: now,
      });
      setExpenseModalOpen(false);
      setExpTitle('');
      setExpAmount('');
      setExpNotes('');
      onNotify(`Expense logged: ${expTitle.trim()} (${formatKES(amt)}).`, 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `expenses/${expenseId}`);
    } finally {
      setSavingExpense(false);
    }
  };

  const handleDeleteExpense = async (exp: Expense) => {
    if (staff.role !== 'admin' || isOffline) return;
    try {
      await deleteDoc(doc(db, 'expenses', exp.id));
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
      branchName: settings.branchName,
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
        brandSubtitle: settings.branchName,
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
        periodLabel: filterLabel,
        dateSlug: todayKey,
        salesCount: analytics.salesCount,
        unitsSold: analytics.totalUnits,
        revenue: analytics.totalRevenue,
        cogs: analytics.totalCost,
        vat: analytics.totalVat,
        grossProfit: analytics.grossProfit,
        expensesTotal: analytics.totalExpenses,
        expensesCount: filteredExpenses.length,
        netProfit: analytics.netProfit,
      });

      if (result.sent) {
        setEmailModalOpen(false);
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

  // End the Day & Reset Daily Counters to 0 for Tomorrow
  const handleConfirmEndOfDay = async (e: React.FormEvent) => {
    e.preventDefault();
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
      await addDoc(collection(db, 'dailyClosures'), payload);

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
      setPeriod('today');
      setIncludeClosedToday(false);
      onNotify(
        `Day closed and daily counters reset to KSh 0.00 for tomorrow.${autoEmailNote}`,
        'success'
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'dailyClosures');
    } finally {
      setClosingDay(false);
    }
  };

  // --- EXCEL-STRUCTURED CSV EXPORTS ---

  const exportProfitLossCsv = () => {
    const byDate = new Map<
      string,
      { receipts: number; units: number; revenue: number; vat: number; cogs: number; grossProfit: number; expenses: number }
    >();

    for (const s of filteredSales) {
      if (s.status === 'refunded') continue;
      const dt = parseTimestamp(s.createdAt);
      const dateKey = dt ? toLocalDateKey(dt) : todayKey;
      const m = computeSaleMetrics(s);
      const curr = byDate.get(dateKey) || {
        receipts: 0,
        units: 0,
        revenue: 0,
        vat: 0,
        cogs: 0,
        grossProfit: 0,
        expenses: 0,
      };
      curr.receipts += 1;
      curr.units += m.units;
      curr.revenue += m.revenue;
      curr.vat += m.vat;
      curr.cogs += m.cogs;
      curr.grossProfit += m.grossProfit;
      byDate.set(dateKey, curr);
    }

    for (const exp of filteredExpenses) {
      const curr = byDate.get(exp.dateStr) || {
        receipts: 0,
        units: 0,
        revenue: 0,
        vat: 0,
        cogs: 0,
        grossProfit: 0,
        expenses: 0,
      };
      curr.expenses += exp.amount;
      byDate.set(exp.dateStr, curr);
    }

    const sortedDates = Array.from(byDate.keys()).sort();
    const rows = sortedDates.map((dKey) => {
      const r = byDate.get(dKey)!;
      const net = r.grossProfit - r.expenses;
      const margin = r.revenue > 0 ? ((r.grossProfit / r.revenue) * 100).toFixed(1) : '0.0';
      return [
        dKey,
        r.receipts,
        r.units,
        r.revenue.toFixed(2),
        r.vat.toFixed(2),
        r.cogs.toFixed(2),
        r.grossProfit.toFixed(2),
        `${margin}%`,
        r.expenses.toFixed(2),
        net.toFixed(2),
      ];
    });

    downloadExcelCsv({
      filename: `bluecross-profit-loss-${todayKey}.csv`,
      reportTitle: 'DAILY PROFIT & LOSS STATEMENT',
      pharmacyName: settings.pharmacyName,
      branchName: settings.branchName,
      filterLabel,
      summaryRows: [
        ['Total Completed Receipts', analytics.salesCount],
        ['Total Units Sold', analytics.totalUnits],
        ['Gross Sales Revenue (KES)', analytics.totalRevenue.toFixed(2)],
        ['Batch Cost of Goods Sold (KES)', analytics.totalCost.toFixed(2)],
        ['Estimated Gross Profit (KES)', analytics.grossProfit.toFixed(2)],
        ['Operating Expenses (KES)', analytics.totalExpenses.toFixed(2)],
        ['Net Profit After Expenses (KES)', analytics.netProfit.toFixed(2)],
        ['Gross Margin %', `${analytics.marginPct.toFixed(1)}%`],
      ],
      headers: [
        'Date',
        'Receipts',
        'Units Sold',
        'Revenue (KES)',
        'Included VAT (KES)',
        'Batch COGS (KES)',
        'Gross Profit (KES)',
        'Margin %',
        'Expenses (KES)',
        'Net Profit (KES)',
      ],
      rows,
      totalsRow: [
        'TOTAL',
        analytics.salesCount,
        analytics.totalUnits,
        analytics.totalRevenue.toFixed(2),
        analytics.totalVat.toFixed(2),
        analytics.totalCost.toFixed(2),
        analytics.grossProfit.toFixed(2),
        `${analytics.marginPct.toFixed(1)}%`,
        analytics.totalExpenses.toFixed(2),
        analytics.netProfit.toFixed(2),
      ],
    });
  };

  const exportSalesCsv = () => {
    let sumSub = 0;
    let sumDisc = 0;
    let sumEx = 0;
    let sumVat = 0;
    let sumGrand = 0;
    let sumCogs = 0;
    let sumProfit = 0;

    const rows = filteredSales.map((s) => {
      const m = computeSaleMetrics(s);
      if (s.status !== 'refunded') {
        sumSub += s.subtotal;
        sumDisc += s.discountTotal;
        sumEx += s.exemptTotal;
        sumVat += s.vatTotal;
        sumGrand += s.grandTotal;
        sumCogs += m.cogs;
        sumProfit += m.grossProfit;
      }
      return [
        s.receiptNumber,
        formatTimestamp(s.createdAt),
        s.cashierName,
        s.patientName || 'Walk-in',
        m.units,
        s.subtotal.toFixed(2),
        s.discountTotal.toFixed(2),
        s.exemptTotal.toFixed(2),
        s.vatTotal.toFixed(2),
        s.grandTotal.toFixed(2),
        m.cogs.toFixed(2),
        m.grossProfit.toFixed(2),
        s.payments.map((p) => `${p.method.toUpperCase()} ${p.amount.toFixed(2)}`).join(' | '),
        s.status.toUpperCase(),
      ];
    });

    downloadExcelCsv({
      filename: `bluecross-sales-costing-${todayKey}.csv`,
      reportTitle: 'SALES, VAT & BATCH COSTING LEDGER',
      pharmacyName: settings.pharmacyName,
      branchName: settings.branchName,
      filterLabel,
      summaryRows: [
        ['Receipts Exported', filteredSales.length],
        ['Net Sales Revenue (KES)', sumGrand.toFixed(2)],
        ['Total Batch Cost (KES)', sumCogs.toFixed(2)],
        ['Total Gross Profit (KES)', sumProfit.toFixed(2)],
      ],
      headers: [
        'Receipt #',
        'Date & Time',
        'Cashier',
        'Patient',
        'Units',
        'Subtotal (KES)',
        'Discount (KES)',
        'VAT Exempt (KES)',
        'VAT (KES)',
        'Grand Total (KES)',
        'Batch Cost (KES)',
        'Profit (KES)',
        'Payment Splits',
        'Status',
      ],
      rows,
      totalsRow: [
        'TOTAL',
        '',
        '',
        '',
        analytics.totalUnits,
        sumSub.toFixed(2),
        sumDisc.toFixed(2),
        sumEx.toFixed(2),
        sumVat.toFixed(2),
        sumGrand.toFixed(2),
        sumCogs.toFixed(2),
        sumProfit.toFixed(2),
        '',
        '',
      ],
    });
  };

  const exportExpensesCsv = () => {
    const totalAmt = filteredExpenses.reduce((s, e) => s + e.amount, 0);
    downloadExcelCsv({
      filename: `bluecross-expenses-${todayKey}.csv`,
      reportTitle: 'OPERATING EXPENSES LEDGER',
      pharmacyName: settings.pharmacyName,
      branchName: settings.branchName,
      filterLabel,
      summaryRows: [
        ['Expense Entries', filteredExpenses.length],
        ['Total Operating Expenses (KES)', totalAmt.toFixed(2)],
      ],
      headers: ['Date', 'Title / Description', 'Category', 'Payment Method', 'Amount (KES)', 'Recorded By', 'Notes'],
      rows: filteredExpenses.map((e) => [
        e.dateStr,
        e.title,
        EXPENSE_CATEGORIES.find((c) => c.value === e.category)?.label || e.category,
        e.paymentMethod.toUpperCase(),
        e.amount.toFixed(2),
        e.recordedByName,
        e.notes || '',
      ]),
      totalsRow: ['TOTAL', '', '', '', totalAmt.toFixed(2), '', ''],
    });
  };

  const exportInventoryExpiryCsv = () => {
    let totalCostVal = 0;
    let totalRetailVal = 0;
    const rows = batches.map((b) => {
      const prod = products.find((p) => p.id === b.productId);
      const costVal = b.qtyRemaining * b.costPrice;
      const retailVal = b.qtyRemaining * b.sellingPrice;
      totalCostVal += costVal;
      totalRetailVal += retailVal;
      return [
        prod?.sku || '',
        prod?.brandName || b.productId,
        prod?.genericName || '',
        b.batchNumber,
        b.expiryDate,
        daysUntilExpiry(b.expiryDate),
        b.qtyRemaining,
        b.costPrice.toFixed(2),
        b.sellingPrice.toFixed(2),
        costVal.toFixed(2),
        retailVal.toFixed(2),
        (retailVal - costVal).toFixed(2),
        getExpiryTier(b.expiryDate, settings.expiryAlertDays).toUpperCase(),
      ];
    });

    downloadExcelCsv({
      filename: `bluecross-inventory-valuation-${todayKey}.csv`,
      reportTitle: 'BATCH INVENTORY VALUATION & EXPIRY REPORT',
      pharmacyName: settings.pharmacyName,
      branchName: settings.branchName,
      filterLabel: 'Current Live Stock',
      summaryRows: [
        ['Total Batches', batches.length],
        ['Total Stock Cost Value (KES)', totalCostVal.toFixed(2)],
        ['Total Retail Value (KES)', totalRetailVal.toFixed(2)],
        ['Projected Retail Margin (KES)', (totalRetailVal - totalCostVal).toFixed(2)],
      ],
      headers: [
        'SKU',
        'Brand Name',
        'Generic Name',
        'Batch #',
        'Expiry Date',
        'Days Left',
        'Qty Remaining',
        'Unit Cost (KES)',
        'Retail Price (KES)',
        'Cost Value (KES)',
        'Retail Value (KES)',
        'Potential Profit (KES)',
        'Expiry Status',
      ],
      rows,
      totalsRow: [
        'TOTAL',
        '',
        '',
        '',
        '',
        '',
        batches.reduce((s, b) => s + b.qtyRemaining, 0),
        '',
        '',
        totalCostVal.toFixed(2),
        totalRetailVal.toFixed(2),
        (totalRetailVal - totalCostVal).toFixed(2),
        '',
      ],
    });
  };

  const exportFastMoversCsv = () => {
    const totalRev = analytics.fastMovers.reduce((s, fm) => s + fm.revenueKes, 0);
    const totalUnits = analytics.fastMovers.reduce((s, fm) => s + fm.unitsSold, 0);
    downloadExcelCsv({
      filename: `bluecross-fast-moving-stock-${todayKey}.csv`,
      reportTitle: 'FAST-MOVING STOCK & REORDER ANALYSIS',
      pharmacyName: settings.pharmacyName,
      branchName: settings.branchName,
      filterLabel,
      summaryRows: [
        ['Active Catalog SKUs', analytics.fastMovers.length],
        ['Total Units Sold (Period)', totalUnits],
        ['Revenue (KES)', totalRev.toFixed(2)],
      ],
      headers: [
        'SKU',
        'Brand Name',
        'Generic Name',
        'Units Sold',
        'Revenue (KES)',
        'Current Stock',
        'Reorder Level',
        'Next Expiry',
        'Est. Days Cover',
      ],
      rows: analytics.fastMovers.map((fm) => [
        fm.product.sku,
        fm.product.brandName,
        fm.product.genericName,
        fm.unitsSold,
        fm.revenueKes.toFixed(2),
        fm.sellableStock,
        fm.product.reorderLevel,
        fm.nextExpiry || 'None',
        fm.daysOfCover ?? 'N/A',
      ]),
      totalsRow: ['TOTAL', '', '', totalUnits, totalRev.toFixed(2), '', '', '', ''],
    });
  };

  const exportClosuresAndShiftsCsv = () => {
    downloadExcelCsv({
      filename: `bluecross-eod-closures-${todayKey}.csv`,
      reportTitle: 'END-OF-DAY CLOSURES & RESET AUDIT',
      pharmacyName: settings.pharmacyName,
      branchName: settings.branchName,
      filterLabel: 'All Recorded EOD Closures',
      summaryRows: [
        ['Total Closures', dailyClosures.length],
        ['Total Shift Records', shifts.length],
      ],
      headers: [
        'Closed Date',
        'Closed At',
        'Closed By',
        'Receipts',
        'Revenue (KES)',
        'Batch COGS (KES)',
        'Gross Profit (KES)',
        'Expenses (KES)',
        'Net Profit (KES)',
        'Notes',
      ],
      rows: dailyClosures.map((c) => [
        c.closedDate,
        formatTimestamp(c.closedAt),
        c.closedByName,
        c.salesCount,
        c.revenue.toFixed(2),
        c.cogs.toFixed(2),
        c.grossProfit.toFixed(2),
        c.expensesTotal.toFixed(2),
        c.netProfit.toFixed(2),
        c.notes || '',
      ]),
    });
  };

  const exportCategorySalesCsv = () => {
    const totalRev = categorySalesData.reduce((s, r) => s + r.revenue, 0);
    const totalUnits = categorySalesData.reduce((s, r) => s + r.units, 0);
    const totalProfit = categorySalesData.reduce((s, r) => s + r.profit, 0);
    downloadExcelCsv({
      filename: `bluecross-category-sales-${todayKey}.csv`,
      reportTitle: 'SALES BY STOCK CATEGORY (MEDICINE, TOOLS & CONSUMABLES)',
      pharmacyName: settings.pharmacyName,
      branchName: settings.branchName,
      filterLabel,
      summaryRows: [
        ['Total Units Sold', totalUnits],
        ['Total Category Revenue (KES)', totalRev.toFixed(2)],
        ['Total Category Gross Profit (KES)', totalProfit.toFixed(2)],
      ],
      headers: ['Stock Category', 'Units Sold', 'Revenue (KES)', 'Share %', 'Batch COGS (KES)', 'Gross Profit (KES)'],
      rows: categorySalesData.map((r) => [
        r.category,
        r.units,
        r.revenue.toFixed(2),
        `${r.sharePct.toFixed(1)}%`,
        r.cogs.toFixed(2),
        r.profit.toFixed(2),
      ]),
      totalsRow: [
        'TOTAL',
        totalUnits,
        totalRev.toFixed(2),
        '100.0%',
        categorySalesData.reduce((s, r) => s + r.cogs, 0).toFixed(2),
        totalProfit.toFixed(2),
      ],
    });
  };

  return (
    <div className="space-y-6">
      {/* Top Daily Operations Strip: Today's Active Counters + Log Expense + End the Day */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
              Active Day Counter · {todayKey}
            </div>
            <h2 className="font-display text-lg sm:text-xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100 mt-0.5">
              Daily Revenue, Expenses &amp; Net Profit
            </h2>
            {latestTodayClosureMs > 0 && (
              <p className="text-[11px] text-emerald-700 dark:text-emerald-400 mt-0.5">
                Day reset at{' '}
                {new Date(latestTodayClosureMs).toLocaleTimeString('en-KE', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}{' '}
                — active counters start at KSh 0.00 for tomorrow.
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={isOffline}
              onClick={() => {
                setReportRecipient(settings.autoReportEmail || staff.email);
                setEmailModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <Mail className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
              Email Report
            </button>
            <button
              type="button"
              disabled={isOffline}
              onClick={() => setExpenseModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
              Log Expense
            </button>
            <button
              type="button"
              disabled={isOffline}
              onClick={() => setEodModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              End the Day (Reset to 0)
            </button>
          </div>
        </div>

        {/* Today's 5-Column Daily Ledger Summary (Resets to 0 on End the Day) */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Daily Sales</div>
            <div className="font-mono-num text-lg sm:text-xl font-extrabold text-slate-900 dark:text-slate-100 mt-1">
              {todayActiveMetrics.salesCount}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
              {todayActiveMetrics.units} units
            </div>
          </div>
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Daily Revenue</div>
            <div className="font-mono-num text-lg sm:text-xl font-extrabold text-blue-700 dark:text-blue-400 mt-1">
              {formatKES(todayActiveMetrics.revenue)}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
              COGS: {formatKES(todayActiveMetrics.cogs)}
            </div>
          </div>
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Daily Gross Profit</div>
            <div className="font-mono-num text-lg sm:text-xl font-extrabold text-emerald-700 dark:text-emerald-400 mt-1">
              {formatKES(todayActiveMetrics.grossProfit)}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Batch cost vs retail</div>
          </div>
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Daily Expenses</div>
            <div className="font-mono-num text-lg sm:text-xl font-extrabold text-amber-700 dark:text-amber-400 mt-1">
              {formatKES(todayActiveMetrics.expensesTotal)}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {todayActiveMetrics.expensesCount} entries
            </div>
          </div>
          <div className="col-span-2 sm:col-span-1 p-3.5 rounded-xl bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800">
            <div className="text-[11px] font-bold text-blue-900 dark:text-blue-300">Daily Net Profit</div>
            <div
              className={`font-mono-num text-lg sm:text-xl font-extrabold mt-1 ${
                todayActiveMetrics.netProfit >= 0
                  ? 'text-blue-800 dark:text-blue-300'
                  : 'text-red-600 dark:text-red-400'
              }`}
            >
              {formatKES(todayActiveMetrics.netProfit)}
            </div>
            <div className="text-[11px] text-blue-700 dark:text-blue-400">Gross profit minus expenses</div>
          </div>
        </div>
      </div>

      {/* Report Filters Toolbar: Today by Time, This Week, This Month, Search by Date */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl">
            {(
              [
                { id: 'today', label: 'Today (By Time)' },
                { id: 'week', label: 'This Week' },
                { id: 'month', label: 'This Month' },
                { id: 'date', label: 'Search by Date' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setPeriod(tab.id)}
                className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                  period === tab.id
                    ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative flex-1 min-w-[220px] max-w-xs">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search receipt, item, cashier, expense…"
              className="w-full pl-8 pr-3 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
        </div>

        {/* Sub-filters for Today by Time or Search by Date */}
        {period === 'today' && (
          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300">
              <Clock className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
              Time Window:
            </span>
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: 'all', label: 'All Day' },
                  { id: 'morning', label: 'Morning (06–12)' },
                  { id: 'afternoon', label: 'Afternoon (12–17)' },
                  { id: 'evening', label: 'Evening (17–24)' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyTimePreset(p.id)}
                  className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer transition-colors ${
                    timePreset === p.id
                      ? 'bg-blue-700 border-blue-700 text-white'
                      : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 ml-auto">
              <input
                type="time"
                value={startTime}
                onChange={(e) => {
                  setTimePreset('custom');
                  setStartTime(e.target.value);
                }}
                className="px-2 py-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num text-xs"
              />
              <span className="text-slate-400">to</span>
              <input
                type="time"
                value={endTime}
                onChange={(e) => {
                  setTimePreset('custom');
                  setEndTime(e.target.value);
                }}
                className="px-2 py-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num text-xs"
              />
              {latestTodayClosureMs > 0 && (
                <label className="inline-flex items-center gap-1.5 ml-2 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeClosedToday}
                    onChange={(e) => setIncludeClosedToday(e.target.checked)}
                    className="rounded border-slate-300 text-blue-700"
                  />
                  Show Closed
                </label>
              )}
            </div>
          </div>
        )}

        {period === 'date' && (
          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300">
              <Calendar className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
              Search Date Range:
            </span>
            <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
              From
              <input
                type="date"
                value={fromDate}
                onChange={(e) => {
                  const val = e.target.value;
                  setFromDate(val);
                  if (toDate && val > toDate) setToDate(val);
                }}
                className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num text-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
              To
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num text-slate-900 dark:text-slate-100"
              />
            </label>
            <button
              type="button"
              onClick={() => {
                setFromDate(todayKey);
                setToDate(todayKey);
              }}
              className="px-2.5 py-1.5 text-[11px] font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
            >
              Jump to Today
            </button>
          </div>
        )}

        {/* Excel-Structured CSV Reports Download Bar */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mr-1">
            Excel CSV Reports:
          </span>
          <button
            type="button"
            onClick={exportProfitLossCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Profit &amp; Loss CSV
          </button>
          <button
            type="button"
            onClick={exportSalesCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 border border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-300 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Sales &amp; Batch Costing CSV
          </button>
          <button
            type="button"
            onClick={exportExpensesCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Expenses CSV
          </button>
          <button
            type="button"
            onClick={exportInventoryExpiryCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Batch Valuation CSV
          </button>
          <button
            type="button"
            onClick={exportFastMoversCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Fast Movers CSV
          </button>
          <button
            type="button"
            onClick={exportClosuresAndShiftsCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            EOD Closures CSV
          </button>
          <button
            type="button"
            onClick={exportCategorySalesCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Category Sales CSV
          </button>
        </div>
      </div>

      {/* Filtered Period KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Filtered Revenue</div>
          <div className="font-mono-num text-2xl font-bold text-blue-700 dark:text-blue-400 mt-1.5">
            {formatKES(analytics.totalRevenue)}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {analytics.salesCount} receipts · {analytics.totalUnits} units
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Gross Profit (Batch Cost vs Retail)
          </div>
          <div className="font-mono-num text-2xl font-bold text-emerald-700 dark:text-emerald-400 mt-1.5">
            {formatKES(analytics.grossProfit)}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono-num">
            {analytics.marginPct.toFixed(1)}% margin · COGS {formatKES(analytics.totalCost)}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Operating Expenses &amp; Net Profit
          </div>
          <div
            className={`font-mono-num text-2xl font-bold mt-1.5 ${
              analytics.netProfit >= 0
                ? 'text-slate-900 dark:text-slate-100'
                : 'text-red-600 dark:text-red-400'
            }`}
          >
            {formatKES(analytics.netProfit)}
          </div>
          <div className="text-xs text-amber-700 dark:text-amber-400 mt-1 font-mono-num">
            Expenses: {formatKES(analytics.totalExpenses)} ({filteredExpenses.length} entries)
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Stock Cost &amp; Expiry Exposure</div>
          <div className="font-mono-num text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1.5">
            {formatKES(analytics.inventoryValuationCost)}
          </div>
          <div
            className={`text-xs font-semibold mt-1 ${
              analytics.expiringCapitalRisk > 0 ? 'text-amber-600' : 'text-emerald-600'
            }`}
          >
            At-Risk (&le;{settings.expiryAlertDays}d/Exp): {formatKES(analytics.expiringCapitalRisk)}
          </div>
        </div>
      </div>

      {/* Daily Sales Target Circular Progress & Top 5 High Margin Products */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Circular Progress Bar: Daily Sales Target */}
        {(() => {
          const dailyGoal = Math.max(1, Number(settings.dailyRevenueGoal) || 50000);
          const achieved = todayActiveMetrics.revenue;
          const rawPct = (achieved / dailyGoal) * 100;
          const clampedPct = Math.min(100, Math.max(0, rawPct));
          const remaining = Math.max(0, dailyGoal - achieved);
          const radius = 54;
          const circumference = 2 * Math.PI * radius;
          const dashOffset = circumference - (clampedPct / 100) * circumference;
          const reached = achieved >= dailyGoal;

          return (
            <div className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex flex-col justify-between gap-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    Daily Sales Target
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Active revenue progress toward configured daily goal
                  </p>
                </div>
                {staff.role === 'admin' && onOpenSettings ? (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 rounded-lg hover:bg-blue-100 cursor-pointer whitespace-nowrap"
                  >
                    <Settings className="w-3 h-3" />
                    Set Goal
                  </button>
                ) : (
                  <Target className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0 mt-0.5" />
                )}
              </div>

              <div className="flex flex-col sm:flex-row items-center gap-6 py-1">
                <div className="relative w-36 h-36 shrink-0 flex items-center justify-center">
                  <svg viewBox="0 0 132 132" className="w-full h-full -rotate-90" aria-label="Daily sales goal progress">
                    <circle
                      cx="66"
                      cy="66"
                      r={radius}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="12"
                      className="text-slate-100 dark:text-slate-800"
                    />
                    <circle
                      cx="66"
                      cy="66"
                      r={radius}
                      fill="none"
                      stroke={reached ? '#059669' : '#1d4ed8'}
                      strokeWidth="12"
                      strokeLinecap="round"
                      strokeDasharray={circumference}
                      strokeDashoffset={dashOffset}
                      className="transition-all duration-500 ease-out"
                    />
                  </svg>
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                    <span
                      className={`font-mono-num text-2xl font-bold ${
                        reached ? 'text-emerald-600 dark:text-emerald-400' : 'text-blue-700 dark:text-blue-400'
                      }`}
                    >
                      {Math.round(rawPct)}%
                    </span>
                    <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      {reached ? 'Target Met' : 'of Target'}
                    </span>
                  </div>
                </div>

                <div className="flex-1 w-full space-y-2.5 text-xs">
                  <div className="flex items-center justify-between py-1.5 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-slate-500 dark:text-slate-400">Achieved Today</span>
                    <span className="font-mono-num font-bold text-slate-900 dark:text-slate-100">
                      {formatKES(achieved)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1.5 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-slate-500 dark:text-slate-400">Daily Goal</span>
                    <span className="font-mono-num font-semibold text-blue-700 dark:text-blue-400">
                      {formatKES(dailyGoal)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1.5">
                    <span className="text-slate-500 dark:text-slate-400">
                      {reached ? 'Surplus Above Goal' : 'Remaining to Goal'}
                    </span>
                    <span
                      className={`font-mono-num font-bold ${
                        reached ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {reached ? `+${formatKES(achieved - dailyGoal)}` : formatKES(remaining)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span>
                  Auto Email Reports:{' '}
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    {settings.autoEmailReportsEnabled
                      ? `On · ${settings.autoReportEmail || staff.email}`
                      : 'Off'}
                  </span>
                </span>
                {staff.role === 'admin' && onOpenSettings && (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    Configure Auto-Email
                  </button>
                )}
              </div>
            </div>
          );
        })()}

        {/* Top 5 High-Margin Products Widget (Current Batch Cost vs Selling Price) */}
        <div className="xl:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Top 5 High-Margin Products
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Ranked by profit per unit (current batch selling price minus batch cost)
              </p>
            </div>
            <TrendingUp className="w-4 h-4 text-emerald-600 shrink-0" />
          </div>

          {topHighMarginProducts.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400 flex-1 flex items-center justify-center">
              Stock active batches with cost and selling prices to view top high-margin products.
            </div>
          ) : (
            <div className="overflow-x-auto flex-1">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-2.5 px-5">Product &amp; Current Batch</th>
                    <th className="py-2.5 px-4 text-right">Batch Cost</th>
                    <th className="py-2.5 px-4 text-right">Selling Price</th>
                    <th className="py-2.5 px-5 text-right">Unit Margin</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {topHighMarginProducts.map((item, idx) => (
                    <tr
                      key={item.product.id}
                      onClick={() => onInspectProduct?.(item.product)}
                      className="hover:bg-blue-50/50 dark:hover:bg-blue-950/30 cursor-pointer transition-colors"
                    >
                      <td className="py-2.5 px-5">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {idx + 1}. {item.product.brandName}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
                          Batch {item.batchNumber} · {item.sellableStock} in stock
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-num text-slate-600 dark:text-slate-300">
                        {formatKES(item.costPrice)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-num text-slate-900 dark:text-slate-100 font-medium">
                        {formatKES(item.sellingPrice)}
                      </td>
                      <td className="py-2.5 px-5 text-right font-mono-num">
                        <span className="font-bold text-emerald-700 dark:text-emerald-400">
                          +{formatKES(item.unitMargin)}
                        </span>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {item.marginPct.toFixed(1)}% margin
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Graphical Charts Row 1: Recharts Weekly Profit vs Sales Volume Line Chart + Daily Profit/Expense Chart */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Weekly Profit vs Sales Volume Line Chart */}
        <div className="xl:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Weekly Profit vs. Sales Volume
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                8-week trend calculated from batch cost vs. retail selling price
              </p>
            </div>
            <TrendingUp className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0 mt-1" />
          </div>

          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={weeklyProfitVsVolumeData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#cbd5e1" opacity={0.35} />
                <XAxis
                  dataKey="weekLabel"
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  yAxisId="left"
                  tick={{ fontSize: 11, fill: '#1d4ed8' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`}
                />
                <YAxis
                  yAxisId="right"
                  orientation="right"
                  tick={{ fontSize: 11, fill: '#059669' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    border: '1px solid #1e293b',
                    borderRadius: '10px',
                    color: '#f8fafc',
                    fontSize: '12px',
                  }}
                  formatter={(value, name) => {
                    const label = String(name ?? '');
                    if (label === 'Sales Volume (Units)') return [`${Number(value ?? 0)} units`, label];
                    return [formatKES(Number(value ?? 0)), label];
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Line
                  yAxisId="left"
                  type="monotone"
                  dataKey="profit"
                  name="Weekly Profit (KES)"
                  stroke="#1d4ed8"
                  strokeWidth={2.5}
                  dot={{ r: 3.5, fill: '#1d4ed8' }}
                  activeDot={{ r: 5 }}
                />
                <Line
                  yAxisId="right"
                  type="monotone"
                  dataKey="salesVolume"
                  name="Sales Volume (Units)"
                  stroke="#059669"
                  strokeWidth={2.5}
                  dot={{ r: 3.5, fill: '#059669' }}
                  activeDot={{ r: 5 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Daily / Hourly Revenue, Expenses & Net Profit Chart */}
        <div className="xl:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                {period === 'today'
                  ? 'Today Hourly Revenue, Expenses & Net Profit'
                  : 'Daily Revenue, Expenses & Net Profit'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{filterLabel}</p>
            </div>
            <Wallet className="w-4 h-4 text-emerald-600 shrink-0 mt-1" />
          </div>

          <div className="h-72 w-full">
            {dailyFinancialSeries.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-500 dark:text-slate-400">
                No sales or expense entries in this filtered period.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={dailyFinancialSeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#cbd5e1" opacity={0.35} />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0f172a',
                      border: '1px solid #1e293b',
                      borderRadius: '10px',
                      color: '#f8fafc',
                      fontSize: '12px',
                    }}
                    formatter={(value, name) => [formatKES(Number(value ?? 0)), String(name ?? '')]}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Bar dataKey="revenue" name="Revenue (KES)" fill="#1d4ed8" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="expenses" name="Expenses (KES)" fill="#d97706" radius={[4, 4, 0, 0]} />
                  <Line
                    type="monotone"
                    dataKey="netProfit"
                    name="Net Profit (KES)"
                    stroke="#059669"
                    strokeWidth={2.5}
                    dot={{ r: 3, fill: '#059669' }}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </div>

      {/* Graphical Charts Row 2: Current Month Daily Revenue Trend Line Chart + Sales by Stock Category */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Current Month Daily Revenue Trend LineChart */}
        <div className="xl:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Daily Revenue Trend — {currentMonthLabel}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Day-by-day revenue performance for the current calendar month · Month Total:{' '}
                <span className="font-mono-num font-bold text-blue-700 dark:text-blue-400">
                  {formatKES(currentMonthTotalRevenue)}
                </span>
              </p>
            </div>
            <TrendingUp className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0 mt-1" />
          </div>

          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={currentMonthDailyRevenueData} margin={{ top: 8, right: 14, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#cbd5e1" opacity={0.35} />
                <XAxis
                  dataKey="dayLabel"
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                  interval={2}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    border: '1px solid #1e293b',
                    borderRadius: '10px',
                    color: '#f8fafc',
                    fontSize: '12px',
                  }}
                  labelFormatter={(day) => `Day ${String(day)} · ${currentMonthLabel}`}
                  formatter={(value, name) => [formatKES(Number(value ?? 0)), String(name ?? '')]}
                />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                {Number(settings.dailyRevenueGoal) > 0 && (
                  <ReferenceLine
                    y={Number(settings.dailyRevenueGoal)}
                    stroke="#0284c7"
                    strokeDasharray="4 4"
                    label={{
                      value: 'Daily Goal',
                      position: 'insideTopRight',
                      fill: '#0284c7',
                      fontSize: 10,
                    }}
                  />
                )}
                <Line
                  type="monotone"
                  dataKey="revenue"
                  name="Daily Revenue (KES)"
                  stroke="#1d4ed8"
                  strokeWidth={2.5}
                  dot={{ r: 2.5, fill: '#1d4ed8' }}
                  activeDot={{ r: 5 }}
                />
                <Line
                  type="monotone"
                  dataKey="grossProfit"
                  name="Daily Gross Profit (KES)"
                  stroke="#059669"
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Sales by Stock Category (Medicine, Medical Tools, Consumables, etc.) */}
        <div className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Sales by Stock Category
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Medicine, Medical Tools, First Aid &amp; Supplements
              </p>
            </div>
            <button
              type="button"
              onClick={exportCategorySalesCsv}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 rounded-lg hover:bg-blue-100 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3 h-3" />
              CSV
            </button>
          </div>

          <div className="h-44 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={categorySalesData} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#cbd5e1" opacity={0.3} />
                <XAxis
                  dataKey="category"
                  tick={{ fontSize: 10, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) => String(v).split(' ')[0]}
                />
                <YAxis
                  tick={{ fontSize: 10, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    border: '1px solid #1e293b',
                    borderRadius: '10px',
                    color: '#f8fafc',
                    fontSize: '12px',
                  }}
                  formatter={(value, name) => [formatKES(Number(value ?? 0)), String(name ?? '')]}
                />
                <Bar dataKey="revenue" name="Revenue (KES)" fill="#1d4ed8" radius={[5, 5, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            {categorySalesData.map((row) => (
              <div key={row.category} className="py-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">{row.category}</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
                    {row.units} units · {row.sharePct.toFixed(1)}% share
                  </div>
                </div>
                <div className="text-right font-mono-num shrink-0">
                  <div className="font-bold text-slate-900 dark:text-slate-100">{formatKES(row.revenue)}</div>
                  <div className="text-[11px] text-emerald-700 dark:text-emerald-400">
                    +{formatKES(row.profit)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Graphical Row 2: Settlement Mix Bar Chart + Operating Expenses Ledger */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Settlement Mix Chart */}
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Settlement Mix (KES)</h3>
            <span className="text-xs font-mono-num text-slate-500 dark:text-slate-400">
              VAT {formatKES(analytics.totalVat)}
            </span>
          </div>
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={settlementChartData} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#cbd5e1" opacity={0.3} />
                <XAxis dataKey="method" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    border: '1px solid #1e293b',
                    borderRadius: '10px',
                    color: '#f8fafc',
                    fontSize: '12px',
                  }}
                  formatter={(val) => [formatKES(Number(val ?? 0)), 'Collected']}
                />
                <Bar dataKey="amount" fill="#1d4ed8" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Operating Expenses Side */}
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden flex flex-col">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Expenses Side ({filteredExpenses.length})
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Total: <span className="font-mono-num font-bold text-amber-700 dark:text-amber-400">{formatKES(analytics.totalExpenses)}</span>
              </p>
            </div>
            <button
              type="button"
              disabled={isOffline}
              onClick={() => setExpenseModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Expense
            </button>
          </div>

          {filteredExpenses.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500 dark:text-slate-400 flex-1 flex flex-col items-center justify-center gap-2">
              <TrendingDown className="w-6 h-6 text-slate-300 dark:text-slate-600" />
              <span>No expenses logged for this filtered period.</span>
            </div>
          ) : (
            <div className="overflow-x-auto max-h-64 overflow-y-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-2.5 px-5">Expense</th>
                    <th className="py-2.5 px-4">Date &amp; Method</th>
                    <th className="py-2.5 px-4 text-right">Amount</th>
                    {staff.role === 'admin' && <th className="py-2.5 px-4 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {filteredExpenses.map((exp) => (
                    <tr key={exp.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-5 font-medium text-slate-900 dark:text-slate-100">
                        {exp.title}
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {EXPENSE_CATEGORIES.find((c) => c.value === exp.category)?.label || exp.category} · {exp.recordedByName}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300 font-mono-num">
                        {exp.dateStr} · {exp.paymentMethod.toUpperCase()}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-num font-bold text-amber-700 dark:text-amber-400">
                        {formatKES(exp.amount)}
                      </td>
                      {staff.role === 'admin' && (
                        <td className="py-2.5 px-4 text-right">
                          <button
                            type="button"
                            disabled={isOffline}
                            onClick={() => handleDeleteExpense(exp)}
                            className="p-1.5 text-slate-400 hover:text-red-600 disabled:opacity-40 cursor-pointer"
                            title="Delete expense"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Fast-Moving Stock & End-of-Day Closure History */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Fast-Moving Stock</h3>
            <span className="text-xs font-mono-num text-slate-500 dark:text-slate-400">
              {analytics.totalCatalogSkus} SKUs
            </span>
          </div>
          {analytics.fastMovers.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500 dark:text-slate-400">
              No active SKUs in catalog yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-2.5 px-5">Medicine / Product</th>
                    <th className="py-2.5 px-4 text-right">Sold</th>
                    <th className="py-2.5 px-4 text-right">Stock</th>
                    <th className="py-2.5 px-5 text-right">Revenue (KES)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {analytics.fastMovers.slice(0, 8).map((fm) => (
                    <tr
                      key={fm.product.id}
                      onClick={() => onInspectProduct?.(fm.product)}
                      className="hover:bg-blue-50/50 dark:hover:bg-blue-950/30 cursor-pointer transition-colors"
                    >
                      <td className="py-3 px-5 font-medium text-slate-900 dark:text-slate-100">
                        {fm.product.brandName}
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {fm.nextExpiry ? `Next Exp: ${fm.nextExpiry}` : 'No stock'}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono-num text-slate-700 dark:text-slate-300">
                        {fm.unitsSold}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono-num font-semibold ${
                          fm.sellableStock <= fm.product.reorderLevel ? 'text-amber-600' : 'text-emerald-600'
                        }`}
                      >
                        {fm.sellableStock}
                      </td>
                      <td className="py-3 px-5 text-right font-mono-num font-bold text-blue-700 dark:text-blue-400">
                        {formatKES(fm.revenueKes)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* End-of-Day Closures Audit Table */}
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">End-of-Day Closures</h3>
            <span className="text-xs font-mono-num text-slate-500 dark:text-slate-400">
              {dailyClosures.length} saved
            </span>
          </div>
          {dailyClosures.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500 dark:text-slate-400">
              No days closed yet. Click &ldquo;End the Day&rdquo; at closing time to snapshot and reset daily counters.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-72 overflow-y-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-2.5 px-4">Date &amp; Staff</th>
                    <th className="py-2.5 px-3 text-right">Revenue</th>
                    <th className="py-2.5 px-3 text-right">Expenses</th>
                    <th className="py-2.5 px-4 text-right">Net Profit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {dailyClosures.slice(0, 12).map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-4">
                        <div className="font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                          {c.closedDate}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {c.closedByName} · {c.salesCount} sales
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num text-blue-700 dark:text-blue-400">
                        {formatKES(c.revenue)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num text-amber-700 dark:text-amber-400">
                        {formatKES(c.expensesTotal)}
                      </td>
                      <td
                        className={`py-2.5 px-4 text-right font-mono-num font-bold ${
                          c.netProfit >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'
                        }`}
                      >
                        {formatKES(c.netProfit)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Add Operating Expense Modal */}
      {expenseModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleAddExpense}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-xl"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Log Operating Expense</h3>
              <button
                type="button"
                onClick={() => setExpenseModalOpen(false)}
                className="p-1.5 text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Expense Description *
                </label>
                <input
                  type="text"
                  required
                  value={expTitle}
                  onChange={(e) => setExpTitle(e.target.value)}
                  placeholder="e.g. Rider delivery fee / Electricity token"
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Category *</label>
                  <select
                    value={expCategory}
                    onChange={(e) => setExpCategory(e.target.value as ExpenseCategory)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    {EXPENSE_CATEGORIES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Amount (KES) *</label>
                  <input
                    type="number"
                    min={1}
                    step="0.01"
                    required
                    value={expAmount}
                    onChange={(e) => setExpAmount(e.target.value)}
                    placeholder="500"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Paid Via *</label>
                  <select
                    value={expMethod}
                    onChange={(e) => setExpMethod(e.target.value as 'cash' | 'mpesa' | 'bank')}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    <option value="cash">Cash Drawer</option>
                    <option value="mpesa">M-Pesa</option>
                    <option value="bank">Bank Transfer</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Date *</label>
                  <input
                    type="date"
                    required
                    value={expDate}
                    onChange={(e) => setExpDate(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-mono-num text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Notes</label>
                <input
                  type="text"
                  value={expNotes}
                  onChange={(e) => setExpNotes(e.target.value)}
                  placeholder="Receipt / reference info"
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setExpenseModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingExpense || isOffline}
                className="px-5 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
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
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-xl"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                End the Day &amp; Reset for Tomorrow
              </h3>
              <button
                type="button"
                onClick={() => setEodModalOpen(false)}
                className="p-1.5 text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-xs">
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                This saves today&apos;s financial summary into the End-of-Day Closures ledger and resets today&apos;s
                active counters to <span className="font-semibold text-slate-900 dark:text-slate-100">KSh 0.00</span>{' '}
                for tomorrow. All historical receipts remain searchable by date, week, or month.
              </p>

              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Daily Receipts</span>
                  <span className="font-mono-num font-bold text-slate-900 dark:text-slate-100">
                    {todayActiveMetrics.salesCount} ({todayActiveMetrics.units} units)
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Daily Revenue</span>
                  <span className="font-mono-num font-bold text-blue-700 dark:text-blue-400">
                    {formatKES(todayActiveMetrics.revenue)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Batch Cost (COGS)</span>
                  <span className="font-mono-num text-slate-700 dark:text-slate-300">
                    {formatKES(todayActiveMetrics.cogs)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Gross Profit</span>
                  <span className="font-mono-num font-semibold text-emerald-700 dark:text-emerald-400">
                    {formatKES(todayActiveMetrics.grossProfit)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Daily Expenses</span>
                  <span className="font-mono-num font-semibold text-amber-700 dark:text-amber-400">
                    -{formatKES(todayActiveMetrics.expensesTotal)}
                  </span>
                </div>
                <div className="flex justify-between pt-2 border-t border-slate-200 dark:border-slate-800 text-sm">
                  <span className="font-bold text-slate-900 dark:text-slate-100">Net Profit</span>
                  <span className="font-mono-num font-bold text-blue-800 dark:text-blue-400">
                    {formatKES(todayActiveMetrics.netProfit)}
                  </span>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Closing Handover Notes (Optional)
                </label>
                <input
                  type="text"
                  value={eodNotes}
                  onChange={(e) => setEodNotes(e.target.value)}
                  placeholder="Cash banked, pending deliveries, etc."
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setEodModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={closingDay || isOffline}
                className="inline-flex items-center gap-1.5 px-5 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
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
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-xl"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                Email Profit &amp; Loss Report
              </h3>
              <button
                type="button"
                onClick={() => setEmailModalOpen(false)}
                className="p-1.5 text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-xs">
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                Dispatches the <span className="font-semibold text-slate-900 dark:text-slate-100">{filterLabel}</span>{' '}
                summary (Revenue {formatKES(analytics.totalRevenue)}, Expenses {formatKES(analytics.totalExpenses)}, Net Profit{' '}
                {formatKES(analytics.netProfit)}) with an Excel-structured CSV attached.
              </p>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Recipient Email *
                </label>
                <input
                  type="email"
                  required
                  value={reportRecipient}
                  onChange={(e) => setReportRecipient(e.target.value)}
                  placeholder="manager@pharmacy.co.ke"
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>
            <div className="px-6 py-4 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setEmailModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={sendingEmail || isOffline}
                className="inline-flex items-center gap-1.5 px-5 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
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
