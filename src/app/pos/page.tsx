'use client';

import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAppContext } from '@/components/AppShell';
import {
  allocateFefoBatches,
  calculateInvoiceRoundOff,
  calculateSaleLine,
  findStrictAlternates,
  formatIstDateTime,
  formatUnitsAsPackAndLoose,
  round2,
  splitGstCgstSgst,
} from '@/lib/pharmacy-math';
import {
  Search,
  ShoppingCart,
  Printer,
  Trash2,
  Eye,
  UserPlus,
  UserCheck,
  X,
  Repeat,
  BellRing,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Stethoscope,
} from 'lucide-react';

interface InventoryBatchRow {
  id: string;
  storeId: string;
  batchId: string;
  productId: string;
  qtyAvailable: number;
  isExpired: boolean;
  isNearExpiry: boolean;
  isRecalled: boolean;
  isLocalQuarantined?: boolean;
  isSellable: boolean;
  product: {
    id: string;
    sku: string;
    name: string;
    brand?: string;
    genericComposition: string;
    strength: string;
    dosageForm: string;
    packLabel: string;
    unitsPerPack: number;
    baseUnitName: string;
    mrpPerPack: string;
    gstPercent: string;
    barcode: string | null;
    scheduleType?: string | null;
  };
  batch: {
    id: string;
    batchNumber: string;
    expiryDate: string;
    mrpPerPack: string;
    costPerUnit?: string | null;
    status: 'ACTIVE' | 'RECALLED';
  };
}

interface CustomerRecord {
  id: string;
  name: string;
  mobile: string;
}

interface DoctorRecord {
  id: string;
  name: string;
  regNo?: string | null;
  phone?: string | null;
}

const formatDoctorDisplay = (name: string) =>
  /^dr\.?\s/i.test(name.trim()) ? name.trim() : `Dr. ${name.trim()}`;

interface CartLine {
  product: InventoryBatchRow['product'];
  qtyUnits: number;
  qtyMode?: 'UNITS' | 'STRIPS';
  discountPercent: number;
  manualBatchId: string;
  mrpPerPack: number;
}

interface SaleRecord {
  id: string;
  billNumber: string;
  doctorName: string | null;
  subtotal: string;
  discountAmount: string;
  taxAmount: string;
  roundOff?: string;
  netPayable: string;
  paidAmount: string;
  paymentStatus: string;
  createdAt: string;
  store: { code: string; name: string; address?: string; phone?: string; gstin?: string };
  customer: { name: string; mobile: string } | null;
  createdBy: { name: string };
  items: Array<{
    id: string;
    qtyUnits: number;
    mrpPerUnit: string;
    discountPercent?: string;
    gstPercent: string;
    taxableAmount: string;
    gstAmount: string;
    lineTotal: string;
    product: { name: string; baseUnitName: string; unitsPerPack?: number; packLabel?: string };
    batch: { batchNumber: string; expiryDate: string };
  }>;
  payments: Array<{ method: string; amount: string; referenceNo: string | null }>;
}

const getTodayIst = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

const formatExpiryMmYy = (iso: string) => {
  const d = new Date(iso);
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yy = String(d.getUTCFullYear()).slice(-2);
  return `${mm}/${yy}`;
};

const formatExpiryMmYyyy = (iso: string) => {
  const d = new Date(iso);
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = String(d.getUTCFullYear());
  return `${mm}/${yyyy}`;
};

export default function PosPage() {
  const router = useRouter();
  const { user, activeStoreId, stores, notify, posDraft, setPosDraft, clearPosDraft } =
    useAppContext();
  const retailStores = useMemo(() => stores.filter((s) => s.type === 'RETAIL'), [stores]);
  const [posStoreId, setPosStoreId] = useState('');
  const isAdmin = user?.role === 'CENTRAL_ADMIN';

  useEffect(() => {
    if (!isAdmin && user?.storeId) {
      const assigned = stores.find((s) => s.id === user.storeId);
      if (assigned?.type === 'WAREHOUSE') {
        router.replace('/');
      }
    }
  }, [isAdmin, user?.storeId, stores, router]);
  const isCashier = user?.role === 'CASHIER';
  const maxDiscountAllowed = isCashier ? 10 : 100;

  const [inventory, setInventory] = useState<InventoryBatchRow[]>([]);
  const [catalogProducts, setCatalogProducts] = useState<InventoryBatchRow['product'][]>([]);
  const [showOutOfStock, setShowOutOfStock] = useState(false);
  const [search, setSearch] = useState('');

  // Counter Archive server search, date filters & pagination
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [archiveSearch, setArchiveSearch] = useState('');
  const [archiveDebouncedQ, setArchiveDebouncedQ] = useState('');
  const [archiveDateFrom, setArchiveDateFrom] = useState(getTodayIst);
  const [archiveDateTo, setArchiveDateTo] = useState(getTodayIst);
  const [archivePage, setArchivePage] = useState(1);
  const [archiveTotal, setArchiveTotal] = useState(0);
  const [archiveTotalPages, setArchiveTotalPages] = useState(1);

  // Batch picker dropdown state per cart line index
  const [openBatchPickerIdx, setOpenBatchPickerIdx] = useState<number | null>(null);

  // Shared draft state from AppShell (survives page navigation)
  const cart = posDraft.cart as CartLine[];
  const selectedCustomer = posDraft.selectedCustomer;
  const selectedDoctor = posDraft.selectedDoctor ?? null;
  const paymentMethod = posDraft.paymentMethod;
  const cashTendered = posDraft.cashTendered;
  const paymentRef = posDraft.paymentRef;

  const setCart = (next: CartLine[] | ((prev: CartLine[]) => CartLine[])) => {
    setPosDraft((prev) => ({
      ...prev,
      cart: typeof next === 'function' ? next(prev.cart as CartLine[]) : next,
    }));
  };
  const setSelectedCustomer = (c: CustomerRecord | null) =>
    setPosDraft((prev) => ({ ...prev, selectedCustomer: c }));
  const setSelectedDoctor = (d: DoctorRecord | null) =>
    setPosDraft((prev) => ({ ...prev, selectedDoctor: d, doctorName: d?.name || '' }));
  const setPaymentMethod = (m: 'CASH' | 'UPI') =>
    setPosDraft((prev) => ({ ...prev, paymentMethod: m }));
  const setCashTendered = (v: string) => setPosDraft((prev) => ({ ...prev, cashTendered: v }));
  const setPaymentRef = (v: string) => setPosDraft((prev) => ({ ...prev, paymentRef: v }));

  // Searchable Customer Combobox state
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<CustomerRecord[]>([]);
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);
  const [showQuickAddCustomer, setShowQuickAddCustomer] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerMobile, setNewCustomerMobile] = useState('');

  // Searchable Doctor Combobox state
  const [doctorQuery, setDoctorQuery] = useState('');
  const [doctorResults, setDoctorResults] = useState<DoctorRecord[]>([]);
  const [showDoctorDropdown, setShowDoctorDropdown] = useState(false);
  const [showQuickAddDoctor, setShowQuickAddDoctor] = useState(false);
  const [newDoctorName, setNewDoctorName] = useState('');
  const [newDoctorRegNo, setNewDoctorRegNo] = useState('');
  const [newDoctorPhone, setNewDoctorPhone] = useState('');

  // Modals & refs
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [invoiceModalSale, setInvoiceModalSale] = useState<SaleRecord | null>(null);
  const [invoiceIsDuplicate, setInvoiceIsDuplicate] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const customerBoxRef = useRef<HTMLDivElement>(null);
  const doctorBoxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowCustomerDropdown(false);
        setShowDoctorDropdown(false);
        setOpenBatchPickerIdx(null);
        setShowPreviewModal(false);
        setInvoiceModalSale(null);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      if (customerBoxRef.current && !customerBoxRef.current.contains(e.target as Node)) {
        setShowCustomerDropdown(false);
      }
      if (doctorBoxRef.current && !doctorBoxRef.current.contains(e.target as Node)) {
        setShowDoctorDropdown(false);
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
      setPosStoreId(user.storeId);
      return;
    }
    if (activeStoreId && activeStoreId !== 'ALL') {
      const selected = stores.find((s) => s.id === activeStoreId);
      setPosStoreId(selected?.type === 'RETAIL' ? activeStoreId : '');
    } else {
      setPosStoreId('');
    }
  }, [activeStoreId, stores, isAdmin, user?.storeId]);

  useEffect(() => {
    const t = setTimeout(() => {
      setArchiveDebouncedQ(archiveSearch.trim());
      setArchivePage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [archiveSearch]);

  const loadPosData = useCallback(async () => {
    if (!posStoreId) return;
    const [invRes, prodRes] = await Promise.all([
      fetch(`/api/inventory?storeId=${posStoreId}`, { cache: 'no-store' }),
      fetch('/api/products', { cache: 'no-store' }),
    ]);
    const [invJson, prodJson] = await Promise.all([invRes.json(), prodRes.json()]);
    setInventory(invJson.inventory || []);
    setCatalogProducts(prodJson.products || []);
  }, [posStoreId]);

  const loadSalesArchive = useCallback(async () => {
    if (!posStoreId) return;
    const qs = new URLSearchParams({
      storeId: posStoreId,
      page: String(archivePage),
      pageSize: '20',
    });
    if (archiveDebouncedQ) qs.set('q', archiveDebouncedQ);
    if (archiveDateFrom) qs.set('dateFrom', archiveDateFrom);
    if (archiveDateTo) qs.set('dateTo', archiveDateTo);

    const salesRes = await fetch(`/api/sales?${qs.toString()}`, { cache: 'no-store' });
    if (salesRes.ok) {
      const salesJson = await salesRes.json();
      setSales(salesJson.sales || []);
      setArchiveTotal(salesJson.total ?? (salesJson.sales?.length || 0));
      setArchiveTotalPages(salesJson.totalPages ?? 1);
    }
  }, [posStoreId, archivePage, archiveDebouncedQ, archiveDateFrom, archiveDateTo]);

  useEffect(() => {
    loadPosData();
  }, [loadPosData]);

  useEffect(() => {
    loadSalesArchive();
  }, [loadSalesArchive]);

  useEffect(() => {
    if (!posStoreId || !showCustomerDropdown) return;
    const timer = setTimeout(async () => {
      const res = await fetch(
        `/api/customers?storeId=${posStoreId}&q=${encodeURIComponent(customerQuery)}`,
        { cache: 'no-store' }
      );
      if (res.ok) {
        const json = await res.json();
        setCustomerResults(json.customers || []);
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [posStoreId, customerQuery, showCustomerDropdown]);

  useEffect(() => {
    if (!posStoreId || !showDoctorDropdown) return;
    const timer = setTimeout(async () => {
      const res = await fetch(
        `/api/doctors?storeId=${posStoreId}&q=${encodeURIComponent(doctorQuery)}`,
        { cache: 'no-store' }
      );
      if (res.ok) {
        const json = await res.json();
        setDoctorResults(json.doctors || []);
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [posStoreId, doctorQuery, showDoctorDropdown]);

  const handleQuickAddDoctor = async () => {
    if (newDoctorName.trim().length < 2) {
      notify({
        type: 'error',
        title: 'INVALID DOCTOR NAME',
        message: 'Enter a valid doctor name (min 2 chars).',
      });
      return;
    }
    const res = await fetch('/api/doctors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storeId: posStoreId,
        name: newDoctorName.trim(),
        regNo: newDoctorRegNo.trim() || null,
        phone: newDoctorPhone.trim() || null,
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      notify({ type: 'error', title: 'COULD NOT ADD DOCTOR', message: json.error });
      return;
    }
    setSelectedDoctor(json.doctor);
    setShowQuickAddDoctor(false);
    setShowDoctorDropdown(false);
    setDoctorQuery('');
    setNewDoctorName('');
    setNewDoctorRegNo('');
    setNewDoctorPhone('');
    notify({
      type: 'success',
      title: `DOCTOR READY: ${json.doctor.name.toUpperCase()}`,
      message: json.doctor.regNo ? `Reg: ${json.doctor.regNo}` : undefined,
    });
  };

  const handleQuickAddCustomer = async () => {
    if (newCustomerName.trim().length < 2 || newCustomerMobile.trim().length < 8) {
      notify({
        type: 'error',
        title: 'INVALID CUSTOMER DETAILS',
        message: 'Enter a valid customer name (min 2 chars) and mobile (min 8 digits).',
      });
      return;
    }
    const res = await fetch('/api/customers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        storeId: posStoreId,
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

  const allSellableGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        product: InventoryBatchRow['product'];
        totalSellableUnits: number;
        batches: InventoryBatchRow[];
      }
    >();

    for (const row of inventory) {
      if (!row.isSellable) continue;
      const existing = map.get(row.productId);
      if (existing) {
        existing.totalSellableUnits += row.qtyAvailable;
        existing.batches.push(row);
      } else {
        map.set(row.productId, {
          product: row.product,
          totalSellableUnits: row.qtyAvailable,
          batches: [row],
        });
      }
    }
    return Array.from(map.values());
  }, [inventory]);

  const matchesSearch = useCallback(
    (p: InventoryBatchRow['product']) => {
      const q = search.trim().toLowerCase();
      if (!q) return true;
      return [p.name, p.genericComposition, p.strength, p.dosageForm, p.sku, p.brand || '', p.barcode || '']
        .join(' ')
        .toLowerCase()
        .includes(q);
    },
    [search]
  );

  const productGroups = useMemo(
    () => allSellableGroups.filter((g) => matchesSearch(g.product)),
    [allSellableGroups, matchesSearch]
  );

  const outOfStockCatalog = useMemo(() => {
    const sellableIds = new Set(allSellableGroups.map((g) => g.product.id));
    return catalogProducts
      .filter((p) => !sellableIds.has(p.id) && matchesSearch(p))
      .map((p) => {
        const candidatesWithAlloc = allSellableGroups.map((g) => ({
          ...g,
          batches: g.batches.map((row) => ({
            batchId: row.batch.id,
            batchNumber: row.batch.batchNumber,
            expiryDate: new Date(row.batch.expiryDate),
            status: row.batch.status,
            isLocalQuarantined: Boolean(row.isLocalQuarantined),
            qtyAvailable: row.qtyAvailable,
            mrpPerPack: Number(row.batch.mrpPerPack),
            costPerUnit: 0,
          })),
        }));
        const matchedIds = new Set(
          findStrictAlternates(p, candidatesWithAlloc).map((m) => m.product.id)
        );
        return {
          product: p,
          alternates: allSellableGroups.filter((g) => matchedIds.has(g.product.id)),
        };
      });
  }, [catalogProducts, allSellableGroups, matchesSearch]);

  const addToCart = (group: { product: InventoryBatchRow['product']; batches: InventoryBatchRow[] }) => {
    const existingIdx = cart.findIndex((c) => c.product.id === group.product.id);
    const defaultMrp = Number(group.batches[0]?.batch.mrpPerPack ?? group.product.mrpPerPack);
    if (existingIdx >= 0) {
      const copy = [...cart];
      copy[existingIdx].qtyUnits += group.product.unitsPerPack;
      setCart(copy);
    } else {
      setCart([
        ...cart,
        {
          product: group.product,
          qtyUnits: group.product.unitsPerPack,
          qtyMode: 'UNITS',
          discountPercent: 0,
          manualBatchId: '',
          mrpPerPack: defaultMrp,
        },
      ]);
    }
  };

  const hasScheduleH = useMemo(
    () =>
      cart.some((c) => (c.product.scheduleType || '').toUpperCase().includes('H')),
    [cart]
  );

  const cartTotals = useMemo(() => {
    let subtotal = 0;
    let discount = 0;
    let taxableTotal = 0;
    let tax = 0;
    let rawNetPayable = 0;
    let totalUnits = 0;
    const slabMap = new Map<
      number,
      { gstPercent: number; taxable: number; gstAmount: number; cgst: number; sgst: number }
    >();

    const lines = cart.map((line) => {
      const group = allSellableGroups.find((g) => g.product.id === line.product.id);
      const qty = Math.max(1, line.qtyUnits);

      let allocations: Array<{
        batchId: string;
        batchNumber: string;
        expiryDate: Date;
        qtyUnits: number;
        mrpPerPack: number;
        costPerUnit: number;
      }> = [];
      let allocationError = '';

      if (group) {
        try {
          allocations = allocateFefoBatches(
            group.batches.map((row) => ({
              batchId: row.batch.id,
              batchNumber: row.batch.batchNumber,
              expiryDate: new Date(row.batch.expiryDate),
              status: row.batch.status,
              isLocalQuarantined: Boolean(row.isLocalQuarantined),
              qtyAvailable: row.qtyAvailable,
              mrpPerPack: Number(row.batch.mrpPerPack),
              costPerUnit: row.batch.costPerUnit ? Number(row.batch.costPerUnit) : 0,
            })),
            qty,
            { manualBatchId: line.manualBatchId || undefined }
          );
        } catch (err) {
          allocationError = err instanceof Error ? err.message : 'Stock allocation error';
        }
      } else {
        allocationError = 'No sellable stock';
      }

      const activeMrpPerPack =
        allocations.length > 0 ? allocations[0].mrpPerPack : line.mrpPerPack;
      const gstPercent = Number(line.product.gstPercent);

      const calc = calculateSaleLine({
        qtyUnits: qty,
        unitsPerPack: line.product.unitsPerPack,
        mrpPerPack: activeMrpPerPack,
        discountPercent: line.discountPercent,
        gstPercent,
      });

      const unitNetTaxable = calc.taxableAmount / qty;
      const belowCost =
        !isCashier &&
        allocations.some((a) => a.costPerUnit > 0 && unitNetTaxable < a.costPerUnit);

      subtotal = round2(subtotal + calc.grossTotal);
      discount = round2(discount + calc.discountAmount);
      taxableTotal = round2(taxableTotal + calc.taxableAmount);
      tax = round2(tax + calc.gstAmount);
      rawNetPayable = round2(rawNetPayable + calc.lineTotal);
      totalUnits += qty;

      const existingSlab = slabMap.get(gstPercent) ?? {
        gstPercent,
        taxable: 0,
        gstAmount: 0,
        cgst: 0,
        sgst: 0,
      };
      const nextSlabTaxable = round2(existingSlab.taxable + calc.taxableAmount);
      const nextSlabGst = round2(existingSlab.gstAmount + calc.gstAmount);
      const slabSplit = splitGstCgstSgst(nextSlabGst);
      slabMap.set(gstPercent, {
        gstPercent,
        taxable: nextSlabTaxable,
        gstAmount: nextSlabGst,
        cgst: slabSplit.cgst,
        sgst: slabSplit.sgst,
      });

      return { line, group, calc, allocations, allocationError, activeMrpPerPack, belowCost };
    });

    const slabs = Array.from(slabMap.values()).sort((a, b) => a.gstPercent - b.gstPercent);
    const gstSplit = splitGstCgstSgst(tax);
    const rounding = calculateInvoiceRoundOff(rawNetPayable);

    return {
      lines,
      subtotal,
      discount,
      taxableTotal,
      tax,
      cgst: gstSplit.cgst,
      sgst: gstSplit.sgst,
      slabs,
      rawNetPayable: rounding.rawTotal,
      roundOff: rounding.roundOff,
      netPayable: rounding.netPayable,
      totalUnits,
    };
  }, [cart, allSellableGroups, isCashier]);

  const activePosStore = stores.find((s) => s.id === posStoreId) || null;

  const handleCheckout = async () => {
    if (submitting) return;
    if (isCashier && cart.some((c) => c.discountPercent > 10)) {
      notify({
        type: 'error',
        title: 'DISCOUNT CAP EXCEEDED',
        message: 'Cashiers may grant at most 10% discount per line.',
      });
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/sales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storeId: posStoreId,
          customerId: selectedCustomer?.id || null,
          doctorId: selectedDoctor?.id || null,
          doctorName: selectedDoctor?.name || null,
          idempotencyKey: `pos-${posStoreId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          items: cart.map((c) => ({
            productId: c.product.id,
            qtyUnits: c.qtyUnits,
            discountPercent: c.discountPercent,
            manualBatchId: c.manualBatchId || null,
          })),
          payments: [
            {
              method: paymentMethod,
              amount: cartTotals.netPayable,
              referenceNo: paymentRef || null,
            },
          ],
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'CHECKOUT BLOCKED',
          message: json.error || 'Could not complete sale',
        });
        return;
      }
      setShowPreviewModal(false);
      setOpenBatchPickerIdx(null);
      setInvoiceIsDuplicate(false);
      setInvoiceModalSale(json.sale);
      clearPosDraft();
      notify({
        type: 'success',
        title: `INVOICE ${json.sale.billNumber} SAVED`,
        message: `Net Payable: ₹${Number(json.sale.netPayable).toFixed(2)} (${paymentMethod})`,
      });
      loadPosData();
      loadSalesArchive();
    } catch {
      notify({ type: 'error', title: 'NETWORK ERROR', message: 'Checkout request failed.' });
    } finally {
      setSubmitting(false);
    }
  };

  if (activePosStore && activePosStore.type === 'WAREHOUSE') {
    return (
      <div className="p-6 bg-amber-100 border border-amber-300 text-xs text-amber-800">
        <div className="label-xs font-bold mb-1">COUNTER POS DISABLED FOR WAREHOUSE</div>
        Select a Retail Store (STR-A or STR-B) in Active Scope to bill customers.
      </div>
    );
  }

  if (!posStoreId) {
    return (
      <div className="space-y-6">
        <div className="pb-6 border-b border-black/[0.08] flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <div className="label-xs text-[#6b7280] mb-2">02 • RETAIL DISPENSING TERMINAL</div>
            <h1 className="text-3xl md:text-4xl font-normal tracking-tight uppercase leading-none">
              COUNTER POS BILLING
            </h1>
          </div>
          <select
            value={posStoreId}
            onChange={(e) => {
              setPosStoreId(e.target.value);
              setCart([]);
              setSelectedCustomer(null);
              setSelectedDoctor(null);
            }}
            className="bg-white border border-black/15 px-3 py-2 text-xs font-mono uppercase outline-none focus:border-[#1d80f2]"
          >
            <option value="">-- SELECT RETAIL STORE --</option>
            {retailStores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code} — {s.name}
              </option>
            ))}
          </select>
        </div>
        <div className="p-8 bg-white border border-black/[0.08] text-center font-mono text-xs uppercase text-[#6b7280]">
          SELECT A RETAIL STORE ABOVE (OR IN ACTIVE SCOPE) TO OPEN THE COUNTER POS TERMINAL
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="no-print flex flex-col sm:flex-row sm:items-end justify-between pb-6 border-b border-black/[0.08] gap-4">
        <div>
          <div className="label-xs text-[#6b7280] mb-2">02 • RETAIL DISPENSING TERMINAL</div>
          <h1 className="text-3xl md:text-4xl font-normal tracking-tight uppercase leading-none">
            COUNTER POS BILLING
          </h1>
        </div>
        {isAdmin ? (
          retailStores.length > 0 && (
            <div className="flex items-center gap-2">
              <span className="label-xs text-[#6b7280]">BILLING STORE:</span>
              <select
                value={posStoreId}
                onChange={(e) => {
                  setPosStoreId(e.target.value);
                  setCart([]);
                  setSelectedCustomer(null);
                  setSelectedDoctor(null);
                }}
                className="bg-white border border-black/15 px-3 py-1.5 text-xs font-mono uppercase outline-none focus:border-[#1d80f2]"
              >
                <option value="">-- SELECT RETAIL STORE --</option>
                {retailStores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </select>
            </div>
          )
        ) : (
          <div className="label-mono text-xs px-3 py-1.5 bg-white border border-black/15 text-[#0b2447] uppercase font-semibold">
            COUNTER: {activePosStore?.code} — {activePosStore?.name}
          </div>
        )}
      </div>

      <div className="no-print grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Store Stock Search */}
        <div className="lg:col-span-5 bg-white border border-black/[0.08] flex flex-col">
          <div className="p-3 border-b border-black/[0.08] flex items-center gap-2 bg-[#f7fafd] focus-within:border-b-[#1d80f2]">
            <Search className="w-4 h-4 text-[#6b7280]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="SEARCH STORE STOCK OR CATALOG (NAME, SALT, BARCODE)..."
              className="w-full text-xs font-mono uppercase bg-transparent outline-none placeholder:text-[#8e8e8e]"
            />
          </div>
          <div className="px-3 py-2 border-b border-black/[0.06] bg-white flex items-center justify-between gap-2">
            <span className="label-mono text-[10px] text-[#6b7280]">
              {productGroups.length} IN STOCK • {outOfStockCatalog.length} OUT OF STOCK
            </span>
            <button
              type="button"
              onClick={() => setShowOutOfStock((v) => !v)}
              className={`px-2 py-1 border label-xs text-[10px] transition-colors ${
                showOutOfStock || search.trim().length > 0
                  ? 'bg-[#0b2447] text-white border-[#0b2447]'
                  : 'bg-white text-[#141414] border-black/15 hover:border-[#1d80f2]'
              }`}
            >
              {showOutOfStock ? 'HIDE OUT-OF-STOCK' : 'OUT-OF-STOCK & ALTERNATES'}
            </button>
          </div>
          <div className="divide-y divide-black/[0.05] max-h-[580px] overflow-auto">
            {productGroups.length === 0 && !showOutOfStock && search.trim().length === 0 ? (
              <div className="p-8 text-center font-mono text-xs uppercase text-[#6b7280]">
                NO ACTIVE SELLABLE STOCK IN THIS STORE
              </div>
            ) : (
              <>
                {productGroups.map((g) => {
                  const fefoBatch = g.batches[0];
                  return (
                    <div
                      key={g.product.id}
                      className="p-3.5 hover:bg-[#f7fafd] flex items-center justify-between gap-3 transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-bold uppercase tracking-tight text-[#141414] truncate">
                          {g.product.name}
                        </div>
                        <div className="text-xs text-[#6b7280] font-serif italic truncate">
                          {g.product.genericComposition}
                          {g.product.strength ? ` (${g.product.strength})` : ''} •{' '}
                          {g.product.dosageForm} • {g.product.packLabel}
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          <span className="label-mono text-[11px] px-2 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-200 uppercase">
                            {formatUnitsAsPackAndLoose(
                              g.totalSellableUnits,
                              g.product.unitsPerPack,
                              g.product.baseUnitName
                            )}
                          </span>
                          <span className="label-mono text-[11px] text-[#6b7280]">
                            MRP ₹{Number(fefoBatch.batch.mrpPerPack).toFixed(2)} • FEFO:{' '}
                            {fefoBatch.batch.batchNumber} ({fefoBatch.batch.expiryDate.slice(0, 7)})
                          </span>
                        </div>
                      </div>
                      <button
                        onClick={() => addToCart(g)}
                        className="shrink-0 px-3 py-1.5 bg-[#0b2447] hover:bg-[#1d80f2] text-white label-xs transition-colors"
                      >
                        + ADD
                      </button>
                    </div>
                  );
                })}

                {(showOutOfStock || search.trim().length > 0) &&
                  outOfStockCatalog.map(({ product: outProd, alternates }) => (
                    <div key={`oos-${outProd.id}`} className="p-3.5 bg-[#fdf8f8] space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-bold uppercase tracking-tight text-[#141414]">
                              {outProd.name}
                            </span>
                            <span className="label-mono text-[10px] px-1.5 py-0.5 bg-red-50 text-red-700 border border-red-200 uppercase">
                              OUT OF STOCK HERE
                            </span>
                          </div>
                          <div className="text-xs text-[#6b7280] font-serif italic">
                            {outProd.genericComposition}
                            {outProd.strength ? ` (${outProd.strength})` : ''} •{' '}
                            {outProd.dosageForm} • {outProd.packLabel}
                          </div>
                        </div>
                      </div>

                      {alternates.length > 0 ? (
                        <div className="border border-amber-300 bg-amber-50 p-2.5 space-y-2">
                          <div className="label-xs text-[10px] text-amber-900 flex items-center gap-1.5">
                            <Repeat className="w-3 h-3" /> STRICT ALTERNATE SUGGESTIONS IN STOCK HERE
                            (PHARMACIST / CUSTOMER CHOICE)
                          </div>
                          {alternates.map((alt) => (
                            <div
                              key={alt.product.id}
                              className="flex items-center justify-between gap-2 bg-white border border-amber-200 p-2"
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-bold uppercase text-[#141414]">
                                  {alt.product.name}{' '}
                                  {alt.product.brand ? `(${alt.product.brand})` : ''}
                                </div>
                                <div className="font-mono text-[10px] text-[#6b7280]">
                                  {alt.product.packLabel} • MRP ₹
                                  {Number(alt.batches[0].batch.mrpPerPack).toFixed(2)} •{' '}
                                  {formatUnitsAsPackAndLoose(
                                    alt.totalSellableUnits,
                                    alt.product.unitsPerPack,
                                    alt.product.baseUnitName
                                  )}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => addToCart(alt)}
                                className="shrink-0 px-2.5 py-1 bg-[#1d80f2] hover:bg-[#0b2447] text-white label-xs text-[10px]"
                              >
                                + ADD ALTERNATE
                              </button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="border border-black/10 bg-white p-2.5 flex items-center justify-between gap-2">
                          <span className="font-mono text-[11px] text-[#6b7280]">
                            NO STRICT ALTERNATE (SAME SALT, STRENGTH & FORM) IN STOCK
                          </span>
                          <Link
                            href={`/shortbook?productId=${outProd.id}`}
                            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 bg-[#0b2447] hover:bg-[#1d80f2] text-white label-xs text-[10px]"
                          >
                            <BellRing className="w-3 h-3" /> LOG SHORTBOOK →
                          </Link>
                        </div>
                      )}
                    </div>
                  ))}

                {productGroups.length === 0 && outOfStockCatalog.length === 0 && (
                  <div className="p-8 text-center font-mono text-xs uppercase text-[#6b7280]">
                    NO MATCHING STOCK OR CATALOG ITEMS FOUND
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Right: POS Cart & Checkout */}
        <div className="lg:col-span-7 bg-white border border-black/[0.08] p-5 space-y-5">
          <div className="flex items-center justify-between pb-3 border-b border-black/[0.06]">
            <h2 className="text-sm font-bold uppercase tracking-tight flex items-center gap-2">
              <ShoppingCart className="w-4 h-4 text-[#1d80f2]" />
              CURRENT BILL CART
            </h2>
            <span className="label-mono text-xs text-[#6b7280]">
              {cart.length} ITEM(S) • {cartTotals.totalUnits} UNIT(S)
            </span>
          </div>

          {/* Searchable Customer Combobox + Optional Doctor */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
            <div ref={customerBoxRef} className="md:col-span-7 relative">
              <label className="label-xs text-[#6b7280] block mb-1">CUSTOMER</label>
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
                <>
                  <div className="flex items-center gap-2 px-3 py-2 border border-black/15 bg-[#f7fafd] focus-within:border-[#1d80f2]">
                    <Search className="w-3.5 h-3.5 text-[#6b7280] shrink-0" />
                    <input
                      value={customerQuery}
                      onFocus={() => setShowCustomerDropdown(true)}
                      onChange={(e) => {
                        setCustomerQuery(e.target.value);
                        setShowCustomerDropdown(true);
                      }}
                      placeholder="SEARCH NAME / MOBILE (OR WALK-IN)..."
                      className="w-full text-xs font-mono uppercase bg-transparent outline-none placeholder:text-[#8e8e8e]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setShowQuickAddCustomer((v) => !v);
                        setShowQuickAddDoctor(false);
                        setNewCustomerName(customerQuery);
                        setShowCustomerDropdown(false);
                      }}
                      className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 bg-white border border-black/15 hover:border-[#1d80f2] label-xs text-[10px]"
                    >
                      <UserPlus className="w-3 h-3" /> ADD
                    </button>
                  </div>

                  {showCustomerDropdown && (
                    <div className="absolute left-0 right-0 mt-1 bg-white border border-black/15 shadow-lg z-30 max-h-48 overflow-auto">
                      {customerResults.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setSelectedCustomer(c);
                            setShowCustomerDropdown(false);
                            setCustomerQuery('');
                          }}
                          className="w-full px-3 py-2 text-left text-xs hover:bg-[#f7fafd] flex justify-between border-b border-black/[0.05] last:border-0"
                        >
                          <span className="font-medium text-[#141414]">{c.name}</span>
                          <span className="font-mono text-[#6b7280]">{c.mobile}</span>
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          setShowQuickAddCustomer(true);
                          setShowCustomerDropdown(false);
                          if (/^\d+$/.test(customerQuery.trim())) {
                            setNewCustomerMobile(customerQuery.trim());
                            setNewCustomerName('');
                          } else {
                            setNewCustomerName(customerQuery.trim());
                          }
                        }}
                        className="w-full px-3 py-2 text-left label-xs text-[11px] bg-[#eef4fb] hover:bg-[#1d80f2] hover:text-white text-[#0b2447] flex items-center gap-1.5 transition-colors"
                      >
                        <UserPlus className="w-3.5 h-3.5" />
                        {customerQuery.trim()
                          ? `ADD "${customerQuery.trim().toUpperCase()}" AS NEW CUSTOMER`
                          : 'ADD NEW CUSTOMER'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>

            <div ref={doctorBoxRef} className="md:col-span-5 relative">
              <label className="label-xs text-[#6b7280] mb-1 flex items-center gap-1.5">
                <span>DOCTOR (OPTIONAL)</span>
                {hasScheduleH && !selectedDoctor && (
                  <span className="label-mono text-[9px] px-1 py-0.5 bg-amber-100 text-amber-800 border border-amber-300">
                    SCH-H
                  </span>
                )}
              </label>
              {selectedDoctor ? (
                <div className="flex items-center justify-between px-3 py-2 border border-[#1d80f2] bg-[#eef4fb] text-xs">
                  <span className="flex items-center gap-1.5 font-mono font-semibold text-[#0b2447] truncate">
                    <Stethoscope className="w-3.5 h-3.5 text-[#1d80f2] shrink-0" />
                    <span className="truncate">
                      {selectedDoctor.name}
                      {selectedDoctor.regNo ? ` • ${selectedDoctor.regNo}` : ''}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedDoctor(null)}
                    className="text-[#0b2447] hover:text-red-700 shrink-0 ml-1"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-2 px-3 py-2 border border-black/15 bg-[#f7fafd] focus-within:border-[#1d80f2]">
                    <Search className="w-3.5 h-3.5 text-[#6b7280] shrink-0" />
                    <input
                      value={doctorQuery}
                      onFocus={() => setShowDoctorDropdown(true)}
                      onChange={(e) => {
                        setDoctorQuery(e.target.value);
                        setShowDoctorDropdown(true);
                      }}
                      placeholder="SEARCH DOCTOR / REG #..."
                      className="w-full text-xs font-mono uppercase bg-transparent outline-none placeholder:text-[#8e8e8e]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setShowQuickAddDoctor((v) => !v);
                        setShowQuickAddCustomer(false);
                        setNewDoctorName(doctorQuery);
                        setShowDoctorDropdown(false);
                      }}
                      className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 bg-white border border-black/15 hover:border-[#1d80f2] label-xs text-[10px]"
                    >
                      <UserPlus className="w-3 h-3" /> ADD
                    </button>
                  </div>

                  {showDoctorDropdown && (
                    <div className="absolute left-0 right-0 mt-1 bg-white border border-black/15 shadow-lg z-30 max-h-48 overflow-auto">
                      {doctorResults.map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() => {
                            setSelectedDoctor(d);
                            setShowDoctorDropdown(false);
                            setDoctorQuery('');
                          }}
                          className="w-full px-3 py-2 text-left text-xs hover:bg-[#f7fafd] flex justify-between gap-2 border-b border-black/[0.05] last:border-0"
                        >
                          <span className="font-medium text-[#141414] truncate">{d.name}</span>
                          <span className="font-mono text-[11px] text-[#6b7280] shrink-0">
                            {d.regNo || d.phone || ''}
                          </span>
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          setShowQuickAddDoctor(true);
                          setShowQuickAddCustomer(false);
                          setShowDoctorDropdown(false);
                          setNewDoctorName(doctorQuery.trim());
                        }}
                        className="w-full px-3 py-2 text-left label-xs text-[11px] bg-[#eef4fb] hover:bg-[#1d80f2] hover:text-white text-[#0b2447] flex items-center gap-1.5 transition-colors"
                      >
                        <UserPlus className="w-3.5 h-3.5" />
                        {doctorQuery.trim()
                          ? `ADD "${doctorQuery.trim().toUpperCase()}" AS NEW DOCTOR`
                          : 'ADD NEW DOCTOR'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {showQuickAddDoctor && (
            <div className="p-3.5 border border-[#1d80f2]/40 bg-[#eef4fb] flex flex-wrap items-center gap-2 text-xs">
              <input
                value={newDoctorName}
                onChange={(e) => setNewDoctorName(e.target.value)}
                placeholder="DOCTOR NAME (E.G. DR. RAO) *"
                className="flex-1 min-w-[160px] px-2.5 py-1.5 border border-black/15 bg-white outline-none focus:border-[#1d80f2]"
              />
              <input
                value={newDoctorRegNo}
                onChange={(e) => setNewDoctorRegNo(e.target.value)}
                placeholder="REG NO (OPT)"
                className="w-32 px-2.5 py-1.5 border border-black/15 bg-white font-mono outline-none focus:border-[#1d80f2]"
              />
              <input
                value={newDoctorPhone}
                onChange={(e) => setNewDoctorPhone(e.target.value)}
                placeholder="PHONE (OPT)"
                className="w-32 px-2.5 py-1.5 border border-black/15 bg-white font-mono outline-none focus:border-[#1d80f2]"
              />
              <button
                type="button"
                onClick={handleQuickAddDoctor}
                className="px-3 py-1.5 bg-[#1d80f2] text-white label-xs text-[11px]"
              >
                SAVE
              </button>
              <button
                type="button"
                onClick={() => setShowQuickAddDoctor(false)}
                className="px-2 py-1.5 label-xs text-[11px] text-[#6b7280]"
              >
                CANCEL
              </button>
            </div>
          )}

          {showQuickAddCustomer && (
            <div className="p-3.5 border border-[#1d80f2]/40 bg-[#eef4fb] flex flex-wrap items-center gap-2 text-xs">
              <input
                value={newCustomerName}
                onChange={(e) => setNewCustomerName(e.target.value)}
                placeholder="NEW CUSTOMER NAME *"
                className="flex-1 min-w-[140px] px-2.5 py-1.5 border border-black/15 bg-white outline-none focus:border-[#1d80f2]"
              />
              <input
                value={newCustomerMobile}
                onChange={(e) => setNewCustomerMobile(e.target.value)}
                placeholder="MOBILE NUMBER *"
                className="w-40 px-2.5 py-1.5 border border-black/15 bg-white font-mono outline-none focus:border-[#1d80f2]"
              />
              <button
                type="button"
                onClick={handleQuickAddCustomer}
                className="px-3 py-1.5 bg-[#1d80f2] text-white label-xs text-[11px]"
              >
                SAVE
              </button>
              <button
                type="button"
                onClick={() => setShowQuickAddCustomer(false)}
                className="px-2 py-1.5 label-xs text-[11px] text-[#6b7280]"
              >
                CANCEL
              </button>
            </div>
          )}

          {cart.length === 0 ? (
            <div className="p-10 text-center font-mono text-xs uppercase text-[#6b7280] border border-dashed border-black/20 bg-[#f7fafd]">
              SELECT MEDICINES FROM STORE STOCK TO BUILD BILL
            </div>
          ) : (
            <div className="overflow-visible border border-black/[0.08]">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                    <th className="label-xs text-[#6b7280] p-2.5 text-left">ITEM</th>
                    <th className="label-xs text-[#6b7280] p-2.5 text-left">BATCH / EXP</th>
                    <th className="label-xs text-[#6b7280] p-2.5 text-right">QTY</th>
                    <th className="label-xs text-[#6b7280] p-2.5 text-right">MRP / DISC%</th>
                    <th className="label-xs text-[#6b7280] p-2.5 text-right">GST%</th>
                    <th className="label-xs text-[#6b7280] p-2.5 text-right">D.TOTAL</th>
                    <th className="p-2.5"></th>
                  </tr>
                </thead>
                <tbody>
                  {cartTotals.lines.map(
                    ({ line, group, calc, allocations, allocationError, activeMrpPerPack, belowCost }, idx) => {
                      const mode = line.qtyMode || 'UNITS';
                      const unitsPerPack = Math.max(1, line.product.unitsPerPack);
                      const isSplit = !line.manualBatchId && allocations.length > 1;
                      const primaryAlloc = allocations[0];
                      const pickerOpen = openBatchPickerIdx === idx;
                      const packCountDisplay = Number((line.qtyUnits / unitsPerPack).toFixed(2));
                      return (
                        <tr key={line.product.id} className="border-b border-black/[0.05]">
                          <td className="p-2.5 align-top">
                            <div className="font-bold uppercase tracking-tight leading-5 flex items-center gap-1.5 flex-wrap">
                              <span>{line.product.name}</span>
                              {(line.product.scheduleType || '').toUpperCase().includes('H') && (
                                <span className="label-mono text-[9px] px-1 py-0.5 bg-amber-100 text-amber-800 border border-amber-300">
                                  SCH-
                                  {(line.product.scheduleType || '')
                                    .toUpperCase()
                                    .replace(/^SCHEDULE\s*|^SCH[-_\s]*/i, '')}
                                </span>
                              )}
                            </div>
                            <div className="label-mono text-[11px] text-[#6b7280] mt-0.5">
                              1P = {unitsPerPack} {line.product.baseUnitName} • MRP ₹
                              {activeMrpPerPack.toFixed(2)}/P
                            </div>
                          </td>
                          <td className="p-2.5 align-top relative">
                            <button
                              type="button"
                              onClick={() => setOpenBatchPickerIdx(pickerOpen ? null : idx)}
                              className="h-7 px-2 border border-black/15 bg-white hover:border-[#1d80f2] flex items-center justify-between gap-1.5 font-mono text-[11px] whitespace-nowrap w-44 text-left"
                            >
                              <span className="truncate">
                                {allocationError
                                  ? 'INSUFFICIENT STOCK'
                                  : primaryAlloc
                                  ? `${primaryAlloc.batchNumber}${isSplit ? ` (+${allocations.length - 1})` : ''} • ${formatExpiryMmYy(
                                      primaryAlloc.expiryDate.toISOString()
                                    )}`
                                  : 'SELECT BATCH'}
                              </span>
                              <ChevronDown className="w-3 h-3 text-[#6b7280] shrink-0" />
                            </button>
                            <div className="mt-1 flex flex-wrap gap-1">
                              {allocationError ? (
                                <span className="label-mono text-[9px] px-1.5 py-0.5 bg-red-50 text-red-700 border border-red-200">
                                  {allocationError}
                                </span>
                              ) : line.manualBatchId ? (
                                <span className="label-mono text-[9px] px-1.5 py-0.5 bg-amber-100 text-amber-800 border border-amber-300">
                                  MANUAL OVERRIDE
                                </span>
                              ) : isSplit ? (
                                <span className="label-mono text-[9px] px-1.5 py-0.5 bg-[#eef4fb] text-[#0b2447] border border-[#1d80f2]/40">
                                  FEFO SPLIT ({allocations.length} BATCHES)
                                </span>
                              ) : (
                                <span className="label-mono text-[9px] px-1.5 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-200">
                                  FEFO
                                </span>
                              )}
                            </div>
                            {isSplit && (
                              <div className="mt-1 space-y-0.5 font-mono text-[10px] text-[#6b7280]">
                                {allocations.map((a) => (
                                  <div key={a.batchId}>
                                    {a.batchNumber} ({formatExpiryMmYy(a.expiryDate.toISOString())}):{' '}
                                    {a.qtyUnits}U
                                  </div>
                                ))}
                              </div>
                            )}

                            {pickerOpen && (
                              <div className="absolute left-2.5 top-10 w-64 bg-white border border-black/20 shadow-lg z-40 divide-y divide-black/[0.06] max-h-56 overflow-auto">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const copy = [...cart];
                                    copy[idx] = { ...copy[idx], manualBatchId: '' };
                                    setCart(copy);
                                    setOpenBatchPickerIdx(null);
                                  }}
                                  className={`w-full px-3 py-2 text-left text-[11px] font-mono hover:bg-[#f7fafd] flex items-center justify-between ${
                                    !line.manualBatchId ? 'bg-[#eef4fb] font-semibold text-[#0b2447]' : ''
                                  }`}
                                >
                                  <span>AUTO-FEFO (EARLIEST EXPIRY)</span>
                                  {!line.manualBatchId && <span>ACTIVE</span>}
                                </button>
                                {(group?.batches || []).map((b) => (
                                  <button
                                    key={b.batchId}
                                    type="button"
                                    onClick={() => {
                                      const copy = [...cart];
                                      copy[idx] = {
                                        ...copy[idx],
                                        manualBatchId: b.batchId,
                                        mrpPerPack: Number(b.batch.mrpPerPack),
                                      };
                                      setCart(copy);
                                      setOpenBatchPickerIdx(null);
                                    }}
                                    className={`w-full px-3 py-2 text-left text-[11px] font-mono hover:bg-[#f7fafd] flex items-center justify-between ${
                                      line.manualBatchId === b.batchId
                                        ? 'bg-amber-50 font-semibold text-amber-900'
                                        : ''
                                    }`}
                                  >
                                    <div>
                                      <div className="font-bold text-[#141414]">{b.batch.batchNumber}</div>
                                      <div className="text-[10px] text-[#6b7280]">
                                        EXP {formatExpiryMmYyyy(b.batch.expiryDate)} • ₹
                                        {Number(b.batch.mrpPerPack).toFixed(2)}/P
                                      </div>
                                    </div>
                                    <span className="text-emerald-800 font-semibold">
                                      {b.qtyAvailable}U
                                    </span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="p-2.5 align-top text-right">
                            <div className="inline-flex items-center gap-1">
                              <input
                                type="number"
                                min={mode === 'STRIPS' ? 0.5 : 1}
                                step={mode === 'STRIPS' ? 0.5 : 1}
                                value={mode === 'STRIPS' ? packCountDisplay : line.qtyUnits}
                                onChange={(e) => {
                                  const rawVal = Number(e.target.value);
                                  const nextUnits =
                                    mode === 'STRIPS'
                                      ? Math.max(1, Math.round((Number.isFinite(rawVal) ? rawVal : 1) * unitsPerPack))
                                      : Math.max(1, Math.floor(Number.isFinite(rawVal) ? rawVal : 1));
                                  const copy = [...cart];
                                  copy[idx] = { ...copy[idx], qtyUnits: nextUnits };
                                  setCart(copy);
                                }}
                                className="h-7 w-14 px-1.5 border border-black/15 bg-[#f7fafd] font-mono text-right outline-none focus:border-[#1d80f2]"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const copy = [...cart];
                                  copy[idx] = {
                                    ...copy[idx],
                                    qtyMode: mode === 'UNITS' ? 'STRIPS' : 'UNITS',
                                  };
                                  setCart(copy);
                                }}
                                title="Toggle Units / Strips entry"
                                className={`h-7 px-1.5 border font-mono text-[10px] transition-colors ${
                                  mode === 'STRIPS'
                                    ? 'bg-[#0b2447] text-white border-[#0b2447]'
                                    : 'bg-white text-[#141414] border-black/15 hover:border-[#1d80f2]'
                                }`}
                              >
                                {mode === 'STRIPS' ? 'STRIPS' : 'UNITS'}
                              </button>
                            </div>
                            <div className="font-mono text-[10px] text-[#6b7280] mt-1 whitespace-nowrap">
                              {mode === 'STRIPS'
                                ? `${line.qtyUnits} ${line.product.baseUnitName}`
                                : formatUnitsAsPackAndLoose(
                                    line.qtyUnits,
                                    unitsPerPack,
                                    line.product.baseUnitName
                                  )}
                            </div>
                          </td>
                          <td className="p-2.5 align-top text-right">
                            <div className="inline-flex items-center gap-1 justify-end">
                              <span className="font-mono text-[11px] text-[#6b7280]">
                                ₹{calc.mrpPerUnit.toFixed(2)}/U
                              </span>
                              <input
                                type="number"
                                min={0}
                                max={maxDiscountAllowed}
                                step="1"
                                value={line.discountPercent}
                                onChange={(e) => {
                                  const raw = Number(e.target.value);
                                  const clamped = Math.max(
                                    0,
                                    Math.min(maxDiscountAllowed, Number.isFinite(raw) ? raw : 0)
                                  );
                                  if (isCashier && raw > 10) {
                                    notify({
                                      type: 'info',
                                      title: 'CASHIER DISCOUNT CAPPED AT 10%',
                                    });
                                  }
                                  const copy = [...cart];
                                  copy[idx] = { ...copy[idx], discountPercent: clamped };
                                  setCart(copy);
                                }}
                                title={
                                  isCashier ? 'Cashier max discount: 10%' : 'Discount percent'
                                }
                                className="h-7 w-12 px-1.5 border border-black/15 bg-[#f7fafd] font-mono text-right outline-none focus:border-[#1d80f2]"
                              />
                            </div>
                            {belowCost && (
                              <div className="mt-1">
                                <span className="label-mono text-[9px] px-1.5 py-0.5 bg-amber-100 text-amber-800 border border-amber-300">
                                  BELOW COST
                                </span>
                              </div>
                            )}
                          </td>
                          <td className="p-2.5 align-top text-right font-mono tabular-nums whitespace-nowrap">
                            <div className="h-7 flex items-center justify-end text-[#6b7280]">
                              {Number(line.product.gstPercent)}%
                            </div>
                          </td>
                          <td className="p-2.5 align-top text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                            <div className="h-7 flex items-center justify-end">
                              ₹{calc.lineTotal.toFixed(2)}
                            </div>
                            {line.discountPercent > 0 && (
                              <div className="text-[10px] font-normal text-[#6b7280] line-through">
                                ₹{calc.grossTotal.toFixed(2)}
                              </div>
                            )}
                          </td>
                          <td className="p-2.5 align-top text-right">
                            <button
                              type="button"
                              onClick={() => setCart(cart.filter((_, i) => i !== idx))}
                              className="h-7 w-7 inline-flex items-center justify-center text-red-600 hover:text-red-800"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    }
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* Payment & Bottom Bar */}
          <div className="bg-[#f7fafd] border border-black/[0.08] p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex gap-1.5">
                {(['CASH', 'UPI'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setPaymentMethod(m)}
                    className={`px-3 py-1.5 label-xs text-[11px] border transition-colors ${
                      paymentMethod === m
                        ? 'bg-[#0b2447] text-white border-[#0b2447]'
                        : 'bg-white text-[#141414] border-black/15 hover:border-[#0b2447]'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              <div className="text-right font-mono text-xs space-y-1">
                <div className="text-[#6b7280]">
                  GROSS MRP: ₹{cartTotals.subtotal.toFixed(2)} • DISC: -₹
                  {cartTotals.discount.toFixed(2)} • TAXABLE: ₹{cartTotals.taxableTotal.toFixed(2)}
                </div>
                <div className="text-[#6b7280] flex flex-wrap justify-end gap-x-3">
                  <span>CGST: ₹{cartTotals.cgst.toFixed(2)}</span>
                  <span>SGST: ₹{cartTotals.sgst.toFixed(2)}</span>
                  <span>
                    ROUND-OFF: {cartTotals.roundOff >= 0 ? '+' : ''}₹{cartTotals.roundOff.toFixed(2)}
                  </span>
                </div>
                {cartTotals.slabs.length > 1 && (
                  <div className="text-[10px] text-[#6b7280]">
                    {cartTotals.slabs
                      .map(
                        (s) =>
                          `${s.gstPercent}% SLAB: TAXABLE ₹${s.taxable.toFixed(2)} (GST ₹${s.gstAmount.toFixed(2)})`
                      )
                      .join(' • ')}
                  </div>
                )}
                <div className="text-lg font-normal tabular-nums text-[#141414] pt-0.5">
                  NET PAYABLE: <b className="font-semibold">₹{cartTotals.netPayable.toFixed(2)}</b>
                </div>
              </div>
            </div>

            {paymentMethod === 'CASH' && cartTotals.netPayable > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-xs pt-2 border-t border-black/[0.06]">
                <label className="label-xs text-[#6b7280]">CASH TENDERED:</label>
                <input
                  type="number"
                  value={cashTendered}
                  onChange={(e) => setCashTendered(e.target.value)}
                  placeholder={cartTotals.netPayable.toFixed(2)}
                  className="w-28 px-2.5 py-1 border border-black/15 bg-white font-mono outline-none focus:border-[#1d80f2]"
                />
                <button
                  type="button"
                  onClick={() => setCashTendered(cartTotals.netPayable.toFixed(2))}
                  className="px-2.5 py-1 bg-white border border-black/15 hover:border-[#1d80f2] label-mono text-[11px]"
                >
                  EXACT
                </button>
                <button
                  type="button"
                  onClick={() => setCashTendered(String(Math.ceil(cartTotals.netPayable / 100) * 100))}
                  className="px-2.5 py-1 bg-white border border-black/15 hover:border-[#1d80f2] label-mono text-[11px]"
                >
                  NEXT ₹100
                </button>
                <button
                  type="button"
                  onClick={() => setCashTendered(String(Math.ceil(cartTotals.netPayable / 500) * 500))}
                  className="px-2.5 py-1 bg-white border border-black/15 hover:border-[#1d80f2] label-mono text-[11px]"
                >
                  NEXT ₹500
                </button>
                {Number(cashTendered) > cartTotals.netPayable && (
                  <span className="font-mono font-semibold text-emerald-800 ml-1">
                    CHANGE: ₹{(Number(cashTendered) - cartTotals.netPayable).toFixed(2)}
                  </span>
                )}
              </div>
            )}

            {paymentMethod === 'UPI' && cartTotals.netPayable > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-3 border border-black/[0.08]">
                <div className="text-xs space-y-0.5">
                  <div className="label-xs font-semibold text-[#0b2447]">
                    RECORD UPI COLLECTION • ₹{cartTotals.netPayable.toFixed(2)}
                  </div>
                  <div className="label-mono text-[10px] text-[#6b7280]">
                    COUNTER UPI RECORDING ONLY • ENTER UTR AFTER CUSTOMER PAYS
                  </div>
                </div>
                <input
                  value={paymentRef}
                  onChange={(e) => setPaymentRef(e.target.value)}
                  placeholder="UTR / REFERENCE # (OPTIONAL)"
                  className="px-2.5 py-1.5 border border-black/15 bg-[#f7fafd] font-mono text-xs w-64 outline-none focus:border-[#1d80f2]"
                />
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-black/[0.06]">
              <button
                type="button"
                disabled={cart.length === 0}
                onClick={clearPosDraft}
                className="label-xs text-red-600 hover:text-red-700 underline disabled:opacity-40"
              >
                CLEAR CART
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={cart.length === 0}
                  onClick={() => setShowPreviewModal(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-black/15 bg-white hover:border-[#0b2447] disabled:opacity-50 label-xs transition-colors"
                >
                  <Eye className="w-3.5 h-3.5 text-[#6b7280]" /> PREVIEW BILL
                </button>
                <button
                  type="button"
                  disabled={cart.length === 0 || submitting}
                  onClick={handleCheckout}
                  className="px-5 py-2 bg-[#1d80f2] hover:bg-[#166ad0] disabled:opacity-50 text-white label-xs transition-colors"
                >
                  {submitting ? 'PROCESSING...' : 'CONFIRM & SAVE BILL'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Sales History Table */}
      <div className="no-print bg-white border border-black/[0.08] overflow-x-auto">
        <div className="px-6 py-4 border-b border-black/[0.08] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="label-xs text-[#6b7280]">COUNTER ARCHIVE</div>
            <h2 className="text-lg font-bold uppercase tracking-tight">
              RECENT SALES ({archiveTotal})
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#6b7280] absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={archiveSearch}
                onChange={(e) => setArchiveSearch(e.target.value)}
                placeholder="BILL #, CUSTOMER NAME OR MOBILE..."
                className="pl-8 pr-3 py-1.5 border border-black/15 bg-[#f7fafd] font-mono text-[11px] w-60 outline-none focus:border-[#1d80f2]"
              />
            </div>
            <input
              type="date"
              value={archiveDateFrom}
              onChange={(e) => {
                setArchiveDateFrom(e.target.value);
                setArchivePage(1);
              }}
              className="px-2.5 py-1.5 border border-black/15 bg-[#f7fafd] font-mono text-[11px] outline-none focus:border-[#1d80f2]"
            />
            <span className="font-mono text-[11px] text-[#6b7280]">TO</span>
            <input
              type="date"
              value={archiveDateTo}
              onChange={(e) => {
                setArchiveDateTo(e.target.value);
                setArchivePage(1);
              }}
              className="px-2.5 py-1.5 border border-black/15 bg-[#f7fafd] font-mono text-[11px] outline-none focus:border-[#1d80f2]"
            />
            {(archiveSearch || archiveDateFrom || archiveDateTo) && (
              <button
                type="button"
                onClick={() => {
                  setArchiveSearch('');
                  setArchiveDebouncedQ('');
                  setArchiveDateFrom('');
                  setArchiveDateTo('');
                  setArchivePage(1);
                }}
                className="px-2.5 py-1.5 border border-black/15 bg-white hover:border-[#1d80f2] label-xs text-[10px]"
              >
                ALL / CLEAR
              </button>
            )}
          </div>
        </div>
        <table className="w-full text-xs">
          <thead>
            <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">BILL #</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">DATE & STAFF</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">CUSTOMER</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">ITEMS</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-left">PAYMENT</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-right">AMOUNT</th>
              <th className="label-xs text-[#6b7280] px-4 py-3 text-right">INVOICE</th>
            </tr>
          </thead>
          <tbody>
            {sales.length === 0 ? (
              <tr>
                <td colSpan={7} className="p-10 text-center font-mono text-xs uppercase text-[#6b7280]">
                  NO BILLS FOUND FOR SELECTED DATE / SEARCH FILTERS
                </td>
              </tr>
            ) : (
              sales.map((s) => {
                const firstItemName = s.items[0]?.product.name || 'Item';
                const extraCount = Math.max(0, s.items.length - 1);
                return (
                  <tr key={s.id} className="border-b border-black/[0.05] hover:bg-[#f7fafd]">
                    <td className="px-4 py-3 font-mono font-semibold text-[#0b2447]">
                      {s.billNumber}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-mono text-[11px]">{formatIstDateTime(s.createdAt)}</div>
                      <div className="text-[#6b7280]">{s.createdBy.name}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium">{s.customer?.name || 'Walk-in'}</div>
                      {s.customer?.mobile && (
                        <div className="font-mono text-[11px] text-[#6b7280]">
                          {s.customer.mobile}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-[#141414]">
                      {firstItemName}
                      {extraCount > 0 ? ` +${extraCount} more` : ''}
                    </td>
                    <td className="px-4 py-3 font-mono uppercase text-[11px]">
                      {s.payments.map((p) => p.method).join(', ')} • {s.paymentStatus}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                      ₹{Number(s.netPayable).toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setInvoiceIsDuplicate(true);
                          setInvoiceModalSale(s);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-black/15 bg-white hover:border-[#1d80f2] label-xs text-[11px] transition-colors"
                      >
                        <Printer className="w-3.5 h-3.5 text-[#6b7280]" /> VIEW / PRINT
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
        <div className="px-6 py-3 border-t border-black/[0.08] bg-[#f7fafd] flex items-center justify-between text-xs font-mono">
          <span className="text-[#6b7280]">
            PAGE {archivePage} OF {archiveTotalPages} • {archiveTotal} TOTAL BILLS
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={archivePage <= 1}
              onClick={() => setArchivePage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1 border border-black/15 bg-white disabled:opacity-40 hover:border-[#1d80f2] label-xs text-[10px]"
            >
              <ChevronLeft className="w-3 h-3" /> PREV
            </button>
            <button
              type="button"
              disabled={archivePage >= archiveTotalPages}
              onClick={() => setArchivePage((p) => Math.min(archiveTotalPages, p + 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1 border border-black/15 bg-white disabled:opacity-40 hover:border-[#1d80f2] label-xs text-[10px]"
            >
              NEXT <ChevronRight className="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>

      {/* Pre-Save Digital Bill Preview Modal */}
      {showPreviewModal && (
        <div className="no-print fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-black/15 max-w-lg w-full p-6 space-y-5 shadow-lg animate-fadeIn">
            <div className="flex justify-between items-start border-b border-black/[0.08] pb-3">
              <div>
                <div className="label-xs text-[#6b7280]">PRE-SAVE VERIFICATION</div>
                <h3 className="text-xl font-normal uppercase tracking-tight">DIGITAL BILL PREVIEW</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowPreviewModal(false)}
                aria-label="Close"
                className="w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs space-y-1 text-[#6b7280] font-mono">
              <div>
                STORE: <span className="text-[#141414] font-semibold">{activePosStore?.name}</span>
              </div>
              <div>
                CUSTOMER:{' '}
                <span className="text-[#141414] font-semibold">
                  {selectedCustomer?.name || 'Walk-in'}{' '}
                  {selectedCustomer?.mobile ? `(${selectedCustomer.mobile})` : ''}
                </span>
              </div>
              {selectedDoctor && (
                <div>
                  DOCTOR: <span className="text-[#141414]">{formatDoctorDisplay(selectedDoctor.name)}</span>
                </div>
              )}
            </div>
            <table className="w-full text-xs border-y border-black/[0.08]">
              <thead>
                <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                  <th className="label-xs text-[#6b7280] p-2 text-left">ITEM</th>
                  <th className="label-xs text-[#6b7280] p-2 text-right">UNITS</th>
                  <th className="label-xs text-[#6b7280] p-2 text-right">GST</th>
                  <th className="label-xs text-[#6b7280] p-2 text-right">TOTAL</th>
                </tr>
              </thead>
              <tbody>
                {cartTotals.lines.map(({ line, calc }) => (
                  <tr key={line.product.id} className="border-b border-black/[0.05]">
                    <td className="p-2 font-medium">{line.product.name}</td>
                    <td className="p-2 text-right font-mono">{line.qtyUnits}</td>
                    <td className="p-2 text-right font-mono">₹{calc.gstAmount.toFixed(2)}</td>
                    <td className="p-2 text-right font-mono font-semibold">
                      ₹{calc.lineTotal.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex justify-between items-baseline font-mono">
              <span className="text-xs text-[#6b7280]">MODE: {paymentMethod}</span>
              <span className="text-xl font-normal">
                NET: <b>₹{cartTotals.netPayable.toFixed(2)}</b>
              </span>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-black/[0.08]">
              <button
                type="button"
                onClick={() => setShowPreviewModal(false)}
                className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
              >
                EDIT CART
              </button>
              <button
                type="button"
                onClick={handleCheckout}
                disabled={submitting}
                className="px-5 py-2 bg-[#1d80f2] hover:bg-[#166ad0] text-white label-xs"
              >
                {submitting ? 'SAVING...' : 'CONFIRM & SAVE BILL'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Printable Editorial Pass Tax Invoice Modal */}
      {invoiceModalSale && (() => {
        const invTaxableTotal = round2(
          invoiceModalSale.items.reduce((s, it) => s + Number(it.taxableAmount), 0)
        );
        const invGstSplit = splitGstCgstSgst(Number(invoiceModalSale.taxAmount));
        const invRoundOff = Number(invoiceModalSale.roundOff ?? 0);
        return (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50 print:static print:bg-transparent print:p-0">
          <div className="print-area bg-white border border-black/15 max-w-3xl w-full p-8 space-y-5 shadow-lg max-h-[90vh] overflow-auto print:max-h-none animate-fadeIn">
            <div className="flex items-start justify-between border-b border-black/[0.08] pb-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="label-xs text-[#6b7280]">OFFICIAL TAX INVOICE</span>
                  {invoiceIsDuplicate && (
                    <span className="label-mono text-[10px] px-1.5 py-0.5 bg-amber-100 text-amber-800 border border-amber-300">
                      DUPLICATE COPY
                    </span>
                  )}
                </div>
                <div className="font-mono font-bold text-lg text-[#0b2447]">
                  {invoiceModalSale.billNumber}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInvoiceModalSale(null)}
                aria-label="Close"
                className="no-print w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-4 text-xs border-b border-black/[0.08] pb-4">
              <div>
                <div className="label-xs text-[#6b7280] mb-1">DISPENSING STORE</div>
                <div className="text-sm font-bold uppercase">{invoiceModalSale.store.name}</div>
                <div className="text-[#6b7280]">{invoiceModalSale.store.address}</div>
                <div className="font-mono text-[11px] text-[#6b7280] mt-1">
                  GSTIN: {invoiceModalSale.store.gstin} • PH: {invoiceModalSale.store.phone}
                </div>
              </div>
              <div className="text-right">
                <div className="label-xs text-[#6b7280] mb-1">INVOICE METADATA</div>
                <div className="font-mono font-bold">{invoiceModalSale.billNumber}</div>
                <div className="font-mono text-[11px] text-[#6b7280]">
                  {formatIstDateTime(invoiceModalSale.createdAt)}
                </div>
                <div className="mt-1">
                  {invoiceModalSale.customer?.name || 'Walk-in'}{' '}
                  {invoiceModalSale.customer?.mobile ? (
                    <span className="font-mono">({invoiceModalSale.customer.mobile})</span>
                  ) : null}
                </div>
                {invoiceModalSale.doctorName && (
                  <div className="text-[#6b7280]">{formatDoctorDisplay(invoiceModalSale.doctorName)}</div>
                )}
              </div>
            </div>

            <table className="w-full text-xs">
              <thead>
                <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                  <th className="label-xs text-[#6b7280] p-2 text-left">ITEM</th>
                  <th className="label-xs text-[#6b7280] p-2 text-left">BATCH / EXP</th>
                  <th className="label-xs text-[#6b7280] p-2 text-right">QTY</th>
                  <th className="label-xs text-[#6b7280] p-2 text-right">MRP</th>
                  <th className="label-xs text-[#6b7280] p-2 text-right">DISC</th>
                  <th className="label-xs text-[#6b7280] p-2 text-right">TAXABLE</th>
                  <th className="label-xs text-[#6b7280] p-2 text-right">GST</th>
                  <th className="label-xs text-[#6b7280] p-2 text-right">TOTAL</th>
                </tr>
              </thead>
              <tbody>
                {invoiceModalSale.items.map((it) => {
                  const unitsPerPack = it.product.unitsPerPack ?? 1;
                  const mrpPerUnit = Number(it.mrpPerUnit);
                  const mrpPerPack = mrpPerUnit * unitsPerPack;
                  const discPct = Number(it.discountPercent ?? 0);
                  return (
                    <tr key={it.id} className="border-b border-black/[0.05]">
                      <td className="p-2 font-medium">{it.product.name}</td>
                      <td className="p-2 font-mono text-[11px] whitespace-nowrap">
                        {it.batch.batchNumber} ({formatExpiryMmYyyy(it.batch.expiryDate)})
                      </td>
                      <td className="p-2 text-right font-mono whitespace-nowrap">
                        <div>
                          {it.qtyUnits} {it.product.baseUnitName}
                        </div>
                        {unitsPerPack > 1 && (
                          <div className="text-[10px] text-[#6b7280]">
                            ({formatUnitsAsPackAndLoose(it.qtyUnits, unitsPerPack, it.product.baseUnitName)})
                          </div>
                        )}
                      </td>
                      <td className="p-2 text-right font-mono whitespace-nowrap">
                        <div>₹{mrpPerUnit.toFixed(2)}/U</div>
                        {unitsPerPack > 1 && (
                          <div className="text-[10px] text-[#6b7280]">
                            ₹{mrpPerPack.toFixed(2)}/P
                          </div>
                        )}
                      </td>
                      <td className="p-2 text-right font-mono">
                        {discPct > 0 ? `${discPct}%` : '—'}
                      </td>
                      <td className="p-2 text-right font-mono">₹{Number(it.taxableAmount).toFixed(2)}</td>
                      <td className="p-2 text-right font-mono whitespace-nowrap">
                        ₹{Number(it.gstAmount).toFixed(2)} ({Number(it.gstPercent)}%)
                      </td>
                      <td className="p-2 text-right font-mono font-semibold">
                        ₹{Number(it.lineTotal).toFixed(2)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            <div className="flex flex-wrap justify-between items-end pt-4 border-t border-black/[0.08] text-xs gap-4">
              <div className="font-mono text-[11px] uppercase space-y-1">
                <div>
                  <span className="text-[#6b7280]">PAYMENT MODE(S): </span>
                  {invoiceModalSale.payments.map((p, i) => (
                    <span key={i} className="font-semibold">
                      {i > 0 ? ', ' : ''}
                      {p.method} ₹{Number(p.amount).toFixed(2)}
                      {p.referenceNo ? ` (${p.referenceNo})` : ''}
                    </span>
                  ))}
                </div>
                <div className="text-[#6b7280]">BILLED BY: {invoiceModalSale.createdBy.name}</div>
              </div>
              <div className="text-right font-mono space-y-1">
                <div className="text-[#6b7280]">
                  SUBTOTAL: ₹{Number(invoiceModalSale.subtotal).toFixed(2)} • DISC: ₹
                  {Number(invoiceModalSale.discountAmount).toFixed(2)} • TAXABLE: ₹
                  {invTaxableTotal.toFixed(2)}
                </div>
                <div className="text-[#6b7280]">
                  CGST: ₹{invGstSplit.cgst.toFixed(2)} • SGST: ₹{invGstSplit.sgst.toFixed(2)} • ROUND-OFF:{' '}
                  {invRoundOff >= 0 ? '+' : ''}₹{invRoundOff.toFixed(2)}
                </div>
                <div className="text-xl font-normal text-[#141414] pt-1">
                  NET PAYABLE: <b>₹{Number(invoiceModalSale.netPayable).toFixed(2)}</b>
                </div>
              </div>
            </div>

            <div className="no-print flex justify-end gap-2 pt-4 border-t border-black/[0.08]">
              <button
                type="button"
                onClick={() => setInvoiceModalSale(null)}
                className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
              >
                CLOSE
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-5 py-2 bg-[#1d80f2] hover:bg-[#166ad0] text-white label-xs"
              >
                <Printer className="w-3.5 h-3.5" /> PRINT / SAVE PDF
              </button>
            </div>
          </div>
        </div>
        );
      })()}
    </div>
  );
}
