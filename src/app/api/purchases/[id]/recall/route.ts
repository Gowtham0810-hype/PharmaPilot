import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession } from '@/lib/auth';
import { logDbMutation } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

const recallDeliverySchema = z.object({
  reason: z.string().min(3).trim(),
});

/**
 * Delivery-level recall: recalls ALL batches originated from a specific supplier GRN/Purchase.
 * Directly satisfies PDF #6: "pull a specific delivery off the shelf if a supplier recalls it."
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN']);
  if (roleErr) return roleErr;

  try {
    const body = await req.json();
    const parsed = recallDeliverySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Please provide a recall reason (min 3 chars)' }, { status: 400 });
    }

    const { id: purchaseId } = await params;

    const result = await prisma.$transaction(async (tx) => {
      const purchase = await tx.purchase.findUnique({
        where: { id: purchaseId },
        include: {
          supplier: { select: { name: true } },
          originatedBatches: { select: { id: true, batchNumber: true, status: true } },
        },
      });
      if (!purchase) return { kind: 'NOT_FOUND' as const };

      const batchIds = purchase.originatedBatches.map((b) => b.id);
      const activeBatchIds = purchase.originatedBatches
        .filter((b) => b.status !== 'RECALLED')
        .map((b) => b.id);

      if (activeBatchIds.length === 0) {
        return { kind: 'ALREADY_RECALLED' as const, grnNumber: purchase.grnNumber };
      }

      if (batchIds.length > 0) {
        const sortedIds = [...batchIds].sort();
        for (const bid of sortedIds) {
          await tx.$queryRaw`SELECT id FROM batches WHERE id = ${bid}::uuid FOR UPDATE`;
          await tx.$queryRaw`
            SELECT id FROM store_batch_inventory WHERE batch_id = ${bid}::uuid ORDER BY id ASC FOR UPDATE
          `;
        }

        await tx.batch.updateMany({
          where: { id: { in: activeBatchIds } },
          data: {
            status: 'RECALLED',
            recallReason: `Delivery Recall (${purchase.grnNumber} / Bill ${purchase.supplierBillNo}): ${parsed.data.reason}`,
            recalledAt: new Date(),
            recalledByUserId: auth.user.userId,
          },
        });
      }

      const [holdings, inTransit, sales] = await Promise.all([
        tx.storeBatchInventory.findMany({
          where: { batchId: { in: batchIds }, qtyAvailable: { gt: 0 } },
          include: {
            store: { select: { code: true, name: true } },
            batch: { select: { batchNumber: true } },
          },
        }),
        tx.stockTransferItem.findMany({
          where: { batchId: { in: batchIds }, transfer: { status: 'IN_TRANSIT' } },
          include: {
            transfer: {
              include: {
                fromStore: { select: { code: true } },
                toStore: { select: { code: true } },
              },
            },
            batch: { select: { batchNumber: true } },
          },
        }),
        tx.saleItem.findMany({
          where: { batchId: { in: batchIds } },
          include: {
            sale: {
              include: {
                store: { select: { code: true } },
                customer: { select: { name: true, mobile: true } },
              },
            },
            batch: { select: { batchNumber: true } },
          },
        }),
      ]);

      return {
        kind: 'OK' as const,
        grnNumber: purchase.grnNumber,
        supplierBillNo: purchase.supplierBillNo,
        supplierName: purchase.supplier.name,
        recalledBatchCount: activeBatchIds.length,
        quarantinedStores: holdings,
        inTransitShipments: inTransit,
        affectedSales: sales,
      };
    });

    if (result.kind === 'NOT_FOUND') {
      return NextResponse.json({ error: 'Purchase delivery (GRN) not found' }, { status: 404 });
    }
    if (result.kind === 'ALREADY_RECALLED') {
      return NextResponse.json(
        { error: `All batches in ${result.grnNumber} are already RECALLED (release per batch in Inventory -> Trace if needed)` },
        { status: 400 }
      );
    }

    logDbMutation({
      action: 'GRN_RECALLED',
      actor: auth.user.email,
      role: auth.user.role,
      store: 'ALL',
      table: 'batches',
      recordId: purchaseId,
      details: {
        grnNo: result.grnNumber,
        batchesRecalled: result.recalledBatchCount,
        affectedSales: result.affectedSales.length,
      },
    });

    return NextResponse.json(result);
  } catch (err) {
    console.error('Delivery recall error:', err);
    return NextResponse.json({ error: 'Failed to recall delivery' }, { status: 500 });
  }
}
