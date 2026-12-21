import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';

type DbLike = Prisma.TransactionClient | {
  batch: { findFirst: Function };
  purchaseOrderItem: { findFirst: Function };
  purchaseItem: { findFirst: Function };
  saleItem: { findFirst: Function };
  stockTransferItem: { findFirst: Function };
  stockLedger: { findFirst: Function };
  storeBatchInventory: { findFirst: Function };
};

export function normalizeBarcode(raw?: string | null): string | null {
  const trimmed = raw?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Checks whether a product already has any operational or inventory history
 * across batches, PO lines, GRN lines, sales, transfers, ledger rows, or store inventory.
 */
export async function productHasHistory(db: DbLike, productId: string): Promise<boolean> {
  const [batch, poItem, grnItem, saleItem, transferItem, ledger, inv] = await Promise.all([
    db.batch.findFirst({ where: { productId }, select: { id: true } }),
    db.purchaseOrderItem.findFirst({ where: { productId }, select: { id: true } }),
    db.purchaseItem.findFirst({ where: { productId }, select: { id: true } }),
    db.saleItem.findFirst({ where: { productId }, select: { id: true } }),
    db.stockTransferItem.findFirst({ where: { productId }, select: { id: true } }),
    db.stockLedger.findFirst({ where: { productId }, select: { id: true } }),
    db.storeBatchInventory.findFirst({ where: { productId }, select: { id: true } }),
  ]);

  return Boolean(batch || poItem || grnItem || saleItem || transferItem || ledger || inv);
}

/**
 * Shared Prisma DB error mapper:
 * - P2002 (unique constraint violation) -> 409 Conflict
 * - P2003 (foreign key violation) -> 400 Bad Request with readable reference name
 * - P2025 (record not found) -> 404 Not Found
 */
export function mapPrismaError(err: unknown, contextLabel?: string): NextResponse | null {
  if (typeof err !== 'object' || err === null || !('code' in err)) {
    return null;
  }

  const code = String((err as { code?: unknown }).code);
  const meta =
    'meta' in err && typeof (err as { meta?: unknown }).meta === 'object' && (err as { meta?: unknown }).meta !== null
      ? ((err as { meta: Record<string, unknown> }).meta)
      : {};

  if (code === 'P2002') {
    const rawTarget = meta.target;
    const fields = Array.isArray(rawTarget)
      ? rawTarget.map(String).join(', ')
      : typeof rawTarget === 'string'
      ? rawTarget
      : '';
    const detail = fields ? ` (${fields})` : '';
    const label = contextLabel ? `${contextLabel}: ` : '';
    return NextResponse.json(
      { error: `${label}Duplicate value violates unique constraint${detail}` },
      { status: 409 }
    );
  }

  if (code === 'P2003') {
    const rawField = String(meta.field_name ?? meta.constraint ?? '');
    let entity = 'referenced record';
    if (rawField.includes('product')) entity = 'product';
    else if (rawField.includes('store')) entity = 'store';
    else if (rawField.includes('supplier')) entity = 'distributor / supplier';
    else if (rawField.includes('batch')) entity = 'batch';
    else if (rawField.includes('customer')) entity = 'customer';
    else if (rawField.includes('doctor')) entity = 'doctor';

    const label = contextLabel ? `${contextLabel}: ` : '';
    return NextResponse.json(
      { error: `${label}Invalid ${entity} reference (record does not exist)` },
      { status: 400 }
    );
  }

  if (code === 'P2025') {
    return NextResponse.json(
      { error: contextLabel ? `${contextLabel}: Record not found` : 'Record not found' },
      { status: 404 }
    );
  }

  return null;
}
