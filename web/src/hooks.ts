import { useCallback, useMemo, useSyncExternalStore } from 'react';

/** Below Tailwind's `md` breakpoint the app switches to the phone layout. */
const PHONE = '(max-width: 767px)';

export function useMediaQuery(media: string) {
  const query = useMemo(() => window.matchMedia(media), [media]);
  const subscribe = useCallback((onChange: () => void) => {
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [query]);
  return useSyncExternalStore(subscribe, () => query.matches);
}

export function useIsMobile() {
  return useMediaQuery(PHONE);
}
