import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireSession } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const { id } = await params;
  const sale = await prisma.sale.findUnique({
    where: { id },
    include: {
      store: true,
      customer: true,
      doctor: true,
      createdBy: { select: { id: true, name: true } },
      items: { include: { product: true, batch: true } },
      payments: true,
    },
  });

  if (!sale || (auth.user.role !== 'CENTRAL_ADMIN' && sale.storeId !== auth.user.storeId)) {
    return NextResponse.json({ error: 'Sale invoice not found' }, { status: 404 });
  }

  if (auth.user.role === 'CASHIER') {
    return NextResponse.json({
      sale: {
        ...sale,
        items: sale.items.map(
          ({
            costPerUnitSnapshot: _cost,
            product: { defaultPtrPerPack: _dptr, ...prodRest },
            batch: { ptrPerPack: _bptr, costPerUnit: _bcost, ...batchRest },
            ...itemRest
          }) => ({
            ...itemRest,
            product: prodRest,
            batch: batchRest,
          })
        ),
      },
    });
  }

  return NextResponse.json({ sale });
}
