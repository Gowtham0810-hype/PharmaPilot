import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession } from '@/lib/auth';
import { logDbMutation } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

const adjustSchema = z.object({
  qtyDelta: z.coerce.number().int().refine((v) => v !== 0, 'Adjustment delta cannot be 0'),
  reason: z.string().min(3, 'Please provide a reason for the stock adjustment').max(240).trim(),
});

/**
 * Controlled physical count / breakage stock adjustment writing AUDIT_ADJUSTMENT
 * to stock_ledger inside an ACID FOR UPDATE transaction.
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
    const parsed = adjustSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid adjustment input' },
        { status: 400 }
      );
    }

    const result = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          store_id: string;
          batch_id: string;
          product_id: string;
          qty_available: number;
          is_local_quarantined: boolean;
          batch_number: string;
        }>
      >`
        SELECT
          sbi.id,
          sbi.store_id,
          sbi.batch_id,
          sbi.product_id,
          sbi.qty_available,
          sbi.is_local_quarantined,
          b.batch_number
        FROM store_batch_inventory sbi
        JOIN batches b ON b.id = sbi.batch_id
        WHERE sbi.id = ${inventoryId}::uuid
          AND (${auth.user.role === 'CENTRAL_ADMIN'} OR sbi.store_id = ${auth.user.storeId}::uuid)
        FOR UPDATE OF sbi
      `;

      if (locked.length === 0) return { kind: 'NOT_FOUND' as const };
      const row = locked[0];

      if (auth.user.role !== 'CENTRAL_ADMIN' && row.store_id !== auth.user.storeId) {
        return { kind: 'NOT_FOUND' as const };
      }

      const newBalance = Number(row.qty_available) + parsed.data.qtyDelta;
      if (newBalance < 0) {
        throw new Error(
          `Adjustment would drop batch ${row.batch_number} below 0 (current: ${row.qty_available})`
        );
      }

      const updated = await tx.storeBatchInventory.update({
        where: { id: row.id },
        data: { qtyAvailable: newBalance },
      });

      await tx.stockLedger.create({
        data: {
          storeId: row.store_id,
          productId: row.product_id,
          batchId: row.batch_id,
          movementType: 'AUDIT_ADJUSTMENT',
          qtyDelta: parsed.data.qtyDelta,
          balanceAfter: newBalance,
          referenceType: 'AUDIT_ADJUSTMENT',
          referenceId: row.id,
          notes: parsed.data.reason,
          createdByUserId: auth.user.userId,
        },
      });

      return { kind: 'OK' as const, inventory: updated };
    });

    if (result.kind === 'NOT_FOUND') {
      return NextResponse.json({ error: 'Inventory batch record not found' }, { status: 404 });
    }

    logDbMutation({
      action: 'STOCK_ADJUSTED',
      actor: auth.user.email,
      role: auth.user.role,
      store: auth.user.storeCode ?? result.inventory.storeId,
      table: 'store_batch_inventory',
      recordId: result.inventory.id,
      details: {
        qtyDelta: parsed.data.qtyDelta,
        newBalance: result.inventory.qtyAvailable,
        ledger: 'AUDIT_ADJUSTMENT',
      },
    });

    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Stock adjustment failed';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
