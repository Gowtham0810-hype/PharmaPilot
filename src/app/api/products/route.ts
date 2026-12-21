import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession } from '@/lib/auth';
import { formatZodError } from '@/lib/validation';
import { logDbMutation } from '@/lib/audit-log';
import { mapPrismaError, normalizeBarcode } from '@/lib/db-errors';

export const dynamic = 'force-dynamic';

const createProductSchema = z.object({
  sku: z.string().min(2).max(40).trim(),
  name: z.string().min(2).trim(),
  brand: z.string().min(1).trim(),
  genericComposition: z.string().min(1).trim(),
  strength: z.string().min(1).max(80).trim(),
  dosageForm: z.string().min(1).max(40).trim().default('Tablet'),
  category: z.string().min(1).trim(),
  scheduleType: z.string().default('OTC'),
  hsnCode: z.string().max(20).optional().nullable(),
  packLabel: z.string().min(1).trim(),
  unitsPerPack: z.coerce.number().int().positive(),
  baseUnitName: z.string().min(1).default('Tablet'),
  mrpPerPack: z.coerce.number().nonnegative(),
  defaultPtrPerPack: z.coerce.number().nonnegative(),
  gstPercent: z.coerce.number().min(0).max(28),
  barcode: z.string().max(64).optional().nullable(),
});

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const q = req.nextUrl.searchParams.get('q')?.trim() || '';

  const products = await prisma.product.findMany({
    where: q
      ? {
          isActive: true,
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { genericComposition: { contains: q, mode: 'insensitive' } },
            { sku: { contains: q, mode: 'insensitive' } },
            { brand: { contains: q, mode: 'insensitive' } },
            { barcode: { contains: q, mode: 'insensitive' } },
          ],
        }
      : { isActive: true },
    orderBy: { name: 'asc' },
  });

  // Hide wholesale PTR cost completely from cashiers
  const sanitized =
    auth.user.role === 'CASHIER'
      ? products.map(({ defaultPtrPerPack: _ptr, ...rest }) => rest)
      : products;

  return NextResponse.json({ products: sanitized });
}

export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  // Global product catalog is restricted strictly to CENTRAL_ADMIN
  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN']);
  if (roleErr) return roleErr;

  try {
    const body = await req.json();
    const parsed = createProductSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: `Validation failed: ${formatZodError(parsed.error)}` },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const skuUpper = data.sku.toUpperCase();
    const existing = await prisma.product.findUnique({ where: { sku: skuUpper } });
    if (existing) {
      return NextResponse.json({ error: `SKU "${skuUpper}" already exists` }, { status: 409 });
    }

    const cleanBarcode = normalizeBarcode(data.barcode);
    if (cleanBarcode) {
      const dupBarcode = await prisma.product.findFirst({
        where: { barcode: { equals: cleanBarcode, mode: 'insensitive' } },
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

    const product = await prisma.$transaction(async (tx) => {
      const created = await tx.product.create({
        data: {
          sku: skuUpper,
          name: data.name,
          brand: data.brand,
          genericComposition: data.genericComposition,
          strength: data.strength,
          dosageForm: data.dosageForm,
          category: data.category,
          scheduleType: data.scheduleType,
          hsnCode: data.hsnCode || null,
          packLabel: data.packLabel,
          unitsPerPack: data.unitsPerPack,
          baseUnitName: data.baseUnitName,
          mrpPerPack: data.mrpPerPack,
          defaultPtrPerPack: data.defaultPtrPerPack,
          gstPercent: data.gstPercent,
          barcode: cleanBarcode,
        },
      });

      const retailStores = await tx.store.findMany({ where: { type: 'RETAIL', isActive: true } });
      if (retailStores.length > 0) {
        await tx.storeProductSetting.createMany({
          data: retailStores.map((s) => ({
            storeId: s.id,
            productId: created.id,
            minQtyUnits: data.unitsPerPack * 3,
            maxQtyUnits: data.unitsPerPack * 15,
          })),
          skipDuplicates: true,
        });
      }

      return created;
    });

    logDbMutation({
      action: 'PRODUCT_CREATED',
      actor: auth.user.email,
      role: auth.user.role,
      store: 'GLOBAL',
      table: 'products',
      recordId: product.id,
      details: { sku: product.sku, name: product.name, mrp: Number(product.mrpPerPack) },
    });

    return NextResponse.json({ product }, { status: 201 });
  } catch (err) {
    const mapped = mapPrismaError(err, 'Product creation failed');
    if (mapped) return mapped;
    console.error('Create product error:', err);
    return NextResponse.json({ error: 'Failed to create product' }, { status: 500 });
  }
}
