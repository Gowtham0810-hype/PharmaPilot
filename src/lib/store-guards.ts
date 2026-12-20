import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

/**
 * Ensures a store-scoped retail-only endpoint (POS Sales, Customers, Shortbook)
 * cannot be queried or mutated when scoped to a WAREHOUSE location.
 */
export async function rejectWarehouseStore(
  storeId: string | null | undefined,
  featureLabel: string
): Promise<NextResponse | null> {
  if (!storeId) return null;
  const store = await prisma.store.findUnique({
    where: { id: storeId },
    select: { type: true, code: true },
  });
  if (store?.type === 'WAREHOUSE') {
    return NextResponse.json(
      { error: `Forbidden: ${featureLabel} is disabled for warehouse locations (${store.code})` },
      { status: 403 }
    );
  }
  return null;
}
