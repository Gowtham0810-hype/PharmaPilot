import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'crypto';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireSession, resolveStoreScope } from '@/lib/auth';
import {
  allocateFefoBatches,
  calculateInvoiceRoundOff,
  calculateSaleLine,
  round2,
} from '@/lib/pharmacy-math';
import { formatZodError, parseIstDateRange, parsePagination } from '@/lib/validation';
import { rejectWarehouseStore } from '@/lib/store-guards';
import { logDbMutation } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

const createSaleSchema = z.object({
  storeId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional().nullable(),
  customerName: z.string().optional().nullable(),
  customerMobile: z.string().optional().nullable(),
  doctorId: z.string().uuid().optional().nullable(),
  doctorName: z.string().optional().nullable(),
  counterName: z.string().default('Counter 1'),
  idempotencyKey: z.string().min(4).max(80).optional(),
  items: z
    .array(
      z.object({
        productId: z.string().uuid(),
        qtyUnits: z.number().int().positive(),
        discountPercent: z.number().min(0).max(100).default(0),
        manualBatchId: z.string().uuid().optional().nullable(),
      })
    )
    .min(1),
  payments: z
    .array(
      z.object({
        method: z.enum(['CASH', 'UPI']),
        amount: z.number().positive(),
        referenceNo: z.string().max(80).optional().nullable(),
      })
    )
    .min(1),
});

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const sp = req.nextUrl.searchParams;
  const requestedStoreId = sp.get('storeId');
  const scope = resolveStoreScope(auth.user, requestedStoreId);
  if (scope.error) return scope.error;

  const whErr = await rejectWarehouseStore(scope.storeId, 'Counter POS Sales');
  if (whErr) return whErr;

  const q = sp.get('q')?.trim() || '';
  const createdRange = parseIstDateRange(sp.get('dateFrom'), sp.get('dateTo'));
  const { page, pageSize, skip } = parsePagination(sp, 25);

  const where = {
    ...(scope.storeId ? { storeId: scope.storeId } : {}),
    ...(createdRange ? { createdAt: createdRange } : {}),
    ...(q
      ? {
          OR: [
            { billNumber: { contains: q, mode: 'insensitive' as const } },
            { customer: { name: { contains: q, mode: 'insensitive' as const } } },
            { customer: { mobile: { contains: q, mode: 'insensitive' as const } } },
          ],
        }
      : {}),
  };

  const [total, sales] = await Promise.all([
    prisma.sale.count({ where }),
    prisma.sale.findMany({
      where,
      include: {
        store: { select: { id: true, code: true, name: true, address: true, phone: true, gstin: true } },
        customer: { select: { id: true, name: true, mobile: true } },
        doctor: { select: { id: true, name: true, regNo: true, phone: true } },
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
              },
            },
            batch: { select: { id: true, batchNumber: true, expiryDate: true, status: true } },
          },
        },
        payments: true,
      },
      orderBy: { createdAt: 'desc' },
      skip,
      take: pageSize,
    }),
  ]);

  const sanitizedSales =
    auth.user.role === 'CASHIER'
      ? sales.map((s) => ({
          ...s,
          items: s.items.map(({ costPerUnitSnapshot: _cost, ...itemRest }) => itemRest),
        }))
      : sales;

  return NextResponse.json({
    sales: sanitizedSales,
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
    const parsed = createSaleSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: `Validation failed: ${formatZodError(parsed.error)}` },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const scope = resolveStoreScope(auth.user, data.storeId, { requireSingleStore: true });
    if (scope.error) return scope.error;

    if (auth.user.role === 'CASHIER' && data.items.some((i) => i.discountPercent > 10)) {
      return NextResponse.json(
        { error: 'Cashier discount cannot exceed 10%. Ask Store Manager to approve higher discounts.' },
        { status: 400 }
      );
    }

    const rawIdemKey = data.idempotencyKey
      ? `pos-${createHash('sha256')
          .update(`${scope.storeId}:${auth.user.userId}:${data.idempotencyKey}`)
          .digest('hex')
          .slice(0, 48)}`
      : `pos-${createHash('sha256')
          .update(`${scope.storeId}:${auth.user.userId}:${Date.now()}:${Math.random()}`)
          .digest('hex')
          .slice(0, 48)}`;
    const idempotencyKey = rawIdemKey;

    const existing = await prisma.sale.findUnique({
      where: {
        storeId_idempotencyKey: {
          storeId: scope.storeId!,
          idempotencyKey,
        },
      },
      include: { items: true, payments: true },
    });
    if (existing) {
      return NextResponse.json({ sale: existing, deduplicated: true }, { status: 200 });
    }

    const store = await prisma.store.findUnique({ where: { id: scope.storeId! } });
    if (!store) {
      return NextResponse.json({ error: 'Store not found' }, { status: 404 });
    }
    if (store.type !== 'RETAIL') {
      return NextResponse.json(
        { error: 'Forbidden: Counter POS Sales is disabled for warehouse locations' },
        { status: 403 }
      );
    }

    const sale = await prisma.$transaction(async (tx) => {
      // Optional inline customer upsert scoped strictly to this store
      let resolvedCustomerId = data.customerId || null;
      if (!resolvedCustomerId && data.customerName && data.customerMobile) {
        const customer = await tx.customer.upsert({
          where: {
            storeId_mobile: {
              storeId: scope.storeId!,
              mobile: data.customerMobile.trim(),
            },
          },
          update: { name: data.customerName.trim() },
          create: {
            storeId: scope.storeId!,
            name: data.customerName.trim(),
            mobile: data.customerMobile.trim(),
          },
        });
        resolvedCustomerId = customer.id;
      }

      let resolvedDoctorId: string | null = data.doctorId || null;
      let resolvedDoctorName = data.doctorName?.trim() || null;
      if (resolvedDoctorId) {
        const doc = await tx.doctor.findUnique({ where: { id: resolvedDoctorId } });
        if (!doc || doc.storeId !== scope.storeId!) {
          throw new Error('Selected doctor does not belong to this store');
        }
        resolvedDoctorName = doc.name;
      }

      const productIds = Array.from(new Set(data.items.map((i) => i.productId)));
      const products = await tx.product.findMany({ where: { id: { in: productIds } } });
      const productMap = new Map(products.map((p) => [p.id, p]));

      let subtotal = 0;
      let totalDiscount = 0;
      let totalTax = 0;
      let netPayable = 0;

      const preparedSaleItems: Array<{
        productId: string;
        batchId: string;
        qtyUnits: number;
        mrpPerUnit: number;
        discountPercent: number;
        gstPercent: number;
        taxableAmount: number;
        gstAmount: number;
        lineTotal: number;
        costPerUnitSnapshot: number;
        newBalance: number;
      }> = [];

      const sortedItems = [...data.items].sort((a, b) => a.productId.localeCompare(b.productId));

      for (const item of sortedItems) {
        const product = productMap.get(item.productId);
        if (!product) {
          throw new Error(`Product ${item.productId} not found`);
        }

        // Row-level lock on both store_batch_inventory and batches in deterministic product order
        const lockedBatches = await tx.$queryRaw<
          Array<{
            inventory_id: string;
            batch_id: string;
            batch_number: string;
            expiry_date: Date;
            status: 'ACTIVE' | 'RECALLED';
            is_local_quarantined: boolean;
            qty_available: number;
            mrp_per_pack: string;
            cost_per_unit: string;
          }>
        >`
          SELECT
            sbi.id AS inventory_id,
            sbi.batch_id,
            b.batch_number,
            b.expiry_date,
            b.status,
            sbi.is_local_quarantined,
            sbi.qty_available,
            b.mrp_per_pack::text,
            b.cost_per_unit::text
          FROM store_batch_inventory sbi
          JOIN batches b ON b.id = sbi.batch_id
          WHERE sbi.store_id = ${scope.storeId!}::uuid
            AND sbi.product_id = ${item.productId}::uuid
            AND sbi.qty_available > 0
          ORDER BY b.expiry_date ASC, sbi.id ASC
          FOR UPDATE OF sbi, b
        `;

        const allocations = allocateFefoBatches(
          lockedBatches.map((r) => ({
            batchId: r.batch_id,
            batchNumber: r.batch_number,
            expiryDate: new Date(r.expiry_date),
            status: r.status,
            isLocalQuarantined: Boolean(r.is_local_quarantined),
            qtyAvailable: Number(r.qty_available),
            mrpPerPack: Number(r.mrp_per_pack),
            costPerUnit: Number(r.cost_per_unit),
          })),
          item.qtyUnits,
          { manualBatchId: item.manualBatchId || undefined }
        );

        for (const alloc of allocations) {
          const lineCalc = calculateSaleLine({
            qtyUnits: alloc.qtyUnits,
            unitsPerPack: product.unitsPerPack,
            mrpPerPack: alloc.mrpPerPack,
            discountPercent: item.discountPercent,
            gstPercent: Number(product.gstPercent),
          });

          subtotal = round2(subtotal + lineCalc.grossTotal);
          totalDiscount = round2(totalDiscount + lineCalc.discountAmount);
          totalTax = round2(totalTax + lineCalc.gstAmount);
          netPayable = round2(netPayable + lineCalc.lineTotal);

          const updatedInv = await tx.storeBatchInventory.update({
            where: {
              storeId_batchId: {
                storeId: scope.storeId!,
                batchId: alloc.batchId,
              },
            },
            data: {
              qtyAvailable: { decrement: alloc.qtyUnits },
            },
          });

          if (updatedInv.qtyAvailable < 0) {
            throw new Error(`Negative inventory guard triggered for batch ${alloc.batchNumber}`);
          }

          preparedSaleItems.push({
            productId: item.productId,
            batchId: alloc.batchId,
            qtyUnits: alloc.qtyUnits,
            mrpPerUnit: lineCalc.mrpPerUnit,
            discountPercent: item.discountPercent,
            gstPercent: Number(product.gstPercent),
            taxableAmount: lineCalc.taxableAmount,
            gstAmount: lineCalc.gstAmount,
            lineTotal: lineCalc.lineTotal,
            costPerUnitSnapshot: alloc.costPerUnit,
            newBalance: updatedInv.qtyAvailable,
          });
        }
      }

      const roundedTotals = calculateInvoiceRoundOff(netPayable);
      const totalPaid = round2(data.payments.reduce((sum, p) => sum + p.amount, 0));

      if (Math.abs(totalPaid - roundedTotals.netPayable) > 0.01) {
        throw new Error(
          `Payment total (₹${totalPaid.toFixed(2)}) must match rounded Net Payable (₹${roundedTotals.netPayable.toFixed(2)})`
        );
      }

      const paymentStatus = 'PAID' as const;

      const lockedStore = await tx.$queryRaw<Array<{ next_bill_seq: number }>>`
        SELECT next_bill_seq FROM stores WHERE id = ${scope.storeId!}::uuid FOR UPDATE
      `;
      const seq = Number(lockedStore[0]?.next_bill_seq ?? 1);
      await tx.store.update({
        where: { id: scope.storeId! },
        data: { nextBillSeq: seq + 1 },
      });
      const billNumber = `INV-${store.code}-${String(seq).padStart(5, '0')}`;

      const createdSale = await tx.sale.create({
        data: {
          billNumber,
          storeId: scope.storeId!,
          customerId: resolvedCustomerId,
          doctorId: resolvedDoctorId,
          doctorName: resolvedDoctorName,
          counterName: data.counterName,
          subtotal,
          discountAmount: totalDiscount,
          taxAmount: totalTax,
          roundOff: roundedTotals.roundOff,
          netPayable: roundedTotals.netPayable,
          paidAmount: totalPaid,
          paymentStatus,
          idempotencyKey,
          createdByUserId: auth.user.userId,
        },
      });

      for (const si of preparedSaleItems) {
        await tx.saleItem.create({
          data: {
            saleId: createdSale.id,
            productId: si.productId,
            batchId: si.batchId,
            qtyUnits: si.qtyUnits,
            mrpPerUnit: si.mrpPerUnit,
            discountPercent: si.discountPercent,
            gstPercent: si.gstPercent,
            taxableAmount: si.taxableAmount,
            gstAmount: si.gstAmount,
            lineTotal: si.lineTotal,
            costPerUnitSnapshot: si.costPerUnitSnapshot,
          },
        });

        await tx.stockLedger.create({
          data: {
            storeId: scope.storeId!,
            productId: si.productId,
            batchId: si.batchId,
            movementType: 'SALE_OUT',
            qtyDelta: -si.qtyUnits,
            balanceAfter: si.newBalance,
            referenceType: 'SALE',
            referenceId: createdSale.id,
            notes: `POS Bill ${billNumber}`,
            createdByUserId: auth.user.userId,
          },
        });
      }

      await tx.salePayment.createMany({
        data: data.payments.map((p) => ({
          saleId: createdSale.id,
          storeId: scope.storeId!,
          method: p.method,
          amount: round2(p.amount),
          referenceNo: p.referenceNo || null,
          recordedByUserId: auth.user.userId,
        })),
      });

      return tx.sale.findUnique({
        where: { id: createdSale.id },
        include: {
          store: true,
          customer: true,
          doctor: true,
          createdBy: { select: { id: true, name: true } },
          items: { include: { product: true, batch: true } },
          payments: true,
        },
      });
    });

    logDbMutation({
      action: 'SALE_BILLED',
      actor: auth.user.email,
      role: auth.user.role,
      store: sale?.store.code ?? scope.storeId,
      table: 'sales',
      recordId: sale?.id,
      details: {
        billNo: sale?.billNumber,
        net: sale ? Number(sale.netPayable).toFixed(2) : undefined,
        items: sale?.items.length,
        ledger: 'SALE_OUT',
      },
    });

    return NextResponse.json({ sale }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Checkout failed';
    console.error('POS sale error:', err);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
