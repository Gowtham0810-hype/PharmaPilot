import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession, resolveStoreScope } from '@/lib/auth';
import { calculatePurchaseLine, round2, validateIncomingBatch } from '@/lib/pharmacy-math';
import { formatZodError, parseIstDateRange, parsePagination } from '@/lib/validation';
import { logDbMutation } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

const createPurchaseSchema = z.object({
  storeId: z.string().uuid().optional(),
  supplierId: z.string().uuid('Please select a valid distributor'),
  poId: z.string().uuid().optional().nullable(),
  supplierBillNo: z.string().min(1, 'Supplier Bill No is required').max(60).trim(),
  billDate: z.string().min(1, 'Bill Date is required'),
  dueDate: z.string().min(1, 'Due Date is required'),
  idempotencyKey: z.string().min(4).max(80).optional(),
  items: z
    .array(
      z.object({
        poItemId: z.string().uuid().optional().nullable(),
        productId: z.string().uuid('Select a valid product'),
        batchNumber: z.string().min(1, 'Batch number is required').max(60).trim(),
        expiryDate: z.string().min(1, 'Expiry date is required'),
        qtyPacks: z.coerce.number().int().positive('Packs must be >= 1'),
        freePacks: z.coerce.number().int().min(0, 'Free packs cannot be negative').default(0),
        ptrPerPack: z.coerce.number().nonnegative('PTR cannot be negative'),
        mrpPerPack: z.coerce.number().nonnegative('MRP cannot be negative'),
        discountPercent: z.coerce.number().min(0).max(100).default(0),
        schemeAmount: z.coerce.number().min(0).default(0),
        gstPercent: z.coerce.number().min(0).max(28),
      })
    )
    .min(1, 'Add at least one batch line'),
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
  const payStatus = sp.get('paymentStatus');
  const validPayStatus =
    payStatus && ['DUE', 'PARTIAL', 'PAID'].includes(payStatus)
      ? (payStatus as 'DUE' | 'PARTIAL' | 'PAID')
      : undefined;
  const createdRange = parseIstDateRange(sp.get('dateFrom'), sp.get('dateTo'));
  const { page, pageSize, skip } = parsePagination(sp, 25);

  const where = {
    ...(scope.storeId ? { storeId: scope.storeId } : {}),
    ...(validPayStatus ? { paymentStatus: validPayStatus } : {}),
    ...(createdRange ? { createdAt: createdRange } : {}),
    ...(q
      ? {
          OR: [
            { grnNumber: { contains: q, mode: 'insensitive' as const } },
            { supplierBillNo: { contains: q, mode: 'insensitive' as const } },
            { supplier: { name: { contains: q, mode: 'insensitive' as const } } },
            { purchaseOrder: { poNumber: { contains: q, mode: 'insensitive' as const } } },
          ],
        }
      : {}),
  };

  const [total, purchases] = await Promise.all([
    prisma.purchase.count({ where }),
    prisma.purchase.findMany({
      where,
      include: {
        store: { select: { id: true, code: true, name: true } },
        supplier: { select: { id: true, name: true, gstin: true } },
        purchaseOrder: { select: { id: true, poNumber: true, status: true } },
        createdBy: { select: { id: true, name: true } },
        items: {
          include: {
            product: { select: { id: true, sku: true, name: true, packLabel: true, unitsPerPack: true } },
            batch: { select: { id: true, batchNumber: true, expiryDate: true, status: true } },
          },
        },
        payments: {
          include: { recordedBy: { select: { name: true } } },
          orderBy: { paidAt: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
      skip,
      take: pageSize,
    }),
  ]);

  return NextResponse.json({
    purchases,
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
    const parsed = createPurchaseSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: `Validation failed: ${formatZodError(parsed.error)}` },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const scope = resolveStoreScope(auth.user, data.storeId, { requireSingleStore: true });
    if (scope.error) return scope.error;

    const idempotencyKey = data.idempotencyKey
      ? `grn-${createHash('sha256')
          .update(`${scope.storeId}:${auth.user.userId}:${data.idempotencyKey}`)
          .digest('hex')
          .slice(0, 48)}`
      : `grn-${createHash('sha256')
          .update(`${scope.storeId}:${auth.user.userId}:${Date.now()}:${Math.random()}`)
          .digest('hex')
          .slice(0, 48)}`;

    const existingIdempotent = await prisma.purchase.findUnique({
      where: {
        storeId_idempotencyKey: {
          storeId: scope.storeId!,
          idempotencyKey,
        },
      },
      include: { items: true },
    });
    if (existingIdempotent) {
      return NextResponse.json({ purchase: existingIdempotent, deduplicated: true }, { status: 200 });
    }

    const store = await prisma.store.findUnique({ where: { id: scope.storeId! } });
    if (!store) {
      return NextResponse.json({ error: 'Store not found' }, { status: 404 });
    }

    const productIds = Array.from(new Set(data.items.map((i) => i.productId)));
    const products = await prisma.product.findMany({ where: { id: { in: productIds } } });
    const productMap = new Map(products.map((p) => [p.id, p]));

    let totalBaseAmount = 0;
    let totalDiscountAmount = 0;
    let totalGstAmount = 0;
    let netPayable = 0;

    const todayRef = new Date();
    const calculatedLines = data.items.map((item) => {
      const product = productMap.get(item.productId);
      if (!product) {
        throw new Error(`Product ${item.productId} not found`);
      }
      validateIncomingBatch(
        {
          batchNumber: item.batchNumber,
          expiryDate: new Date(item.expiryDate),
          qtyPacks: item.qtyPacks,
          ptrPerPack: item.ptrPerPack,
          mrpPerPack: item.mrpPerPack,
        },
        todayRef
      );
      const calc = calculatePurchaseLine({
        qtyPacks: item.qtyPacks,
        freePacks: item.freePacks,
        unitsPerPack: product.unitsPerPack,
        ptrPerPack: item.ptrPerPack,
        mrpPerPack: item.mrpPerPack,
        discountPercent: item.discountPercent,
        schemeAmount: item.schemeAmount,
        gstPercent: item.gstPercent,
      });
      totalBaseAmount = round2(totalBaseAmount + calc.lineBase);
      totalDiscountAmount = round2(totalDiscountAmount + calc.discountAmount);
      totalGstAmount = round2(totalGstAmount + calc.lineGst);
      netPayable = round2(netPayable + calc.lineTotal);
      return { input: item, product, calc };
    });

    const purchase = await prisma.$transaction(async (tx) => {
      if (data.poId) {
        const po = await tx.purchaseOrder.findUnique({
          where: { id: data.poId },
          include: { items: true },
        });
        if (!po) throw new Error('Linked Purchase Order not found');
        if (po.storeId !== scope.storeId) {
          throw new Error('Forbidden: linked PO belongs to another store');
        }
        if (po.supplierId !== data.supplierId) {
          throw new Error('Unrelated PO: linked Purchase Order belongs to a different distributor');
        }
        if (['COMPLETED', 'OVER_RECEIVED', 'SHORT_CLOSED', 'CANCELLED'].includes(po.status)) {
          throw new Error(`Linked PO ${po.poNumber} is already ${po.status}`);
        }
        const poItemMap = new Map(po.items.map((pi) => [pi.id, pi]));
        for (const line of calculatedLines) {
          if (line.input.poItemId) {
            const matched = poItemMap.get(line.input.poItemId);
            if (!matched) {
              throw new Error('Unrelated PO item reference does not belong to the linked Purchase Order');
            }
            if (matched.productId !== line.input.productId) {
              throw new Error('Product mismatch between GRN line and linked PO item');
            }
          }
        }
      }

      const grnCount = await tx.purchase.count();
      const grnNumber = `GRN-${store.code}-${String(grnCount + 1).padStart(4, '0')}-${Date.now()
        .toString()
        .slice(-4)}`;

      const createdPurchase = await tx.purchase.create({
        data: {
          grnNumber,
          storeId: scope.storeId!,
          supplierId: data.supplierId,
          poId: data.poId || null,
          supplierBillNo: data.supplierBillNo,
          billDate: new Date(data.billDate),
          dueDate: new Date(data.dueDate),
          totalBaseAmount,
          totalDiscountAmount,
          totalGstAmount,
          netPayable,
          paidAmount: 0,
          paymentStatus: 'DUE',
          idempotencyKey,
          createdByUserId: auth.user.userId,
        },
      });

      for (const line of calculatedLines) {
        const { input, calc } = line;

        const batch = await tx.batch.create({
          data: {
            productId: input.productId,
            supplierId: data.supplierId,
            originPurchaseId: createdPurchase.id,
            batchNumber: input.batchNumber.toUpperCase(),
            expiryDate: new Date(input.expiryDate),
            ptrPerPack: input.ptrPerPack,
            mrpPerPack: input.mrpPerPack,
            costPerUnit: calc.costPerUnit,
            status: 'ACTIVE',
          },
        });

        await tx.purchaseItem.create({
          data: {
            purchaseId: createdPurchase.id,
            poItemId: input.poItemId || null,
            productId: input.productId,
            batchId: batch.id,
            qtyPacks: input.qtyPacks,
            freePacks: input.freePacks,
            unitsReceived: calc.unitsReceived,
            ptrPerPack: input.ptrPerPack,
            mrpPerPack: input.mrpPerPack,
            discountPercent: input.discountPercent,
            schemeAmount: input.schemeAmount,
            gstPercent: input.gstPercent,
            lineBase: calc.lineBase,
            lineGst: calc.lineGst,
            lineTotal: calc.lineTotal,
          },
        });

        const existingInv = await tx.storeBatchInventory.findUnique({
          where: { storeId_batchId: { storeId: scope.storeId!, batchId: batch.id } },
        });

        const newBalance = (existingInv?.qtyAvailable ?? 0) + calc.unitsReceived;
        await tx.storeBatchInventory.upsert({
          where: { storeId_batchId: { storeId: scope.storeId!, batchId: batch.id } },
          update: { qtyAvailable: newBalance },
          create: {
            storeId: scope.storeId!,
            batchId: batch.id,
            productId: input.productId,
            qtyAvailable: newBalance,
          },
        });

        await tx.stockLedger.create({
          data: {
            storeId: scope.storeId!,
            productId: input.productId,
            batchId: batch.id,
            movementType: 'GRN_IN',
            qtyDelta: calc.unitsReceived,
            balanceAfter: newBalance,
            referenceType: 'PURCHASE',
            referenceId: createdPurchase.id,
            notes: `GRN ${grnNumber} (Bill ${data.supplierBillNo})`,
            createdByUserId: auth.user.userId,
          },
        });

        if (data.poId && input.poItemId) {
          await tx.purchaseOrderItem.update({
            where: { id: input.poItemId },
            data: { receivedUnits: { increment: calc.unitsReceived } },
          });
        }

        // Auto-flag pending Shortbook requests FIFO only when received qty satisfies requested qty
        const pendingNotes = await tx.shortbookEntry.findMany({
          where: {
            storeId: scope.storeId!,
            productId: input.productId,
            status: 'PENDING',
          },
          orderBy: { createdAt: 'asc' },
        });
        let remainingForShortbook = calc.unitsReceived;
        for (const note of pendingNotes) {
          if (remainingForShortbook >= note.qtyRequested) {
            await tx.shortbookEntry.update({
              where: { id: note.id },
              data: {
                status: 'PROCURED',
                procuredPurchaseId: createdPurchase.id,
                procuredAt: new Date(),
              },
            });
            remainingForShortbook -= note.qtyRequested;
          }
        }
      }

      if (data.poId) {
        const poItems = await tx.purchaseOrderItem.findMany({ where: { poId: data.poId } });
        const anyShort = poItems.some((i) => i.receivedUnits < i.orderedUnits);
        const anyOver = poItems.some((i) => i.receivedUnits > i.orderedUnits);
        const anyReceived = poItems.some((i) => i.receivedUnits > 0);
        await tx.purchaseOrder.update({
          where: { id: data.poId },
          data: {
            status: !anyReceived
              ? 'PENDING'
              : anyShort
              ? 'PARTIALLY_RECEIVED'
              : anyOver
              ? 'OVER_RECEIVED'
              : 'COMPLETED',
          },
        });
      }

      return tx.purchase.findUnique({
        where: { id: createdPurchase.id },
        include: {
          items: { include: { product: true, batch: true } },
          supplier: true,
          purchaseOrder: true,
        },
      });
    });

    logDbMutation({
      action: 'GRN_CREATED',
      actor: auth.user.email,
      role: auth.user.role,
      store: store.code,
      table: 'purchases',
      recordId: purchase?.id,
      details: {
        grnNo: purchase?.grnNumber,
        billNo: purchase?.supplierBillNo,
        poNo: purchase?.purchaseOrder?.poNumber ?? 'DIRECT',
        net: purchase ? Number(purchase.netPayable).toFixed(2) : undefined,
        lines: purchase?.items.length,
        ledger: 'GRN_IN',
      },
    });

    return NextResponse.json({ purchase }, { status: 201 });
  } catch (err) {
    const prismaCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (prismaCode === 'P2002') {
      return NextResponse.json(
        { error: 'Duplicate purchase: this Supplier Bill No is already recorded for this distributor at this store.' },
        { status: 409 }
      );
    }
    const message = err instanceof Error ? err.message : 'Failed to record purchase';
    console.error('Create purchase error:', err);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
