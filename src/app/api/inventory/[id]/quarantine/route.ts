import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession } from '@/lib/auth';
import { logDbMutation } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

const localQuarantineSchema = z.object({
  quarantined: z.boolean(),
  note: z.string().max(240).optional().nullable(),
});

/**
 * Store-scoped local quarantine: holds or releases the entire batch at a single store,
 * records who placed/released it and when, and appends an audit entry to stock_ledger.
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
    const body = await req.json();
    const parsed = localQuarantineSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid quarantine request' }, { status: 400 });
    }

    const updated = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          store_id: string;
          batch_id: string;
          product_id: string;
          qty_available: number;
          batch_number: string;
        }>
      >`
        SELECT sbi.id, sbi.store_id, sbi.batch_id, sbi.product_id, sbi.qty_available, b.batch_number
        FROM store_batch_inventory sbi
        JOIN batches b ON b.id = sbi.batch_id
        WHERE sbi.id = ${inventoryId}::uuid
          AND (${auth.user.role === 'CENTRAL_ADMIN'} OR sbi.store_id = ${auth.user.storeId}::uuid)
        FOR UPDATE OF sbi
      `;
      if (locked.length === 0) return null;

      const row = locked[0];
      if (auth.user.role !== 'CENTRAL_ADMIN' && row.store_id !== auth.user.storeId) {
        return 'NOT_FOUND' as const;
      }

      const now = new Date();
      const holdNote = parsed.data.quarantined
        ? parsed.data.note?.trim() || `Quarantined locally by ${auth.user.name}`
        : null;

      const saved = await tx.storeBatchInventory.update({
        where: { id: inventoryId },
        data: {
          isLocalQuarantined: parsed.data.quarantined,
          localQuarantineNote: holdNote,
          localQuarantinedAt: parsed.data.quarantined ? now : null,
          localQuarantinedByUserId: parsed.data.quarantined ? auth.user.userId : null,
        },
        include: {
          localQuarantinedBy: { select: { id: true, name: true } },
        },
      });

      await tx.stockLedger.create({
        data: {
          storeId: row.store_id,
          productId: row.product_id,
          batchId: row.batch_id,
          movementType: 'AUDIT_ADJUSTMENT',
          qtyDelta: 0,
          balanceAfter: row.qty_available,
          referenceType: 'LOCAL_QUARANTINE',
          referenceId: row.id,
          notes: parsed.data.quarantined
            ? `LOCAL HOLD APPLIED (${row.qty_available} U held): ${holdNote}`
            : `LOCAL HOLD RELEASED (${row.qty_available} U returned to sellable)`,
          createdByUserId: auth.user.userId,
        },
      });

      return saved;
    });

    if (!updated || updated === 'NOT_FOUND') {
      return NextResponse.json({ error: 'Inventory batch record not found' }, { status: 404 });
    }

    logDbMutation({
      action: parsed.data.quarantined ? 'LOCAL_HOLD_APPLIED' : 'LOCAL_HOLD_RELEASED',
      actor: auth.user.email,
      role: auth.user.role,
      store: auth.user.storeCode ?? updated.storeId,
      table: 'store_batch_inventory',
      recordId: updated.id,
      details: {
        qtyHeld: updated.qtyAvailable,
        quarantined: updated.isLocalQuarantined,
        ledger: 'AUDIT_ADJUSTMENT',
      },
    });

    return NextResponse.json({ inventory: updated });
  } catch (err) {
    console.error('Local quarantine error:', err);
    return NextResponse.json({ error: 'Failed to update local quarantine state' }, { status: 500 });
  }
}
