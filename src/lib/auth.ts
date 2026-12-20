import { cookies } from 'next/headers';
import { SignJWT, jwtVerify } from 'jose';
import { UserRole } from '@prisma/client';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export const SESSION_COOKIE_NAME = 'pharmapilot_session';

export interface SessionUser {
  userId: string;
  email: string;
  name: string;
  role: UserRole;
  storeId: string | null;
  storeCode: string | null;
  storeName: string | null;
}

function getJwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET || 'pharmapilot-local-dev-secret-change-in-railway-production-2026';
  return new TextEncoder().encode(secret);
}

export async function signSessionToken(payload: SessionUser): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(getJwtSecret());
}

export async function verifySessionToken(token: string): Promise<SessionUser | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtSecret());
    return {
      userId: String(payload.userId),
      email: String(payload.email),
      name: String(payload.name),
      role: payload.role as UserRole,
      storeId: payload.storeId ? String(payload.storeId) : null,
      storeCode: payload.storeCode ? String(payload.storeCode) : null,
      storeName: payload.storeName ? String(payload.storeName) : null,
    };
  } catch {
    return null;
  }
}

export async function getCurrentSession(): Promise<SessionUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;
  const verified = await verifySessionToken(token);
  if (!verified) return null;

  // Re-verify live account status, role, and store assignment from Postgres
  const dbUser = await prisma.user.findUnique({
    where: { id: verified.userId },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      storeId: true,
      isActive: true,
      store: { select: { code: true, name: true, isActive: true } },
    },
  });
  if (!dbUser || !dbUser.isActive) return null;

  return {
    userId: dbUser.id,
    email: dbUser.email,
    name: dbUser.name,
    role: dbUser.role,
    storeId: dbUser.storeId,
    storeCode: dbUser.store?.code ?? null,
    storeName: dbUser.store?.name ?? null,
  };
}

export async function requireSession(): Promise<
  { user: SessionUser; error?: never } | { user?: never; error: NextResponse }
> {
  const user = await getCurrentSession();
  if (!user) {
    return { error: NextResponse.json({ error: 'Unauthorized: please sign in' }, { status: 401 }) };
  }
  return { user };
}

export function requireRoles(
  user: SessionUser,
  allowedRoles: UserRole[]
): NextResponse | null {
  if (!allowedRoles.includes(user.role)) {
    return NextResponse.json(
      { error: `Forbidden: requires one of [${allowedRoles.join(', ')}]` },
      { status: 403 }
    );
  }
  return null;
}

/**
 * Enforces strict server-side store isolation.
 * - CASHIER / STORE_MANAGER: always locked to their assigned session storeId;
 *   requesting another storeId returns 403 Forbidden.
 * - CENTRAL_ADMIN: may pass requestedStoreId (or null for consolidated "All Stores").
 */
export function resolveStoreScope(
  user: SessionUser,
  requestedStoreId?: string | null,
  options?: { requireSingleStore?: boolean }
): { storeId: string | null; error?: never } | { storeId?: never; error: NextResponse } {
  if (user.role !== 'CENTRAL_ADMIN') {
    if (!user.storeId) {
      return {
        error: NextResponse.json(
          { error: 'User account is not assigned to a store' },
          { status: 403 }
        ),
      };
    }
    if (requestedStoreId && requestedStoreId !== 'ALL' && requestedStoreId !== user.storeId) {
      return {
        error: NextResponse.json(
          { error: 'Forbidden: cross-store data access is blocked for store-scoped users' },
          { status: 403 }
        ),
      };
    }
    return { storeId: user.storeId };
  }

  const normalized = requestedStoreId && requestedStoreId !== 'ALL' ? requestedStoreId : null;
  if (options?.requireSingleStore && !normalized) {
    return {
      error: NextResponse.json(
        { error: 'Please select a target store for this operation' },
        { status: 400 }
      ),
    };
  }
  return { storeId: normalized };
}
