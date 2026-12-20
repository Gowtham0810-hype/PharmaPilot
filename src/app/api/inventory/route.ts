import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession, resolveStoreScope } from '@/lib/auth';
import { isBatchExpired } from '@/lib/pharmacy-math';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const crossStore = req.nextUrl.searchParams.get('crossStore') === 'true';
  const requestedStoreId = req.nextUrl.searchParams.get('storeId');
  const productId = req.nextUrl.searchParams.get('productId');
  const q = req.nextUrl.searchParams.get('q')?.trim() || '';

  if (crossStore) {
    const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN', 'STORE_MANAGER']);
    if (roleErr) return roleErr;
    const rows = await prisma.storeBatchInventory.findMany({
      where: {
        qtyAvailable: { gt: 0 },
        isLocalQuarantined: false,
        ...(productId ? { productId } : {}),
        batch: { status: 'ACTIVE' },
      },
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
        batch: { select: { id: true, batchNumber: true, expiryDate: true, status: true } },
      },
      orderBy: [{ store: { code: 'asc' } }, { batch: { expiryDate: 'asc' } }],
    });

    const today = new Date();
    const validRows = rows.filter((r) => !isBatchExpired(r.batch.expiryDate, today));

    // CASHIER: zero store names, zero batch numbers, zero expiry dates, zero costs
    if (auth.user.role === 'CASHIER') {
      const byProduct = new Map<string, number>();
      for (const r of validRows) {
        if (r.storeId === auth.user.storeId) continue;
        byProduct.set(r.productId, (byProduct.get(r.productId) ?? 0) + r.qtyAvailable);
      }
      const availability = Array.from(byProduct.entries()).map(([prodId, totalUnits]) => ({
        productId: prodId,
        hasStockElsewhere: totalUnits > 0,
        totalUnitsElsewhere: totalUnits,
      }));
      return NextResponse.json({ mode: 'CASHIER_SUMMARY', availability });
    }

    // STORE_MANAGER: only storeId, storeCode, storeName, storeType, productId, totalUnits (no batch/expiry/cost)
    if (auth.user.role === 'STORE_MANAGER') {
      const byStoreProd = new Map<
        string,
        {
          storeId: string;
          storeCode: string;
          storeName: string;
          storeType: string;
          productId: string;
          totalUnits: number;
        }
      >();
      for (const r of validRows) {
        const key = `${r.storeId}:${r.productId}`;
        const cur = byStoreProd.get(key);
        if (cur) {
          cur.totalUnits += r.qtyAvailable;
        } else {
          byStoreProd.set(key, {
            storeId: r.store.id,
            storeCode: r.store.code,
            storeName: r.store.name,
            storeType: r.store.type,
            productId: r.productId,
            totalUnits: r.qtyAvailable,
          });
        }
      }
      return NextResponse.json({
        mode: 'MANAGER_AVAILABILITY',
        storeAvailability: Array.from(byStoreProd.values()),
      });
    }

    // CENTRAL_ADMIN: aggregated availability + dispatch batch details (still no wholesale cost)
    const byStoreProd = new Map<
      string,
      {
        storeId: string;
        storeCode: string;
        storeName: string;
        storeType: string;
        productId: string;
        totalUnits: number;
      }
    >();
    for (const r of validRows) {
      const key = `${r.storeId}:${r.productId}`;
      const cur = byStoreProd.get(key);
      if (cur) cur.totalUnits += r.qtyAvailable;
      else {
        byStoreProd.set(key, {
          storeId: r.store.id,
          storeCode: r.store.code,
          storeName: r.store.name,
          storeType: r.store.type,
          productId: r.productId,
          totalUnits: r.qtyAvailable,
        });
      }
    }

    return NextResponse.json({
      mode: 'ADMIN_FULL',
      storeAvailability: Array.from(byStoreProd.values()),
      crossStoreInventory: validRows,
    });
  }

  const scope = resolveStoreScope(auth.user, requestedStoreId);
  if (scope.error) return scope.error;

  const inventory = await prisma.storeBatchInventory.findMany({
    where: {
      ...(scope.storeId ? { storeId: scope.storeId } : {}),
      ...(productId ? { productId } : {}),
      ...(q
        ? {
            OR: [
              { product: { name: { contains: q, mode: 'insensitive' } } },
              { product: { genericComposition: { contains: q, mode: 'insensitive' } } },
              { product: { barcode: { contains: q, mode: 'insensitive' } } },
              { batch: { batchNumber: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    },
    include: {
      store: { select: { id: true, code: true, name: true, type: true } },
      product: true,
      localQuarantinedBy: { select: { id: true, name: true } },
      batch: {
        include: {
          supplier: { select: { id: true, name: true } },
        },
      },
    },
    orderBy: [{ product: { name: 'asc' } }, { batch: { expiryDate: 'asc' } }],
  });

  const now = new Date();
  const nearExpiryCutoff = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);
  const isCashier = auth.user.role === 'CASHIER';

  const enriched = inventory.map((row) => {
    const expired = isBatchExpired(row.batch.expiryDate, now);
    const nearExpiry = !expired && row.batch.expiryDate <= nearExpiryCutoff;
    const isRecalled = row.batch.status === 'RECALLED';
    const isSellable = !isRecalled && !row.isLocalQuarantined && !expired && row.qtyAvailable > 0;

    if (isCashier) {
      return {
        id: row.id,
        productId: row.productId,
        batchId: row.batchId,
        qtyAvailable: row.qtyAvailable,
        isLocalQuarantined: row.isLocalQuarantined,
        localQuarantineNote: row.localQuarantineNote,
        isExpired: expired,
        isNearExpiry: nearExpiry,
        isRecalled,
        isSellable,
        sellableUnits: isSellable ? row.qtyAvailable : 0,
        expiredUnits: expired ? row.qtyAvailable : 0,
        quarantinedUnits: isRecalled || row.isLocalQuarantined ? row.qtyAvailable : 0,
        product: {
          id: row.product.id,
          sku: row.product.sku,
          name: row.product.name,
          brand: row.product.brand,
          genericComposition: row.product.genericComposition,
          strength: row.product.strength,
          dosageForm: row.product.dosageForm,
          scheduleType: row.product.scheduleType,
          packLabel: row.product.packLabel,
          unitsPerPack: row.product.unitsPerPack,
          baseUnitName: row.product.baseUnitName,
          mrpPerPack: row.product.mrpPerPack,
          gstPercent: row.product.gstPercent,
          barcode: row.product.barcode,
        },
        batch: {
          id: row.batch.id,
          batchNumber: row.batch.batchNumber,
          expiryDate: row.batch.expiryDate,
          mrpPerPack: row.batch.mrpPerPack,
          status: row.batch.status,
        },
      };
    }

    return {
      ...row,
      isExpired: expired,
      isNearExpiry: nearExpiry,
      isRecalled,
      isSellable,
      sellableUnits: isSellable ? row.qtyAvailable : 0,
      expiredUnits: expired ? row.qtyAvailable : 0,
      quarantinedUnits: isRecalled || row.isLocalQuarantined ? row.qtyAvailable : 0,
    };
  });

  return NextResponse.json({ inventory: enriched });
}
