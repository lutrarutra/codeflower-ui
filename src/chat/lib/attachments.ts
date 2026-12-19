// Files the user attaches in the chat: pasted, dropped on the message box or
// chosen, and those the agent asked for (codeflower-upload). They go into the
// sandbox's attachments/ folder when the message is sent; the message links
// them (`resource_link` blocks marked ATTACHMENT_META) and the chat shows them
// under it. The chat reaches the sandbox through its host (`upload` messages),
// as in VS Code the connection is in the extension, not in the webview.
import { WORKSPACE } from '../../client/codeflower.ts';
import { uploadFile, type PickedFile, type UploadConnection } from '../../client/uploads.ts';
export { attachedText, attachmentBlocks, attachmentOf, attachmentsTitle } from '../../client/uploads.ts';
import type { UploadedFile } from '../../client/codeflower.ts';
import type { Attachment, HostMessage, UploadCall } from '../../protocol/messages.ts';
import type { ChatHost } from './host.ts';

export const ATTACHMENTS = `${WORKSPACE}/attachments`;
/** A text file's first lines the chat shows: at most this many bytes read, and lines kept. */
const SNIPPET_BYTES = 2048;
const SNIPPET_LINES = 8;

/** What the user attached and has not sent yet: one file, or one folder with its files. */
export interface PendingAttachment {
  id: number;
  name: string;
  files: PickedFile[];
  folder: boolean;
  size: number;
  /** An image's `data:` URL for the chip (the views' policies allow no `blob:` images). */
  preview?: string;
  /** Text pasted as this file (isLargePaste), which the user may put back in the message as text. */
  pasted?: { text: string; lines: number };
}

/** The sandbox's connection as a chat reaches it: each call goes to its host and comes back as `uploadResult`. */
export class ChatUploads implements UploadConnection {
  private next = 1;
  private readonly waiting = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();

  private readonly host: ChatHost;

  constructor(host: ChatHost) {
    this.host = host;
  }

  /** Call from the chat's host listener. */
  received(message: Extract<HostMessage, { type: 'uploadResult' }>): void {
    const waiting = this.waiting.get(message.id);
    if (!waiting) return;
    this.waiting.delete(message.id);
    if (message.error !== undefined) waiting.reject(new Error(message.error));
    else waiting.resolve(message.result);
  }

  private call<T>(call: UploadCall): Promise<T> {
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (result: unknown) => void, reject });
      this.host.send({ type: 'upload', id, ...call });
    });
  }

  uploadStart(target: Parameters<UploadConnection['uploadStart']>[0], size: number) {
    return this.call<{ uploadId: string; chunkBytes: number }>({ call: 'start', target, size });
  }
  uploadChunk(uploadId: string, offset: number, data: string) {
    return this.call<{ received: number }>({ call: 'chunk', uploadId, offset, data });
  }
  uploadFinish(uploadId: string, sha256: string) {
    return this.call<UploadedFile>({ call: 'finish', uploadId, sha256 });
  }
  async uploadCancel(uploadId: string): Promise<void> {
    await this.call({ call: 'cancel', uploadId });
  }
  filesExist(dir: string, paths: string[]) {
    return this.call<{ path: string; type: 'file' | 'directory' | 'other' }[]>({ call: 'exists', dir, paths });
  }

  /** The host went away: nothing will answer. */
  failAll(reason: string): void {
    for (const waiting of this.waiting.values()) waiting.reject(new Error(reason));
    this.waiting.clear();
  }
}

const pastedStamp = (now: Date) => {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
};

/** A pasted file's name: screenshots come as `image.png`, so they get the time instead. */
export function pastedName(file: File, now = new Date()): string {
  if (file.name && file.name !== 'image.png' && file.name !== 'image') return file.name;
  const extension = file.type.startsWith('image/') ? `.${file.type.slice(6).replace('jpeg', 'jpg').replace(/\+.*/, '')}` : '';
  return `pasted-${pastedStamp(now)}${extension}`;
}

/** Text pasted in the message box from this long on goes as a file (a log, say): the agent gets its path and reads or greps what it needs. */
export const LARGE_PASTE_LINES = 40;
export const LARGE_PASTE_CHARS = 4000;

/** The lines of a text, a last newline ending the last line rather than starting another. */
export const lineCount = (text: string) => (text ? text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').length : 0);

export const isLargePaste = (text: string) => text.length >= LARGE_PASTE_CHARS || lineCount(text) >= LARGE_PASTE_LINES;

/** A large paste as the file it is sent as. */
export function pastedTextFile(text: string, now = new Date()): File {
  return new File([text], `pasted-${pastedStamp(now)}.txt`, { type: 'text/plain' });
}

let nextPending = 1;

/** Picked or dropped files as the message box lists them: each file, and each folder as one. */
export async function pendingOf(files: PickedFile[]): Promise<PendingAttachment[]> {
  const groups = new Map<string, PickedFile[]>();
  for (const picked of files) {
    const slash = picked.relativePath.indexOf('/');
    const key = slash < 0 ? `file:${picked.relativePath}:${nextPending++}` : `folder:${picked.relativePath.slice(0, slash)}`;
    groups.set(key, [...(groups.get(key) ?? []), picked]);
  }
  return Promise.all(
    [...groups].map(async ([key, members]) => {
      const folder = key.startsWith('folder:');
      const first = members[0]!;
      const name = folder ? key.slice('folder:'.length) : first.relativePath;
      const preview = !folder && first.file.type.startsWith('image/') && first.file.size < 20 * 1024 * 1024 ? await dataUrl(first.file) : undefined;
      return {
        id: nextPending++,
        name,
        files: members,
        folder,
        size: members.reduce((total, picked) => total + picked.file.size, 0),
        ...(preview ? { preview } : {})
      };
    })
  );
}

function dataUrl(file: Blob): Promise<string | undefined> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : undefined);
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(file);
  });
}

/** A text file's first lines; undefined for images, PDFs and anything that is not UTF-8 text. */
export async function snippetOf(file: Blob): Promise<string | undefined> {
  if (file.type.startsWith('image/') || file.type === 'application/pdf' || !file.size) return undefined;
  const bytes = new Uint8Array(await file.slice(0, SNIPPET_BYTES).arrayBuffer());
  if (bytes.includes(0)) return undefined;
  let text: string;
  try {
    // A character cut at the end is fine; anything else that is not UTF-8 is binary.
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.length === SNIPPET_BYTES ? trimPartial(bytes) : bytes);
  } catch {
    return undefined;
  }
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const kept = lines.slice(0, SNIPPET_LINES).map((line) => (line.length > 200 ? `${line.slice(0, 200)}…` : line));
  return kept.join('\n').trimEnd() || undefined;
}

/** Drops an incomplete UTF-8 character at the end of a cut. */
function trimPartial(bytes: Uint8Array): Uint8Array {
  let end = bytes.length;
  let back = 0;
  while (back < 4 && end - back - 1 >= 0 && (bytes[end - back - 1]! & 0xc0) === 0x80) back++;
  const lead = bytes[end - back - 1];
  if (lead !== undefined && lead >= 0xc0) {
    const needed = lead >= 0xf0 ? 3 : lead >= 0xe0 ? 2 : 1;
    if (back < needed) end = end - back - 1;
  }
  return bytes.subarray(0, end);
}

/** A free name for an attached folder in attachments/: its own, else numbered. */
async function freeFolderName(connection: UploadConnection, name: string): Promise<string> {
  const candidates = [name, ...Array.from({ length: 50 }, (_, index) => `${name}-${index + 1}`)];
  const taken = new Set((await connection.filesExist(ATTACHMENTS, candidates).catch(() => [])).map((found) => found.path));
  return candidates.find((candidate) => !taken.has(candidate)) ?? `${name}-${Date.now()}`;
}

/**
 * Sends the attachments into the sandbox's attachments/ folder; `progress`
 * gets the bytes sent of all of them. Returns what the message links.
 */
export async function uploadAttachments(
  connection: UploadConnection,
  pending: PendingAttachment[],
  progress: (sent: number, total: number) => void,
  signal: AbortSignal
): Promise<Attachment[]> {
  const total = pending.reduce((sum, item) => sum + item.size, 0);
  let done = 0;
  const attachments: Attachment[] = [];
  for (const item of pending) {
    if (!item.folder) {
      const picked = item.files[0]!;
      const snippet = await snippetOf(picked.file);
      const sent = await uploadFile(connection, picked, { relativePath: picked.relativePath, conflict: 'number' }, (received) => progress(done + received, total), signal);
      done += picked.file.size;
      attachments.push({
        path: sent.path,
        name: sent.name,
        size: sent.size,
        ...(sent.mimeType || picked.file.type ? { mimeType: sent.mimeType || picked.file.type } : {}),
        ...(snippet ? { snippet } : {})
      });
      continue;
    }
    const folderName = await freeFolderName(connection, item.name);
    let folderPath = `${ATTACHMENTS}/${folderName}`;
    for (const picked of item.files) {
      const rest = picked.relativePath.slice(item.name.length + 1);
      const sent = await uploadFile(
        connection,
        picked,
        { relativePath: `${folderName}/${rest}`, conflict: 'number' },
        (received) => progress(done + received, total),
        signal
      );
      done += picked.file.size;
      // The sandbox names the folder by its real path; a file's own name may come numbered.
      const restFolder = rest.includes('/') ? `/${rest.slice(0, rest.lastIndexOf('/'))}` : '';
      const suffix = `${restFolder}/${sent.name}`;
      if (sent.path.endsWith(`/${folderName}${suffix}`)) folderPath = sent.path.slice(0, sent.path.length - suffix.length);
    }
    attachments.push({ path: folderPath, name: folderName, size: item.size, files: item.files.length });
  }
  return attachments;
}
