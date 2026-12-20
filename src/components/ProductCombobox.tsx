'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, ChevronDown, Check } from 'lucide-react';

export interface ComboboxProduct {
  id: string;
  sku: string;
  name: string;
  brand?: string;
  genericComposition?: string;
  packLabel: string;
  barcode?: string | null;
}

export function ProductCombobox({
  products,
  value,
  onChange,
  placeholder = 'SEARCH MEDICINE (NAME, SALT, SKU, BARCODE)...',
  compact = false,
}: {
  products: ComboboxProduct[];
  value: string;
  onChange: (productId: string) => void;
  placeholder?: string;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightIndex, setHighlightIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selected = useMemo(
    () => products.find((p) => p.id === value) ?? null,
    [products, value]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return products.slice(0, 50);
    return products
      .filter((p) => {
        const hay = [
          p.name,
          p.genericComposition || '',
          p.sku,
          p.brand || '',
          p.barcode || '',
          p.packLabel,
        ]
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      })
      .slice(0, 50);
  }, [products, query]);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, []);

  useEffect(() => {
    if (open) {
      setHighlightIndex(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    } else {
      setQuery('');
    }
  }, [open]);

  const selectItem = (prod: ComboboxProduct) => {
    onChange(prod.id);
    setOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIndex((i) => Math.min(filtered.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && filtered[highlightIndex]) {
      e.preventDefault();
      selectItem(filtered[highlightIndex]);
    }
  };

  return (
    <div ref={containerRef} className="relative w-full">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`w-full flex items-center justify-between gap-2 bg-white border border-black/15 text-left hover:border-[#0b2447] focus:border-[#1d80f2] outline-none transition-colors ${
          compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-2 text-xs'
        }`}
      >
        <span className="truncate text-[#141414] font-medium">
          {selected ? `${selected.name} (${selected.packLabel})` : placeholder}
        </span>
        <ChevronDown className="w-3.5 h-3.5 text-[#6b7280] shrink-0" />
      </button>

      {open && (
        <div
          onKeyDown={handleKeyDown}
          className="absolute left-0 right-0 mt-1 bg-white border border-black/15 shadow-lg z-50 min-w-[270px]"
        >
          <div className="p-2.5 border-b border-black/[0.08] flex items-center gap-2 bg-[#f7fafd]">
            <Search className="w-3.5 h-3.5 text-[#6b7280] shrink-0" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setHighlightIndex(0);
              }}
              placeholder={placeholder}
              className="w-full text-xs font-mono uppercase bg-transparent outline-none placeholder:text-[#8e8e8e]"
            />
          </div>
          <div className="max-h-56 overflow-auto divide-y divide-black/[0.05]">
            {filtered.length === 0 ? (
              <div className="p-4 text-center font-mono text-xs uppercase text-[#6b7280]">
                NO MATCHING PRODUCTS
              </div>
            ) : (
              filtered.map((p, idx) => {
                const isSelected = p.id === value;
                const isHighlighted = idx === highlightIndex;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onMouseEnter={() => setHighlightIndex(idx)}
                    onClick={() => selectItem(p)}
                    className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors ${
                      isHighlighted ? 'bg-[#eef4fb]' : 'hover:bg-[#f7fafd]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-bold uppercase tracking-tight text-[#141414] truncate">
                        {p.name}{' '}
                        <span className="font-normal text-[#6b7280]">({p.packLabel})</span>
                      </div>
                      <div className="label-mono text-[11px] text-[#6b7280] truncate">
                        {p.sku}
                        {p.genericComposition ? ` • ${p.genericComposition}` : ''}
                      </div>
                    </div>
                    {isSelected && <Check className="w-3.5 h-3.5 text-[#1d80f2] shrink-0" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
