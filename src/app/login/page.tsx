'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { useAppContext } from '@/components/AppShell';

const DEMO_ACCOUNTS = [
  { label: 'Central Admin (All Stores)', email: 'admin@pharmapilot.in', role: 'CENTRAL_ADMIN' },
  { label: 'Warehouse Officer — WH-01', email: 'warehouse@pharmapilot.in', role: 'STORE_MANAGER' },
  { label: 'Manager — Store A', email: 'manager.a@pharmapilot.in', role: 'STORE_MANAGER' },
  { label: 'Cashier — Store A', email: 'cashier.a@pharmapilot.in', role: 'CASHIER' },
  { label: 'Manager — Store B', email: 'manager.b@pharmapilot.in', role: 'STORE_MANAGER' },
  { label: 'Cashier — Store B', email: 'cashier.b@pharmapilot.in', role: 'CASHIER' },
];

export default function LoginPage() {
  const router = useRouter();
  const { notify } = useAppContext();
  const [email, setEmail] = useState('admin@pharmapilot.in');
  const [password, setPassword] = useState('demo1234');
  const [submitting, setSubmitting] = useState(false);

  const doLogin = async (targetEmail: string, targetPassword: string) => {
    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: targetEmail, password: targetPassword }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify({
          type: 'error',
          title: 'SIGN IN FAILED',
          message: data.error || 'Authentication failed',
        });
        return;
      }
      router.replace('/');
      router.refresh();
    } catch {
      notify({
        type: 'error',
        title: 'NETWORK ERROR',
        message: 'Network error while signing in',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#f7fafd] text-[#141414] flex flex-col md:flex-row">
      {/* Left Dark Blue (#0b2447) Editorial Brand Panel */}
      <div className="md:w-5/12 bg-[#0b2447] text-white p-8 md:p-14 flex flex-col justify-between border-r border-black/10">
        <div>
          <h1 className="text-4xl md:text-5xl font-normal tracking-tight uppercase leading-none">
            PHARMAPILOT
          </h1>
          <div className="mt-3 label-xs text-white/80 tracking-[0.12em]">
            Pharmacy operations for multi-store businesses
          </div>
          <p className="mt-6 text-sm text-white/70 max-w-sm leading-relaxed">
            Purchasing and supplier payments, counter billing, stock transfers between stores, and
            batch tracing with recalls, all from one live set of stock records.
          </p>
        </div>

        <div className="pt-8 border-t border-white/10 label-mono text-[11px] text-white/55 uppercase tracking-wider">
          For authorised staff of your pharmacy business only.
        </div>
      </div>

      {/* Right Sign-In Form */}
      <div className="flex-1 flex items-center justify-center p-6 md:p-12">
        <div className="w-full max-w-md bg-white border border-black/[0.08] p-8 shadow-xs">
          <div className="label-xs text-[#6b7280] mb-1">OPERATOR ACCESS</div>
          <h2 className="text-2xl font-normal uppercase tracking-tight mb-6">SIGN IN TO WORKSPACE</h2>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              doLogin(email, password);
            }}
            className="space-y-4"
          >
            <div>
              <label className="label-xs text-[#6b7280] block mb-1.5">EMAIL ADDRESS</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3 py-2.5 text-xs font-mono border border-black/15 bg-[#f7fafd] outline-none focus:border-[#1d80f2]"
              />
            </div>
            <div>
              <label className="label-xs text-[#6b7280] block mb-1.5">PASSWORD</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-2.5 text-xs font-mono border border-black/15 bg-[#f7fafd] outline-none focus:border-[#1d80f2]"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 px-5 bg-[#1d80f2] hover:bg-[#166ad0] disabled:opacity-50 text-white label-xs transition-colors flex items-center justify-center gap-2"
            >
              {submitting ? 'AUTHENTICATING...' : 'SIGN IN'}
              {!submitting && <ArrowRight className="w-3.5 h-3.5" />}
            </button>
          </form>

          <div className="mt-8 pt-6 border-t border-black/[0.08]">
            <div className="label-xs text-[#6b7280] mb-3">
              QUICK DEMO SESSIONS <span className="font-mono">(PASS: demo1234)</span>
            </div>
            <div className="space-y-1.5">
              {DEMO_ACCOUNTS.map((acc) => (
                <button
                  key={acc.email}
                  type="button"
                  onClick={() => {
                    setEmail(acc.email);
                    setPassword('demo1234');
                    doLogin(acc.email, 'demo1234');
                  }}
                  className="w-full flex items-center justify-between px-3 py-2 text-xs bg-white border border-black/[0.08] hover:border-[#1d80f2] hover:bg-[#f7fafd] transition-colors text-left"
                >
                  <span className="font-medium text-[#141414]">{acc.label}</span>
                  <span className="label-mono text-[11px] text-[#0b2447] uppercase">{acc.role}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
