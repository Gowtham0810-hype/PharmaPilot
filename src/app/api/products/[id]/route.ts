import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession } from '@/lib/auth';
import { formatZodError } from '@/lib/validation';
import { logDbMutation } from '@/lib/audit-log';
import { mapPrismaError, normalizeBarcode, productHasHistory } from '@/lib/db-errors';

export const dynamic = 'force-dynamic';

const updateProductSchema = z.object({
  name: z.string().min(2).trim().optional(),
  brand: z.string().min(1).trim().optional(),
  genericComposition: z.string().min(1).trim().optional(),
  strength: z.string().min(1).max(80).trim().optional(),
  dosageForm: z.string().min(1).max(40).trim().optional(),
  category: z.string().min(1).trim().optional(),
  scheduleType: z.string().max(20).optional(),
  hsnCode: z.string().max(20).optional().nullable(),
  packLabel: z.string().min(1).trim().optional(),
  unitsPerPack: z.coerce.number().int().positive().optional(),
  baseUnitName: z.string().min(1).max(30).trim().optional(),
  mrpPerPack: z.coerce.number().nonnegative().optional(),
  defaultPtrPerPack: z.coerce.number().nonnegative().optional(),
  gstPercent: z.coerce.number().min(0).max(28).optional(),
  barcode: z.string().max(64).optional().nullable(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN']);
  if (roleErr) return roleErr;

  try {
    const { id } = await params;
    const body = await req.json();
    const parsed = updateProductSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: `Validation failed: ${formatZodError(parsed.error)}` },
        { status: 400 }
      );
    }

    const existing = await prisma.product.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: 'Product not found' }, { status: 404 });
    }

    const packChanged =
      (parsed.data.unitsPerPack !== undefined && parsed.data.unitsPerPack !== existing.unitsPerPack) ||
      (parsed.data.packLabel !== undefined && parsed.data.packLabel !== existing.packLabel) ||
      (parsed.data.baseUnitName !== undefined && parsed.data.baseUnitName !== existing.baseUnitName);

    if (packChanged && (await productHasHistory(prisma, id))) {
      return NextResponse.json(
        {
          error: `Cannot modify unitsPerPack, packLabel, or baseUnitName on ${existing.sku} because it already has batches, PO lines, GRN lines, sales, transfers, ledger rows, or store inventory.`,
        },
        { status: 409 }
      );
    }

    const hasBarcodeField = Object.prototype.hasOwnProperty.call(parsed.data, 'barcode');
    const cleanBarcode = hasBarcodeField ? normalizeBarcode(parsed.data.barcode) : undefined;
    if (cleanBarcode) {
      const dupBarcode = await prisma.product.findFirst({
        where: {
          barcode: { equals: cleanBarcode, mode: 'insensitive' },
          NOT: { id },
        },
        select: { id: true, sku: true, name: true },
      });
      if (dupBarcode) {
        return NextResponse.json(
          {
            error: `Duplicate barcode "${cleanBarcode}" is already assigned to SKU ${dupBarcode.sku} (${dupBarcode.name})`,
          },
          { status: 409 }
        );
      }
    }

    const updated = await prisma.product.update({
      where: { id },
      data: {
        ...parsed.data,
        ...(hasBarcodeField ? { barcode: cleanBarcode ?? null } : {}),
      },
    });

    logDbMutation({
      action: 'PRODUCT_UPDATED',
      actor: auth.user.email,
      role: auth.user.role,
      store: 'GLOBAL',
      table: 'products',
      recordId: updated.id,
      details: { sku: updated.sku, name: updated.name },
    });

    return NextResponse.json({ product: updated });
  } catch (err) {
    const mapped = mapPrismaError(err, 'Product update failed');
    if (mapped) return mapped;
    console.error('Update product error:', err);
    return NextResponse.json({ error: 'Failed to update product' }, { status: 500 });
  }
}
