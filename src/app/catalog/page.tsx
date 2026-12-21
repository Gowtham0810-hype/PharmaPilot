'use client';

import React, { useEffect, useState, useCallback, useRef } from 'react';
import Papa from 'papaparse';
import { useAppContext } from '@/components/AppShell';
import { Plus, Search, Upload, Pencil, ShieldAlert, X, Download } from 'lucide-react';

interface Product {
  id: string;
  sku: string;
  name: string;
  brand: string;
  genericComposition: string;
  strength: string;
  dosageForm: string;
  category: string;
  scheduleType: string;
  hsnCode?: string | null;
  packLabel: string;
  unitsPerPack: number;
  baseUnitName: string;
  mrpPerPack: string;
  defaultPtrPerPack: string;
  gstPercent: string;
  barcode: string | null;
}

interface CsvPreviewRow {
  sku: string;
  name: string;
  brand: string;
  genericComposition: string;
  strength: string;
  dosageForm: string;
  category: string;
  scheduleType: string;
  hsnCode: string | null;
  packLabel: string;
  unitsPerPack: number;
  baseUnitName: string;
  mrpPerPack: number;
  defaultPtrPerPack: number;
  gstPercent: number;
  barcode: string | null;
  action: 'CREATE' | 'UPDATE';
  validationError: string | null;
}

interface Supplier {
  id: string;
  name: string;
  gstin: string;
  phone: string;
  email: string | null;
  address: string;
  paymentTermsDays: number;
  totalBilled: number;
  totalDue: number;
}

export default function CatalogPage() {
  const { activeStoreId, user, notify } = useAppContext();
  const [tab, setTab] = useState<'products' | 'suppliers'>('products');
  const [products, setProducts] = useState<Product[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [query, setQuery] = useState('');
  const csvInputRef = useRef<HTMLInputElement>(null);

  const isCashier = user?.role === 'CASHIER';
  const isAdmin = user?.role === 'CENTRAL_ADMIN';

  const [pForm, setPForm] = useState({
    sku: '',
    name: '',
    brand: '',
    genericComposition: '',
    strength: '',
    dosageForm: 'Tablet',
    category: 'General',
    scheduleType: 'OTC',
    hsnCode: '3004',
    packLabel: '10 Tablets / Strip',
    unitsPerPack: 10,
    baseUnitName: 'Tablet',
    mrpPerPack: 100,
    defaultPtrPerPack: 70,
    gstPercent: 5,
    barcode: '',
  });

  const [sForm, setSForm] = useState({
    name: '',
    gstin: '',
    phone: '',
    email: '',
    address: '',
    paymentTermsDays: 30,
  });

  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [editForm, setEditForm] = useState({
    name: '',
    brand: '',
    genericComposition: '',
    strength: '',
    dosageForm: 'Tablet',
    category: '',
    scheduleType: 'OTC',
    hsnCode: '',
    packLabel: '',
    mrpPerPack: 0,
    defaultPtrPerPack: 0,
    gstPercent: 5,
    barcode: '',
  });
  const [savingEdit, setSavingEdit] = useState(false);

  // CSV Import Preview & Confirmation Modal
  const [csvPreviewModal, setCsvPreviewModal] = useState<{
    fileName: string;
    rows: CsvPreviewRow[];
  } | null>(null);
  const [importingCsv, setImportingCsv] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setEditingProduct(null);
        setCsvPreviewModal(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const loadData = useCallback(async () => {
    if (isCashier) return;
    const qsStore = activeStoreId && activeStoreId !== 'ALL' ? `?storeId=${activeStoreId}` : '';
    const [prodRes, supRes] = await Promise.all([
      fetch(`/api/products?q=${encodeURIComponent(query)}`, { cache: 'no-store' }),
      fetch(`/api/suppliers${qsStore}`, { cache: 'no-store' }),
    ]);
    const prodJson = await prodRes.json();
    const supJson = await supRes.json();
    setProducts(prodJson.products || []);
    setSuppliers(supJson.suppliers || []);
  }, [query, activeStoreId, isCashier]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch('/api/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...pForm,
        hsnCode: pForm.hsnCode.trim() || undefined,
        barcode: pForm.barcode.trim() || undefined,
        unitsPerPack: Number(pForm.unitsPerPack),
        mrpPerPack: Number(pForm.mrpPerPack),
        defaultPtrPerPack: Number(pForm.defaultPtrPerPack),
        gstPercent: Number(pForm.gstPercent),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      notify({
        type: 'error',
        title: 'PRODUCT REGISTRATION FAILED',
        message: json.error || 'Failed to register product',
      });
      return;
    }
    notify({
      type: 'success',
      title: `REGISTERED "${json.product.name.toUpperCase()}"`,
      message: 'Available across all stores immediately.',
    });
    setPForm({
      sku: '',
      name: '',
      brand: '',
      genericComposition: '',
      strength: '',
      dosageForm: 'Tablet',
      category: 'General',
      scheduleType: 'OTC',
      hsnCode: '3004',
      packLabel: '10 Tablets / Strip',
      unitsPerPack: 10,
      baseUnitName: 'Tablet',
      mrpPerPack: 100,
      defaultPtrPerPack: 70,
      gstPercent: 5,
      barcode: '',
    });
    loadData();
  };

  const openEditModal = (p: Product) => {
    setEditingProduct(p);
    setEditForm({
      name: p.name,
      brand: p.brand,
      genericComposition: p.genericComposition,
      strength: p.strength || '',
      dosageForm: p.dosageForm || 'Tablet',
      category: p.category,
      scheduleType: p.scheduleType,
      hsnCode: p.hsnCode || '',
      packLabel: p.packLabel,
      mrpPerPack: Number(p.mrpPerPack),
      defaultPtrPerPack: Number(p.defaultPtrPerPack),
      gstPercent: Number(p.gstPercent),
      barcode: p.barcode || '',
    });
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProduct) return;
    setSavingEdit(true);
    try {
      const res = await fetch(`/api/products/${editingProduct.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editForm.name,
          brand: editForm.brand,
          genericComposition: editForm.genericComposition,
          strength: editForm.strength,
          dosageForm: editForm.dosageForm,
          category: editForm.category,
          scheduleType: editForm.scheduleType,
          hsnCode: editForm.hsnCode.trim() || null,
          packLabel: editForm.packLabel,
          mrpPerPack: Number(editForm.mrpPerPack),
          defaultPtrPerPack: Number(editForm.defaultPtrPerPack),
          gstPercent: Number(editForm.gstPercent),
          barcode: editForm.barcode.trim() || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'UPDATE FAILED',
          message: json.error || 'Could not update product',
        });
        return;
      }
      notify({
        type: 'success',
        title: `UPDATED "${json.product.name.toUpperCase()}"`,
        message: 'Master price/tax updated; historical invoices keep sold snapshot.',
      });
      setEditingProduct(null);
      loadData();
    } finally {
      setSavingEdit(false);
    }
  };

  const handleCsvUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        const existingSkus = new Set(products.map((p) => p.sku.toUpperCase()));
        const existingBarcodeToSku = new Map<string, string>();
        for (const p of products) {
          const b = p.barcode?.trim().toLowerCase();
          if (b) existingBarcodeToSku.set(b, p.sku.toUpperCase());
        }
        const seenBarcodesInCsv = new Map<string, string>();

        const rows: CsvPreviewRow[] = (results.data || []).map((r) => {
          const sku = (r.sku || r.SKU || '').trim().toUpperCase();
          const name = (r.name || r.NAME || '').trim();
          const brand = (r.brand || r.BRAND || '').trim();
          const genericComposition = (r.genericComposition || r.salt || r.GENERIC || '').trim();
          const strength = (r.strength || r.STRENGTH || '').trim();
          const dosageForm = (r.dosageForm || r.form || r.DOSAGE_FORM || 'Tablet').trim();
          const category = (r.category || r.CATEGORY || 'General').trim();
          const scheduleType = (r.scheduleType || r.schedule || 'OTC').trim();
          const hsnCode = (r.hsnCode || r.hsn || '3004').trim() || null;
          const packLabel = (r.packLabel || r.pack || '10 Tablets / Strip').trim();
          const unitsPerPack = Number(r.unitsPerPack || r.units || 10);
          const baseUnitName = (r.baseUnitName || r.unit || 'Tablet').trim();
          const mrpPerPack = Number(r.mrpPerPack || r.mrp || 0);
          const defaultPtrPerPack = Number(r.defaultPtrPerPack || r.ptr || 0);
          const gstPercent = Number(r.gstPercent ?? r.gst ?? 5);
          const barcode = (r.barcode || '').trim() || null;

          const errs: string[] = [];
          if (sku.length < 2) errs.push('SKU >= 2 chars');
          if (name.length < 2) errs.push('Name >= 2 chars');
          if (!brand) errs.push('Brand missing');
          if (!genericComposition) errs.push('Salt missing');
          if (!Number.isInteger(unitsPerPack) || unitsPerPack <= 0) errs.push('Invalid unitsPerPack');
          if (!Number.isFinite(mrpPerPack) || mrpPerPack < 0) errs.push('Invalid MRP');
          if (!Number.isFinite(defaultPtrPerPack) || defaultPtrPerPack < 0) errs.push('Invalid PTR');
          if (!Number.isFinite(gstPercent) || gstPercent < 0 || gstPercent > 28) {
            errs.push('GST 0-28%');
          }
          if (barcode) {
            const bLower = barcode.toLowerCase();
            const dbOwner = existingBarcodeToSku.get(bLower);
            const csvOwner = seenBarcodesInCsv.get(bLower);
            if (dbOwner && dbOwner !== sku) {
              errs.push(`Duplicate barcode (${dbOwner})`);
            } else if (csvOwner && csvOwner !== sku) {
              errs.push(`Duplicate barcode in CSV (${csvOwner})`);
            } else {
              seenBarcodesInCsv.set(bLower, sku);
            }
          }

          return {
            sku,
            name,
            brand,
            genericComposition,
            strength,
            dosageForm,
            category,
            scheduleType,
            hsnCode,
            packLabel,
            unitsPerPack,
            baseUnitName,
            mrpPerPack,
            defaultPtrPerPack,
            gstPercent,
            barcode,
            action: existingSkus.has(sku) ? 'UPDATE' : 'CREATE',
            validationError: errs.length > 0 ? errs.join(', ') : null,
          };
        });

        if (rows.length === 0) {
          notify({
            type: 'error',
            title: 'EMPTY CSV',
            message: 'No valid product rows found in the uploaded CSV.',
          });
          return;
        }
        setCsvPreviewModal({ fileName: file.name, rows });
      },
    });
    e.target.value = '';
  };

  const handleConfirmCsvImport = async () => {
    if (!csvPreviewModal) return;
    const hasErrors = csvPreviewModal.rows.some((r) => r.validationError !== null);
    if (hasErrors) {
      notify({
        type: 'error',
        title: 'FIX CSV ERRORS BEFORE IMPORT',
        message: 'One or more rows failed validation.',
      });
      return;
    }

    setImportingCsv(true);
    try {
      const payload = csvPreviewModal.rows.map(
        ({ action: _a, validationError: _e, ...productFields }) => productFields
      );
      const res = await fetch('/api/products/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ products: payload }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'CSV IMPORT FAILED',
          message: json.error || 'Could not import catalog CSV',
        });
        return;
      }
      const rejectedCount = Array.isArray(json.rejectedRows) ? json.rejectedRows.length : 0;
      notify({
        type: rejectedCount > 0 ? 'error' : 'success',
        title: rejectedCount > 0 ? 'CATALOG CSV IMPORTED WITH REJECTIONS' : 'CATALOG CSV IMPORTED',
        message:
          rejectedCount > 0
            ? `Created ${json.createdCount}, updated ${json.updatedCount}; rejected ${rejectedCount}: ${json.rejectedRows
                .slice(0, 2)
                .map((r: { sku: string; reason: string }) => `${r.sku} (${r.reason})`)
                .join('; ')}`
            : `Created ${json.createdCount} and updated ${json.updatedCount} global product(s).`,
      });
      setCsvPreviewModal(null);
      loadData();
    } finally {
      setImportingCsv(false);
    }
  };

  const handleDownloadSampleCsv = () => {
    const csv = Papa.unparse([
      {
        sku: 'MED-SAMPLE-10',
        name: 'Azithral 500',
        brand: 'Alembic',
        genericComposition: 'Azithromycin',
        strength: '500mg',
        dosageForm: 'Tablet',
        category: 'Antibiotic',
        scheduleType: 'H',
        hsnCode: '3004',
        packLabel: '5 Tablets / Strip',
        unitsPerPack: 5,
        baseUnitName: 'Tablet',
        mrpPerPack: 132.5,
        defaultPtrPerPack: 92,
        gstPercent: 5,
        barcode: '8901234567890',
      },
    ]);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'pharmapilot-catalog-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCreateSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch('/api/suppliers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...sForm,
        paymentTermsDays: Number(sForm.paymentTermsDays),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      notify({
        type: 'error',
        title: 'DISTRIBUTOR SAVE FAILED',
        message: json.error || 'Failed to create supplier',
      });
      return;
    }
    notify({
      type: 'success',
      title: `ADDED DISTRIBUTOR "${json.supplier.name.toUpperCase()}"`,
    });
    setSForm({ name: '', gstin: '', phone: '', email: '', address: '', paymentTermsDays: 30 });
    loadData();
  };

  if (isCashier) {
    return (
      <div className="bg-white border border-red-200 p-12 text-center space-y-3">
        <ShieldAlert className="w-8 h-8 text-red-700 mx-auto" />
        <h1 className="text-2xl font-normal uppercase tracking-tight text-red-700">
          403 • ACCESS RESTRICTED
        </h1>
        <p className="font-mono text-xs text-[#6b7280] max-w-md mx-auto">
          Global Product Master and Distributor Trade Payables are restricted to Central Admin and
          Store Managers.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between pb-6 border-b border-black/[0.08] gap-4">
        <div>
          <div className="label-xs text-[#6b7280] mb-2">09 • CENTRALIZED BUSINESS DIRECTORY</div>
          <h1 className="text-3xl md:text-4xl font-normal tracking-tight uppercase leading-none">
            GLOBAL MASTER
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {isAdmin && tab === 'products' && (
            <>
              <input
                ref={csvInputRef}
                type="file"
                accept=".csv,text/csv"
                onChange={handleCsvUpload}
                className="hidden"
              />
              <button
                type="button"
                onClick={handleDownloadSampleCsv}
                className="inline-flex items-center gap-1.5 px-3 py-2 border border-black/15 bg-white hover:border-[#1d80f2] label-xs text-[11px]"
              >
                <Download className="w-3.5 h-3.5" /> CSV TEMPLATE
              </button>
              <button
                type="button"
                onClick={() => csvInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-2 border border-[#1d80f2] bg-[#eef4fb] text-[#0b2447] hover:bg-[#1d80f2] hover:text-white label-xs text-[11px] transition-colors"
              >
                <Upload className="w-3.5 h-3.5" /> IMPORT CATALOG CSV
              </button>
            </>
          )}
          <button
            onClick={() => setTab('products')}
            className={`px-3.5 py-2 label-xs border transition-colors ${
              tab === 'products'
                ? 'bg-[#0b2447] text-white border-[#0b2447]'
                : 'bg-white text-[#141414] border-black/[0.08] hover:border-black/25'
            }`}
          >
            GLOBAL PRODUCTS ({products.length})
          </button>
          <button
            onClick={() => setTab('suppliers')}
            className={`px-3.5 py-2 label-xs border transition-colors ${
              tab === 'suppliers'
                ? 'bg-[#0b2447] text-white border-[#0b2447]'
                : 'bg-white text-[#141414] border-black/[0.08] hover:border-black/25'
            }`}
          >
            DISTRIBUTORS ({suppliers.length})
          </button>
        </div>
      </div>

      {!isAdmin && (
        <div className="p-3.5 bg-[#f7fafd] border border-black/[0.08] font-mono text-xs text-[#6b7280]">
          READ-ONLY DIRECTORY: Only Central Admin can register or modify global catalog products,
          pricing, GST slabs, or distributor masters.
        </div>
      )}

      {tab === 'products' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {isAdmin && (
            <form
              onSubmit={handleCreateProduct}
              className="bg-white border border-black/[0.08] p-5 space-y-3 h-fit"
            >
              <div className="border-b border-black/[0.06] pb-3 flex items-center gap-2">
                <Plus className="w-4 h-4 text-[#1d80f2]" />
                <h2 className="text-sm font-bold uppercase tracking-tight">
                  REGISTER GLOBAL PRODUCT
                </h2>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <Input
                  label="SKU *"
                  value={pForm.sku}
                  onChange={(v) => setPForm({ ...pForm, sku: v })}
                  placeholder="MED-XYZ10"
                  required
                />
                <Input
                  label="BRAND *"
                  value={pForm.brand}
                  onChange={(v) => setPForm({ ...pForm, brand: v })}
                  placeholder="Cipla"
                  required
                />
              </div>
              <Input
                label="PRODUCT NAME *"
                value={pForm.name}
                onChange={(v) => setPForm({ ...pForm, name: v })}
                placeholder="Crocin 650"
                required
              />
              <Input
                label="GENERIC / SALT *"
                value={pForm.genericComposition}
                onChange={(v) => setPForm({ ...pForm, genericComposition: v })}
                placeholder="Paracetamol"
                required
              />
              <div className="grid grid-cols-2 gap-2.5">
                <Input
                  label="STRENGTH *"
                  value={pForm.strength}
                  onChange={(v) => setPForm({ ...pForm, strength: v })}
                  placeholder="650mg"
                  required
                />
                <Input
                  label="DOSAGE FORM *"
                  value={pForm.dosageForm}
                  onChange={(v) => setPForm({ ...pForm, dosageForm: v })}
                  placeholder="Tablet"
                  required
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <Input
                  label="CATEGORY"
                  value={pForm.category}
                  onChange={(v) => setPForm({ ...pForm, category: v })}
                />
                <Input
                  label="SCHEDULE"
                  value={pForm.scheduleType}
                  onChange={(v) => setPForm({ ...pForm, scheduleType: v })}
                />
                <Input
                  label="HSN CODE"
                  value={pForm.hsnCode}
                  onChange={(v) => setPForm({ ...pForm, hsnCode: v })}
                  placeholder="3004"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <Input
                  label="PACK LABEL *"
                  value={pForm.packLabel}
                  onChange={(v) => setPForm({ ...pForm, packLabel: v })}
                  required
                />
                <Input
                  label="UNITS/PACK *"
                  type="number"
                  value={String(pForm.unitsPerPack)}
                  onChange={(v) => setPForm({ ...pForm, unitsPerPack: Number(v) })}
                  required
                />
                <Input
                  label="BASE UNIT"
                  value={pForm.baseUnitName}
                  onChange={(v) => setPForm({ ...pForm, baseUnitName: v })}
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <Input
                  label="MRP / PACK *"
                  type="number"
                  step="0.01"
                  value={String(pForm.mrpPerPack)}
                  onChange={(v) => setPForm({ ...pForm, mrpPerPack: Number(v) })}
                  required
                />
                <Input
                  label="PTR / PACK *"
                  type="number"
                  step="0.01"
                  value={String(pForm.defaultPtrPerPack)}
                  onChange={(v) => setPForm({ ...pForm, defaultPtrPerPack: Number(v) })}
                  required
                />
                <Input
                  label="GST % *"
                  type="number"
                  step="0.01"
                  value={String(pForm.gstPercent)}
                  onChange={(v) => setPForm({ ...pForm, gstPercent: Number(v) })}
                  required
                />
              </div>
              <Input
                label="BARCODE (OPTIONAL)"
                value={pForm.barcode}
                onChange={(v) => setPForm({ ...pForm, barcode: v })}
                placeholder="Optional GTIN"
              />
              <button
                type="submit"
                className="w-full py-2.5 bg-[#1d80f2] hover:bg-[#166ad0] text-white label-xs transition-colors"
              >
                REGISTER PRODUCT GLOBALLY
              </button>
            </form>
          )}

          <div
            className={`${
              isAdmin ? 'lg:col-span-2' : 'lg:col-span-3'
            } bg-white border border-black/[0.08] overflow-hidden`}
          >
            <div className="p-3 border-b border-black/[0.08] flex items-center gap-2 bg-[#f7fafd]">
              <Search className="w-4 h-4 text-[#6b7280]" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="SEARCH NAME, GENERIC SALT, BRAND, SKU, OR BARCODE..."
                className="w-full text-xs font-mono uppercase bg-transparent outline-none placeholder:text-[#8e8e8e]"
              />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                    <th className="label-xs text-[#6b7280] px-3 py-3 text-left">SKU / HSN</th>
                    <th className="label-xs text-[#6b7280] px-3 py-3 text-left">PRODUCT & SALT</th>
                    <th className="label-xs text-[#6b7280] px-3 py-3 text-left">PACK</th>
                    <th className="label-xs text-[#6b7280] px-3 py-3 text-right">PTR</th>
                    <th className="label-xs text-[#6b7280] px-3 py-3 text-right">MRP</th>
                    <th className="label-xs text-[#6b7280] px-3 py-3 text-right">GST</th>
                    {isAdmin && (
                      <th className="label-xs text-[#6b7280] px-3 py-3 text-right">EDIT</th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {products.map((p) => (
                    <tr key={p.id} className="border-b border-black/[0.05] hover:bg-[#f7fafd]">
                      <td className="px-3 py-3">
                        <div className="font-mono font-semibold text-[#0b2447]">{p.sku}</div>
                        <div className="font-mono text-[10px] text-[#6b7280]">
                          HSN: {p.hsnCode || '—'} • SCH: {p.scheduleType}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div className="font-bold uppercase tracking-tight">{p.name}</div>
                        <div className="text-[11px] text-[#6b7280] font-serif italic">
                          {p.brand} • {p.genericComposition}
                          {p.strength ? ` (${p.strength})` : ''} • {p.dosageForm || 'Tablet'}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div>{p.packLabel}</div>
                        <div className="font-mono text-[11px] text-[#6b7280]">
                          1P = {p.unitsPerPack} {p.baseUnitName}(s)
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums">
                        ₹{Number(p.defaultPtrPerPack).toFixed(2)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono font-semibold tabular-nums">
                        ₹{Number(p.mrpPerPack).toFixed(2)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono">{Number(p.gstPercent)}%</td>
                      {isAdmin && (
                        <td className="px-3 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => openEditModal(p)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-black/15 bg-white hover:border-[#1d80f2] label-xs text-[10px]"
                          >
                            <Pencil className="w-3 h-3" /> EDIT
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {isAdmin && (
            <form
              onSubmit={handleCreateSupplier}
              className="bg-white border border-black/[0.08] p-5 space-y-3 h-fit"
            >
              <div className="border-b border-black/[0.06] pb-3 flex items-center gap-2">
                <Plus className="w-4 h-4 text-[#1d80f2]" />
                <h2 className="text-sm font-bold uppercase tracking-tight">ADD DISTRIBUTOR</h2>
              </div>
              <Input
                label="DISTRIBUTOR NAME *"
                value={sForm.name}
                onChange={(v) => setSForm({ ...sForm, name: v })}
                required
              />
              <div className="grid grid-cols-2 gap-2.5">
                <Input
                  label="GSTIN *"
                  value={sForm.gstin}
                  onChange={(v) => setSForm({ ...sForm, gstin: v })}
                  required
                />
                <Input
                  label="PHONE *"
                  value={sForm.phone}
                  onChange={(v) => setSForm({ ...sForm, phone: v })}
                  required
                />
              </div>
              <Input
                label="EMAIL"
                value={sForm.email}
                onChange={(v) => setSForm({ ...sForm, email: v })}
              />
              <Input
                label="ADDRESS *"
                value={sForm.address}
                onChange={(v) => setSForm({ ...sForm, address: v })}
                required
              />
              <Input
                label="PAYMENT TERMS (DAYS)"
                type="number"
                value={String(sForm.paymentTermsDays)}
                onChange={(v) => setSForm({ ...sForm, paymentTermsDays: Number(v) })}
              />
              <button
                type="submit"
                className="w-full py-2.5 bg-[#1d80f2] hover:bg-[#166ad0] text-white label-xs transition-colors"
              >
                SAVE DISTRIBUTOR
              </button>
            </form>
          )}

          <div
            className={`${
              isAdmin ? 'lg:col-span-2' : 'lg:col-span-3'
            } bg-white border border-black/[0.08] overflow-x-auto`}
          >
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-left">DISTRIBUTOR</th>
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-left">GSTIN & CONTACT</th>
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-right">TOTAL BILLED</th>
                  <th className="label-xs text-[#6b7280] px-4 py-3 text-right">NEED TO PAY</th>
                </tr>
              </thead>
              <tbody>
                {suppliers.map((s) => (
                  <tr key={s.id} className="border-b border-black/[0.05] hover:bg-[#f7fafd]">
                    <td className="px-4 py-3">
                      <div className="font-bold uppercase tracking-tight">{s.name}</div>
                      <div className="text-[#6b7280]">{s.address}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px]">
                      <div>{s.gstin}</div>
                      <div className="text-[#6b7280]">{s.phone}</div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      ₹{s.totalBilled.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-red-700">
                      ₹{s.totalDue.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Edit Global Product Modal (CENTRAL_ADMIN only) */}
      {editingProduct && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <form
            onSubmit={handleSaveEdit}
            className="bg-white border border-black/15 max-w-lg w-full p-6 space-y-4 shadow-lg animate-fadeIn"
          >
            <div className="flex justify-between items-start border-b border-black/[0.08] pb-3">
              <div>
                <div className="label-xs text-[#6b7280] mb-1">
                  GLOBAL SKU • {editingProduct.sku}
                </div>
                <h3 className="text-lg font-normal uppercase tracking-tight">
                  EDIT PRODUCT MASTER & TAX
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingProduct(null)}
                aria-label="Close"
                className="w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <Input
                label="PRODUCT NAME *"
                value={editForm.name}
                onChange={(v) => setEditForm({ ...editForm, name: v })}
                required
              />
              <Input
                label="BRAND *"
                value={editForm.brand}
                onChange={(v) => setEditForm({ ...editForm, brand: v })}
                required
              />
            </div>
            <Input
              label="GENERIC / SALT *"
              value={editForm.genericComposition}
              onChange={(v) => setEditForm({ ...editForm, genericComposition: v })}
              required
            />
            <div className="grid grid-cols-2 gap-2.5">
              <Input
                label="STRENGTH *"
                value={editForm.strength}
                onChange={(v) => setEditForm({ ...editForm, strength: v })}
                required
              />
              <Input
                label="DOSAGE FORM *"
                value={editForm.dosageForm}
                onChange={(v) => setEditForm({ ...editForm, dosageForm: v })}
                required
              />
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              <Input
                label="SCHEDULE"
                value={editForm.scheduleType}
                onChange={(v) => setEditForm({ ...editForm, scheduleType: v })}
              />
              <Input
                label="HSN CODE"
                value={editForm.hsnCode}
                onChange={(v) => setEditForm({ ...editForm, hsnCode: v })}
              />
              <Input
                label="BARCODE"
                value={editForm.barcode}
                onChange={(v) => setEditForm({ ...editForm, barcode: v })}
              />
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              <Input
                label="MRP / PACK *"
                type="number"
                step="0.01"
                value={String(editForm.mrpPerPack)}
                onChange={(v) => setEditForm({ ...editForm, mrpPerPack: Number(v) })}
                required
              />
              <Input
                label="PTR / PACK *"
                type="number"
                step="0.01"
                value={String(editForm.defaultPtrPerPack)}
                onChange={(v) => setEditForm({ ...editForm, defaultPtrPerPack: Number(v) })}
                required
              />
              <Input
                label="GST % *"
                type="number"
                step="0.01"
                value={String(editForm.gstPercent)}
                onChange={(v) => setEditForm({ ...editForm, gstPercent: Number(v) })}
                required
              />
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-black/[0.08]">
              <button
                type="button"
                onClick={() => setEditingProduct(null)}
                className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
              >
                CANCEL
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="px-4 py-2 bg-[#1d80f2] hover:bg-[#0b2447] disabled:opacity-50 text-white label-xs"
              >
                {savingEdit ? 'SAVING...' : 'SAVE MASTER CHANGES'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Catalog CSV Preview & Confirmation Modal */}
      {csvPreviewModal && (() => {
        const createCount = csvPreviewModal.rows.filter(
          (r) => !r.validationError && r.action === 'CREATE'
        ).length;
        const updateCount = csvPreviewModal.rows.filter(
          (r) => !r.validationError && r.action === 'UPDATE'
        ).length;
        const errorCount = csvPreviewModal.rows.filter((r) => r.validationError !== null).length;
        return (
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
            <div className="bg-white border border-black/15 max-w-4xl w-full p-6 space-y-4 shadow-lg max-h-[88vh] flex flex-col animate-fadeIn">
              <div className="flex justify-between items-start border-b border-black/[0.08] pb-3">
                <div>
                  <div className="label-xs text-[#6b7280] mb-1">
                    CSV IMPORT PREVIEW • {csvPreviewModal.fileName}
                  </div>
                  <h3 className="text-lg font-normal uppercase tracking-tight">
                    CONFIRM GLOBAL CATALOG IMPORT ({csvPreviewModal.rows.length} ROW(S))
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setCsvPreviewModal(null)}
                  aria-label="Close"
                  className="w-8 h-8 flex items-center justify-center border border-black/10 text-[#6b7280] hover:text-[#141414]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <span className="px-2.5 py-1 bg-emerald-50 border border-emerald-200 text-emerald-800">
                  NEW CREATE: <b>{createCount}</b>
                </span>
                <span className="px-2.5 py-1 bg-[#eef4fb] border border-[#1d80f2]/40 text-[#0b2447]">
                  EXISTING UPDATE: <b>{updateCount}</b>
                </span>
                {errorCount > 0 && (
                  <span className="px-2.5 py-1 bg-red-50 border border-red-200 text-red-700 font-semibold">
                    INVALID ROWS: {errorCount} (FIX CSV BEFORE IMPORT)
                  </span>
                )}
              </div>

              <div className="overflow-auto border border-black/[0.08] flex-1">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-[#f7fafd] border-b border-black/[0.08]">
                      <th className="label-xs text-[#6b7280] p-2.5 text-left">SKU</th>
                      <th className="label-xs text-[#6b7280] p-2.5 text-left">MEDICINE / BRAND</th>
                      <th className="label-xs text-[#6b7280] p-2.5 text-left">SALT & PACK</th>
                      <th className="label-xs text-[#6b7280] p-2.5 text-right">MRP / PTR</th>
                      <th className="label-xs text-[#6b7280] p-2.5 text-right">GST%</th>
                      <th className="label-xs text-[#6b7280] p-2.5 text-left">ACTION</th>
                    </tr>
                  </thead>
                  <tbody>
                    {csvPreviewModal.rows.map((r, idx) => (
                      <tr
                        key={`${r.sku}-${idx}`}
                        className={`border-b border-black/[0.05] ${
                          r.validationError ? 'bg-red-50/70' : 'hover:bg-[#f7fafd]'
                        }`}
                      >
                        <td className="p-2.5 font-mono font-semibold text-[#0b2447]">
                          {r.sku || '—'}
                        </td>
                        <td className="p-2.5">
                          <div className="font-bold uppercase">{r.name || '—'}</div>
                          <div className="text-[11px] text-[#6b7280]">{r.brand || '—'}</div>
                        </td>
                        <td className="p-2.5">
                          <div className="text-[11px]">
                            {r.genericComposition || '—'}
                            {r.strength ? ` (${r.strength})` : ''} • {r.dosageForm}
                          </div>
                          <div className="font-mono text-[10px] text-[#6b7280]">
                            {r.packLabel} ({r.unitsPerPack} {r.baseUnitName})
                          </div>
                        </td>
                        <td className="p-2.5 text-right font-mono tabular-nums">
                          <div>₹{Number.isFinite(r.mrpPerPack) ? r.mrpPerPack.toFixed(2) : '0.00'}</div>
                          <div className="text-[10px] text-[#6b7280]">
                            PTR ₹{Number.isFinite(r.defaultPtrPerPack) ? r.defaultPtrPerPack.toFixed(2) : '0.00'}
                          </div>
                        </td>
                        <td className="p-2.5 text-right font-mono">{r.gstPercent}%</td>
                        <td className="p-2.5">
                          {r.validationError ? (
                            <span className="label-mono text-[10px] px-2 py-0.5 bg-red-50 text-red-700 border border-red-200">
                              ERR: {r.validationError}
                            </span>
                          ) : r.action === 'CREATE' ? (
                            <span className="label-mono text-[10px] px-2 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-200">
                              NEW
                            </span>
                          ) : (
                            <span className="label-mono text-[10px] px-2 py-0.5 bg-amber-100 text-amber-800 border border-amber-300">
                              UPDATE
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-black/[0.08]">
                <button
                  type="button"
                  onClick={() => setCsvPreviewModal(null)}
                  className="px-4 py-2 border border-black/15 hover:bg-black/5 label-xs"
                >
                  CANCEL
                </button>
                <button
                  type="button"
                  disabled={importingCsv || errorCount > 0 || csvPreviewModal.rows.length === 0}
                  onClick={handleConfirmCsvImport}
                  className="px-5 py-2 bg-[#1d80f2] hover:bg-[#0b2447] disabled:opacity-50 text-white label-xs"
                >
                  {importingCsv
                    ? 'IMPORTING...'
                    : `CONFIRM IMPORT (${csvPreviewModal.rows.length} PRODUCT(S))`}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

function Input({
  label,
  value,
  onChange,
  type = 'text',
  step,
  placeholder,
  required,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  step?: string;
  placeholder?: string;
  required?: boolean;
}) {
  return (
    <div>
      <label className="label-xs text-[#6b7280] block mb-1">{label}</label>
      <input
        type={type}
        step={step}
        required={required}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full px-3 py-2 border border-black/15 bg-[#f7fafd] text-xs outline-none focus:border-[#1d80f2]"
      />
    </div>
  );
}
