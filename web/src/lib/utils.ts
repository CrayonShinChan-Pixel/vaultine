import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function fmtSize(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}

export function fmtNum(n: number): string {
  return Number.isFinite(n) ? n.toLocaleString('zh-CN') : '—';
}

/**
 * Contract timestamps (created_at / last_modified / last_used_at) may be
 * ISO strings or epoch numbers depending on the backend; accept both.
 * Epoch < 1e12 is treated as seconds, otherwise milliseconds.
 */
export function fmtDate(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === '') return '—';
  const d = typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v) : new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString('zh-CN', { hour12: false });
}
