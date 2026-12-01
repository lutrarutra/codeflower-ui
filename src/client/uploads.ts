// Files sent from the user's computer to a sandbox in chunks over its
// connection (`_codeflower/files/upload`), with a few chunks on the way at
// once and the SHA-256 checked by the sandbox: the page's file tree
// (web/lib/transfers.svelte.ts) and the chat's attachments (chat/lib/attachments.ts),
// in the page and in VS Code alike.
import type { ContentBlock } from '@agentclientprotocol/sdk';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { UploadTarget, UploadedFile } from './codeflower.ts';
import { ATTACHMENT_META, type Attachment, type UploadCall } from '../protocol/messages.ts';

/** What an upload needs of a sandbox's connection (`WorkerConnection`, or a chat's host). */
export interface UploadConnection {
  uploadStart(target: UploadTarget, size: number): Promise<{ uploadId: string; chunkBytes: number }>;
  uploadChunk(uploadId: string, offset: number, data: string): Promise<{ received: number }>;
  uploadFinish(uploadId: string, sha256: string): Promise<UploadedFile>;
  uploadCancel(uploadId: string): Promise<void>;
  filesExist(dir: string, paths: string[]): Promise<{ path: string; type: 'file' | 'directory' | 'other' }[]>;
}

/** Chunks on the way at once: enough to hide the tunnel's round trips, few enough to keep the chat's messages moving. */
export const IN_FLIGHT = 4;
/** At most this many files in one drop or pick. */
export const MAX_FILES = 1000;

/** A file from the user's computer, with its path in what they dropped or picked (`run1/a.csv`). */
export interface PickedFile {
  file: Blob;
  relativePath: string;
}

export class TransferCancelled extends Error {
  constructor() {
    super('Cancelled');
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Lets the page paint between chunks, so a long transfer does not freeze it on a phone. */
export const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Sends one file, keeping `IN_FLIGHT` chunks on the way; `progress` gets the
 * bytes the sandbox has taken. A cancelled or failed upload is dropped there.
 */
export async function uploadFile(
  connection: UploadConnection,
  picked: PickedFile,
  target: UploadTarget,
  progress: (received: number) => void,
  signal: AbortSignal
): Promise<UploadedFile> {
  const size = picked.file.size;
  const { uploadId, chunkBytes } = await connection.uploadStart(target, size);
  const hash = sha256.create();
  const pending: Promise<void>[] = [];
  let failure: unknown;
  try {
    for (let offset = 0; offset < size; offset += chunkBytes) {
      if (signal.aborted) throw new TransferCancelled();
      if (failure) throw failure;
      const bytes = new Uint8Array(await picked.file.slice(offset, Math.min(offset + chunkBytes, size)).arrayBuffer());
      hash.update(bytes);
      pending.push(
        connection.uploadChunk(uploadId, offset, bytesToBase64(bytes)).then(
          ({ received }) => progress(received),
          (error: unknown) => void (failure ??= error)
        )
      );
      if (pending.length >= IN_FLIGHT) await pending.shift();
      await breathe();
    }
    await Promise.all(pending);
    if (failure) throw failure;
    if (signal.aborted) throw new TransferCancelled();
    return await connection.uploadFinish(uploadId, bytesToHex(hash.digest()));
  } catch (error) {
    await Promise.allSettled(pending);
    void connection.uploadCancel(uploadId).catch(() => undefined);
    throw error;
  }
}

// ---- reading what the user dropped or picked ----

interface Entry {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
}
interface FileEntry extends Entry {
  file(success: (file: File) => void, failure: (error: unknown) => void): void;
}
interface DirectoryEntry extends Entry {
  createReader(): { readEntries(success: (entries: Entry[]) => void, failure: (error: unknown) => void): void };
}

/**
 * The entries of a drop. Must be called in the drop event: the browser
 * empties its data once the event is over.
 */
export function droppedEntries(data: DataTransfer): Entry[] {
  const entries: Entry[] = [];
  for (const item of data.items) {
    const entry = item.kind === 'file' ? (item as DataTransferItem & { webkitGetAsEntry?(): Entry | null }).webkitGetAsEntry?.() : null;
    if (entry) entries.push(entry);
  }
  return entries;
}

/**
 * The files of a drop, walking dropped folders. Call in the drop event, which
 * reads what the browser empties once it is over; a drop without entries
 * (some browsers, synthetic drops) gives its plain files.
 */
export function droppedFiles(data: DataTransfer, max = MAX_FILES): Promise<PickedFile[]> {
  const entries = droppedEntries(data);
  const plain = [...data.files];
  return entries.length ? filesOfEntries(entries, max) : Promise.resolve(filesOfInput(plain, max));
}

/** The files of dropped entries, walking dropped folders; hidden files are left out, as the sandbox would refuse them. */
export async function filesOfEntries(entries: Entry[], max = MAX_FILES): Promise<PickedFile[]> {
  const files: PickedFile[] = [];
  const visit = async (entry: Entry, prefix: string): Promise<void> => {
    if (entry.name.startsWith('.')) return;
    const path = `${prefix}${entry.name}`;
    if (entry.isFile) {
      if (files.length >= max) throw new Error(`At most ${max} files can be sent at once`);
      const file = await new Promise<File>((resolve, reject) => (entry as FileEntry).file(resolve, reject));
      files.push({ file, relativePath: path });
    } else if (entry.isDirectory) {
      const reader = (entry as DirectoryEntry).createReader();
      // Folders are read in batches until one comes back empty.
      for (;;) {
        const batch = await new Promise<Entry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await visit(child, `${path}/`);
      }
    }
  };
  for (const entry of entries) await visit(entry, '');
  return files;
}

/** The files of a file input; a picked folder's files keep their path in it. */
export function filesOfInput(list: FileList | File[], max = MAX_FILES): PickedFile[] {
  const files = [...list]
    .map((file) => ({ file, relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name }))
    .filter(({ relativePath }) => !relativePath.split('/').some((segment) => segment.startsWith('.')));
  if (files.length > max) throw new Error(`At most ${max} files can be sent at once`);
  return files;
}

/**
 * A chat's upload call (`upload` messages), done on the sandbox's connection by
 * the chat's host: the page's chat session, or VS Code's chat panel.
 */
export function uploadCall(connection: UploadConnection, call: UploadCall): Promise<unknown> {
  switch (call.call) {
    case 'start':
      return connection.uploadStart(call.target, call.size);
    case 'chunk':
      return connection.uploadChunk(call.uploadId, call.offset, call.data);
    case 'finish':
      return connection.uploadFinish(call.uploadId, call.sha256);
    case 'cancel':
      return connection.uploadCancel(call.uploadId);
    case 'exists':
      return connection.filesExist(call.dir, call.paths);
  }
}

// ---- attachments in a message ----

/** A message's blocks for its attachments (as the bridge's `attachmentBlocks`). */
export function attachmentBlocks(attachments: readonly Attachment[]) {
  return attachments.map((attachment) => ({
    type: 'resource_link' as const,
    uri: `file://${attachment.path}`,
    name: attachment.name,
    ...(attachment.mimeType ? { mimeType: attachment.mimeType } : {}),
    ...(attachment.size !== undefined ? { size: attachment.size } : {}),
    _meta: {
      [ATTACHMENT_META]: {
        ...(attachment.snippet ? { snippet: attachment.snippet } : {}),
        ...(attachment.files !== undefined ? { files: attachment.files } : {})
      }
    }
  }));
}

/** The attachment a message's block links, if it is one. */
export function attachmentOf(block: ContentBlock): Attachment | undefined {
  if (block.type !== 'resource_link' || !block.uri.startsWith('file://')) return undefined;
  const meta = block._meta?.[ATTACHMENT_META] as { snippet?: unknown; files?: unknown } | undefined;
  if (!meta || typeof meta !== 'object') return undefined;
  return {
    path: decodeURI(block.uri.slice('file://'.length)),
    name: block.name || block.uri.split('/').pop() || 'file',
    ...(typeof block.size === 'number' ? { size: block.size } : {}),
    ...(block.mimeType ? { mimeType: block.mimeType } : {}),
    ...(typeof meta.snippet === 'string' ? { snippet: meta.snippet } : {}),
    ...(typeof meta.files === 'number' ? { files: meta.files } : {})
  };
}

/** A queued message's title: its text, and how many files it attaches. */
export function attachmentsTitle(text: string, attachments: readonly Attachment[] | undefined): string {
  if (!attachments?.length) return text;
  const files = `${attachments.length} ${attachments.length === 1 ? 'file' : 'files'}`;
  return text ? `${text} · ${files}` : files;
}

/** What a message with only attachments says to the agent. */
export function attachedText(count: number): string {
  return count === 1 ? 'I attached this file.' : 'I attached these files.';
}
