import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN', 'STORE_MANAGER']);
  if (roleErr) return roleErr;

  const { id } = await params;
  const purchase = await prisma.purchase.findUnique({
    where: { id },
    include: {
      store: { select: { id: true, code: true, name: true } },
      supplier: { select: { id: true, name: true, gstin: true } },
      purchaseOrder: { select: { id: true, poNumber: true, status: true } },
      createdBy: { select: { id: true, name: true } },
      items: { include: { product: true, batch: true } },
      payments: {
        include: { recordedBy: { select: { name: true } } },
        orderBy: { paidAt: 'desc' },
      },
    },
  });

  if (!purchase || (auth.user.role !== 'CENTRAL_ADMIN' && purchase.storeId !== auth.user.storeId)) {
    return NextResponse.json({ error: 'Purchase record not found' }, { status: 404 });
  }

  return NextResponse.json({ purchase });
}
