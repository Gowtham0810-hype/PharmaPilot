import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireSession, resolveStoreScope } from '@/lib/auth';
import { rejectWarehouseStore } from '@/lib/store-guards';
import { logDbMutation } from '@/lib/audit-log';

export const dynamic = 'force-dynamic';

const createDoctorSchema = z.object({
  storeId: z.string().uuid().optional(),
  name: z.string().min(2).trim(),
  regNo: z.string().max(60).trim().optional().nullable().or(z.literal('')),
  phone: z.string().max(20).trim().optional().nullable().or(z.literal('')),
});

function formatDoctorName(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  return /^dr\.?\s/i.test(cleaned) ? cleaned.replace(/^dr\.?\s*/i, 'Dr. ') : `Dr. ${cleaned}`;
}

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const requestedStoreId = req.nextUrl.searchParams.get('storeId');
  const scope = resolveStoreScope(auth.user, requestedStoreId, { requireSingleStore: true });
  if (scope.error) return scope.error;

  const whErr = await rejectWarehouseStore(scope.storeId, 'Doctors');
  if (whErr) return whErr;

  const q = req.nextUrl.searchParams.get('q')?.trim() || '';

  const doctors = await prisma.doctor.findMany({
    where: {
      storeId: scope.storeId!,
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { regNo: { contains: q, mode: 'insensitive' } },
              { phone: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    },
    orderBy: { name: 'asc' },
    take: 25,
  });

  return NextResponse.json({ doctors });
}

export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const parsed = createDoctorSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid doctor data (name min 2 chars)' }, { status: 400 });
    }

    const scope = resolveStoreScope(auth.user, parsed.data.storeId, { requireSingleStore: true });
    if (scope.error) return scope.error;

    const whErr = await rejectWarehouseStore(scope.storeId, 'Doctors');
    if (whErr) return whErr;

    const normalizedName = formatDoctorName(parsed.data.name);
    const cleanReg = parsed.data.regNo?.trim() || null;
    const cleanPhone = parsed.data.phone?.trim() || null;

    const existing = await prisma.doctor.findFirst({
      where: {
        storeId: scope.storeId!,
        name: { equals: normalizedName, mode: 'insensitive' },
      },
    });

    if (existing) {
      const updated = await prisma.doctor.update({
        where: { id: existing.id },
        data: {
          ...(cleanReg ? { regNo: cleanReg } : {}),
          ...(cleanPhone ? { phone: cleanPhone } : {}),
        },
      });
      logDbMutation({
        action: 'DOCTOR_UPDATED',
        actor: auth.user.email,
        role: auth.user.role,
        store: auth.user.storeCode ?? scope.storeId,
        table: 'doctors',
        recordId: updated.id,
        details: { name: updated.name },
      });
      return NextResponse.json({ doctor: updated }, { status: 200 });
    }

    const doctor = await prisma.doctor.create({
      data: {
        storeId: scope.storeId!,
        name: normalizedName,
        regNo: cleanReg,
        phone: cleanPhone,
      },
    });

    logDbMutation({
      action: 'DOCTOR_CREATED',
      actor: auth.user.email,
      role: auth.user.role,
      store: auth.user.storeCode ?? scope.storeId,
      table: 'doctors',
      recordId: doctor.id,
      details: { name: doctor.name },
    });

    return NextResponse.json({ doctor }, { status: 201 });
  } catch (err) {
    console.error('Doctor create error:', err);
    return NextResponse.json({ error: 'Failed to save doctor' }, { status: 500 });
  }
}
