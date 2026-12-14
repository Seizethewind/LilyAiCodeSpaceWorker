import { WebContainer, type PathWatcherEvent } from '@webcontainer/api';
import * as nodePath from 'node:path';
import { WORK_DIR, WORK_DIR_NAME } from '~/utils/constants';

interface WebContainerContext {
  loaded: boolean;
  isolated: boolean;
}

export const webcontainerContext: WebContainerContext = import.meta.hot?.data.webcontainerContext ?? {
  loaded: false,
  isolated: typeof window !== 'undefined' ? Boolean(window.crossOriginIsolated) : false,
};

if (import.meta.hot) {
  import.meta.hot.data.webcontainerContext = webcontainerContext;
}

function createFallbackWebContainer(): WebContainer {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>([WORK_DIR]);
  const watchers = new Set<(events: PathWatcherEvent[]) => void>();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const normalize = (target: string) => {
    const cleaned = target.replace(/\/+$/, '');

    if (!cleaned || cleaned === '.') {
      return WORK_DIR;
    }

    return cleaned.startsWith('/') ? nodePath.posix.resolve(cleaned) : nodePath.posix.resolve(WORK_DIR, cleaned);
  };

  const emitEvent = (type: PathWatcherEvent['type'], path: string, buffer?: Uint8Array) => {
    const event = {
      type,
      path,
      mtime: Date.now(),
      ino: 0,
      ...(buffer !== undefined ? { buffer } : {}),
    } as PathWatcherEvent;

    for (const cb of watchers) {
      cb([event]);
    }
  };

  const ensureParentDirs = (filePath: string) => {
    const parts = nodePath.posix.dirname(filePath).split('/').filter(Boolean);
    let current = '';

    for (const part of parts) {
      current += `/${part}`;

      if (current.startsWith(WORK_DIR) && !dirs.has(current)) {
        dirs.add(current);
        emitEvent('add_dir', current);
      }
    }
  };

  const fallback = {
    workdir: WORK_DIR,
    fs: {
      async mkdir(dirPath: string) {
        const resolved = normalize(dirPath);

        if (!dirs.has(resolved)) {
          ensureParentDirs(`${resolved}/placeholder`);
          dirs.add(resolved);
          emitEvent('add_dir', resolved);
        }
      },
      async writeFile(filePath: string, data: string | Uint8Array) {
        const resolved = normalize(filePath);
        ensureParentDirs(resolved);

        const bytes = typeof data === 'string' ? encoder.encode(data) : data;
        const existed = files.has(resolved);
        files.set(resolved, bytes);
        emitEvent(existed ? 'change' : 'add_file', resolved, bytes);
      },
      async readFile(filePath: string, encoding?: string) {
        const resolved = normalize(filePath);
        const bytes = files.get(resolved);

        if (!bytes) {
          throw new Error(`ENOENT: no such file '${resolved}'`);
        }

        return encoding ? decoder.decode(bytes) : bytes;
      },
      async rm(targetPath: string, options?: { recursive?: boolean }) {
        const resolved = normalize(targetPath);

        if (files.delete(resolved)) {
          emitEvent('remove_file', resolved);
        }

        if (options?.recursive) {
          for (const existing of Array.from(files.keys())) {
            if (existing.startsWith(`${resolved}/`)) {
              files.delete(existing);
              emitEvent('remove_file', existing);
            }
          }

          for (const dir of Array.from(dirs)) {
            if (dir === resolved || dir.startsWith(`${resolved}/`)) {
              dirs.delete(dir);
              emitEvent('remove_dir', dir);
            }
          }
        }
      },
    },
    on() {
      return () => undefined;
    },
    internal: {
      watchPaths(_options: unknown, callback: (events: PathWatcherEvent[]) => void) {
        watchers.add(callback);

        return () => {
          watchers.delete(callback);
        };
      },
    },
    async spawn(command: string) {
      const isInteractiveShell = command.includes('jsh');
      const notice =
        '\x1b[33mWebContainer shell requires Cross-Origin Isolation. Open this app in a standalone tab or deployed Cloudflare Worker URL to run live Node/shell commands.\x1b[0m\r\n';
      const initialChunk = isInteractiveShell ? `\x1b]654;interactive\x07${notice}` : notice;

      const output = new ReadableStream<string>({
        start(controller) {
          controller.enqueue(initialChunk);

          if (!isInteractiveShell) {
            controller.close();
          }
        },
      });

      const input = new WritableStream<string>({
        write() {
          // no-op in fallback mode
        },
      });

      return {
        input,
        output,
        exit: Promise.resolve(isInteractiveShell ? 0 : 1),
        kill() {
          // no-op
        },
        resize() {
          // no-op
        },
      };
    },
  };

  return fallback as unknown as WebContainer;
}

export let webcontainer: Promise<WebContainer> = new Promise(() => {
  // noop for ssr
});

if (!import.meta.env.SSR) {
  webcontainer =
    import.meta.hot?.data.webcontainer ??
    Promise.resolve()
      .then(() => {
        if (!window.crossOriginIsolated) {
          webcontainerContext.isolated = false;
          webcontainerContext.loaded = true;

          return createFallbackWebContainer();
        }

        webcontainerContext.isolated = true;

        return WebContainer.boot({ workdirName: WORK_DIR_NAME });
      })
      .then((instance) => {
        webcontainerContext.loaded = true;
        return instance;
      });

  if (import.meta.hot) {
    import.meta.hot.data.webcontainer = webcontainer;
  }
}
