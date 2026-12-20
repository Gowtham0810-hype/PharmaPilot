'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { useAppContext } from '@/components/AppShell';
import { formatIstDateTime } from '@/lib/pharmacy-math';

function formatStripBreakdownOnly(
  qtyUnits: number,
  unitsPerPack: number | null | undefined,
  baseUnitName = 'Tablet'
): string | null {
  if (!unitsPerPack || unitsPerPack <= 1 || qtyUnits <= 0) return null;
  const packWord = /tablet|capsule/i.test(baseUnitName) ? 'Strip' : 'Pack';
  const packs = Math.floor(qtyUnits / unitsPerPack);
  const loose = qtyUnits % unitsPerPack;
  if (packs > 0 && loose > 0) {
    return `${packs} ${packWord}${packs === 1 ? '' : 's'} + ${loose} ${baseUnitName}(s)`;
  }
  if (packs > 0) {
    return `${packs} ${packWord}${packs === 1 ? '' : 's'}`;
  }
  return null;
}
import {
  Search,
  ShieldAlert,
  GitBranch,
  X,
  RotateCcw,
  Trash2,
  SlidersHorizontal,
  PauseCircle,
  PlayCircle,
  Save,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';

interface InventoryRow {
  id: string;
  storeId?: string;
  batchId: string;
  productId: string;
  qtyAvailable: number;
  qtyExpiredWrittenOff?: number;
  isLocalQuarantined: boolean;
  localQuarantineNote: string | null;
  localQuarantinedAt?: string | null;
  localQuarantinedBy?: { id: string; name: string } | null;
  isExpired: boolean;
  isNearExpiry: boolean;
  isRecalled: boolean;
  isSellable: boolean;
  sellableUnits: number;
  expiredUnits: number;
  quarantinedUnits: number;
  store?: { id: string; code: string; name: string; type: string };
  product: {
    sku: string;
    name: string;
    packLabel: string;
    unitsPerPack?: number | null;
    baseUnitName: string;
  };
  batch: {
    id: string;
    batchNumber: string;
    expiryDate: string;
    status: string;
    costPerUnit?: string | null;
    mrpPerPack: string;
    supplier?: { name: string };
  };
}

interface BatchListItem {
  id: string;
  batchNumber: string;
  expiryDate: string;
  status: 'ACTIVE' | 'RECALLED';
  recallReason: string | null;
  product: { sku: string; name: string; baseUnitName: string };
  supplier: { name: string };
  originPurchase: { grnNumber: string; supplierBillNo: string; billDate: string };
  storeInventory: Array<{ qtyAvailable: number; store: { code: string; name: string } }>;
}

interface BatchTraceDetail {
  id: string;
  batchNumber: string;
  expiryDate: string;
  status: 'ACTIVE' | 'RECALLED';
  recallReason: string | null;
  recalledAt?: string | null;
  recalledBy?: { name: string } | null;
  ptrPerPack: string | null;
  mrpPerPack: string;
  costPerUnit: string | null;
  product: { name: string; sku: string; baseUnitName: string };
  supplier: { name: string; phone: string; gstin: string };
  originPurchase: {
    grnNumber: string;
    supplierBillNo: string;
    billDate: string;
    store: { code: string; name: string };
    purchaseOrder: { poNumber: string } | null;
  };
  storeInventory: Array<{
    qtyAvailable: number;
    isLocalQuarantined?: boolean;
    localQuarantineNote?: string | null;
    localQuarantinedAt?: string | null;
    localQuarantinedBy?: { id: string; name: string } | null;
    store: { code: string; name: string };
  }>;
  transferItems: Array<{
    id: string;
    qtyDispatchedUnits: number;
    qtyReceivedUnits: number;
    transfer: {
      transferNumber: string;
      status: string;
      fromStore: { code: string };
      toStore: { code: string };
    };
  }>;
  saleItems: Array<{
    id: string;
    qtyUnits: number;
    sale: {
      billNumber: string;
      createdAt: string;
      store: { code: string };
      customer: { name: string; mobile: string } | null;
    };
  }>;
  stockLedger: Array<{
    id: string;
    movementType: string;
    qtyDelta: number;
    balanceAfter: number;
    notes: string | null;
    createdAt: string;
    store: { code: string };
    createdBy: { name: string };
  }>;
}

interface StoreSettingRow {
  id: string;
  storeId: string;
  productId: string;
  minQtyUnits: number;
  maxQtyUnits: number;
  store: { id: string; code: string; name: string; type: string };
  product: {
    id: string;
    sku: string;
    name: string;
    packLabel: string;
    unitsPerPack: number;
    baseUnitName: string;
  };
}

export default function InventoryAndRecallPage() {
  const { activeStoreId, stores, user, notify } = useAppContext();
  const [tab, setTab] = useState<'stock' | 'trace' | 'minmax'>('stock');
  const [inventory, setInventory] = useState<InventoryRow[]>([]);
  const [batches, setBatches] = useState<BatchListItem[]>([]);
  const [traceDetail, setTraceDetail] = useState<BatchTraceDetail | null>(null);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [traceDateFrom, setTraceDateFrom] = useState('');
  const [traceDateTo, setTraceDateTo] = useState('');
  const [tracePage, setTracePage] = useState(1);
  const [traceTotal, setTraceTotal] = useState(0);
  const [traceTotalPages, setTraceTotalPages] = useState(1);
  const [showDepleted, setShowDepleted] = useState(false);

  // Global Recall / Release state (CENTRAL_ADMIN only)
  const [recallReason, setRecallReason] = useState('');
  const [confirmRecallBatch, setConfirmRecallBatch] = useState<BatchTraceDetail | null>(null);
  const [recalling, setRecalling] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [recallResult, setRecallResult] = useState<{
    quarantinedStores: Array<{ storeCode: string; storeName: string; quarantinedUnits: number }>;
    inTransitShipments: Array<{
      transferNumber: string;
      fromStoreCode: string;
      toStoreCode: string;
      qtyInTransitUnits: number;
    }>;
    affectedSales: Array<{
      billNumber: string;
      storeCode: string;
      customerName: string;
      customerMobile: string;
      qtySoldUnits: number;
    }>;
  } | null>(null);

  // Store-level actions (STORE_MANAGER & CENTRAL_ADMIN)
  const [writeOffRow, setWriteOffRow] = useState<InventoryRow | null>(null);
  const [writeOffNotes, setWriteOffNotes] = useState('');
  const [adjustRow, setAdjustRow] = useState<InventoryRow | null>(null);
  const [adjustDelta, setAdjustDelta] = useState<string>('0');
  const [adjustReason, setAdjustReason] = useState('');
  const [quarantineRow, setQuarantineRow] = useState<InventoryRow | null>(null);
  const [quarantineNote, setQuarantineNote] = useState('');
  const [actionBusy, setActionBusy] = useState(false);

  // Min-Max Thresholds tab
  const [minMaxStoreId, setMinMaxStoreId] = useState<string>('');
  const [settings, setSettings] = useState<StoreSettingRow[]>([]);
  const [draftThresholds, setDraftThresholds] = useState<
    Record<string, { minQtyUnits: number; maxQtyUnits: number }>
  >({});
  const [savingThresholdId, setSavingThresholdId] = useState<string | null>(null);

  const isAdmin = user?.role === 'CENTRAL_ADMIN';
  const isCashier = user?.role === 'CASHIER';
  const canManageStock = user?.role === 'CENTRAL_ADMIN' || user?.role === 'STORE_MANAGER';

  useEffect(() => {
    if (activeStoreId && activeStoreId !== 'ALL') {
      setMinMaxStoreId(activeStoreId);
    } else if (!isAdmin && user?.storeId) {
      setMinMaxStoreId(user.storeId);
    } else if (activeStoreId === 'ALL' && isAdmin) {
      setMinMaxStoreId('');
    }
  }, [activeStoreId, isAdmin, user?.storeId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setConfirmRecallBatch(null);
        setWriteOffRow(null);
        setAdjustRow(null);
        setQuarantineRow(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setTracePage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [search]);

  const loadData = useCallback(async () => {
    const qs = activeStoreId && activeStoreId !== 'ALL' ? `storeId=${activeStoreId}&` : '';
    const invPromise = fetch(`/api/inventory?${qs}q=${encodeURIComponent(debouncedSearch)}`, {
      cache: 'no-store',
    });
    const traceQs = new URLSearchParams({ page: String(tracePage), pageSize: '20' });
    if (debouncedSearch) traceQs.set('q', debouncedSearch);
    if (traceDateFrom) traceQs.set('dateFrom', traceDateFrom);
    if (traceDateTo) traceQs.set('dateTo', traceDateTo);

    const batchPromise = !isCashier
      ? fetch(`/api/batches/trace?${traceQs.toString()}`, { cache: 'no-store' })
      : Promise.resolve(null);
    const [invRes, batchRes] = await Promise.all([invPromise, batchPromise]);
    const invJson = await invRes.json();
    setInventory(invJson.inventory || []);
    if (batchRes && batchRes.ok) {
      const batchJson = await batchRes.json();
      setBatches(batchJson.batches || []);
      setTraceTotal(batchJson.total ?? (batchJson.batches?.length || 0));
      setTraceTotalPages(batchJson.totalPages ?? 1);
    } else {
      setBatches([]);
      setTraceTotal(0);
      setTraceTotalPages(1);
    }
  }, [activeStoreId, debouncedSearch, isCashier, tracePage, traceDateFrom, traceDateTo]);

  const loadMinMaxSettings = useCallback(async () => {
    if (!canManageStock) return;
    if (isAdmin && !minMaxStoreId) {
      setSettings([]);
      return;
    }
    const qs = minMaxStoreId ? `?storeId=${minMaxStoreId}` : '';
    const res = await fetch(`/api/store-settings${qs}`, { cache: 'no-store' });
    if (!res.ok) {
      setSettings([]);
      return;
    }
    const json = await res.json();
    const rows: StoreSettingRow[] = json.settings || [];
    setSettings(rows);
    const drafts: Record<string, { minQtyUnits: number; maxQtyUnits: number }> = {};
    for (const s of rows) {
      drafts[`${s.storeId}:${s.productId}`] = {
        minQtyUnits: s.minQtyUnits,
        maxQtyUnits: s.maxQtyUnits,
      };
    }
    setDraftThresholds(drafts);
  }, [canManageStock, isAdmin, minMaxStoreId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (tab === 'minmax') {
      loadMinMaxSettings();
    }
  }, [tab, loadMinMaxSettings]);

  const inspectBatch = async (batchId: string) => {
    setRecallResult(null);
    setTab('trace');
    const res = await fetch(`/api/batches/trace?batchId=${batchId}`, { cache: 'no-store' });
    const json = await res.json();
    if (!res.ok) {
      notify({
        type: 'error',
        title: 'BATCH TRACE FAILED',
        message: json.error || 'Failed to load batch trace',
      });
      return;
    }
    setTraceDetail(json.trace);
  };

  const triggerRecall = async (batchId: string) => {
    const reasonToUse = recallReason.trim();
    if (reasonToUse.length < 3) {
      notify({
        type: 'error',
        title: 'RECALL REASON REQUIRED',
        message: 'Enter a brief reason (min 3 characters) before recalling a batch.',
      });
      return;
    }
    setRecalling(true);
    try {
      const res = await fetch(`/api/batches/${batchId}/recall`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reasonToUse }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'BATCH RECALL FAILED',
          message: json.error || 'Failed to recall batch',
        });
        return;
      }
      setConfirmRecallBatch(null);
      setRecallResult({
        quarantinedStores: json.quarantinedStores || [],
        inTransitShipments: json.inTransitShipments || [],
        affectedSales: json.affectedSales || [],
      });
      setRecallReason('');
      notify({
        type: 'success',
        title: `BATCH QUARANTINED (${json.recalledBatch.batchNumber})`,
        message: `Blocked globally across stores. ${(json.affectedSales || []).length} dispensed bill(s) traced.`,
      });
      await inspectBatch(batchId);
      loadData();
    } finally {
      setRecalling(false);
    }
  };

  const handleReleaseRecall = async (batchId: string) => {
    setReleasing(true);
    try {
      const res = await fetch(`/api/batches/${batchId}/release`, { method: 'POST' });
      const json = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'RELEASE FAILED',
          message: json.error || 'Could not release batch from recall',
        });
        return;
      }
      notify({
        type: 'success',
        title: `RECALL RELEASED (${json.releasedBatch.batchNumber})`,
        message: 'Batch returned to ACTIVE status across stores.',
      });
      await inspectBatch(batchId);
      loadData();
    } finally {
      setReleasing(false);
    }
  };

  const handleConfirmWriteOff = async () => {
    if (!writeOffRow) return;
    const storeCode = writeOffRow.store?.code || user?.storeCode || '';
    setActionBusy(true);
    try {
      const res = await fetch(`/api/inventory/${writeOffRow.id}/write-off`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notes: writeOffNotes.trim() || undefined }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'WRITE-OFF FAILED',
          message: json.error || 'Could not write off expired stock',
        });
        return;
      }
      notify({
        type: 'success',
        title: `EXPIRED STOCK WRITTEN OFF`,
        message: `${json.writtenOffUnits} unit(s) removed from ${storeCode} (${writeOffRow.batch.batchNumber}).`,
      });
      setWriteOffRow(null);
      setWriteOffNotes('');
      loadData();
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmAdjust = async () => {
    if (!adjustRow) return;
    const delta = parseInt(adjustDelta, 10);
    if (!Number.isInteger(delta) || delta === 0) {
      notify({
        type: 'error',
        title: 'INVALID ADJUSTMENT',
        message: 'Quantity delta must be a non-zero integer.',
      });
      return;
    }
    if (adjustReason.trim().length < 3) {
      notify({
        type: 'error',
        title: 'REASON REQUIRED',
        message: 'Provide an audit reason (min 3 characters).',
      });
      return;
    }
    setActionBusy(true);
    try {
      const res = await fetch(`/api/inventory/${adjustRow.id}/adjust`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qtyDelta: delta, reason: adjustReason.trim() }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'ADJUSTMENT FAILED',
          message: json.error || 'Could not adjust stock',
        });
        return;
      }
      notify({
        type: 'success',
        title: 'AUDIT ADJUSTMENT RECORDED',
        message: `${adjustRow.batch.batchNumber} at ${adjustRow.store?.code || ''} adjusted by ${delta > 0 ? `+${delta}` : delta}.`,
      });
      setAdjustRow(null);
      setAdjustDelta('0');
      setAdjustReason('');
      loadData();
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmQuarantine = async () => {
    if (!quarantineRow) return;
    const nextQuarantined = !quarantineRow.isLocalQuarantined;
    if (nextQuarantined && quarantineNote.trim().length < 3) {
      notify({
        type: 'error',
        title: 'HOLD REASON REQUIRED',
        message: 'Enter a short quarantine reason (min 3 characters).',
      });
      return;
    }
    setActionBusy(true);
    try {
      const res = await fetch(`/api/inventory/${quarantineRow.id}/quarantine`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quarantined: nextQuarantined,
          note: quarantineNote.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'QUARANTINE UPDATE FAILED',
          message: json.error || 'Could not update store hold',
        });
        return;
      }
      notify({
        type: 'success',
        title: nextQuarantined ? 'LOCAL STORE HOLD APPLIED' : 'LOCAL STORE HOLD RELEASED',
        message: `${quarantineRow.batch.batchNumber} at ${quarantineRow.store?.code || ''} updated.`,
      });
      setQuarantineRow(null);
      setQuarantineNote('');
      loadData();
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveMinMax = async (row: StoreSettingRow) => {
    const key = `${row.storeId}:${row.productId}`;
    const draft = draftThresholds[key];
    if (!draft) return;
    if (draft.minQtyUnits < 0 || draft.maxQtyUnits < draft.minQtyUnits) {
      notify({
        type: 'error',
        title: 'INVALID THRESHOLD',
        message: 'Max units must be greater than or equal to Min units (>= 0).',
      });
      return;
    }
    setSavingThresholdId(key);
    try {
      const res = await fetch('/api/store-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storeId: row.storeId,
          productId: row.productId,
          minQtyUnits: Number(draft.minQtyUnits),
          maxQtyUnits: Number(draft.maxQtyUnits),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'UPDATE FAILED',
          message: json.error || 'Could not update min/max threshold',
        });
        return;
      }
      notify({
        type: 'success',
        title: 'THRESHOLD SAVED',
        message: `${row.product.name} (${row.store.code}): Min ${draft.minQtyUnits} / Max ${draft.maxQtyUnits}`,
      });
      loadMinMaxSettings();
    } finally {
      setSavingThresholdId(null);
    }
  };

  const totalSellable = inventory.reduce((s, r) => s + r.sellableUnits, 0);
  const totalExpired = inventory.reduce((s, r) => s + r.expiredUnits, 0);
  const totalQuarantined = inventory.reduce((s, r) => s + r.quarantinedUnits, 0);
  const visibleInventory = showDepleted ? inventory : inventory.filter((r) => r.qtyAvailable > 0);
  const depletedCount = inventory.filter((r) => r.qtyAvailable === 0).length;

  const filteredSettings = settings.filter((s) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      s.product.name.toLowerCase().includes(q) ||
      s.product.sku.toLowerCase().includes(q) ||
      s.store.code.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between pb-6 border-b border-black/[0.08] gap-4">
        <div>
          <div className="label-xs text-[#6b7280] mb-2">
            {isCashier
              ? `06 • COUNTER STOCK • ${user?.storeCode} — ${user?.storeName}`
              : `06 • BATCH TRACE AND QUARANTINE${user?.role !== 'CENTRAL_ADMIN' && user?.storeCode ? ` • ${user.storeCode}` : ''}`}
          </div>
          <h1 className="text-3xl md:text-4xl font-normal tracking-tight uppercase leading-none">
            {isCashier ? 'STOCK' : 'INVENTORY & RECALL'}
          </h1>
        </div>
        {canManageStock && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              onClick={() => setTab('stock')}
              className={`px-3.5 py-2 label-xs border transition-colors ${
                tab === 'stock'
                  ? 'bg-[#0b2447] text-white border-[#0b2447]'
                  : 'bg-white text-[#141414] border-black/[0.08] hover:border-black/25'
              }`}
            >
              STORE BATCH STOCK ({inventory.length})
            </button>
            <button
              onClick={() => setTab('trace')}
              className={`px-3.5 py-2 label-xs border transition-colors ${
                tab === 'trace'
                  ? 'bg-[#0b2447] text-white border-[#0b2447]'
                  : 'bg-white text-[#141414] border-black/[0.08] hover:border-black/25'
              }`}
            >
              TRACE & RECALL ({batches.length})
            </button>
            <button
              onClick={() => setTab('minmax')}
              className={`px-3.5 py-2 label-xs border transition-colors ${
                tab === 'minmax'
                  ? 'bg-[#0b2447] text-white border-[#0b2447]'
                  : 'bg-white text-[#141414] border-black/[0.08] hover:border-black/25'
              }`}
            >
              MIN-MAX THRESHOLDS
            </button>
          </div>
        )}
      </div>

      {/* Breakdown Bar for Stock Tab */}
      {tab === 'stock' && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-white border border-black/[0.08] p-4 flex items-center justify-between">
            <span className="label-xs text-[#6b7280]">SELLABLE UNITS</span>
            <span className="font-mono text-xl font-normal text-emerald-800 tabular-nums">
              {totalSellable}
            </span>
          </div>
          {(!isCashier || totalExpired > 0) && (
            <div className="bg-white border border-black/[0.08] p-4 flex items-center justify-between">
              <span className="label-xs text-[#6b7280]">EXPIRED (BLOCKED)</span>
              <span className="font-mono text-xl font-normal text-red-700 tabular-nums">
                {totalExpired}
              </span>
            </div>
          )}
          {(!isCashier || totalQuarantined > 0) && (
            <div className="bg-white border border-black/[0.08] p-4 flex items-center justify-between">
              <span className="label-xs text-[#6b7280]">RECALLED / LOCAL HOLD</span>
              <span className="font-mono text-xl font-normal text-amber-800 tabular-nums">
                {totalQuarantined}
              </span>
            </div>
          )}
        </div>
      )}

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="flex-1 bg-white border border-black/[0.1] px-3.5 py-2.5 flex items-center gap-2 focus-within:border-[#1d80f2] transition-colors">
          <Search className="w-4 h-4 text-[#6b7280]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              tab === 'minmax'
                ? 'FILTER BY PRODUCT NAME OR SKU...'
                : isCashier
                ? 'SEARCH BY PRODUCT, SALT, BARCODE, OR BATCH NUMBER...'
                : 'SEARCH BY PRODUCT, BATCH NUMBER, SUPPLIER, OR GRN...'
            }
            className="w-full text-xs font-mono uppercase bg-transparent outline-none placeholder:text-[#8e8e8e]"
          />
          {(search || traceDateFrom || traceDateTo) && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setDebouncedSearch('');
                setTraceDateFrom('');
                setTraceDateTo('');
                setTracePage(1);
              }}
              className="px-2 py-0.5 border border-black/15 bg-[#f7fafd] hover:border-[#1d80f2] label-xs text-[10px]"
            >
              CLEAR
            </button>
          )}
        </div>
        {tab === 'trace' && (
          <div className="flex items-center gap-2 bg-white border border-black/[0.1] px-3 py-1.5">
            <input
              type="date"
              value={traceDateFrom}
              onChange={(e) => {
                setTraceDateFrom(e.target.value);
                setTracePage(1);
              }}
              className="font-mono text-[11px] bg-transparent outline-none"
            />
            <span className="font-mono text-[11px] text-[#6b7280]">TO</span>
            <input
              type="date"
              value={traceDateTo}
              onChange={(e) => {
                setTraceDateTo(e.target.value);
                setTracePage(1);
              }}
              className="font-mono text-[11px] bg-transparent outline-none"
            />
          </div>
        )}
        {tab === 'stock' && canManageStock && (
          <button
            type="button"
            onClick={() => setShowDepleted((v) => !v)}
            className={`px-3.5 py-2.5 border label-xs text-[11px] shrink-0 transition-colors ${
              showDepleted
                ? 'bg-[#0b2447] text-white border-[#0b2447]'
                : 'bg-white text-[#141414] border-black/[0.1] hover:border-[#1d80f2]'
            }`}
          >
            {showDepleted ? `SHOWING 0-QTY (${depletedCount})` : `SHOW DEPLETED (${depletedCount})`}
          </button>
        )}
      </div>

      {tab === 'stock' ? (
        <div className="bg-white border border-black/[0.08] overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                {isAdmin && (
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-left">STORE</th>
                )}
                <th className="label-xs text-[#6b7280] px-4 py-3 text-left">PRODUCT</th>
                <th className="label-xs text-[#6b7280] px-4 py-3 text-left">
                  {isCashier ? 'BATCH' : 'BATCH & SUPPLIER'}
                </th>
                <th className="label-xs text-[#6b7280] px-4 py-3 text-left">EXPIRY</th>
                {isCashier && (
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-right">MRP / PACK</th>
                )}
                <th className="label-xs text-[#6b7280] px-4 py-3 text-right">
                  {isCashier ? 'UNITS' : 'SELLABLE'}
                </th>
                {!isCashier && (
                  <>
                    <th className="label-xs text-[#6b7280] px-4 py-3 text-right">EXPIRED</th>
                    <th className="label-xs text-[#6b7280] px-4 py-3 text-right">HOLD / RECALL</th>
                  </>
                )}
                <th className="label-xs text-[#6b7280] px-4 py-3 text-left">STATUS</th>
                {!isCashier && (
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-right">ACTIONS</th>
                )}
              </tr>
            </thead>
            <tbody>
              {visibleInventory.length === 0 ? (
                <tr>
                  <td
                    colSpan={isAdmin ? 9 : isCashier ? 6 : 8}
                    className="p-10 text-center font-mono text-xs uppercase text-[#6b7280]"
                  >
                    {inventory.length > 0 && !showDepleted
                      ? 'ALL MATCHING BATCHES ARE AT 0 UNITS'
                      : 'NO MATCHING INVENTORY BATCHES FOUND'}
                  </td>
                </tr>
              ) : (
                visibleInventory.map((row) => {
                  const isBlocked = row.isRecalled || row.isExpired;
                  return (
                  <tr
                    key={row.id}
                    className={`border-b border-black/[0.05] ${
                      isBlocked
                        ? 'bg-red-50/70 hover:bg-red-50 text-red-900'
                        : row.isLocalQuarantined
                        ? 'bg-amber-50/50 hover:bg-amber-50'
                        : 'hover:bg-[#f7fafd]'
                    }`}
                  >
                    {isAdmin && (
                      <td className="px-4 py-3 font-mono font-semibold text-[#0b2447]">
                        {row.store?.code || ''}
                      </td>
                    )}
                    <td className="px-4 py-3">
                      <div
                        className={`font-bold uppercase tracking-tight ${
                          isBlocked ? 'line-through text-red-800' : ''
                        }`}
                      >
                        {row.product.name}
                      </div>
                      <div className="font-mono text-[11px] text-[#6b7280]">
                        {row.product.sku} • {row.product.packLabel}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div
                        className={`font-mono font-semibold ${
                          isBlocked ? 'line-through text-red-800' : ''
                        }`}
                      >
                        {row.batch.batchNumber}
                      </div>
                      {!isCashier && (
                        <div className="text-[#6b7280]">{row.batch.supplier?.name || ''}</div>
                      )}
                      {row.isLocalQuarantined && (
                        <div className="font-mono text-[10px] text-amber-800 mt-0.5 space-y-0.5">
                          {row.localQuarantineNote && <div>HOLD: {row.localQuarantineNote}</div>}
                          {(row.localQuarantinedBy || row.localQuarantinedAt) && (
                            <div>
                              BY {row.localQuarantinedBy?.name || 'Staff'}
                              {row.localQuarantinedAt
                                ? ` • ${formatIstDateTime(row.localQuarantinedAt)}`
                                : ''}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono">
                      {new Date(row.batch.expiryDate).toISOString().slice(0, 10)}
                    </td>
                    {isCashier && (
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        ₹{Number(row.batch.mrpPerPack).toFixed(2)}
                      </td>
                    )}
                    <td
                      className={`px-4 py-3 text-right font-mono font-semibold tabular-nums ${
                        isBlocked ? 'text-red-700' : 'text-emerald-800'
                      }`}
                    >
                      {(() => {
                        const displayQty = isCashier
                          ? isBlocked
                            ? row.qtyAvailable
                            : row.sellableUnits
                          : row.sellableUnits;
                        const unitName = row.product.baseUnitName || 'Unit';
                        const breakdown = formatStripBreakdownOnly(
                          displayQty,
                          row.product.unitsPerPack,
                          unitName
                        );
                        return (
                          <div>
                            <div>
                              {displayQty} {unitName}(s)
                            </div>
                            {breakdown && (
                              <div className="text-[10px] font-normal text-[#6b7280]">
                                {breakdown}
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </td>
                    {!isCashier && (
                      <>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-red-700">
                          {row.expiredUnits}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-amber-800">
                          {row.quarantinedUnits}
                        </td>
                      </>
                    )}
                    <td className="px-4 py-3">
                      {row.isRecalled ? (
                        <span className="label-mono text-[11px] px-2 py-0.5 bg-red-100 text-red-800 border border-red-300 uppercase">
                          RECALLED • BLOCKED
                        </span>
                      ) : row.isExpired ? (
                        <span className="label-mono text-[11px] px-2 py-0.5 bg-red-100 text-red-800 border border-red-300 uppercase">
                          EXPIRED • BLOCKED
                        </span>
                      ) : row.isLocalQuarantined ? (
                        <span className="label-mono text-[11px] px-2 py-0.5 bg-amber-100 text-amber-800 border border-amber-300 uppercase">
                          QUARANTINED
                        </span>
                      ) : row.isNearExpiry ? (
                        <span className="label-mono text-[11px] px-2 py-0.5 bg-amber-100 text-amber-800 border border-amber-300 uppercase">
                          NEAR EXPIRY
                        </span>
                      ) : (
                        <span className="label-mono text-[11px] px-2 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-200 uppercase">
                          ACTIVE
                        </span>
                      )}
                    </td>
                    {!isCashier && (
                      <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5 justify-end flex-wrap">
                        <button
                          onClick={() => inspectBatch(row.batch.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 border border-black/15 bg-white hover:border-[#1d80f2] label-xs text-[10px]"
                        >
                          <GitBranch className="w-3 h-3 text-[#6b7280]" /> TRACE
                        </button>
                        {canManageStock && row.isExpired && row.qtyAvailable > 0 && (
                          <button
                            onClick={() => {
                              setWriteOffNotes('');
                              setWriteOffRow(row);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-red-600 hover:bg-red-700 text-white label-xs text-[10px]"
                          >
                            <Trash2 className="w-3 h-3" /> WRITE OFF
                          </button>
                        )}
                        {canManageStock && !row.isRecalled && !row.isExpired && (
                          <button
                            onClick={() => {
                              setQuarantineNote(row.localQuarantineNote || '');
                              setQuarantineRow(row);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-black/15 bg-white hover:border-amber-500 label-xs text-[10px]"
                          >
                            {row.isLocalQuarantined ? (
                              <>
                                <PlayCircle className="w-3 h-3 text-emerald-700" /> RELEASE HOLD
                              </>
                            ) : (
                              <>
                                <PauseCircle className="w-3 h-3 text-amber-700" /> LOCAL HOLD
                              </>
                            )}
                          </button>
                        )}
                        {canManageStock && !row.isExpired && (
                          <button
                            onClick={() => {
                              setAdjustDelta('0');
                              setAdjustReason('');
                              setAdjustRow(row);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-black/15 bg-white hover:border-[#0b2447] label-xs text-[10px]"
                          >
                            <SlidersHorizontal className="w-3 h-3 text-[#6b7280]" /> ADJUST
                          </button>
                        )}
                      </div>
                    </td>
                    )}
                  </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      ) : tab === 'trace' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Batch Directory */}
          <div className="lg:col-span-5 bg-white border border-black/[0.08] overflow-hidden flex flex-col">
            <div className="px-5 py-3.5 border-b border-black/[0.08] bg-[#f7fafd] flex justify-between items-center">
              <div className="label-xs text-[#6b7280]">BATCH DIRECTORY ({traceTotal})</div>
              <span className="font-mono text-[10px] text-[#6b7280]">
                PAGE {tracePage}/{traceTotalPages}
              </span>
            </div>
            <div className="divide-y divide-black/[0.05] max-h-[620px] overflow-auto flex-1">
              {batches.length === 0 ? (
                <div className="p-10 text-center font-mono text-xs uppercase text-[#6b7280]">
                  NO BATCHES MATCH CURRENT SEARCH / DATE FILTERS
                </div>
              ) : (
                batches.map((b) => (
                  <div
                    key={b.id}
                    onClick={() => inspectBatch(b.id)}
                    className={`p-3.5 cursor-pointer hover:bg-[#f7fafd] transition-colors ${
                      traceDetail?.id === b.id ? 'bg-[#eef4fb] border-l-4 border-l-[#1d80f2]' : ''
                    }`}
                  >
                    <div className="flex justify-between items-center">
                      <span className="font-mono text-xs font-bold text-[#0b2447]">
                        {b.batchNumber}
                      </span>
                      <span
                        className={`label-mono text-[10px] px-2 py-0.5 border uppercase ${
                          b.status === 'RECALLED'
                            ? 'bg-red-50 text-red-700 border-red-200'
                            : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        }`}
                      >
                        {b.status}
                      </span>
                    </div>
                    <div className="text-xs font-bold uppercase tracking-tight mt-1">
                      {b.product.name}
                    </div>
                    <div className="font-mono text-[11px] text-[#6b7280] mt-0.5">
                      {isCashier ? 'SUPPLIER RESTRICTED' : b.supplier.name} •{' '}
                      {b.originPurchase.grnNumber} • EXP{' '}
                      {new Date(b.expiryDate).toISOString().slice(0, 10)}
                    </div>
                  </div>
                ))
              )}
            </div>
            <div className="px-4 py-2.5 border-t border-black/[0.08] bg-[#f7fafd] flex items-center justify-between text-xs font-mono">
              <button
                type="button"
                disabled={tracePage <= 1}
                onClick={() => setTracePage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2 py-1 border border-black/15 bg-white disabled:opacity-40 hover:border-[#1d80f2] label-xs text-[10px]"
              >
                <ChevronLeft className="w-3 h-3" /> PREV
              </button>
              <span className="text-[11px] text-[#6b7280]">
                PAGE {tracePage} OF {traceTotalPages}
              </span>
              <button
                type="button"
                disabled={tracePage >= traceTotalPages}
                onClick={() => setTracePage((p) => Math.min(traceTotalPages, p + 1))}
                className="inline-flex items-center gap-1 px-2 py-1 border border-black/15 bg-white disabled:opacity-40 hover:border-[#1d80f2] label-xs text-[10px]"
              >
                NEXT <ChevronRight className="w-3 h-3" />
              </button>
            </div>
          </div>

          {/* Batch Genealogy & Recall Panel */}
          <div className="lg:col-span-7 space-y-4">
            {!traceDetail ? (
              <div className="bg-white border border-black/[0.08] p-12 text-center font-mono text-xs uppercase text-[#6b7280]">
                SELECT ANY BATCH ON THE LEFT TO INSPECT ORIGIN GENEALOGY & RECALL CONTROLS
              </div>
            ) : (
              <div className="bg-white border border-black/[0.08] p-6 space-y-6">
                <div className="flex flex-wrap justify-between items-start gap-3 border-b border-black/[0.08] pb-4">
                  <div>
                    <div className="flex items-center gap-2.5">
                      <span className="font-mono text-xl font-bold text-[#0b2447]">
                        {traceDetail.batchNumber}
                      </span>
                      <span
                        className={`label-mono text-[11px] px-2 py-0.5 border uppercase ${
                          traceDetail.status === 'RECALLED'
                            ? 'bg-red-50 text-red-700 border-red-200'
                            : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        }`}
                      >
                        {traceDetail.status}
                      </span>
                    </div>
                    <div className="text-sm font-bold uppercase tracking-tight mt-1">
                      {traceDetail.product.name} ({traceDetail.product.sku})
                    </div>
                    <div className="font-mono text-[11px] text-[#6b7280] mt-1">
                      EXP: <b>{new Date(traceDetail.expiryDate).toISOString().slice(0, 10)}</b>
                      {traceDetail.costPerUnit !== null && (
                        <>
                          {' '}
                          • UNIT COST: ₹{Number(traceDetail.costPerUnit).toFixed(2)}
                        </>
                      )}{' '}
                      • MRP/PACK: ₹{Number(traceDetail.mrpPerPack).toFixed(2)}
                    </div>
                  </div>

                  {isAdmin && traceDetail.status === 'ACTIVE' && (
                    <button
                      type="button"
                      onClick={() => {
                        setRecallReason('Supplier quality recall notice');
                        setConfirmRecallBatch(traceDetail);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 bg-red-600 hover:bg-red-700 text-white label-xs transition-colors"
                    >
                      <ShieldAlert className="w-3.5 h-3.5" /> GLOBAL RECALL & QUARANTINE
                    </button>
                  )}

                  {isAdmin && traceDetail.status === 'RECALLED' && (
                    <button
                      type="button"
                      disabled={releasing}
                      onClick={() => handleReleaseRecall(traceDetail.id)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0b2447] hover:bg-[#1d80f2] disabled:opacity-50 text-white label-xs transition-colors"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />{' '}
                      {releasing ? 'RELEASING...' : 'RELEASE FROM RECALL'}
                    </button>
                  )}
                </div>

                {!isAdmin && traceDetail.status === 'ACTIVE' && (
                  <div className="p-3 bg-[#f7fafd] border border-black/[0.08] font-mono text-[11px] text-[#6b7280]">
                    NOTE: Global multi-store recall is restricted to Central Admin. Store Managers
                    can place a local quarantine hold on their store&apos;s stock from the Store
                    Batch Stock tab.
                  </div>
                )}

                {traceDetail.status === 'RECALLED' && (
                  <div className="p-3.5 bg-red-50 border border-red-200 text-xs text-red-800 space-y-1">
                    <div>
                      <span className="label-xs font-bold">QUARANTINED / RECALLED:</span>{' '}
                      {traceDetail.recallReason} — Blocked from POS billing and transfer dispatches
                      across all stores.
                    </div>
                    {traceDetail.recalledBy && (
                      <div className="font-mono text-[11px]">
                        RECALLED BY: {traceDetail.recalledBy.name}
                      </div>
                    )}
                  </div>
                )}

                {recallResult && (
                  <div className="p-3.5 bg-amber-100 border border-amber-300 text-xs space-y-1.5 text-amber-900">
                    <div className="label-xs font-bold">GLOBAL RECALL IMPACT SUMMARY</div>
                    <div className="font-mono">
                      QUARANTINED ON SHELF:{' '}
                      {recallResult.quarantinedStores.length === 0
                        ? '0 UNITS REMAINING'
                        : recallResult.quarantinedStores
                            .map((s) => `${s.storeCode}: ${s.quarantinedUnits} U`)
                            .join(', ')}
                    </div>
                    <div className="font-mono">
                      IN-TRANSIT SHIPMENTS:{' '}
                      {recallResult.inTransitShipments.length === 0
                        ? 'NONE'
                        : recallResult.inTransitShipments
                            .map(
                              (t) =>
                                `${t.transferNumber} (${t.fromStoreCode} -> ${t.toStoreCode}: ${t.qtyInTransitUnits} U)`
                            )
                            .join(', ')}
                    </div>
                    <div className="font-mono">
                      AFFECTED CUSTOMER BILLS: {recallResult.affectedSales.length}
                    </div>
                  </div>
                )}

                {/* Origin & Holdings */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div className="p-4 bg-[#f7fafd] border border-black/[0.08] space-y-1">
                    <div className="label-xs text-[#6b7280] mb-1.5">01 • ORIGIN & SUPPLIER</div>
                    <div>
                      Supplier: <b>{traceDetail.supplier.name}</b> ({traceDetail.supplier.gstin})
                    </div>
                    <div className="font-mono text-[11px]">
                      GRN: <b>{traceDetail.originPurchase.grnNumber}</b> • BILL:{' '}
                      {traceDetail.originPurchase.supplierBillNo}
                    </div>
                    <div className="font-mono text-[11px]">
                      RECEIVED AT: <b>{traceDetail.originPurchase.store.code}</b> • PO:{' '}
                      {traceDetail.originPurchase.purchaseOrder?.poNumber ?? 'DIRECT'}
                    </div>
                  </div>

                  <div className="p-4 bg-[#f7fafd] border border-black/[0.08] space-y-1">
                    <div className="label-xs text-[#6b7280] mb-1.5">02 • LOCATION HOLDINGS</div>
                    {traceDetail.storeInventory.map((inv, i) => (
                      <div key={i} className="font-mono text-[11px] space-y-0.5">
                        <div>
                          <b>{inv.store.code}</b> ({inv.store.name}): <b>{inv.qtyAvailable}</b>{' '}
                          {traceDetail.product.baseUnitName}(s)
                          {inv.isLocalQuarantined ? ' [LOCAL HOLD]' : ''}
                        </div>
                        {inv.isLocalQuarantined && (inv.localQuarantinedBy || inv.localQuarantinedAt) && (
                          <div className="text-[10px] text-amber-800">
                            HOLD BY {inv.localQuarantinedBy?.name || 'Staff'}
                            {inv.localQuarantinedAt
                              ? ` • ${formatIstDateTime(inv.localQuarantinedAt)}`
                              : ''}
                            {inv.localQuarantineNote ? ` (${inv.localQuarantineNote})` : ''}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Transfers & Sales */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div className="p-4 border border-black/[0.08] space-y-1">
                    <div className="label-xs text-[#6b7280] mb-1.5">03 • INTER-STORE TRANSFERS</div>
                    {traceDetail.transferItems.length === 0 ? (
                      <div className="font-mono text-[11px] text-[#6b7280]">NO TRANSFERS</div>
                    ) : (
                      traceDetail.transferItems.map((ti) => (
                        <div key={ti.id} className="font-mono text-[11px]">
                          <b>{ti.transfer.transferNumber}</b>: {ti.transfer.fromStore.code} →{' '}
                          {ti.transfer.toStore.code} ({ti.qtyDispatchedUnits} SENT,{' '}
                          {ti.qtyReceivedUnits} RECV) [{ti.transfer.status}]
                        </div>
                      ))
                    )}
                  </div>

                  <div className="p-4 border border-black/[0.08] space-y-1">
                    <div className="label-xs text-[#6b7280] mb-1.5">04 • DISPENSED / SOLD TO</div>
                    {traceDetail.saleItems.length === 0 ? (
                      <div className="font-mono text-[11px] text-[#6b7280]">
                        NOT YET DISPENSED
                      </div>
                    ) : (
                      traceDetail.saleItems.map((si) => (
                        <div key={si.id} className="font-mono text-[11px]">
                          <b>{si.sale.billNumber}</b> ({si.sale.store.code}) • {si.qtyUnits} U •{' '}
                          {si.sale.customer?.name || 'Walk-in'}{' '}
                          {si.sale.customer?.mobile ? `(${si.sale.customer.mobile})` : ''}
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* Immutable Stock Ledger */}
                <div>
                  <div className="label-xs text-[#6b7280] mb-2">
                    05 • IMMUTABLE STOCK MOVEMENT LEDGER
                  </div>
                  <table className="w-full text-xs border border-black/[0.08]">
                    <thead>
                      <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                        <th className="label-xs text-[#6b7280] p-2 text-left">TIME</th>
                        <th className="label-xs text-[#6b7280] p-2 text-left">STORE</th>
                        <th className="label-xs text-[#6b7280] p-2 text-left">MOVEMENT</th>
                        <th className="label-xs text-[#6b7280] p-2 text-right">DELTA</th>
                        <th className="label-xs text-[#6b7280] p-2 text-right">BAL</th>
                        <th className="label-xs text-[#6b7280] p-2 text-left">BY</th>
                      </tr>
                    </thead>
                    <tbody>
                      {traceDetail.stockLedger.map((l) => (
                        <tr key={l.id} className="border-b border-black/[0.05]">
                          <td className="p-2 font-mono text-[11px]">
                            {formatIstDateTime(l.createdAt)}
                          </td>
                          <td className="p-2 font-mono">{l.store.code}</td>
                          <td className="p-2 font-mono font-semibold">{l.movementType}</td>
                          <td
                            className={`p-2 text-right font-mono font-semibold ${
                              l.qtyDelta >= 0 ? 'text-emerald-800' : 'text-red-700'
                            }`}
                          >
                            {l.qtyDelta >= 0 ? `+${l.qtyDelta}` : l.qtyDelta}
                          </td>
                          <td className="p-2 text-right font-mono">{l.balanceAfter}</td>
                          <td className="p-2 text-[#6b7280]">{l.createdBy.name}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* MIN-MAX THRESHOLDS TAB */
        <div className="space-y-4">
          {isAdmin && (
            <div className="bg-white border border-black/[0.08] p-4 flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="label-xs text-[#6b7280]">STORE REORDER POLICY</div>
                <div className="text-xs text-[#6b7280] mt-0.5">
                  Select an explicit location to edit per-SKU Min / Max stock reorder thresholds.
                </div>
              </div>
              <select
                value={minMaxStoreId}
                onChange={(e) => setMinMaxStoreId(e.target.value)}
                className="px-3 py-2 border border-black/15 bg-[#f7fafd] font-mono text-xs uppercase outline-none focus:border-[#1d80f2]"
              >
                <option value="">-- SELECT LOCATION --</option>
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} • {s.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {isAdmin && !minMaxStoreId ? (
            <div className="bg-white border border-black/[0.08] p-12 text-center font-mono text-xs uppercase text-[#6b7280]">
              SELECT A STORE ABOVE OR IN THE TOP SCOPE SELECTOR TO CONFIGURE MIN-MAX REORDER LEVELS
            </div>
          ) : (
            <div className="bg-white border border-black/[0.08] overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                    <th className="label-xs text-[#6b7280] px-4 py-3 text-left">STORE</th>
                    <th className="label-xs text-[#6b7280] px-4 py-3 text-left">PRODUCT</th>
                    <th className="label-xs text-[#6b7280] px-4 py-3 text-left">PACKING</th>
                    <th className="label-xs text-[#6b7280] px-4 py-3 text-right">
                      MIN UNITS (TRIGGER)
                    </th>
                    <th className="label-xs text-[#6b7280] px-4 py-3 text-right">
                      MAX UNITS (TARGET)
                    </th>
                    <th className="label-xs text-[#6b7280] px-4 py-3 text-right">SAVE</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSettings.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="p-10 text-center font-mono text-xs uppercase text-[#6b7280]"
                      >
                        NO MIN-MAX SETTINGS FOUND FOR THIS LOCATION
                      </td>
                    </tr>
                  ) : (
                    filteredSettings.map((row) => {
                      const key = `${row.storeId}:${row.productId}`;
                      const draft = draftThresholds[key] ?? {
                        minQtyUnits: row.minQtyUnits,
                        maxQtyUnits: row.maxQtyUnits,
                      };
                      const changed =
                        draft.minQtyUnits !== row.minQtyUnits ||
                        draft.maxQtyUnits !== row.maxQtyUnits;
                      return (
                        <tr key={row.id} className="border-b border-black/[0.05] hover:bg-[#f7fafd]">
                          <td className="px-4 py-3 font-mono font-semibold text-[#0b2447]">
                            {row.store.code}
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-bold uppercase tracking-tight">
                              {row.product.name}
                            </div>
                            <div className="font-mono text-[11px] text-[#6b7280]">
                              {row.product.sku}
                            </div>
                          </td>
                          <td className="px-4 py-3 font-mono text-[#6b7280]">
                            {row.product.packLabel} ({row.product.unitsPerPack}{' '}
                            {row.product.baseUnitName})
                          </td>
                          <td className="px-4 py-3 text-right">
                            <input
                              type="number"
                              min={0}
                              value={draft.minQtyUnits}
                              onChange={(e) =>
                                setDraftThresholds((prev) => ({
                                  ...prev,
                                  [key]: {
                                    ...draft,
                                    minQtyUnits: Number.isFinite(e.target.valueAsNumber)
                                      ? e.target.valueAsNumber
                                      : 0,
                                  },
                                }))
                              }
                              className="w-24 px-2 py-1 border border-black/15 bg-[#f7fafd] text-right font-mono text-xs outline-none focus:border-[#1d80f2]"
                            />
                          </td>
                          <td className="px-4 py-3 text-right">
                            <input
                              type="number"
                              min={0}
                              value={draft.maxQtyUnits}
                              onChange={(e) =>
                                setDraftThresholds((prev) => ({
                                  ...prev,
                                  [key]: {
                                    ...draft,
                                    maxQtyUnits: Number.isFinite(e.target.valueAsNumber)
                                      ? e.target.valueAsNumber
                                      : 0,
                                  },
                                }))
                              }
                              className="w-24 px-2 py-1 border border-black/15 bg-[#f7fafd] text-right font-mono text-xs outline-none focus:border-[#1d80f2]"
                            />
                          </td>
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              disabled={!changed || savingThresholdId === key}
                              onClick={() => handleSaveMinMax(row)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#0b2447] hover:bg-[#1d80f2] disabled:opacity-35 text-white label-xs text-[10px]"
                            >
                              <Save className="w-3 h-3" />{' '}
                              {savingThresholdId === key ? 'SAVING...' : 'SAVE'}
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Batch Recall Confirmation Modal (CENTRAL_ADMIN) */}
      {confirmRecallBatch && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-black/15 max-w-md w-full p-6 space-y-4 shadow-lg animate-fadeIn">
            <div className="flex justify-between items-start border-b border-black/[0.08] pb-3">
              <div>
                <div className="label-xs text-red-700 flex items-center gap-1.5 mb-1">
                  <ShieldAlert className="w-3.5 h-3.5" /> GLOBAL QUARANTINE
                </div>
                <h3 className="text-lg font-normal uppercase tracking-tight">
                  CONFIRM BATCH RECALL
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setConfirmRecallBatch(null)}
                aria-label="Close"
                className="w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs text-[#6b7280] space-y-2.5">
              <div className="font-mono text-[#141414]">
                <b>{confirmRecallBatch.batchNumber}</b> • {confirmRecallBatch.product.name}
              </div>
              <p className="text-red-700 bg-red-50 border border-red-200 p-3">
                Recalling this batch immediately blocks all remaining units across <b>every store</b>{' '}
                from POS billing and transfers, and traces all affected customer bills & in-transit
                shipments.
              </p>
              <div>
                <label className="label-xs text-[#6b7280] block mb-1">RECALL REASON *</label>
                <input
                  value={recallReason}
                  onChange={(e) => setRecallReason(e.target.value)}
                  placeholder="E.G. MANUFACTURER QUALITY ADVISORY #2026-Q4"
                  className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs outline-none focus:border-red-600"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-black/[0.08]">
              <button
                type="button"
                onClick={() => setConfirmRecallBatch(null)}
                className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
              >
                CANCEL
              </button>
              <button
                type="button"
                disabled={recalling}
                onClick={() => triggerRecall(confirmRecallBatch.id)}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white label-xs"
              >
                {recalling ? 'RECALLING...' : 'CONFIRM RECALL & QUARANTINE'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Expiry Write-Off Modal */}
      {writeOffRow && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-black/15 max-w-md w-full p-6 space-y-4 shadow-lg animate-fadeIn">
            <div className="flex justify-between items-start border-b border-black/[0.08] pb-3">
              <div>
                <div className="label-xs text-red-700 mb-1">EXPIRY DISPOSAL</div>
                <h3 className="text-lg font-normal uppercase tracking-tight">
                  CONFIRM EXPIRY WRITE-OFF
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setWriteOffRow(null)}
                aria-label="Close"
                className="w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs space-y-2.5">
              <div className="font-mono bg-[#f7fafd] border border-black/[0.08] p-3">
                <div>
                  STORE: <b>{writeOffRow.store?.code || user?.storeCode}</b> • BATCH:{' '}
                  <b>{writeOffRow.batch.batchNumber}</b>
                </div>
                <div className="mt-1">
                  PRODUCT: <b>{writeOffRow.product.name}</b>
                </div>
                <div className="mt-1 text-red-700">
                  EXPIRED QTY TO WRITE OFF: <b>{writeOffRow.qtyAvailable}</b>{' '}
                  {writeOffRow.product.baseUnitName}(s)
                </div>
              </div>
              <div>
                <label className="label-xs text-[#6b7280] block mb-1">DISPOSAL NOTES</label>
                <input
                  value={writeOffNotes}
                  onChange={(e) => setWriteOffNotes(e.target.value)}
                  placeholder="E.G. DESTROYED PER COMPLIANCE LOG"
                  className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs outline-none focus:border-[#1d80f2]"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-black/[0.08]">
              <button
                type="button"
                onClick={() => setWriteOffRow(null)}
                className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
              >
                CANCEL
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={handleConfirmWriteOff}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white label-xs"
              >
                {actionBusy ? 'WRITING OFF...' : 'CONFIRM WRITE-OFF'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Local Quarantine Modal */}
      {quarantineRow && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-black/15 max-w-md w-full p-6 space-y-4 shadow-lg animate-fadeIn">
            <div className="flex justify-between items-start border-b border-black/[0.08] pb-3">
              <div>
                <div className="label-xs text-amber-800 mb-1">STORE-SCOPED QUARANTINE</div>
                <h3 className="text-lg font-normal uppercase tracking-tight">
                  {quarantineRow.isLocalQuarantined
                    ? 'RELEASE LOCAL STORE HOLD'
                    : 'APPLY LOCAL STORE HOLD'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setQuarantineRow(null)}
                aria-label="Close"
                className="w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs space-y-2.5">
              <div className="font-mono bg-[#f7fafd] border border-black/[0.08] p-3">
                <div>
                  {quarantineRow.store?.code || user?.storeCode} •{' '}
                  <b>{quarantineRow.batch.batchNumber}</b> • {quarantineRow.product.name} (
                  {quarantineRow.qtyAvailable} U)
                </div>
                <div className="text-[10px] text-[#6b7280] mt-1">
                  {quarantineRow.isLocalQuarantined
                    ? 'Releases the whole-batch hold at this store and returns all units to sellable stock.'
                    : 'Whole-batch hold: quarantines all remaining units of this batch at this store only.'}
                </div>
              </div>
              {!quarantineRow.isLocalQuarantined && (
                <div>
                  <label className="label-xs text-[#6b7280] block mb-1">HOLD REASON *</label>
                  <input
                    value={quarantineNote}
                    onChange={(e) => setQuarantineNote(e.target.value)}
                    placeholder="E.G. DAMAGED OUTER CARTON PENDING QA"
                    className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs outline-none focus:border-[#1d80f2]"
                  />
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-black/[0.08]">
              <button
                type="button"
                onClick={() => setQuarantineRow(null)}
                className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
              >
                CANCEL
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={handleConfirmQuarantine}
                className="px-4 py-2 bg-[#0b2447] hover:bg-[#1d80f2] disabled:opacity-50 text-white label-xs"
              >
                {actionBusy
                  ? 'SAVING...'
                  : quarantineRow.isLocalQuarantined
                  ? 'CONFIRM RELEASE'
                  : 'CONFIRM LOCAL HOLD'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Controlled Stock Adjustment Modal */}
      {adjustRow && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-black/15 max-w-md w-full p-6 space-y-4 shadow-lg animate-fadeIn">
            <div className="flex justify-between items-start border-b border-black/[0.08] pb-3">
              <div>
                <div className="label-xs text-[#6b7280] mb-1">LEDGER AUDIT ADJUSTMENT</div>
                <h3 className="text-lg font-normal uppercase tracking-tight">
                  ADJUST BATCH QUANTITY
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setAdjustRow(null)}
                aria-label="Close"
                className="w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs space-y-3">
              <div className="font-mono bg-[#f7fafd] border border-black/[0.08] p-3">
                {adjustRow.store?.code || user?.storeCode} • <b>{adjustRow.batch.batchNumber}</b> •
                CURRENT ON-HAND: <b>{adjustRow.qtyAvailable}</b> U
              </div>
              <div>
                <label className="label-xs text-[#6b7280] block mb-1">
                  QUANTITY DELTA (+ ADD / - DEDUCT) *
                </label>
                <input
                  type="number"
                  value={adjustDelta}
                  onChange={(e) => setAdjustDelta(e.target.value)}
                  className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] font-mono text-xs outline-none focus:border-[#1d80f2]"
                />
              </div>
              <div>
                <label className="label-xs text-[#6b7280] block mb-1">AUDIT REASON *</label>
                <input
                  value={adjustReason}
                  onChange={(e) => setAdjustReason(e.target.value)}
                  placeholder="E.G. PHYSICAL CYCLE COUNT RECONCILIATION"
                  className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs outline-none focus:border-[#1d80f2]"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-black/[0.08]">
              <button
                type="button"
                onClick={() => setAdjustRow(null)}
                className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
              >
                CANCEL
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={handleConfirmAdjust}
                className="px-4 py-2 bg-[#1d80f2] hover:bg-[#0b2447] disabled:opacity-50 text-white label-xs"
              >
                {actionBusy ? 'POSTING...' : 'POST AUDIT ADJUSTMENT'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
