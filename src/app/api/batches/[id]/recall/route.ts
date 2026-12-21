import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession } from '@/lib/auth';
import { logDbMutation } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

const recallSchema = z.object({
  reason: z.string().min(3).trim(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  // Global batch recall impacts all stores — restricted strictly to CENTRAL_ADMIN
  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN']);
  if (roleErr) return roleErr;

  try {
    const body = await req.json();
    const parsed = recallSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Please provide a recall reason (min 3 chars)' }, { status: 400 });
    }

    const { id: batchId } = await params;

    const result = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM batches WHERE id = ${batchId}::uuid FOR UPDATE
      `;
      if (locked.length === 0) {
        return null;
      }

      // Also lock inventory rows for this batch to serialize against concurrent POS sales / dispatches
      await tx.$queryRaw`
        SELECT id FROM store_batch_inventory WHERE batch_id = ${batchId}::uuid ORDER BY id ASC FOR UPDATE
      `;

      const recalled = await tx.batch.update({
        where: { id: batchId },
        data: {
          status: 'RECALLED',
          recallReason: parsed.data.reason,
          recalledAt: new Date(),
          recalledByUserId: auth.user.userId,
        },
        include: {
          product: true,
          supplier: true,
          storeInventory: {
            where: { qtyAvailable: { gt: 0 } },
            include: { store: { select: { id: true, code: true, name: true } } },
          },
          transferItems: {
            where: { transfer: { status: 'IN_TRANSIT' } },
            include: {
              transfer: {
                include: {
                  fromStore: { select: { code: true, name: true } },
                  toStore: { select: { code: true, name: true } },
                },
              },
            },
          },
          saleItems: {
            include: {
              sale: {
                include: {
                  store: { select: { id: true, code: true, name: true } },
                  customer: { select: { id: true, name: true, mobile: true } },
                },
              },
            },
          },
        },
      });

      return recalled;
    });

    if (!result) {
      return NextResponse.json({ error: 'Batch not found' }, { status: 404 });
    }

    logDbMutation({
      action: 'BATCH_RECALLED',
      actor: auth.user.email,
      role: auth.user.role,
      store: 'ALL',
      table: 'batches',
      recordId: result.id,
      details: {
        batchNo: result.batchNumber,
        storesAffected: result.storeInventory.length,
        inTransitAffected: result.transferItems.length,
        salesAffected: result.saleItems.length,
      },
    });

    return NextResponse.json({
      recalledBatch: result,
      quarantinedStores: result.storeInventory.map((inv) => ({
        storeId: inv.store.id,
        storeCode: inv.store.code,
        storeName: inv.store.name,
        quarantinedUnits: inv.qtyAvailable,
      })),
      inTransitShipments: result.transferItems.map((ti) => ({
        transferNumber: ti.transfer.transferNumber,
        fromStoreCode: ti.transfer.fromStore.code,
        toStoreCode: ti.transfer.toStore.code,
        qtyInTransitUnits: ti.qtyDispatchedUnits,
      })),
      affectedSales: result.saleItems.map((si) => ({
        saleId: si.sale.id,
        billNumber: si.sale.billNumber,
        storeCode: si.sale.store.code,
        storeName: si.sale.store.name,
        customerName: si.sale.customer?.name ?? 'Walk-in Customer',
        customerMobile: si.sale.customer?.mobile ?? 'N/A',
        qtySoldUnits: si.qtyUnits,
        soldAt: si.sale.createdAt,
      })),
    });
  } catch (err) {
    console.error('Batch recall error:', err);
    return NextResponse.json({ error: 'Failed to recall batch' }, { status: 500 });
  }
}
