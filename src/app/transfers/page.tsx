'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useAppContext } from '@/components/AppShell';
import { formatIstDateTime } from '@/lib/pharmacy-math';
import {
  ArrowRight,
  Check,
  Truck,
  PackageCheck,
  X,
  AlertOctagon,
  Plus,
  Search,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { ProductCombobox } from '@/components/ProductCombobox';

interface Product {
  id: string;
  sku: string;
  name: string;
  brand?: string;
  genericComposition?: string;
  barcode?: string | null;
  packLabel: string;
  unitsPerPack: number;
  baseUnitName: string;
}

interface StoreAvailability {
  storeId: string;
  storeCode: string;
  storeName: string;
  storeType: string;
  productId: string;
  totalUnits: number;
}

interface SenderBatchRow {
  batchId: string;
  qtyAvailable: number;
  isSellable: boolean;
  batch: { batchNumber: string; expiryDate: string };
}

interface TransferItem {
  id: string;
  productId: string;
  batchId: string | null;
  qtyRequestedUnits: number;
  qtyDispatchedUnits: number;
  qtyReceivedUnits: number;
  qtyDiscrepancyUnits: number;
  product: Product;
  batch: { id: string; batchNumber: string; expiryDate: string; status: string } | null;
}

interface Transfer {
  id: string;
  transferNumber: string;
  fromStoreId: string;
  toStoreId: string;
  status: string;
  notes: string | null;
  requestedAt: string;
  fromStore: { id: string; code: string; name: string };
  toStore: { id: string; code: string; name: string };
  requestedBy: { name: string } | null;
  approvedBy: { name: string } | null;
  dispatchedBy: { name: string } | null;
  receivedBy: { name: string } | null;
  items: TransferItem[];
}

export default function TransfersPage() {
  const router = useRouter();
  const { user, activeStoreId, stores, notify } = useAppContext();

  useEffect(() => {
    if (user?.role === 'CASHIER') {
      router.replace('/');
    }
  }, [user?.role, router]);
  const [products, setProducts] = useState<Product[]>([]);
  const [crossMode, setCrossMode] = useState<'CASHIER_SUMMARY' | 'MANAGER_AVAILABILITY' | 'ADMIN_FULL'>('MANAGER_AVAILABILITY');
  const [storeAvailability, setStoreAvailability] = useState<StoreAvailability[]>([]);
  const [cashierSummary, setCashierSummary] = useState<
    Array<{ productId: string; hasStockElsewhere: boolean; totalUnitsElsewhere: number }>
  >([]);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [allStores, setAllStores] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [showCreateForm, setShowCreateForm] = useState(false);

  // Server search, filter & pagination
  const [searchText, setSearchText] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);

  const [selectedProductId, setSelectedProductId] = useState('');
  const [fromStoreId, setFromStoreId] = useState('');
  const [toStoreId, setToStoreId] = useState('');
  const [qtyRequestedUnits, setQtyRequestedUnits] = useState(15);
  const [notes, setNotes] = useState('');

  const [confirmDecision, setConfirmDecision] = useState<{
    transfer: Transfer;
    action: 'APPROVE' | 'REJECT';
  } | null>(null);
  const [dispatchTransfer, setDispatchTransfer] = useState<Transfer | null>(null);
  const [senderBatchesByProduct, setSenderBatchesByProduct] = useState<Record<string, SenderBatchRow[]>>({});
  const [dispatchOverrides, setDispatchOverrides] = useState<
    Record<string, { qty: number; manualBatchId: string }>
  >({});
  const [receiveTransfer, setReceiveTransfer] = useState<Transfer | null>(null);
  const [receiveInputs, setReceiveInputs] = useState<
    Record<string, { qty: number; note: string }>
  >({});
  const [forceCloseTransfer, setForceCloseTransfer] = useState<Transfer | null>(null);
  const [forceCloseNote, setForceCloseNote] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setConfirmDecision(null);
        setDispatchTransfer(null);
        setReceiveTransfer(null);
        setForceCloseTransfer(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (activeStoreId && activeStoreId !== 'ALL') {
      setToStoreId(activeStoreId);
    } else if (user?.role === 'CENTRAL_ADMIN') {
      setToStoreId('');
    }
    if (stores.length > 0) {
      setAllStores(stores);
    }
  }, [activeStoreId, stores, user?.role]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQ(searchText.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchText]);

  const loadData = useCallback(async () => {
    if (!user || user.role === 'CASHIER') return;
    const trQs = new URLSearchParams({ page: String(page), pageSize: '20' });
    if (activeStoreId && activeStoreId !== 'ALL') trQs.set('storeId', activeStoreId);
    if (debouncedQ) trQs.set('q', debouncedQ);
    if (statusFilter !== 'ALL') trQs.set('status', statusFilter);

    const [pRes, csRes, trRes] = await Promise.all([
      fetch('/api/products', { cache: 'no-store' }),
      fetch('/api/inventory?crossStore=true', { cache: 'no-store' }),
      fetch(`/api/transfers?${trQs.toString()}`, { cache: 'no-store' }),
    ]);
    const [pJson, csJson, trJson] = await Promise.all([pRes.json(), csRes.json(), trRes.json()]);
    setProducts(pJson.products || []);
    setCrossMode(csJson.mode || 'MANAGER_AVAILABILITY');
    setStoreAvailability(csJson.storeAvailability || []);
    setCashierSummary(csJson.availability || []);
    setTransfers(trJson.transfers || []);
    setTotal(trJson.total ?? (trJson.transfers?.length || 0));
    setTotalPages(trJson.totalPages ?? 1);
    if ((pJson.products || []).length > 0) {
      setSelectedProductId((prev) => prev || pJson.products[0].id);
    }
  }, [activeStoreId, user, debouncedQ, statusFilter, page]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const availabilityForProduct = React.useMemo(
    () =>
      storeAvailability.filter(
        (s) => s.productId === selectedProductId && s.storeId !== toStoreId && s.totalUnits > 0
      ),
    [storeAvailability, selectedProductId, toStoreId]
  );

  const cashierProdAvailability = React.useMemo(
    () => cashierSummary.find((c) => c.productId === selectedProductId),
    [cashierSummary, selectedProductId]
  );

  const handleRaiseRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!toStoreId || !fromStoreId) {
      notify({
        type: 'error',
        title: 'STORES REQUIRED',
        message: 'Select both Source and Receiving locations.',
      });
      return;
    }
    const res = await fetch('/api/transfers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fromStoreId,
        toStoreId,
        notes,
        items: [{ productId: selectedProductId, qtyRequestedUnits: Number(qtyRequestedUnits) }],
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      notify({
        type: 'error',
        title: 'TRANSFER REQUEST FAILED',
        message: json.error || 'Failed to raise transfer request',
      });
      return;
    }
    notify({
      type: 'success',
      title: `RAISED ${json.transfer.transferNumber}`,
      message: 'Waiting on Source Store Manager or Central Admin to approve.',
    });
    setNotes('');
    setFromStoreId('');
    setShowCreateForm(false);
    loadData();
  };

  const triggerSimpleAction = async (id: string, action: 'APPROVE' | 'REJECT') => {
    const res = await fetch(`/api/transfers/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    const json = await res.json();
    if (!res.ok) {
      notify({ type: 'error', title: 'ACTION FAILED', message: json.error || 'Action failed' });
      return;
    }
    notify({
      type: 'success',
      title: `TRANSFER ${json.transfer.transferNumber}`,
      message: `Updated status to ${json.transfer.status}.`,
    });
    loadData();
  };

  const openDispatchModal = async (tr: Transfer) => {
    const init: Record<string, { qty: number; manualBatchId: string }> = {};
    for (const item of tr.items) {
      init[item.id] = { qty: item.qtyRequestedUnits, manualBatchId: '' };
    }
    setDispatchOverrides(init);
    setDispatchTransfer(tr);

    // Fetch ONLY the sending store's own sellable batches for optional manual override
    const res = await fetch(`/api/inventory?storeId=${tr.fromStoreId}`, { cache: 'no-store' });
    if (res.ok) {
      const json = await res.json();
      const map: Record<string, SenderBatchRow[]> = {};
      for (const row of json.inventory || []) {
        if (!row.isSellable) continue;
        map[row.productId] = map[row.productId] || [];
        map[row.productId].push(row);
      }
      setSenderBatchesByProduct(map);
    }
  };

  const confirmDispatch = async () => {
    if (!dispatchTransfer) return;
    const res = await fetch(`/api/transfers/${dispatchTransfer.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'DISPATCH',
        items: dispatchTransfer.items.map((it) => ({
          transferItemId: it.id,
          qtyDispatchedUnits: Number(dispatchOverrides[it.id]?.qty ?? it.qtyRequestedUnits),
          manualBatchId: dispatchOverrides[it.id]?.manualBatchId || null,
        })),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      notify({ type: 'error', title: 'DISPATCH FAILED', message: json.error || 'Dispatch failed' });
      return;
    }
    notify({
      type: 'success',
      title: `DISPATCHED ${json.transfer.transferNumber}`,
      message: 'Stock is now IN_TRANSIT (locked from both stores until confirmed).',
    });
    setDispatchTransfer(null);
    loadData();
  };

  const openReceiveModal = (tr: Transfer) => {
    const init: Record<string, { qty: number; note: string }> = {};
    for (const item of tr.items) {
      init[item.id] = { qty: item.qtyDispatchedUnits, note: '' };
    }
    setReceiveInputs(init);
    setReceiveTransfer(tr);
  };

  const confirmReceive = async () => {
    if (!receiveTransfer) return;
    const res = await fetch(`/api/transfers/${receiveTransfer.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'RECEIVE',
        items: receiveTransfer.items.map((it) => ({
          transferItemId: it.id,
          qtyReceivedUnits: Number(receiveInputs[it.id]?.qty ?? it.qtyDispatchedUnits),
          discrepancyNote: receiveInputs[it.id]?.note || null,
        })),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      notify({
        type: 'error',
        title: 'RECEIPT CONFIRMATION FAILED',
        message: json.error || 'Receipt confirmation failed',
      });
      return;
    }
    notify({
      type: 'success',
      title: `CONFIRMED ${json.transfer.transferNumber} (${json.transfer.status})`,
      message: 'Destination batch stock updated & IN_TRANSIT cleared.',
    });
    setReceiveTransfer(null);
    loadData();
  };

  const confirmForceClose = async () => {
    if (!forceCloseTransfer) return;
    if (forceCloseNote.trim().length < 3) {
      notify({ type: 'error', title: 'NOTE REQUIRED', message: 'Provide a variance closure reason.' });
      return;
    }
    const res = await fetch(`/api/transfers/${forceCloseTransfer.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'FORCE_CLOSE_VARIANCE', note: forceCloseNote.trim() }),
    });
    const json = await res.json();
    if (!res.ok) {
      notify({ type: 'error', title: 'FORCE CLOSE FAILED', message: json.error });
      return;
    }
    notify({
      type: 'success',
      title: `FORCE-CLOSED ${json.transfer.transferNumber}`,
      message: 'IN_TRANSIT cleared with full transit variance logged.',
    });
    setForceCloseTransfer(null);
    setForceCloseNote('');
    loadData();
  };

  const getStageOwnerHint = (tr: Transfer) => {
    switch (tr.status) {
      case 'REQUESTED':
        return `NEXT: ${tr.fromStore.code} MANAGER / ADMIN TO APPROVE`;
      case 'APPROVED':
        return `NEXT: ${tr.fromStore.code} MANAGER / ADMIN TO DISPATCH`;
      case 'IN_TRANSIT':
        return `NEXT: ${tr.toStore.code} MANAGER / ADMIN TO RECEIVE`;
      default:
        return 'WORKFLOW COMPLETE';
    }
  };

  const canApproveOrDispatch = (tr: Transfer) =>
    user?.role === 'CENTRAL_ADMIN' ||
    (user?.role === 'STORE_MANAGER' && user?.storeId === tr.fromStoreId);

  const canReceive = (tr: Transfer) =>
    user?.role === 'CENTRAL_ADMIN' ||
    (user?.role === 'STORE_MANAGER' && user?.storeId === tr.toStoreId);

  if (user?.role === 'CASHIER') {
    return null;
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between pb-6 border-b border-black/[0.08] gap-4">
        <div>
          <div className="label-xs text-[#6b7280] mb-2">
            05 • INTER-BRANCH LOGISTICS{user?.role !== 'CENTRAL_ADMIN' && user?.storeCode ? ` • ${user.storeCode}` : ''}
          </div>
          <h1 className="text-3xl md:text-4xl font-normal tracking-tight uppercase leading-none">
            STORE STOCK TRANSFERS
          </h1>
        </div>
        <button
          type="button"
          onClick={() => setShowCreateForm((v) => !v)}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-[#1d80f2] hover:bg-[#0b2447] text-white label-xs transition-colors"
        >
          <Plus className="w-4 h-4" />
          {showCreateForm ? 'HIDE TRANSFER FORM' : 'CREATE TRANSFER'}
        </button>
      </div>

      {/* Cross-Store Lookup + Raise Request (Collapsed by default, list-first) */}
      {showCreateForm && (
      <form
        onSubmit={handleRaiseRequest}
        className="bg-white border border-black/[0.08] p-6 space-y-5"
      >
        <div className="border-b border-black/[0.06] pb-3">
          <div className="label-xs text-[#6b7280]">REQUISITION</div>
          <h2 className="text-sm font-bold uppercase tracking-tight">
            {crossMode === 'CASHIER_SUMMARY'
              ? 'CHECK STOCK AVAILABILITY ELSEWHERE'
              : 'CHECK OTHER LOCATIONS & RAISE REQUEST'}
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div>
            <label className="label-xs text-[#6b7280] block mb-1">PRODUCT NEEDED</label>
            <ProductCombobox
              products={products}
              value={selectedProductId}
              onChange={(productId) => {
                setSelectedProductId(productId);
                setFromStoreId('');
              }}
            />
          </div>
          <div>
            <label className="label-xs text-[#6b7280] block mb-1">RECEIVING STORE (TO) *</label>
            <select
              required
              value={toStoreId}
              onChange={(e) => setToStoreId(e.target.value)}
              disabled={user?.role !== 'CENTRAL_ADMIN'}
              className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs font-mono uppercase outline-none focus:border-[#1d80f2] disabled:bg-black/[0.04]"
            >
              <option value="">-- SELECT RECEIVING STORE --</option>
              {allStores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} — {s.name}
                </option>
              ))}
            </select>
          </div>
          {crossMode !== 'CASHIER_SUMMARY' && (
            <>
              <div>
                <label className="label-xs text-[#6b7280] block mb-1">SOURCE LOCATION (FROM) *</label>
                <select
                  required
                  value={fromStoreId}
                  onChange={(e) => setFromStoreId(e.target.value)}
                  className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs font-mono uppercase outline-none focus:border-[#1d80f2]"
                >
                  <option value="">-- SELECT SOURCE --</option>
                  {availabilityForProduct.map((st) => (
                    <option key={st.storeId} value={st.storeId}>
                      {st.storeCode} ({st.totalUnits} UNITS AVAIL)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label-xs text-[#6b7280] block mb-1">REQUESTED UNITS</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={qtyRequestedUnits}
                  onChange={(e) => setQtyRequestedUnits(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs font-mono outline-none focus:border-[#1d80f2]"
                />
              </div>
            </>
          )}
        </div>

        {/* Role-Safe Availability Display */}
        <div className="bg-[#f7fafd] border border-black/[0.08] p-3 text-xs flex flex-wrap items-center gap-2">
          <span className="label-xs text-[#6b7280]">AVAILABILITY ELSEWHERE:</span>
          {crossMode === 'CASHIER_SUMMARY' ? (
            <span className="font-mono text-[11px] font-semibold">
              {cashierProdAvailability?.hasStockElsewhere
                ? `YES • ${cashierProdAvailability.totalUnitsElsewhere} TOTAL UNIT(S) AVAILABLE (ASK STORE MANAGER TO RAISE TRANSFER)`
                : 'NO • NOT AVAILABLE AT OTHER LOCATIONS'}
            </span>
          ) : availabilityForProduct.length === 0 ? (
            <span className="font-mono text-[11px] text-[#6b7280] uppercase">
              NO ACTIVE NON-EXPIRED STOCK AT OTHER LOCATIONS
            </span>
          ) : (
            availabilityForProduct.map((st) => (
              <button
                key={st.storeId}
                type="button"
                onClick={() => setFromStoreId(st.storeId)}
                className={`px-2.5 py-1 border label-mono text-[11px] transition-colors ${
                  fromStoreId === st.storeId
                    ? 'bg-[#0b2447] text-white border-[#0b2447]'
                    : 'bg-white border-black/15 text-[#141414] hover:border-[#1d80f2]'
                }`}
              >
                {st.storeCode}: <b>{st.totalUnits}</b> U
              </button>
            ))
          )}
        </div>

        {crossMode !== 'CASHIER_SUMMARY' && (
          <div className="flex flex-wrap gap-3 items-center">
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="REASON / NOTES (OPTIONAL)"
              className="flex-1 min-w-[200px] px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs outline-none focus:border-[#1d80f2]"
            />
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="px-4 py-2.5 border border-black/15 hover:bg-black/5 label-xs"
            >
              CANCEL
            </button>
            <button
              type="submit"
              disabled={!fromStoreId || !toStoreId}
              className="px-5 py-2.5 bg-[#1d80f2] hover:bg-[#166ad0] disabled:opacity-50 text-white label-xs transition-colors"
            >
              RAISE TRANSFER REQUEST
            </button>
          </div>
        )}
      </form>
      )}

      {/* Transfer Pipeline Table */}
      <div className="bg-white border border-black/[0.08] overflow-x-auto">
        <div className="px-6 py-4 border-b border-black/[0.08] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="label-xs text-[#6b7280]">TRANSIT LEDGER</div>
            <h2 className="text-lg font-bold uppercase tracking-tight">
              TRANSFER PIPELINE ({total})
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#6b7280] absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="TRANSFER #, PRODUCT, STORE..."
                className="pl-8 pr-3 py-1.5 border border-black/15 bg-[#f7fafd] font-mono text-[11px] w-60 outline-none focus:border-[#1d80f2]"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="px-2.5 py-1.5 border border-black/15 bg-[#f7fafd] font-mono text-[11px] uppercase outline-none focus:border-[#1d80f2]"
            >
              <option value="ALL">ALL STATES</option>
              <option value="REQUESTED">REQUESTED</option>
              <option value="APPROVED">APPROVED</option>
              <option value="IN_TRANSIT">IN TRANSIT</option>
              <option value="RECEIVED">RECEIVED</option>
              <option value="PARTIAL_RECEIVED">PARTIAL RECEIVED</option>
              <option value="CANCELLED">CANCELLED</option>
              <option value="REJECTED">REJECTED</option>
            </select>
            {(searchText || statusFilter !== 'ALL') && (
              <button
                type="button"
                onClick={() => {
                  setSearchText('');
                  setDebouncedQ('');
                  setStatusFilter('ALL');
                  setPage(1);
                }}
                className="px-2.5 py-1.5 border border-black/15 bg-white hover:border-[#1d80f2] label-xs text-[10px]"
              >
                CLEAR
              </button>
            )}
          </div>
        </div>
        <table className="w-full text-xs">
          <thead>
            <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">TRANSFER #</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">ROUTE & ACTORS</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">ITEMS & BATCH</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">STATE</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-right">ACTION</th>
            </tr>
          </thead>
          <tbody>
            {transfers.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-10 text-center font-mono text-xs uppercase text-[#6b7280]">
                  NO TRANSFERS MATCH CURRENT FILTERS
                </td>
              </tr>
            ) : (
            transfers.map((tr) => (
              <tr key={tr.id} className="border-b border-black/[0.05] hover:bg-[#f7fafd] align-top">
                <td className="px-4 py-3">
                  <div className="font-mono font-bold text-[#0b2447]">{tr.transferNumber}</div>
                  <div className="font-mono text-[11px] text-[#6b7280]">
                    {formatIstDateTime(tr.requestedAt)}
                  </div>
                </td>
                <td className="px-4 py-3">
                  <div className="font-mono font-semibold">
                    <span>{tr.fromStore.code}</span>
                    <ArrowRight className="w-3 h-3 inline mx-1.5 text-[#6b7280]" />
                    <span>{tr.toStore.code}</span>
                  </div>
                  <div className="text-[11px] text-[#6b7280] mt-1 space-y-0.5">
                    {tr.requestedBy && <div>Req: {tr.requestedBy.name}</div>}
                    {tr.approvedBy && <div>App: {tr.approvedBy.name}</div>}
                    {tr.dispatchedBy && <div>Disp: {tr.dispatchedBy.name}</div>}
                    {tr.receivedBy && <div>Recv: {tr.receivedBy.name}</div>}
                  </div>
                </td>
                <td className="px-4 py-3 space-y-1">
                  {tr.items.map((it) => (
                    <div key={it.id} className="font-mono text-[11px]">
                      <span className="font-sans font-semibold text-[#141414]">
                        {it.product.name}
                      </span>{' '}
                      • REQ: {it.qtyRequestedUnits}
                      {it.qtyDispatchedUnits > 0 && ` • SENT: ${it.qtyDispatchedUnits}`}
                      {it.qtyReceivedUnits > 0 && ` • RECV: ${it.qtyReceivedUnits}`}
                      {it.qtyDiscrepancyUnits > 0 && (
                        <span className="text-red-700 font-semibold">
                          {' '}
                          (VAR: {it.qtyDiscrepancyUnits})
                        </span>
                      )}
                      {it.batch && (
                        <span className="ml-1.5 text-[#6b7280]">
                          [{it.batch.batchNumber}
                          {it.batch.status === 'RECALLED' ? ' • RECALLED' : ''}]
                        </span>
                      )}
                    </div>
                  ))}
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`label-mono text-[11px] px-2 py-0.5 border uppercase ${
                      tr.status === 'IN_TRANSIT'
                        ? 'bg-amber-100 text-amber-800 border-amber-300'
                        : tr.status === 'RECEIVED'
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        : tr.status === 'PARTIAL_RECEIVED'
                        ? 'bg-amber-100 text-amber-800 border-amber-300'
                        : tr.status === 'REJECTED'
                        ? 'bg-red-50 text-red-700 border-red-200'
                        : 'bg-black/[0.05] text-[#141414] border-black/10'
                    }`}
                  >
                    {tr.status}
                  </span>
                  <div className="label-mono text-[10px] text-[#6b7280] mt-1.5">
                    {getStageOwnerHint(tr)}
                  </div>
                </td>
                <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                  {tr.status === 'REQUESTED' && canApproveOrDispatch(tr) && (
                    <>
                      <button
                        onClick={() => setConfirmDecision({ transfer: tr, action: 'APPROVE' })}
                        className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#1d80f2] hover:bg-[#166ad0] text-white label-xs text-[11px]"
                      >
                        <Check className="w-3 h-3" /> APPROVE
                        {user?.role === 'CENTRAL_ADMIN' && (
                          <span className="opacity-80 text-[10px]">(ADMIN)</span>
                        )}
                      </button>
                      <button
                        onClick={() => setConfirmDecision({ transfer: tr, action: 'REJECT' })}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 label-xs text-[11px]"
                      >
                        <X className="w-3 h-3" /> REJECT
                      </button>
                    </>
                  )}
                  {tr.status === 'APPROVED' && canApproveOrDispatch(tr) && (
                    <button
                      onClick={() => openDispatchModal(tr)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#0b2447] hover:bg-[#1d80f2] text-white label-xs text-[11px]"
                    >
                      <Truck className="w-3 h-3" /> DISPATCH (FEFO)
                      {user?.role === 'CENTRAL_ADMIN' && (
                        <span className="opacity-80 text-[10px]">(ADMIN)</span>
                      )}
                    </button>
                  )}
                  {tr.status === 'IN_TRANSIT' && canReceive(tr) && (
                    <button
                      onClick={() => openReceiveModal(tr)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#1d80f2] hover:bg-[#166ad0] text-white label-xs text-[11px]"
                    >
                      <PackageCheck className="w-3 h-3" /> VERIFY & RECEIVE
                      {user?.role === 'CENTRAL_ADMIN' && (
                        <span className="opacity-80 text-[10px]">(ADMIN)</span>
                      )}
                    </button>
                  )}
                  {tr.status === 'IN_TRANSIT' && user?.role === 'CENTRAL_ADMIN' && (
                    <button
                      onClick={() => {
                        setForceCloseTransfer(tr);
                        setForceCloseNote('');
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 label-xs text-[10px]"
                    >
                      <AlertOctagon className="w-3 h-3" /> FORCE CLOSE
                    </button>
                  )}
                </td>
              </tr>
            ))
            )}
          </tbody>
        </table>
        <div className="px-6 py-3 border-t border-black/[0.08] bg-[#f7fafd] flex items-center justify-between text-xs font-mono">
          <span className="text-[#6b7280]">
            PAGE {page} OF {totalPages} • {total} TRANSFERS
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1 border border-black/15 bg-white disabled:opacity-40 hover:border-[#1d80f2] label-xs text-[10px]"
            >
              <ChevronLeft className="w-3 h-3" /> PREV
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1 border border-black/15 bg-white disabled:opacity-40 hover:border-[#1d80f2] label-xs text-[10px]"
            >
              NEXT <ChevronRight className="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>

      {/* Approve / Reject Confirmation Modal */}
      {confirmDecision && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-black/15 max-w-md w-full p-6 space-y-4 shadow-lg animate-fadeIn">
            <div className="flex justify-between items-start border-b border-black/[0.08] pb-3">
              <div>
                <div
                  className={`label-xs mb-1 ${
                    confirmDecision.action === 'APPROVE' ? 'text-[#6b7280]' : 'text-red-700'
                  }`}
                >
                  TRANSFER DECISION
                </div>
                <h3 className="text-lg font-normal uppercase tracking-tight">
                  {confirmDecision.action === 'APPROVE'
                    ? 'CONFIRM APPROVAL'
                    : 'CONFIRM REJECTION'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setConfirmDecision(null)}
                aria-label="Close"
                className="w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs text-[#6b7280] space-y-1.5">
              <div className="font-mono text-[#141414]">
                <b>{confirmDecision.transfer.transferNumber}</b> •{' '}
                {confirmDecision.transfer.fromStore.code} → {confirmDecision.transfer.toStore.code}
              </div>
              <div>
                <b>Items:</b>{' '}
                {confirmDecision.transfer.items
                  .map((it) => `${it.product.name} (${it.qtyRequestedUnits} units)`)
                  .join(', ')}
              </div>
              <p className="pt-1">
                {confirmDecision.action === 'APPROVE'
                  ? 'Approving unlocks dispatch from the sending store into IN_TRANSIT.'
                  : 'Rejecting permanently closes this transfer request.'}
              </p>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-black/[0.08]">
              <button
                type="button"
                onClick={() => setConfirmDecision(null)}
                className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
              >
                CANCEL
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = confirmDecision;
                  setConfirmDecision(null);
                  await triggerSimpleAction(target.transfer.id, target.action);
                }}
                className={`px-4 py-2 text-white label-xs ${
                  confirmDecision.action === 'APPROVE'
                    ? 'bg-[#1d80f2] hover:bg-[#166ad0]'
                    : 'bg-red-600 hover:bg-red-700'
                }`}
              >
                {confirmDecision.action === 'APPROVE' ? 'YES, APPROVE' : 'YES, REJECT'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Dispatch Modal */}
      {dispatchTransfer && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-black/15 max-w-lg w-full p-6 space-y-4 shadow-lg animate-fadeIn">
            <div className="flex justify-between items-start border-b border-black/[0.08] pb-3">
              <div>
                <div className="label-xs text-[#6b7280]">OUTBOUND DISPATCH</div>
                <h3 className="text-lg font-normal uppercase tracking-tight">
                  {dispatchTransfer.transferNumber} ({dispatchTransfer.fromStore.code} →{' '}
                  {dispatchTransfer.toStore.code})
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDispatchTransfer(null)}
                aria-label="Close"
                className="w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#6b7280]">
              Auto-FEFO picks the earliest expiring valid batch automatically, or choose a manual batch override from the sending store.
            </p>
            {dispatchTransfer.items.map((it) => {
              const senderBatches = senderBatchesByProduct[it.productId] || [];
              if (user?.role === 'CASHIER') {
    return null;
  }

  return (
                <div key={it.id} className="p-3.5 border border-black/[0.08] bg-[#f7fafd] space-y-2 text-xs">
                  <div className="font-bold uppercase tracking-tight">{it.product.name}</div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="label-xs text-[#6b7280] block mb-1">QTY TO DISPATCH</label>
                      <input
                        type="number"
                        min={1}
                        value={dispatchOverrides[it.id]?.qty ?? it.qtyRequestedUnits}
                        onChange={(e) =>
                          setDispatchOverrides({
                            ...dispatchOverrides,
                            [it.id]: {
                              ...dispatchOverrides[it.id],
                              qty: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full px-2.5 py-1.5 border border-black/15 bg-white font-mono outline-none focus:border-[#1d80f2]"
                      />
                    </div>
                    <div>
                      <label className="label-xs text-[#6b7280] block mb-1">BATCH SELECTION</label>
                      <select
                        value={dispatchOverrides[it.id]?.manualBatchId ?? ''}
                        onChange={(e) =>
                          setDispatchOverrides({
                            ...dispatchOverrides,
                            [it.id]: {
                              ...dispatchOverrides[it.id],
                              manualBatchId: e.target.value,
                            },
                          })
                        }
                        className="w-full px-2.5 py-1.5 border border-black/15 bg-white font-mono outline-none focus:border-[#1d80f2]"
                      >
                        <option value="">AUTO-FEFO</option>
                        {senderBatches.map((sb) => (
                          <option key={sb.batchId} value={sb.batchId}>
                            {sb.batch.batchNumber} ({sb.batch.expiryDate.slice(0, 7)} • {sb.qtyAvailable})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              );
            })}
            <div className="flex justify-end gap-2 pt-3 border-t border-black/[0.08]">
              <button
                onClick={() => setDispatchTransfer(null)}
                className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
              >
                CANCEL
              </button>
              <button
                onClick={confirmDispatch}
                className="px-5 py-2 bg-[#0b2447] hover:bg-[#1d80f2] text-white label-xs"
              >
                CONFIRM DISPATCH → IN_TRANSIT
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Receive Verification Modal */}
      {receiveTransfer && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-black/15 max-w-lg w-full p-6 space-y-4 shadow-lg animate-fadeIn">
            <div className="flex justify-between items-start border-b border-black/[0.08] pb-3">
              <div>
                <div className="label-xs text-[#6b7280]">INBOUND VERIFICATION</div>
                <h3 className="text-lg font-normal uppercase tracking-tight">
                  RECEIVE {receiveTransfer.transferNumber}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setReceiveTransfer(null)}
                aria-label="Close"
                className="w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {receiveTransfer.items.some((i) => i.batch?.status === 'RECALLED') && (
              <div className="p-3 bg-red-50 border border-red-200 text-red-800 text-xs">
                <b className="label-xs">RECALLED IN TRANSIT:</b> One or more batches were recalled while in transit. Receiving will clear IN_TRANSIT and immediately quarantine the stock at destination (unsellable).
              </div>
            )}
            <p className="text-xs text-[#6b7280]">
              Pre-filled with dispatched quantity. Reduce received quantity if damaged/short to auto-log <code>TRANSIT_VARIANCE</code>.
            </p>
            {receiveTransfer.items.map((it) => {
              const qtyRec = receiveInputs[it.id]?.qty ?? it.qtyDispatchedUnits;
              const variance = Math.max(0, it.qtyDispatchedUnits - qtyRec);
              if (user?.role === 'CASHIER') {
    return null;
  }

  return (
                <div key={it.id} className="p-3.5 border border-black/[0.08] bg-[#f7fafd] space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="font-bold uppercase tracking-tight">{it.product.name}</span>
                    <span className="font-mono text-[#6b7280]">
                      BATCH: {it.batch?.batchNumber} • SENT: {it.qtyDispatchedUnits}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="label-xs text-[#6b7280] block mb-1">ACTUAL QTY RECEIVED</label>
                      <input
                        type="number"
                        min={0}
                        max={it.qtyDispatchedUnits}
                        value={qtyRec}
                        onChange={(e) =>
                          setReceiveInputs({
                            ...receiveInputs,
                            [it.id]: {
                              ...receiveInputs[it.id],
                              qty: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full px-2.5 py-1.5 border border-black/15 bg-white font-mono outline-none focus:border-[#1d80f2]"
                      />
                    </div>
                    <div>
                      <label className="label-xs text-[#6b7280] block mb-1">VARIANCE NOTE</label>
                      <input
                        value={receiveInputs[it.id]?.note ?? ''}
                        onChange={(e) =>
                          setReceiveInputs({
                            ...receiveInputs,
                            [it.id]: {
                              ...receiveInputs[it.id],
                              note: e.target.value,
                            },
                          })
                        }
                        placeholder={variance > 0 ? `${variance} UNITS VARIANCE REASON` : 'OPTIONAL'}
                        className="w-full px-2.5 py-1.5 border border-black/15 bg-white outline-none focus:border-[#1d80f2]"
                      />
                    </div>
                  </div>
                </div>
              );
            })}
            <div className="flex justify-end gap-2 pt-3 border-t border-black/[0.08]">
              <button
                onClick={() => setReceiveTransfer(null)}
                className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
              >
                CANCEL
              </button>
              <button
                onClick={confirmReceive}
                className="px-5 py-2 bg-[#1d80f2] hover:bg-[#166ad0] text-white label-xs"
              >
                CONFIRM RECEIPT & UPDATE STOCK
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Force Close Lost IN_TRANSIT Modal (CENTRAL_ADMIN) */}
      {forceCloseTransfer && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-black/15 max-w-md w-full p-6 space-y-4 shadow-lg animate-fadeIn">
            <div className="flex justify-between items-start border-b border-black/[0.08] pb-3">
              <div>
                <div className="label-xs text-red-700 mb-1">EXCEPTION RESOLUTION</div>
                <h3 className="text-lg font-normal uppercase tracking-tight">
                  FORCE CLOSE {forceCloseTransfer.transferNumber}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setForceCloseTransfer(null)}
                aria-label="Close"
                className="w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs text-[#6b7280] space-y-2">
              <p className="p-3 bg-red-50 border border-red-200 text-red-700">
                Closes an unreceived shipment out of <code>IN_TRANSIT</code> with 0 received units and logs full <code>TRANSIT_VARIANCE</code>.
              </p>
              <div>
                <label className="label-xs text-[#6b7280] block mb-1">REASON *</label>
                <input
                  value={forceCloseNote}
                  onChange={(e) => setForceCloseNote(e.target.value)}
                  placeholder="E.G. LOST IN COURIER TRANSIT"
                  className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs outline-none focus:border-red-600"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-black/[0.08]">
              <button
                type="button"
                onClick={() => setForceCloseTransfer(null)}
                className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
              >
                CANCEL
              </button>
              <button
                type="button"
                onClick={confirmForceClose}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white label-xs"
              >
                CONFIRM FORCE CLOSE
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
