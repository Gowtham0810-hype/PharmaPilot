'use client';

import React, { useEffect, useState, useCallback, useRef, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAppContext } from '@/components/AppShell';
import { formatIstDateTime, formatUnitsAsPackAndLoose } from '@/lib/pharmacy-math';
import { ProductCombobox, type ComboboxProduct } from '@/components/ProductCombobox';
import {
  BellRing,
  Plus,
  CheckCircle2,
  XCircle,
  Search,
  UserCheck,
  UserPlus,
  X,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';

interface CustomerRecord {
  id: string;
  name: string;
  mobile: string;
}

interface ShortbookEntry {
  id: string;
  storeId: string;
  productId: string | null;
  requestedItemName: string;
  customerName: string | null;
  customerMobile: string | null;
  qtyRequested: number;
  status: 'PENDING' | 'PROCURED' | 'NOTIFIED' | 'CANCELLED';
  createdAt: string;
  procuredAt: string | null;
  notifiedAt: string | null;
  cancelledAt: string | null;
  store: { code: string; name: string };
  product: {
    sku: string;
    name: string;
    packLabel: string;
    unitsPerPack?: number | null;
    baseUnitName?: string | null;
  } | null;
  procuredPurchase: { id: string; grnNumber: string } | null;
  procuredTransfer?: { id: string; transferNumber: string } | null;
  createdBy: { id: string; name: string };
  notifiedBy: { id: string; name: string } | null;
  cancelledBy: { id: string; name: string } | null;
}

function ShortbookContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialProductId = searchParams.get('productId') || '';

  const { activeStoreId, stores, user, notify } = useAppContext();
  const [entries, setEntries] = useState<ShortbookEntry[]>([]);
  const [products, setProducts] = useState<ComboboxProduct[]>([]);
  const [statusFilter, setStatusFilter] = useState<
    'ALL' | 'PENDING' | 'PROCURED' | 'NOTIFIED' | 'CANCELLED'
  >('ALL');
  const [searchText, setSearchText] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [showLogForm, setShowLogForm] = useState(() => Boolean(initialProductId));
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const isAdmin = user?.role === 'CENTRAL_ADMIN';
  const assignedStore = stores.find((s) => s.id === user?.storeId);
  const isWarehouseUser = !isAdmin && assignedStore?.type === 'WAREHOUSE';
  const activeScopedStore = stores.find((s) => s.id === activeStoreId);

  useEffect(() => {
    if (isWarehouseUser) {
      router.replace('/');
    }
  }, [isWarehouseUser, router]);

  const [storeId, setStoreId] = useState('');
  const [selectedProductId, setSelectedProductId] = useState('');
  const [requestedItemName, setRequestedItemName] = useState('');
  const [qtyRequested, setQtyRequested] = useState(1);

  // Searchable Customer Combobox + Quick-Add (optional)
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<CustomerRecord[]>([]);
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerRecord | null>(null);
  const [showQuickAddCustomer, setShowQuickAddCustomer] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerMobile, setNewCustomerMobile] = useState('');
  const customerBoxRef = useRef<HTMLDivElement>(null);

  // Confirmation modal state
  const [confirmAction, setConfirmAction] = useState<{
    entry: ShortbookEntry;
    targetStatus: 'NOTIFIED' | 'CANCELLED';
  } | null>(null);
  const [updatingAction, setUpdatingAction] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowCustomerDropdown(false);
        setConfirmAction(null);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      if (customerBoxRef.current && !customerBoxRef.current.contains(e.target as Node)) {
        setShowCustomerDropdown(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, []);

  useEffect(() => {
    if (!isAdmin && user?.storeId) {
      setStoreId(user.storeId);
      return;
    }
    if (activeStoreId && activeStoreId !== 'ALL') {
      const selected = stores.find((s) => s.id === activeStoreId);
      setStoreId(selected?.type === 'RETAIL' ? activeStoreId : '');
    } else if (isAdmin && activeStoreId === 'ALL') {
      setStoreId('');
    }
  }, [activeStoreId, stores, isAdmin, user?.storeId]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQ(searchText.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchText]);

  const loadData = useCallback(async () => {
    if (isWarehouseUser) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(page), pageSize: '20' });
      if (isAdmin && activeScopedStore?.type === 'RETAIL') {
        qs.set('storeId', activeScopedStore.id);
      }
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (debouncedQ) qs.set('q', debouncedQ);

      const [sbRes, prodRes] = await Promise.all([
        fetch(`/api/shortbook?${qs.toString()}`, { cache: 'no-store' }),
        fetch('/api/products', { cache: 'no-store' }),
      ]);
      const [sbJson, prodJson] = await Promise.all([sbRes.json(), prodRes.json()]);
      setEntries(sbJson.entries || []);
      setTotal(sbJson.total ?? (sbJson.entries?.length || 0));
      setTotalPages(sbJson.totalPages ?? 1);
      const prods: ComboboxProduct[] = prodJson.products || [];
      setProducts(prods);
      if (initialProductId) {
        const pre = prods.find((p) => p.id === initialProductId);
        if (pre) {
          setSelectedProductId(pre.id);
          setRequestedItemName(pre.name);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [activeScopedStore, statusFilter, debouncedQ, page, isAdmin, initialProductId, isWarehouseUser]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (!storeId || !showCustomerDropdown) return;
    const timer = setTimeout(async () => {
      const res = await fetch(
        `/api/customers?storeId=${storeId}&q=${encodeURIComponent(customerQuery)}`,
        { cache: 'no-store' }
      );
      if (res.ok) {
        const json = await res.json();
        setCustomerResults(json.customers || []);
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [storeId, customerQuery, showCustomerDropdown]);

  const handleQuickAddCustomer = async () => {
    if (isAdmin && !storeId) {
      notify({
        type: 'error',
        title: 'STORE REQUIRED',
        message: 'Select a store first before adding a store customer.',
      });
      return;
    }
    if (newCustomerName.trim().length < 2 || newCustomerMobile.trim().length < 8) {
      notify({
        type: 'error',
        title: 'INVALID CUSTOMER DETAILS',
        message: 'Enter customer name (min 2 chars) and mobile (min 8 digits).',
      });
      return;
    }
    const res = await fetch('/api/customers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(isAdmin ? { storeId } : {}),
        name: newCustomerName.trim(),
        mobile: newCustomerMobile.trim(),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      notify({ type: 'error', title: 'COULD NOT ADD CUSTOMER', message: json.error });
      return;
    }
    setSelectedCustomer(json.customer);
    setShowQuickAddCustomer(false);
    setShowCustomerDropdown(false);
    setCustomerQuery('');
    setNewCustomerName('');
    setNewCustomerMobile('');
    notify({
      type: 'success',
      title: `CUSTOMER READY: ${json.customer.name.toUpperCase()}`,
      message: `Mobile: ${json.customer.mobile}`,
    });
  };

  const handleSelectCatalogProduct = (pid: string) => {
    setSelectedProductId(pid);
    const match = products.find((p) => p.id === pid);
    if (match) {
      setRequestedItemName(match.name);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAdmin && !storeId) {
      notify({
        type: 'error',
        title: 'STORE SELECTION REQUIRED',
        message: 'Select an explicit store before logging a shortbook request.',
      });
      return;
    }
    if (!requestedItemName.trim()) {
      notify({
        type: 'error',
        title: 'MEDICINE NAME REQUIRED',
        message: 'Enter or select the requested medicine name.',
      });
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/shortbook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(isAdmin ? { storeId } : {}),
          productId: selectedProductId || null,
          requestedItemName: requestedItemName.trim(),
          customerName: selectedCustomer?.name ?? null,
          customerMobile: selectedCustomer?.mobile ?? null,
          qtyRequested: Number(qtyRequested),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'SHORTBOOK SAVE FAILED',
          message: json.error || 'Could not log shortbook request',
        });
        return;
      }
      notify({
        type: 'success',
        title: 'SHORTBOOK ALERT LOGGED',
        message: selectedCustomer
          ? `Reminder saved for ${selectedCustomer.name} (${requestedItemName.trim()}).`
          : `Demand alert saved for ${requestedItemName.trim()}.`,
      });
      setSelectedProductId('');
      setRequestedItemName('');
      setSelectedCustomer(null);
      setCustomerQuery('');
      setQtyRequested(1);
      setShowLogForm(false);
      setStatusFilter('ALL');
      setPage(1);
      loadData();
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmAction = async () => {
    if (!confirmAction) return;
    setUpdatingAction(true);
    try {
      const res = await fetch(`/api/shortbook/${confirmAction.entry.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: confirmAction.targetStatus }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'STATUS UPDATE FAILED',
          message: json.error || 'Could not update shortbook entry',
        });
        return;
      }
      notify({
        type: 'success',
        title: `SHORTBOOK MARKED ${confirmAction.targetStatus}`,
      });
      setConfirmAction(null);
      loadData();
    } finally {
      setUpdatingAction(false);
    }
  };

  const statusBadge = (status: ShortbookEntry['status']) => {
    if (status === 'NOTIFIED') return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    if (status === 'PROCURED') return 'bg-[#eef4fb] text-[#0b2447] border-[#1d80f2]';
    if (status === 'CANCELLED') return 'bg-red-50 text-red-700 border-red-200';
    return 'bg-amber-100 text-amber-800 border-amber-300';
  };

  const retailStores = stores.filter((s) => s.type === 'RETAIL');

  if (isWarehouseUser) {
    return null;
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between pb-6 border-b border-black/[0.08] gap-4">
        <div>
          <div className="label-xs text-[#6b7280] mb-2">
            07 • PROCUREMENT & CUSTOMER REMINDERS
          </div>
          <h1 className="text-3xl md:text-4xl font-normal tracking-tight uppercase leading-none">
            SHORTBOOK ALERTS
          </h1>
        </div>
        <button
          type="button"
          onClick={() => setShowLogForm((v) => !v)}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-[#1d80f2] hover:bg-[#0b2447] text-white label-xs transition-colors"
        >
          {showLogForm ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
          {showLogForm ? 'CLOSE SHORTBOOK FORM' : 'LOG SHORTBOOK'}
        </button>
      </div>

      {/* Collapsible New Shortbook Entry Form */}
      {showLogForm && (
        <form
          onSubmit={handleCreate}
          className="bg-white border border-black/[0.08] p-5 space-y-4 animate-fadeIn"
        >
          <div className="border-b border-black/[0.06] pb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Plus className="w-4 h-4 text-[#1d80f2]" />
              <h2 className="text-sm font-bold uppercase tracking-tight">LOG SHORTBOOK ALERT</h2>
            </div>
            <button
              type="button"
              onClick={() => setShowLogForm(false)}
              className="w-7 h-7 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              aria-label="Close"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {isAdmin ? (
            <div>
              <label className="label-xs text-[#6b7280] block mb-1">REQUESTING STORE *</label>
              <select
                value={storeId}
                onChange={(e) => {
                  setStoreId(e.target.value);
                  setSelectedCustomer(null);
                }}
                required
                className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] font-mono text-xs uppercase outline-none focus:border-[#1d80f2]"
              >
                <option value="">-- SELECT STORE --</option>
                {retailStores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} • {s.name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="font-mono text-[11px] bg-[#f7fafd] border border-black/[0.08] px-3 py-2 text-[#0b2447]">
              STORE: <b>{user?.storeCode}</b> ({user?.storeName})
            </div>
          )}

          <div>
            <label className="label-xs text-[#6b7280] block mb-1">
              LINK CATALOG PRODUCT (OPTIONAL)
            </label>
            <ProductCombobox
              products={products}
              value={selectedProductId}
              onChange={handleSelectCatalogProduct}
              placeholder="SEARCH EXISTING SKU OR LEAVE BLANK..."
            />
          </div>

          <div>
            <label className="label-xs text-[#6b7280] block mb-1">REQUESTED ITEM NAME *</label>
            <input
              value={requestedItemName}
              onChange={(e) => setRequestedItemName(e.target.value)}
              placeholder="E.G. AZITHRAL 500 / CUSTOM INSULIN PEN"
              required
              className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs outline-none focus:border-[#1d80f2]"
            />
          </div>

          {/* Searchable Customer Combobox + Quick-Add (Optional) */}
          <div ref={customerBoxRef} className="relative">
            <label className="label-xs text-[#6b7280] block mb-1">
              CUSTOMER (OPTIONAL FOR DEMAND-ONLY)
            </label>
            {selectedCustomer ? (
              <div className="flex items-center justify-between px-3 py-2 border border-[#1d80f2] bg-[#eef4fb] text-xs">
                <span className="flex items-center gap-1.5 font-mono font-semibold text-[#0b2447]">
                  <UserCheck className="w-3.5 h-3.5 text-[#1d80f2]" />
                  {selectedCustomer.name} • {selectedCustomer.mobile}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedCustomer(null)}
                  className="text-[#0b2447] hover:text-red-700"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <div>
                <div className="flex items-center gap-2 px-3 py-2 border border-black/15 bg-[#f7fafd] focus-within:border-[#1d80f2]">
                  <Search className="w-3.5 h-3.5 text-[#6b7280]" />
                  <input
                    value={customerQuery}
                    onFocus={() => setShowCustomerDropdown(true)}
                    onChange={(e) => {
                      setCustomerQuery(e.target.value);
                      setShowCustomerDropdown(true);
                    }}
                    placeholder="SEARCH CUSTOMER OR LEAVE BLANK..."
                    className="w-full bg-transparent text-xs outline-none"
                  />
                </div>
                {showCustomerDropdown && (
                  <div className="absolute z-30 left-0 right-0 mt-1 bg-white border border-black/15 shadow-lg max-h-56 overflow-auto">
                    {customerResults.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setSelectedCustomer(c);
                          setShowCustomerDropdown(false);
                          setShowQuickAddCustomer(false);
                        }}
                        className="w-full text-left px-3 py-2 hover:bg-[#eef4fb] text-xs flex justify-between border-b border-black/[0.04]"
                      >
                        <span className="font-semibold uppercase">{c.name}</span>
                        <span className="font-mono text-[#6b7280]">{c.mobile}</span>
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        setShowQuickAddCustomer(true);
                        if (/^\d+$/.test(customerQuery.trim())) {
                          setNewCustomerMobile(customerQuery.trim());
                          setNewCustomerName('');
                        } else {
                          setNewCustomerName(customerQuery.trim());
                          setNewCustomerMobile('');
                        }
                      }}
                      className="w-full text-left px-3 py-2 bg-[#f7fafd] hover:bg-[#eef4fb] text-[#0b2447] label-xs text-[11px] flex items-center gap-1.5"
                    >
                      <UserPlus className="w-3.5 h-3.5 text-[#1d80f2]" />
                      + ADD NEW CUSTOMER
                    </button>
                  </div>
                )}
              </div>
            )}

            {showQuickAddCustomer && !selectedCustomer && (
              <div className="mt-2 p-3 bg-[#f7fafd] border border-[#1d80f2]/40 space-y-2">
                <div className="label-xs text-[10px] text-[#0b2447]">QUICK-ADD STORE CUSTOMER</div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={newCustomerName}
                    onChange={(e) => setNewCustomerName(e.target.value)}
                    placeholder="Customer Name"
                    className="px-2.5 py-1.5 border border-black/15 bg-white text-xs outline-none focus:border-[#1d80f2]"
                  />
                  <input
                    value={newCustomerMobile}
                    onChange={(e) => setNewCustomerMobile(e.target.value)}
                    placeholder="Mobile (10 digits)"
                    className="px-2.5 py-1.5 border border-black/15 bg-white font-mono text-xs outline-none focus:border-[#1d80f2]"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowQuickAddCustomer(false)}
                    className="px-2.5 py-1 border border-black/15 bg-white label-xs text-[10px]"
                  >
                    CANCEL
                  </button>
                  <button
                    type="button"
                    onClick={handleQuickAddCustomer}
                    className="px-2.5 py-1 bg-[#1d80f2] text-white label-xs text-[10px]"
                  >
                    SAVE CUSTOMER
                  </button>
                </div>
              </div>
            )}
          </div>

          <div>
            <label className="label-xs text-[#6b7280] block mb-1">QTY REQUESTED (UNITS) *</label>
            <input
              type="number"
              min={1}
              value={qtyRequested}
              onChange={(e) =>
                setQtyRequested(Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 1)
              }
              required
              className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] font-mono text-xs outline-none focus:border-[#1d80f2]"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full sm:w-auto px-6 py-2.5 bg-[#1d80f2] hover:bg-[#0b2447] disabled:opacity-50 text-white label-xs transition-colors"
          >
            {submitting ? 'SAVING ALERT...' : 'SAVE SHORTBOOK ALERT'}
          </button>
        </form>
      )}

      {/* List-first Shortbook Register Table */}
      <div className="bg-white border border-black/[0.08] overflow-x-auto">
        <div className="px-5 py-3.5 border-b border-black/[0.08] bg-[#f7fafd] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(['ALL', 'PENDING', 'PROCURED', 'NOTIFIED', 'CANCELLED'] as const).map(
              (s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    setStatusFilter(s);
                    setPage(1);
                  }}
                  className={`px-2.5 py-1.5 label-xs text-[10px] border transition-colors ${
                    statusFilter === s
                      ? 'bg-[#0b2447] text-white border-[#0b2447]'
                      : 'bg-white text-[#141414] border-black/[0.08] hover:border-black/25'
                  }`}
                >
                  {s}
                </button>
              )
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#6b7280] absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="SEARCH PRODUCT, CUSTOMER, MOBILE..."
                className="pl-8 pr-3 py-1.5 border border-black/15 bg-white font-mono text-[11px] w-64 outline-none focus:border-[#1d80f2]"
              />
            </div>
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
        {loading ? (
          <div className="p-12 text-center font-mono text-xs uppercase text-[#6b7280]">
            LOADING SHORTBOOK ALERTS...
          </div>
        ) : entries.length === 0 ? (
          <div className="p-12 text-center font-mono text-xs uppercase text-[#6b7280]">
            NO SHORTBOOK ENTRIES MATCH CURRENT FILTERS
          </div>
        ) : (
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-left">STORE & AUDIT</th>
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-left">REQUESTED ITEM</th>
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-left">CUSTOMER</th>
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-right">QTY</th>
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-left">STATUS</th>
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-right">ACTIONS</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr key={entry.id} className="border-b border-black/[0.05] hover:bg-[#f7fafd]">
                    <td className="px-4 py-3 align-top">
                      <div className="font-mono font-semibold text-[#0b2447]">
                        {entry.store.code}
                      </div>
                      <div className="font-mono text-[10px] text-[#6b7280] mt-0.5 space-y-0.5">
                        <div>
                          LOGGED: {entry.createdBy.name.split(' ')[0]} •{' '}
                          {formatIstDateTime(entry.createdAt)}
                        </div>
                        {entry.procuredAt && (
                          <div className="text-[#1d80f2]">
                            ARRIVED: {formatIstDateTime(entry.procuredAt)}
                          </div>
                        )}
                        {entry.notifiedBy && entry.notifiedAt && (
                          <div className="text-emerald-800">
                            NOTIFIED: {entry.notifiedBy.name.split(' ')[0]} •{' '}
                            {formatIstDateTime(entry.notifiedAt)}
                          </div>
                        )}
                        {entry.cancelledBy && entry.cancelledAt && (
                          <div className="text-red-700">
                            CANCELLED: {entry.cancelledBy.name.split(' ')[0]} •{' '}
                            {formatIstDateTime(entry.cancelledAt)}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 align-top">
                      <div className="font-bold uppercase tracking-tight flex items-center gap-1.5 flex-wrap">
                        <span>{entry.requestedItemName}</span>
                        {!entry.product && (
                          <span className="label-mono text-[9px] px-1.5 py-0.5 bg-amber-100 text-amber-800 border border-amber-300">
                            NOT IN CATALOG
                          </span>
                        )}
                      </div>
                      {entry.product && (
                        <div className="font-mono text-[11px] text-[#6b7280]">
                          {entry.product.sku} • {entry.product.packLabel}
                        </div>
                      )}
                      {entry.procuredPurchase && (
                        <div className="font-mono text-[10px] text-[#1d80f2] mt-0.5">
                          GRN: {entry.procuredPurchase.grnNumber}
                        </div>
                      )}
                      {entry.procuredTransfer && (
                        <div className="font-mono text-[10px] text-[#1d80f2] mt-0.5">
                          TRANSFER: {entry.procuredTransfer.transferNumber}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 align-top">
                      {entry.customerName && entry.customerMobile ? (
                        <div className="space-y-0.5">
                          <div className="font-medium">{entry.customerName}</div>
                          <div className="font-mono text-[11px] text-[#6b7280]">
                            {entry.customerMobile}
                          </div>
                        </div>
                      ) : (
                        <span className="font-mono text-[11px] text-[#8e8e8e]">
                          STOCK DEMAND ONLY
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 align-top text-right font-mono font-semibold tabular-nums">
                      <div>
                        {entry.qtyRequested} {entry.product?.baseUnitName || 'Unit'}(s)
                      </div>
                      {entry.product?.unitsPerPack && entry.product.unitsPerPack > 1 && (
                        <div className="text-[10px] font-normal text-[#6b7280]">
                          {formatUnitsAsPackAndLoose(
                            entry.qtyRequested,
                            entry.product.unitsPerPack,
                            entry.product.baseUnitName || 'Unit'
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 align-top">
                      <span
                        className={`label-mono text-[10px] px-2 py-0.5 border uppercase ${statusBadge(
                          entry.status
                        )}`}
                      >
                        {entry.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 align-top text-right">
                      <div className="inline-flex flex-col items-end gap-1.5">
                        {entry.status === 'PROCURED' && entry.customerMobile && (
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmAction({ entry, targetStatus: 'NOTIFIED' })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#1d80f2] hover:bg-[#0b2447] text-white label-xs text-[10px]"
                          >
                            <CheckCircle2 className="w-3 h-3" /> MARK CUSTOMER NOTIFIED
                          </button>
                        )}
                        {(entry.status === 'PENDING' || entry.status === 'PROCURED') && (
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmAction({ entry, targetStatus: 'CANCELLED' })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-black/15 hover:border-red-500 text-red-700 label-xs text-[10px]"
                          >
                            <XCircle className="w-3 h-3" /> CANCEL
                          </button>
                        )}
                        {(entry.status === 'NOTIFIED' || entry.status === 'CANCELLED') && (
                          <span className="font-mono text-[10px] text-[#8e8e8e] uppercase">
                            CLOSED
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        <div className="px-5 py-3 border-t border-black/[0.08] bg-[#f7fafd] flex items-center justify-between text-xs font-mono">
          <span className="text-[#6b7280]">
            PAGE {page} OF {totalPages} • {total} ENTRIES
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

      {/* Confirmation Modal */}
      {confirmAction && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-black/15 max-w-md w-full p-6 space-y-4 shadow-lg animate-fadeIn">
            <div className="flex justify-between items-start border-b border-black/[0.08] pb-3">
              <div>
                <div className="label-xs text-[#6b7280] mb-1">SHORTBOOK ACTION</div>
                <h3 className="text-lg font-normal uppercase tracking-tight">
                  {confirmAction.targetStatus === 'NOTIFIED'
                    ? 'CONFIRM CUSTOMER NOTIFIED'
                    : 'CONFIRM CANCEL SHORTBOOK'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                aria-label="Close"
                className="w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs text-[#6b7280] space-y-2">
              <div className="font-mono text-[#141414] bg-[#f7fafd] border border-black/[0.08] p-3">
                <div>
                  ITEM: <b>{confirmAction.entry.requestedItemName}</b> (
                  {confirmAction.entry.qtyRequested} U)
                </div>
                {confirmAction.entry.customerName && (
                  <div className="mt-1">
                    CUSTOMER: <b>{confirmAction.entry.customerName}</b> (
                    {confirmAction.entry.customerMobile})
                  </div>
                )}
              </div>
              {confirmAction.targetStatus === 'NOTIFIED' && (
                <p>
                  This closes the reminder by recording that the customer has been informed that
                  stock arrived.
                </p>
              )}
              {confirmAction.targetStatus === 'CANCELLED' && (
                <p className="text-red-700 bg-red-50 border border-red-200 p-2.5">
                  Cancelling closes this shortbook alert permanently and removes it from procurement
                  reminders.
                </p>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-black/[0.08]">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
              >
                KEEP AS {confirmAction.entry.status}
              </button>
              <button
                type="button"
                disabled={updatingAction}
                onClick={handleConfirmAction}
                className={`px-4 py-2 text-white label-xs disabled:opacity-50 ${
                  confirmAction.targetStatus === 'CANCELLED'
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-[#1d80f2] hover:bg-[#0b2447]'
                }`}
              >
                {updatingAction
                  ? 'UPDATING...'
                  : confirmAction.targetStatus === 'NOTIFIED'
                  ? 'CONFIRM NOTIFIED'
                  : 'CONFIRM CANCEL'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function ShortbookPage() {
  return (
    <Suspense
      fallback={
        <div className="py-20 text-center font-mono text-xs uppercase text-[#6b7280]">
          LOADING SHORTBOOK ALERTS...
        </div>
      }
    >
      <ShortbookContent />
    </Suspense>
  );
}
