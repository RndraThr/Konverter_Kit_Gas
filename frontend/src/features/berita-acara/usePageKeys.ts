import { useEffect, useRef, type RefObject } from 'react';

type Options = {
  /** Current page, 1-based. */
  page: number;
  count: number;
  setPage: (page: number) => void;
  onZoom?: (direction: 1 | -1) => void;
  onFullscreen?: () => void;
  onDownload?: () => void;
};

const typing = (target: EventTarget | null) => {
  const element = target as HTMLElement | null;
  return !!element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT' || element.isContentEditable);
};

/**
 * Keys of a document preview, while the pointer is over it or it has focus:
 * ← → / PageUp PageDown turn pages, Home End go to the first or last page,
 * + − zoom, F full screen, D download. Typing in a field is left alone.
 */
export function usePageKeys(box: RefObject<HTMLElement | null>, options: Options) {
  const latest = useRef(options);
  latest.current = options;
  // The box shows up once the document is there: listen from then on.
  const ready = options.count > 0;
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    let hovered = false;
    const enter = () => { hovered = true; };
    const leave = () => { hovered = false; };
    element.addEventListener('pointerenter', enter);
    element.addEventListener('pointerleave', leave);
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || typing(event.target)) return;
      if (!hovered && !element.contains(document.activeElement)) return;
      const { page, count, setPage, onZoom, onFullscreen, onDownload } = latest.current;
      const go = (next: number) => setPage(Math.min(Math.max(next, 1), Math.max(count, 1)));
      switch (event.key) {
        case 'ArrowRight': case 'PageDown': go(page + 1); break;
        case 'ArrowLeft': case 'PageUp': go(page - 1); break;
        case 'Home': go(1); break;
        case 'End': go(count); break;
        case '+': case '=': if (!onZoom) return; onZoom(1); break;
        case '-': if (!onZoom) return; onZoom(-1); break;
        case 'f': case 'F': if (!onFullscreen) return; onFullscreen(); break;
        case 'd': case 'D': if (!onDownload) return; onDownload(); break;
        default: return;
      }
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      element.removeEventListener('pointerenter', enter);
      element.removeEventListener('pointerleave', leave);
      window.removeEventListener('keydown', onKey);
    };
  }, [box, ready]);
}

/** Full screen for a preview box (Esc leaves it, as the browser does). */
export function toggleFullscreen(element: HTMLElement | null) {
  if (!element) return;
  if (document.fullscreenElement) void document.exitFullscreen?.();
  else void element.requestFullscreen?.();
}
