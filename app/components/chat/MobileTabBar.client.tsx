import { useStore } from '@nanostores/react';
import { computed } from 'nanostores';
import { setMobilePane } from '~/lib/stores/mobileNavigation.client';
import { mobilePaneStore, type MobilePane } from '~/lib/stores/ui';
import { workbenchStore } from '~/lib/stores/workbench';
import { classNames } from '~/utils/classNames';

export function MobileTabBar() {
  const mobilePane = useStore(mobilePaneStore);
  const hasPreview = useStore(computed(workbenchStore.previews, (previews) => previews.length > 0));

  const tabs: Array<{ id: MobilePane; label: string; icon: string; dot?: boolean }> = [
    { id: 'chat', label: 'Chat', icon: 'i-bolt:chat' },
    { id: 'code', label: 'Code', icon: 'i-ph:code-bold' },
    { id: 'preview', label: 'Preview', icon: 'i-ph:browser-duotone', dot: hasPreview },
  ];

  return (
    <div
      role="tablist"
      aria-label="Workspace views"
      className="sm:hidden flex items-center gap-1 px-2 h-[42px] border-b border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 shrink-0 z-10"
    >
      {tabs.map((tab) => {
        const active = mobilePane === tab.id;

        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => setMobilePane(tab.id)}
            className={classNames(
              'flex-1 h-[34px] rounded-md text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-theme',
              {
                'bg-bolt-elements-item-backgroundAccent text-bolt-elements-item-contentAccent': active,
                'bg-transparent text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary': !active,
              },
            )}
          >
            <span className={classNames(tab.icon, 'text-sm shrink-0')} />
            <span>{tab.label}</span>
            {tab.dot && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />}
          </button>
        );
      })}
    </div>
  );
}
