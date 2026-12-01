import { useEffect, useSyncExternalStore } from 'react';

/**
 * Whether the header of the app (profile, notifications) is folded away. What
 * the user chose is kept on this browser; a page that needs the room may fold
 * it while it is open, and opening it there changes nothing elsewhere.
 */
const KEY = 'konkit.header.hidden';
const listeners = new Set<() => void>();
let chosen: boolean | null = null;
let page: boolean | null = null;

function preferred() {
  if (chosen === null) {
    try { chosen = window.localStorage.getItem(KEY) === 'true'; } catch { chosen = false; }
  }
  return chosen;
}
const snapshot = () => page ?? preferred();
const tell = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export const useHeaderHidden = () => useSyncExternalStore(subscribe, snapshot, snapshot);

export function setHeaderHidden(hidden: boolean) {
  if (page !== null) page = hidden;
  else {
    chosen = hidden;
    try { window.localStorage.setItem(KEY, String(hidden)); } catch { /* Only a preference. */ }
  }
  tell();
}

/** Folds the header for as long as the page asks for it. */
export function useFoldedHeader(active: boolean) {
  useEffect(() => {
    if (!active) return;
    page = true;
    tell();
    return () => { page = null; tell(); };
  }, [active]);
}

const phone = '(max-width: 900px)';
const onPhone = () => typeof window.matchMedia === 'function' && window.matchMedia(phone)?.matches === true;

/** The phone-sized layout, where the catalog and a number take turns. */
export function usePhoneLayout() {
  return useSyncExternalStore((listener) => {
    const query = typeof window.matchMedia === 'function' ? window.matchMedia(phone) : null;
    query?.addEventListener?.('change', listener);
    return () => query?.removeEventListener?.('change', listener);
  }, onPhone, () => false);
}
