import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRoles, requireSession, resolveStoreScope } from '@/lib/auth';
import { formatZodError } from '@/lib/validation';
import { logDbMutation } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

const createSupplierSchema = z.object({
  name: z.string().min(2).trim(),
  gstin: z.string().min(5).max(20).trim(),
  phone: z.string().min(6).max(20).trim(),
  email: z.string().email().optional().nullable().or(z.literal('')),
  address: z.string().min(3).trim(),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).default(30),
});

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  // Cashiers must not read distributor payables or supplier financials
  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN', 'STORE_MANAGER']);
  if (roleErr) return roleErr;

  const requestedStoreId = req.nextUrl.searchParams.get('storeId');
  const scope = resolveStoreScope(auth.user, requestedStoreId);
  if (scope.error) return scope.error;

  const suppliers = await prisma.supplier.findMany({
    where: { isActive: true },
    orderBy: { name: 'asc' },
  });

  const purchases = await prisma.purchase.findMany({
    where: scope.storeId ? { storeId: scope.storeId } : {},
    select: {
      supplierId: true,
      netPayable: true,
      paidAmount: true,
    },
  });

  const balanceBySupplier = new Map<string, { totalBilled: number; totalDue: number }>();
  for (const p of purchases) {
    const cur = balanceBySupplier.get(p.supplierId) ?? { totalBilled: 0, totalDue: 0 };
    const net = Number(p.netPayable);
    const paid = Number(p.paidAmount);
    cur.totalBilled += net;
    cur.totalDue += Math.max(0, net - paid);
    balanceBySupplier.set(p.supplierId, cur);
  }

  return NextResponse.json({
    suppliers: suppliers.map((s) => ({
      ...s,
      totalBilled: balanceBySupplier.get(s.id)?.totalBilled ?? 0,
      totalDue: balanceBySupplier.get(s.id)?.totalDue ?? 0,
    })),
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  // Creating global distributors is restricted strictly to CENTRAL_ADMIN
  const roleErr = requireRoles(auth.user, ['CENTRAL_ADMIN']);
  if (roleErr) return roleErr;

  try {
    const body = await req.json();
    const parsed = createSupplierSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: `Validation failed: ${formatZodError(parsed.error)}` },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const existing = await prisma.supplier.findUnique({ where: { name: data.name } });
    if (existing) {
      return NextResponse.json({ error: `Supplier "${data.name}" already exists` }, { status: 409 });
    }

    const supplier = await prisma.supplier.create({
      data: {
        name: data.name,
        gstin: data.gstin.toUpperCase(),
        phone: data.phone,
        email: data.email || null,
        address: data.address,
        paymentTermsDays: data.paymentTermsDays,
      },
    });

    logDbMutation({
      action: 'SUPPLIER_CREATED',
      actor: auth.user.email,
      role: auth.user.role,
      store: 'GLOBAL',
      table: 'suppliers',
      recordId: supplier.id,
      details: { name: supplier.name, gstin: supplier.gstin },
    });

    return NextResponse.json({ supplier }, { status: 201 });
  } catch (err) {
    console.error('Create supplier error:', err);
    return NextResponse.json({ error: 'Failed to create supplier' }, { status: 500 });
  }
}
