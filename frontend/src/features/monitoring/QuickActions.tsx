import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { confirmationLines } from '../distribution/KtpConfirmation';
import type { Confirmation } from '../distribution/types';

/** Reasons in a revision note are joined with "; ". */
export const reasonParts = (reason: string) => reason.split(';').map((part) => part.trim()).filter(Boolean);
/** Adds the phrase to the note, or takes it out when it is already there. */
export function togglePhrase(reason: string, phrase: string): string {
  const parts = reasonParts(reason);
  const at = parts.indexOf(phrase);
  if (at >= 0) parts.splice(at, 1); else parts.push(phrase);
  return parts.join('; ');
}

/**
 * Ready-made reasons as chips next to the free note. The keyboard cursor
 * (↑ ↓, Spasi) highlights one when the picker is driven by keys.
 */
export function ReasonChips({ options, value, onChange, cursor }: { options: string[]; value: string; onChange: (value: string) => void; cursor?: number }) {
  const chosen = reasonParts(value);
  if (options.length === 0) return null;
  return <div className="flex flex-wrap gap-1" role="group" aria-label="Alasan cepat">
    {options.map((option, i) => {
      const on = chosen.includes(option);
      return <button key={option} type="button" aria-pressed={on} onClick={() => onChange(togglePhrase(value, option))}
        className={cn('rounded-full border px-2 py-0.5 text-[11px] transition-colors', on ? 'border-destructive bg-destructive text-white' : 'border-border bg-background hover:border-destructive/60',
          cursor === i && 'ring-2 ring-primary ring-offset-1')}>
        {option}
      </button>;
    })}
  </div>;
}

/**
 * "R" on the keyboard: a short press marks the photo shown, holding it (0,4 s)
 * picks a piece of data instead. Returns the key handlers to call from the
 * dialog's keydown / keyup listeners.
 */
export function useHoldKey(onTap: () => void, onHoldStart: () => void, onHoldEnd: () => void, holdMs = 400) {
  const timer = useRef<number | null>(null);
  const holding = useRef(false);
  const handlers = useRef({ onTap, onHoldStart, onHoldEnd });
  handlers.current = { onTap, onHoldStart, onHoldEnd };
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);
  return {
    down: (repeat: boolean) => {
      if (repeat || timer.current || holding.current) return;
      timer.current = window.setTimeout(() => { timer.current = null; holding.current = true; handlers.current.onHoldStart(); }, holdMs);
    },
    up: () => {
      if (timer.current) { window.clearTimeout(timer.current); timer.current = null; handlers.current.onTap(); return; }
      if (holding.current) { holding.current = false; handlers.current.onHoldEnd(); }
    },
    holding: () => holding.current,
  };
}

/** Confirmation before approving many at once (Enter approves, Esc cancels). */
export function ApproveAllConfirm({ count, what, onCancel, onConfirm, busy }: { count: number; what: string; onCancel: () => void; onConfirm: () => void; busy: boolean }) {
  return <div className="space-y-2 rounded-lg bg-primary/5 p-2.5 text-xs" role="alertdialog" aria-label="Konfirmasi setujui semua">
    <p>Setujui <b>{count}</b> {what} sekaligus?</p>
    <div className="flex gap-2">
      <Button variant="outline" size="sm" className="flex-1" onClick={onCancel} disabled={busy}>Batal <kbd className="ml-1 text-[10px] opacity-60">Esc</kbd></Button>
      <Button size="sm" className="flex-1" onClick={onConfirm} disabled={busy}>Setujui <kbd className="ml-1 text-[10px] opacity-60">Enter</kbd></Button>
    </div>
  </div>;
}

const shortcuts: [string, string][] = [
  ['← →', 'Ganti foto'], ['Shift + ← →', 'Pelanggan sebelumnya / berikutnya'], ['Q / E', 'Putar kiri / kanan'], ['R', 'Tandai foto salah + alasan cepat'], ['Tahan R', 'Pilih data yang salah (↑ ↓, lepas R)'],
  ['↑ ↓ · Spasi', 'Pilih & centang alasan'], ['Esc', 'Tutup pilihan'], ['A', 'Setujui foto ini'], ['Shift+A', 'Setujui semua'],
  ['Shift+Enter', 'Kirim revisi'], ['Del', 'Hapus foto ini (konfirmasi)'], ['Seret foto', 'Pindah ke slot lain (ke foto: tukar)'], ['+ − 0', 'Zoom'], ['?', 'Bantuan ini'],
];

/** The keyboard shortcuts, shown with "?". */
export function ShortcutHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/50" onClick={onClose}>
    <div className="w-80 rounded-xl bg-background p-4 shadow-xl" onClick={(e) => e.stopPropagation()}>
      <p className="mb-2 text-sm font-semibold">Pintasan keyboard</p>
      <dl className="space-y-1 text-xs">{shortcuts.map(([key, label]) => <div key={key} className="flex justify-between gap-3">
        <dt><kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono">{key}</kbd></dt><dd className="text-right text-muted-foreground">{label}</dd>
      </div>)}</dl>
    </div>
  </div>;
}

/** The officer's confirmation of the KTP, for the reviewer. */
export function ConfirmationInfo({ confirmation, row }: { confirmation?: Confirmation; row: (label: string, value: ReactNode) => ReactNode }) {
  const lines = confirmation ? confirmationLines(confirmation) : [];
  if (lines.length === 0) return null;
  return <section>
    <h3 className="mb-1 text-xs font-semibold text-muted-foreground uppercase">Konfirmasi petugas</h3>
    <dl>{lines.map((line) => row(line.label, line.value))}</dl>
  </section>;
}

/** Small state for the keyboard picker of the review dialogs. */
export type Picker = null | { kind: 'photo'; cursor: number } | { kind: 'fields'; cursor: number } | { kind: 'field'; field: string; cursor: number };
export const usePicker = () => useState<Picker>(null);
