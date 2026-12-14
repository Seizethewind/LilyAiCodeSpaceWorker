import { useStore } from '@nanostores/react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Panel, PanelGroup, PanelResizeHandle, type ImperativePanelHandle } from 'react-resizable-panels';
import {
  CodeMirrorEditor,
  type EditorDocument,
  type EditorSettings,
  type OnChangeCallback as OnEditorChange,
  type OnSaveCallback as OnEditorSave,
  type OnScrollCallback as OnEditorScroll,
} from '~/components/editor/codemirror/CodeMirrorEditor';
import { IconButton } from '~/components/ui/IconButton';
import { PanelHeader } from '~/components/ui/PanelHeader';
import { PanelHeaderButton } from '~/components/ui/PanelHeaderButton';
import { shortcutEventEmitter } from '~/lib/hooks';
import type { FileMap } from '~/lib/stores/files';
import { themeStore } from '~/lib/stores/theme';
import { useIsMobileViewport } from '~/lib/stores/ui';
import { workbenchStore } from '~/lib/stores/workbench';
import { classNames } from '~/utils/classNames';
import { WORK_DIR } from '~/utils/constants';
import { renderLogger } from '~/utils/logger';
import { FileBreadcrumb } from './FileBreadcrumb';
import { FileTree } from './FileTree';
import { Terminal, type TerminalRef } from './terminal/Terminal';

interface EditorPanelProps {
  files?: FileMap;
  unsavedFiles?: Set<string>;
  editorDocument?: EditorDocument;
  selectedFile?: string | undefined;
  isStreaming?: boolean;
  onEditorChange?: OnEditorChange;
  onEditorScroll?: OnEditorScroll;
  onFileSelect?: (value?: string) => void;
  onFileSave?: OnEditorSave;
  onFileReset?: () => void;
}

const MAX_TERMINALS = 3;
const DEFAULT_TERMINAL_SIZE = 25;
const DEFAULT_EDITOR_SIZE = 100 - DEFAULT_TERMINAL_SIZE;

const editorSettings: EditorSettings = { tabSize: 2 };

export const EditorPanel = memo(
  ({
    files,
    unsavedFiles,
    editorDocument,
    selectedFile,
    isStreaming,
    onFileSelect,
    onEditorChange,
    onEditorScroll,
    onFileSave,
    onFileReset,
  }: EditorPanelProps) => {
    renderLogger.trace('EditorPanel');

    const theme = useStore(themeStore);
    const showTerminal = useStore(workbenchStore.showTerminal);
    const isMobileViewport = useIsMobileViewport();

    const terminalRefs = useRef<Array<TerminalRef | null>>([]);
    const terminalPanelRef = useRef<ImperativePanelHandle>(null);
    const terminalToggledByShortcut = useRef(false);

    const [activeTerminal, setActiveTerminal] = useState(0);
    const [terminalCount, setTerminalCount] = useState(1);
    const [mobileFileDrawerOpen, setMobileFileDrawerOpen] = useState(false);

    const activeFileSegments = useMemo(() => {
      if (!editorDocument) {
        return undefined;
      }

      return editorDocument.filePath.split('/');
    }, [editorDocument]);

    const activeFileUnsaved = useMemo(() => {
      return editorDocument !== undefined && unsavedFiles?.has(editorDocument.filePath);
    }, [editorDocument, unsavedFiles]);

    useEffect(() => {
      if (!isMobileViewport) {
        setMobileFileDrawerOpen(false);
      }
    }, [isMobileViewport]);

    useEffect(() => {
      const unsubscribeFromEventEmitter = shortcutEventEmitter.on('toggleTerminal', () => {
        terminalToggledByShortcut.current = true;
      });

      const unsubscribeFromThemeStore = themeStore.subscribe(() => {
        for (const ref of Object.values(terminalRefs.current)) {
          ref?.reloadStyles();
        }
      });

      return () => {
        unsubscribeFromEventEmitter();
        unsubscribeFromThemeStore();
      };
    }, []);

    useEffect(() => {
      const { current: terminal } = terminalPanelRef;

      if (!terminal) {
        return;
      }

      const isCollapsed = terminal.isCollapsed();

      if (!showTerminal && !isCollapsed) {
        terminal.collapse();
      } else if (showTerminal && isCollapsed) {
        terminal.resize(DEFAULT_TERMINAL_SIZE);
      }

      terminalToggledByShortcut.current = false;
    }, [showTerminal]);

    const addTerminal = () => {
      if (terminalCount < MAX_TERMINALS) {
        setTerminalCount(terminalCount + 1);
        setActiveTerminal(terminalCount);
      }
    };

    return (
      <PanelGroup direction="vertical">
        <Panel defaultSize={showTerminal ? DEFAULT_EDITOR_SIZE : 100} minSize={20}>
          <PanelGroup direction="horizontal">
            {!isMobileViewport && (
              <>
                <Panel defaultSize={20} minSize={10} collapsible>
                  <div className="flex flex-col border-r border-bolt-elements-borderColor h-full">
                    <PanelHeader>
                      <div className="i-ph:tree-structure-duotone shrink-0" />
                      Files
                    </PanelHeader>
                    <FileTree
                      className="h-full"
                      files={files}
                      hideRoot
                      unsavedFiles={unsavedFiles}
                      rootFolder={WORK_DIR}
                      selectedFile={selectedFile}
                      onFileSelect={onFileSelect}
                    />
                  </div>
                </Panel>
                <PanelResizeHandle />
              </>
            )}
            <Panel className="relative flex flex-col" defaultSize={isMobileViewport ? 100 : 80} minSize={20}>
              <PanelHeader className="gap-1.5 overflow-x-auto">
                {isMobileViewport && (
                  <PanelHeaderButton
                    className="shrink-0 text-xs px-2 py-1 min-h-[30px]"
                    onClick={() => setMobileFileDrawerOpen((prev) => !prev)}
                  >
                    <div className="i-ph:tree-structure-duotone text-sm" />
                    Files
                  </PanelHeaderButton>
                )}
                {activeFileSegments?.length ? (
                  <div className="flex items-center flex-1 min-w-0 text-sm">
                    <FileBreadcrumb
                      pathSegments={activeFileSegments}
                      files={files}
                      onFileSelect={(filePath) => {
                        onFileSelect?.(filePath);
                        setMobileFileDrawerOpen(false);
                      }}
                    />
                    {activeFileUnsaved && (
                      <div className="flex gap-1 ml-auto shrink-0">
                        <PanelHeaderButton onClick={onFileSave}>
                          <div className="i-ph:floppy-disk-duotone" />
                          Save
                        </PanelHeaderButton>
                        <PanelHeaderButton onClick={onFileReset}>
                          <div className="i-ph:clock-counter-clockwise-duotone" />
                          Reset
                        </PanelHeaderButton>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex-1" />
                )}
                {isMobileViewport && (
                  <PanelHeaderButton
                    className={classNames('shrink-0 text-xs px-2 py-1 min-h-[30px] ml-auto', {
                      'text-bolt-elements-item-contentAccent! bg-bolt-elements-item-backgroundAccent!': showTerminal,
                    })}
                    onClick={() => workbenchStore.toggleTerminal(!showTerminal)}
                  >
                    <div className="i-ph:terminal text-sm" />
                    <span className="hidden min-[390px]:inline">Terminal</span>
                  </PanelHeaderButton>
                )}
              </PanelHeader>
              <div className="relative h-full flex-1 overflow-hidden">
                <CodeMirrorEditor
                  theme={theme}
                  editable={!isStreaming && editorDocument !== undefined}
                  settings={editorSettings}
                  doc={editorDocument}
                  autoFocusOnDocumentChange={!isMobileViewport}
                  onScroll={onEditorScroll}
                  onChange={onEditorChange}
                  onSave={onFileSave}
                />
                {isMobileViewport && mobileFileDrawerOpen && (
                  <div className="absolute inset-0 z-20 flex">
                    <div className="flex flex-col w-[min(280px,82vw)] h-full bg-bolt-elements-background-depth-2 border-r border-bolt-elements-borderColor shadow-xl z-10">
                      <PanelHeader className="justify-between">
                        <div className="flex items-center gap-1.5">
                          <div className="i-ph:tree-structure-duotone shrink-0" />
                          <span>Files</span>
                        </div>
                        <IconButton
                          icon="i-ph:x"
                          size="md"
                          title="Close files"
                          onClick={() => setMobileFileDrawerOpen(false)}
                        />
                      </PanelHeader>
                      <FileTree
                        className="flex-1 h-full"
                        files={files}
                        hideRoot
                        unsavedFiles={unsavedFiles}
                        rootFolder={WORK_DIR}
                        selectedFile={selectedFile}
                        onFileSelect={(filePath) => {
                          onFileSelect?.(filePath);
                          setMobileFileDrawerOpen(false);
                        }}
                      />
                    </div>
                    <div
                      className="flex-1 bg-black/45"
                      onClick={() => setMobileFileDrawerOpen(false)}
                      aria-hidden="true"
                    />
                  </div>
                )}
              </div>
            </Panel>
          </PanelGroup>
        </Panel>
        <PanelResizeHandle />
        <Panel
          ref={terminalPanelRef}
          defaultSize={showTerminal ? DEFAULT_TERMINAL_SIZE : 0}
          minSize={10}
          collapsible
          onExpand={() => {
            if (!terminalToggledByShortcut.current) {
              workbenchStore.toggleTerminal(true);
            }
          }}
          onCollapse={() => {
            if (!terminalToggledByShortcut.current) {
              workbenchStore.toggleTerminal(false);
            }
          }}
        >
          <div className="h-full">
            <div className="bg-bolt-elements-terminals-background h-full flex flex-col">
              <div className="flex items-center bg-bolt-elements-background-depth-2 border-y border-bolt-elements-borderColor gap-1.5 min-h-[34px] p-2 overflow-x-auto">
                {Array.from({ length: terminalCount }, (_, index) => {
                  const isActive = activeTerminal === index;

                  return (
                    <button
                      key={index}
                      className={classNames(
                        'flex items-center text-xs sm:text-sm cursor-pointer gap-1.5 px-2.5 sm:px-3 py-1.5 sm:py-2 h-full whitespace-nowrap rounded-full',
                        {
                          'bg-bolt-elements-terminals-buttonBackground text-bolt-elements-textPrimary': isActive,
                          'bg-bolt-elements-background-depth-2 text-bolt-elements-textSecondary hover:bg-bolt-elements-terminals-buttonBackground':
                            !isActive,
                        },
                      )}
                      onClick={() => setActiveTerminal(index)}
                    >
                      <div className="i-ph:terminal-window-duotone text-base sm:text-lg" />
                      Terminal {terminalCount > 1 && index + 1}
                    </button>
                  );
                })}
                {terminalCount < MAX_TERMINALS && <IconButton icon="i-ph:plus" size="md" onClick={addTerminal} />}
                <IconButton
                  className="ml-auto shrink-0"
                  icon="i-ph:caret-down"
                  title="Close"
                  size="md"
                  onClick={() => workbenchStore.toggleTerminal(false)}
                />
              </div>
              {Array.from({ length: terminalCount }, (_, index) => {
                const isActive = activeTerminal === index;

                return (
                  <Terminal
                    key={index}
                    className={classNames('h-full overflow-hidden', {
                      hidden: !isActive,
                    })}
                    ref={(ref) => {
                      terminalRefs.current[index] = ref;
                    }}
                    onTerminalReady={(terminal) => workbenchStore.attachTerminal(terminal)}
                    onTerminalResize={(cols, rows) => workbenchStore.onTerminalResize(cols, rows)}
                    theme={theme}
                  />
                );
              })}
            </div>
          </div>
        </Panel>
      </PanelGroup>
    );
  },
);
