'use client';

import React, { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { useAppContext } from '@/components/AppShell';
import { RefreshCw, AlertTriangle, Truck, Clock, ShoppingCart, ShieldAlert, BellRing } from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
  PieChart,
  Pie,
  Cell,
} from 'recharts';

interface WarehouseQueueTransfer {
  id: string;
  transferNumber: string;
  status: string;
  requestedAt: string;
  fromStore: { id: string; code: string; name: string };
  toStore: { id: string; code: string; name: string };
  totalRequestedUnits: number;
  totalDispatchedUnits: number;
  items: Array<{
    id: string;
    productName: string;
    qtyRequestedUnits: number;
    qtyDispatchedUnits: number;
    batchNumber: string | null;
  }>;
}

interface DashboardData {
  mode?: 'RETAIL' | 'WAREHOUSE';
  scopeStoreId: string | null;
  storeCode?: string;
  storeName?: string;
  role: string;
  kpis: {
    salesToday?: number;
    billsTodayCount?: number;
    sales7d?: number | null;
    sales30d?: number | null;
    margin30d?: number | null;
    purchases30d: number | null;
    needToPay: number | null;
    needToCollect?: number | null;
    activeStockCostValue: number | null;
    activeStockMrpValue: number | null;
    activeSellableUnits: number | null;
    expiredWorthPtr: number | null;
    expiredCount: number | null;
    expiredUnits: number | null;
    nearExpiryCount: number | null;
    recalledCount: number;
    inTransitTransferCount?: number | null;
    inTransitUnits?: number | null;
    pendingApprovalCount?: number;
    oldestPendingHours?: number | null;
    awaitingDispatchCount?: number;
    inTransitOutgoingCount?: number;
    inTransitOutgoingUnits?: number;
    inTransitIncomingCount?: number;
    inTransitIncomingUnits?: number;
    shortageCount: number;
    shortbookPending?: number;
  };
  outOfStockItems?: Array<{
    productId: string;
    sku: string;
    productName: string;
    baseUnitName: string;
  }>;
  recalledBatches?: Array<{
    productName: string;
    batchNumber: string;
    qtyAvailable: number;
  }>;
  transferQueue?: WarehouseQueueTransfer[];
  inTransitOutgoingTransfers?: WarehouseQueueTransfer[];
  inTransitIncomingTransfers?: WarehouseQueueTransfer[];
  mostRequestedProducts?: Array<{
    productId: string;
    sku: string;
    productName: string;
    requestCount: number;
    totalRequestedUnits: number;
  }>;
  dailyTrend: Array<{
    date: string;
    sales?: number;
    purchases: number | null;
    transfersOutUnits?: number;
  }>;
  paymentBreakdown?: Array<{ method: string; amount: number }>;
  expiringSoonList: Array<{
    storeCode: string;
    productName: string;
    batchNumber: string;
    expiryDate: string;
    qtyAvailable: number;
  }>;
  shortages: Array<{
    storeId: string;
    storeCode: string;
    storeName: string;
    productId: string;
    sku: string;
    productName: string;
    baseUnitName: string;
    availableUnits: number;
    minQtyUnits: number;
    maxQtyUnits: number;
    suggestedReorderUnits: number;
  }>;
  inTransitTransfers?: Array<{
    id: string;
    transferNumber: string;
    fromStore: { code: string; name: string };
    toStore: { code: string; name: string };
    items: Array<{
      id: string;
      qtyDispatchedUnits: number;
      product: { name: string };
      batch: { batchNumber: string } | null;
    }>;
  }>;
  storeBreakdown?: Array<{
    storeId: string;
    code: string;
    name: string;
    type: string;
    sales30d: number;
    stockValuePtr: number | null;
    stockValueMrp: number;
    shortageCount: number;
  }>;
}

const PIE_COLORS = ['#1d80f2', '#0b2447', '#059669', '#d97706'];

export default function DashboardPage() {
  const { activeStoreId, user } = useAppContext();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = activeStoreId && activeStoreId !== 'ALL' ? `?storeId=${activeStoreId}` : '';
      const res = await fetch(`/api/dashboard${qs}`, { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load dashboard');
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error loading dashboard');
    } finally {
      setLoading(false);
    }
  }, [activeStoreId]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  if (loading && !data) {
    return (
      <div className="py-20 text-center font-mono text-xs uppercase tracking-widest text-[#6b7280]">
        RETRIEVING LIVE BUSINESS LEDGER...
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-4 bg-red-50 border border-red-200 text-red-700 text-xs">{error}</div>
    );
  }

  if (!data) return null;

  const { kpis } = data;
  const isCashier = user?.role === 'CASHIER';
  const showCrossStoreChart = user?.role === 'CENTRAL_ADMIN' && activeStoreId === 'ALL';
  const storeBreakdownList = data.storeBreakdown || [];
  const paymentBreakdownList = data.paymentBreakdown || [];
  const inTransitList = data.inTransitTransfers || [];

  // Dedicated Warehouse Operations View (zero retail sales, zero customers, zero shortbook)
  if (data.mode === 'WAREHOUSE') {
    const queue = data.transferQueue || [];
    const outTransfers = data.inTransitOutgoingTransfers || [];
    const inTransfers = data.inTransitIncomingTransfers || [];
    const mostRequested = data.mostRequestedProducts || [];
    const oldestLabel =
      kpis.oldestPendingHours == null
        ? 'QUEUE CLEAR'
        : kpis.oldestPendingHours >= 24
        ? `OLDEST: ${Math.floor(kpis.oldestPendingHours / 24)}D ${kpis.oldestPendingHours % 24}H`
        : `OLDEST: ${kpis.oldestPendingHours}H AGO`;

    return (
      <div className="space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between pb-6 border-b border-black/[0.08] gap-4">
          <div>
            <div className="label-xs text-[#6b7280] mb-2">
              01 • CENTRAL WAREHOUSE HUB • {data.storeCode}
            </div>
            <h1 className="text-3xl md:text-4xl font-normal tracking-tight uppercase leading-none">
              WAREHOUSE OPERATIONS
            </h1>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/transfers"
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1d80f2] hover:bg-[#0b2447] text-white label-xs transition-colors"
            >
              <Truck className="w-3.5 h-3.5" /> TRANSFER QUEUE ({queue.length})
            </Link>
            <button
              onClick={loadDashboard}
              className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-black/15 hover:border-[#1d80f2] text-[#141414] label-xs transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#6b7280] ${loading ? 'animate-spin' : ''}`} />
              REFRESH
            </button>
          </div>
        </div>

        {/* Warehouse Queue & Valuation KPI Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <KpiCard
            title="REQUESTS AWAITING APPROVAL"
            value={`${kpis.pendingApprovalCount ?? 0} REQ`}
            sub={oldestLabel}
            tone={(kpis.pendingApprovalCount ?? 0) > 0 ? 'warning' : 'neutral'}
          />
          <KpiCard
            title="APPROVED • AWAITING DISPATCH"
            value={`${kpis.awaitingDispatchCount ?? 0} ORDER(S)`}
            sub="READY FOR FEFO PICK & DISPATCH"
            tone={(kpis.awaitingDispatchCount ?? 0) > 0 ? 'warning' : 'neutral'}
          />
          <KpiCard
            title="IN-TRANSIT (OUT / IN)"
            value={`${kpis.inTransitOutgoingUnits ?? 0} U OUT`}
            sub={`${kpis.inTransitOutgoingCount ?? 0} OUTGOING • ${kpis.inTransitIncomingCount ?? 0} INCOMING (${kpis.inTransitIncomingUnits ?? 0} U)`}
            tone={
              (kpis.inTransitOutgoingCount ?? 0) + (kpis.inTransitIncomingCount ?? 0) > 0
                ? 'warning'
                : 'neutral'
            }
          />
          <KpiCard
            title="ACTIVE STOCK (PTR)"
            value={`₹${(kpis.activeStockCostValue ?? 0).toFixed(2)}`}
            sub={`MRP: ₹${(kpis.activeStockMrpValue ?? 0).toFixed(2)} • ${kpis.activeSellableUnits ?? 0} U`}
          />
        </div>

        {/* Warehouse Procurement & Stock Risk Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <KpiCard
            title="30D PURCHASES (GRN)"
            value={`₹${(kpis.purchases30d ?? 0).toFixed(2)}`}
            sub="CENTRAL WAREHOUSE INWARD"
          />
          <KpiCard
            title="NEED TO PAY (SUPPLIERS)"
            value={`₹${(kpis.needToPay ?? 0).toFixed(2)}`}
            sub="OPEN DISTRIBUTOR PAYABLES"
            tone={(kpis.needToPay ?? 0) > 0 ? 'danger' : 'neutral'}
          />
          <KpiCard
            title="EXPIRY & RECALL ALERTS"
            value={`${kpis.nearExpiryCount ?? 0} NEAR • ${kpis.expiredCount ?? 0} EXP`}
            sub={`EXPIRED PTR: ₹${(kpis.expiredWorthPtr ?? 0).toFixed(2)} • RECALLED: ${kpis.recalledCount}`}
            tone={
              (kpis.expiredCount ?? 0) > 0 || kpis.recalledCount > 0
                ? 'danger'
                : (kpis.nearExpiryCount ?? 0) > 0
                ? 'warning'
                : 'neutral'
            }
          />
          <KpiCard
            title="LOW-STOCK SHORTAGES"
            value={`${kpis.shortageCount} ITEMS`}
            sub={
              kpis.shortageCount === 0
                ? 'ALL PRODUCTS ABOVE MIN'
                : `REORDER RECOMMENDED AT ${data.storeCode}`
            }
            tone={kpis.shortageCount > 0 ? 'warning' : 'neutral'}
          />
        </div>

        {/* Two Side-by-Side Warehouse Charts: Purchases (₹) & Transfers Out (Units) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-6 bg-white border border-black/[0.08] p-6">
            <div className="flex items-center justify-between pb-4 mb-4 border-b border-black/[0.06]">
              <div>
                <div className="label-xs text-[#6b7280]">INWARD PROCUREMENT</div>
                <h2 className="text-lg font-bold uppercase tracking-tight">
                  WAREHOUSE PURCHASES (14 DAYS)
                </h2>
              </div>
              <span className="label-mono text-[11px] text-[#6b7280]">GRN VALUE (₹)</span>
            </div>
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.dailyTrend}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(11,36,71,0.08)" />
                  <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#6b7280' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#6b7280' }} />
                  <Tooltip
                    contentStyle={{ borderRadius: 0, border: '1px solid rgba(0,0,0,0.12)', fontSize: 12 }}
                    formatter={(v: number) => `₹${v.toFixed(2)}`}
                  />
                  <Legend wrapperStyle={{ fontSize: 11, textTransform: 'uppercase' }} />
                  <Bar dataKey="purchases" name="Purchases (₹)" fill="#0b2447" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="lg:col-span-6 bg-white border border-black/[0.08] p-6">
            <div className="flex items-center justify-between pb-4 mb-4 border-b border-black/[0.06]">
              <div>
                <div className="label-xs text-[#6b7280]">OUTBOUND STORE REPLENISHMENT</div>
                <h2 className="text-lg font-bold uppercase tracking-tight">
                  TRANSFERS OUT (14 DAYS)
                </h2>
              </div>
              <span className="label-mono text-[11px] text-[#6b7280]">DISPATCHED UNITS</span>
            </div>
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.dailyTrend}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(11,36,71,0.08)" />
                  <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#6b7280' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#6b7280' }} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{ borderRadius: 0, border: '1px solid rgba(0,0,0,0.12)', fontSize: 12 }}
                    formatter={(v: number) => `${v} Units`}
                  />
                  <Legend wrapperStyle={{ fontSize: 11, textTransform: 'uppercase' }} />
                  <Bar dataKey="transfersOutUnits" name="Transfers Out (Units)" fill="#1d80f2" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        {/* Warehouse Transfer Queue + Top Requested Products */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 bg-white border border-black/[0.08] p-6">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-black/[0.06]">
              <div>
                <div className="label-xs text-[#6b7280]">FULFILLMENT PIPELINE</div>
                <h2 className="text-sm font-bold uppercase tracking-tight">
                  TRANSFER QUEUE • APPROVAL &amp; DISPATCH ({queue.length})
                </h2>
              </div>
              <Link
                href="/transfers"
                className="px-3 py-1.5 bg-[#0b2447] hover:bg-[#1d80f2] text-white label-xs text-[10px]"
              >
                OPEN TRANSFERS →
              </Link>
            </div>
            {queue.length === 0 ? (
              <p className="py-10 text-center font-mono text-xs uppercase text-[#6b7280]">
                NO PENDING APPROVALS OR DISPATCHES IN QUEUE
              </p>
            ) : (
              <div className="divide-y divide-black/[0.05] max-h-72 overflow-auto pr-2">
                {queue.map((tr) => (
                  <div
                    key={tr.id}
                    className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <div className="font-mono font-bold text-[#0b2447]">
                        {tr.transferNumber} • {tr.fromStore.code} → {tr.toStore.code}
                      </div>
                      <div className="text-[#6b7280] mt-0.5">
                        {tr.items.map((it) => `${it.productName} (${it.qtyRequestedUnits} U)`).join(', ')}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`label-mono text-[10px] px-2 py-0.5 border ${
                          tr.status === 'REQUESTED'
                            ? 'bg-amber-100 text-amber-800 border-amber-300'
                            : 'bg-[#eef4fb] text-[#0b2447] border-[#1d80f2]/40'
                        }`}
                      >
                        {tr.status === 'REQUESTED' ? 'NEEDS APPROVAL' : 'READY TO DISPATCH'}
                      </span>
                      <span className="font-mono font-semibold">{tr.totalRequestedUnits} U</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-4 bg-white border border-black/[0.08] p-6">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-black/[0.06]">
              <div>
                <div className="label-xs text-[#6b7280]">30D STORE DEMAND</div>
                <h2 className="text-sm font-bold uppercase tracking-tight">MOST REQUESTED SKUS</h2>
              </div>
            </div>
            {mostRequested.length === 0 ? (
              <p className="py-10 text-center font-mono text-xs uppercase text-[#6b7280]">
                NO STORE REQUESTS IN LAST 30D
              </p>
            ) : (
              <div className="divide-y divide-black/[0.05] max-h-72 overflow-auto">
                {mostRequested.map((m) => (
                  <div key={m.productId} className="py-2.5 flex items-center justify-between text-xs">
                    <div>
                      <div className="font-bold uppercase">{m.productName}</div>
                      <div className="font-mono text-[11px] text-[#6b7280]">
                        {m.sku} • {m.requestCount} REQ(S)
                      </div>
                    </div>
                    <div className="font-mono font-semibold text-[#0b2447]">
                      {m.totalRequestedUnits} U
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Bottom 3-Column Warehouse Alerts */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="bg-white border border-black/[0.08] p-6">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-black/[0.06]">
              <div className="flex items-center gap-2">
                <Truck className="w-4 h-4 text-[#6b7280]" />
                <h3 className="text-sm font-bold uppercase tracking-tight">
                  IN-TRANSIT (OUTGOING &amp; INCOMING)
                </h3>
              </div>
              <span className="label-mono text-[11px] text-[#6b7280]">
                {outTransfers.length} OUT • {inTransfers.length} IN
              </span>
            </div>
            {outTransfers.length === 0 && inTransfers.length === 0 ? (
              <p className="py-6 text-center font-mono text-xs uppercase text-[#6b7280]">
                NO SHIPMENTS IN TRANSIT
              </p>
            ) : (
              <div className="space-y-2.5 max-h-60 overflow-auto pr-2">
                {outTransfers.map((tr) => (
                  <div key={tr.id} className="p-3 border border-amber-300 bg-amber-50/70 text-xs">
                    <div className="flex justify-between font-mono font-semibold text-[#141414]">
                      <span>OUT • {tr.transferNumber}</span>
                      <span>
                        {tr.fromStore.code} → {tr.toStore.code}
                      </span>
                    </div>
                    <div className="text-[#6b7280] mt-1">
                      {tr.items.map((it) => (
                        <div key={it.id}>
                          {it.productName} • {it.qtyDispatchedUnits} U •{' '}
                          <span className="font-mono text-[#141414]">
                            {it.batchNumber || 'N/A'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
                {inTransfers.map((tr) => (
                  <div key={tr.id} className="p-3 border border-[#1d80f2]/40 bg-[#eef4fb] text-xs">
                    <div className="flex justify-between font-mono font-semibold text-[#0b2447]">
                      <span>IN • {tr.transferNumber}</span>
                      <span>
                        {tr.fromStore.code} → {tr.toStore.code}
                      </span>
                    </div>
                    <div className="text-[#6b7280] mt-1">
                      {tr.items.map((it) => (
                        <div key={it.id}>
                          {it.productName} • {it.qtyDispatchedUnits} U
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white border border-black/[0.08] p-6">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-black/[0.06]">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-[#6b7280]" />
                <h3 className="text-sm font-bold uppercase tracking-tight">
                  SHORTAGES — {data.storeCode}
                </h3>
              </div>
              <span className="label-mono text-[11px] text-[#6b7280]">
                {data.shortages.length} FLAGGED
              </span>
            </div>
            {data.shortages.length === 0 ? (
              <p className="py-6 text-center font-mono text-xs uppercase text-[#6b7280]">
                ALL PRODUCTS ABOVE MIN
              </p>
            ) : (
              <div className="divide-y divide-black/[0.05] max-h-60 overflow-auto pr-2">
                {data.shortages.map((sh) => (
                  <div
                    key={`${sh.storeId}-${sh.productId}`}
                    className="flex items-center justify-between text-xs py-2.5"
                  >
                    <span className="font-bold uppercase tracking-tight text-[#141414]">
                      {sh.productName}
                    </span>
                    <div className="font-mono text-right">
                      <span className="text-red-700 font-semibold">
                        {sh.availableUnits} / {sh.minQtyUnits}
                      </span>
                      <span className="ml-2 text-[#6b7280]">(+{sh.suggestedReorderUnits})</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white border border-black/[0.08] p-6">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-black/[0.06]">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#6b7280]" />
                <h3 className="text-sm font-bold uppercase tracking-tight">
                  EXPIRING SOON — MOVE TO STORES (&lt;90D)
                </h3>
              </div>
              <span className="label-mono text-[11px] text-[#6b7280]">
                {data.expiringSoonList.length} BATCHES
              </span>
            </div>
            {data.expiringSoonList.length === 0 ? (
              <p className="py-6 text-center font-mono text-xs uppercase text-[#6b7280]">
                NO NEAR-EXPIRY BATCHES
              </p>
            ) : (
              <div className="divide-y divide-black/[0.05] max-h-60 overflow-auto pr-2">
                {data.expiringSoonList.map((ex, i) => (
                  <div key={i} className="flex items-center justify-between text-xs py-2.5">
                    <div>
                      <div className="font-bold uppercase tracking-tight">{ex.productName}</div>
                      <div className="font-mono text-[11px] text-[#6b7280]">{ex.batchNumber}</div>
                    </div>
                    <div className="text-right font-mono">
                      <div className="text-amber-800 font-semibold">{ex.expiryDate}</div>
                      <div className="text-[11px] text-[#6b7280]">{ex.qtyAvailable} U</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (isCashier) {
    const outOfStockItems = data.outOfStockItems || [];
    const recalledBatches = data.recalledBatches || [];

    return (
      <div className="space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between pb-6 border-b border-black/[0.08] gap-4">
          <div>
            <div className="label-xs text-[#6b7280] mb-2">
              01 • SHIFT OVERVIEW • {user?.storeCode}
            </div>
            <h1 className="text-3xl md:text-4xl font-normal tracking-tight uppercase leading-none">
              MY COUNTER SHIFT
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={loadDashboard}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-white border border-black/15 hover:border-[#1d80f2] text-[#141414] label-xs transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#6b7280] ${loading ? 'animate-spin' : ''}`} />
              REFRESH
            </button>
            <Link
              href="/pos"
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#1d80f2] hover:bg-[#0b2447] text-white label-xs transition-colors"
            >
              <ShoppingCart className="w-4 h-4" />
              NEW BILL • COUNTER POS
            </Link>
          </div>
        </div>

        {kpis.recalledCount > 0 && (
          <div className="p-4 bg-red-50 border border-red-300 text-red-900 space-y-2">
            <div className="flex items-center gap-2 label-xs font-bold text-red-800">
              <ShieldAlert className="w-4 h-4" />
              RECALLED STOCK ALERT — DO NOT DISPENSE ({kpis.recalledCount} BATCH(ES) BLOCKED)
            </div>
            <div className="flex flex-wrap gap-2">
              {recalledBatches.map((rb, idx) => (
                <span
                  key={idx}
                  className="label-mono text-[11px] px-2.5 py-1 bg-white border border-red-200 text-red-800"
                >
                  {rb.productName} • BATCH {rb.batchNumber} ({rb.qtyAvailable} U)
                </span>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <KpiCard
            title="MY SALES (TODAY)"
            value={`₹${(kpis.salesToday ?? 0).toFixed(2)}`}
            sub={`${kpis.billsTodayCount ?? 0} BILL(S) BILLED BY ME`}
          />
          <KpiCard
            title="OUT OF STOCK HERE"
            value={`${kpis.shortageCount} ITEMS`}
            sub="0 SELLABLE UNITS AT COUNTER"
            tone={kpis.shortageCount > 0 ? 'warning' : 'neutral'}
          />
          <KpiCard
            title="PENDING SHORTBOOK"
            value={`${kpis.shortbookPending ?? 0} NOTES`}
            sub="STORE CUSTOMER REQUESTS"
            tone={(kpis.shortbookPending ?? 0) > 0 ? 'warning' : 'neutral'}
          />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 bg-white border border-black/[0.08] p-6">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-black/[0.06]">
              <div>
                <div className="label-xs text-[#6b7280]">MY SHIFT COLLECTIONS</div>
                <h2 className="text-lg font-bold uppercase tracking-tight">TODAY BY PAYMENT MODE</h2>
              </div>
            </div>
            {paymentBreakdownList.length === 0 ? (
              <div className="py-12 text-center font-mono text-xs uppercase text-[#6b7280]">
                NO BILLS COLLECTED BY YOU TODAY
              </div>
            ) : (
              <div className="space-y-3">
                {paymentBreakdownList.map((pm) => (
                  <div
                    key={pm.method}
                    className="flex items-center justify-between p-3.5 bg-[#f7fafd] border border-black/[0.08]"
                  >
                    <span className="label-xs text-[#0b2447] font-semibold">{pm.method}</span>
                    <span className="font-mono text-lg font-semibold tabular-nums">
                      ₹{pm.amount.toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-7 bg-white border border-black/[0.08] p-6">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-black/[0.06]">
              <div>
                <div className="label-xs text-[#6b7280]">COUNTER AVAILABILITY</div>
                <h2 className="text-lg font-bold uppercase tracking-tight">OUT-OF-STOCK PRODUCTS</h2>
              </div>
              <Link
                href="/shortbook"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-black/15 hover:border-[#1d80f2] label-xs text-[11px]"
              >
                <BellRing className="w-3.5 h-3.5 text-[#1d80f2]" /> OPEN SHORTBOOK
              </Link>
            </div>
            {outOfStockItems.length === 0 ? (
              <div className="py-12 text-center font-mono text-xs uppercase text-[#6b7280]">
                ALL CATALOG ITEMS CURRENTLY HAVE SELLABLE STOCK
              </div>
            ) : (
              <div className="divide-y divide-black/[0.05] max-h-72 overflow-auto pr-3">
                {outOfStockItems.map((item) => (
                  <div
                    key={item.productId}
                    className="py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <div className="font-bold uppercase tracking-tight text-[#141414]">
                        {item.productName}
                      </div>
                      <div className="font-mono text-[11px] text-[#6b7280]">{item.sku}</div>
                    </div>
                    <Link
                      href={`/shortbook?productId=${item.productId}`}
                      className="px-2.5 py-1 bg-[#0b2447] hover:bg-[#1d80f2] text-white label-xs text-[10px]"
                    >
                      LOG SHORTBOOK →
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between pb-6 border-b border-black/[0.08] gap-4">
        <div>
          <div className="label-xs text-[#6b7280] mb-2">01 • LIVE OPERATIONAL LEDGER</div>
          <h1 className="text-3xl md:text-4xl font-normal tracking-tight uppercase leading-none">
            BUSINESS OVERVIEW
          </h1>
        </div>
        <button
          onClick={loadDashboard}
          className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-black/15 hover:border-[#1d80f2] text-[#141414] label-xs transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 text-[#6b7280] ${loading ? 'animate-spin' : ''}`} />
          REFRESH LEDGER
        </button>
      </div>

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          title="SALES (TODAY)"
          value={`₹${(kpis.salesToday ?? 0).toFixed(2)}`}
          sub={`7D: ₹${(kpis.sales7d ?? 0).toFixed(2)} • 30D: ₹${(kpis.sales30d ?? 0).toFixed(2)}`}
        />
        <KpiCard
          title="30D GROSS MARGIN"
          value={`₹${(kpis.margin30d ?? 0).toFixed(2)}`}
          sub={`30D PURCHASES: ₹${(kpis.purchases30d ?? 0).toFixed(2)}`}
        />
        <KpiCard
          title="ACTIVE STOCK (PTR)"
          value={`₹${(kpis.activeStockCostValue ?? 0).toFixed(2)}`}
          sub={`MRP: ₹${(kpis.activeStockMrpValue ?? 0).toFixed(2)} • ${kpis.activeSellableUnits ?? 0} U`}
        />
        <KpiCard
          title="IN-TRANSIT STOCK"
          value={`${kpis.inTransitUnits ?? 0} UNITS`}
          sub={`${kpis.inTransitTransferCount ?? 0} ACTIVE SHIPMENT(S)`}
          tone={(kpis.inTransitTransferCount ?? 0) > 0 ? 'warning' : 'neutral'}
        />
      </div>

      {/* Secondary Financial & Risk Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <KpiCard
          title="NEED TO PAY (SUPPLIERS)"
          value={`₹${(kpis.needToPay ?? 0).toFixed(2)}`}
          sub="OPEN DISTRIBUTOR PAYABLES"
          tone={(kpis.needToPay ?? 0) > 0 ? 'danger' : 'neutral'}
        />
        <KpiCard
          title="EXPIRY & RECALL ALERTS"
          value={`${kpis.nearExpiryCount ?? 0} NEAR • ${kpis.expiredCount ?? 0} EXP`}
          sub={`EXPIRED PTR: ₹${(kpis.expiredWorthPtr ?? 0).toFixed(2)} • RECALLED: ${kpis.recalledCount}`}
          tone={
            (kpis.expiredCount ?? 0) > 0 || kpis.recalledCount > 0
              ? 'danger'
              : (kpis.nearExpiryCount ?? 0) > 0
              ? 'warning'
              : 'neutral'
          }
        />
        <KpiCard
          title="LOW-STOCK SHORTAGES"
          value={`${kpis.shortageCount} ITEMS`}
          sub={`${kpis.shortbookPending ?? 0} PENDING SHORTBOOK`}
          tone={kpis.shortageCount > 0 ? 'warning' : 'neutral'}
        />
      </div>

      {/* Visual Analytics Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 bg-white border border-black/[0.08] p-6">
          <div className="flex items-center justify-between pb-4 mb-4 border-b border-black/[0.06]">
            <div>
              <div className="label-xs text-[#6b7280]">FLOW ANALYTICS</div>
              <h2 className="text-lg font-bold uppercase tracking-tight">
                {isCashier ? 'COUNTER SALES (14 DAYS)' : 'SALES VS. PURCHASES (14 DAYS)'}
              </h2>
            </div>
            <span className="label-mono text-[11px] text-[#6b7280]">LIVE LEDGER (₹)</span>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.dailyTrend}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(11,36,71,0.08)" />
                <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#6b7280' }} />
                <YAxis tick={{ fontSize: 11, fill: '#6b7280' }} />
                <Tooltip
                  contentStyle={{ borderRadius: 0, border: '1px solid rgba(0,0,0,0.12)', fontSize: 12 }}
                  formatter={(v: number) => `₹${v.toFixed(2)}`}
                />
                <Legend wrapperStyle={{ fontSize: 11, textTransform: 'uppercase' }} />
                <Bar dataKey="sales" name="Sales (₹)" fill="#1d80f2" />
                {!isCashier && <Bar dataKey="purchases" name="Purchases (₹)" fill="#0b2447" />}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-4 bg-white border border-black/[0.08] p-6">
          <div className="flex items-center justify-between pb-4 mb-4 border-b border-black/[0.06]">
            <div>
              <div className="label-xs text-[#6b7280]">COLLECTIONS</div>
              <h2 className="text-lg font-bold uppercase tracking-tight">PAYMENT SPLIT (30D)</h2>
            </div>
            <span className="label-mono text-[11px] text-[#6b7280]">POS MODES</span>
          </div>
          {paymentBreakdownList.length === 0 ? (
            <div className="h-64 flex items-center justify-center font-mono text-xs uppercase text-[#6b7280]">
              NO SALES PAYMENTS RECORDED
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={paymentBreakdownList}
                    dataKey="amount"
                    nameKey="method"
                    cx="50%"
                    cy="48%"
                    innerRadius={48}
                    outerRadius={78}
                    paddingAngle={2}
                  >
                    {paymentBreakdownList.map((entry, idx) => (
                      <Cell key={entry.method} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{ borderRadius: 0, border: '1px solid rgba(0,0,0,0.12)', fontSize: 12 }}
                    formatter={(v: number) => `₹${v.toFixed(2)}`}
                  />
                  <Legend wrapperStyle={{ fontSize: 11, textTransform: 'uppercase' }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* CENTRAL_ADMIN Consolidated Cross-Store Visual Comparison */}
      {showCrossStoreChart && storeBreakdownList.length > 0 && (
        <div className="bg-white border border-black/[0.08] p-6">
          <div className="flex items-center justify-between pb-4 mb-4 border-b border-black/[0.06]">
            <div>
              <div className="label-xs text-[#6b7280]">CENTRAL ADMIN COMPARISON</div>
              <h2 className="text-lg font-bold uppercase tracking-tight">
                BRANCH SALES VS. ACTIVE STOCK VALUE
              </h2>
            </div>
            <span className="label-mono text-[11px] text-[#6b7280]">ALL LOCATIONS</span>
          </div>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={storeBreakdownList}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(11,36,71,0.08)" />
                <XAxis dataKey="code" tick={{ fontSize: 11, fill: '#141414' }} />
                <YAxis tick={{ fontSize: 11, fill: '#6b7280' }} />
                <Tooltip
                  contentStyle={{ borderRadius: 0, border: '1px solid rgba(0,0,0,0.12)', fontSize: 12 }}
                  formatter={(v: number) => `₹${v.toFixed(2)}`}
                />
                <Legend wrapperStyle={{ fontSize: 11, textTransform: 'uppercase' }} />
                <Bar dataKey="sales30d" name="30d Sales (₹)" fill="#1d80f2" />
                <Bar dataKey="stockValuePtr" name="Active Stock PTR (₹)" fill="#0b2447" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* Location Summary Table (CENTRAL_ADMIN only) */}
      {user?.role === 'CENTRAL_ADMIN' && (
      <div className="bg-white border border-black/[0.08] overflow-x-auto">
        <div className="px-6 py-4 border-b border-black/[0.08] flex items-center justify-between">
          <div>
            <div className="label-xs text-[#6b7280]">UNIFIED REGISTER</div>
            <h2 className="text-lg font-bold uppercase tracking-tight">
              LOCATION STOCK & SALES SUMMARY
            </h2>
          </div>
          <span className="label-mono text-[11px] text-[#6b7280]">SINGLE SOURCE OF TRUTH</span>
        </div>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-black/[0.08] bg-[#f7fafd]">
              <th className="label-xs text-[#6b7280] text-left px-4 py-3">CODE</th>
              <th className="label-xs text-[#6b7280] text-left px-4 py-3">LOCATION</th>
              <th className="label-xs text-[#6b7280] text-left px-4 py-3">TYPE</th>
              <th className="label-xs text-[#6b7280] text-right px-4 py-3">30D SALES</th>
              <th className="label-xs text-[#6b7280] text-right px-4 py-3">
                {isCashier ? 'ACTIVE STOCK (MRP)' : 'ACTIVE STOCK (PTR)'}
              </th>
              <th className="label-xs text-[#6b7280] text-right px-4 py-3">SHORTAGES</th>
            </tr>
          </thead>
          <tbody>
            {storeBreakdownList.map((row) => (
              <tr key={row.storeId} className="border-b border-black/[0.05] hover:bg-[#f7fafd]">
                <td className="px-4 py-3 font-mono font-semibold text-[#0b2447]">{row.code}</td>
                <td className="px-4 py-3 font-medium uppercase tracking-tight">{row.name}</td>
                <td className="px-4 py-3">
                  <span className="label-mono text-[10px] px-2 py-0.5 uppercase bg-black/[0.05] text-[#141414]">
                    {row.type}
                  </span>
                </td>
                <td className="px-4 py-3 font-mono tabular-nums text-right">
                  ₹{row.sales30d.toFixed(2)}
                </td>
                <td className="px-4 py-3 font-mono tabular-nums text-right">
                  ₹{(isCashier ? row.stockValueMrp : (row.stockValuePtr ?? 0)).toFixed(2)}
                </td>
                <td className="px-4 py-3 text-right">
                  <span
                    className={`label-mono text-[11px] px-2 py-0.5 border ${
                      row.shortageCount > 0
                        ? 'bg-red-50 text-red-700 border-red-200'
                        : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    }`}
                  >
                    {row.shortageCount}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      )}

      {/* Bottom 3-Column Operational Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white border border-black/[0.08] p-6">
          <div className="flex items-center justify-between pb-3 mb-4 border-b border-black/[0.06]">
            <div className="flex items-center gap-2">
              <Truck className="w-4 h-4 text-[#6b7280]" />
              <h3 className="text-sm font-bold uppercase tracking-tight">IN-TRANSIT SHIPMENTS</h3>
            </div>
            <span className="label-mono text-[11px] text-[#6b7280]">
              {inTransitList.length} OPEN
            </span>
          </div>
          {inTransitList.length === 0 ? (
            <p className="py-6 text-center font-mono text-xs uppercase text-[#6b7280]">
              NO SHIPMENTS IN TRANSIT
            </p>
          ) : (
            <div className="space-y-2.5 max-h-60 overflow-auto pr-3">
              {inTransitList.map((tr) => (
                <div key={tr.id} className="p-3 border border-amber-300 bg-amber-50/70 text-xs">
                  <div className="flex justify-between font-mono font-semibold text-[#141414]">
                    <span>{tr.transferNumber}</span>
                    <span>
                      {tr.fromStore.code} → {tr.toStore.code}
                    </span>
                  </div>
                  <div className="text-[#6b7280] mt-1">
                    {tr.items.map((it) => (
                      <div key={it.id}>
                        {it.product.name} • {it.qtyDispatchedUnits} U •{' '}
                        <span className="font-mono text-[#141414]">
                          {it.batch?.batchNumber || 'N/A'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-black/[0.08] p-6">
          <div className="flex items-center justify-between pb-3 mb-4 border-b border-black/[0.06]">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#6b7280]" />
              <h3 className="text-sm font-bold uppercase tracking-tight">SHORTAGES (PER STORE)</h3>
            </div>
            <span className="label-mono text-[11px] text-[#6b7280]">
              {data.shortages.length} FLAGGED
            </span>
          </div>
          {data.shortages.length === 0 ? (
            <p className="py-6 text-center font-mono text-xs uppercase text-[#6b7280]">
              ALL PRODUCTS ABOVE MIN
            </p>
          ) : (
            <div className="divide-y divide-black/[0.05] max-h-60 overflow-auto pr-3">
              {data.shortages.map((sh) => (
                <div
                  key={`${sh.storeId}-${sh.productId}`}
                  className="flex items-center justify-between text-xs py-2.5"
                >
                  <div>
                    <span className="font-bold uppercase tracking-tight text-[#141414]">
                      {sh.productName}
                    </span>
                    <span className="ml-2 font-mono text-[11px] text-[#0b2447]">
                      [{sh.storeCode}]
                    </span>
                  </div>
                  <div className="font-mono text-right">
                    <span className="text-red-700 font-semibold">
                      {sh.availableUnits} / {sh.minQtyUnits}
                    </span>
                    <span className="ml-2 text-[#6b7280]">(+{sh.suggestedReorderUnits})</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-black/[0.08] p-6">
          <div className="flex items-center justify-between pb-3 mb-4 border-b border-black/[0.06]">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#6b7280]" />
              <h3 className="text-sm font-bold uppercase tracking-tight">EXPIRING SOON (&lt;90D)</h3>
            </div>
            <span className="label-mono text-[11px] text-[#6b7280]">
              {data.expiringSoonList.length} BATCHES
            </span>
          </div>
          {data.expiringSoonList.length === 0 ? (
            <p className="py-6 text-center font-mono text-xs uppercase text-[#6b7280]">
              NO NEAR-EXPIRY BATCHES
            </p>
          ) : (
            <div className="divide-y divide-black/[0.05] max-h-60 overflow-auto pr-3">
              {data.expiringSoonList.map((ex, i) => (
                <div key={i} className="flex items-center justify-between text-xs py-2.5">
                  <div>
                    <div className="font-bold uppercase tracking-tight">{ex.productName}</div>
                    <div className="font-mono text-[11px] text-[#6b7280]">
                      [{ex.storeCode}] • {ex.batchNumber}
                    </div>
                  </div>
                  <div className="text-right font-mono">
                    <div className="text-amber-800 font-semibold">{ex.expiryDate}</div>
                    <div className="text-[11px] text-[#6b7280]">{ex.qtyAvailable} U</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function KpiCard({
  title,
  value,
  sub,
  tone = 'neutral',
}: {
  title: string;
  value: string;
  sub: string;
  tone?: 'neutral' | 'warning' | 'danger';
}) {
  const accentBorder =
    tone === 'danger'
      ? 'border-l-4 border-l-red-600'
      : tone === 'warning'
      ? 'border-l-4 border-l-amber-500'
      : 'border-l-4 border-l-[#1d80f2]';

  return (
    <div className={`bg-white border border-black/[0.08] p-5 ${accentBorder}`}>
      <div className="label-xs text-[#6b7280]">{title}</div>
      <div className="mt-2 text-2xl font-mono font-normal tabular-nums text-[#141414]">
        {value}
      </div>
      <div className="mt-1.5 label-mono text-[11px] text-[#6b7280]">{sub}</div>
    </div>
  );
}
