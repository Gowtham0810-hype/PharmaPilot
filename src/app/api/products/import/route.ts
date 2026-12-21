import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession } from '@/lib/auth';
import { formatZodError } from '@/lib/validation';
import { logDbMutation } from '@/lib/audit-log';
import { mapPrismaError, normalizeBarcode, productHasHistory } from '@/lib/db-errors';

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
      const rejectedRows: Array<{ row: number; sku: string; reason: string }> = [];
      const seenBarcodesInCsv = new Map<string, string>();

      for (let i = 0; i < parsed.data.products.length; i++) {
        const row = parsed.data.products[i];
        const rowNumber = i + 1;
        const skuUpper = row.sku.toUpperCase();
        const cleanBarcode = normalizeBarcode(row.barcode);

        const existing = await tx.product.findUnique({ where: { sku: skuUpper } });

        // Rule 1: Lock unitsPerPack, packLabel, and baseUnitName once product has history
        if (existing) {
          const packChanged =
            row.unitsPerPack !== existing.unitsPerPack ||
            row.packLabel !== existing.packLabel ||
            row.baseUnitName !== existing.baseUnitName;

          if (packChanged && (await productHasHistory(tx, existing.id))) {
            rejectedRows.push({
              row: rowNumber,
              sku: skuUpper,
              reason: `Cannot change unitsPerPack (${existing.unitsPerPack} -> ${row.unitsPerPack}), packLabel, or baseUnitName on ${skuUpper}: product already has batches, POs, GRNs, sales, transfers, ledger rows, or inventory`,
            });
            continue;
          }
        }

        // Rule 5: Reject duplicate non-empty barcode (both across CSV rows and in DB)
        if (cleanBarcode) {
          const barcodeLower = cleanBarcode.toLowerCase();
          const priorCsvSku = seenBarcodesInCsv.get(barcodeLower);
          if (priorCsvSku && priorCsvSku !== skuUpper) {
            rejectedRows.push({
              row: rowNumber,
              sku: skuUpper,
              reason: `Duplicate barcode "${cleanBarcode}" already used by SKU ${priorCsvSku} in this CSV`,
            });
            continue;
          }

          const dupInDb = await tx.product.findFirst({
            where: {
              barcode: { equals: cleanBarcode, mode: 'insensitive' },
              ...(existing ? { NOT: { id: existing.id } } : {}),
            },
            select: { sku: true, name: true },
          });
          if (dupInDb) {
            rejectedRows.push({
              row: rowNumber,
              sku: skuUpper,
              reason: `Duplicate barcode "${cleanBarcode}" is already assigned to SKU ${dupInDb.sku} (${dupInDb.name})`,
            });
            continue;
          }
        }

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
            barcode: cleanBarcode,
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
            barcode: cleanBarcode,
          },
        });

        if (cleanBarcode) {
          seenBarcodesInCsv.set(cleanBarcode.toLowerCase(), skuUpper);
        }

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

      return { createdCount, updatedCount, rejectedCount: rejectedRows.length, rejectedRows };
    });

    if (result.createdCount + result.updatedCount === 0 && result.rejectedRows.length > 0) {
      return NextResponse.json(
        {
          error: result.rejectedRows[0].reason,
          ...result,
        },
        { status: 409 }
      );
    }

    logDbMutation({
      action: 'PRODUCTS_IMPORTED',
      actor: auth.user.email,
      role: auth.user.role,
      store: 'GLOBAL',
      table: 'products',
      details: {
        created: result.createdCount,
        updated: result.updatedCount,
        rejected: result.rejectedCount,
      },
    });

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    const mapped = mapPrismaError(err, 'Catalog import failed');
    if (mapped) return mapped;
    console.error('Bulk catalog import error:', err);
    return NextResponse.json({ error: 'Failed to import catalog CSV' }, { status: 500 });
  }
}
