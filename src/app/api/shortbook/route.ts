import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireSession, resolveStoreScope } from '@/lib/auth';
import { formatZodError, parsePagination } from '@/lib/validation';
import { rejectWarehouseStore } from '@/lib/store-guards';
import { logDbMutation } from '@/lib/audit-log';
import { mapPrismaError } from '@/lib/db-errors';

export const dynamic = 'force-dynamic';

const createShortbookSchema = z.object({
  storeId: z.string().uuid().optional(),
  productId: z.string().uuid().optional().nullable(),
  requestedItemName: z.string().min(2).trim(),
  customerName: z.string().trim().optional().nullable(),
  customerMobile: z.string().trim().optional().nullable(),
  qtyRequested: z.coerce.number().int().positive().default(1),
});

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const sp = req.nextUrl.searchParams;
  const requestedStoreId = sp.get('storeId');
  const statusFilter = sp.get('status');
  const q = sp.get('q')?.trim() || '';
  const scope = resolveStoreScope(auth.user, requestedStoreId);
  if (scope.error) return scope.error;

  const whErr = await rejectWarehouseStore(scope.storeId, 'Shortbook');
  if (whErr) return whErr;

  const validStatus =
    statusFilter && ['PENDING', 'PROCURED', 'NOTIFIED', 'CANCELLED'].includes(statusFilter)
      ? (statusFilter as 'PENDING' | 'PROCURED' | 'NOTIFIED' | 'CANCELLED')
      : undefined;
  const { page, pageSize, skip } = parsePagination(sp, 25);

  const where = {
    ...(scope.storeId ? { storeId: scope.storeId } : {}),
    ...(validStatus ? { status: validStatus } : {}),
    ...(q
      ? {
          OR: [
            { requestedItemName: { contains: q, mode: 'insensitive' as const } },
            { product: { name: { contains: q, mode: 'insensitive' as const } } },
            { customerName: { contains: q, mode: 'insensitive' as const } },
            { customerMobile: { contains: q, mode: 'insensitive' as const } },
          ],
        }
      : {}),
  };

  const [total, entries] = await Promise.all([
    prisma.shortbookEntry.count({ where }),
    prisma.shortbookEntry.findMany({
      where,
      include: {
        store: { select: { id: true, code: true, name: true } },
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
        procuredPurchase: { select: { id: true, grnNumber: true } },
        procuredTransfer: { select: { id: true, transferNumber: true } },
        createdBy: { select: { id: true, name: true } },
        notifiedBy: { select: { id: true, name: true } },
        cancelledBy: { select: { id: true, name: true } },
      },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
      skip,
      take: pageSize,
    }),
  ]);

  return NextResponse.json({
    entries,
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const parsed = createShortbookSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: `Validation failed: ${formatZodError(parsed.error)}` },
        { status: 400 }
      );
    }

    const scope = resolveStoreScope(auth.user, parsed.data.storeId, { requireSingleStore: true });
    if (scope.error) return scope.error;

    const whErr = await rejectWarehouseStore(scope.storeId, 'Shortbook');
    if (whErr) return whErr;

    const cleanName = parsed.data.customerName?.trim() || null;
    const cleanMobile = parsed.data.customerMobile?.trim() || null;
    if ((cleanName && !cleanMobile) || (!cleanName && cleanMobile)) {
      return NextResponse.json(
        { error: 'Provide both Customer Name and Mobile, or leave both blank for stock-only demand' },
        { status: 400 }
      );
    }
    if (cleanName && cleanName.length < 2) {
      return NextResponse.json({ error: 'Customer name must be at least 2 characters' }, { status: 400 });
    }
    if (cleanMobile && cleanMobile.length < 8) {
      return NextResponse.json({ error: 'Customer mobile must be at least 8 digits' }, { status: 400 });
    }

    if (parsed.data.productId) {
      const product = await prisma.product.findUnique({
        where: { id: parsed.data.productId },
        select: { id: true },
      });
      if (!product) {
        return NextResponse.json(
          { error: `Product ${parsed.data.productId} not found` },
          { status: 404 }
        );
      }
    }

    const entry = await prisma.shortbookEntry.create({
      data: {
        storeId: scope.storeId!,
        productId: parsed.data.productId || null,
        requestedItemName: parsed.data.requestedItemName,
        customerName: cleanName,
        customerMobile: cleanMobile,
        qtyRequested: parsed.data.qtyRequested,
        status: 'PENDING',
        createdByUserId: auth.user.userId,
      },
      include: {
        store: { select: { id: true, code: true, name: true } },
        product: { select: { id: true, sku: true, name: true } },
      },
    });

    logDbMutation({
      action: 'SHORTBOOK_CREATED',
      actor: auth.user.email,
      role: auth.user.role,
      store: entry.store.code,
      table: 'shortbook_entries',
      recordId: entry.id,
      details: {
        item: entry.requestedItemName,
        qty: entry.qtyRequested,
        status: entry.status,
      },
    });

    return NextResponse.json({ entry }, { status: 201 });
  } catch (err) {
    const mapped = mapPrismaError(err, 'Shortbook save failed');
    if (mapped) return mapped;
    console.error('Create shortbook error:', err);
    return NextResponse.json({ error: 'Failed to create shortbook alert' }, { status: 500 });
  }
}
