import { ApiError, getCSRFToken } from './api';

type UploadOptions = {
  /** POST by default; PUT replaces a stored file (e.g. a BA scan). */
  method?: 'POST' | 'PUT';
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
  /** No progress for this long while sending: the request is dropped. */
  stallMs?: number;
  /** Everything sent but no answer for this long: the request is dropped. */
  answerMs?: number;
};

/** Sending stopped without an error (common on phones after the screen was
 * off or another app was used): the request is dropped so it can be retried. */
export const UPLOAD_STALLED_MESSAGE = 'Unggahan berhenti tanpa kabar, dicoba lagi';
const STALL_MS = 60_000;
const ANSWER_MS = 120_000;

type ErrorResponse = {
  error?: { code?: string; message?: string; fields?: Record<string, string> };
};

function parseJSON(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function uploadRequest<T>(path: string, form: FormData, options: UploadOptions = {}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    let stalled = false;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    // Restarted on every sign of life; when it fires the request is dropped.
    const watch = (ms: number) => {
      if (watchdog) clearTimeout(watchdog);
      watchdog = setTimeout(() => { stalled = true; xhr.abort(); }, ms);
    };

    const cleanup = () => {
      if (watchdog) clearTimeout(watchdog);
      xhr.removeEventListener('load', handleLoad);
      xhr.removeEventListener('error', handleNetworkError);
      xhr.removeEventListener('abort', handleAbort);
      xhr.upload.removeEventListener('progress', handleProgress);
      options.signal?.removeEventListener('abort', handleSignalAbort);
    };
    const succeed = (value: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const handleProgress = (event: ProgressEvent) => {
      if (event.lengthComputable && event.total > 0 && event.loaded >= event.total) watch(options.answerMs ?? ANSWER_MS);
      else watch(options.stallMs ?? STALL_MS);
      if (!event.lengthComputable || event.total <= 0) return;
      const percent = Math.max(0, Math.min(100, Math.round((event.loaded / event.total) * 100)));
      options.onProgress?.(percent);
    };
    const handleLoad = () => {
      const payload = parseJSON(xhr.responseText) as ErrorResponse | undefined;
      if (xhr.status === 401) {
        window.location.assign('/login?notice=session_expired');
        fail(new ApiError(401, 'unauthorized', 'Sesi login telah berakhir'));
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        fail(new ApiError(
          xhr.status,
          payload?.error?.code ?? 'request_failed',
          payload?.error?.message ?? 'Permintaan tidak dapat diproses',
          payload?.error?.fields,
        ));
        return;
      }
      succeed(payload as T);
    };
    const handleNetworkError = () => fail(new Error('Koneksi terputus saat mengunggah berkas'));
    // A stalled request is a network failure (retried), not a cancel by the user.
    const handleAbort = () => fail(stalled ? new Error(UPLOAD_STALLED_MESSAGE) : new DOMException('Unggahan dibatalkan', 'AbortError'));
    const handleSignalAbort = () => xhr.abort();

    xhr.addEventListener('load', handleLoad);
    xhr.addEventListener('error', handleNetworkError);
    xhr.addEventListener('abort', handleAbort);
    xhr.upload.addEventListener('progress', handleProgress);
    options.signal?.addEventListener('abort', handleSignalAbort, { once: true });

    xhr.open(options.method ?? 'POST', path);
    xhr.withCredentials = true;
    const csrfToken = getCSRFToken();
    if (csrfToken) xhr.setRequestHeader('X-CSRF-Token', csrfToken);

    if (options.signal?.aborted) {
      handleAbort();
      return;
    }
    xhr.send(form);
    watch(options.stallMs ?? STALL_MS);
  });
}
