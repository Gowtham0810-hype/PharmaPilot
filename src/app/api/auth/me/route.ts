import { NextResponse } from 'next/server';
import { getCurrentSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

export async function GET() {
  const user = await getCurrentSession();
  if (!user) {
    return NextResponse.json({ user: null, stores: [] }, { status: 200 });
  }

  const stores =
    user.role === 'CENTRAL_ADMIN'
      ? await prisma.store.findMany({
          where: { isActive: true },
          orderBy: [{ type: 'asc' }, { code: 'asc' }],
        })
      : user.storeId
      ? await prisma.store.findMany({
          where: { id: user.storeId, isActive: true },
        })
      : [];

  return NextResponse.json({ user, stores });
}
