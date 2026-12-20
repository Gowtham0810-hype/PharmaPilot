import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession, resolveStoreScope } from '@/lib/auth';
import { round2 } from '@/lib/pharmacy-math';

export const dynamic = 'force-dynamic';

/**
 * Live Ledger & Payables Reconciliation Self-Check:
 * 1) Verifies SUM(stock_ledger.qty_delta) == store_batch_inventory.qty_available per (store_id, batch_id)
 * 2) Verifies SUM(supplier_payments.amount) == purchases.paid_amount per GRN
 * 3) Summarizes open IN_TRANSIT transfers
 */
export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN', 'STORE_MANAGER']);
  if (roleErr) return roleErr;

  const requestedStoreId = req.nextUrl.searchParams.get('storeId');
  const scope = resolveStoreScope(auth.user, requestedStoreId);
  if (scope.error) return scope.error;

  const [inventoryRows, ledgerSums, inTransitTransfers, purchases, paymentSums] = await Promise.all([
    prisma.storeBatchInventory.findMany({
      where: scope.storeId ? { storeId: scope.storeId } : {},
      include: {
        store: { select: { code: true, name: true } },
        product: { select: { sku: true, name: true } },
        batch: { select: { batchNumber: true } },
      },
    }),
    prisma.stockLedger.groupBy({
      by: ['storeId', 'batchId'],
      where: scope.storeId ? { storeId: scope.storeId } : {},
      _sum: { qtyDelta: true },
    }),
    prisma.stockTransfer.findMany({
      where: {
        status: 'IN_TRANSIT',
        ...(scope.storeId
          ? { OR: [{ fromStoreId: scope.storeId }, { toStoreId: scope.storeId }] }
          : {}),
      },
      include: {
        fromStore: { select: { code: true } },
        toStore: { select: { code: true } },
        items: { include: { product: { select: { name: true } }, batch: { select: { batchNumber: true } } } },
      },
    }),
    prisma.purchase.findMany({
      where: scope.storeId ? { storeId: scope.storeId } : {},
      include: {
        store: { select: { code: true } },
        supplier: { select: { name: true } },
      },
    }),
    prisma.supplierPayment.groupBy({
      by: ['purchaseId'],
      where: scope.storeId ? { storeId: scope.storeId } : {},
      _sum: { amount: true },
    }),
  ]);

  const sumMap = new Map<string, number>();
  for (const g of ledgerSums) {
    sumMap.set(`${g.storeId}:${g.batchId}`, Number(g._sum.qtyDelta ?? 0));
  }

  const discrepancies: Array<{
    inventoryId: string;
    storeCode: string;
    productName: string;
    batchNumber: string;
    onHandQty: number;
    ledgerSumQty: number;
    drift: number;
  }> = [];

  for (const inv of inventoryRows) {
    const ledgerSum = sumMap.get(`${inv.storeId}:${inv.batchId}`) ?? 0;
    if (ledgerSum !== inv.qtyAvailable) {
      discrepancies.push({
        inventoryId: inv.id,
        storeCode: inv.store.code,
        productName: inv.product.name,
        batchNumber: inv.batch.batchNumber,
        onHandQty: inv.qtyAvailable,
        ledgerSumQty: ledgerSum,
        drift: inv.qtyAvailable - ledgerSum,
      });
    }
  }

  const paySumMap = new Map<string, number>();
  for (const ps of paymentSums) {
    paySumMap.set(ps.purchaseId, round2(Number(ps._sum.amount ?? 0)));
  }

  const payableDiscrepancies: Array<{
    purchaseId: string;
    storeCode: string;
    grnNumber: string;
    supplierName: string;
    storedPaidAmount: number;
    derivedPaymentsSum: number;
    drift: number;
  }> = [];

  for (const p of purchases) {
    const storedPaid = round2(Number(p.paidAmount));
    const derivedSum = paySumMap.get(p.id) ?? 0;
    if (Math.abs(storedPaid - derivedSum) > 0.01) {
      payableDiscrepancies.push({
        purchaseId: p.id,
        storeCode: p.store.code,
        grnNumber: p.grnNumber,
        supplierName: p.supplier.name,
        storedPaidAmount: storedPaid,
        derivedPaymentsSum: derivedSum,
        drift: round2(storedPaid - derivedSum),
      });
    }
  }

  return NextResponse.json({
    healthy: discrepancies.length === 0 && payableDiscrepancies.length === 0,
    checkedInventoryBatches: inventoryRows.length,
    discrepancyCount: discrepancies.length,
    discrepancies,
    checkedPurchases: purchases.length,
    payableDiscrepancyCount: payableDiscrepancies.length,
    payableDiscrepancies,
    inTransitCount: inTransitTransfers.length,
    inTransitTransfers: inTransitTransfers.map((t) => {
      const dispatchedUnits = t.items.reduce((s, i) => s + i.qtyDispatchedUnits, 0);
      const receivedUnits = t.items.reduce((s, i) => s + i.qtyReceivedUnits, 0);
      return {
        transferNumber: t.transferNumber,
        fromStoreCode: t.fromStore.code,
        toStoreCode: t.toStore.code,
        dispatchedUnits,
        receivedUnits,
        remainingInTransitUnits: Math.max(0, dispatchedUnits - receivedUnits),
        dispatchedAt: t.dispatchedAt ? t.dispatchedAt.toISOString() : null,
      };
    }),
    checkedAt: new Date().toISOString(),
  });
}
