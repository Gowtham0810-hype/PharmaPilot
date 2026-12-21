import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession, resolveStoreScope } from '@/lib/auth';
import { parsePagination } from '@/lib/validation';
import { logDbMutation } from '@/lib/audit-log';
import { mapPrismaError } from '@/lib/db-errors';

export const dynamic = 'force-dynamic';

const createTransferSchema = z.object({
  fromStoreId: z.string().uuid(),
  toStoreId: z.string().uuid().optional(),
  notes: z.string().optional().nullable(),
  items: z
    .array(
      z.object({
        productId: z.string().uuid(),
        qtyRequestedUnits: z.number().int().positive(),
      })
    )
    .min(1),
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
    ['REQUESTED', 'APPROVED', 'REJECTED', 'IN_TRANSIT', 'RECEIVED', 'PARTIAL_RECEIVED', 'CANCELLED'].includes(
      status
    )
      ? (status as
          | 'REQUESTED'
          | 'APPROVED'
          | 'REJECTED'
          | 'IN_TRANSIT'
          | 'RECEIVED'
          | 'PARTIAL_RECEIVED'
          | 'CANCELLED')
      : undefined;
  const { page, pageSize, skip } = parsePagination(sp, 25);

  const where = {
    ...(scope.storeId
      ? {
          OR: [{ fromStoreId: scope.storeId }, { toStoreId: scope.storeId }],
        }
      : {}),
    ...(validStatus ? { status: validStatus } : {}),
    ...(q
      ? {
          OR: [
            { transferNumber: { contains: q, mode: 'insensitive' as const } },
            { fromStore: { code: { contains: q, mode: 'insensitive' as const } } },
            { toStore: { code: { contains: q, mode: 'insensitive' as const } } },
            { items: { some: { product: { name: { contains: q, mode: 'insensitive' as const } } } } },
          ],
        }
      : {}),
  };

  const [total, transfers] = await Promise.all([
    prisma.stockTransfer.count({ where }),
    prisma.stockTransfer.findMany({
      where,
      include: {
        fromStore: { select: { id: true, code: true, name: true, type: true } },
        toStore: { select: { id: true, code: true, name: true, type: true } },
        requestedBy: { select: { id: true, name: true } },
        approvedBy: { select: { id: true, name: true } },
        dispatchedBy: { select: { id: true, name: true } },
        receivedBy: { select: { id: true, name: true } },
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
              },
            },
            batch: {
              select: {
                id: true,
                batchNumber: true,
                expiryDate: true,
                status: true,
                costPerUnit: true,
              },
            },
          },
        },
      },
      orderBy: { requestedAt: 'desc' },
      skip,
      take: pageSize,
    }),
  ]);

  return NextResponse.json({
    transfers,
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
    const parsed = createTransferSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Validation failed', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const scope = resolveStoreScope(auth.user, data.toStoreId, { requireSingleStore: true });
    if (scope.error) return scope.error;

    if (data.fromStoreId === scope.storeId) {
      return NextResponse.json(
        { error: 'Source and destination stores cannot be the same' },
        { status: 400 }
      );
    }

    const [fromStore, toStore] = await Promise.all([
      prisma.store.findUnique({ where: { id: data.fromStoreId } }),
      prisma.store.findUnique({ where: { id: scope.storeId! } }),
    ]);

    if (!fromStore || !toStore) {
      return NextResponse.json({ error: 'Invalid source or destination store' }, { status: 404 });
    }

    const requestedProductIds = Array.from(new Set(data.items.map((i) => i.productId)));
    const foundProducts = await prisma.product.findMany({
      where: { id: { in: requestedProductIds } },
      select: { id: true },
    });
    const foundSet = new Set(foundProducts.map((p) => p.id));
    const missingPid = requestedProductIds.find((pid) => !foundSet.has(pid));
    if (missingPid) {
      return NextResponse.json({ error: `Product ${missingPid} not found` }, { status: 400 });
    }

    const count = await prisma.stockTransfer.count();
    const transferNumber = `TRF-${String(count + 1).padStart(4, '0')}-${Date.now()
      .toString()
      .slice(-4)}`;

    const transfer = await prisma.stockTransfer.create({
      data: {
        transferNumber,
        fromStoreId: data.fromStoreId,
        toStoreId: scope.storeId!,
        status: 'REQUESTED',
        notes: data.notes || null,
        requestedByUserId: auth.user.userId,
        items: {
          create: data.items.map((item) => ({
            productId: item.productId,
            qtyRequestedUnits: item.qtyRequestedUnits,
          })),
        },
      },
      include: {
        fromStore: true,
        toStore: true,
        items: { include: { product: true } },
      },
    });

    logDbMutation({
      action: 'TRANSFER_REQUESTED',
      actor: auth.user.email,
      role: auth.user.role,
      store: `${transfer.fromStore.code}->${transfer.toStore.code}`,
      table: 'stock_transfers',
      recordId: transfer.id,
      details: {
        trfNo: transfer.transferNumber,
        lines: transfer.items.length,
        status: transfer.status,
      },
    });

    return NextResponse.json({ transfer }, { status: 201 });
  } catch (err) {
    const mapped = mapPrismaError(err, 'Transfer request failed');
    if (mapped) return mapped;
    console.error('Create transfer error:', err);
    return NextResponse.json({ error: 'Failed to create transfer request' }, { status: 500 });
  }
}
