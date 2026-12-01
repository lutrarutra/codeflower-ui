// Files sent between the user's computer and a sandbox, from the file tree:
// files and folders dropped or picked go to a folder in the sandbox, and a
// file, or a folder as a zip, is saved where the user chooses. Both go over
// the sandbox's connection in chunks (`_codeflower/files/upload|download`),
// so they work through the tunnel as chats do, with a few chunks on the way
// at once. Each side checks the other's SHA-256: a file that arrives damaged
// is not kept, here or in the sandbox.
//
// Nothing saved from the sandbox is ever opened in this page: it is written
// to a file the user chose (Chromium's save dialog) or handed to the browser's
// downloads as `application/octet-stream`. The page's origin holds the
// device's tunnel key, so a sandbox's HTML must never run here.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { DownloadChunk, DownloadStarted, FileTransfers, UploadTarget, UploadedFile } from '../../client/codeflower.ts';
import { IN_FLIGHT, TransferCancelled, base64ToBytes, breathe, uploadFile, type PickedFile } from '../../client/uploads.ts';

export {
  IN_FLIGHT,
  MAX_FILES,
  TransferCancelled,
  base64ToBytes,
  bytesToBase64,
  droppedEntries,
  filesOfEntries,
  filesOfInput,
  uploadFile,
  type PickedFile
} from '../../client/uploads.ts';

/** Without a save dialog, a download is gathered in memory first: at most this much. */
export const MEMORY_DOWNLOAD_MAX = 512 * 1024 * 1024;

/** What a transfer needs of a sandbox's connection (`WorkerConnection`). */
export interface TransferConnection {
  readonly fileTransfers: FileTransfers | undefined;
  uploadStart(target: UploadTarget, size: number): Promise<{ uploadId: string; chunkBytes: number }>;
  uploadChunk(uploadId: string, offset: number, data: string): Promise<{ received: number }>;
  uploadFinish(uploadId: string, sha256: string): Promise<UploadedFile>;
  uploadCancel(uploadId: string): Promise<void>;
  filesExist(dir: string, paths: string[]): Promise<{ path: string; type: 'file' | 'directory' | 'other' }[]>;
  downloadStart(path: string): Promise<DownloadStarted>;
  downloadChunk(downloadId: string, offset: number): Promise<DownloadChunk>;
  downloadCancel(downloadId: string): Promise<void>;
}


/** Where a download's bytes go. */
export interface Sink {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}





/**
 * Saves a file, or a folder as a zip, into `sink`, asking for `IN_FLIGHT`
 * chunks at once (each but the last is `chunkBytes` long, so their offsets
 * are known). `progress` gets the bytes of the file or the folder's files read.
 */
export async function downloadInto(
  connection: TransferConnection,
  started: DownloadStarted,
  sink: Sink,
  progress: (done: number) => void,
  signal: AbortSignal
): Promise<void> {
  const { downloadId, chunkBytes } = started;
  const hash = sha256.create();
  const asked: Promise<DownloadChunk>[] = [];
  let next = 0;
  const ask = () => {
    const answer = connection.downloadChunk(downloadId, next);
    // Answers past the end are refused; they are never read.
    answer.catch(() => undefined);
    asked.push(answer);
    next += chunkBytes;
  };
  let finished = false;
  try {
    for (let index = 0; index < IN_FLIGHT; index++) ask();
    for (;;) {
      if (signal.aborted) throw new TransferCancelled();
      const chunk = await asked.shift()!;
      const bytes = base64ToBytes(chunk.data);
      if (!chunk.done && bytes.length !== chunkBytes) throw new Error('The sandbox sent a short chunk');
      hash.update(bytes);
      await sink.write(bytes);
      progress(chunk.progress);
      if (chunk.done) {
        if (chunk.sha256 !== bytesToHex(hash.digest())) throw new Error(`${started.name} arrived damaged (its SHA-256 differs); it was not saved`);
        finished = true;
        break;
      }
      ask();
      await breathe();
    }
    await sink.close();
  } catch (error) {
    if (!finished) void connection.downloadCancel(downloadId).catch(() => undefined);
    await sink.abort().catch(() => undefined);
    throw error;
  }
}

/** A sink that gathers the bytes and hands them to the browser's downloads, for browsers without a save dialog. */
export function memorySink(name: string, limit = MEMORY_DOWNLOAD_MAX): Sink {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  return {
    async write(data) {
      length += data.length;
      if (length > limit) {
        throw new Error(`This browser can save at most ${Math.round(limit / 1024 / 1024)} MB at once; use Chrome or Edge for larger files`);
      }
      parts.push(data as Uint8Array<ArrayBuffer>);
    },
    async close() {
      // Never the file's own type: the browser must save it, not show it.
      const url = URL.createObjectURL(new Blob(parts, { type: 'application/octet-stream' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.rel = 'noopener';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    async abort() {
      parts.length = 0;
    }
  };
}

interface SaveFilePicker {
  showSaveFilePicker?(options: { suggestedName: string }): Promise<{ createWritable(): Promise<WritableFileStream> }>;
}
interface WritableFileStream {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

/**
 * Where to save a download. Must be called in the click that asked for it:
 * the save dialog needs that click. Resolves to undefined when the user
 * closes the dialog. Without the dialog (Firefox, Safari), the browser's
 * downloads take the file.
 */
export function chooseSink(name: string): Promise<Sink | undefined> {
  const picker = (globalThis as SaveFilePicker).showSaveFilePicker;
  if (!picker || !globalThis.isSecureContext) return Promise.resolve(memorySink(name));
  return picker({ suggestedName: name }).then(
    async (handle) => {
      const stream = await handle.createWritable();
      return { write: (data) => stream.write(data), close: () => stream.close(), abort: () => stream.abort() };
    },
    (error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError') return undefined;
      throw error;
    }
  );
}


// ---- the transfers the file tree shows ----

export interface Transfer {
  id: number;
  workerId: string;
  direction: 'up' | 'down';
  /** What is sent: a file's name, a folder's, or "12 files". */
  label: string;
  /** Where: the sandbox's folder, or the file or folder saved. */
  where: string;
  /** The file being sent now, in a batch. */
  current: string;
  total: number;
  done: number;
  startedAt: number;
  state: 'running' | 'done' | 'failed' | 'cancelled';
  error?: string;
}

let nextId = 1;

/** The transfers of every sandbox; uploads to one sandbox go one file at a time. */
export class Transfers {
  items = $state<Transfer[]>([]);
  private readonly controllers = new Map<number, AbortController>();
  private readonly queues = new Map<string, Promise<unknown>>();

  /** Of one sandbox, newest first. */
  of(workerId: string): Transfer[] {
    return this.items.filter((item) => item.workerId === workerId).reverse();
  }

  cancel(id: number): void {
    this.controllers.get(id)?.abort();
  }

  /** Clears the finished ones of a sandbox. */
  clear(workerId: string): void {
    this.items = this.items.filter((item) => item.workerId !== workerId || item.state === 'running');
  }

  private add(fields: Omit<Transfer, 'id' | 'startedAt' | 'state' | 'done'>): { item: Transfer; signal: AbortSignal } {
    this.items.push({ ...fields, id: nextId++, startedAt: Date.now(), state: 'running', done: 0 });
    // The proxy $state made, so changes show.
    const item = this.items.at(-1)!;
    const controller = new AbortController();
    this.controllers.set(item.id, controller);
    return { item, signal: controller.signal };
  }

  private end(item: Transfer, error?: unknown): void {
    this.controllers.delete(item.id);
    if (error === undefined) item.state = 'done';
    else if (error instanceof TransferCancelled) item.state = 'cancelled';
    else {
      item.state = 'failed';
      item.error = error instanceof Error ? error.message : String(error);
    }
  }

  /** Sends picked or dropped files to `dir`, one after another. Resolves with the number sent once all are done. */
  upload(connection: TransferConnection, workerId: string, dir: string, files: PickedFile[], conflict: UploadTarget['conflict'], label: string): Promise<number> {
    const { item, signal } = this.add({
      workerId,
      direction: 'up',
      label,
      where: dir,
      current: '',
      total: files.reduce((sum, picked) => sum + picked.file.size, 0)
    });
    const run = async () => {
      let sent = 0;
      let before = 0;
      try {
        for (const picked of files) {
          item.current = picked.relativePath;
          await uploadFile(connection, picked, { dir, relativePath: picked.relativePath, conflict }, (received) => (item.done = before + received), signal);
          before += picked.file.size;
          item.done = before;
          sent++;
        }
        this.end(item);
      } catch (error) {
        this.end(item, error);
      }
      return sent;
    };
    const queued = (this.queues.get(workerId) ?? Promise.resolve()).then(run);
    this.queues.set(workerId, queued);
    return queued;
  }

  /** Saves a file, or a folder as a zip, into the sink the user chose (see `chooseSink`). */
  async download(connection: TransferConnection, workerId: string, path: string, sink: Sink, name: string): Promise<void> {
    const { item, signal } = this.add({ workerId, direction: 'down', label: name, where: path, current: '', total: 0 });
    try {
      const started = await connection.downloadStart(path);
      item.total = (started.kind === 'zip' ? started.sourceBytes : started.size) ?? 0;
      await downloadInto(connection, started, sink, (done) => (item.done = done), signal);
      this.end(item);
    } catch (error) {
      await sink.abort().catch(() => undefined);
      this.end(item, error);
    }
  }
}

export const transfers = new Transfers();
