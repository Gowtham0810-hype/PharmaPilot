import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession, resolveStoreScope } from '@/lib/auth';
import { isBatchExpired, round2 } from '@/lib/pharmacy-math';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN', 'STORE_MANAGER']);
  if (roleErr) return roleErr;

  const requestedStoreId = req.nextUrl.searchParams.get('storeId');
  const scope = resolveStoreScope(auth.user, requestedStoreId);
  if (scope.error) return scope.error;

  const q = req.nextUrl.searchParams.get('q')?.trim().toLowerCase() || '';
  const todayIst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const dateParam = req.nextUrl.searchParams.get('date') || todayIst;
  const dayStart = new Date(`${dateParam}T00:00:00.000+05:30`);
  const dayEnd = new Date(`${dateParam}T23:59:59.999+05:30`);
  const thirtyDaysAgo = new Date(Date.now() - 30 * 86400000);
  const storeFilter = scope.storeId ? { storeId: scope.storeId } : {};

  const scopedStore = scope.storeId
    ? await prisma.store.findUnique({
        where: { id: scope.storeId },
        select: { type: true, code: true },
      })
    : null;
  const isWarehouse = scopedStore?.type === 'WAREHOUSE';

  const [daySales, sales30d, purchases30d, duePurchases, inventory] = await Promise.all([
    isWarehouse
      ? Promise.resolve([])
      : prisma.sale.findMany({
          where: {
            ...storeFilter,
            createdAt: { gte: dayStart, lte: dayEnd },
          },
          include: {
            store: { select: { code: true, name: true } },
            createdBy: { select: { id: true, name: true } },
            payments: true,
          },
          orderBy: { createdAt: 'desc' },
        }),
    isWarehouse
      ? Promise.resolve([])
      : prisma.sale.findMany({
          where: { ...storeFilter, createdAt: { gte: thirtyDaysAgo } },
          include: {
            store: { select: { code: true, name: true } },
            items: true,
          },
        }),
    prisma.purchase.findMany({
      where: { ...storeFilter, createdAt: { gte: thirtyDaysAgo } },
      include: {
        supplier: { select: { name: true, gstin: true } },
        store: { select: { code: true } },
      },
    }),
    prisma.purchase.findMany({
      where: { ...storeFilter, paymentStatus: { in: ['DUE', 'PARTIAL'] } },
      include: {
        supplier: { select: { id: true, name: true } },
        store: { select: { code: true } },
      },
      orderBy: { dueDate: 'asc' },
    }),
    prisma.storeBatchInventory.findMany({
      where: { ...storeFilter, qtyAvailable: { gt: 0 } },
      include: {
        store: { select: { code: true, name: true } },
        product: true,
        batch: { include: { supplier: { select: { name: true } } } },
      },
    }),
  ]);

  // 1. Day-End Payment & Staff Reconciliation (CASH & UPI only)
  const methodTotals = { CASH: 0, UPI: 0 };
  const staffMap = new Map<
    string,
    { userName: string; storeCode: string; billCount: number; cash: number; upi: number; total: number }
  >();

  for (const s of daySales) {
    const key = `${s.createdByUserId}:${s.store.code}`;
    const staff = staffMap.get(key) ?? {
      userName: s.createdBy.name,
      storeCode: s.store.code,
      billCount: 0,
      cash: 0,
      upi: 0,
      total: 0,
    };
    staff.billCount += 1;
    staff.total = round2(staff.total + Number(s.netPayable));
    for (const p of s.payments) {
      const amt = Number(p.amount);
      if (p.method === 'CASH') {
        methodTotals.CASH = round2(methodTotals.CASH + amt);
        staff.cash = round2(staff.cash + amt);
      } else if (p.method === 'UPI') {
        methodTotals.UPI = round2(methodTotals.UPI + amt);
        staff.upi = round2(staff.upi + amt);
      }
    }
    staffMap.set(key, staff);
  }

  // 2. GST Summary (30d Output GST on Sales vs Input GST on Purchases)
  let outputTaxable = 0;
  let outputGst = 0;
  let salesTotal30d = 0;
  let salesCost30d = 0;
  const gstSlabMap = new Map<number, { gstPercent: number; taxable: number; gstAmount: number; total: number }>();

  for (const s of sales30d) {
    salesTotal30d = round2(salesTotal30d + Number(s.netPayable));
    for (const it of s.items) {
      const tax = Number(it.taxableAmount);
      const gst = Number(it.gstAmount);
      const tot = Number(it.lineTotal);
      const pct = Number(it.gstPercent);
      outputTaxable = round2(outputTaxable + tax);
      outputGst = round2(outputGst + gst);
      salesCost30d = round2(salesCost30d + Number(it.costPerUnitSnapshot) * it.qtyUnits);

      const slab = gstSlabMap.get(pct) ?? { gstPercent: pct, taxable: 0, gstAmount: 0, total: 0 };
      slab.taxable = round2(slab.taxable + tax);
      slab.gstAmount = round2(slab.gstAmount + gst);
      slab.total = round2(slab.total + tot);
      gstSlabMap.set(pct, slab);
    }
  }

  let inputBase = 0;
  let inputGst = 0;
  let purchasesTotal30d = 0;
  for (const p of purchases30d) {
    inputBase = round2(inputBase + Number(p.totalBaseAmount));
    inputGst = round2(inputGst + Number(p.totalGstAmount));
    purchasesTotal30d = round2(purchasesTotal30d + Number(p.netPayable));
  }

  const grossMargin30d = round2(outputTaxable - salesCost30d);
  const marginPercent30d = outputTaxable > 0 ? round2((grossMargin30d / outputTaxable) * 100) : 0;

  // 3. Supplier Payable Aging
  const now = new Date();
  const payableAging = duePurchases.map((p) => {
    const dueAmt = round2(Math.max(0, Number(p.netPayable) - Number(p.paidAmount)));
    const daysOverdue = Math.floor((now.getTime() - p.dueDate.getTime()) / 86400000);
    return {
      purchaseId: p.id,
      grnNumber: p.grnNumber,
      supplierBillNo: p.supplierBillNo,
      supplierName: p.supplier.name,
      storeCode: p.store.code,
      dueDate: p.dueDate.toISOString().slice(0, 10),
      netPayable: Number(p.netPayable),
      paidAmount: Number(p.paidAmount),
      dueAmount: dueAmt,
      daysOverdue,
      paymentStatus: p.paymentStatus,
    };
  }).filter((p) => {
    if (!q) return true;
    return (
      p.grnNumber.toLowerCase().includes(q) ||
      p.supplierBillNo.toLowerCase().includes(q) ||
      p.supplierName.toLowerCase().includes(q)
    );
  });

  // 4. Stock & Expiry Register
  const stockRegister = inventory
    .map((inv) => {
      const expired = isBatchExpired(inv.batch.expiryDate, now);
      const costValue = round2(inv.qtyAvailable * Number(inv.batch.costPerUnit));
      const mrpValue = round2(
        inv.qtyAvailable * (Number(inv.batch.mrpPerPack) / inv.product.unitsPerPack)
      );
      return {
        storeCode: inv.store.code,
        sku: inv.product.sku,
        productName: inv.product.name,
        batchNumber: inv.batch.batchNumber,
        expiryDate: inv.batch.expiryDate.toISOString().slice(0, 10),
        supplierName: inv.batch.supplier.name,
        qtyAvailable: inv.qtyAvailable,
        costValue,
        mrpValue,
        status:
          inv.batch.status === 'RECALLED'
            ? 'RECALLED'
            : inv.isLocalQuarantined
            ? 'LOCAL_QUARANTINE'
            : expired
            ? 'EXPIRED'
            : 'ACTIVE',
      };
    })
    .filter((row) => {
      if (!q) return true;
      return (
        row.productName.toLowerCase().includes(q) ||
        row.sku.toLowerCase().includes(q) ||
        row.batchNumber.toLowerCase().includes(q) ||
        row.supplierName.toLowerCase().includes(q)
      );
    });

  const earliestBill = daySales.length > 0 ? daySales[daySales.length - 1] : null;
  const latestBill = daySales.length > 0 ? daySales[0] : null;

  return NextResponse.json({
    mode: isWarehouse ? 'WAREHOUSE' : 'RETAIL',
    date: dateParam,
    dayEnd: isWarehouse
      ? null
      : {
          billCount: daySales.length,
          firstBillNumber: earliestBill?.billNumber ?? null,
          lastBillNumber: latestBill?.billNumber ?? null,
          firstBillAt: earliestBill ? earliestBill.createdAt.toISOString() : null,
          lastBillAt: latestBill ? latestBill.createdAt.toISOString() : null,
          totalSales: round2(daySales.reduce((s, b) => s + Number(b.netPayable), 0)),
          methodTotals,
          staffBreakdown: Array.from(staffMap.values()),
        },
    gstAndMargin: isWarehouse
      ? {
          purchasesTotal30d,
          inputBase,
          inputGst,
        }
      : {
          salesTotal30d,
          outputTaxable,
          outputGst,
          purchasesTotal30d,
          inputBase,
          inputGst,
          netGstLiability: round2(outputGst - inputGst),
          grossMargin30d,
          marginPercent30d,
          gstSlabs: Array.from(gstSlabMap.values()).sort((a, b) => a.gstPercent - b.gstPercent),
        },
    payableAging,
    stockRegister,
  });
}
