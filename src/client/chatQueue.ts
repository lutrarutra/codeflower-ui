import type { ContentBlock } from '@agentclientprotocol/sdk';
import type { ActionPromptMeta, Attachment, ChatAction, HostMessage, QueuedPromptSummary, SendingPrompt } from '../protocol/messages.ts';
import type { WorkerQueue } from './codeflower.ts';
import { PromptQueue } from './promptQueue.ts';
import { attachmentOf, attachmentsTitle } from './uploads.ts';
import type { ChatWorkerQueue } from './workerConnection.ts';

/** What a chat's host (the extension's panel, the app page's session) gives its queue. */
export interface ChatQueueHost {
  /** The chat as it is now. */
  state(): { busy: boolean; live: boolean; steer?: boolean };
  /** Sends a prompt, with the files it attaches; resolves when its turn ended. The host reports its errors. */
  prompt(text: string, action?: ActionPromptMeta, attachments?: Attachment[]): Promise<void>;
  /** Into the running turn (ACP steering); false when no turn took it. */
  steer(text: string, attachments?: Attachment[]): Promise<boolean>;
  cancel(): void;
  /** The chat's queue on the worker; undefined while disconnected, or from workers without one. */
  worker(): ChatWorkerQueue | undefined;
  /** To the chat's views: the queue, and a draft back into the composer. */
  post(message: HostMessage): void;
  error(message: string): void;
}

type QueueOptions = { title?: string; editable?: boolean; action?: ActionPromptMeta; replace?: boolean; attachments?: Attachment[] };

/**
 * The prompts that wait for a chat's turn to end: the user's own messages (follow-ups), preview
 * feedback and actions. On a worker that queues them itself they wait there, also while no window is
 * open, and every window shows and changes the same queue; the worker sends them one per turn and
 * pauses after a turn that did not end normally. Otherwise, or while the worker is unreachable, they
 * wait here and this window sends them.
 */
export class ChatQueue {
  private readonly host: ChatQueueHost;
  private readonly local = new PromptQueue();
  /** What the worker last said of its queue for the chat. */
  private remote: WorkerQueue = { items: [] };
  private sending = false;
  /**
   * Messages on their way, which the chat shows muted so a slow network does not look like nothing
   * happened: to the agent until the chat records them (`prompted`), and to the worker's queue until
   * it has them.
   */
  private toTurn: SendingPrompt[] = [];
  private toQueue: QueuedPromptSummary[] = [];
  private nextSending = 1;

  constructor(host: ChatQueueHost) {
    this.host = host;
  }

  /** The chat works on a turn, or a prompt is on its way to start one. */
  private get busy(): boolean {
    return this.host.state().busy || this.sending;
  }

  /** The queue as the views show it. */
  message(): Extract<HostMessage, { type: 'queue' }> {
    const together = this.remote.items.length ? this.remote.together : this.local.together;
    return {
      type: 'queue',
      items: [...this.remote.items, ...this.toQueue, ...this.local.summaries()],
      ...(this.remote.paused ? { paused: this.remote.paused } : {}),
      ...(together ? { together: true } : {}),
      ...(this.toTurn.length ? { sending: this.toTurn } : {})
    };
  }

  private publish(): void {
    this.host.post(this.message());
  }

  /** The worker's queue for the chat: when the chat opens here, and on every change. */
  workerChanged(queue: WorkerQueue): void {
    this.remote = {
      items: queue.items.map(({ id, title, editable, held, from }) => ({ id, title, ...(editable ? { editable } : {}), ...(held ? { held, ...(from ? { from } : {}) } : {}) })),
      ...(queue.paused ? { paused: queue.paused } : {}),
      ...(queue.together ? { together: true } : {})
    };
    this.publish();
  }

  /**
   * The chat recorded a prompt, from this window or another: the oldest message on its way to the
   * agent is in the chat now. Hosts call it for each `prompt` entry, after the views have it.
   */
  prompted(): void {
    if (this.toTurn.shift()) this.publish();
  }

  /** A message on its way to the agent; shown once the caller publishes. */
  private toAgent(text: string, action?: ActionPromptMeta, files?: Attachment[]): SendingPrompt {
    const item: SendingPrompt = {
      id: `sending-${this.nextSending++}`,
      text: action ? action.title : text,
      ...(action ? { action: true } : {}),
      ...(files?.length ? { files } : {})
    };
    this.toTurn.push(item);
    return item;
  }

  /** It got there, or did not: either way it is no longer on its way. */
  private arrived(item: SendingPrompt): void {
    const index = this.toTurn.indexOf(item);
    if (index < 0) return;
    this.toTurn.splice(index, 1);
    this.publish();
  }

  private isRemote(id: string): boolean {
    return this.remote.items.some((item) => item.id === id);
  }

  /** Text sent from elsewhere (e.g. a preview's feedback), as if typed here; it waits while the agent works. */
  send(text: string, title = 'Preview feedback'): 'sent' | 'queued' {
    if (!this.busy) {
      void this.sendPrompt(text);
      return 'sent';
    }
    void this.enqueue(text, { title });
    return 'queued';
  }

  /** A message from the composer: while the agent works it waits for the turn to end, unless sent `now`. */
  compose(text: string, now: boolean, attachments?: Attachment[]): void {
    const files = attachments?.length ? attachments : undefined;
    if (!this.busy) void this.sendPrompt(text, undefined, files);
    else void this.enqueue(text, { editable: true, ...(files ? { attachments: files } : {}) }, now);
  }

  /** A chat action: now, or after the turn; an interrupting one instead of the queue, after stopping the turn. */
  action(action: ChatAction): void {
    const meta = { id: action.id, title: action.title };
    if (!this.busy) {
      void this.sendPrompt(action.prompt, meta);
      return;
    }
    const replace = action.mode === 'interrupt';
    void this.enqueue(action.prompt, { title: action.title, action: meta, replace });
  }

  private async enqueue(text: string, options: QueueOptions, now = false): Promise<void> {
    const worker = this.host.worker();
    if (worker) {
      // The worker tells of its new queue before it answers.
      const sending = { id: `sending-${this.nextSending++}`, title: options.title ?? attachmentsTitle(text, options.attachments), sending: true };
      this.toQueue.push(sending);
      this.publish();
      try {
        if (options.replace) this.dropLocal();
        const id = await worker.add(text, options);
        if (now) await worker.sendNow(id);
        return;
      } catch {
        // The worker could not take it (it went, or predates a method): this window keeps it.
      } finally {
        this.toQueue = this.toQueue.filter((item) => item !== sending);
        this.publish();
      }
    }
    if (options.replace) {
      this.dropLocal();
      this.local.enqueue(text, options.title ?? text, options.action);
      this.publish();
      this.host.cancel();
      return;
    }
    const item = options.editable ? this.local.enqueueMessage(text, options.attachments) : this.local.enqueue(text, options.title ?? text, options.action);
    if (now) await this.sendNow(item.id);
    else this.publish();
  }

  private dropLocal(): void {
    while (this.local.take());
  }

  private async sendPrompt(text: string, action?: ActionPromptMeta, attachments?: Attachment[]): Promise<void> {
    this.sending = true;
    const shown = this.toAgent(text, action, attachments);
    try {
      const turn = this.host.prompt(text, action, attachments);
      // A host that records the prompt at once has called `prompted` by now.
      if (this.toTurn.includes(shown)) this.publish();
      await turn;
    } finally {
      this.sending = false;
      this.arrived(shown);
      this.flush();
    }
  }

  /** The chat's state changed: a prompt this window keeps goes once the chat is live and idle. */
  flush(): void {
    if (this.busy || !this.host.state().live || !this.local.length) return;
    const next = this.local.take();
    this.publish();
    if (next) void this.sendPrompt(next.text, next.action, next.attachments);
  }

  /**
   * A queued prompt, now: into the turn where the agent takes messages while it works, otherwise
   * first in the queue, and the turn stops so it goes next.
   */
  async sendNow(id: string): Promise<void> {
    if (this.isRemote(id)) {
      await this.host.worker()?.sendNow(id).catch((error: unknown) => this.host.error(`Could not send the message: ${messageOf(error)}`));
      return;
    }
    const item = this.local.take(id);
    if (!item) return;
    // A command or an action is a prompt of its own.
    if (this.host.state().steer && item.editable && !item.text.trimStart().startsWith('/')) {
      const shown = this.toAgent(item.text, undefined, item.attachments);
      this.publish();
      // A message the turn could not take is sent another way; no notice for it.
      const took = await this.host.steer(item.text, item.attachments).catch(() => false);
      this.arrived(shown);
      if (took) return;
    }
    this.local.putFirst(item);
    this.publish();
    if (this.busy) this.host.cancel();
    else this.flush();
  }

  remove(id: string): void {
    if (this.isRemote(id)) {
      void this.host.worker()?.remove(id).catch((error: unknown) => this.host.error(`Could not remove the message: ${messageOf(error)}`));
    } else if (this.local.remove(id)) {
      this.publish();
    }
  }

  /** Back into the composer, to edit. */
  async edit(id: string): Promise<void> {
    if (this.isRemote(id)) {
      const worker = this.host.worker();
      if (!worker) return;
      try {
        const [item] = await worker.take({ id });
        if (item) this.host.post(draftOf([{ text: item.text, attachments: takenAttachments(item.prompt) }]));
      } catch (error) {
        this.host.error(`Could not take the message back: ${messageOf(error)}`);
      }
      return;
    }
    const item = this.local.take(id);
    if (!item) return;
    this.publish();
    this.host.post(draftOf([item]));
  }

  /**
   * Stop: the user's queued messages go back to the composer instead of after the stop. The others
   * wait: here they go after the stop, on the worker it pauses them.
   */
  async stop(): Promise<void> {
    const worker = this.host.worker();
    // Asked before the cancel goes, on the same connection, so the worker hands them back first.
    const taking = worker && this.remote.items.some((item) => item.editable) ? worker.take({ editable: true }).catch(() => []) : undefined;
    const local = this.local.takeMessages();
    if (local.length) this.publish();
    this.host.cancel();
    const back = [...(taking ? await taking : []).map((item) => ({ text: item.text, attachments: takenAttachments(item.prompt) })), ...local];
    if (back.length) this.host.post(draftOf(back));
  }

  /** All the queued prompts in the next turn, as one (`true`), or one per turn. */
  setTogether(together: boolean): void {
    if (this.remote.items.length) {
      void this.host.worker()?.together(together).catch((error: unknown) => this.host.error(`Could not change the queue: ${messageOf(error)}`));
    }
    if (this.local.length) {
      this.local.setTogether(together);
      this.publish();
    }
  }

  /** Go on with a queue the worker paused. */
  resume(): void {
    void this.host.worker()?.resume().catch((error: unknown) => this.host.error(`Could not resume the queue: ${messageOf(error)}`));
  }
}

/** The files a queued prompt the worker gave back attaches. */
function takenAttachments(prompt: readonly ContentBlock[] | undefined): Attachment[] {
  return (prompt ?? []).flatMap((block) => attachmentOf(block) ?? []);
}

/** Messages back into the composer: their text, and the files they attach. */
function draftOf(items: { text: string; attachments?: Attachment[] }[]): Extract<HostMessage, { type: 'draft' }> {
  const attachments = items.flatMap((item) => item.attachments ?? []);
  return {
    type: 'draft',
    text: items
      .map((item) => item.text)
      .filter(Boolean)
      .join('\n\n'),
    ...(attachments.length ? { attachments } : {})
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
