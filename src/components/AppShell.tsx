'use client';

import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  LayoutDashboard,
  ShoppingCart,
  ClipboardList,
  PackagePlus,
  ArrowLeftRight,
  Boxes,
  BookOpen,
  BellRing,
  FileBarChart2,
  LogOut,
  Building2,
  AlertCircle,
  CheckCircle2,
  Info,
  X,
} from 'lucide-react';

export interface AuthUser {
  userId: string;
  email: string;
  name: string;
  role: 'CASHIER' | 'STORE_MANAGER' | 'CENTRAL_ADMIN';
  storeId: string | null;
  storeCode: string | null;
  storeName: string | null;
}

export interface StoreOption {
  id: string;
  code: string;
  name: string;
  type: 'RETAIL' | 'WAREHOUSE';
  upiId: string;
  gstin: string;
  address: string;
  phone: string;
}

export interface ToastInput {
  type: 'success' | 'error' | 'info';
  title: string;
  message?: string;
}

interface ToastItem extends ToastInput {
  id: string;
}

export interface PosDraftCartLine {
  product: {
    id: string;
    sku: string;
    name: string;
    brand?: string;
    genericComposition: string;
    strength: string;
    dosageForm: string;
    packLabel: string;
    unitsPerPack: number;
    baseUnitName: string;
    mrpPerPack: string;
    gstPercent: string;
    barcode: string | null;
    scheduleType?: string | null;
  };
  qtyUnits: number;
  qtyMode?: 'UNITS' | 'STRIPS';
  discountPercent: number;
  manualBatchId: string;
  mrpPerPack: number;
}

export interface PosDraftState {
  storeId: string;
  cart: PosDraftCartLine[];
  selectedCustomer: { id: string; name: string; mobile: string } | null;
  selectedDoctor: { id: string; name: string; regNo?: string | null; phone?: string | null } | null;
  doctorName: string;
  paymentMethod: 'CASH' | 'UPI';
  cashTendered: string;
  paymentRef: string;
}

const EMPTY_POS_DRAFT: PosDraftState = {
  storeId: '',
  cart: [],
  selectedCustomer: null,
  selectedDoctor: null,
  doctorName: '',
  paymentMethod: 'CASH',
  cashTendered: '',
  paymentRef: '',
};

interface AppContextValue {
  user: AuthUser | null;
  stores: StoreOption[];
  activeStoreId: string;
  setActiveStoreId: (id: string) => void;
  activeStore: StoreOption | null;
  refreshAuth: () => Promise<void>;
  notify: (toast: ToastInput) => void;
  posDraft: PosDraftState;
  setPosDraft: React.Dispatch<React.SetStateAction<PosDraftState>>;
  clearPosDraft: () => void;
}

const AppContext = createContext<AppContextValue>({
  user: null,
  stores: [],
  activeStoreId: 'ALL',
  setActiveStoreId: () => {},
  activeStore: null,
  refreshAuth: async () => {},
  notify: () => {},
  posDraft: EMPTY_POS_DRAFT,
  setPosDraft: () => {},
  clearPosDraft: () => {},
});

export function useAppContext() {
  return useContext(AppContext);
}

const NAV_ITEMS = [
  { href: '/', label: 'Dashboard', icon: LayoutDashboard, roles: ['CENTRAL_ADMIN', 'STORE_MANAGER', 'CASHIER'] },
  { href: '/pos', label: 'Counter POS', icon: ShoppingCart, roles: ['CENTRAL_ADMIN', 'STORE_MANAGER', 'CASHIER'] },
  { href: '/purchase-orders', label: 'Purchase Orders', icon: ClipboardList, roles: ['CENTRAL_ADMIN', 'STORE_MANAGER'] },
  { href: '/purchases', label: 'Purchases (GRN)', icon: PackagePlus, roles: ['CENTRAL_ADMIN', 'STORE_MANAGER'] },
  { href: '/transfers', label: 'Store Transfers', icon: ArrowLeftRight, roles: ['CENTRAL_ADMIN', 'STORE_MANAGER'] },
  { href: '/inventory', label: 'Inventory & Recall', icon: Boxes, roles: ['CENTRAL_ADMIN', 'STORE_MANAGER', 'CASHIER'] },
  { href: '/shortbook', label: 'Shortbook Alerts', icon: BellRing, roles: ['CENTRAL_ADMIN', 'STORE_MANAGER', 'CASHIER'] },
  { href: '/reports', label: 'Reports & Audit', icon: FileBarChart2, roles: ['CENTRAL_ADMIN', 'STORE_MANAGER'] },
  { href: '/catalog', label: 'Global Master', icon: BookOpen, roles: ['CENTRAL_ADMIN', 'STORE_MANAGER'] },
];

let sharedAudioCtx: AudioContext | null = null;
let decodedSuccessBuffer: AudioBuffer | null = null;
let preloadPromise: Promise<void> | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!sharedAudioCtx) {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    sharedAudioCtx = new AudioCtx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

function preloadSuccessAudio() {
  if (typeof window === 'undefined' || preloadPromise) return;
  preloadPromise = (async () => {
    try {
      const ctx = getAudioContext();
      if (!ctx) return;
      const res = await fetch('/sounds/success.mp3');
      if (!res.ok) return;
      const arr = await res.arrayBuffer();
      decodedSuccessBuffer = await ctx.decodeAudioData(arr);
    } catch {
      // Ignore preload errors
    }
  })();
}

function playNotificationSound(type: ToastInput['type']) {
  if (typeof window === 'undefined') return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    if (type === 'success') {
      if (decodedSuccessBuffer) {
        const src = ctx.createBufferSource();
        const gain = ctx.createGain();
        src.buffer = decodedSuccessBuffer;
        gain.gain.setValueAtTime(0.7, ctx.currentTime);
        src.connect(gain);
        gain.connect(ctx.destination);
        src.start(0);
      } else {
        const audio = new Audio('/sounds/success.mp3');
        audio.volume = 0.7;
        void audio.play().catch(() => {});
      }
      return;
    }

    if (type === 'error') {
      const now = ctx.currentTime;
      [0, 0.14].forEach((offset, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(idx === 0 ? 220 : 165, now + offset);
        gain.gain.setValueAtTime(0.16, now + offset);
        gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.12);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + 0.13);
      });
    }
  } catch {
    // Ignore autoplay/audio errors silently
  }
}

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [stores, setStores] = useState<StoreOption[]>([]);
  const [activeStoreId, setActiveStoreId] = useState<string>('ALL');
  const [loading, setLoading] = useState(true);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [posDraft, setPosDraft] = useState<PosDraftState>(EMPTY_POS_DRAFT);
  const [hydratedUserId, setHydratedUserId] = useState<string | null>(null);

  useEffect(() => {
    if (!user) {
      setHydratedUserId(null);
      setPosDraft(EMPTY_POS_DRAFT);
      return;
    }
    const key = `pharmapilot_pos_${user.userId}`;
    try {
      const saved = sessionStorage.getItem(key);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<PosDraftState>;
        setPosDraft({
          ...EMPTY_POS_DRAFT,
          ...parsed,
          paymentMethod: parsed.paymentMethod === 'UPI' ? 'UPI' : 'CASH',
          cart: Array.isArray(parsed.cart) ? parsed.cart : [],
        });
      } else {
        setPosDraft(EMPTY_POS_DRAFT);
      }
    } catch {
      setPosDraft(EMPTY_POS_DRAFT);
    }
    setHydratedUserId(user.userId);
  }, [user]);

  useEffect(() => {
    if (!user || hydratedUserId !== user.userId) return;
    try {
      sessionStorage.setItem(`pharmapilot_pos_${user.userId}`, JSON.stringify(posDraft));
    } catch {
      // Ignore storage errors
    }
  }, [posDraft, user, hydratedUserId]);

  const clearPosDraft = useCallback(() => {
    setPosDraft((prev) => ({
      ...EMPTY_POS_DRAFT,
      storeId: prev.storeId,
    }));
  }, []);

  const notify = useCallback((toast: ToastInput) => {
    playNotificationSound(toast.type);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev, { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5500);
  }, []);

  const dismissToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  const refreshAuth = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/me', { cache: 'no-store' });
      const data = await res.json();
      if (!data.user) {
        setUser(null);
        setStores([]);
        if (pathname !== '/login') {
          router.replace('/login');
        }
        return;
      }
      setUser(data.user);
      setStores(data.stores || []);
      if (data.user.role !== 'CENTRAL_ADMIN' && data.user.storeId) {
        setActiveStoreId(data.user.storeId);
      } else {
        setActiveStoreId((prev) => {
          if (prev && (prev === 'ALL' || (data.stores || []).some((s: StoreOption) => s.id === prev))) {
            return prev;
          }
          return 'ALL';
        });
      }
    } finally {
      setLoading(false);
    }
  }, [pathname, router]);

  useEffect(() => {
    refreshAuth();
  }, [refreshAuth]);

  useEffect(() => {
    preloadSuccessAudio();
    const unlock = () => {
      getAudioContext();
      preloadSuccessAudio();
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  const handleLogout = async () => {
    if (user) {
      try {
        sessionStorage.removeItem(`pharmapilot_pos_${user.userId}`);
      } catch {
        // Ignore
      }
    }
    await fetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
    setPosDraft(EMPTY_POS_DRAFT);
    router.replace('/login');
  };

  const toastStack = (
    <div className="no-print fixed top-4 right-4 z-[100] flex flex-col gap-2 max-w-md w-full pointer-events-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto animate-fadeIn flex items-start gap-3 p-3.5 shadow-lg border bg-white border-l-4 ${
            t.type === 'error'
              ? 'border-black/15 border-l-red-600'
              : t.type === 'success'
              ? 'border-black/15 border-l-emerald-600'
              : 'border-black/15 border-l-[#1d80f2]'
          }`}
        >
          {t.type === 'error' ? (
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          ) : t.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
          ) : (
            <Info className="w-4 h-4 text-[#1d80f2] shrink-0 mt-0.5" />
          )}
          <div className="flex-1 text-xs">
            <div
              className={`label-xs font-semibold ${
                t.type === 'error'
                  ? 'text-red-700'
                  : t.type === 'success'
                  ? 'text-emerald-800'
                  : 'text-[#0b2447]'
              }`}
            >
              {t.title}
            </div>
            {t.message && <div className="text-[#6b7280] mt-1 leading-snug">{t.message}</div>}
          </div>
          <button
            onClick={() => dismissToast(t.id)}
            aria-label="Dismiss"
            className="text-[#8e8e8e] hover:text-[#141414] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ))}
    </div>
  );

  if (pathname === '/login') {
    return (
      <AppContext.Provider
        value={{
          user: null,
          stores: [],
          activeStoreId: 'ALL',
          setActiveStoreId: () => {},
          activeStore: null,
          refreshAuth,
          notify,
          posDraft,
          setPosDraft,
          clearPosDraft,
        }}
      >
        {toastStack}
        {children}
      </AppContext.Provider>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#f7fafd] text-[#6b7280] font-mono text-xs uppercase tracking-widest">
        INITIALIZING PHARMAPILOT LEDGER...
      </div>
    );
  }

  if (!user) {
    return null;
  }

  const activeStore = stores.find((s) => s.id === activeStoreId) ?? null;
  const initials = user.name
    .split(' ')
    .slice(0, 2)
    .map((p) => p[0])
    .join('')
    .toUpperCase();

  return (
    <AppContext.Provider
      value={{
        user,
        stores,
        activeStoreId,
        setActiveStoreId,
        activeStore,
        refreshAuth,
        notify,
        posDraft,
        setPosDraft,
        clearPosDraft,
      }}
    >
      <div className="min-h-screen flex bg-[#f7fafd] text-[#141414]">
        {/* Editorial Square Toast Stack */}
        {toastStack}

        {/* Dark Blue (#0b2447) Editorial Sidebar Rail */}
        <aside className="no-print sticky top-0 h-screen w-64 bg-[#0b2447] text-white flex flex-col shrink-0 border-r border-black/10">
          <div className="px-5 py-5 border-b border-white/10 shrink-0">
            <div className="text-[14px] tracking-[0.18em] uppercase leading-tight">
              <div className="font-bold text-white">PHARMAPILOT</div>
              <div className="font-normal text-white/50 text-[11px] mt-0.5">MULTI-STORE ERP</div>
            </div>
          </div>

          <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
            {NAV_ITEMS.filter((item) => {
              if (!item.roles.includes(user.role)) return false;
              const isWarehouseAccount =
                user.role !== 'CENTRAL_ADMIN' &&
                stores.find((s) => s.id === user.storeId)?.type === 'WAREHOUSE';
              if (isWarehouseAccount && (item.href === '/pos' || item.href === '/shortbook')) {
                return false;
              }
              return true;
            }).map((item, idx) => {
              const Icon = item.icon;
              const isActive = pathname === item.href;
              const seqNum = String(idx + 1).padStart(2, '0');
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex items-center justify-between px-3 py-2.5 border transition-all duration-200 ${
                    isActive
                      ? 'bg-[#1d80f2] text-white border-[#1d80f2]'
                      : 'bg-transparent text-white/75 border-transparent hover:bg-white/[0.06] hover:text-white hover:border-white/15'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="label-xs text-[11.5px] tracking-[0.08em]">
                      {item.href === '/inventory' && user.role === 'CASHIER' ? 'Stock' : item.label}
                    </span>
                  </span>
                  <span
                    className={`label-mono text-[10px] ${
                      isActive ? 'text-white/90' : 'text-white/35'
                    }`}
                  >
                    {seqNum}
                  </span>
                </Link>
              );
            })}
          </nav>

          <div className="p-4 border-t border-white/10 bg-black/15 shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-full bg-[#1d80f2] text-white flex items-center justify-center text-[11px] font-mono font-bold shrink-0">
                {initials || 'U'}
              </div>
              <div className="min-w-0">
                <div className="text-xs font-medium text-white truncate">{user.name}</div>
                <div className="label-mono text-[10px] text-white/55 uppercase truncate">
                  {user.role}
                </div>
              </div>
            </div>
            <button
              onClick={handleLogout}
              className="mt-3 w-full flex items-center justify-center gap-1.5 px-3 py-2 border border-white/15 bg-white/[0.05] hover:bg-white/10 text-white label-xs text-[11px] transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              SIGN OUT
            </button>
          </div>
        </aside>

        {/* Main Content */}
        <div className="flex-1 flex flex-col min-w-0">
          <header className="no-print sticky top-0 z-30 min-h-14 bg-[#f7fafd]/90 backdrop-blur-md border-b border-black/[0.08] px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <Building2 className="w-4 h-4 text-[#6b7280]" />
              <span className="label-xs text-[#6b7280]">ACTIVE SCOPE:</span>
              {user.role === 'CENTRAL_ADMIN' ? (
                <>
                  {(() => {
                    const isRetailOnlyPage = pathname === '/pos' || pathname === '/shortbook';
                    const visibleStores = isRetailOnlyPage
                      ? stores.filter((st) => st.type === 'RETAIL')
                      : stores;
                    const displayScope =
                      isRetailOnlyPage && activeStore?.type === 'WAREHOUSE' ? 'ALL' : activeStoreId;
                    return (
                      <select
                        value={displayScope}
                        onChange={(e) => setActiveStoreId(e.target.value)}
                        className="bg-white border border-black/15 px-3 py-1.5 text-xs font-mono uppercase outline-none focus:border-[#1d80f2]"
                      >
                        <option value="ALL">
                          {pathname === '/pos'
                            ? 'SELECT RETAIL STORE IN PAGE'
                            : isRetailOnlyPage
                            ? 'ALL RETAIL STORES (CONSOLIDATED)'
                            : 'ALL STORES (CONSOLIDATED)'}
                        </option>
                        {visibleStores.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.code} — {st.name} ({st.type})
                          </option>
                        ))}
                      </select>
                    );
                  })()}
                  {pathname === '/catalog' && (
                    <span className="label-mono text-[11px] px-2.5 py-1 bg-[#eef4fb] border border-[#1d80f2]/30 text-[#0b2447] uppercase">
                      GLOBAL CATALOG (ALL STORES) • SCOPE FILTERS PAYABLES
                    </span>
                  )}
                </>
              ) : (
                <span className="label-mono text-[11px] px-2.5 py-1 bg-white border border-black/15 text-[#0b2447] uppercase font-semibold">
                  {user.storeCode} • {user.storeName}
                </span>
              )}
            </div>
          </header>

          <main className="flex-1 p-6 md:p-8 overflow-auto">
            <div className="max-w-7xl mx-auto">{children}</div>
          </main>
        </div>
      </div>
    </AppContext.Provider>
  );
}
