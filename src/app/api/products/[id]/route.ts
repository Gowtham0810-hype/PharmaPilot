import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession } from '@/lib/auth';
import { formatZodError } from '@/lib/validation';
import { logDbMutation } from '@/lib/audit-log';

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

    const updated = await prisma.product.update({
      where: { id },
      data: parsed.data,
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
    console.error('Update product error:', err);
    return NextResponse.json({ error: 'Failed to update product' }, { status: 500 });
  }
}
