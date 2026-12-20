import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireSession, resolveStoreScope } from '@/lib/auth';
import {
  getIstChartLabel,
  getIstDateKey,
  getIstDayStartUtc,
  isBatchExpired,
  round2,
} from '@/lib/pharmacy-math';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const requestedStoreId = req.nextUrl.searchParams.get('storeId');
  const scope = resolveStoreScope(auth.user, requestedStoreId);
  if (scope.error) return scope.error;

  const isCashier = auth.user.role === 'CASHIER';

  const now = new Date();
  const startOfToday = getIstDayStartUtc(now);
  const sevenDaysAgo = new Date(startOfToday.getTime() - 6 * 24 * 60 * 60 * 1000);
  const thirtyDaysAgo = new Date(startOfToday.getTime() - 29 * 24 * 60 * 60 * 1000);
  const ninetyDaysAhead = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);

  const storeFilter = scope.storeId ? { storeId: scope.storeId } : {};

  // Dedicated Cashier Shift View: zero store finances, zero procurement, zero logistics
  if (isCashier) {
    const [ownTodaySales, ownTodayPayments, storeInventoryRows, storeProducts, shortbookPending] =
      await Promise.all([
        prisma.sale.findMany({
          where: {
            ...storeFilter,
            createdByUserId: auth.user.userId,
            createdAt: { gte: startOfToday },
          },
          select: { id: true, netPayable: true },
        }),
        prisma.salePayment.findMany({
          where: {
            ...storeFilter,
            paidAt: { gte: startOfToday },
            sale: { createdByUserId: auth.user.userId },
          },
          select: { method: true, amount: true },
        }),
        prisma.storeBatchInventory.findMany({
          where: { ...storeFilter, qtyAvailable: { gt: 0 } },
          include: {
            product: { select: { id: true, sku: true, name: true, baseUnitName: true } },
            batch: { select: { batchNumber: true, expiryDate: true, status: true } },
          },
        }),
        prisma.storeProductSetting.findMany({
          where: storeFilter,
          include: {
            product: { select: { id: true, sku: true, name: true, baseUnitName: true } },
          },
        }),
        prisma.shortbookEntry.count({
          where: { ...storeFilter, status: 'PENDING' },
        }),
      ]);

    const salesToday = round2(ownTodaySales.reduce((sum, s) => sum + Number(s.netPayable), 0));
    const payTotals: Record<string, number> = { CASH: 0, UPI: 0 };
    for (const pm of ownTodayPayments) {
      if (pm.method === 'CASH' || pm.method === 'UPI') {
        payTotals[pm.method] = round2((payTotals[pm.method] ?? 0) + Number(pm.amount));
      }
    }
    const paymentBreakdown = Object.entries(payTotals)
      .map(([method, amount]) => ({ method, amount }))
      .filter((x) => x.amount > 0);

    const sellableByProduct = new Map<string, number>();
    const recalledBatches: Array<{ productName: string; batchNumber: string; qtyAvailable: number }> = [];
    for (const inv of storeInventoryRows) {
      if (inv.batch.status === 'RECALLED') {
        recalledBatches.push({
          productName: inv.product.name,
          batchNumber: inv.batch.batchNumber,
          qtyAvailable: inv.qtyAvailable,
        });
        continue;
      }
      if (!inv.isLocalQuarantined && !isBatchExpired(inv.batch.expiryDate, now)) {
        sellableByProduct.set(
          inv.productId,
          (sellableByProduct.get(inv.productId) ?? 0) + inv.qtyAvailable
        );
      }
    }

    const outOfStockItems = storeProducts
      .filter((cfg) => (sellableByProduct.get(cfg.productId) ?? 0) === 0)
      .map((cfg) => ({
        productId: cfg.productId,
        sku: cfg.product.sku,
        productName: cfg.product.name,
        baseUnitName: cfg.product.baseUnitName,
      }));

    return NextResponse.json({
      scopeStoreId: scope.storeId,
      role: auth.user.role,
      kpis: {
        salesToday,
        billsTodayCount: ownTodaySales.length,
        recalledCount: recalledBatches.length,
        shortageCount: outOfStockItems.length,
        shortbookPending,
      },
      paymentBreakdown,
      outOfStockItems,
      recalledBatches,
      dailyTrend: [],
    });
  }

  const scopedStore = scope.storeId
    ? await prisma.store.findUnique({
        where: { id: scope.storeId },
        select: { id: true, code: true, name: true, type: true },
      })
    : null;

  // Dedicated Warehouse Operations View (zero retail sales, zero customers, zero shortbook)
  if (scopedStore?.type === 'WAREHOUSE') {
    const whId = scopedStore.id;
    const [whPurchases30d, whPurchasesDue, whInventoryRows, whTransfers, whSettings] =
      await Promise.all([
        prisma.purchase.findMany({
          where: { storeId: whId, createdAt: { gte: thirtyDaysAgo } },
          select: { netPayable: true, createdAt: true },
        }),
        prisma.purchase.findMany({
          where: { storeId: whId, paymentStatus: { in: ['DUE', 'PARTIAL'] } },
          select: { netPayable: true, paidAmount: true },
        }),
        prisma.storeBatchInventory.findMany({
          where: { storeId: whId, qtyAvailable: { gt: 0 } },
          include: {
            product: true,
            batch: true,
          },
        }),
        prisma.stockTransfer.findMany({
          where: {
            OR: [{ fromStoreId: whId }, { toStoreId: whId }],
          },
          include: {
            fromStore: { select: { id: true, code: true, name: true } },
            toStore: { select: { id: true, code: true, name: true } },
            items: { include: { product: { select: { id: true, sku: true, name: true } }, batch: { select: { batchNumber: true } } } },
          },
          orderBy: { requestedAt: 'asc' },
        }),
        prisma.storeProductSetting.findMany({
          where: { storeId: whId },
          include: {
            product: { select: { id: true, sku: true, name: true, baseUnitName: true } },
          },
        }),
      ]);

    const purchases30dTotal = round2(whPurchases30d.reduce((s, p) => s + Number(p.netPayable), 0));
    const needToPay = round2(
      whPurchasesDue.reduce(
        (s, p) => s + Math.max(0, Number(p.netPayable) - Number(p.paidAmount)),
        0
      )
    );

    let activeStockCostValue = 0;
    let activeStockMrpValue = 0;
    let activeSellableUnits = 0;
    let expiredWorthPtr = 0;
    let expiredCount = 0;
    let expiredUnits = 0;
    let nearExpiryCount = 0;
    let recalledCount = 0;
    const stockByProduct = new Map<string, number>();
    const expiringSoonList: Array<{
      storeCode: string;
      productName: string;
      batchNumber: string;
      expiryDate: string;
      qtyAvailable: number;
      status: string;
    }> = [];

    for (const inv of whInventoryRows) {
      const expired = isBatchExpired(inv.batch.expiryDate, now);
      const costVal = inv.qtyAvailable * Number(inv.batch.costPerUnit);
      const mrpVal = inv.qtyAvailable * (Number(inv.batch.mrpPerPack) / inv.product.unitsPerPack);

      if (inv.batch.status === 'RECALLED' || inv.isLocalQuarantined) {
        recalledCount += 1;
      } else if (expired) {
        expiredCount += 1;
        expiredUnits += inv.qtyAvailable;
        expiredWorthPtr += costVal;
      } else {
        activeSellableUnits += inv.qtyAvailable;
        activeStockCostValue += costVal;
        activeStockMrpValue += mrpVal;
        stockByProduct.set(
          inv.productId,
          (stockByProduct.get(inv.productId) ?? 0) + inv.qtyAvailable
        );
        if (inv.batch.expiryDate <= ninetyDaysAhead) {
          nearExpiryCount += 1;
          expiringSoonList.push({
            storeCode: scopedStore.code,
            productName: inv.product.name,
            batchNumber: inv.batch.batchNumber,
            expiryDate: inv.batch.expiryDate.toISOString().slice(0, 10),
            qtyAvailable: inv.qtyAvailable,
            status: 'NEAR_EXPIRY',
          });
        }
      }
    }
    expiringSoonList.sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));

    const shortages = whSettings
      .map((cfg) => {
        const available = stockByProduct.get(cfg.productId) ?? 0;
        return {
          storeId: whId,
          storeCode: scopedStore.code,
          storeName: scopedStore.name,
          productId: cfg.productId,
          sku: cfg.product.sku,
          productName: cfg.product.name,
          baseUnitName: cfg.product.baseUnitName,
          availableUnits: available,
          minQtyUnits: cfg.minQtyUnits,
          maxQtyUnits: cfg.maxQtyUnits,
          suggestedReorderUnits: Math.max(0, cfg.maxQtyUnits - available),
        };
      })
      .filter((s) => s.availableUnits < s.minQtyUnits);

    const pendingApprovals = whTransfers.filter(
      (t) => t.fromStoreId === whId && t.status === 'REQUESTED'
    );
    const awaitingDispatch = whTransfers.filter(
      (t) => t.fromStoreId === whId && t.status === 'APPROVED'
    );
    const inTransitOutgoing = whTransfers.filter(
      (t) => t.fromStoreId === whId && t.status === 'IN_TRANSIT'
    );
    const inTransitIncoming = whTransfers.filter(
      (t) => t.toStoreId === whId && t.status === 'IN_TRANSIT'
    );

    const oldestPendingAt = pendingApprovals[0]?.requestedAt ?? null;
    const oldestPendingHours = oldestPendingAt
      ? Math.max(0, Math.round((now.getTime() - oldestPendingAt.getTime()) / 3600000))
      : null;

    const outgoingUnits = inTransitOutgoing.reduce(
      (s, t) => s + t.items.reduce((s2, i) => s2 + i.qtyDispatchedUnits, 0),
      0
    );
    const incomingUnits = inTransitIncoming.reduce(
      (s, t) => s + t.items.reduce((s2, i) => s2 + i.qtyDispatchedUnits, 0),
      0
    );

    // Most requested products by retail stores from warehouse (30D)
    const demandMap = new Map<
      string,
      { productId: string; sku: string; productName: string; requestCount: number; totalRequestedUnits: number }
    >();
    for (const t of whTransfers) {
      if (t.fromStoreId !== whId || t.requestedAt < thirtyDaysAgo) continue;
      for (const it of t.items) {
        const cur = demandMap.get(it.productId) ?? {
          productId: it.productId,
          sku: it.product.sku,
          productName: it.product.name,
          requestCount: 0,
          totalRequestedUnits: 0,
        };
        cur.requestCount += 1;
        cur.totalRequestedUnits += it.qtyRequestedUnits;
        demandMap.set(it.productId, cur);
      }
    }
    const mostRequestedProducts = Array.from(demandMap.values())
      .sort((a, b) => b.totalRequestedUnits - a.totalRequestedUnits)
      .slice(0, 6);

    const whTrendMap = new Map<
      string,
      { date: string; purchases: number; transfersOutUnits: number }
    >();
    for (let i = 13; i >= 0; i--) {
      const d = new Date(startOfToday.getTime() - i * 86400000);
      const key = getIstDateKey(d);
      const label = getIstChartLabel(key);
      whTrendMap.set(key, { date: label, purchases: 0, transfersOutUnits: 0 });
    }
    for (const p of whPurchases30d) {
      const key = getIstDateKey(p.createdAt);
      const row = whTrendMap.get(key);
      if (row) row.purchases = round2(row.purchases + Number(p.netPayable));
    }
    for (const t of whTransfers) {
      if (t.fromStoreId !== whId || !t.dispatchedAt) continue;
      const key = getIstDateKey(t.dispatchedAt);
      const row = whTrendMap.get(key);
      if (row) {
        row.transfersOutUnits += t.items.reduce((s, i) => s + i.qtyDispatchedUnits, 0);
      }
    }

    const formatQueueRow = (t: (typeof whTransfers)[number]) => ({
      id: t.id,
      transferNumber: t.transferNumber,
      status: t.status,
      requestedAt: t.requestedAt.toISOString(),
      fromStore: t.fromStore,
      toStore: t.toStore,
      totalRequestedUnits: t.items.reduce((s, i) => s + i.qtyRequestedUnits, 0),
      totalDispatchedUnits: t.items.reduce((s, i) => s + i.qtyDispatchedUnits, 0),
      items: t.items.map((it) => ({
        id: it.id,
        productName: it.product.name,
        qtyRequestedUnits: it.qtyRequestedUnits,
        qtyDispatchedUnits: it.qtyDispatchedUnits,
        batchNumber: it.batch?.batchNumber || null,
      })),
    });

    return NextResponse.json({
      mode: 'WAREHOUSE',
      scopeStoreId: whId,
      storeCode: scopedStore.code,
      storeName: scopedStore.name,
      role: auth.user.role,
      kpis: {
        purchases30d: purchases30dTotal,
        needToPay,
        activeStockCostValue: round2(activeStockCostValue),
        activeStockMrpValue: round2(activeStockMrpValue),
        activeSellableUnits,
        expiredWorthPtr: round2(expiredWorthPtr),
        expiredCount,
        expiredUnits,
        nearExpiryCount,
        recalledCount,
        pendingApprovalCount: pendingApprovals.length,
        oldestPendingHours,
        awaitingDispatchCount: awaitingDispatch.length,
        inTransitOutgoingCount: inTransitOutgoing.length,
        inTransitOutgoingUnits: outgoingUnits,
        inTransitIncomingCount: inTransitIncoming.length,
        inTransitIncomingUnits: incomingUnits,
        shortageCount: shortages.length,
      },
      transferQueue: [...pendingApprovals, ...awaitingDispatch].map(formatQueueRow),
      inTransitOutgoingTransfers: inTransitOutgoing.map(formatQueueRow),
      inTransitIncomingTransfers: inTransitIncoming.map(formatQueueRow),
      mostRequestedProducts,
      dailyTrend: Array.from(whTrendMap.values()),
      expiringSoonList: expiringSoonList.slice(0, 20),
      shortages: shortages.slice(0, 30),
    });
  }

  const [
    stores,
    sales30d,
    purchases30d,
    payments30d,
    allPurchasesDue,
    inventoryRows,
    inTransitTransfers,
    settings,
    shortbookPending,
  ] = await Promise.all([
    prisma.store.findMany({
      where: scope.storeId ? { id: scope.storeId } : { isActive: true },
      orderBy: [{ type: 'asc' }, { code: 'asc' }],
    }),
    prisma.sale.findMany({
      where: { ...storeFilter, createdAt: { gte: thirtyDaysAgo } },
      include: { items: true },
    }),
    isCashier
      ? Promise.resolve([])
      : prisma.purchase.findMany({
          where: { ...storeFilter, createdAt: { gte: thirtyDaysAgo } },
        }),
    prisma.salePayment.findMany({
      where: { ...storeFilter, paidAt: { gte: thirtyDaysAgo } },
      select: { method: true, amount: true },
    }),
    isCashier
      ? Promise.resolve([])
      : prisma.purchase.findMany({
          where: { ...storeFilter, paymentStatus: { in: ['DUE', 'PARTIAL'] } },
        }),
    prisma.storeBatchInventory.findMany({
      where: { ...storeFilter, qtyAvailable: { gt: 0 } },
      include: {
        store: { select: { id: true, code: true, name: true, type: true } },
        product: true,
        batch: true,
      },
    }),
    prisma.stockTransfer.findMany({
      where: {
        status: 'IN_TRANSIT',
        ...(scope.storeId
          ? { OR: [{ fromStoreId: scope.storeId }, { toStoreId: scope.storeId }] }
          : {}),
      },
      include: {
        fromStore: { select: { code: true, name: true } },
        toStore: { select: { code: true, name: true } },
        items: { include: { product: true, batch: true } },
      },
    }),
    prisma.storeProductSetting.findMany({
      where: scope.storeId ? { storeId: scope.storeId } : {},
      include: {
        store: { select: { id: true, code: true, name: true, type: true } },
        product: { select: { id: true, sku: true, name: true, baseUnitName: true } },
      },
    }),
    prisma.shortbookEntry.count({
      where: { ...storeFilter, status: 'PENDING' },
    }),
  ]);

  let salesToday = 0;
  let sales7d = 0;
  let sales30dTotal = 0;
  let margin30d = 0;

  for (const s of sales30d) {
    const net = Number(s.netPayable);
    sales30dTotal += net;
    if (s.createdAt >= sevenDaysAgo) sales7d += net;
    if (s.createdAt >= startOfToday) salesToday += net;

    if (!isCashier) {
      for (const item of s.items) {
        const revenueExclTax = Number(item.taxableAmount);
        const cost = Number(item.costPerUnitSnapshot) * item.qtyUnits;
        margin30d += revenueExclTax - cost;
      }
    }
  }

  let purchases30dTotal = 0;
  for (const p of purchases30d) {
    purchases30dTotal += Number(p.netPayable);
  }

  const needToPay = allPurchasesDue.reduce(
    (sum, p) => sum + Math.max(0, Number(p.netPayable) - Number(p.paidAmount)),
    0
  );

  let activeStockCostValue = 0;
  let activeStockMrpValue = 0;
  let activeSellableUnits = 0;
  let expiredWorthPtr = 0;
  let expiredCount = 0;
  let expiredUnits = 0;
  let nearExpiryCount = 0;
  let recalledCount = 0;
  const expiringSoonList: Array<{
    storeCode: string;
    productName: string;
    batchNumber: string;
    expiryDate: string;
    qtyAvailable: number;
    status: string;
  }> = [];

  const stockByStoreProduct = new Map<string, number>();

  for (const inv of inventoryRows) {
    const key = `${inv.storeId}:${inv.productId}`;
    const expired = isBatchExpired(inv.batch.expiryDate, now);
    const costVal = inv.qtyAvailable * Number(inv.batch.costPerUnit);
    const mrpPerUnit = Number(inv.batch.mrpPerPack) / inv.product.unitsPerPack;
    const mrpVal = inv.qtyAvailable * mrpPerUnit;

    if (inv.batch.status === 'RECALLED' || inv.isLocalQuarantined) {
      recalledCount += 1;
    } else if (expired) {
      expiredCount += 1;
      expiredUnits += inv.qtyAvailable;
      expiredWorthPtr += costVal;
    } else {
      activeSellableUnits += inv.qtyAvailable;
      activeStockCostValue += costVal;
      activeStockMrpValue += mrpVal;
      stockByStoreProduct.set(key, (stockByStoreProduct.get(key) ?? 0) + inv.qtyAvailable);

      if (inv.batch.expiryDate <= ninetyDaysAhead) {
        nearExpiryCount += 1;
        expiringSoonList.push({
          storeCode: inv.store.code,
          productName: inv.product.name,
          batchNumber: inv.batch.batchNumber,
          expiryDate: inv.batch.expiryDate.toISOString().slice(0, 10),
          qtyAvailable: inv.qtyAvailable,
          status: 'NEAR_EXPIRY',
        });
      }
    }
  }

  expiringSoonList.sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));

  const shortages = settings
    .map((cfg) => {
      const available = stockByStoreProduct.get(`${cfg.storeId}:${cfg.productId}`) ?? 0;
      return {
        storeId: cfg.storeId,
        storeCode: cfg.store.code,
        storeName: cfg.store.name,
        productId: cfg.productId,
        sku: cfg.product.sku,
        productName: cfg.product.name,
        baseUnitName: cfg.product.baseUnitName,
        availableUnits: available,
        minQtyUnits: cfg.minQtyUnits,
        maxQtyUnits: cfg.maxQtyUnits,
        suggestedReorderUnits: Math.max(0, cfg.maxQtyUnits - available),
      };
    })
    .filter((s) => s.availableUnits < s.minQtyUnits);

  const inTransitUnits = inTransitTransfers.reduce(
    (sum, t) => sum + t.items.reduce((s2, i) => s2 + i.qtyDispatchedUnits, 0),
    0
  );

  const storeBreakdown = stores.map((st) => {
    const stSales30d = sales30d
      .filter((s) => s.storeId === st.id)
      .reduce((acc, s) => acc + Number(s.netPayable), 0);
    const stStockCost = isCashier
      ? null
      : round2(
          inventoryRows
            .filter(
              (inv) =>
                inv.storeId === st.id &&
                inv.batch.status === 'ACTIVE' &&
                !inv.isLocalQuarantined &&
                !isBatchExpired(inv.batch.expiryDate, now)
            )
            .reduce((acc, inv) => acc + inv.qtyAvailable * Number(inv.batch.costPerUnit), 0)
        );
    const stStockMrp = round2(
      inventoryRows
        .filter(
          (inv) =>
            inv.storeId === st.id &&
            inv.batch.status === 'ACTIVE' &&
            !inv.isLocalQuarantined &&
            !isBatchExpired(inv.batch.expiryDate, now)
        )
        .reduce(
          (acc, inv) =>
            acc + inv.qtyAvailable * (Number(inv.batch.mrpPerPack) / inv.product.unitsPerPack),
          0
        )
    );
    const stShortages = shortages.filter((sh) => sh.storeId === st.id).length;

    return {
      storeId: st.id,
      code: st.code,
      name: st.name,
      type: st.type,
      sales30d: round2(stSales30d),
      stockValuePtr: stStockCost,
      stockValueMrp: stStockMrp,
      shortageCount: stShortages,
    };
  });

  const trendMap = new Map<
    string,
    { date: string; sales: number; purchases: number | null }
  >();
  for (let i = 13; i >= 0; i--) {
    const d = new Date(startOfToday.getTime() - i * 86400000);
    const key = getIstDateKey(d);
    const label = getIstChartLabel(key);
    trendMap.set(key, { date: label, sales: 0, purchases: isCashier ? null : 0 });
  }
  for (const s of sales30d) {
    const key = getIstDateKey(s.createdAt);
    const row = trendMap.get(key);
    if (row) row.sales = round2(row.sales + Number(s.netPayable));
  }
  if (!isCashier) {
    for (const p of purchases30d) {
      const key = getIstDateKey(p.createdAt);
      const row = trendMap.get(key);
      if (row && row.purchases !== null) row.purchases = round2(row.purchases + Number(p.netPayable));
    }
  }

  const payTotals: Record<string, number> = { CASH: 0, UPI: 0 };
  for (const pm of payments30d) {
    if (pm.method === 'CASH' || pm.method === 'UPI') {
      payTotals[pm.method] = round2((payTotals[pm.method] ?? 0) + Number(pm.amount));
    }
  }
  const paymentBreakdown = Object.entries(payTotals)
    .map(([method, amount]) => ({ method, amount }))
    .filter((x) => x.amount > 0);

  return NextResponse.json({
    mode: 'RETAIL',
    scopeStoreId: scope.storeId,
    role: auth.user.role,
    kpis: {
      salesToday: round2(salesToday),
      sales7d: round2(sales7d),
      sales30d: round2(sales30dTotal),
      margin30d: isCashier ? null : round2(margin30d),
      purchases30d: isCashier ? null : round2(purchases30dTotal),
      needToPay: isCashier ? null : round2(needToPay),
      activeStockCostValue: isCashier ? null : round2(activeStockCostValue),
      activeStockMrpValue: round2(activeStockMrpValue),
      activeSellableUnits,
      expiredWorthPtr: isCashier ? null : round2(expiredWorthPtr),
      expiredCount,
      expiredUnits,
      nearExpiryCount,
      recalledCount,
      inTransitTransferCount: inTransitTransfers.length,
      inTransitUnits,
      shortageCount: shortages.length,
      shortbookPending,
    },
    dailyTrend: Array.from(trendMap.values()),
    paymentBreakdown,
    expiringSoonList: expiringSoonList.slice(0, 20),
    shortages: shortages.slice(0, 30),
    inTransitTransfers,
    storeBreakdown: auth.user.role === 'CENTRAL_ADMIN' ? storeBreakdown : [],
  });
}
