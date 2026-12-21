import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession } from '@/lib/auth';
import { logDbMutation } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN']);
  if (roleErr) return roleErr;

  try {
    const { id: batchId } = await params;

    const released = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string; status: string }>>`
        SELECT id, status FROM batches WHERE id = ${batchId}::uuid FOR UPDATE
      `;
      if (locked.length === 0) return null;

      return tx.batch.update({
        where: { id: batchId },
        data: {
          status: 'ACTIVE',
          recallReason: null,
          recalledAt: null,
          recalledByUserId: null,
        },
      });
    });

    if (!released) {
      return NextResponse.json({ error: 'Batch not found' }, { status: 404 });
    }

    logDbMutation({
      action: 'BATCH_RELEASED',
      actor: auth.user.email,
      role: auth.user.role,
      store: 'ALL',
      table: 'batches',
      recordId: released.id,
      details: { batchNo: released.batchNumber, status: released.status },
    });

    return NextResponse.json({ releasedBatch: released });
  } catch (err) {
    console.error('Batch release error:', err);
    return NextResponse.json({ error: 'Failed to release batch from quarantine' }, { status: 500 });
  }
}
