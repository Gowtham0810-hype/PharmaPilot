import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession } from '@/lib/auth';
import { parseIstDateRange, parsePagination } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN', 'STORE_MANAGER']);
  if (roleErr) return roleErr;

  const sp = req.nextUrl.searchParams;
  const batchId = sp.get('batchId');
  const q = sp.get('q')?.trim() || '';
  const { page, pageSize, skip } = parsePagination(sp, 25);
  const dateFilter = parseIstDateRange(sp.get('dateFrom'), sp.get('dateTo'));
  const isAdmin = auth.user.role === 'CENTRAL_ADMIN';
  const isCashier = auth.user.role === 'CASHIER';

  if (batchId) {
    const batch = await prisma.batch.findUnique({
      where: { id: batchId },
      include: {
        product: true,
        supplier: true,
        recalledBy: { select: { id: true, name: true } },
        originPurchase: {
          include: {
            store: { select: { id: true, code: true, name: true } },
            purchaseOrder: { select: { id: true, poNumber: true } },
          },
        },
        storeInventory: {
          include: {
            store: { select: { id: true, code: true, name: true, type: true } },
            localQuarantinedBy: { select: { id: true, name: true } },
          },
        },
        transferItems: {
          include: {
            transfer: {
              include: {
                fromStore: { select: { id: true, code: true, name: true } },
                toStore: { select: { id: true, code: true, name: true } },
              },
            },
          },
        },
        saleItems: {
          include: {
            sale: {
              include: {
                store: { select: { id: true, code: true, name: true } },
                customer: { select: { id: true, name: true, mobile: true } },
              },
            },
          },
        },
        stockLedger: {
          include: {
            store: { select: { id: true, code: true, name: true } },
            createdBy: { select: { id: true, name: true } },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!batch) {
      return NextResponse.json({ error: 'Batch not found' }, { status: 404 });
    }

    // Store-scoped users cannot inspect batches that never existed at their store
    if (!isAdmin) {
      const hasStorePresence =
        batch.storeInventory.some((inv) => inv.storeId === auth.user.storeId) ||
        batch.stockLedger.some((l) => l.storeId === auth.user.storeId);
      if (!hasStorePresence) {
        return NextResponse.json({ error: 'Batch not found' }, { status: 404 });
      }
    }

    const filteredInventory = isAdmin
      ? batch.storeInventory
      : batch.storeInventory.filter((inv) => inv.storeId === auth.user.storeId);

    const filteredSaleItems = isAdmin
      ? batch.saleItems
      : batch.saleItems.filter((si) => si.sale.storeId === auth.user.storeId);

    const filteredTransfers = isAdmin
      ? batch.transferItems
      : batch.transferItems.filter(
          (ti) =>
            ti.transfer.fromStoreId === auth.user.storeId ||
            ti.transfer.toStoreId === auth.user.storeId
        );

    const filteredLedger = isAdmin
      ? batch.stockLedger
      : batch.stockLedger.filter((l) => l.storeId === auth.user.storeId);

    // Mask origin purchase bill/store if it was received at another store, and strip cost/supplier details for Cashiers
    const ownOrigin = isAdmin || batch.originPurchase.storeId === auth.user.storeId;

    return NextResponse.json({
      trace: {
        ...batch,
        ptrPerPack: isCashier ? null : batch.ptrPerPack,
        costPerUnit: isCashier ? null : batch.costPerUnit,
        supplier: isCashier
          ? { id: batch.supplier.id, name: 'Restricted (Manager/Admin)', gstin: 'RESTRICTED', phone: 'RESTRICTED' }
          : batch.supplier,
        originPurchase: isCashier
          ? {
              grnNumber: 'RESTRICTED',
              supplierBillNo: 'RESTRICTED',
              billDate: batch.originPurchase.billDate,
              store: ownOrigin ? batch.originPurchase.store : { code: 'EXTERNAL', name: 'Other Location' },
              purchaseOrder: null,
            }
          : ownOrigin
          ? batch.originPurchase
          : {
              grnNumber: 'RECEIVED VIA TRANSFER',
              supplierBillNo: 'EXTERNAL LOCATION',
              billDate: batch.originPurchase.billDate,
              store: { code: 'EXTERNAL', name: 'Other Location' },
              purchaseOrder: null,
            },
        storeInventory: filteredInventory,
        transferItems: filteredTransfers,
        saleItems: filteredSaleItems,
        stockLedger: filteredLedger,
      },
    });
  }

  const whereClause = {
    ...(!isAdmin && auth.user.storeId
      ? {
          OR: [
            { storeInventory: { some: { storeId: auth.user.storeId } } },
            { stockLedger: { some: { storeId: auth.user.storeId } } },
          ],
        }
      : {}),
    ...(dateFilter ? { createdAt: dateFilter } : {}),
    ...(q
      ? {
          OR: [
            { batchNumber: { contains: q, mode: 'insensitive' as const } },
            { product: { name: { contains: q, mode: 'insensitive' as const } } },
            ...(!isCashier ? [{ supplier: { name: { contains: q, mode: 'insensitive' as const } } }] : []),
            ...(isAdmin
              ? [{ originPurchase: { grnNumber: { contains: q, mode: 'insensitive' as const } } }]
              : []),
          ],
        }
      : {}),
  };

  const [total, batches] = await Promise.all([
    prisma.batch.count({ where: whereClause }),
    prisma.batch.findMany({
      where: whereClause,
      include: {
        product: { select: { id: true, sku: true, name: true, packLabel: true, baseUnitName: true } },
        supplier: { select: { id: true, name: true } },
        originPurchase: {
          select: { id: true, storeId: true, grnNumber: true, supplierBillNo: true, billDate: true },
        },
        storeInventory: {
          where: !isAdmin && auth.user.storeId ? { storeId: auth.user.storeId } : {},
          include: { store: { select: { id: true, code: true, name: true } } },
        },
      },
      orderBy: { createdAt: 'desc' },
      skip,
      take: pageSize,
    }),
  ]);

  const sanitizedList = batches.map((b) => ({
    ...b,
    ptrPerPack: isCashier ? null : b.ptrPerPack,
    costPerUnit: isCashier ? null : b.costPerUnit,
    supplier: isCashier ? { id: b.supplier.id, name: 'Restricted' } : b.supplier,
    originPurchase:
      !isCashier && (isAdmin || b.originPurchase.storeId === auth.user.storeId)
        ? b.originPurchase
        : {
            id: b.originPurchase.id,
            grnNumber: isCashier ? 'RESTRICTED' : 'TRANSFERRED IN',
            supplierBillNo: 'RESTRICTED',
            billDate: b.originPurchase.billDate,
          },
  }));

  return NextResponse.json({
    batches: sanitizedList,
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  });
}
