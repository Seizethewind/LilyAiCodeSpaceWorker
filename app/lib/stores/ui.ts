import { atom } from 'nanostores';
import { useEffect, useState } from 'react';

export type MobilePane = 'chat' | 'code' | 'preview';

export const sidebarOpenStore = atom<boolean>(false);
export const mobilePaneStore = atom<MobilePane>('chat');

export function toggleSidebar(open?: boolean) {
  sidebarOpenStore.set(typeof open === 'boolean' ? open : !sidebarOpenStore.get());
}

export function useIsMobileViewport() {
  const [isMobileViewport, setIsMobileViewport] = useState(() => {
    if (typeof window === 'undefined') {
      return false;
    }

    return window.innerWidth < 640;
  });

  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 639px)');
    const sync = () => setIsMobileViewport(mediaQuery.matches);

    sync();
    mediaQuery.addEventListener('change', sync);

    return () => {
      mediaQuery.removeEventListener('change', sync);
    };
  }, []);

  return isMobileViewport;
}
