'use client';

import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useAppContext } from '@/components/AppShell';
import { formatIstDateTime, formatUnitsAsPackAndLoose } from '@/lib/pharmacy-math';
import {
  Plus,
  Trash2,
  ArrowRight,
  ClipboardList,
  XCircle,
  CheckSquare,
  X,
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
  defaultPtrPerPack: string;
}

interface Supplier {
  id: string;
  name: string;
}

interface PurchaseOrder {
  id: string;
  poNumber: string;
  storeId: string;
  supplierId: string;
  status: 'PENDING' | 'PARTIALLY_RECEIVED' | 'COMPLETED' | 'OVER_RECEIVED' | 'SHORT_CLOSED' | 'CANCELLED';
  priority: 'NORMAL' | 'URGENT';
  expectedDate: string | null;
  notes: string | null;
  createdAt: string;
  totalOrderedUnits: number;
  totalReceivedUnits: number;
  pendingUnits: number;
  varianceUnits: number;
  expectedTotalExclGst: number;
  fulfilledPercent: number;
  store: { code: string; name: string };
  supplier: { name: string };
  createdBy: { name: string };
  items: Array<{
    id: string;
    productId: string;
    orderedPacks: number;
    orderedUnits: number;
    receivedUnits: number;
    pendingUnits: number;
    varianceUnits: number;
    expectedPtrPerPack: string;
    product: Product;
  }>;
  purchases: Array<{ id: string; grnNumber: string }>;
}

export default function PurchaseOrdersPage() {
  const router = useRouter();
  const { activeStoreId, stores, user, notify } = useAppContext();

  const [products, setProducts] = useState<Product[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [pos, setPos] = useState<PurchaseOrder[]>([]);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [poStoreId, setPoStoreId] = useState('');
  const [poSupplierId, setPoSupplierId] = useState('');
  const [poPriority, setPoPriority] = useState<'NORMAL' | 'URGENT'>('NORMAL');
  const [poNotes, setPoNotes] = useState('');
  const [poItems, setPoItems] = useState<
    Array<{ productId: string; orderedPacks: number; expectedPtrPerPack: number }>
  >([]);
  const [submitting, setSubmitting] = useState(false);

  // Cancel / Close-Short modal state
  const [poActionModal, setPoActionModal] = useState<{
    po: PurchaseOrder;
    action: 'CANCEL' | 'CLOSE_SHORT';
  } | null>(null);
  const [poActionReason, setPoActionReason] = useState('');
  const [poActionBusy, setPoActionBusy] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPoActionModal(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (activeStoreId && activeStoreId !== 'ALL') {
      setPoStoreId(activeStoreId);
    } else if (user?.role === 'CENTRAL_ADMIN') {
      setPoStoreId('');
    }
  }, [activeStoreId, user?.role]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQ(searchText.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchText]);

  const loadData = useCallback(async () => {
    if (user?.role === 'CASHIER') return;
    const baseQs = activeStoreId && activeStoreId !== 'ALL' ? `?storeId=${activeStoreId}` : '';
    const poQs = new URLSearchParams({ page: String(page), pageSize: '20' });
    if (activeStoreId && activeStoreId !== 'ALL') poQs.set('storeId', activeStoreId);
    if (debouncedQ) poQs.set('q', debouncedQ);
    if (statusFilter !== 'ALL') poQs.set('status', statusFilter);
    if (dateFrom) poQs.set('dateFrom', dateFrom);
    if (dateTo) poQs.set('dateTo', dateTo);

    const [pRes, sRes, poRes] = await Promise.all([
      fetch('/api/products', { cache: 'no-store' }),
      fetch(`/api/suppliers${baseQs}`, { cache: 'no-store' }),
      fetch(`/api/purchase-orders?${poQs.toString()}`, { cache: 'no-store' }),
    ]);
    const [pJson, sJson, poJson] = await Promise.all([pRes.json(), sRes.json(), poRes.json()]);
    const prods: Product[] = pJson.products || [];
    const sups: Supplier[] = sJson.suppliers || [];
    setProducts(prods);
    setSuppliers(sups);
    setPos(poJson.purchaseOrders || []);
    setTotal(poJson.total ?? (poJson.purchaseOrders?.length || 0));
    setTotalPages(poJson.totalPages ?? 1);

    if (sups.length > 0) {
      setPoSupplierId((prev) => prev || sups[0].id);
    }
    if (prods.length > 0) {
      setPoItems((prev) =>
        prev.length === 0
          ? [
              {
                productId: prods[0].id,
                orderedPacks: 10,
                expectedPtrPerPack: Number(prods[0].defaultPtrPerPack),
              },
            ]
          : prev
      );
    }
  }, [activeStoreId, user?.role, debouncedQ, statusFilter, dateFrom, dateTo, page]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const addPoLine = () => {
    if (products.length === 0) return;
    const p = products[0];
    setPoItems((prev) => [
      ...prev,
      { productId: p.id, orderedPacks: 10, expectedPtrPerPack: Number(p.defaultPtrPerPack) },
    ]);
  };

  const handleCreatePo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!poStoreId) {
      notify({
        type: 'error',
        title: 'ORDERING LOCATION REQUIRED',
        message: 'Select a target store or warehouse before saving the Purchase Order.',
      });
      return;
    }
    if (poItems.length === 0) {
      notify({
        type: 'error',
        title: 'CANNOT CREATE PURCHASE ORDER',
        message: 'Add at least one product line before submitting.',
      });
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/purchase-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storeId: poStoreId,
          supplierId: poSupplierId,
          priority: poPriority,
          notes: poNotes || null,
          items: poItems,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'PO VALIDATION FAILED',
          message: json.error || 'Failed to create Purchase Order',
        });
        return;
      }
      notify({
        type: 'success',
        title: `CREATED ${json.purchaseOrder.poNumber}`,
        message: 'Open Purchases (GRN) and use "Link PO" when the supplier delivery arrives.',
      });
      setPoNotes('');
      setShowCreateForm(false);
      if (products.length > 0) {
        setPoItems([
          {
            productId: products[0].id,
            orderedPacks: 10,
            expectedPtrPerPack: Number(products[0].defaultPtrPerPack),
          },
        ]);
      } else {
        setPoItems([]);
      }
      loadData();
    } catch {
      notify({ type: 'error', title: 'NETWORK ERROR', message: 'Could not reach server.' });
    } finally {
      setSubmitting(false);
    }
  };

  const estimatedTotal = poItems.reduce(
    (sum, item) => sum + item.orderedPacks * item.expectedPtrPerPack,
    0
  );

  const handleConfirmPoAction = async () => {
    if (!poActionModal) return;
    if (poActionModal.action === 'CLOSE_SHORT' && poActionReason.trim().length < 3) {
      notify({
        type: 'error',
        title: 'REASON REQUIRED',
        message: 'Enter a short-close reason (min 3 characters).',
      });
      return;
    }
    setPoActionBusy(true);
    try {
      const res = await fetch(`/api/purchase-orders/${poActionModal.po.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: poActionModal.action,
          reason: poActionReason.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'PO ACTION FAILED',
          message: json.error || 'Could not update Purchase Order',
        });
        return;
      }
      notify({
        type: 'success',
        title:
          poActionModal.action === 'CANCEL'
            ? `CANCELLED ${poActionModal.po.poNumber}`
            : `SHORT-CLOSED ${poActionModal.po.poNumber}`,
      });
      setPoActionModal(null);
      setPoActionReason('');
      loadData();
    } finally {
      setPoActionBusy(false);
    }
  };

  if (user?.role === 'CASHIER') {
    return (
      <div className="p-8 bg-red-50 border border-red-200 text-red-800 text-xs font-mono uppercase">
        403 FORBIDDEN • PURCHASE ORDERS ARE RESTRICTED TO STORE MANAGERS & CENTRAL ADMIN
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between pb-6 border-b border-black/[0.08] gap-4">
        <div>
          <div className="label-xs text-[#6b7280] mb-2">03 • SUPPLIER PROCUREMENT</div>
          <h1 className="text-3xl md:text-4xl font-normal tracking-tight uppercase leading-none">
            PURCHASE ORDERS
          </h1>
        </div>
        <button
          onClick={() => setShowCreateForm((v) => !v)}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-[#1d80f2] hover:bg-[#166ad0] text-white label-xs transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          {showCreateForm ? 'CLOSE ADD PO' : 'ADD PURCHASE ORDER'}
        </button>
      </div>

      {showCreateForm && (
        <form
          onSubmit={handleCreatePo}
          className="bg-white border border-black/[0.08] p-6 space-y-5 animate-fadeIn"
        >
          <div className="flex items-center gap-2 border-b border-black/[0.06] pb-3">
            <ClipboardList className="w-4 h-4 text-[#1d80f2]" />
            <h2 className="text-sm font-bold uppercase tracking-tight">NEW PURCHASE ORDER</h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label className="label-xs text-[#6b7280] block mb-1">ORDERING LOCATION</label>
              <select
                required
                value={poStoreId}
                onChange={(e) => setPoStoreId(e.target.value)}
                disabled={user?.role !== 'CENTRAL_ADMIN'}
                className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs font-mono uppercase outline-none focus:border-[#1d80f2] disabled:bg-black/[0.04]"
              >
                <option value="">-- SELECT LOCATION --</option>
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label-xs text-[#6b7280] block mb-1">DISTRIBUTOR *</label>
              <select
                value={poSupplierId}
                onChange={(e) => setPoSupplierId(e.target.value)}
                className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs outline-none focus:border-[#1d80f2]"
              >
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label-xs text-[#6b7280] block mb-1">PRIORITY</label>
              <select
                value={poPriority}
                onChange={(e) => setPoPriority(e.target.value as 'NORMAL' | 'URGENT')}
                className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs font-mono uppercase outline-none focus:border-[#1d80f2]"
              >
                <option value="NORMAL">NORMAL</option>
                <option value="URGENT">URGENT</option>
              </select>
            </div>
            <div>
              <label className="label-xs text-[#6b7280] block mb-1">NOTES</label>
              <input
                value={poNotes}
                onChange={(e) => setPoNotes(e.target.value)}
                placeholder="OPTIONAL REMARKS"
                className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs outline-none focus:border-[#1d80f2]"
              />
            </div>
          </div>

          <div className="border border-black/[0.08] overflow-visible">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                  <th className="label-xs text-[#6b7280] p-2.5 text-left">PRODUCT</th>
                  <th className="label-xs text-[#6b7280] p-2.5 text-right">ORDERED PACKS</th>
                  <th className="label-xs text-[#6b7280] p-2.5 text-right">BASE UNITS</th>
                  <th className="label-xs text-[#6b7280] p-2.5 text-right">EXP. PTR/PACK</th>
                  <th className="label-xs text-[#6b7280] p-2.5 text-right">SUBTOTAL</th>
                  <th className="p-2.5 w-10"></th>
                </tr>
              </thead>
              <tbody>
                {poItems.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-6 text-center font-mono text-xs uppercase text-[#6b7280]">
                      NO PRODUCT LINES • CLICK &ldquo;+ ADD PRODUCT LINE&rdquo; BELOW
                    </td>
                  </tr>
                ) : (
                  poItems.map((row, idx) => {
                    const prod = productMap.get(row.productId);
                    const totalUnits = prod ? row.orderedPacks * prod.unitsPerPack : 0;
                    return (
                      <tr key={idx} className="border-b border-black/[0.05]">
                        <td className="p-2 min-w-[260px]">
                          <ProductCombobox
                            compact
                            products={products}
                            value={row.productId}
                            onChange={(productId) => {
                              const p = productMap.get(productId);
                              const copy = [...poItems];
                              copy[idx] = {
                                ...copy[idx],
                                productId,
                                expectedPtrPerPack: p ? Number(p.defaultPtrPerPack) : 0,
                              };
                              setPoItems(copy);
                            }}
                          />
                        </td>
                        <td className="p-2 text-right">
                          <input
                            type="number"
                            min={1}
                            value={row.orderedPacks}
                            onChange={(e) => {
                              const copy = [...poItems];
                              copy[idx].orderedPacks = Math.max(1, Number(e.target.value));
                              setPoItems(copy);
                            }}
                            className="w-20 px-2 py-1 border border-black/15 bg-[#f7fafd] font-mono text-right outline-none focus:border-[#1d80f2]"
                          />
                        </td>
                        <td className="p-2 text-right font-mono text-[#6b7280]">
                          {totalUnits} {prod?.baseUnitName ?? 'UNITS'}
                        </td>
                        <td className="p-2 text-right">
                          <input
                            type="number"
                            step="0.01"
                            min={0}
                            value={row.expectedPtrPerPack}
                            onChange={(e) => {
                              const copy = [...poItems];
                              copy[idx].expectedPtrPerPack = Number(e.target.value);
                              setPoItems(copy);
                            }}
                            className="w-24 px-2 py-1 border border-black/15 bg-[#f7fafd] font-mono text-right outline-none focus:border-[#1d80f2]"
                          />
                        </td>
                        <td className="p-2 text-right font-mono font-semibold tabular-nums">
                          ₹{(row.orderedPacks * row.expectedPtrPerPack).toFixed(2)}
                        </td>
                        <td className="p-2 text-right">
                          <button
                            type="button"
                            onClick={() => setPoItems(poItems.filter((_, i) => i !== idx))}
                            className="p-1 text-red-600 hover:text-red-800"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
            <div className="bg-[#f7fafd] px-4 py-3 border-t border-black/[0.08] flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={addPoLine}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-black/15 hover:border-[#1d80f2] label-xs text-[11px]"
              >
                <Plus className="w-3.5 h-3.5 text-[#1d80f2]" /> ADD PRODUCT LINE
              </button>
              <div className="flex items-center gap-3">
                <span className="font-mono text-xs text-[#141414]">
                  EST. VALUE (EXCL. GST): <b>₹{estimatedTotal.toFixed(2)}</b>
                </span>
                <button
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  className="px-3.5 py-2 border border-black/15 bg-white hover:bg-black/5 label-xs"
                >
                  CANCEL
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 bg-[#1d80f2] hover:bg-[#166ad0] disabled:opacity-50 text-white label-xs"
                >
                  {submitting ? 'CREATING...' : 'SAVE PURCHASE ORDER'}
                </button>
              </div>
            </div>
          </div>
        </form>
      )}

      {/* PO List Table */}
      <div className="bg-white border border-black/[0.08] overflow-x-auto">
        <div className="px-6 py-4 border-b border-black/[0.08] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="label-xs text-[#6b7280]">ORDER REGISTER • ORDERED VS RECEIVED</div>
            <h2 className="text-lg font-bold uppercase tracking-tight">
              PURCHASE ORDERS ({total})
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#6b7280] absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="PO #, DISTRIBUTOR OR PRODUCT..."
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
              <option value="ALL">ALL STATUS</option>
              <option value="PENDING">PENDING</option>
              <option value="PARTIALLY_RECEIVED">PARTIALLY RECEIVED</option>
              <option value="COMPLETED">COMPLETED</option>
              <option value="OVER_RECEIVED">OVER-RECEIVED</option>
              <option value="SHORT_CLOSED">SHORT CLOSED</option>
              <option value="CANCELLED">CANCELLED</option>
            </select>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              className="px-2.5 py-1.5 border border-black/15 bg-[#f7fafd] font-mono text-[11px] outline-none focus:border-[#1d80f2]"
            />
            <span className="font-mono text-[11px] text-[#6b7280]">TO</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              className="px-2.5 py-1.5 border border-black/15 bg-[#f7fafd] font-mono text-[11px] outline-none focus:border-[#1d80f2]"
            />
            {(searchText || statusFilter !== 'ALL' || dateFrom || dateTo) && (
              <button
                type="button"
                onClick={() => {
                  setSearchText('');
                  setDebouncedQ('');
                  setStatusFilter('ALL');
                  setDateFrom('');
                  setDateTo('');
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
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">PO # & DATE</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">LOCATION & DISTRIBUTOR</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">ITEMS & VARIANCE</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-right">EXP. VALUE</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-right">RECEIVED</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">STATUS</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-right">ACTIONS</th>
            </tr>
          </thead>
          <tbody>
            {pos.length === 0 ? (
              <tr>
                <td colSpan={7} className="p-8 text-center font-mono text-xs uppercase text-[#6b7280]">
                  NO PURCHASE ORDERS FOUND FOR THIS SCOPE
                </td>
              </tr>
            ) : (
              pos.map((po) => {
                const isOver = po.varianceUnits > 0 || po.status === 'OVER_RECEIVED';
                const canCloseOrCancel = po.status === 'PENDING' || po.status === 'PARTIALLY_RECEIVED';
                return (
                <tr key={po.id} className="border-b border-black/[0.05] hover:bg-[#f7fafd] align-top">
                  <td className="px-4 py-3">
                    <div className="font-mono font-bold text-[#0b2447]">{po.poNumber}</div>
                    <div className="font-mono text-[11px] text-[#6b7280] mt-0.5">
                      {formatIstDateTime(po.createdAt)}
                    </div>
                    {po.priority === 'URGENT' && (
                      <span className="mt-1 inline-block px-1.5 py-0.5 bg-red-50 border border-red-200 text-red-700 label-mono text-[10px] font-bold">
                        URGENT
                      </span>
                    )}
                    {po.notes && (
                      <div className="text-[11px] text-[#6b7280] mt-1 max-w-xs">{po.notes}</div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-mono font-semibold">{po.store.code}</div>
                    <div className="text-[#6b7280]">{po.supplier.name}</div>
                  </td>
                  <td className="px-4 py-3 space-y-1.5">
                    {po.items.map((it) => {
                      const ordLabel = formatUnitsAsPackAndLoose(
                        it.orderedUnits,
                        it.product.unitsPerPack,
                        it.product.baseUnitName
                      );
                      const recvLabel = formatUnitsAsPackAndLoose(
                        it.receivedUnits,
                        it.product.unitsPerPack,
                        it.product.baseUnitName
                      );
                      return (
                      <div key={it.id} className="font-mono text-[11px]">
                        <span className="font-sans font-semibold text-[#141414]">
                          {it.product.name}:
                        </span>{' '}
                        ORD <b>{it.orderedUnits} U</b> ({ordLabel}) • RECV{' '}
                        <b>{it.receivedUnits} U</b> ({recvLabel}) •{' '}
                        {it.varianceUnits > 0 ? (
                          <span className="px-1.5 py-0.5 bg-amber-100 border border-amber-300 text-amber-800 font-semibold">
                            +{it.varianceUnits} OVER
                          </span>
                        ) : it.varianceUnits < 0 ? (
                          <span className="text-amber-800 font-semibold">
                            SHORT {Math.abs(it.varianceUnits)} U
                          </span>
                        ) : (
                          <span className="text-emerald-800 font-semibold">0 EXACT</span>
                        )}
                      </div>
                      );
                    })}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                    <div className="font-semibold">₹{Number(po.expectedTotalExclGst || 0).toFixed(2)}</div>
                    <div className="text-[10px] text-[#6b7280]">EXCL. GST</div>
                  </td>
                  <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                    <div>{Math.min(100, po.fulfilledPercent)}% RECV</div>
                    {isOver && (
                      <div className="text-[10px] text-amber-800 font-semibold">
                        +{po.varianceUnits} U OVER
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`label-mono text-[11px] px-2 py-0.5 border uppercase whitespace-nowrap ${
                        po.status === 'COMPLETED'
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : po.status === 'PARTIALLY_RECEIVED' ||
                            po.status === 'OVER_RECEIVED' ||
                            po.status === 'SHORT_CLOSED'
                          ? 'bg-amber-100 text-amber-800 border-amber-300'
                          : po.status === 'CANCELLED'
                          ? 'bg-red-50 text-red-700 border-red-200'
                          : 'bg-black/[0.05] text-[#141414] border-black/10'
                      }`}
                    >
                      {po.status === 'OVER_RECEIVED'
                        ? `OVER-RECEIVED (+${po.varianceUnits})`
                        : po.status.replace('_', ' ')}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    {canCloseOrCancel && (
                      <div className="inline-flex flex-col items-end gap-1.5">
                        <button
                          onClick={() => router.push(`/purchases?linkPoId=${po.id}`)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#0b2447] hover:bg-[#1d80f2] text-white label-xs text-[10px] transition-colors whitespace-nowrap"
                        >
                          RECEIVE IN PURCHASES <ArrowRight className="w-3 h-3" />
                        </button>
                        {po.status === 'PENDING' && po.totalReceivedUnits === 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setPoActionReason('');
                              setPoActionModal({ po, action: 'CANCEL' });
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-black/15 hover:border-red-500 text-red-700 label-xs text-[10px]"
                          >
                            <XCircle className="w-3 h-3" /> CANCEL PO
                          </button>
                        )}
                        {po.status === 'PARTIALLY_RECEIVED' && (
                          <button
                            type="button"
                            onClick={() => {
                              setPoActionReason('');
                              setPoActionModal({ po, action: 'CLOSE_SHORT' });
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 label-xs text-[10px]"
                          >
                            <CheckSquare className="w-3 h-3" /> CLOSE SHORT
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
                );
              })
            )}
          </tbody>
        </table>
        <div className="px-6 py-3 border-t border-black/[0.08] bg-[#f7fafd] flex items-center justify-between text-xs font-mono">
          <span className="text-[#6b7280]">
            PAGE {page} OF {totalPages} • {total} ORDERS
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

      {/* Cancel / Close Short Modal */}
      {poActionModal && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-black/15 max-w-md w-full p-6 space-y-4 shadow-lg animate-fadeIn">
            <div className="flex justify-between items-start border-b border-black/[0.08] pb-3">
              <div>
                <div className="label-xs text-[#6b7280] mb-1">
                  PURCHASE ORDER • {poActionModal.po.poNumber}
                </div>
                <h3 className="text-lg font-normal uppercase tracking-tight">
                  {poActionModal.action === 'CANCEL'
                    ? 'CANCEL PURCHASE ORDER'
                    : 'CLOSE SHORT (RETAIN GAP)'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPoActionModal(null)}
                aria-label="Close"
                className="w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs text-[#6b7280] space-y-2.5">
              <p>
                {poActionModal.action === 'CANCEL'
                  ? `Cancel ${poActionModal.po.poNumber} permanently (0 units received).`
                  : `Close ${poActionModal.po.poNumber} short while preserving the ordered vs. received variance (${poActionModal.po.pendingUnits} units short) in the order register.`}
              </p>
              <div>
                <label className="label-xs text-[#6b7280] block mb-1">
                  {poActionModal.action === 'CLOSE_SHORT' ? 'REASON *' : 'REASON (OPTIONAL)'}
                </label>
                <input
                  value={poActionReason}
                  onChange={(e) => setPoActionReason(e.target.value)}
                  placeholder={
                    poActionModal.action === 'CLOSE_SHORT'
                      ? 'E.G. SUPPLIER OUT OF STOCK FOR REMAINING QTY'
                      : 'E.G. ORDERED WITH ALTERNATE DISTRIBUTOR'
                  }
                  className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs outline-none focus:border-[#1d80f2]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-black/[0.08]">
              <button
                type="button"
                onClick={() => setPoActionModal(null)}
                className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
              >
                BACK
              </button>
              <button
                type="button"
                disabled={poActionBusy}
                onClick={handleConfirmPoAction}
                className={`px-4 py-2 text-white label-xs disabled:opacity-50 ${
                  poActionModal.action === 'CANCEL'
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-[#0b2447] hover:bg-[#1d80f2]'
                }`}
              >
                {poActionBusy
                  ? 'UPDATING...'
                  : poActionModal.action === 'CANCEL'
                  ? 'CONFIRM CANCEL PO'
                  : 'CONFIRM CLOSE SHORT'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
