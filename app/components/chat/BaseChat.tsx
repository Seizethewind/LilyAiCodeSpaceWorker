import { useStore } from '@nanostores/react';
import type { Message } from 'ai';
import React, { type RefCallback } from 'react';
import { ClientOnly } from 'remix-utils/client-only';
import { Menu } from '~/components/sidebar/Menu.client';
import { IconButton } from '~/components/ui/IconButton';
import { Workbench } from '~/components/workbench/Workbench.client';
import { mobilePaneStore } from '~/lib/stores/ui';
import { classNames } from '~/utils/classNames';
import { Messages } from './Messages.client';
import { MobileTabBar } from './MobileTabBar.client';
import { SendButton } from './SendButton.client';

import styles from './BaseChat.module.scss';

interface BaseChatProps {
  textareaRef?: React.RefObject<HTMLTextAreaElement> | undefined;
  messageRef?: RefCallback<HTMLDivElement> | undefined;
  scrollRef?: RefCallback<HTMLDivElement> | undefined;
  showChat?: boolean;
  chatStarted?: boolean;
  isStreaming?: boolean;
  messages?: Message[];
  enhancingPrompt?: boolean;
  promptEnhanced?: boolean;
  input?: string;
  handleStop?: () => void;
  sendMessage?: (event: React.UIEvent, messageInput?: string) => void;
  handleInputChange?: (event: React.ChangeEvent<HTMLTextAreaElement>) => void;
  enhancePrompt?: () => void;
}

export const BaseChat = React.forwardRef<HTMLDivElement, BaseChatProps>(
  (
    {
      textareaRef,
      messageRef,
      scrollRef,
      showChat = true,
      chatStarted = false,
      isStreaming = false,
      enhancingPrompt = false,
      promptEnhanced = false,
      messages,
      input = '',
      sendMessage,
      handleInputChange,
      enhancePrompt,
      handleStop,
    },
    ref,
  ) => {
    const mobilePane = useStore(mobilePaneStore);

    return (
      <div
        ref={ref}
        className={classNames(
          styles.BaseChat,
          'relative flex flex-1 min-h-0 h-full w-full overflow-hidden bg-bolt-elements-background-depth-1',
        )}
        data-chat-visible={showChat}
      >
        <ClientOnly>{() => <Menu />}</ClientOnly>
        <div className="flex flex-col flex-1 min-w-0 min-h-0 h-full overflow-hidden">
          {chatStarted && <ClientOnly>{() => <MobileTabBar />}</ClientOnly>}
          <div className="relative flex flex-1 min-h-0 w-full overflow-hidden">
            <div
              className={classNames(
                styles.Chat,
                'flex flex-col flex-grow min-w-0 sm:min-w-[var(--chat-min-width)] h-full min-h-0',
                {
                  'justify-between sm:justify-center': !chatStarted,
                  'max-sm:hidden': chatStarted && mobilePane !== 'chat',
                },
              )}
            >
              {!chatStarted && (
                <div
                  id="intro"
                  className="max-sm:flex-1 max-sm:flex max-sm:items-center max-sm:justify-center max-w-chat w-full mx-auto px-4 sm:px-6 sm:mb-6 shrink-0"
                >
                  <h1 className="text-3xl sm:text-5xl text-center font-bold text-bolt-elements-textPrimary text-balance">
                    Where ideas begin
                  </h1>
                </div>
              )}

              {chatStarted && (
                <div ref={scrollRef} className="flex-1 min-h-0 w-full overflow-y-auto px-2 sm:px-6 pt-3 sm:pt-6">
                  <ClientOnly>
                    {() => (
                      <Messages
                        ref={messageRef}
                        className="flex flex-col w-full max-w-chat px-1 sm:px-4 pb-4 sm:pb-6 mx-auto z-1"
                        messages={messages}
                        isStreaming={isStreaming}
                      />
                    )}
                  </ClientOnly>
                </div>
              )}

              <div
                className={classNames('relative w-full max-w-chat mx-auto z-prompt shrink-0 px-2.5 sm:px-6', {
                  'pt-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:pb-0 max-sm:bg-bolt-elements-background-depth-1 max-sm:border-t max-sm:border-bolt-elements-borderColor':
                    !chatStarted,
                  'pt-2 pb-[calc(0.625rem+env(safe-area-inset-bottom))] sm:pb-6 bg-bolt-elements-background-depth-1 max-sm:border-t max-sm:border-bolt-elements-borderColor':
                    chatStarted,
                })}
              >
                <div
                  className={classNames(
                    'relative shadow-sm border border-bolt-elements-borderColor bg-bolt-elements-prompt-background backdrop-filter backdrop-blur-[8px] rounded-lg overflow-hidden',
                  )}
                >
                  <textarea
                    ref={textareaRef}
                    className={classNames(
                      'w-full pl-3.5 sm:pl-4 pt-3 sm:pt-4 pr-14 sm:pr-16 focus:outline-none resize-none text-base sm:text-md text-bolt-elements-textPrimary placeholder-bolt-elements-textTertiary bg-transparent min-h-[52px] sm:min-h-[76px] max-h-[140px]',
                      {
                        'sm:max-h-[400px]': chatStarted,
                        'sm:max-h-[200px]': !chatStarted,
                      },
                    )}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        if (event.shiftKey) {
                          return;
                        }

                        event.preventDefault();
                        sendMessage?.(event);
                      }
                    }}
                    value={input}
                    onChange={(event) => {
                      handleInputChange?.(event);
                    }}
                    placeholder="How can Bolt help?"
                    translate="no"
                  />
                  <ClientOnly>
                    {() => (
                      <SendButton
                        show={input.length > 0 || isStreaming}
                        isStreaming={isStreaming}
                        onClick={(event) => {
                          if (isStreaming) {
                            handleStop?.();
                            return;
                          }

                          sendMessage?.(event);
                        }}
                      />
                    )}
                  </ClientOnly>
                  <div className="flex justify-between items-center text-sm px-3 pb-2.5 pt-1 sm:p-4 sm:pt-2">
                    <div className="flex gap-1 items-center">
                      <IconButton
                        title="Enhance prompt"
                        disabled={input.length === 0 || enhancingPrompt}
                        className={classNames('min-h-[36px] min-w-[36px] justify-center', {
                          'opacity-100!': enhancingPrompt,
                          'text-bolt-elements-item-contentAccent! enabled:hover:bg-bolt-elements-item-backgroundAccent!':
                            promptEnhanced,
                        })}
                        onClick={() => enhancePrompt?.()}
                      >
                        {enhancingPrompt ? (
                          <div className="i-svg-spinners:90-ring-with-bg text-bolt-elements-loader-progress text-xl" />
                        ) : (
                          <div className="i-bolt:stars text-xl" />
                        )}
                      </IconButton>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <ClientOnly>{() => <Workbench chatStarted={chatStarted} isStreaming={isStreaming} />}</ClientOnly>
          </div>
        </div>
      </div>
    );
  },
);
