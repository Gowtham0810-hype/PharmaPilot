'use client';

import React, { useEffect, useState, useCallback, useMemo, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import Papa from 'papaparse';
import { useAppContext } from '@/components/AppShell';
import { calculatePurchaseLine, formatIstDateTime, isBatchExpired } from '@/lib/pharmacy-math';
import {
  Plus,
  Trash2,
  Link2,
  Upload,
  Unlink,
  AlertTriangle,
  X,
  IndianRupee,
  ShieldAlert,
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
  mrpPerPack: string;
  defaultPtrPerPack: string;
  gstPercent: string;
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
  status: string;
  createdAt: string;
  pendingUnits: number;
  store: { code: string; name: string };
  supplier: { name: string };
  items: Array<{
    id: string;
    productId: string;
    orderedUnits: number;
    receivedUnits: number;
    pendingUnits: number;
    expectedPtrPerPack: string;
    product: Product;
  }>;
}

interface Purchase {
  id: string;
  grnNumber: string;
  supplierBillNo: string;
  billDate: string;
  dueDate: string;
  netPayable: string;
  paidAmount: string;
  paymentStatus: 'DUE' | 'PARTIAL' | 'PAID';
  createdAt: string;
  store: { code: string; name: string };
  supplier: { name: string };
  createdBy: { name: string };
  purchaseOrder: { poNumber: string; status: string } | null;
  items: Array<{
    id: string;
    qtyPacks: number;
    freePacks: number;
    unitsReceived: number;
    lineTotal: string;
    product: { name: string };
    batch: { batchNumber: string; expiryDate: string; status: string };
  }>;
  payments?: Array<{
    id: string;
    amount: string;
    paymentMode: string;
    referenceNo: string | null;
    paidAt: string;
    recordedBy?: { name: string } | null;
  }>;
}

interface GrnDraftRow {
  poItemId?: string | null;
  productId: string;
  batchNumber: string;
  expiryDate: string;
  qtyPacks: number;
  freePacks: number;
  ptrPerPack: number;
  mrpPerPack: number;
  discountPercent: number;
  schemeAmount: number;
  gstPercent: number;
}

interface UnmatchedCsvRow {
  id: string;
  rowNumber: number;
  rawSku: string;
  batchNumber: string;
  expiryDate: string;
  qtyPacks: number;
  freePacks: number;
  ptrPerPack: number | null;
  mrpPerPack: number | null;
  discountPercent: number;
  schemeAmount: number;
  gstPercent: number | null;
}

function getExpiryStatus(expiryDate: string): 'MISSING' | 'INVALID' | 'EXPIRED' | 'OK' {
  const clean = expiryDate.trim();
  if (!clean) return 'MISSING';
  const d = new Date(clean);
  if (Number.isNaN(d.getTime())) return 'INVALID';
  if (isBatchExpired(d)) return 'EXPIRED';
  return 'OK';
}

function PurchasesContent() {
  const searchParams = useSearchParams();
  const { activeStoreId, stores, user, notify } = useAppContext();

  const [products, setProducts] = useState<Product[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [openPos, setOpenPos] = useState<PurchaseOrder[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);

  const [showAddForm, setShowAddForm] = useState(false);
  const [showLinkPoModal, setShowLinkPoModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Server search, filters & pagination
  const [searchText, setSearchText] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<'ALL' | 'DUE' | 'PARTIAL' | 'PAID'>('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);

  // Payment modal state
  const [payTarget, setPayTarget] = useState<Purchase | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMode, setPayMode] = useState<'CASH' | 'UPI'>('UPI');
  const [payRef, setPayRef] = useState('');
  const [paying, setPaying] = useState(false);

  // Delivery Recall modal (CENTRAL_ADMIN only)
  const [recallPurchase, setRecallPurchase] = useState<Purchase | null>(null);
  const [recallReason, setRecallReason] = useState('');
  const [recallingDelivery, setRecallingDelivery] = useState(false);

  const [grnStoreId, setGrnStoreId] = useState('');
  const [grnSupplierId, setGrnSupplierId] = useState('');
  const [linkedPo, setLinkedPo] = useState<PurchaseOrder | null>(null);
  const [supplierBillNo, setSupplierBillNo] = useState('');
  const [billDate, setBillDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [dueDate, setDueDate] = useState(() =>
    new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10)
  );
  const [grnItems, setGrnItems] = useState<GrnDraftRow[]>([]);
  const [unmatchedCsvRows, setUnmatchedCsvRows] = useState<UnmatchedCsvRow[]>([]);
  const [grnIdemKey, setGrnIdemKey] = useState(() =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `grn-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowLinkPoModal(false);
        setPayTarget(null);
        setRecallPurchase(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (activeStoreId && activeStoreId !== 'ALL') {
      setGrnStoreId(activeStoreId);
    } else if (user?.role === 'CENTRAL_ADMIN') {
      setGrnStoreId('');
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
    const baseQs = new URLSearchParams();
    if (activeStoreId && activeStoreId !== 'ALL') baseQs.set('storeId', activeStoreId);

    const grnQs = new URLSearchParams(baseQs);
    grnQs.set('page', String(page));
    grnQs.set('pageSize', '20');
    if (debouncedQ) grnQs.set('q', debouncedQ);
    if (paymentStatusFilter !== 'ALL') grnQs.set('paymentStatus', paymentStatusFilter);
    if (dateFrom) grnQs.set('dateFrom', dateFrom);
    if (dateTo) grnQs.set('dateTo', dateTo);

    const qsStr = baseQs.toString() ? `?${baseQs.toString()}` : '';
    const [pRes, sRes, poRes, grnRes] = await Promise.all([
      fetch('/api/products', { cache: 'no-store' }),
      fetch(`/api/suppliers${qsStr}`, { cache: 'no-store' }),
      fetch(`/api/purchase-orders${qsStr}`, { cache: 'no-store' }),
      fetch(`/api/purchases?${grnQs.toString()}`, { cache: 'no-store' }),
    ]);
    const [pJson, sJson, poJson, grnJson] = await Promise.all([
      pRes.json(),
      sRes.json(),
      poRes.json(),
      grnRes.json(),
    ]);
    const prods: Product[] = pJson.products || [];
    const sups: Supplier[] = sJson.suppliers || [];
    const posList: PurchaseOrder[] = (poJson.purchaseOrders || []).filter(
      (po: PurchaseOrder) => po.status === 'PENDING' || po.status === 'PARTIALLY_RECEIVED'
    );
    setProducts(prods);
    setSuppliers(sups);
    setOpenPos(posList);
    setPurchases(grnJson.purchases || []);
    setTotal(grnJson.total ?? (grnJson.purchases?.length || 0));
    setTotalPages(grnJson.totalPages ?? 1);

    if (sups.length > 0) {
      setGrnSupplierId((prev) => prev || sups[0].id);
    }
  }, [activeStoreId, user?.role, debouncedQ, paymentStatusFilter, dateFrom, dateTo, page]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const applyLinkedPo = useCallback(
    (po: PurchaseOrder) => {
      setLinkedPo(po);
      setGrnStoreId(po.storeId);
      setGrnSupplierId(po.supplierId);
      setUnmatchedCsvRows([]);
      setShowAddForm(true);
      setShowLinkPoModal(false);
      const defaultExpiry = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
      setGrnItems(
        po.items
          .filter((i) => i.pendingUnits > 0)
          .map((i, idx) => ({
            poItemId: i.id,
            productId: i.productId,
            batchNumber: `B-${Date.now().toString().slice(-4)}-${idx + 1}`,
            expiryDate: defaultExpiry,
            qtyPacks: Math.max(1, Math.floor(i.pendingUnits / (i.product.unitsPerPack || 1))),
            freePacks: 0,
            ptrPerPack: Number(i.expectedPtrPerPack ?? i.product.defaultPtrPerPack ?? 0) || 0,
            mrpPerPack: Number(i.product.mrpPerPack ?? 0) || 0,
            discountPercent: 0,
            schemeAmount: 0,
            gstPercent: Number(i.product.gstPercent ?? 5) || 0,
          }))
      );
      notify({
        type: 'info',
        title: `LINKED ${po.poNumber}`,
        message: 'Pending PO items pre-filled. Enter Supplier Bill #, Batch #, and Expiry to save.',
      });
    },
    [notify]
  );

  useEffect(() => {
    const linkPoId = searchParams.get('linkPoId');
    if (linkPoId && openPos.length > 0 && !linkedPo) {
      const match = openPos.find((p) => p.id === linkPoId);
      if (match) applyLinkedPo(match);
    }
  }, [searchParams, openPos, linkedPo, applyLinkedPo]);

  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const skuMap = useMemo(
    () => new Map(products.map((p) => [p.sku.toUpperCase(), p])),
    [products]
  );

  const openNewDirectPurchase = () => {
    setLinkedPo(null);
    setUnmatchedCsvRows([]);
    setShowAddForm(true);
    if (grnItems.length === 0 && products.length > 0) {
      const p = products[0];
      setGrnItems([
        {
          poItemId: null,
          productId: p.id,
          batchNumber: `B-${Date.now().toString().slice(-4)}`,
          expiryDate: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
          qtyPacks: 5,
          freePacks: 0,
          ptrPerPack: Number(p.defaultPtrPerPack) || 0,
          mrpPerPack: Number(p.mrpPerPack) || 0,
          discountPercent: 0,
          schemeAmount: 0,
          gstPercent: Number(p.gstPercent) || 5,
        },
      ]);
    }
  };

  const addBlankGrnRow = () => {
    if (products.length === 0) return;
    const p = products[0];
    setGrnItems((prev) => [
      ...prev,
      {
        poItemId: null,
        productId: p.id,
        batchNumber: `B-${Date.now().toString().slice(-4)}-${prev.length + 1}`,
        expiryDate: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
        qtyPacks: 5,
        freePacks: 0,
        ptrPerPack: Number(p.defaultPtrPerPack) || 0,
        mrpPerPack: Number(p.mrpPerPack) || 0,
        discountPercent: 0,
        schemeAmount: 0,
        gstPercent: Number(p.gstPercent) || 5,
      },
    ]);
  };

  const handleCsvUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        const imported: GrnDraftRow[] = [];
        const unmatched: UnmatchedCsvRow[] = [];
        results.data.forEach((row, idx) => {
          const skuKey = (row.sku || row.SKU || '').trim().toUpperCase();
          const prod = skuMap.get(skuKey);
          const expiryDate = (row.expiryDate || row.expiry || '').trim();
          const batchNumber = (row.batchNumber || row.batch || `CSV-${idx + 1}`).trim();
          const qtyPacks = Math.max(1, parseInt(row.qtyPacks || row.qty || '1', 10) || 1);
          const freePacks = Math.max(0, parseInt(row.freePacks || row.free || '0', 10) || 0);
          const rawPtr = parseFloat(row.ptrPerPack || row.ptr || '');
          const rawMrp = parseFloat(row.mrpPerPack || row.mrp || '');
          const rawGst = parseFloat(row.gstPercent || row.gst || '');
          const discountPercent = parseFloat(row.discountPercent || row.discount || '0') || 0;
          const schemeAmount = parseFloat(row.schemeAmount || '0') || 0;

          if (!prod) {
            unmatched.push({
              id: `unmatched-${Date.now()}-${idx}`,
              rowNumber: idx + 1,
              rawSku: skuKey || '(BLANK)',
              batchNumber,
              expiryDate,
              qtyPacks,
              freePacks,
              ptrPerPack: Number.isFinite(rawPtr) ? rawPtr : null,
              mrpPerPack: Number.isFinite(rawMrp) ? rawMrp : null,
              discountPercent,
              schemeAmount,
              gstPercent: Number.isFinite(rawGst) ? rawGst : null,
            });
            return;
          }

          imported.push({
            poItemId: null,
            productId: prod.id,
            batchNumber,
            expiryDate,
            qtyPacks,
            freePacks,
            ptrPerPack: Number.isFinite(rawPtr) ? rawPtr : Number(prod.defaultPtrPerPack) || 0,
            mrpPerPack: Number.isFinite(rawMrp) ? rawMrp : Number(prod.mrpPerPack) || 0,
            discountPercent,
            schemeAmount,
            gstPercent: Number.isFinite(rawGst) ? rawGst : Number(prod.gstPercent) || 5,
          });
        });

        if (imported.length === 0 && unmatched.length === 0) {
          notify({
            type: 'error',
            title: 'CSV IMPORT FAILED',
            message:
              'Expected CSV columns: sku,batchNumber,expiryDate,qtyPacks,freePacks,ptrPerPack,mrpPerPack,discountPercent,gstPercent',
          });
          return;
        }

        setShowAddForm(true);
        setGrnItems(imported);
        setUnmatchedCsvRows(unmatched);

        const badExpiryCount = imported.filter((r) => getExpiryStatus(r.expiryDate) !== 'OK').length;
        if (unmatched.length > 0 || badExpiryCount > 0) {
          notify({
            type: 'error',
            title: 'CSV NEEDS REVIEW BEFORE SAVING',
            message: `${unmatched.length} unmatched SKU row(s) and ${badExpiryCount} missing/past-expiry line(s) must be fixed or removed.`,
          });
        } else {
          notify({
            type: 'success',
            title: `IMPORTED ${imported.length} LINE(S) FROM CSV`,
          });
        }
      },
    });
    e.target.value = '';
  };

  const resolveUnmatchedCsvRow = (rowId: string, productId: string) => {
    const prod = productMap.get(productId);
    const row = unmatchedCsvRows.find((u) => u.id === rowId);
    if (!prod || !row) return;
    setGrnItems((prev) => [
      ...prev,
      {
        poItemId: null,
        productId: prod.id,
        batchNumber: row.batchNumber,
        expiryDate: row.expiryDate,
        qtyPacks: row.qtyPacks,
        freePacks: row.freePacks,
        ptrPerPack: row.ptrPerPack ?? (Number(prod.defaultPtrPerPack) || 0),
        mrpPerPack: row.mrpPerPack ?? (Number(prod.mrpPerPack) || 0),
        discountPercent: row.discountPercent,
        schemeAmount: row.schemeAmount,
        gstPercent: row.gstPercent ?? (Number(prod.gstPercent) || 5),
      },
    ]);
    setUnmatchedCsvRows((prev) => prev.filter((u) => u.id !== rowId));
  };

  const invalidExpiryCount = grnItems.filter((r) => getExpiryStatus(r.expiryDate) !== 'OK').length;

  const nearExpiryCutoff = new Date(Date.now() + 90 * 86400000);
  const grnSummary = grnItems.reduce(
    (acc, item) => {
      const prod = productMap.get(item.productId);
      if (!prod || item.qtyPacks <= 0) return acc;
      const calc = calculatePurchaseLine({
        qtyPacks: Number(item.qtyPacks) || 0,
        freePacks: Number(item.freePacks) || 0,
        unitsPerPack: prod.unitsPerPack,
        ptrPerPack: Number(item.ptrPerPack) || 0,
        mrpPerPack: Number(item.mrpPerPack) || 0,
        discountPercent: Number(item.discountPercent) || 0,
        schemeAmount: Number(item.schemeAmount) || 0,
        gstPercent: Number(item.gstPercent) || 0,
      });
      const exp = new Date(item.expiryDate);
      const isNearExp = !isNaN(exp.getTime()) && exp <= nearExpiryCutoff;
      return {
        totalUnits: acc.totalUnits + calc.unitsReceived,
        totalBase: acc.totalBase + calc.lineBase,
        totalGst: acc.totalGst + calc.lineGst,
        netPayable: acc.netPayable + calc.lineTotal,
        marginSum: acc.marginSum + calc.marginPercentOnMrp,
        nearExpiryCount: acc.nearExpiryCount + (isNearExp ? 1 : 0),
        count: acc.count + 1,
      };
    },
    {
      totalUnits: 0,
      totalBase: 0,
      totalGst: 0,
      netPayable: 0,
      marginSum: 0,
      nearExpiryCount: 0,
      count: 0,
    }
  );

  const handleSaveGrn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!grnStoreId) {
      notify({
        type: 'error',
        title: 'RECEIVING STORE REQUIRED',
        message: 'Select a target store or warehouse before saving the GRN.',
      });
      return;
    }
    if (!supplierBillNo.trim()) {
      notify({
        type: 'error',
        title: 'MISSING SUPPLIER BILL NO',
        message: 'Please enter the invoice / bill number from the supplier delivery.',
      });
      return;
    }
    if (unmatchedCsvRows.length > 0) {
      notify({
        type: 'error',
        title: 'UNMATCHED CSV SKUS REMAIN',
        message: `Assign or remove ${unmatchedCsvRows.length} unmatched CSV row(s) before saving this GRN.`,
      });
      return;
    }
    if (invalidExpiryCount > 0) {
      notify({
        type: 'error',
        title: 'MISSING OR PAST EXPIRY DATE',
        message: `Fix ${invalidExpiryCount} batch line(s) with missing or expired dates before saving.`,
      });
      return;
    }
    if (grnItems.length === 0) {
      notify({
        type: 'error',
        title: 'NO BATCH LINES',
        message: 'Add at least one medicine batch line (or Link a PO / Upload CSV).',
      });
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/purchases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storeId: grnStoreId,
          supplierId: grnSupplierId,
          poId: linkedPo?.id || null,
          supplierBillNo: supplierBillNo.trim(),
          idempotencyKey: grnIdemKey,
          billDate,
          dueDate,
          items: grnItems.map((it) => ({
            ...it,
            qtyPacks: Number(it.qtyPacks),
            freePacks: Number(it.freePacks) || 0,
            ptrPerPack: Number(it.ptrPerPack),
            mrpPerPack: Number(it.mrpPerPack),
            discountPercent: Number(it.discountPercent) || 0,
            schemeAmount: Number(it.schemeAmount) || 0,
            gstPercent: Number(it.gstPercent),
          })),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'COULD NOT SAVE PURCHASE',
          message: json.error || 'Validation failed',
        });
        return;
      }
      notify({
        type: 'success',
        title: `SAVED ${json.purchase.grnNumber}`,
        message: `Store stock increased & ₹${Number(json.purchase.netPayable).toFixed(2)} posted to supplier payables.`,
      });
      setGrnItems([]);
      setUnmatchedCsvRows([]);
      setLinkedPo(null);
      setSupplierBillNo('');
      setGrnIdemKey(
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `grn-${Date.now()}-${Math.random().toString(36).slice(2)}`
      );
      setShowAddForm(false);
      loadData();
    } catch {
      notify({ type: 'error', title: 'NETWORK ERROR', message: 'Failed to save purchase.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payTarget) return;
    setPaying(true);
    try {
      const res = await fetch('/api/supplier-payments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          purchaseId: payTarget.id,
          amount: Number(payAmount),
          paymentMode: payMode,
          referenceNo: payRef || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'PAYMENT FAILED',
          message: json.error || 'Could not record payment',
        });
        return;
      }
      notify({
        type: 'success',
        title: `SETTLED ₹${Number(payAmount).toFixed(2)}`,
        message: `${payTarget.grnNumber} status is now ${json.purchase.paymentStatus}.`,
      });
      setPayTarget(null);
      setPayAmount('');
      setPayMode('UPI');
      setPayRef('');
      loadData();
    } finally {
      setPaying(false);
    }
  };

  const handleRecallDelivery = async () => {
    if (!recallPurchase) return;
    if (recallReason.trim().length < 3) {
      notify({
        type: 'error',
        title: 'RECALL REASON REQUIRED',
        message: 'Enter a reason (min 3 characters) to recall this supplier delivery.',
      });
      return;
    }
    setRecallingDelivery(true);
    try {
      const res = await fetch(`/api/purchases/${recallPurchase.id}/recall`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: recallReason.trim() }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'DELIVERY RECALL FAILED',
          message: json.error || 'Could not recall delivery',
        });
        return;
      }
      notify({
        type: 'success',
        title: `RECALLED DELIVERY ${json.grnNumber}`,
        message: `Quarantined ${json.recalledBatchCount} batch(es). ${json.affectedSales.length} sale bill(s) & ${json.inTransitShipments.length} in-transit shipment(s) flagged.`,
      });
      setRecallPurchase(null);
      setRecallReason('');
      loadData();
    } finally {
      setRecallingDelivery(false);
    }
  };

  if (user?.role === 'CASHIER') {
    return (
      <div className="p-8 bg-red-50 border border-red-200 text-red-800 text-xs font-mono uppercase">
        403 FORBIDDEN • PURCHASES & SUPPLIER PAYABLES ARE RESTRICTED TO STORE MANAGERS & CENTRAL ADMIN
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between pb-6 border-b border-black/[0.08] gap-4">
        <div>
          <div className="label-xs text-[#6b7280] mb-2">04 • GOODS RECEIPT & PAYABLES</div>
          <h1 className="text-3xl md:text-4xl font-normal tracking-tight uppercase leading-none">
            PURCHASES (GRN)
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setShowLinkPoModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 bg-white border border-black/15 hover:border-[#1d80f2] text-[#141414] label-xs transition-colors"
          >
            <Link2 className="w-3.5 h-3.5 text-[#1d80f2]" />
            LINK PO ({openPos.length})
          </button>
          <label className="inline-flex items-center gap-1.5 px-3.5 py-2.5 bg-white border border-black/15 hover:border-[#1d80f2] text-[#141414] label-xs cursor-pointer transition-colors">
            <Upload className="w-3.5 h-3.5 text-[#0b2447]" />
            IMPORT CSV
            <input type="file" accept=".csv" onChange={handleCsvUpload} className="hidden" />
          </label>
          <button
            type="button"
            onClick={() => (showAddForm ? setShowAddForm(false) : openNewDirectPurchase())}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-[#1d80f2] hover:bg-[#166ad0] text-white label-xs transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            {showAddForm ? 'CLOSE ADD PURCHASE' : 'ADD PURCHASE'}
          </button>
        </div>
      </div>

      {/* Add Purchase (GRN) Panel */}
      {showAddForm && (
        <form
          onSubmit={handleSaveGrn}
          className="bg-white border border-black/[0.08] p-6 space-y-5 animate-fadeIn"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.06] pb-3">
            <div className="flex items-center gap-3">
              <h2 className="text-sm font-bold uppercase tracking-tight">NEW PURCHASE BILL (GRN)</h2>
              {linkedPo ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 bg-[#eef4fb] border border-[#1d80f2]/40 text-[#0b2447] label-mono text-[11px] font-semibold">
                  LINKED: {linkedPo.poNumber}
                  <button
                    type="button"
                    onClick={() => {
                      setLinkedPo(null);
                      setGrnItems((prev) => prev.map((r) => ({ ...r, poItemId: null })));
                    }}
                    title="Unlink PO"
                    className="text-[#0b2447] hover:text-red-700"
                  >
                    <Unlink className="w-3 h-3" />
                  </button>
                </span>
              ) : (
                <span className="label-mono text-[11px] text-[#6b7280]">
                  DIRECT PURCHASE (NO PO)
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowLinkPoModal(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#1d80f2]/40 bg-[#eef4fb] hover:bg-[#1d80f2] hover:text-white text-[#0b2447] label-xs text-[11px] transition-colors"
            >
              <Link2 className="w-3.5 h-3.5" /> {linkedPo ? 'CHANGE LINKED PO' : 'LINK EXISTING PO'}
            </button>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <div>
              <label className="label-xs text-[#6b7280] block mb-1">RECEIVING STORE *</label>
              <select
                required
                value={grnStoreId}
                onChange={(e) => setGrnStoreId(e.target.value)}
                disabled={user?.role !== 'CENTRAL_ADMIN' || Boolean(linkedPo)}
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
                value={grnSupplierId}
                onChange={(e) => setGrnSupplierId(e.target.value)}
                disabled={Boolean(linkedPo)}
                className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs outline-none focus:border-[#1d80f2] disabled:bg-black/[0.04]"
              >
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label-xs text-[#6b7280] block mb-1">SUPPLIER BILL NO *</label>
              <input
                value={supplierBillNo}
                onChange={(e) => setSupplierBillNo(e.target.value)}
                placeholder="ML-2026-9901"
                className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs font-mono uppercase outline-none focus:border-[#1d80f2]"
              />
            </div>
            <div>
              <label className="label-xs text-[#6b7280] block mb-1">BILL DATE</label>
              <input
                type="date"
                value={billDate}
                onChange={(e) => setBillDate(e.target.value)}
                className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs font-mono outline-none focus:border-[#1d80f2]"
              />
            </div>
            <div>
              <label className="label-xs text-[#6b7280] block mb-1">DUE DATE</label>
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs font-mono outline-none focus:border-[#1d80f2]"
              />
            </div>
          </div>

          <div className="overflow-visible border border-black/[0.08]">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                  <th className="label-xs text-[#6b7280] p-2 text-left">PRODUCT</th>
                  <th className="label-xs text-[#6b7280] p-2 text-left">BATCH #</th>
                  <th className="label-xs text-[#6b7280] p-2 text-left">EXPIRY</th>
                  <th className="label-xs text-[#6b7280] p-2 text-right">PACKS</th>
                  <th className="label-xs text-[#6b7280] p-2 text-right">FREE</th>
                  <th className="label-xs text-[#6b7280] p-2 text-right">PTR</th>
                  <th className="label-xs text-[#6b7280] p-2 text-right">MRP</th>
                  <th className="label-xs text-[#6b7280] p-2 text-right">DISC%</th>
                  <th className="label-xs text-[#6b7280] p-2 text-right">GST%</th>
                  <th className="p-2 w-8"></th>
                </tr>
              </thead>
              <tbody>
                {grnItems.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="p-6 text-center font-mono text-xs uppercase text-[#6b7280]">
                      CLICK &ldquo;+ ADD BATCH LINE&rdquo; BELOW, LINK A PO, OR IMPORT CSV
                    </td>
                  </tr>
                ) : (
                  grnItems.map((row, idx) => (
                    <tr key={idx} className="border-b border-black/[0.05]">
                      <td className="p-1.5 min-w-[230px]">
                        <ProductCombobox
                          compact
                          products={products}
                          value={row.productId}
                          onChange={(productId) => {
                            const p = productMap.get(productId);
                            const copy = [...grnItems];
                            copy[idx] = {
                              ...copy[idx],
                              productId,
                              ptrPerPack: p ? Number(p.defaultPtrPerPack) || 0 : 0,
                              mrpPerPack: p ? Number(p.mrpPerPack) || 0 : 0,
                              gstPercent: p ? Number(p.gstPercent) || 0 : 5,
                            };
                            setGrnItems(copy);
                          }}
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          value={row.batchNumber}
                          onChange={(e) => {
                            const copy = [...grnItems];
                            copy[idx].batchNumber = e.target.value;
                            setGrnItems(copy);
                          }}
                          className="w-24 px-1.5 py-1 border border-black/15 bg-[#f7fafd] font-mono outline-none focus:border-[#1d80f2]"
                        />
                      </td>
                      <td className="p-1.5">
                        {(() => {
                          const expStatus = getExpiryStatus(row.expiryDate);
                          return (
                            <div className="space-y-0.5">
                              <input
                                type="date"
                                value={row.expiryDate}
                                onChange={(e) => {
                                  const copy = [...grnItems];
                                  copy[idx].expiryDate = e.target.value;
                                  setGrnItems(copy);
                                }}
                                className={`px-1.5 py-1 border font-mono outline-none ${
                                  expStatus === 'OK'
                                    ? 'border-black/15 bg-[#f7fafd] focus:border-[#1d80f2]'
                                    : 'border-red-500 bg-red-50 text-red-900'
                                }`}
                              />
                              {expStatus !== 'OK' && (
                                <div className="font-mono text-[9px] text-red-700 font-bold uppercase">
                                  {expStatus === 'MISSING'
                                    ? 'EXPIRY REQUIRED'
                                    : expStatus === 'EXPIRED'
                                    ? 'PAST EXPIRY'
                                    : 'INVALID DATE'}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </td>
                      <td className="p-1.5">
                        <input
                          type="number"
                          min={1}
                          value={row.qtyPacks}
                          onChange={(e) => {
                            const copy = [...grnItems];
                            copy[idx].qtyPacks = Math.max(1, Number(e.target.value) || 1);
                            setGrnItems(copy);
                          }}
                          className="w-16 px-1.5 py-1 border border-black/15 bg-[#f7fafd] font-mono text-right outline-none focus:border-[#1d80f2]"
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          type="number"
                          min={0}
                          value={row.freePacks}
                          onChange={(e) => {
                            const copy = [...grnItems];
                            copy[idx].freePacks = Math.max(0, Number(e.target.value) || 0);
                            setGrnItems(copy);
                          }}
                          className="w-14 px-1.5 py-1 border border-black/15 bg-[#f7fafd] font-mono text-right outline-none focus:border-[#1d80f2]"
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          type="number"
                          step="0.01"
                          value={Number.isFinite(row.ptrPerPack) ? row.ptrPerPack : 0}
                          onChange={(e) => {
                            const copy = [...grnItems];
                            copy[idx].ptrPerPack = Number(e.target.value) || 0;
                            setGrnItems(copy);
                          }}
                          className="w-20 px-1.5 py-1 border border-black/15 bg-[#f7fafd] font-mono text-right outline-none focus:border-[#1d80f2]"
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          type="number"
                          step="0.01"
                          value={Number.isFinite(row.mrpPerPack) ? row.mrpPerPack : 0}
                          onChange={(e) => {
                            const copy = [...grnItems];
                            copy[idx].mrpPerPack = Number(e.target.value) || 0;
                            setGrnItems(copy);
                          }}
                          className="w-20 px-1.5 py-1 border border-black/15 bg-[#f7fafd] font-mono text-right outline-none focus:border-[#1d80f2]"
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          type="number"
                          step="0.01"
                          value={Number.isFinite(row.discountPercent) ? row.discountPercent : 0}
                          onChange={(e) => {
                            const copy = [...grnItems];
                            copy[idx].discountPercent = Number(e.target.value) || 0;
                            setGrnItems(copy);
                          }}
                          className="w-14 px-1.5 py-1 border border-black/15 bg-[#f7fafd] font-mono text-right outline-none focus:border-[#1d80f2]"
                        />
                      </td>
                      <td className="p-1.5">
                        <input
                          type="number"
                          step="0.01"
                          value={Number.isFinite(row.gstPercent) ? row.gstPercent : 0}
                          onChange={(e) => {
                            const copy = [...grnItems];
                            copy[idx].gstPercent = Number(e.target.value) || 0;
                            setGrnItems(copy);
                          }}
                          className="w-14 px-1.5 py-1 border border-black/15 bg-[#f7fafd] font-mono text-right outline-none focus:border-[#1d80f2]"
                        />
                      </td>
                      <td className="p-1.5">
                        <button
                          type="button"
                          onClick={() => setGrnItems(grnItems.filter((_, i) => i !== idx))}
                          className="text-red-600 hover:text-red-800 p-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            <div className="bg-[#f7fafd] px-3 py-2.5 border-t border-black/[0.08] flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={addBlankGrnRow}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-black/15 hover:border-[#1d80f2] label-xs text-[11px]"
              >
                <Plus className="w-3.5 h-3.5 text-[#1d80f2]" /> ADD BATCH LINE
              </button>
              {linkedPo && (
                <div className="flex flex-wrap items-center gap-2">
                  {grnItems.map((row, idx) => {
                    const poLine = linkedPo.items.find(
                      (pi) => pi.id === row.poItemId || pi.productId === row.productId
                    );
                    const prod = productMap.get(row.productId);
                    if (!poLine || !prod) return null;
                    const totalNewUnits =
                      ((Number(row.qtyPacks) || 0) + (Number(row.freePacks) || 0)) *
                      prod.unitsPerPack;
                    const overUnits = totalNewUnits - poLine.pendingUnits;
                    const expectedPtr = Number(poLine.expectedPtrPerPack);
                    const ptrDiff = (Number(row.ptrPerPack) || 0) - expectedPtr;
                    return (
                      <React.Fragment key={`warn-${idx}`}>
                        {overUnits > 0 && (
                          <span className="px-2 py-0.5 bg-amber-100 border border-amber-300 text-amber-900 font-mono text-[10px]">
                            {prod.name}: +{overUnits} U OVER PO (USE FREE IF BONUS SCHEME)
                          </span>
                        )}
                        {Math.abs(ptrDiff) > 0.01 && (
                          <span className="px-2 py-0.5 bg-amber-100 border border-amber-300 text-amber-900 font-mono text-[10px]">
                            {prod.name}: PTR DIFF VS PO (EXP ₹{expectedPtr.toFixed(2)}, BILL ₹
                            {(Number(row.ptrPerPack) || 0).toFixed(2)})
                          </span>
                        )}
                      </React.Fragment>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {unmatchedCsvRows.length > 0 && (
            <div className="border border-red-300 bg-red-50/70 p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="label-xs text-red-800 flex items-center gap-1.5 font-bold">
                  <AlertTriangle className="w-4 h-4" /> UNMATCHED CSV ROWS ({unmatchedCsvRows.length}) — ASSIGN CATALOG SKU OR REMOVE TO SAVE
                </div>
              </div>
              <div className="space-y-2">
                {unmatchedCsvRows.map((u) => (
                  <div
                    key={u.id}
                    className="bg-white border border-red-200 p-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2"
                  >
                    <div className="font-mono text-[11px] space-y-0.5">
                      <div>
                        <span className="font-bold text-red-700">ROW {u.rowNumber}</span> • UNKNOWN SKU:{' '}
                        <span className="px-1.5 py-0.5 bg-red-50 border border-red-200 font-bold text-[#141414]">
                          {u.rawSku}
                        </span>
                      </div>
                      <div className="text-[#6b7280]">
                        BATCH: {u.batchNumber} • EXPIRY: {u.expiryDate || 'MISSING'} • PACKS: {u.qtyPacks}
                        {u.freePacks > 0 ? `+${u.freePacks} FREE` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 min-w-[280px]">
                      <div className="flex-1">
                        <ProductCombobox
                          compact
                          products={products}
                          value=""
                          onChange={(pid) => resolveUnmatchedCsvRow(u.id, pid)}
                          placeholder="ASSIGN GLOBAL PRODUCT..."
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setUnmatchedCsvRows((prev) => prev.filter((item) => item.id !== u.id))
                        }
                        className="px-2.5 py-1.5 border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 label-xs text-[10px]"
                      >
                        REMOVE
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-4 bg-[#f7fafd] border border-black/[0.08] p-4 text-xs">
            <div className="flex flex-wrap gap-5 items-center font-mono">
              <span>
                UNITS: <b>{grnSummary.totalUnits}</b>
              </span>
              <span>
                BASE: <b>₹{grnSummary.totalBase.toFixed(2)}</b>
              </span>
              <span>
                GST: <b>₹{grnSummary.totalGst.toFixed(2)}</b>
              </span>
              <span>
                AVG MARGIN:{' '}
                <b>
                  {grnSummary.count > 0 ? (grnSummary.marginSum / grnSummary.count).toFixed(1) : '0.0'}%
                </b>
              </span>
              {unmatchedCsvRows.length > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-red-100 border border-red-300 text-red-800 font-semibold">
                  <AlertTriangle className="w-3 h-3" /> {unmatchedCsvRows.length} UNMATCHED SKU
                </span>
              )}
              {invalidExpiryCount > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-red-100 border border-red-300 text-red-800 font-semibold">
                  <AlertTriangle className="w-3 h-3" /> {invalidExpiryCount} BAD EXPIRY
                </span>
              )}
              {grnSummary.nearExpiryCount > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-100 border border-amber-300 text-amber-800 font-semibold">
                  <AlertTriangle className="w-3 h-3" /> {grnSummary.nearExpiryCount} NEAR-EXPIRY
                </span>
              )}
            </div>
            <div className="flex items-center gap-3">
              <span className="font-mono text-sm">
                NET PAYABLE: <b>₹{grnSummary.netPayable.toFixed(2)}</b>
              </span>
              <button
                type="button"
                onClick={() => {
                  setShowAddForm(false);
                  setLinkedPo(null);
                  setUnmatchedCsvRows([]);
                }}
                className="px-3.5 py-2 border border-black/15 bg-white hover:bg-black/5 label-xs"
              >
                CANCEL
              </button>
              <button
                type="submit"
                disabled={submitting || unmatchedCsvRows.length > 0 || invalidExpiryCount > 0}
                className="px-5 py-2 bg-[#1d80f2] hover:bg-[#166ad0] disabled:opacity-50 text-white label-xs"
              >
                {submitting ? 'SAVING...' : 'SAVE GRN & UPDATE STOCK'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Supplies / Purchases History Table */}
      <div className="bg-white border border-black/[0.08] overflow-x-auto">
        <div className="px-6 py-4 border-b border-black/[0.08] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="label-xs text-[#6b7280]">SUPPLIES REGISTER</div>
            <h2 className="text-lg font-bold uppercase tracking-tight">
              PURCHASE BILLS ({total})
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#6b7280] absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="GRN #, BILL #, DISTRIBUTOR, PO #..."
                className="pl-8 pr-3 py-1.5 border border-black/15 bg-[#f7fafd] font-mono text-[11px] w-60 outline-none focus:border-[#1d80f2]"
              />
            </div>
            <select
              value={paymentStatusFilter}
              onChange={(e) => {
                setPaymentStatusFilter(e.target.value as typeof paymentStatusFilter);
                setPage(1);
              }}
              className="px-2.5 py-1.5 border border-black/15 bg-[#f7fafd] font-mono text-[11px] uppercase outline-none focus:border-[#1d80f2]"
            >
              <option value="ALL">ALL STATUS</option>
              <option value="DUE">DUE</option>
              <option value="PARTIAL">PARTIAL</option>
              <option value="PAID">PAID</option>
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
            {(searchText || paymentStatusFilter !== 'ALL' || dateFrom || dateTo) && (
              <button
                type="button"
                onClick={() => {
                  setSearchText('');
                  setDebouncedQ('');
                  setPaymentStatusFilter('ALL');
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
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">GRN # & DATES</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">STORE & DISTRIBUTOR</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">BILL # / LINKED PO</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">BATCHES RECEIVED</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-right">BILLED / DUE</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">STATUS</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-right">ACTIONS</th>
            </tr>
          </thead>
          <tbody>
            {purchases.length === 0 ? (
              <tr>
                <td colSpan={7} className="p-8 text-center font-mono text-xs uppercase text-[#6b7280]">
                  NO PURCHASE BILLS RECORDED FOR THIS SCOPE
                </td>
              </tr>
            ) : (
              purchases.map((p) => {
                const net = Number(p.netPayable);
                const paid = Number(p.paidAmount);
                const due = Math.max(0, net - paid);
                return (
                  <tr key={p.id} className="border-b border-black/[0.05] hover:bg-[#f7fafd] align-top">
                    <td className="px-4 py-3">
                      <div className="font-mono font-bold text-[#0b2447]">{p.grnNumber}</div>
                      <div className="font-mono text-[11px] text-[#6b7280]">
                        BILL: {new Date(p.billDate).toISOString().slice(0, 10)}
                      </div>
                      <div className="font-mono text-[10px] text-[#6b7280]">
                        ENTRY: {formatIstDateTime(p.createdAt)}
                      </div>
                      <div className="text-[11px] text-[#6b7280]">By {p.createdBy.name}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-mono font-semibold">{p.store.code}</div>
                      <div className="text-[#6b7280]">{p.supplier.name}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px]">
                      <div className="font-semibold text-[#141414]">{p.supplierBillNo}</div>
                      <div className="text-[#6b7280]">
                        PO: {p.purchaseOrder?.poNumber ?? 'DIRECT (NO PO)'}
                      </div>
                    </td>
                    <td className="px-4 py-3 space-y-0.5">
                      {p.items.map((it) => (
                        <div key={it.id} className="text-[11px]">
                          {it.product.name} •{' '}
                          <span className="font-mono font-semibold">{it.batch.batchNumber}</span> (
                          {it.unitsReceived} U)
                          {it.batch.status === 'RECALLED' && (
                            <span className="ml-1.5 text-red-700 font-mono font-bold">[RECALLED]</span>
                          )}
                        </div>
                      ))}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      <div className="font-semibold">₹{net.toFixed(2)}</div>
                      {due > 0 && (
                        <div className="text-[11px] text-red-700">DUE: ₹{due.toFixed(2)}</div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`label-mono text-[11px] px-2 py-0.5 border uppercase ${
                          p.paymentStatus === 'PAID'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : p.paymentStatus === 'PARTIAL'
                            ? 'bg-amber-100 text-amber-800 border-amber-300'
                            : 'bg-red-50 text-red-700 border-red-200'
                        }`}
                      >
                        {p.paymentStatus}
                      </span>
                      {(p.payments?.length ?? 0) > 0 && (
                        <div className="mt-1.5 space-y-1 min-w-[165px]">
                          {p.payments!.map((pm) => (
                            <div
                              key={pm.id}
                              className="font-mono text-[10px] leading-tight text-[#374151] bg-[#f7fafd] border border-black/[0.06] px-2 py-1"
                            >
                              <div className="font-semibold text-[#0b2447]">
                                ₹{Number(pm.amount).toFixed(2)} • {pm.paymentMode}
                              </div>
                              {pm.referenceNo && (
                                <div className="text-[#6b7280] break-all">REF: {pm.referenceNo}</div>
                              )}
                              <div className="text-[#6b7280]">
                                {formatIstDateTime(pm.paidAt)}
                                {pm.recordedBy?.name ? ` • ${pm.recordedBy.name}` : ''}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                      {p.paymentStatus !== 'PAID' && (
                        <button
                          type="button"
                          onClick={() => {
                            setPayTarget(p);
                            setPayAmount(due.toFixed(2));
                            setPayMode('UPI');
                            setPayRef('');
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#1d80f2] hover:bg-[#166ad0] text-white label-xs text-[10px]"
                        >
                          <IndianRupee className="w-3 h-3" /> PAY
                        </button>
                      )}
                      {(() => {
                        const allRecalled =
                          p.items.length > 0 && p.items.every((it) => it.batch.status === 'RECALLED');
                        if (allRecalled) {
                          return (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-red-300 bg-red-100 text-red-800 label-mono text-[10px] font-semibold">
                              <ShieldAlert className="w-3 h-3" /> GRN RECALLED
                            </span>
                          );
                        }
                        if (user?.role === 'CENTRAL_ADMIN') {
                          return (
                            <button
                              type="button"
                              onClick={() => {
                                setRecallPurchase(p);
                                setRecallReason('');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 label-xs text-[10px]"
                            >
                              <ShieldAlert className="w-3 h-3" /> RECALL GRN
                            </button>
                          );
                        }
                        return null;
                      })()}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
        <div className="px-6 py-3 border-t border-black/[0.08] bg-[#f7fafd] flex items-center justify-between text-xs font-mono">
          <span className="text-[#6b7280]">
            PAGE {page} OF {totalPages} • {total} BILLS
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

      {/* Link PO Modal */}
      {showLinkPoModal && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-black/15 max-w-2xl w-full p-6 space-y-4 max-h-[85vh] flex flex-col shadow-lg animate-fadeIn">
            <div className="flex justify-between items-start border-b border-black/[0.08] pb-3">
              <div>
                <div className="label-xs text-[#6b7280]">PROCUREMENT LINK</div>
                <h3 className="text-xl font-normal uppercase tracking-tight">
                  LINK OPEN PURCHASE ORDER
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowLinkPoModal(false)}
                aria-label="Close"
                className="w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="overflow-auto space-y-2.5">
              {openPos.length === 0 ? (
                <p className="font-mono text-xs uppercase text-[#6b7280] py-8 text-center">
                  NO OPEN PURCHASE ORDERS AVAILABLE TO LINK
                </p>
              ) : (
                openPos.map((po) => (
                  <div
                    key={po.id}
                    className="p-3.5 border border-black/[0.08] hover:border-[#1d80f2] flex items-center justify-between gap-3 transition-colors"
                  >
                    <div className="text-xs space-y-1">
                      <div className="font-mono font-bold text-[#0b2447]">
                        {po.poNumber} • {po.store.code} • {po.supplier.name}
                      </div>
                      <div className="text-[#6b7280]">
                        {po.items
                          .filter((i) => i.pendingUnits > 0)
                          .map((i) => `${i.product.name} (${i.pendingUnits} pending units)`)
                          .join(', ')}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => applyLinkedPo(po)}
                      className="shrink-0 px-3.5 py-2 bg-[#1d80f2] hover:bg-[#166ad0] text-white label-xs text-[11px]"
                    >
                      SELECT & LINK
                    </button>
                  </div>
                ))
              )}
            </div>
            <div className="flex justify-end pt-3 border-t border-black/[0.08]">
              <button
                type="button"
                onClick={() => setShowLinkPoModal(false)}
                className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
              >
                CLOSE
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Record Supplier Payment Modal */}
      {payTarget && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <form
            onSubmit={handleRecordPayment}
            className="bg-white border border-black/15 max-w-md w-full p-6 space-y-4 shadow-lg animate-fadeIn"
          >
            <div className="flex justify-between items-start border-b border-black/[0.08] pb-3">
              <div>
                <div className="label-xs text-[#6b7280]">SETTLE PAYABLE</div>
                <h3 className="text-lg font-normal uppercase tracking-tight">
                  PAY {payTarget.grnNumber}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPayTarget(null)}
                aria-label="Close"
                className="w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs font-mono space-y-1 bg-[#f7fafd] p-3 border border-black/[0.06]">
              <div>SUPPLIER: {payTarget.supplier.name}</div>
              <div>
                NET: ₹{Number(payTarget.netPayable).toFixed(2)} • PAID: ₹
                {Number(payTarget.paidAmount).toFixed(2)}
              </div>
            </div>
            {(payTarget.payments?.length ?? 0) > 0 && (
              <div className="space-y-1.5">
                <div className="label-xs text-[#6b7280] text-[10px]">
                  PRIOR SETTLEMENTS ({payTarget.payments!.length})
                </div>
                <div className="max-h-28 overflow-y-auto space-y-1 border border-black/[0.06] bg-[#f7fafd] p-2">
                  {payTarget.payments!.map((pm) => (
                    <div
                      key={pm.id}
                      className="font-mono text-[10px] flex items-center justify-between gap-2 border-b last:border-b-0 border-black/[0.05] pb-1 last:pb-0"
                    >
                      <span>
                        <strong className="text-[#0b2447]">
                          ₹{Number(pm.amount).toFixed(2)} • {pm.paymentMode}
                        </strong>
                        {pm.referenceNo ? ` (${pm.referenceNo})` : ''}
                      </span>
                      <span className="text-[#6b7280] whitespace-nowrap">
                        {formatIstDateTime(pm.paidAt)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div>
              <label className="label-xs text-[#6b7280] block mb-1">PAYMENT AMOUNT (₹) *</label>
              <input
                type="number"
                step="0.01"
                required
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] font-mono text-xs outline-none focus:border-[#1d80f2]"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label-xs text-[#6b7280] block mb-1">MODE</label>
                <select
                  value={payMode}
                  onChange={(e) => setPayMode(e.target.value as 'CASH' | 'UPI')}
                  className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] font-mono text-xs outline-none focus:border-[#1d80f2]"
                >
                  <option value="UPI">UPI</option>
                  <option value="CASH">CASH</option>
                </select>
              </div>
              <div>
                <label className="label-xs text-[#6b7280] block mb-1">UTR / REF #</label>
                <input
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                  maxLength={80}
                  placeholder="OPTIONAL"
                  className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] font-mono text-xs outline-none focus:border-[#1d80f2]"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-black/[0.08]">
              <button
                type="button"
                onClick={() => setPayTarget(null)}
                className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
              >
                CANCEL
              </button>
              <button
                type="submit"
                disabled={paying}
                className="px-5 py-2 bg-[#1d80f2] hover:bg-[#166ad0] disabled:opacity-50 text-white label-xs"
              >
                {paying ? 'POSTING...' : 'RECORD PAYMENT'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delivery-Level Recall Modal (CENTRAL_ADMIN) */}
      {recallPurchase && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-black/15 max-w-md w-full p-6 space-y-4 shadow-lg animate-fadeIn">
            <div className="flex justify-between items-start border-b border-black/[0.08] pb-3">
              <div>
                <div className="label-xs text-red-700 mb-1">DELIVERY-LEVEL RECALL</div>
                <h3 className="text-lg font-normal uppercase tracking-tight">
                  RECALL {recallPurchase.grnNumber}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setRecallPurchase(null)}
                aria-label="Close"
                className="w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs text-[#6b7280] space-y-2">
              <div className="font-mono text-[#141414]">
                BILL: <b>{recallPurchase.supplierBillNo}</b> • {recallPurchase.supplier.name}
              </div>
              <p className="p-3 bg-red-50 border border-red-200 text-red-700">
                Pulls every batch delivered in this GRN off the shelf across all stores and traces all transfers & customer sales.
              </p>
              <div>
                <label className="label-xs text-[#6b7280] block mb-1">RECALL REASON *</label>
                <input
                  value={recallReason}
                  onChange={(e) => setRecallReason(e.target.value)}
                  placeholder="E.G. DAMAGED COLD-CHAIN DELIVERY"
                  className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs outline-none focus:border-red-600"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-black/[0.08]">
              <button
                type="button"
                onClick={() => setRecallPurchase(null)}
                className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
              >
                CANCEL
              </button>
              <button
                type="button"
                disabled={recallingDelivery}
                onClick={handleRecallDelivery}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white label-xs"
              >
                {recallingDelivery ? 'RECALLING...' : 'CONFIRM DELIVERY RECALL'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function PurchasesPage() {
  return (
    <Suspense
      fallback={
        <div className="py-20 text-center font-mono text-xs uppercase text-[#6b7280]">
          LOADING PURCHASES ARCHIVE...
        </div>
      }
    >
      <PurchasesContent />
    </Suspense>
  );
}
