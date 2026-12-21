import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession } from '@/lib/auth';
import { formatZodError } from '@/lib/validation';
import { logDbMutation } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

const bulkSchema = z.object({
  products: z
    .array(
      z.object({
        sku: z.string().min(2).max(40).trim(),
        name: z.string().min(2).trim(),
        brand: z.string().min(1).trim(),
        genericComposition: z.string().min(1).trim(),
        strength: z.string().max(80).trim().default(''),
        dosageForm: z.string().max(40).trim().default('Tablet'),
        category: z.string().default('General'),
        scheduleType: z.string().default('OTC'),
        hsnCode: z.string().max(20).optional().nullable(),
        packLabel: z.string().min(1).trim(),
        unitsPerPack: z.coerce.number().int().positive(),
        baseUnitName: z.string().default('Tablet'),
        mrpPerPack: z.coerce.number().nonnegative(),
        defaultPtrPerPack: z.coerce.number().nonnegative(),
        gstPercent: z.coerce.number().min(0).max(28),
        barcode: z.string().max(64).optional().nullable(),
      })
    )
    .min(1)
    .max(500),
});

export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN']);
  if (roleErr) return roleErr;

  try {
    const body = await req.json();
    const parsed = bulkSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: `CSV validation failed: ${formatZodError(parsed.error)}` },
        { status: 400 }
      );
    }

    const result = await prisma.$transaction(async (tx) => {
      const retailStores = await tx.store.findMany({ where: { type: 'RETAIL', isActive: true } });
      let createdCount = 0;
      let updatedCount = 0;

      for (const row of parsed.data.products) {
        const skuUpper = row.sku.toUpperCase();
        const existing = await tx.product.findUnique({ where: { sku: skuUpper } });

        const prod = await tx.product.upsert({
          where: { sku: skuUpper },
          update: {
            name: row.name,
            brand: row.brand,
            genericComposition: row.genericComposition,
            strength: row.strength,
            dosageForm: row.dosageForm,
            category: row.category,
            scheduleType: row.scheduleType,
            hsnCode: row.hsnCode || null,
            packLabel: row.packLabel,
            unitsPerPack: row.unitsPerPack,
            baseUnitName: row.baseUnitName,
            mrpPerPack: row.mrpPerPack,
            defaultPtrPerPack: row.defaultPtrPerPack,
            gstPercent: row.gstPercent,
            barcode: row.barcode || null,
          },
          create: {
            sku: skuUpper,
            name: row.name,
            brand: row.brand,
            genericComposition: row.genericComposition,
            strength: row.strength,
            dosageForm: row.dosageForm,
            category: row.category,
            scheduleType: row.scheduleType,
            hsnCode: row.hsnCode || null,
            packLabel: row.packLabel,
            unitsPerPack: row.unitsPerPack,
            baseUnitName: row.baseUnitName,
            mrpPerPack: row.mrpPerPack,
            defaultPtrPerPack: row.defaultPtrPerPack,
            gstPercent: row.gstPercent,
            barcode: row.barcode || null,
          },
        });

        if (existing) updatedCount += 1;
        else createdCount += 1;

        if (retailStores.length > 0) {
          await tx.storeProductSetting.createMany({
            data: retailStores.map((s) => ({
              storeId: s.id,
              productId: prod.id,
              minQtyUnits: row.unitsPerPack * 3,
              maxQtyUnits: row.unitsPerPack * 15,
            })),
            skipDuplicates: true,
          });
        }
      }

      return { createdCount, updatedCount };
    });

    logDbMutation({
      action: 'PRODUCTS_IMPORTED',
      actor: auth.user.email,
      role: auth.user.role,
      store: 'GLOBAL',
      table: 'products',
      details: { created: result.createdCount, updated: result.updatedCount },
    });

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    console.error('Bulk catalog import error:', err);
    return NextResponse.json({ error: 'Failed to import catalog CSV' }, { status: 500 });
  }
}
