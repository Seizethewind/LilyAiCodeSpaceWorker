import { useStore } from '@nanostores/react';
import { ClientOnly } from 'remix-utils/client-only';
import { chatStore } from '~/lib/stores/chat';
import { toggleSidebar } from '~/lib/stores/ui';
import { classNames } from '~/utils/classNames';
import { HeaderActionButtons } from './HeaderActionButtons.client';
import { WorkspaceConnectButton } from './WorkspaceConnectButton.client';
import { ChatDescription } from '~/lib/persistence/ChatDescription.client';

export function Header() {
  const chat = useStore(chatStore);

  return (
    <header
      className={classNames(
        'flex items-center gap-2 bg-bolt-elements-background-depth-1 px-2.5 sm:px-5 border-b h-[var(--header-height)] shrink-0',
        {
          'border-transparent': !chat.started,
          'border-bolt-elements-borderColor': chat.started,
        },
      )}
    >
      <div className="flex items-center gap-1 sm:gap-2 z-logo text-bolt-elements-textPrimary shrink-0">
        <button
          type="button"
          onClick={() => toggleSidebar()}
          aria-label="Open chat history and settings"
          className="flex items-center justify-center min-w-[40px] min-h-[40px] sm:min-w-[34px] sm:min-h-[34px] rounded-md bg-transparent hover:bg-bolt-elements-item-backgroundActive text-bolt-elements-textPrimary transition-theme"
        >
          <div className="i-ph:sidebar-simple-duotone text-xl" />
        </button>
        <a href="/" className="text-2xl font-semibold text-accent flex items-center shrink-0">
          <span className="i-bolt:logo-text?mask w-[46px] inline-block" />
        </a>
      </div>
      <span className="flex-1 min-w-0 px-2 sm:px-4 truncate text-center text-sm sm:text-base text-bolt-elements-textPrimary">
        <ClientOnly>{() => <ChatDescription />}</ClientOnly>
      </span>
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        <ClientOnly>{() => <WorkspaceConnectButton />}</ClientOnly>
        {chat.started && (
          <ClientOnly>
            {() => (
              <div className="hidden sm:block mr-1">
                <HeaderActionButtons />
              </div>
            )}
          </ClientOnly>
        )}
      </div>
    </header>
  );
}
