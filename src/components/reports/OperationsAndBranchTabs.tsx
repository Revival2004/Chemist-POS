import React from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Award,
  Building2,
  CreditCard,
  ShieldAlert,
  Truck,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ReportsSnapshot } from '../../lib/analyticsEngine';
import { formatKES, formatTimestamp } from '../../lib/clinical';

export const PurchasesAndSuppliersTab: React.FC<{ snapshot: ReportsSnapshot }> = ({ snapshot }) => {
  const { purchasesReport } = snapshot;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400">POs in Period</div>
          <div className="font-mono-num text-xl font-extrabold text-[#102A43] dark:text-white mt-1">
            {purchasesReport.ordersInPeriod.length}{' '}
            <span className="text-xs font-medium text-[#64748B]">
              ({purchasesReport.partialDeliveriesCount} partial)
            </span>
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400">Total Ordered Value</div>
          <div className="font-mono-num text-xl font-extrabold text-[#1565C0] dark:text-blue-400 mt-1">
            {formatKES(purchasesReport.totalPoSpend)}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400">Supplier Payments</div>
          <div className="font-mono-num text-xl font-extrabold text-[#16A36A] dark:text-emerald-400 mt-1">
            {formatKES(purchasesReport.totalPaidInPeriod)}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400">Open Payables Balance</div>
          <div className="font-mono-num text-xl font-extrabold text-[#E5484D] mt-1">
            {formatKES(purchasesReport.outstandingBalanceAllOpenPos)}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Supplier Spend & Balances */}
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center gap-2">
            <Truck className="w-4 h-4 text-[#1565C0]" />
            <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
              Supplier Spend &amp; Account Balances
            </h3>
          </div>
          {purchasesReport.bySupplier.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#64748B] dark:text-slate-400">
              No supplier purchase orders recorded.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                    <th className="py-2.5 px-4">Supplier</th>
                    <th className="py-2.5 px-3 text-right">POs</th>
                    <th className="py-2.5 px-4 text-right">Ordered</th>
                    <th className="py-2.5 px-4 text-right">Paid</th>
                    <th className="py-2.5 px-4 text-right">Outstanding</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                  {purchasesReport.bySupplier.map((sup) => (
                    <tr key={sup.supplierId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-4 font-semibold text-[#102A43] dark:text-slate-100">
                        {sup.supplierName}
                        <div className="text-[11px] font-normal text-[#64748B] dark:text-slate-400">
                          Lead time: {sup.leadTimeDays}d
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num">{sup.ordersCount}</td>
                      <td className="py-2.5 px-4 text-right font-mono-num">{formatKES(sup.totalOrdered)}</td>
                      <td className="py-2.5 px-4 text-right font-mono-num text-[#16A36A] dark:text-emerald-400">
                        {formatKES(sup.paidTotal)}
                      </td>
                      <td
                        className={`py-2.5 px-4 text-right font-mono-num font-bold ${
                          sup.outstandingBalance > 0 ? 'text-[#E5484D]' : 'text-[#64748B]'
                        }`}
                      >
                        {formatKES(sup.outstandingBalance)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Supplier Payments Ledger */}
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800">
            <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
              Supplier Payments Ledger ({purchasesReport.paymentsInPeriod.length})
            </h3>
          </div>
          {purchasesReport.paymentsInPeriod.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#64748B] dark:text-slate-400">
              No supplier disbursements recorded in this date window.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                    <th className="py-2.5 px-4">Supplier &amp; PO</th>
                    <th className="py-2.5 px-3">Date &amp; Method</th>
                    <th className="py-2.5 px-4 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                  {purchasesReport.paymentsInPeriod.map((sp) => (
                    <tr key={sp.id}>
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-[#102A43] dark:text-slate-100">{sp.supplierName}</div>
                        <div className="text-[11px] font-mono-num text-[#64748B] dark:text-slate-400">
                          {sp.poNumber} {sp.reference ? `· ${sp.reference}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono-num text-[#64748B] dark:text-slate-300">
                        {sp.dateStr} · {sp.paymentMethod.replace('_', ' ').toUpperCase()}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-num font-bold text-[#16A36A] dark:text-emerald-400">
                        {formatKES(sp.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export const CustomersReportTab: React.FC<{ snapshot: ReportsSnapshot }> = ({ snapshot }) => {
  const { customerReport } = snapshot;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400">Total Customers</div>
          <div className="font-mono-num text-xl font-extrabold text-[#102A43] dark:text-white mt-1">
            {customerReport.totalCustomers}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400">New in Period</div>
          <div className="font-mono-num text-xl font-extrabold text-[#1565C0] dark:text-blue-400 mt-1">
            {customerReport.newCustomersInPeriod}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400">Returning Buyers</div>
          <div className="font-mono-num text-xl font-extrabold text-[#16A36A] dark:text-emerald-400 mt-1">
            {customerReport.returningCustomersInPeriod}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400">Avg Customer Basket</div>
          <div className="font-mono-num text-xl font-extrabold text-[#102A43] dark:text-white mt-1">
            {formatKES(customerReport.avgCustomerTransactionValue)}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 shadow-xs">
          <div className="text-xs font-semibold text-[#64748B] dark:text-slate-400">Loyalty Points Active</div>
          <div className="font-mono-num text-xl font-extrabold text-[#B45309] dark:text-amber-400 mt-1">
            {customerReport.totalLoyaltyPointsOutstanding.toLocaleString('en-KE')} pts
          </div>
        </div>
      </div>

      <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
        <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-[#1565C0]" />
            <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
              Top Customers &amp; Loyalty Tiers
            </h3>
          </div>
          <span className="text-[11px] text-[#64748B] dark:text-slate-400">
            Spend &amp; loyalty balances
          </span>
        </div>

        {customerReport.topCustomers.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#64748B] dark:text-slate-400">
            No customer-linked transactions recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                  <th className="py-2.5 px-4">Customer</th>
                  <th className="py-2.5 px-3">Loyalty Tier</th>
                  <th className="py-2.5 px-3 text-right">Points</th>
                  <th className="py-2.5 px-3 text-right">Period Orders</th>
                  <th className="py-2.5 px-4 text-right">Period Spend</th>
                  <th className="py-2.5 px-4 text-right">Lifetime Spend</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                {customerReport.topCustomers.map((row) => (
                  <tr key={row.patient.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-[#102A43] dark:text-slate-100">{row.patient.fullName}</div>
                      <div className="text-[11px] font-mono-num text-[#64748B] dark:text-slate-400">
                        {row.patient.phone}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-[#1565C0] dark:text-blue-300 font-semibold text-[11px]">
                        <Award className="w-3 h-3" />
                        {row.patient.loyaltyTier || 'Bronze'}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-[#B45309] dark:text-amber-400">
                      {(row.patient.loyaltyPoints || 0).toLocaleString('en-KE')}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num">{row.transactionsCount}</td>
                    <td className="py-2.5 px-4 text-right font-mono-num font-bold text-[#1565C0] dark:text-blue-400">
                      {formatKES(row.periodSpend)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono-num font-semibold text-[#102A43] dark:text-slate-200">
                      {formatKES(row.lifetimeCalculatedSpend)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export const StaffAndShiftsReportTab: React.FC<{ snapshot: ReportsSnapshot }> = ({ snapshot }) => {
  const { staffReport } = snapshot;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-3">
          <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">Sales Revenue by Attendant</h3>
          {staffReport.staffRows.length === 0 ? (
            <div className="h-64 flex items-center justify-center rounded-xl bg-[#F4F7FB] dark:bg-slate-950 text-xs text-[#64748B]">
              No staff sales in selected range.
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={staffReport.staffRows} layout="vertical" margin={{ left: 10, right: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" opacity={0.6} />
                  <XAxis
                    type="number"
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`}
                  />
                  <YAxis dataKey="name" type="category" width={95} tick={{ fontSize: 11, fill: '#64748B' }} />
                  <Tooltip
                    formatter={(value) => [formatKES(Number(value ?? 0)), 'Revenue']}
                    contentStyle={{ borderRadius: '12px', borderColor: '#E5EAF0', fontSize: '12px' }}
                  />
                  <Bar dataKey="revenue" fill="var(--brand-primary)" radius={[0, 6, 6, 0]} maxBarSize={26} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800">
            <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
              Attendant Productivity &amp; Discount Audit
            </h3>
          </div>
          {staffReport.staffRows.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#64748B]">No attendant activity recorded.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                    <th className="py-2.5 px-4">Attendant</th>
                    <th className="py-2.5 px-3 text-right">Txns</th>
                    <th className="py-2.5 px-3 text-right">Units</th>
                    <th className="py-2.5 px-4 text-right">Discounts</th>
                    <th className="py-2.5 px-4 text-right">Avg Basket</th>
                    <th className="py-2.5 px-4 text-right">Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                  {staffReport.staffRows.map((r) => (
                    <tr key={r.uid}>
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-[#102A43] dark:text-slate-100">{r.name}</div>
                        <div className="text-[11px] capitalize text-[#64748B] dark:text-slate-400">{r.role}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num">{r.transactionsCount}</td>
                      <td className="py-2.5 px-3 text-right font-mono-num">{r.unitsSold}</td>
                      <td className="py-2.5 px-4 text-right font-mono-num text-[#B45309] dark:text-amber-400">
                        {formatKES(r.discountsGiven)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-num">{formatKES(r.avgTransactionValue)}</td>
                      <td className="py-2.5 px-4 text-right font-mono-num font-bold text-[#1565C0] dark:text-blue-400">
                        {formatKES(r.revenue)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Shift Reconciliation & Cash Discrepancies */}
      <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
        <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
              Shift Cash-Up &amp; Discrepancy Audit ({staffReport.shiftRows.length})
            </h3>
            <p className="text-[11px] text-[#64748B] dark:text-slate-400">
              {staffReport.discrepancyShiftsCount} shift(s) with variance ≥ KSh 1.00 (Total abs variance:{' '}
              {formatKES(staffReport.totalVarianceAbs)})
            </p>
          </div>
        </div>
        {staffReport.shiftRows.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#64748B]">No shift records in this period.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                  <th className="py-2.5 px-4">Staff &amp; Branch</th>
                  <th className="py-2.5 px-3">Opened</th>
                  <th className="py-2.5 px-3 text-right">Opening Float</th>
                  <th className="py-2.5 px-3 text-right">Expected Cash</th>
                  <th className="py-2.5 px-3 text-right">Counted Cash</th>
                  <th className="py-2.5 px-4 text-right">Variance</th>
                  <th className="py-2.5 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                {staffReport.shiftRows.map((row) => (
                  <tr key={row.shift.id}>
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-[#102A43] dark:text-slate-100">{row.shift.staffName}</div>
                      <div className="text-[11px] text-[#64748B] dark:text-slate-400">
                        {row.shift.branchName || 'Main Branch'} · {row.durationMinutes} min
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-[#64748B] dark:text-slate-300">
                      {formatTimestamp(row.shift.openedAt)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num">{formatKES(row.shift.openingFloat)}</td>
                    <td className="py-2.5 px-3 text-right font-mono-num">{formatKES(row.shift.expectedCash)}</td>
                    <td className="py-2.5 px-3 text-right font-mono-num">
                      {typeof row.shift.countedCash === 'number'
                        ? formatKES(row.shift.countedCash)
                        : '—'}
                    </td>
                    <td
                      className={`py-2.5 px-4 text-right font-mono-num font-bold ${
                        row.hasDiscrepancy ? 'text-[#E5484D]' : 'text-[#16A36A] dark:text-emerald-400'
                      }`}
                    >
                      {typeof row.shift.variance === 'number' ? formatKES(row.shift.variance) : '—'}
                    </td>
                    <td className="py-2.5 px-4 uppercase text-[10px] font-bold">
                      {row.shift.status}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export const PaymentReconciliationTab: React.FC<{ snapshot: ReportsSnapshot }> = ({ snapshot }) => {
  const { paymentBreakdown, mpesaReconciliation, financial } = snapshot;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {paymentBreakdown.map((pm) => (
          <div
            key={pm.method}
            className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-4 shadow-xs"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-[#64748B] dark:text-slate-400">
              <span>{pm.label} Collected</span>
              <CreditCard className="w-3.5 h-3.5 text-[#1565C0]" />
            </div>
            <div className="font-mono-num text-xl font-extrabold text-[#102A43] dark:text-white mt-1">
              {formatKES(pm.collectedAmount)}
            </div>
            <div className="text-[11px] text-[#64748B] dark:text-slate-400 mt-1">
              {pm.transactionCount} txns · {pm.sharePct}% share
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-3">
          <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-[#16A36A]" />
            M-Pesa STK Push Reconciliation
          </h3>
          <div className="space-y-2.5 text-xs">
            <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex justify-between">
              <span className="font-semibold text-emerald-900 dark:text-emerald-300">
                Confirmed STK ({mpesaReconciliation.completedCount})
              </span>
              <span className="font-mono-num font-bold text-[#16A36A] dark:text-emerald-400">
                {formatKES(mpesaReconciliation.completedAmount)}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 flex justify-between">
              <span className="font-semibold text-amber-900 dark:text-amber-300">
                Pending Unconfirmed ({mpesaReconciliation.pendingCount})
              </span>
              <span className="font-mono-num font-bold text-[#B45309] dark:text-amber-400">
                {formatKES(mpesaReconciliation.pendingAmount)}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-red-50/70 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex justify-between">
              <span className="font-semibold text-red-900 dark:text-red-300">
                Failed / Cancelled ({mpesaReconciliation.failedCount})
              </span>
              <span className="font-mono-num font-bold text-[#E5484D]">
                {formatKES(mpesaReconciliation.failedAmount)}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-[#F4F7FB] dark:bg-slate-950 border border-[#E5EAF0] dark:border-slate-800 flex justify-between">
              <span className="font-semibold text-[#102A43] dark:text-slate-200">
                Refunded Receipts Excluded ({financial.refundedCount})
              </span>
              <span className="font-mono-num font-bold text-[#64748B]">
                {formatKES(financial.refundedTotal)}
              </span>
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#F5A623]" />
            <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
              Pending &amp; Failed M-Pesa Requests (Excluded from Revenue)
            </h3>
          </div>
          {mpesaReconciliation.recentPendingOrFailed.length === 0 ? (
            <div className="p-10 text-center text-xs text-[#64748B] dark:text-slate-400">
              No pending or failed M-Pesa STK transactions in this window.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-72 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                    <th className="py-2.5 px-4">Phone &amp; Ref</th>
                    <th className="py-2.5 px-4">Timestamp</th>
                    <th className="py-2.5 px-3 text-right">Amount</th>
                    <th className="py-2.5 px-4">Status / Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                  {mpesaReconciliation.recentPendingOrFailed.map((tx) => (
                    <tr key={tx.id}>
                      <td className="py-2.5 px-4 font-mono-num">
                        <div className="font-semibold text-[#102A43] dark:text-slate-100">{tx.phone}</div>
                        <div className="text-[11px] text-[#64748B]">{tx.accountReference}</div>
                      </td>
                      <td className="py-2.5 px-4 text-[#64748B] dark:text-slate-400">
                        {formatTimestamp(tx.createdAt)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num font-bold text-[#102A43] dark:text-slate-200">
                        {formatKES(tx.amount)}
                      </td>
                      <td className="py-2.5 px-4">
                        <span
                          className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded ${
                            tx.status === 'pending'
                              ? 'bg-amber-50 dark:bg-amber-950/60 text-[#B45309]'
                              : 'bg-red-50 dark:bg-red-950/60 text-[#E5484D]'
                          }`}
                        >
                          {tx.status}
                        </span>
                        <div className="text-[11px] font-mono-num text-[#64748B] mt-0.5 truncate max-w-[200px]">
                          {tx.mpesaReceiptNumber || tx.checkoutRequestId}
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
    </div>
  );
};

export const MultiBranchReportTab: React.FC<{ snapshot: ReportsSnapshot }> = ({ snapshot }) => {
  const { branchReport } = snapshot;

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100 flex items-center gap-2">
              <Building2 className="w-4 h-4 text-[#1565C0]" />
              Cross-Branch Revenue &amp; Profit Comparison
            </h3>
            <p className="text-[11px] text-[#64748B] dark:text-slate-400">
              Comparing all active branches for {snapshot.period.label}
            </p>
          </div>
        </div>

        {branchReport.rows.length === 0 ? (
          <div className="h-56 flex items-center justify-center rounded-xl bg-[#F4F7FB] dark:bg-slate-950 text-xs text-[#64748B]">
            No branch data recorded yet.
          </div>
        ) : (
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={branchReport.rows} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" opacity={0.6} />
                <XAxis dataKey="branchName" tick={{ fontSize: 11, fill: '#64748B' }} />
                <YAxis
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`}
                />
                <Tooltip
                  formatter={(value, name) => [
                    formatKES(Number(value ?? 0)),
                    name === 'revenue' ? 'Revenue' : name === 'grossProfit' ? 'Gross Profit' : 'Net Profit',
                  ]}
                  contentStyle={{ borderRadius: '12px', borderColor: '#E5EAF0', fontSize: '12px' }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Bar dataKey="revenue" name="Revenue" fill="var(--brand-primary)" radius={[6, 6, 0, 0]} maxBarSize={40} />
                <Bar dataKey="grossProfit" name="Gross Profit" fill="#16A36A" radius={[6, 6, 0, 0]} maxBarSize={40} />
                <Bar dataKey="netProfit" name="Net Profit" fill="var(--brand-accent)" radius={[6, 6, 0, 0]} maxBarSize={40} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Consolidated Branch Financial & Stock Ranking Table */}
      <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
        <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800">
          <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
            Branch Financial &amp; Stock Holding Summary ({branchReport.rows.length})
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                <th className="py-2.5 px-4">Branch</th>
                <th className="py-2.5 px-3 text-right">Txns</th>
                <th className="py-2.5 px-4 text-right">Revenue</th>
                <th className="py-2.5 px-4 text-right">Gross Profit</th>
                <th className="py-2.5 px-4 text-right">Expenses</th>
                <th className="py-2.5 px-4 text-right">Net Profit</th>
                <th className="py-2.5 px-3 text-right">Margin</th>
                <th className="py-2.5 px-4 text-right">Live Stock (Cost)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
              {branchReport.rows.map((br) => (
                <tr key={br.branchId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="py-2.5 px-4">
                    <div className="font-semibold text-[#102A43] dark:text-slate-100">{br.branchName}</div>
                    <div className="text-[11px] font-mono-num text-[#64748B]">
                      {br.branchCode} · {br.sellableUnits.toLocaleString('en-KE')} units on shelf
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono-num">{br.transactionsCount}</td>
                  <td className="py-2.5 px-4 text-right font-mono-num font-bold text-[#1565C0] dark:text-blue-400">
                    {formatKES(br.revenue)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono-num text-[#16A36A] dark:text-emerald-400">
                    {formatKES(br.grossProfit)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono-num text-[#B45309] dark:text-amber-400">
                    {formatKES(br.expenses)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono-num font-bold text-[#102A43] dark:text-white">
                    {formatKES(br.netProfit)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono-num">{br.marginPct.toFixed(1)}%</td>
                  <td className="py-2.5 px-4 text-right font-mono-num">{formatKES(br.inventoryCostValue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Inter-Branch Transfers */}
      <div className="bg-white dark:bg-slate-900 border border-[#E5EAF0] dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
        <div className="px-5 py-4 border-b border-[#E5EAF0] dark:border-slate-800 flex items-center gap-2">
          <ArrowLeftRight className="w-4 h-4 text-[#1565C0]" />
          <h3 className="text-sm font-bold text-[#102A43] dark:text-slate-100">
            Inter-Branch Stock Transfers in Period ({branchReport.transfersInPeriod.length})
          </h3>
        </div>
        {branchReport.transfersInPeriod.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#64748B]">
            No inter-branch stock transfers recorded during this window.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#E5EAF0] dark:border-slate-800 bg-[#F4F7FB] dark:bg-slate-950 text-[11px] font-bold text-[#64748B] dark:text-slate-400">
                  <th className="py-2.5 px-4">Date &amp; Ref</th>
                  <th className="py-2.5 px-4">Product &amp; Batch</th>
                  <th className="py-2.5 px-4">Route</th>
                  <th className="py-2.5 px-3 text-right">Qty</th>
                  <th className="py-2.5 px-4">Authorized By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAF0] dark:divide-slate-800">
                {branchReport.transfersInPeriod.map((tr) => (
                  <tr key={tr.id}>
                    <td className="py-2.5 px-4 font-mono-num text-[#64748B]">
                      <div className="font-bold text-[#102A43] dark:text-slate-100">{tr.id}</div>
                      <div className="text-[11px]">{formatTimestamp(tr.createdAt)}</div>
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-[#102A43] dark:text-slate-100">{tr.productName}</div>
                      <div className="text-[11px] font-mono-num text-[#64748B]">Batch {tr.batchNumber}</div>
                    </td>
                    <td className="py-2.5 px-4 text-[#102A43] dark:text-slate-200">
                      {tr.fromBranchName} → <strong>{tr.toBranchName}</strong>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num font-bold text-[#1565C0]">
                      {tr.qtyTransferred}
                    </td>
                    <td className="py-2.5 px-4 text-[#64748B] dark:text-slate-300">{tr.performedByName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
