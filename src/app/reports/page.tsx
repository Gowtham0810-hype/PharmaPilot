'use client';

import React, { useEffect, useState, useCallback } from 'react';
import Papa from 'papaparse';
import { useAppContext } from '@/components/AppShell';
import { formatIstDateTime } from '@/lib/pharmacy-math';
import { ShieldAlert, Download, RefreshCw, CheckCircle2, AlertTriangle, Search, X } from 'lucide-react';

interface ReportsResponse {
  mode?: 'RETAIL' | 'WAREHOUSE';
  date: string;
  dayEnd: {
    billCount: number;
    firstBillNumber?: string | null;
    lastBillNumber?: string | null;
    firstBillAt?: string | null;
    lastBillAt?: string | null;
    totalSales: number;
    methodTotals: { CASH: number; UPI: number };
    staffBreakdown: Array<{
      userName: string;
      storeCode: string;
      billCount: number;
      cash: number;
      upi: number;
      total: number;
    }>;
  } | null;
  gstAndMargin: {
    salesTotal30d?: number;
    outputTaxable?: number;
    outputGst?: number;
    purchasesTotal30d: number;
    inputBase: number;
    inputGst: number;
    netGstLiability?: number;
    grossMargin30d?: number;
    marginPercent30d?: number;
    gstSlabs?: Array<{ gstPercent: number; taxable: number; gstAmount: number; total: number }>;
  };
  payableAging: Array<{
    purchaseId: string;
    grnNumber: string;
    supplierBillNo: string;
    supplierName: string;
    storeCode: string;
    dueDate: string;
    netPayable: number;
    paidAmount: number;
    dueAmount: number;
    daysOverdue: number;
    paymentStatus: string;
  }>;
  stockRegister: Array<{
    storeCode: string;
    sku: string;
    productName: string;
    batchNumber: string;
    expiryDate: string;
    supplierName: string;
    qtyAvailable: number;
    costValue: number;
    mrpValue: number;
    status: string;
  }>;
}

interface ReconciliationResponse {
  healthy: boolean;
  checkedInventoryBatches: number;
  discrepancyCount: number;
  discrepancies: Array<{
    inventoryId: string;
    storeCode: string;
    batchNumber: string;
    productName: string;
    onHandQty: number;
    ledgerSumQty: number;
    drift: number;
  }>;
  checkedPurchases?: number;
  payableDiscrepancyCount?: number;
  payableDiscrepancies?: Array<{
    purchaseId: string;
    storeCode: string;
    grnNumber: string;
    supplierName: string;
    storedPaidAmount: number;
    derivedPaymentsSum: number;
    drift: number;
  }>;
  inTransitCount: number;
  inTransitTransfers: Array<{
    transferNumber: string;
    fromStoreCode: string;
    toStoreCode: string;
    dispatchedUnits: number;
    receivedUnits: number;
    remainingInTransitUnits: number;
    dispatchedAt: string | null;
  }>;
  checkedAt: string;
}

export default function ReportsAndAuditPage() {
  const { activeStoreId, activeStore, stores, user, notify } = useAppContext();
  const [tab, setTab] = useState<'dayend' | 'gst' | 'aging' | 'stock' | 'ledger'>('dayend');
  const [date, setDate] = useState(() =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
  );
  const [searchText, setSearchText] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [report, setReport] = useState<ReportsResponse | null>(null);
  const [recon, setRecon] = useState<ReconciliationResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const isCashier = user?.role === 'CASHIER';
  const assignedStore = stores.find((s) => s.id === user?.storeId);
  const isWarehouseScope =
    report?.mode === 'WAREHOUSE' ||
    activeStore?.type === 'WAREHOUSE' ||
    (user?.role !== 'CENTRAL_ADMIN' && assignedStore?.type === 'WAREHOUSE');

  useEffect(() => {
    if (isWarehouseScope && tab === 'dayend') {
      setTab('gst');
    }
  }, [isWarehouseScope, tab]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(searchText.trim()), 250);
    return () => clearTimeout(t);
  }, [searchText]);

  const loadReports = useCallback(async () => {
    if (isCashier) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({ date });
      if (activeStoreId && activeStoreId !== 'ALL') qs.set('storeId', activeStoreId);
      if (debouncedQ) qs.set('q', debouncedQ);

      const reconQs =
        activeStoreId && activeStoreId !== 'ALL' ? `?storeId=${activeStoreId}` : '';

      const [repRes, reconRes] = await Promise.all([
        fetch(`/api/reports?${qs.toString()}`, { cache: 'no-store' }),
        fetch(`/api/reconciliation/ledger${reconQs}`, { cache: 'no-store' }),
      ]);
      if (repRes.ok) {
        setReport(await repRes.json());
      }
      if (reconRes.ok) {
        setRecon(await reconRes.json());
      }
    } finally {
      setLoading(false);
    }
  }, [activeStoreId, date, debouncedQ, isCashier]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  const exportCsv = (filename: string, rows: object[]) => {
    if (rows.length === 0) {
      notify({
        type: 'error',
        title: 'NOTHING TO EXPORT',
        message: 'No rows available in the current view.',
      });
      return;
    }
    const csv = Papa.unparse(rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    notify({ type: 'success', title: `EXPORTED ${filename}` });
  };

  if (isCashier) {
    return (
      <div className="bg-white border border-red-200 p-12 text-center space-y-3">
        <ShieldAlert className="w-8 h-8 text-red-700 mx-auto" />
        <h1 className="text-2xl font-normal uppercase tracking-tight text-red-700">
          403 • ACCESS RESTRICTED
        </h1>
        <p className="font-mono text-xs text-[#6b7280] max-w-md mx-auto">
          Financial, GST, Margin, Aging, and Ledger Integrity reports are restricted to Store
          Managers and Central Admin.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between pb-6 border-b border-black/[0.08] gap-4">
        <div>
          <div className="label-xs text-[#6b7280] mb-2">
            08 • FINANCIAL COMPLIANCE & LEDGER SELF-CHECK
          </div>
          <h1 className="text-3xl md:text-4xl font-normal tracking-tight uppercase leading-none">
            REPORTS & AUDIT
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            ...(!isWarehouseScope ? [{ id: 'dayend', label: 'DAY-END SHIFT' }] : []),
            { id: 'gst', label: isWarehouseScope ? 'INPUT GST SUMMARY' : 'GST & MARGIN' },
            { id: 'aging', label: 'PAYABLE AGING' },
            { id: 'stock', label: 'STOCK VALUATION' },
            { id: 'ledger', label: 'LEDGER INTEGRITY' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as typeof tab)}
              className={`px-3 py-2 label-xs border transition-colors ${
                tab === t.id
                  ? 'bg-[#0b2447] text-white border-[#0b2447]'
                  : 'bg-white text-[#141414] border-black/[0.08] hover:border-black/25'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {loading || !report ? (
        <div className="bg-white border border-black/[0.08] p-16 text-center font-mono text-xs uppercase text-[#6b7280]">
          COMPILING STORE FINANCIALS & LEDGER AUDIT...
        </div>
      ) : tab === 'dayend' && report.dayEnd ? (
        <div className="space-y-6">
          <div className="bg-white border border-black/[0.08] p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <label className="label-xs text-[#6b7280]">SETTLEMENT DATE (IST)</label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="px-3 py-1.5 border border-black/15 bg-[#f7fafd] font-mono text-xs outline-none focus:border-[#1d80f2]"
              />
              <span className="font-mono text-[11px] px-2.5 py-1 bg-[#f7fafd] border border-black/[0.08] text-[#0b2447]">
                {report.date} IST
              </span>
            </div>
            <button
              type="button"
              onClick={() =>
                exportCsv(
                  `day-end-${report.date}.csv`,
                  report.dayEnd!.staffBreakdown.map((r) => ({ date: report.date, ...r }))
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-black/15 bg-white hover:border-[#1d80f2] label-xs text-[11px]"
            >
              <Download className="w-3.5 h-3.5" /> EXPORT SHIFT CSV
            </button>
          </div>

          <div className="bg-[#f7fafd] border border-black/[0.08] px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
            <div>
              <span className="text-[#6b7280]">BILL RANGE: </span>
              <b>
                {report.dayEnd.billCount > 0 && report.dayEnd.firstBillNumber
                  ? report.dayEnd.firstBillNumber === report.dayEnd.lastBillNumber
                    ? report.dayEnd.firstBillNumber
                    : `${report.dayEnd.firstBillNumber} → ${report.dayEnd.lastBillNumber}`
                  : 'NONE'}
              </b>
            </div>
            <div>
              <span className="text-[#6b7280]">FIRST / LAST BILL: </span>
              <b>
                {report.dayEnd.firstBillAt && report.dayEnd.lastBillAt
                  ? `${formatIstDateTime(report.dayEnd.firstBillAt)} — ${formatIstDateTime(
                      report.dayEnd.lastBillAt
                    )}`
                  : 'NO BILLS'}
              </b>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-[#0b2447] text-white p-5 border border-[#0b2447]">
              <div className="label-xs text-white/70 mb-1">
                TOTAL COLLECTION ({report.dayEnd.billCount} BILLS)
              </div>
              <div className="font-mono text-2xl tabular-nums">
                ₹{report.dayEnd.totalSales.toFixed(2)}
              </div>
            </div>
            {(['CASH', 'UPI'] as const).map((m) => (
              <div key={m} className="bg-white border border-black/[0.08] p-5">
                <div className="label-xs text-[#6b7280] mb-1">{m}</div>
                <div className="font-mono text-2xl text-[#141414] tabular-nums">
                  ₹{report.dayEnd!.methodTotals[m].toFixed(2)}
                </div>
              </div>
            ))}
          </div>

          <div className="bg-white border border-black/[0.08] overflow-x-auto">
            <div className="px-5 py-3.5 border-b border-black/[0.08] bg-[#f7fafd] label-xs text-[#6b7280]">
              CASHIER & USER-WISE COLLECTION BREAKDOWN
            </div>
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-left">STAFF</th>
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-left">STORE</th>
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-right">BILLS</th>
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-right">CASH</th>
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-right">UPI</th>
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-right">TOTAL</th>
                </tr>
              </thead>
              <tbody>
                {report.dayEnd.staffBreakdown.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="p-10 text-center font-mono text-xs uppercase text-[#6b7280]"
                    >
                      NO BILLS RECORDED ON {date}
                    </td>
                  </tr>
                ) : (
                  report.dayEnd.staffBreakdown.map((s, idx) => (
                    <tr key={idx} className="border-b border-black/[0.05] hover:bg-[#f7fafd]">
                      <td className="px-4 py-3 font-bold uppercase">{s.userName}</td>
                      <td className="px-4 py-3 font-mono text-[#0b2447]">{s.storeCode}</td>
                      <td className="px-4 py-3 text-right font-mono">{s.billCount}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        ₹{s.cash.toFixed(2)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        ₹{s.upi.toFixed(2)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                        ₹{s.total.toFixed(2)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : tab === 'gst' ? (
        isWarehouseScope ? (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-white border border-black/[0.08] p-5">
                <div className="label-xs text-[#6b7280] mb-1">30D INWARD PURCHASES (GRN)</div>
                <div className="font-mono text-2xl text-[#0b2447] tabular-nums">
                  ₹{report.gstAndMargin.purchasesTotal30d.toFixed(2)}
                </div>
                <div className="font-mono text-[11px] text-[#6b7280] mt-1">
                  WAREHOUSE SUPPLIER RECEIPTS
                </div>
              </div>
              <div className="bg-white border border-black/[0.08] p-5">
                <div className="label-xs text-[#6b7280] mb-1">30D TAXABLE BASE (GRN)</div>
                <div className="font-mono text-2xl tabular-nums">
                  ₹{report.gstAndMargin.inputBase.toFixed(2)}
                </div>
              </div>
              <div className="bg-white border border-black/[0.08] p-5">
                <div className="label-xs text-[#6b7280] mb-1">30D INPUT GST CREDIT (GRN)</div>
                <div className="font-mono text-2xl text-emerald-800 tabular-nums">
                  ₹{report.gstAndMargin.inputGst.toFixed(2)}
                </div>
              </div>
            </div>
          </div>
        ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="bg-white border border-black/[0.08] p-5">
              <div className="label-xs text-[#6b7280] mb-1">30D OUTPUT GST (SALES)</div>
              <div className="font-mono text-2xl tabular-nums">
                ₹{(report.gstAndMargin.outputGst ?? 0).toFixed(2)}
              </div>
              <div className="font-mono text-[11px] text-[#6b7280] mt-1">
                TAXABLE: ₹{(report.gstAndMargin.outputTaxable ?? 0).toFixed(2)}
              </div>
            </div>
            <div className="bg-white border border-black/[0.08] p-5">
              <div className="label-xs text-[#6b7280] mb-1">30D INPUT GST CREDIT (GRN)</div>
              <div className="font-mono text-2xl tabular-nums">
                ₹{report.gstAndMargin.inputGst.toFixed(2)}
              </div>
              <div className="font-mono text-[11px] text-[#6b7280] mt-1">
                BASE: ₹{report.gstAndMargin.inputBase.toFixed(2)}
              </div>
            </div>
            <div className="bg-white border border-black/[0.08] p-5">
              <div className="label-xs text-[#6b7280] mb-1">NET GST LIABILITY</div>
              <div className="font-mono text-2xl text-[#0b2447] tabular-nums">
                ₹{(report.gstAndMargin.netGstLiability ?? 0).toFixed(2)}
              </div>
            </div>
            <div className="bg-white border border-black/[0.08] p-5">
              <div className="label-xs text-[#6b7280] mb-1">30D REALIZED GROSS MARGIN</div>
              <div className="font-mono text-2xl text-emerald-800 tabular-nums">
                ₹{(report.gstAndMargin.grossMargin30d ?? 0).toFixed(2)}
              </div>
              <div className="font-mono text-[11px] text-emerald-800 mt-1">
                {(report.gstAndMargin.marginPercent30d ?? 0).toFixed(2)}% ON SALES
              </div>
            </div>
          </div>

          <div className="bg-white border border-black/[0.08] overflow-x-auto">
            <div className="px-5 py-3.5 border-b border-black/[0.08] bg-[#f7fafd] flex justify-between items-center">
              <span className="label-xs text-[#6b7280]">30-DAY GST SLAB SUMMARY (SALES)</span>
              <button
                type="button"
                onClick={() => exportCsv('gst-slab-summary.csv', report.gstAndMargin.gstSlabs || [])}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-black/15 bg-white hover:border-[#1d80f2] label-xs text-[10px]"
              >
                <Download className="w-3 h-3" /> EXPORT CSV
              </button>
            </div>
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-left">GST SLAB</th>
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-right">TAXABLE VALUE</th>
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-right">GST AMOUNT</th>
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-right">GROSS BILLED</th>
                </tr>
              </thead>
              <tbody>
                {(report.gstAndMargin.gstSlabs || []).map((slab) => (
                  <tr key={slab.gstPercent} className="border-b border-black/[0.05]">
                    <td className="px-4 py-3 font-mono font-semibold">{slab.gstPercent}% GST</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      ₹{slab.taxable.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      ₹{slab.gstAmount.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                      ₹{slab.total.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        )
      ) : tab === 'aging' ? (
        <div className="bg-white border border-black/[0.08] overflow-x-auto">
          <div className="px-5 py-3.5 border-b border-black/[0.08] bg-[#f7fafd] flex flex-wrap justify-between items-center gap-3">
            <span className="label-xs text-[#6b7280]">
              OUTSTANDING SUPPLIER PAYABLES ({report.payableAging.length})
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#6b7280] absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="SEARCH GRN, BILL NO, SUPPLIER..."
                  className="pl-8 pr-7 py-1.5 border border-black/15 bg-white font-mono text-[11px] w-60 outline-none focus:border-[#1d80f2]"
                />
                {searchText && (
                  <button
                    type="button"
                    onClick={() => setSearchText('')}
                    className="absolute right-2 top-2 text-[#6b7280] hover:text-[#141414]"
                    title="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => exportCsv('supplier-payable-aging.csv', report.payableAging)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-black/15 bg-white hover:border-[#1d80f2] label-xs text-[10px]"
              >
                <Download className="w-3 h-3" /> EXPORT CSV
              </button>
            </div>
          </div>
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                <th className="label-xs text-[#6b7280] px-4 py-3 text-left">GRN / INVOICE</th>
                <th className="label-xs text-[#6b7280] px-4 py-3 text-left">SUPPLIER</th>
                <th className="label-xs text-[#6b7280] px-4 py-3 text-left">DUE DATE</th>
                <th className="label-xs text-[#6b7280] px-4 py-3 text-right">NET BILL</th>
                <th className="label-xs text-[#6b7280] px-4 py-3 text-right">PAID</th>
                <th className="label-xs text-[#6b7280] px-4 py-3 text-right">BALANCE DUE</th>
                <th className="label-xs text-[#6b7280] px-4 py-3 text-left">AGING</th>
              </tr>
            </thead>
            <tbody>
              {report.payableAging.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="p-10 text-center font-mono text-xs uppercase text-[#6b7280]"
                  >
                    {debouncedQ
                      ? `NO PAYABLE RECORDS MATCH "${debouncedQ}"`
                      : 'ALL SUPPLIER INVOICES ARE SETTLED'}
                  </td>
                </tr>
              ) : (
                report.payableAging.map((p) => (
                  <tr key={p.purchaseId} className="border-b border-black/[0.05] hover:bg-[#f7fafd]">
                    <td className="px-4 py-3">
                      <div className="font-mono font-semibold text-[#0b2447]">{p.grnNumber}</div>
                      <div className="font-mono text-[11px] text-[#6b7280]">
                        {p.storeCode} • {p.supplierBillNo}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-bold uppercase">{p.supplierName}</td>
                    <td className="px-4 py-3 font-mono">{p.dueDate.slice(0, 10)}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      ₹{p.netPayable.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-800">
                      ₹{p.paidAmount.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-red-700">
                      ₹{p.dueAmount.toFixed(2)}
                    </td>
                    <td className="px-4 py-3">
                      {p.daysOverdue > 0 ? (
                        <span className="label-mono text-[10px] px-2 py-0.5 bg-red-50 text-red-700 border border-red-200">
                          {p.daysOverdue}D OVERDUE
                        </span>
                      ) : (
                        <span className="label-mono text-[10px] px-2 py-0.5 bg-amber-100 text-amber-800 border border-amber-300">
                          CURRENT
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : tab === 'stock' ? (
        <div className="bg-white border border-black/[0.08] overflow-x-auto">
          <div className="px-5 py-3.5 border-b border-black/[0.08] bg-[#f7fafd] flex flex-wrap justify-between items-center gap-3">
            <span className="label-xs text-[#6b7280]">
              STOCK & EXPIRY VALUATION REGISTER ({report.stockRegister.length} BATCHES)
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#6b7280] absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="SEARCH PRODUCT, SKU, BATCH..."
                  className="pl-8 pr-7 py-1.5 border border-black/15 bg-white font-mono text-[11px] w-60 outline-none focus:border-[#1d80f2]"
                />
                {searchText && (
                  <button
                    type="button"
                    onClick={() => setSearchText('')}
                    className="absolute right-2 top-2 text-[#6b7280] hover:text-[#141414]"
                    title="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => exportCsv('stock-valuation-register.csv', report.stockRegister)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-black/15 bg-white hover:border-[#1d80f2] label-xs text-[10px]"
              >
                <Download className="w-3 h-3" /> EXPORT CSV
              </button>
            </div>
          </div>
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                <th className="label-xs text-[#6b7280] px-4 py-3 text-left">STORE</th>
                <th className="label-xs text-[#6b7280] px-4 py-3 text-left">PRODUCT</th>
                <th className="label-xs text-[#6b7280] px-4 py-3 text-left">BATCH & EXPIRY</th>
                <th className="label-xs text-[#6b7280] px-4 py-3 text-right">QTY</th>
                <th className="label-xs text-[#6b7280] px-4 py-3 text-right">COST VALUE</th>
                <th className="label-xs text-[#6b7280] px-4 py-3 text-right">MRP VALUE</th>
                <th className="label-xs text-[#6b7280] px-4 py-3 text-left">STATUS</th>
              </tr>
            </thead>
            <tbody>
              {report.stockRegister.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="p-10 text-center font-mono text-xs uppercase text-[#6b7280]"
                  >
                    NO STOCK BATCHES MATCH CURRENT FILTERS
                  </td>
                </tr>
              ) : (
              report.stockRegister.map((row, i) => (
                <tr key={i} className="border-b border-black/[0.05] hover:bg-[#f7fafd]">
                  <td className="px-4 py-3 font-mono font-semibold text-[#0b2447]">
                    {row.storeCode}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-bold uppercase">{row.productName}</div>
                    <div className="font-mono text-[11px] text-[#6b7280]">{row.sku}</div>
                  </td>
                  <td className="px-4 py-3 font-mono">
                    <div>{row.batchNumber}</div>
                    <div className="text-[11px] text-[#6b7280]">{row.expiryDate.slice(0, 10)}</div>
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">
                    {row.qtyAvailable}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">
                    ₹{row.costValue.toFixed(2)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                    ₹{row.mrpValue.toFixed(2)}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`label-mono text-[10px] px-2 py-0.5 border uppercase ${
                        row.status === 'ACTIVE'
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : row.status === 'NEAR_EXPIRY' || row.status === 'LOCAL_HOLD'
                          ? 'bg-amber-100 text-amber-800 border-amber-300'
                          : 'bg-red-50 text-red-700 border-red-200'
                      }`}
                    >
                      {row.status}
                    </span>
                  </td>
                </tr>
              ))
              )}
            </tbody>
          </table>
        </div>
      ) : (
        /* LEDGER INTEGRITY SELF-CHECK */
        recon && (
          <div className="space-y-6">
            <div
              className={`p-5 border flex flex-wrap items-center justify-between gap-4 ${
                recon.healthy
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              <div className="flex items-center gap-3">
                {recon.healthy ? (
                  <CheckCircle2 className="w-6 h-6 text-emerald-700 shrink-0" />
                ) : (
                  <AlertTriangle className="w-6 h-6 text-red-700 shrink-0" />
                )}
                <div>
                  <div className="label-xs font-bold">
                    {recon.healthy
                      ? 'LEDGER INTEGRITY VERIFIED • ZERO DRIFT'
                      : `LEDGER DRIFT DETECTED (${recon.discrepancyCount} BATCHES)`}
                  </div>
                  <div className="font-mono text-xs mt-0.5">
                    Verified SUM(stock_ledger.qty_delta) == store_batch_inventory.qty_available
                    across {recon.checkedInventoryBatches} store-batch record(s) and
                    SUM(supplier_payments.amount) == purchases.paid_amount across{' '}
                    {recon.checkedPurchases ?? 0} purchase bill(s).
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={loadReports}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white border border-black/15 text-[#141414] label-xs text-[11px]"
              >
                <RefreshCw className="w-3.5 h-3.5" /> RE-VERIFY NOW
              </button>
            </div>

            {recon.discrepancies.length > 0 && (
              <div className="bg-white border border-red-200 overflow-x-auto">
                <div className="px-5 py-3.5 border-b border-red-200 bg-red-50 label-xs text-red-800">
                  DISCREPANCY DETAILS
                </div>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                      <th className="label-xs text-[#6b7280] px-4 py-3 text-left">STORE</th>
                      <th className="label-xs text-[#6b7280] px-4 py-3 text-left">PRODUCT & BATCH</th>
                      <th className="label-xs text-[#6b7280] px-4 py-3 text-right">ON-HAND</th>
                      <th className="label-xs text-[#6b7280] px-4 py-3 text-right">LEDGER SUM</th>
                      <th className="label-xs text-[#6b7280] px-4 py-3 text-right">DRIFT</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recon.discrepancies.map((d) => (
                      <tr key={d.inventoryId} className="border-b border-black/[0.05]">
                        <td className="px-4 py-3 font-mono font-semibold">{d.storeCode}</td>
                        <td className="px-4 py-3">
                          {d.productName} • <span className="font-mono">{d.batchNumber}</span>
                        </td>
                        <td className="px-4 py-3 text-right font-mono">{d.onHandQty}</td>
                        <td className="px-4 py-3 text-right font-mono">{d.ledgerSumQty}</td>
                        <td className="px-4 py-3 text-right font-mono font-bold text-red-700">
                          {d.drift}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {(recon.payableDiscrepancies || []).length > 0 && (
              <div className="bg-white border border-red-200 overflow-x-auto">
                <div className="px-5 py-3.5 border-b border-red-200 bg-red-50 label-xs text-red-800">
                  PAYABLE SETTLEMENT DRIFT DETAILS
                </div>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                      <th className="label-xs text-[#6b7280] px-4 py-3 text-left">STORE</th>
                      <th className="label-xs text-[#6b7280] px-4 py-3 text-left">GRN & DISTRIBUTOR</th>
                      <th className="label-xs text-[#6b7280] px-4 py-3 text-right">STORED PAID</th>
                      <th className="label-xs text-[#6b7280] px-4 py-3 text-right">PAYMENTS SUM</th>
                      <th className="label-xs text-[#6b7280] px-4 py-3 text-right">DRIFT</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(recon.payableDiscrepancies || []).map((pd) => (
                      <tr key={pd.purchaseId} className="border-b border-black/[0.05]">
                        <td className="px-4 py-3 font-mono font-semibold">{pd.storeCode}</td>
                        <td className="px-4 py-3">
                          {pd.grnNumber} • {pd.supplierName}
                        </td>
                        <td className="px-4 py-3 text-right font-mono">
                          ₹{pd.storedPaidAmount.toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono">
                          ₹{pd.derivedPaymentsSum.toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold text-red-700">
                          ₹{pd.drift.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="bg-white border border-black/[0.08] overflow-x-auto">
              <div className="px-5 py-3.5 border-b border-black/[0.08] bg-[#f7fafd] label-xs text-[#6b7280]">
                IN-TRANSIT TRANSFER RECONCILIATION ({recon.inTransitCount} ACTIVE)
              </div>
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                    <th className="label-xs text-[#6b7280] px-4 py-3 text-left">TRANSFER NO</th>
                    <th className="label-xs text-[#6b7280] px-4 py-3 text-left">ROUTE</th>
                    <th className="label-xs text-[#6b7280] px-4 py-3 text-right">DISPATCHED</th>
                    <th className="label-xs text-[#6b7280] px-4 py-3 text-right">RECEIVED</th>
                    <th className="label-xs text-[#6b7280] px-4 py-3 text-right">
                      OPEN IN-TRANSIT
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {recon.inTransitTransfers.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="p-8 text-center font-mono text-xs uppercase text-[#6b7280]"
                      >
                        ZERO UNITS CURRENTLY IN TRANSIT
                      </td>
                    </tr>
                  ) : (
                    recon.inTransitTransfers.map((tr) => (
                      <tr key={tr.transferNumber} className="border-b border-black/[0.05]">
                        <td className="px-4 py-3 font-mono font-semibold text-[#0b2447]">
                          {tr.transferNumber}
                        </td>
                        <td className="px-4 py-3 font-mono">
                          {tr.fromStoreCode} → {tr.toStoreCode}
                        </td>
                        <td className="px-4 py-3 text-right font-mono">{tr.dispatchedUnits}</td>
                        <td className="px-4 py-3 text-right font-mono">{tr.receivedUnits}</td>
                        <td className="px-4 py-3 text-right font-mono font-semibold text-amber-800">
                          {tr.remainingInTransitUnits}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )
      )}
    </div>
  );
}
