import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireSession, resolveStoreScope } from '@/lib/auth';
import { rejectWarehouseStore } from '@/lib/store-guards';
import { logDbMutation } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

const createCustomerSchema = z.object({
  storeId: z.string().uuid().optional(),
  name: z.string().min(2).trim(),
  mobile: z.string().min(8).max(20).trim(),
});

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const requestedStoreId = req.nextUrl.searchParams.get('storeId');
  const scope = resolveStoreScope(auth.user, requestedStoreId, { requireSingleStore: true });
  if (scope.error) return scope.error;

  const whErr = await rejectWarehouseStore(scope.storeId, 'Retail Customers');
  if (whErr) return whErr;

  const q = req.nextUrl.searchParams.get('q')?.trim() || '';

  const customers = await prisma.customer.findMany({
    where: {
      storeId: scope.storeId!,
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { mobile: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    },
    orderBy: { name: 'asc' },
    take: 25,
  });

  return NextResponse.json({ customers });
}

export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const parsed = createCustomerSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid customer data' }, { status: 400 });
    }

    const scope = resolveStoreScope(auth.user, parsed.data.storeId, { requireSingleStore: true });
    if (scope.error) return scope.error;

    const whErr = await rejectWarehouseStore(scope.storeId, 'Retail Customers');
    if (whErr) return whErr;

    const customer = await prisma.customer.upsert({
      where: {
        storeId_mobile: {
          storeId: scope.storeId!,
          mobile: parsed.data.mobile,
        },
      },
      update: { name: parsed.data.name },
      create: {
        storeId: scope.storeId!,
        name: parsed.data.name,
        mobile: parsed.data.mobile,
      },
    });

    logDbMutation({
      action: 'CUSTOMER_UPSERTED',
      actor: auth.user.email,
      role: auth.user.role,
      store: auth.user.storeCode ?? scope.storeId,
      table: 'customers',
      recordId: customer.id,
      details: { name: customer.name },
    });

    return NextResponse.json({ customer }, { status: 201 });
  } catch (err) {
    console.error('Customer create error:', err);
    return NextResponse.json({ error: 'Failed to save customer' }, { status: 500 });
  }
}
