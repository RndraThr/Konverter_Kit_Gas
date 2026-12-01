import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false, networkMode: 'always' },
    // Without a connection it is answered from this device (lib/offline), never held back.
    mutations: { retry: false, networkMode: 'always' },
  },
});
