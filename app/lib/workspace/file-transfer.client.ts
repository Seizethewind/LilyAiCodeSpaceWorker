import * as nodePath from 'node:path';
import { workbenchStore } from '~/lib/stores/workbench';
import { webcontainer } from '~/lib/webcontainer';

export interface FileWritePayload {
  path: string;
  content: string;
  encoding?: 'utf-8' | 'base64';
  open?: boolean;
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export function resolveConfinedPath(workdir: string, inputPath: string): { relativePath: string; fullPath: string } {
  const cleaned = inputPath.replace(/\0/g, '').trim();

  if (!cleaned) {
    throw new Error('File path cannot be empty.');
  }

  const normalizedWorkdir = nodePath.posix.resolve(workdir);
  const candidate = cleaned.startsWith('/')
    ? nodePath.posix.resolve(cleaned)
    : nodePath.posix.resolve(normalizedWorkdir, cleaned);

  if (candidate !== normalizedWorkdir && !candidate.startsWith(`${normalizedWorkdir}/`)) {
    throw new Error('Path traversal outside workspace directory is not allowed.');
  }

  const relativePath = nodePath.posix.relative(normalizedWorkdir, candidate);

  return {
    relativePath: relativePath || '.',
    fullPath: candidate,
  };
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';

  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }

  return btoa(binary);
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  return bytes;
}

function looksBinary(bytes: Uint8Array): boolean {
  const sampleSize = Math.min(bytes.byteLength, 512);

  for (let i = 0; i < sampleSize; i++) {
    if (bytes[i] === 0) {
      return true;
    }
  }

  return false;
}

function ensureParentFolders(workdir: string, fullPath: string) {
  const normalizedWorkdir = nodePath.posix.resolve(workdir);
  let current = nodePath.posix.dirname(fullPath);

  while (current.startsWith(`${normalizedWorkdir}/`) && current !== normalizedWorkdir) {
    if (!workbenchStore.files.get()[current]) {
      workbenchStore.files.setKey(current, { type: 'folder' });
    }

    current = nodePath.posix.dirname(current);
  }
}

export async function readWorkspaceFile(targetPath: string, requestedEncoding?: string) {
  const wc = await webcontainer;
  const { relativePath, fullPath } = resolveConfinedPath(wc.workdir, targetPath);

  if (relativePath === '.') {
    throw new Error('Cannot read workspace root directory as a file.');
  }

  const cached = workbenchStore.files.get()[fullPath];

  if (cached?.type === 'file' && !cached.isBinary && requestedEncoding !== 'base64') {
    return {
      path: fullPath,
      content: cached.content,
      encoding: 'utf-8' as const,
      isBinary: false,
    };
  }

  const rawBytes = await wc.fs.readFile(relativePath);
  const isBinary = cached?.type === 'file' ? cached.isBinary : looksBinary(rawBytes);

  if (requestedEncoding === 'base64' || isBinary) {
    return {
      path: fullPath,
      content: encodeBytesToBase64(rawBytes),
      encoding: 'base64' as const,
      isBinary,
    };
  }

  return {
    path: fullPath,
    content: utf8Decoder.decode(rawBytes),
    encoding: 'utf-8' as const,
    isBinary: false,
  };
}

export async function writeWorkspaceFile(input: FileWritePayload, openWorkbench = true) {
  const wc = await webcontainer;
  const { relativePath, fullPath } = resolveConfinedPath(wc.workdir, input.path);

  if (relativePath === '.') {
    throw new Error('Invalid file path.');
  }

  const folder = nodePath.posix.dirname(relativePath);

  if (folder && folder !== '.') {
    await wc.fs.mkdir(folder, { recursive: true });
    ensureParentFolders(wc.workdir, fullPath);
  }

  const encoding = input.encoding === 'base64' ? 'base64' : 'utf-8';

  if (encoding === 'base64') {
    const bytes = decodeBase64ToBytes(input.content);
    const isBinary = looksBinary(bytes);
    await wc.fs.writeFile(relativePath, bytes);
    workbenchStore.files.setKey(fullPath, {
      type: 'file',
      content: isBinary ? '' : utf8Decoder.decode(bytes),
      isBinary,
    });
  } else {
    await wc.fs.writeFile(relativePath, input.content);
    workbenchStore.files.setKey(fullPath, {
      type: 'file',
      content: input.content,
      isBinary: false,
    });
  }

  if (openWorkbench && input.open !== false) {
    if (!workbenchStore.showWorkbench.get()) {
      workbenchStore.showWorkbench.set(true);
    }

    workbenchStore.setSelectedFile(fullPath);
  }

  return { ok: true, path: fullPath, relativePath, encoding };
}

export async function sendWorkspaceFiles(files: FileWritePayload[], openWorkbench = true) {
  const written: Array<{ path: string; relativePath: string; encoding: string }> = [];

  for (let i = 0; i < files.length; i++) {
    const result = await writeWorkspaceFile({ ...files[i], open: i === 0 && openWorkbench }, openWorkbench);
    written.push({ path: result.path, relativePath: result.relativePath, encoding: result.encoding });
  }

  return {
    ok: true,
    count: written.length,
    files: written,
  };
}
