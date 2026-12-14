import { useStore } from '@nanostores/react';
import { AnimatePresence, motion, type Variants } from 'framer-motion';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { Dialog, DialogButton, DialogDescription, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import { IconButton } from '~/components/ui/IconButton';
import { ThemeSwitch } from '~/components/ui/ThemeSwitch';
import { db, deleteById, getAll, chatId, type ChatHistoryItem } from '~/lib/persistence';
import { sidebarOpenStore } from '~/lib/stores/ui';
import { cubicEasingFn } from '~/utils/easings';
import { logger } from '~/utils/logger';
import { HistoryItem } from './HistoryItem';
import { binDates } from './date-binning';

const menuVariants = {
  closed: {
    opacity: 0,
    visibility: 'hidden',
    x: '-100%',
    transition: {
      duration: 0.2,
      ease: cubicEasingFn,
    },
  },
  open: {
    opacity: 1,
    visibility: 'initial',
    x: 0,
    transition: {
      duration: 0.2,
      ease: cubicEasingFn,
    },
  },
} satisfies Variants;

type DialogContent = { type: 'delete'; item: ChatHistoryItem } | null;

export function Menu() {
  const menuRef = useRef<HTMLDivElement>(null);
  const openedByHoverRef = useRef(false);
  const open = useStore(sidebarOpenStore);
  const [list, setList] = useState<ChatHistoryItem[]>([]);
  const [dialogContent, setDialogContent] = useState<DialogContent>(null);

  const loadEntries = useCallback(() => {
    if (db) {
      getAll(db)
        .then((list) => list.filter((item) => item.urlId && item.description))
        .then(setList)
        .catch((error) => toast.error(error.message));
    }
  }, []);

  const deleteItem = useCallback((event: React.UIEvent, item: ChatHistoryItem) => {
    event.preventDefault();

    if (db) {
      deleteById(db, item.id)
        .then(() => {
          loadEntries();

          if (chatId.get() === item.id) {
            // hard page navigation to clear the stores
            window.location.pathname = '/';
          }
        })
        .catch((error) => {
          toast.error('Failed to delete conversation');
          logger.error(error);
        });
    }
  }, []);

  const closeDialog = () => {
    setDialogContent(null);
  };

  useEffect(() => {
    if (open) {
      loadEntries();
    } else {
      openedByHoverRef.current = false;
    }
  }, [open, loadEntries]);

  useEffect(() => {
    const enterThreshold = 40;
    const exitThreshold = 40;
    const hasFinePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

    function onMouseMove(event: MouseEvent) {
      if (!hasFinePointer) {
        return;
      }

      if (event.pageX < enterThreshold && !sidebarOpenStore.get()) {
        openedByHoverRef.current = true;
        sidebarOpenStore.set(true);
      }

      if (
        openedByHoverRef.current &&
        menuRef.current &&
        event.clientX > menuRef.current.getBoundingClientRect().right + exitThreshold
      ) {
        openedByHoverRef.current = false;
        sidebarOpenStore.set(false);
      }
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && sidebarOpenStore.get()) {
        sidebarOpenStore.set(false);
      }
    }

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  return (
    <>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={() => sidebarOpenStore.set(false)}
            className="fixed inset-0 bg-black/40 backdrop-blur-[1px] z-sidebar"
            aria-hidden="true"
          />
        )}
      </AnimatePresence>
      <motion.div
        ref={menuRef}
        initial="closed"
        animate={open ? 'open' : 'closed'}
        variants={menuVariants}
        className="flex flex-col side-menu fixed top-0 left-0 w-[min(320px,85vw)] sm:w-[350px] h-full bg-bolt-elements-background-depth-2 border-r rounded-r-3xl border-bolt-elements-borderColor z-sidebar shadow-xl shadow-bolt-elements-sidebar-dropdownShadow text-sm"
      >
        <div className="flex items-center justify-between px-4 h-[var(--header-height)] shrink-0">
          <span className="text-sm font-medium text-bolt-elements-textSecondary sm:hidden">Workspace Menu</span>
          <IconButton
            icon="i-ph:x"
            size="lg"
            title="Close menu"
            className="ml-auto min-w-[40px] min-h-[40px] flex items-center justify-center sm:hidden"
            onClick={() => sidebarOpenStore.set(false)}
          />
        </div>
        <div className="flex-1 flex flex-col h-full w-full overflow-hidden">
          <div className="p-4">
            <a
              href="/"
              onClick={() => sidebarOpenStore.set(false)}
              className="flex gap-2 items-center min-h-[42px] bg-bolt-elements-sidebar-buttonBackgroundDefault text-bolt-elements-sidebar-buttonText hover:bg-bolt-elements-sidebar-buttonBackgroundHover rounded-md p-2.5 transition-theme"
            >
              <span className="inline-block i-bolt:chat scale-110" />
              Start new chat
            </a>
          </div>
          <div className="text-bolt-elements-textPrimary font-medium pl-6 pr-5 my-2">Your Chats</div>
          <div
            className="flex-1 overflow-y-auto pl-4 pr-5 pb-5"
            onClick={(event) => {
              if ((event.target as HTMLElement).closest('a')) {
                sidebarOpenStore.set(false);
              }
            }}
          >
            {list.length === 0 && <div className="pl-2 text-bolt-elements-textTertiary">No previous conversations</div>}
            <DialogRoot open={dialogContent !== null}>
              {binDates(list).map(({ category, items }) => (
                <div key={category} className="mt-4 first:mt-0 space-y-1">
                  <div className="text-bolt-elements-textTertiary sticky top-0 z-1 bg-bolt-elements-background-depth-2 pl-2 pt-2 pb-1">
                    {category}
                  </div>
                  {items.map((item) => (
                    <HistoryItem
                      key={item.id}
                      item={item}
                      onDelete={() => setDialogContent({ type: 'delete', item })}
                    />
                  ))}
                </div>
              ))}
              <Dialog onBackdrop={closeDialog} onClose={closeDialog}>
                {dialogContent?.type === 'delete' && (
                  <>
                    <DialogTitle>Delete Chat?</DialogTitle>
                    <DialogDescription asChild>
                      <div>
                        <p>
                          You are about to delete <strong>{dialogContent.item.description}</strong>.
                        </p>
                        <p className="mt-1">Are you sure you want to delete this chat?</p>
                      </div>
                    </DialogDescription>
                    <div className="px-5 pb-4 bg-bolt-elements-background-depth-2 flex gap-2 justify-end">
                      <DialogButton type="secondary" onClick={closeDialog}>
                        Cancel
                      </DialogButton>
                      <DialogButton
                        type="danger"
                        onClick={(event) => {
                          deleteItem(event, dialogContent.item);
                          closeDialog();
                        }}
                      >
                        Delete
                      </DialogButton>
                    </div>
                  </>
                )}
              </Dialog>
            </DialogRoot>
          </div>
          <div className="flex items-center border-t border-bolt-elements-borderColor p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
            <ThemeSwitch className="ml-auto" />
          </div>
        </div>
      </motion.div>
    </>
  );
}
