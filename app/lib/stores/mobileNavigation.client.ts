import { chatStore } from './chat';
import { mobilePaneStore, type MobilePane } from './ui';
import { workbenchStore } from './workbench';

export function setMobilePane(pane: MobilePane) {
  mobilePaneStore.set(pane);

  if (pane === 'chat') {
    chatStore.setKey('showChat', true);
    return;
  }

  workbenchStore.currentView.set(pane);
  workbenchStore.showWorkbench.set(true);
}
