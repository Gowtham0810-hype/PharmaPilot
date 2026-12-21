import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

// Load .env if DATABASE_URL isn't already set in process.env
if (!process.env.DATABASE_URL) {
  const envPath = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*DATABASE_URL\s*=\s*"?([^"\r\n]+)"?/);
      if (m) {
        process.env.DATABASE_URL = m[1];
        break;
      }
    }
  }
}

// Strict safety guard: refuse to run unless DATABASE_URL targets localhost / 127.0.0.1
function assertLocalhostDatabaseUrl(rawUrl) {
  if (!rawUrl) {
    throw new Error('REFUSED: DATABASE_URL is not set.');
  }
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  if (host !== 'localhost' && host !== '127.0.0.1') {
    throw new Error(
      `REFUSED: verify-access-and-integrity.mjs only runs against localhost/127.0.0.1 (got host "${host}").`
    );
  }
}

assertLocalhostDatabaseUrl(process.env.DATABASE_URL);

const BASE = process.argv[2] ?? 'http://127.0.0.1:3001';
const prisma = new PrismaClient();

let passed = 0;
let failed = 0;

async function check(section, label, fn) {
  try {
    const detail = await fn();
    passed++;
    console.log(`[PASS] [${section}] ${label}${detail ? ` :: ${detail}` : ''}`);
  } catch (err) {
    failed++;
    console.error(
      `[FAIL] [${section}] ${label} :: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

async function login(email, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const cookie = res.headers.get('set-cookie')?.split(';')[0];
  if (!res.ok || !cookie) {
    throw new Error(`Login failed for ${email} (${res.status})`);
  }
  return cookie;
}

async function api(cookie, method, route, body) {
  const res = await fetch(`${BASE}${route}`, {
    method,
    headers: {
      cookie,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

async function main() {
  const createdProductIds = [];
  const createdShortbookIds = [];
  const createdPurchaseIds = [];
  const createdPoIds = [];

  try {
    const [admin, mgrA, mgrB, cashA, wh] = await Promise.all([
      login('admin@pharmapilot.in', 'demo1234'),
      login('manager.a@pharmapilot.in', 'demo1234'),
      login('manager.b@pharmapilot.in', 'demo1234'),
      login('cashier.a@pharmapilot.in', 'demo1234'),
      login('warehouse@pharmapilot.in', 'demo1234'),
    ]);

    const stores = await prisma.store.findMany();
    const strA = stores.find((s) => s.code === 'STR-A');
    const strB = stores.find((s) => s.code === 'STR-B');
    const supplier = await prisma.supplier.findFirst();
    const dolo = await prisma.product.findUniqueOrThrow({ where: { sku: 'MED-DOLO650' } });
    const pan = await prisma.product.findUniqueOrThrow({ where: { sku: 'MED-PAN40' } });

    // =========================================================================
    // LAYER 2: RBAC, STORE ISOLATION & FIELD STRIPPING
    // =========================================================================
    for (const p of [
      '/api/purchases',
      '/api/purchase-orders',
      '/api/suppliers',
      '/api/transfers',
      '/api/reports',
      '/api/reconciliation/ledger',
      '/api/store-settings',
    ]) {
      await check('RBAC', `Cashier 403 on ${p}`, async () => {
        const r = await api(cashA, 'GET', p);
        assert.equal(r.status, 403);
        return '403';
      });
    }

    for (const p of ['/api/customers', '/api/shortbook', '/api/doctors', '/api/sales']) {
      await check('WH-BLOCK', `Warehouse 403 on ${p}`, async () => {
        const r = await api(wh, 'GET', p);
        assert.equal(r.status, 403);
        return '403';
      });
    }

    await check('CATALOG-RBAC', 'Store Manager 403 on product create, import, edit & supplier create', async () => {
      const r1 = await api(mgrA, 'POST', '/api/products', { sku: 'NOPE' });
      const r2 = await api(mgrA, 'POST', '/api/products/import', { products: [] });
      const r3 = await api(mgrA, 'PATCH', `/api/products/${dolo.id}`, { mrpPerPack: 99 });
      const r4 = await api(mgrA, 'POST', '/api/suppliers', {});
      assert.equal(r1.status, 403);
      assert.equal(r2.status, 403);
      assert.equal(r3.status, 403);
      assert.equal(r4.status, 403);
      return '403 / 403 / 403 / 403';
    });

    await check('CROSS-STORE', 'Store A Manager blocked (403/404) on Store B sale, GRN, and recall', async () => {
      const saleB = await prisma.sale.findFirst({ where: { storeId: strB.id } });
      const grnB = await prisma.purchase.findFirst({ where: { storeId: strB.id } });
      if (saleB) {
        const r = await api(mgrA, 'GET', `/api/sales/${saleB.id}`);
        assert([403, 404].includes(r.status));
      }
      if (grnB) {
        const r = await api(mgrA, 'GET', `/api/purchases/${grnB.id}`);
        assert([403, 404].includes(r.status));
        const rec = await api(mgrA, 'POST', `/api/purchases/${grnB.id}/recall`, { reason: 'nope' });
        assert.equal(rec.status, 403);
      }
      return 'Store isolation & recall guards enforced';
    });

    await check('JSON-LEAKS', 'Cashier & Manager JSON responses omit sensitive cost/batch/finance fields', async () => {
      const [cProd, cInv, cDash, cSales, mCross] = await Promise.all([
        api(cashA, 'GET', '/api/products'),
        api(cashA, 'GET', `/api/inventory?storeId=${strA.id}`),
        api(cashA, 'GET', `/api/dashboard?storeId=${strA.id}`),
        api(cashA, 'GET', `/api/sales?storeId=${strA.id}`),
        api(mgrB, 'GET', '/api/inventory?crossStore=true'),
      ]);
      assert(!JSON.stringify(cProd.json).includes('defaultPtrPerPack'));
      assert(!JSON.stringify(cInv.json).includes('ptrPerPack'));
      assert(!JSON.stringify(cInv.json).includes('costPerUnit'));
      assert(!JSON.stringify(cDash.json).includes('needToPay'));
      assert(!JSON.stringify(cDash.json).includes('activeStockCostValue'));
      assert(!JSON.stringify(cSales.json).includes('costPerUnitSnapshot'));
      assert.equal(mCross.json.mode, 'MANAGER_AVAILABILITY');
      assert(!JSON.stringify(mCross.json).includes('batchNumber'));
      return 'Zero leaks across 5 endpoints';
    });

    // =========================================================================
    // NEW GLOBAL CATALOG & DB HARDENING CHECKS (1-5)
    // =========================================================================
    const fakePid = '00000000-0000-4000-8000-000000000999';

    await check('RULE-2-FK', 'Made-up productId returns 400/404 (never 500) on transfer, settings, shortbook, GRN, sale', async () => {
      const trf = await api(mgrA, 'POST', '/api/transfers', {
        fromStoreId: strB.id,
        toStoreId: strA.id,
        items: [{ productId: fakePid, qtyRequestedUnits: 5 }],
      });
      const set = await api(mgrA, 'PATCH', '/api/store-settings', {
        storeId: strA.id,
        productId: fakePid,
        minQtyUnits: 10,
        maxQtyUnits: 50,
      });
      const sb = await api(cashA, 'POST', '/api/shortbook', {
        productId: fakePid,
        requestedItemName: 'Missing Prod',
        qtyRequested: 2,
      });
      const grn = await api(mgrA, 'POST', '/api/purchases', {
        storeId: strA.id,
        supplierId: supplier.id,
        supplierBillNo: `FAKE-PID-${Date.now()}`,
        billDate: '2026-12-21',
        dueDate: '2027-01-21',
        items: [{ productId: fakePid, batchNumber: 'B1', expiryDate: '2027-08-31', qtyPacks: 1, ptrPerPack: 10, mrpPerPack: 15, gstPercent: 5 }],
      });
      const sale = await api(cashA, 'POST', '/api/sales', {
        storeId: strA.id,
        items: [{ productId: fakePid, qtyUnits: 1, discountPercent: 0 }],
        payments: [{ method: 'CASH', amount: 10 }],
      });
      assert.equal(trf.status, 400);
      assert.equal(set.status, 404);
      assert.equal(sb.status, 404);
      assert.equal(grn.status, 400);
      assert.equal(sale.status, 400);
      return 'trf=400, set=404, sb=404, grn=400, sale=400';
    });

    await check('RULE-5-BARCODE', 'Duplicate non-empty barcode rejected (409) on POST & PATCH /api/products', async () => {
      assert(dolo.barcode, 'Seeded MED-DOLO650 must have barcode');
      const dupCreate = await api(admin, 'POST', '/api/products', {
        sku: `DUP-BC-${Date.now().toString().slice(-4)}`,
        name: 'Dup Barcode Med',
        brand: 'TestLab',
        genericComposition: 'Testsalt',
        strength: '10mg',
        dosageForm: 'Tablet',
        category: 'General',
        scheduleType: 'OTC',
        hsnCode: '3004',
        packLabel: '10 Tablets / Strip',
        unitsPerPack: 10,
        baseUnitName: 'Tablet',
        mrpPerPack: 50,
        defaultPtrPerPack: 35,
        gstPercent: 5,
        barcode: `  ${dolo.barcode}  `,
      });
      assert.equal(dupCreate.status, 409, JSON.stringify(dupCreate.json));

      const dupPatch = await api(admin, 'PATCH', `/api/products/${pan.id}`, {
        barcode: dolo.barcode,
      });
      assert.equal(dupPatch.status, 409, JSON.stringify(dupPatch.json));
      return `POST=${dupCreate.status}, PATCH=${dupPatch.status}`;
    });

    await check('RULE-1-PATCH', 'PATCH /api/products/[id] locks unitsPerPack/packLabel/baseUnitName when product has history (409), allows when brand-new', async () => {
      const lockUnits = await api(admin, 'PATCH', `/api/products/${dolo.id}`, { unitsPerPack: 10 });
      const lockLabel = await api(admin, 'PATCH', `/api/products/${dolo.id}`, { packLabel: '10 Tablets / Strip' });
      const lockUnitName = await api(admin, 'PATCH', `/api/products/${dolo.id}`, { baseUnitName: 'Capsule' });
      assert.equal(lockUnits.status, 409);
      assert.equal(lockLabel.status, 409);
      assert.equal(lockUnitName.status, 409);

      // Brand-new product with no history CAN update pack fields
      const freshSku = `FRESH-${Date.now().toString().slice(-5)}`;
      const freshRes = await api(admin, 'POST', '/api/products', {
        sku: freshSku,
        name: 'BrandNewEditable 50',
        brand: 'FreshLab',
        genericComposition: 'Freshalt',
        strength: '50mg',
        dosageForm: 'Tablet',
        category: 'General',
        scheduleType: 'OTC',
        hsnCode: '3004',
        packLabel: '10 Tablets / Strip',
        unitsPerPack: 10,
        baseUnitName: 'Tablet',
        mrpPerPack: 40,
        defaultPtrPerPack: 28,
        gstPercent: 5,
        barcode: `BC-FRESH-${Date.now().toString().slice(-5)}`,
      });
      assert.equal(freshRes.status, 201);
      createdProductIds.push(freshRes.json.product.id);

      const editFresh = await api(admin, 'PATCH', `/api/products/${freshRes.json.product.id}`, {
        unitsPerPack: 15,
        packLabel: '15 Tablets / Strip',
      });
      assert.equal(editFresh.status, 200);
      assert.equal(editFresh.json.product.unitsPerPack, 15);
      return 'Existing history locked (409), brand-new product editable (200)';
    });

    await check('RULE-1-5-IMPORT', 'CSV import rejects changed unitsPerPack on history product & duplicate barcode while still importing valid row', async () => {
      const validSku = `IMP-OK-${Date.now().toString().slice(-5)}`;
      const dupCsvSku = `IMP-DUPBC-${Date.now().toString().slice(-5)}`;
      const validBarcode = `BC-OK-${Date.now().toString().slice(-6)}`;

      const impRes = await api(admin, 'POST', '/api/products/import', {
        products: [
          {
            // Row 1: MED-DOLO650 has history -> changing unitsPerPack must be rejected!
            sku: 'MED-DOLO650',
            name: dolo.name,
            brand: dolo.brand,
            genericComposition: dolo.genericComposition,
            strength: dolo.strength,
            dosageForm: dolo.dosageForm,
            category: dolo.category,
            scheduleType: dolo.scheduleType,
            hsnCode: dolo.hsnCode,
            packLabel: dolo.packLabel,
            unitsPerPack: 10, // changed from 15!
            baseUnitName: dolo.baseUnitName,
            mrpPerPack: Number(dolo.mrpPerPack),
            defaultPtrPerPack: Number(dolo.defaultPtrPerPack),
            gstPercent: Number(dolo.gstPercent),
            barcode: dolo.barcode,
          },
          {
            // Row 2: Valid brand-new SKU
            sku: validSku,
            name: 'ValidImportedMed 25',
            brand: 'ImpPharma',
            genericComposition: 'Impmole',
            strength: '25mg',
            dosageForm: 'Tablet',
            category: 'General',
            scheduleType: 'OTC',
            hsnCode: '3004',
            packLabel: '10 Tablets / Strip',
            unitsPerPack: 10,
            baseUnitName: 'Tablet',
            mrpPerPack: 60,
            defaultPtrPerPack: 42,
            gstPercent: 5,
            barcode: validBarcode,
          },
          {
            // Row 3: Duplicate barcode matching Row 2 in the same CSV
            sku: dupCsvSku,
            name: 'DupCsvBarcodeMed 25',
            brand: 'ImpPharma',
            genericComposition: 'Othermole',
            strength: '25mg',
            dosageForm: 'Tablet',
            category: 'General',
            scheduleType: 'OTC',
            hsnCode: '3004',
            packLabel: '10 Tablets / Strip',
            unitsPerPack: 10,
            baseUnitName: 'Tablet',
            mrpPerPack: 60,
            defaultPtrPerPack: 42,
            gstPercent: 5,
            barcode: validBarcode,
          },
        ],
      });

      assert.equal(impRes.status, 201, JSON.stringify(impRes.json));
      assert.equal(impRes.json.createdCount, 1);
      assert.equal(impRes.json.updatedCount, 0);
      assert.equal(impRes.json.rejectedCount, 2);
      assert.equal(impRes.json.rejectedRows[0].sku, 'MED-DOLO650');
      assert.equal(impRes.json.rejectedRows[1].sku, dupCsvSku);

      const createdProd = await prisma.product.findUnique({ where: { sku: validSku } });
      assert(createdProd, 'Valid row must still be created');
      createdProductIds.push(createdProd.id);

      const doloAfter = await prisma.product.findUnique({ where: { sku: 'MED-DOLO650' } });
      assert.equal(doloAfter.unitsPerPack, 15, 'MED-DOLO650 unitsPerPack must remain 15');
      return `created=1, rejected=2 (MED-DOLO650 locked + ${dupCsvSku} dup barcode)`;
    });

    await check('RULE-3-4-GRN', 'GRN past-expiry rollback, PO line product mismatch & duplicate bill 409', async () => {
      const grnExp = await api(mgrA, 'POST', '/api/purchases', {
        storeId: strA.id,
        supplierId: supplier.id,
        supplierBillNo: `EXP-ROLL-${Date.now()}`,
        billDate: '2026-12-21',
        dueDate: '2027-01-21',
        items: [
          { productId: dolo.id, batchNumber: 'GOOD-ROLL-1', expiryDate: '2027-10-31', qtyPacks: 1, ptrPerPack: 23.5, mrpPerPack: 33, gstPercent: 5 },
          { productId: pan.id, batchNumber: 'BAD-EXP-1', expiryDate: '2024-01-01', qtyPacks: 1, ptrPerPack: 108, mrpPerPack: 155, gstPercent: 5 },
        ],
      });
      assert.equal(grnExp.status, 400);
      const rolledBack = await prisma.batch.findFirst({ where: { batchNumber: 'GOOD-ROLL-1' } });
      assert.equal(rolledBack, null, 'Transaction must roll back all lines');

      const poRes = await api(mgrA, 'POST', '/api/purchase-orders', {
        storeId: strA.id,
        supplierId: supplier.id,
        items: [{ productId: pan.id, orderedPacks: 1, expectedPtrPerPack: 108 }],
      });
      assert.equal(poRes.status, 201);
      createdPoIds.push(poRes.json.purchaseOrder.id);

      const poMismatch = await api(mgrA, 'POST', '/api/purchases', {
        storeId: strA.id,
        supplierId: supplier.id,
        poId: poRes.json.purchaseOrder.id,
        supplierBillNo: `PO-MIS-${Date.now()}`,
        billDate: '2026-12-21',
        dueDate: '2027-01-21',
        items: [{
          poItemId: poRes.json.purchaseOrder.items[0].id,
          productId: dolo.id,
          batchNumber: 'MIS-1',
          expiryDate: '2027-10-31',
          qtyPacks: 1,
          ptrPerPack: 23.5,
          mrpPerPack: 33,
          gstPercent: 5,
        }],
      });
      assert.equal(poMismatch.status, 400);

      // Duplicate supplier bill no returns 409
      const billNo = `DUP-GRN-${Date.now()}`;
      const g1 = await api(mgrA, 'POST', '/api/purchases', {
        storeId: strA.id,
        supplierId: supplier.id,
        supplierBillNo: billNo,
        idempotencyKey: `k1-${Date.now()}`,
        billDate: '2026-12-21',
        dueDate: '2027-01-21',
        items: [{ productId: dolo.id, batchNumber: `TMP-G1-${Date.now().toString().slice(-4)}`, expiryDate: '2027-10-31', qtyPacks: 1, ptrPerPack: 23.5, mrpPerPack: 33, gstPercent: 5 }],
      });
      assert.equal(g1.status, 201);
      createdPurchaseIds.push(g1.json.purchase.id);

      const g2 = await api(mgrA, 'POST', '/api/purchases', {
        storeId: strA.id,
        supplierId: supplier.id,
        supplierBillNo: billNo,
        idempotencyKey: `k2-${Date.now()}`,
        billDate: '2026-12-21',
        dueDate: '2027-01-21',
        items: [{ productId: dolo.id, batchNumber: `TMP-G2-${Date.now().toString().slice(-4)}`, expiryDate: '2027-10-31', qtyPacks: 1, ptrPerPack: 23.5, mrpPerPack: 33, gstPercent: 5 }],
      });
      assert.equal(g2.status, 409);
      return 'rollback=null, poMismatch=400, dupBill=409';
    });

    await check('SHORTBOOK-NULL', 'Free-text shortbook (no customer) works and dashboards/reports stay healthy', async () => {
      const sb = await api(cashA, 'POST', '/api/shortbook', {
        requestedItemName: `AutoTestFreeMed-${Date.now().toString().slice(-4)}`,
        qtyRequested: 2,
      });
      assert.equal(sb.status, 201);
      assert.equal(sb.json.entry.productId, null);
      createdShortbookIds.push(sb.json.entry.id);

      const [list, dAdmin, dCash, rep] = await Promise.all([
        api(cashA, 'GET', `/api/shortbook?storeId=${strA.id}`),
        api(admin, 'GET', '/api/dashboard?storeId=ALL'),
        api(cashA, 'GET', `/api/dashboard?storeId=${strA.id}`),
        api(mgrA, 'GET', `/api/reports?storeId=${strA.id}`),
      ]);
      assert.equal(list.status, 200);
      assert.equal(dAdmin.status, 200);
      assert.equal(dCash.status, 200);
      assert.equal(rep.status, 200);
      return '201 free-text + 200 list/dashboards/reports';
    });

    await check('RECON', 'Ledger & Payables reconciliation healthy=true', async () => {
      const rec = await api(admin, 'GET', '/api/reconciliation/ledger');
      assert.equal(rec.status, 200);
      assert.equal(rec.json.healthy, true);
      assert.equal(rec.json.discrepancyCount, 0);
      assert.equal(rec.json.payableDiscrepancyCount, 0);
      return `batches=${rec.json.checkedInventoryBatches}, purchases=${rec.json.checkedPurchases}, healthy=true`;
    });

    console.log(`\n=== ACCESS & INTEGRITY SUMMARY: ${passed} PASSED, ${failed} FAILED ===`);
  } finally {
    // Clean up all records created during this verification run
    if (createdShortbookIds.length > 0) {
      await prisma.shortbookEntry.deleteMany({ where: { id: { in: createdShortbookIds } } });
    }
    if (createdPurchaseIds.length > 0) {
      const batches = await prisma.batch.findMany({
        where: { originPurchaseId: { in: createdPurchaseIds } },
        select: { id: true },
      });
      const bIds = batches.map((b) => b.id);
      if (bIds.length > 0) {
        await prisma.stockLedger.deleteMany({ where: { batchId: { in: bIds } } });
        await prisma.storeBatchInventory.deleteMany({ where: { batchId: { in: bIds } } });
        await prisma.purchaseItem.deleteMany({ where: { purchaseId: { in: createdPurchaseIds } } });
        await prisma.batch.deleteMany({ where: { id: { in: bIds } } });
      }
      await prisma.purchase.deleteMany({ where: { id: { in: createdPurchaseIds } } });
    }
    if (createdPoIds.length > 0) {
      await prisma.purchaseOrder.deleteMany({ where: { id: { in: createdPoIds } } });
    }
    if (createdProductIds.length > 0) {
      await prisma.storeProductSetting.deleteMany({
        where: { productId: { in: createdProductIds } },
      });
      await prisma.product.deleteMany({ where: { id: { in: createdProductIds } } });
    }
    await prisma.$disconnect();
  }

  if (failed > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
