import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession, resolveStoreScope } from '@/lib/auth';
import { formatZodError, parseIstDateRange, parsePagination } from '@/lib/validation';
import { logDbMutation } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

const createPoSchema = z.object({
  storeId: z.string().uuid().optional(),
  supplierId: z.string().uuid('Please select a distributor'),
  priority: z.enum(['NORMAL', 'URGENT']).default('NORMAL'),
  expectedDate: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  items: z
    .array(
      z.object({
        productId: z.string().uuid('Select a valid product'),
        orderedPacks: z.coerce.number().int().positive('Ordered packs must be >= 1'),
        expectedPtrPerPack: z.coerce.number().nonnegative('Expected PTR cannot be negative'),
      })
    )
    .min(1, 'Add at least one item to the Purchase Order'),
});

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN', 'STORE_MANAGER']);
  if (roleErr) return roleErr;

  const sp = req.nextUrl.searchParams;
  const requestedStoreId = sp.get('storeId');
  const scope = resolveStoreScope(auth.user, requestedStoreId);
  if (scope.error) return scope.error;

  const q = sp.get('q')?.trim() || '';
  const status = sp.get('status');
  const validStatus =
    status &&
    ['PENDING', 'PARTIALLY_RECEIVED', 'COMPLETED', 'OVER_RECEIVED', 'SHORT_CLOSED', 'CANCELLED'].includes(
      status
    )
      ? (status as
          | 'PENDING'
          | 'PARTIALLY_RECEIVED'
          | 'COMPLETED'
          | 'OVER_RECEIVED'
          | 'SHORT_CLOSED'
          | 'CANCELLED')
      : undefined;
  const createdRange = parseIstDateRange(sp.get('dateFrom'), sp.get('dateTo'));
  const { page, pageSize, skip } = parsePagination(sp, 25);

  const where = {
    ...(scope.storeId ? { storeId: scope.storeId } : {}),
    ...(validStatus ? { status: validStatus } : {}),
    ...(createdRange ? { createdAt: createdRange } : {}),
    ...(q
      ? {
          OR: [
            { poNumber: { contains: q, mode: 'insensitive' as const } },
            { supplier: { name: { contains: q, mode: 'insensitive' as const } } },
            { items: { some: { product: { name: { contains: q, mode: 'insensitive' as const } } } } },
          ],
        }
      : {}),
  };

  const [total, purchaseOrders] = await Promise.all([
    prisma.purchaseOrder.count({ where }),
    prisma.purchaseOrder.findMany({
      where,
      include: {
        store: { select: { id: true, code: true, name: true, type: true } },
        supplier: { select: { id: true, name: true, phone: true } },
        createdBy: { select: { id: true, name: true } },
        items: {
          include: {
            product: {
              select: {
                id: true,
                sku: true,
                name: true,
                packLabel: true,
                unitsPerPack: true,
                baseUnitName: true,
                mrpPerPack: true,
                defaultPtrPerPack: true,
                gstPercent: true,
              },
            },
          },
        },
        purchases: {
          select: { id: true, grnNumber: true, billDate: true, netPayable: true },
        },
      },
      orderBy: { createdAt: 'desc' },
      skip,
      take: pageSize,
    }),
  ]);

  const formatted = purchaseOrders.map((po) => {
    const totalOrderedUnits = po.items.reduce((s, i) => s + i.orderedUnits, 0);
    const totalReceivedUnits = po.items.reduce((s, i) => s + i.receivedUnits, 0);
    const pendingUnits = Math.max(0, totalOrderedUnits - totalReceivedUnits);
    const varianceUnits = totalReceivedUnits - totalOrderedUnits;
    const expectedTotalExclGst = po.items.reduce(
      (s, i) => s + i.orderedPacks * Number(i.expectedPtrPerPack),
      0
    );
    const fulfilledPercent =
      totalOrderedUnits > 0 ? Math.round((totalReceivedUnits / totalOrderedUnits) * 100) : 0;

    return {
      ...po,
      totalOrderedUnits,
      totalReceivedUnits,
      pendingUnits,
      varianceUnits,
      expectedTotalExclGst: Math.round((expectedTotalExclGst + Number.EPSILON) * 100) / 100,
      fulfilledPercent,
      items: po.items.map((item) => ({
        ...item,
        pendingUnits: Math.max(0, item.orderedUnits - item.receivedUnits),
        varianceUnits: item.receivedUnits - item.orderedUnits,
      })),
    };
  });

  return NextResponse.json({
    purchaseOrders: formatted,
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN', 'STORE_MANAGER']);
  if (roleErr) return roleErr;

  try {
    const body = await req.json();
    const parsed = createPoSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: `Validation failed: ${formatZodError(parsed.error)}` },
        { status: 400 }
      );
    }

    const scope = resolveStoreScope(auth.user, parsed.data.storeId, { requireSingleStore: true });
    if (scope.error) return scope.error;

    const productIds = parsed.data.items.map((i) => i.productId);
    const products = await prisma.product.findMany({ where: { id: { in: productIds } } });
    const productMap = new Map(products.map((p) => [p.id, p]));

    for (const item of parsed.data.items) {
      if (!productMap.has(item.productId)) {
        return NextResponse.json({ error: `Invalid product ${item.productId}` }, { status: 400 });
      }
    }

    const store = await prisma.store.findUnique({ where: { id: scope.storeId! } });
    if (!store) {
      return NextResponse.json({ error: 'Store not found' }, { status: 404 });
    }

    const poCount = await prisma.purchaseOrder.count();
    const poNumber = `PO-${store.code}-${String(poCount + 1).padStart(4, '0')}-${Date.now()
      .toString()
      .slice(-4)}`;

    const po = await prisma.purchaseOrder.create({
      data: {
        poNumber,
        storeId: scope.storeId!,
        supplierId: parsed.data.supplierId,
        priority: parsed.data.priority,
        expectedDate: parsed.data.expectedDate ? new Date(parsed.data.expectedDate) : null,
        notes: parsed.data.notes || null,
        createdByUserId: auth.user.userId,
        items: {
          create: parsed.data.items.map((item) => {
            const prod = productMap.get(item.productId)!;
            return {
              productId: item.productId,
              orderedPacks: item.orderedPacks,
              orderedUnits: item.orderedPacks * prod.unitsPerPack,
              receivedUnits: 0,
              expectedPtrPerPack: item.expectedPtrPerPack,
            };
          }),
        },
      },
      include: {
        items: { include: { product: true } },
        supplier: true,
        store: true,
      },
    });

    logDbMutation({
      action: 'PO_CREATED',
      actor: auth.user.email,
      role: auth.user.role,
      store: po.store.code,
      table: 'purchase_orders',
      recordId: po.id,
      details: {
        poNo: po.poNumber,
        supplier: po.supplier.name,
        lines: po.items.length,
      },
    });

    return NextResponse.json({ purchaseOrder: po }, { status: 201 });
  } catch (err) {
    console.error('Create PO error:', err);
    return NextResponse.json({ error: 'Failed to create Purchase Order' }, { status: 500 });
  }
}
