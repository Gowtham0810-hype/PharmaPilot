import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession } from '@/lib/auth';
import { isBatchExpired } from '@/lib/pharmacy-math';
import { logDbMutation } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

const writeOffSchema = z.object({
  notes: z.string().max(240).optional().nullable(),
});

/**
 * Writes off expired (or recalled) stock from sellable/on-hand shelf count,
 * moving qty_available -> qty_expired_written_off and appending EXPIRY_WRITEOFF to stock_ledger.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN', 'STORE_MANAGER']);
  if (roleErr) return roleErr;

  try {
    const { id: inventoryId } = await params;
    const body = await req.json().catch(() => ({}));
    const parsed = writeOffSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid write-off payload' }, { status: 400 });
    }

    const result = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          store_id: string;
          batch_id: string;
          product_id: string;
          qty_available: number;
          expiry_date: Date;
          status: 'ACTIVE' | 'RECALLED';
          batch_number: string;
        }>
      >`
        SELECT
          sbi.id,
          sbi.store_id,
          sbi.batch_id,
          sbi.product_id,
          sbi.qty_available,
          b.expiry_date,
          b.status,
          b.batch_number
        FROM store_batch_inventory sbi
        JOIN batches b ON b.id = sbi.batch_id
        WHERE sbi.id = ${inventoryId}::uuid
          AND (${auth.user.role === 'CENTRAL_ADMIN'} OR sbi.store_id = ${auth.user.storeId}::uuid)
        FOR UPDATE OF sbi, b
      `;

      if (locked.length === 0) return { kind: 'NOT_FOUND' as const };
      const row = locked[0];

      if (auth.user.role !== 'CENTRAL_ADMIN' && row.store_id !== auth.user.storeId) {
        return { kind: 'NOT_FOUND' as const };
      }

      if (row.qty_available <= 0) {
        throw new Error('No remaining units on shelf to write off');
      }

      const expired = isBatchExpired(new Date(row.expiry_date));
      if (!expired && row.status !== 'RECALLED') {
        throw new Error(
          `Batch ${row.batch_number} is active and not expired; use Stock Adjustment for breakage/shrinkage`
        );
      }

      const qtyToWriteOff = Number(row.qty_available);

      const updated = await tx.storeBatchInventory.update({
        where: { id: row.id },
        data: {
          qtyAvailable: 0,
          qtyExpiredWrittenOff: { increment: qtyToWriteOff },
        },
      });

      await tx.stockLedger.create({
        data: {
          storeId: row.store_id,
          productId: row.product_id,
          batchId: row.batch_id,
          movementType: 'EXPIRY_WRITEOFF',
          qtyDelta: -qtyToWriteOff,
          balanceAfter: 0,
          referenceType: 'EXPIRY_WRITEOFF',
          referenceId: row.id,
          notes:
            parsed.data.notes?.trim() ||
            `Written off ${qtyToWriteOff} expired/recalled unit(s) from batch ${row.batch_number}`,
          createdByUserId: auth.user.userId,
        },
      });

      return { kind: 'OK' as const, inventory: updated, writtenOffUnits: qtyToWriteOff };
    });

    if (result.kind === 'NOT_FOUND') {
      return NextResponse.json({ error: 'Inventory batch record not found' }, { status: 404 });
    }

    logDbMutation({
      action: 'EXPIRY_WRITEOFF',
      actor: auth.user.email,
      role: auth.user.role,
      store: auth.user.storeCode ?? result.inventory.storeId,
      table: 'store_batch_inventory',
      recordId: result.inventory.id,
      details: { writtenOff: result.writtenOffUnits, ledger: 'EXPIRY_WRITEOFF' },
    });

    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Write-off failed';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
