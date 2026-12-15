import * as Dialog from '@radix-ui/react-dialog';
import { type ChatHistoryItem } from '~/lib/persistence';

interface HistoryItemProps {
  item: ChatHistoryItem;
  onDelete?: (event: React.UIEvent) => void;
}

export function HistoryItem({ item, onDelete }: HistoryItemProps) {
  return (
    <div className="group rounded-md text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary hover:bg-bolt-elements-background-depth-3 overflow-hidden flex justify-between items-center px-2 py-1">
      <a href={`/chat/${item.urlId}`} className="flex w-full relative truncate block pr-8">
        {item.description}
        <div className="absolute right-0 z-1 top-0 bottom-0 bg-gradient-to-l from-bolt-elements-background-depth-2 group-hover:from-bolt-elements-background-depth-3 to-transparent w-10 flex justify-end sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
          <div className="flex items-center p-1 text-bolt-elements-textSecondary hover:text-bolt-elements-item-contentDanger">
            <Dialog.Trigger asChild>
              <button
                aria-label="Delete chat"
                className="i-ph:trash scale-110"
                onClick={(event) => {
                  // we prevent the default so we don't trigger the anchor above
                  event.preventDefault();
                  onDelete?.(event);
                }}
              />
            </Dialog.Trigger>
          </div>
        </div>
      </a>
    </div>
  );
}
