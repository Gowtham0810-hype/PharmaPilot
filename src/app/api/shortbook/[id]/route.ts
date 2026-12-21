import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireSession } from '@/lib/auth';
import { logDbMutation } from '@/lib/audit-log';
import { rejectWarehouseStore } from '@/lib/store-guards';

export const dynamic = 'force-dynamic';

const updateShortbookSchema = z.object({
  status: z.enum(['NOTIFIED', 'CANCELLED']),
});

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  PENDING: ['CANCELLED'],
  PROCURED: ['NOTIFIED', 'CANCELLED'],
  NOTIFIED: [],
  CANCELLED: [],
};

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  try {
    const { id } = await params;
    const body = await req.json();
    const parsed = updateShortbookSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid status transition target' },
        { status: 400 }
      );
    }

    const whErr = await rejectWarehouseStore(auth.user.storeId, 'Shortbook');
    if (whErr) return whErr;

    const existing = await prisma.shortbookEntry.findUnique({ where: { id } });
    if (
      !existing ||
      (auth.user.role !== 'CENTRAL_ADMIN' && existing.storeId !== auth.user.storeId)
    ) {
      return NextResponse.json({ error: 'Shortbook entry not found' }, { status: 404 });
    }
    const entryWhErr = await rejectWarehouseStore(existing.storeId, 'Shortbook');
    if (entryWhErr) return entryWhErr;

    const targetStatus = parsed.data.status;
    const allowed = ALLOWED_TRANSITIONS[existing.status] || [];
    if (!allowed.includes(targetStatus)) {
      return NextResponse.json(
        { error: `Cannot change shortbook entry from ${existing.status} to ${targetStatus}` },
        { status: 400 }
      );
    }

    if (targetStatus === 'NOTIFIED' && !existing.customerMobile) {
      return NextResponse.json(
        { error: 'Cannot mark NOTIFIED because no customer contact is attached to this note' },
        { status: 400 }
      );
    }

    const now = new Date();
    const updated = await prisma.shortbookEntry.update({
      where: { id },
      data: {
        status: targetStatus,
        ...(targetStatus === 'NOTIFIED'
          ? { notifiedByUserId: auth.user.userId, notifiedAt: now }
          : {}),
        ...(targetStatus === 'CANCELLED'
          ? { cancelledByUserId: auth.user.userId, cancelledAt: now }
          : {}),
      },
      include: {
        createdBy: { select: { id: true, name: true } },
        notifiedBy: { select: { id: true, name: true } },
        cancelledBy: { select: { id: true, name: true } },
      },
    });

    logDbMutation({
      action: `SHORTBOOK_${targetStatus}`,
      actor: auth.user.email,
      role: auth.user.role,
      store: auth.user.storeCode ?? existing.storeId,
      table: 'shortbook_entries',
      recordId: updated.id,
      details: { item: updated.requestedItemName, status: updated.status },
    });

    return NextResponse.json({ entry: updated });
  } catch (err) {
    console.error('Update shortbook error:', err);
    return NextResponse.json({ error: 'Failed to update shortbook entry' }, { status: 500 });
  }
}
