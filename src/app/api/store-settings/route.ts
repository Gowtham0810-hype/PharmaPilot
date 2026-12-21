import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession, resolveStoreScope } from '@/lib/auth';
import { formatZodError } from '@/lib/validation';
import { logDbMutation } from '@/lib/audit-log';
import { mapPrismaError } from '@/lib/db-errors';

export const dynamic = 'force-dynamic';

const updateSettingSchema = z.object({
  storeId: z.string().uuid().optional(),
  productId: z.string().uuid(),
  minQtyUnits: z.coerce.number().int().min(0),
  maxQtyUnits: z.coerce.number().int().min(0),
});

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN', 'STORE_MANAGER']);
  if (roleErr) return roleErr;

  const requestedStoreId = req.nextUrl.searchParams.get('storeId');
  const scope = resolveStoreScope(auth.user, requestedStoreId);
  if (scope.error) return scope.error;

  const settings = await prisma.storeProductSetting.findMany({
    where: scope.storeId ? { storeId: scope.storeId } : {},
    include: {
      store: { select: { id: true, code: true, name: true, type: true } },
      product: {
        select: {
          id: true,
          sku: true,
          name: true,
          packLabel: true,
          unitsPerPack: true,
          baseUnitName: true,
        },
      },
    },
    orderBy: [{ store: { code: 'asc' } }, { product: { name: 'asc' } }],
  });

  return NextResponse.json({ settings });
}

export async function PATCH(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN', 'STORE_MANAGER']);
  if (roleErr) return roleErr;

  try {
    const body = await req.json();
    const parsed = updateSettingSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: `Validation failed: ${formatZodError(parsed.error)}` },
        { status: 400 }
      );
    }

    const { productId, minQtyUnits, maxQtyUnits } = parsed.data;
    if (maxQtyUnits < minQtyUnits) {
      return NextResponse.json(
        { error: 'Max quantity must be greater than or equal to Min quantity' },
        { status: 400 }
      );
    }

    const scope = resolveStoreScope(auth.user, parsed.data.storeId, { requireSingleStore: true });
    if (scope.error) return scope.error;

    const [store, product] = await Promise.all([
      prisma.store.findUnique({ where: { id: scope.storeId! }, select: { id: true } }),
      prisma.product.findUnique({ where: { id: productId }, select: { id: true } }),
    ]);
    if (!store) {
      return NextResponse.json({ error: 'Store not found' }, { status: 404 });
    }
    if (!product) {
      return NextResponse.json({ error: `Product ${productId} not found` }, { status: 404 });
    }

    const setting = await prisma.storeProductSetting.upsert({
      where: {
        storeId_productId: {
          storeId: scope.storeId!,
          productId,
        },
      },
      update: { minQtyUnits, maxQtyUnits },
      create: {
        storeId: scope.storeId!,
        productId,
        minQtyUnits,
        maxQtyUnits,
      },
      include: {
        store: { select: { id: true, code: true, name: true } },
        product: { select: { id: true, sku: true, name: true } },
      },
    });

    logDbMutation({
      action: 'MIN_MAX_UPDATED',
      actor: auth.user.email,
      role: auth.user.role,
      store: setting.store.code,
      table: 'store_product_settings',
      recordId: setting.id,
      details: {
        sku: setting.product.sku,
        minQty: setting.minQtyUnits,
        maxQty: setting.maxQtyUnits,
      },
    });

    return NextResponse.json({ setting });
  } catch (err) {
    const mapped = mapPrismaError(err, 'Min/Max update failed');
    if (mapped) return mapped;
    console.error('Update store settings error:', err);
    return NextResponse.json({ error: 'Failed to update min/max settings' }, { status: 500 });
  }
}
