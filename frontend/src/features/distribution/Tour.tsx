import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/button';

export type TourStep = { target: string; title: string; text: string };

/** Walks through the page: one part lit at a time, with what it is for. */
export function Tour({ steps, onEnd }: { steps: TourStep[]; onEnd: () => void }) {
  const [at, setAt] = useState(0);
  const [box, setBox] = useState<DOMRect | null>(null);
  const step = steps[at];
  useEffect(() => {
    const node = document.querySelector(step.target);
    if (!node) { setBox(null); return; }
    node.scrollIntoView?.({ block: 'center' });
    const measure = () => setBox(node.getBoundingClientRect());
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); };
  }, [step.target]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') onEnd(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onEnd]);
  const high = box && box.top + box.height / 2 > window.innerHeight / 2;
  return createPortal(<div role="dialog" aria-modal="true" aria-label="Tur halaman" className="fixed inset-0 z-50">
    {box ? <div aria-hidden="true" className="pointer-events-none absolute rounded-2xl shadow-[0_0_0_9999px_#0d1410b3] ring-2 ring-[#d7b764] transition-all duration-300 ease-out" style={{ left: box.left - 6, top: box.top - 6, width: box.width + 12, height: Math.min(box.height + 12, window.innerHeight) }} /> : <div className="absolute inset-0 bg-[#0d1410b3]" />}
    <div className="absolute inset-x-3 mx-auto max-w-md space-y-3 rounded-2xl bg-card p-4 shadow-2xl" style={high ? { top: 24 } : { bottom: 24 }}>
      <p className="text-xs font-semibold text-muted-foreground">{at + 1} dari {steps.length}</p>
      <div><p className="text-base font-extrabold">{step.title}</p><p className="text-sm">{step.text}</p></div>
      <div className="flex justify-between gap-2"><Button type="button" variant="ghost" onClick={onEnd}>Lewati</Button><Button type="button" autoFocus onClick={() => at + 1 < steps.length ? setAt(at + 1) : onEnd()}>{at + 1 < steps.length ? 'Lanjut' : 'Selesai'}</Button></div>
    </div>
  </div>, document.body);
}

export const catalogTour: TourStep[] = [
  { target: '[aria-label="Pilih jadwal distribusi"]', title: 'Pilih kabupaten', text: 'Cari dengan nama kabupaten, kode, atau nama jadwal.' },
  { target: '[role="search"]', title: 'Cari nomor bagi', text: 'Ketik nomor bagi, atau NIK 16 digit untuk mencari nomor bagi penerimanya.' },
  { target: '[aria-label="Saring nomor bagi"]', title: 'Saring', text: 'Lihat yang belum terhubung, belum lengkap, atau direvisi pusat saja.' },
  { target: '[role="group"][aria-label="Katalog nomor bagi"]', title: 'Katalog', text: 'Ketuk nomor untuk membukanya. Bingkai merah: ada foto, tetapi belum tahu milik siapa. Titik merah: direvisi pusat.' },
];
export const slotTour: TourStep[] = [
  { target: '[aria-label="Ringkasan nomor bagi"]', title: 'Tiga POS', text: 'Cincin terisi sesuai foto wajib. Ketuk untuk menuju POS-nya.' },
  { target: '#pos-mesin', title: 'POS Mesin', text: 'Scan nomor seri dan foto mesin.' },
  { target: '#slot-recipient', title: 'Penerima', text: 'Mulai dari foto KTP. Penerima, identitas, foto surat, dan tanda tangan diisi berurutan.' },
  { target: '#pos-penyerahan', title: 'POS Penyerahan', text: 'Foto penyerahan, lalu selesaikan setelah semua syarat terpenuhi.' },
  { target: '[aria-label="Langkah berikutnya"]', title: 'Langkah berikutnya', text: 'Selalu menunjukkan satu hal yang harus dikerjakan. Ketuk untuk langsung menuju.' },
];
