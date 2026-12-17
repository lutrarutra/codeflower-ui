// One open chat on the page: what its view shows (kept while another chat is
// in front, and replayed when the view mounts again), and the host the shared
// chat view talks to.
import type { SessionConfigOption } from '@agentclientprotocol/sdk';
import type { ChatHost } from '../../chat/lib/host.ts';
import {
  type ActionPromptMeta,
  sessionStatus,
  type Attachment,
  type ChatState,
  type FormContent,
  type HostMessage,
  NOTICE_ACTION_LABELS,
  type NoticeAction,
  type PendingPermission,
  type PendingQuestion,
  type QuestionAction,
  type SessionStatus,
  type TranscriptEntry,
  type UploadCall,
  type WebviewMessage
} from '../../protocol/messages.ts';
import { activity, buildItems, foldTurns, type ChatItem } from '../../chat/lib/transcript.ts';
import { subagentActive, type SubagentSettings, type SubagentSettingsState, type SubagentSummary } from '../../protocol/subagents.ts';
import type { ChatUsage } from '../../protocol/usage.ts';
import { ChatQueue } from '../../client/chatQueue.ts';
import type { TranscriptPage, WorkerQueue } from '../../client/codeflower.ts';
import type { ChatWorkerQueue } from '../../client/workerConnection.ts';
import type { OrchestratorAccess } from '../../protocol/orchestrators.ts';

/** What a chat asks of the sandbox it runs on. */
export interface ChatActions {
  prompt(chat: ChatSession, text: string, action?: ActionPromptMeta, attachments?: Attachment[]): Promise<void>;
  /** Into the turn the agent is working on; false when it did not take it. */
  steer(chat: ChatSession, text: string, attachments?: Attachment[]): Promise<boolean>;
  /** One call of an upload into the sandbox's attachments/ folder, for the chat's view. */
  upload(chat: ChatSession, call: UploadCall): Promise<unknown>;
  /** The chat's prompt queue on the worker, when it has one and is connected. */
  workerQueue?(chat: ChatSession): ChatWorkerQueue | undefined;
  shell(chat: ChatSession, command: string): Promise<void>;
  cancelShell(chat: ChatSession, runId: string): void;
  cancel(chat: ChatSession): void;
  setConfig(chat: ChatSession, configId: string, value: string | boolean): Promise<void>;
  setAutoApprove(chat: ChatSession, enabled: boolean): void;
  answerPermission(chat: ChatSession, requestId: number, optionId: string | null, uploaded?: Attachment[]): void;
  answerQuestion(chat: ChatSession, requestId: number, action: QuestionAction, content: FormContent | null): void;
  /** The file as a data URL; with `thumbnail`, a small version at most that many pixels high. */
  fileData(chat: ChatSession, path: string, thumbnail?: number): Promise<string | null>;
  /** A page of the chat's entries, those just before `before`. */
  transcriptPage(chat: ChatSession, before: number): Promise<TranscriptPage>;
  openFile(chat: ChatSession, path: string): void;
  signIn(chat: ChatSession): void;
  /** The chat is open on another sandbox: ask it to let go, and open the chat here once it did. */
  takeOver(chat: ChatSession): void;
  /** A subagent's chat, or a subagent chat's parent, in a tab of its own. */
  openSubagent(chat: ChatSession, key: string): void;
  openParent(chat: ChatSession): void;
  stopSubagent(chat: ChatSession, key: string): Promise<void>;
  /** A command the chat's agent runs, watched read-only in a tab of its own. */
  openCommand(chat: ChatSession, commandId: string): void;
  /** Cancels one of the chat's batch jobs. */
  cancelJob(chat: ChatSession, id: string): Promise<void>;
  /** Stops one of the chat's watches. */
  stopWatch(chat: ChatSession, id: string): Promise<void>;
  /** Runs one of the chat's watches now. */
  checkWatch(chat: ChatSession, id: string): Promise<void>;
  /** A shell in the chat's sandbox, in the terminals' panel. */
  /** Shows the chat's browser beside it. */
  openBrowser(chat: ChatSession): void;
  /** The sandbox's map of ideas, from the chat's header. */
  openRoots(chat: ChatSession): void;
  openShell(chat: ChatSession): Promise<void>;
  setSubagentSettings(chat: ChatSession, settings: Partial<SubagentSettings>): Promise<void>;
  /** The sandbox's chats for the header's list: as known now, then again once listed afresh. */
  listChats(chat: ChatSession): Promise<void>;
  /** Another chat of the sandbox in front: its tab if open, else a new one. */
  openChat(chat: ChatSession, key: string): void;
  /** A new chat in the sandbox with the chat's agent, in front. */
  newChat(chat: ChatSession): Promise<void>;
  /** A fork of the chat, before the user's message at transcript entry `beforeEntry` or all of it, in front. */
  forkChat(chat: ChatSession, beforeEntry?: number): Promise<void>;
  /** An orchestrator started on the chat, in front. */
  /** A chat action of the orchestrator's (the report) chosen in its executor's chat: it runs in the orchestrator's chat. */
  runOrchestratorAction(chat: ChatSession, id: string): Promise<void>;
  setOrchestratorAccess(chat: ChatSession, key: string, access: Partial<OrchestratorAccess>): Promise<void>;
  disconnectOrchestrator(chat: ChatSession, key: string): Promise<void>;
  /** A figure or report the chat showed, for its orchestrators set to ask. */
  shareWithOrchestrator(chat: ChatSession, path: string): Promise<void>;
  restartAgent(chat: ChatSession): Promise<void>;
}

/** What the Focus board shows of a chat. */
export interface ChatGlance {
  /** What its agent does now (its latest step), if anything. */
  activity: string | null;
  /** Its agent's latest message, on one line and cut short. */
  message: string | null;
}

const GLANCE_MS = 400;
/** The glance reads this many of the latest entries: enough for a turn's last message. */
const GLANCE_ENTRIES = 400;
const GLANCE_CHARS = 320;

export class ChatSession {
  readonly workerId: string;
  key: string;
  state = $state<ChatState>({ title: '', subtitle: '', live: false, busy: false });
  permission = $state<PendingPermission | null>(null);
  question = $state<PendingQuestion | null>(null);
  /** When the user last wrote here; feedback from previews goes to the latest. */
  lastUsed = Date.now();
  /** The user's `!commands` running now; files they show belong to this chat. */
  shellsRunning = 0;
  /** The files the agent showed in this chat (`codeflower-show`), the latest last, each once. */
  shown = $state<string[]>([]);
  /** What the Focus board shows of the chat: what its agent does now, and its latest message. */
  glance = $state<ChatGlance>({ activity: null, message: null });
  private glanceTimer: ReturnType<typeof setTimeout> | undefined;
  /** What the user is writing here, kept while the page shows another chat or view. */
  private draft = '';

  private entries: TranscriptEntry[] = [];
  /** The index of `entries[0]` in the transcript; earlier ones load when the view asks. */
  private start = 0;
  private context: TranscriptEntry[] = [];
  private loadingEarlier = false;
  /** The transcript arrived: until then the view shows it loading, not an empty chat. */
  private transcriptKnown = false;
  private config: SessionConfigOption[] = [];
  private usage: ChatUsage = { session: null, account: null };
  /** The chat's subagents, as the worker reports them. */
  subagents = $state<SubagentSummary[]>([]);
  private subagentSettings: SubagentSettingsState | null = null;
  private notice: Extract<HostMessage, { type: 'notice' }> | null = null;
  private readonly listeners = new Set<(message: HostMessage) => void>();
  /** The prompts that wait for the turn to end: on the worker, or here (chatQueue.ts). */
  private readonly queue = new ChatQueue({
    state: () => this.state,
    prompt: (text, action, attachments) => this.actions.prompt(this, text, action, attachments),
    steer: (text, attachments) => this.actions.steer(this, text, attachments),
    cancel: () => this.actions.cancel(this),
    worker: () => this.actions.workerQueue?.(this),
    post: (message) => this.post(message),
    error: (message) => this.notify('error', message)
  });
  /** Live entries that arrive while the transcript loads; they follow it. */
  private held: TranscriptEntry[] | undefined;
  private readonly actions: ChatActions;

  constructor(workerId: string, key: string, state: Partial<ChatState>, actions: ChatActions) {
    this.workerId = workerId;
    this.key = key;
    this.state = { ...this.state, ...state };
    this.actions = actions;
    if (this.state.agent?.id === 'dsh') this.state.autoApprove ??= true;
    if (this.state.agent?.id === 'dsh' && this.state.autoApprove !== undefined) {
      this.actions.setAutoApprove(this, this.state.autoApprove);
    }
  }

  get status(): SessionStatus {
    return sessionStatus(this.state, this.permission !== null || this.question !== null);
  }

  /** Its agent works on after the turn: a background command or subagent of it runs. */
  get backgroundWork(): boolean {
    return (this.state.background?.length ?? 0) > 0 || this.subagents.some(subagentActive);
  }

  /** The host the chat view talks to. */
  readonly host: ChatHost = {
    send: (message) => void this.handle(message),
    listen: (listener) => {
      this.listeners.add(listener);
      return () => this.listeners.delete(listener);
    },
    draft: { read: () => this.draft, write: (text) => (this.draft = text) }
  };

  /** Sends text to the agent as if typed here; it waits while the agent works. */
  send(text: string): 'sent' | 'queued' {
    return this.queue.send(text);
  }

  /** The chat's prompts queued on the worker changed, or the chat opened here. */
  queueChanged(queue: WorkerQueue): void {
    this.queue.workerChanged(queue);
  }

  private runAction(id: string): void {
    if (!this.state.live) {
      this.notify('info', 'This session is read-only here.');
      return;
    }
    const action = this.state.actions?.find((candidate) => candidate.id === id);
    if (!action) {
      this.notify('error', 'This action is unavailable on this worker. Reconnect to an updated sandbox.');
      return;
    }
    // The orchestrator's to do (the report): in its chat, or from its executor's, in its chat.
    if (action.orchestratorPrompt !== undefined && this.state.orchestrator) {
      this.queue.action({ ...action, prompt: action.orchestratorPrompt });
      return;
    }
    if (action.orchestratorPrompt !== undefined && this.state.executor && !this.state.executor.disconnected) {
      void this.failing(`Could not ask the orchestrator: ${action.title}`, this.actions.runOrchestratorAction(this, action.id));
      return;
    }
    this.queue.action(action);
  }

  /** Holds live entries until `loaded` shows the transcript they follow. */
  hold(): void {
    this.held ??= [];
  }

  loaded(page: TranscriptPage): void {
    const held = this.held ?? [];
    this.held = undefined;
    this.post({ type: 'transcript', entries: [...page.entries, ...held], start: page.start, context: page.context });
  }

  private async loadEarlier(): Promise<void> {
    const before = this.start;
    if (before === 0 || this.loadingEarlier) return;
    this.loadingEarlier = true;
    try {
      const page = await this.actions.transcriptPage(this, before);
      // A transcript that arrived meanwhile (a reconnect) replaced the one this page goes before.
      if (this.start === before) this.post({ type: 'earlier', entries: page.entries, start: page.start });
    } catch (error) {
      this.notify('error', `Could not load earlier messages: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.loadingEarlier = false;
    }
  }

  post(message: HostMessage): void {
    // After the views have it, so the message on its way gives way to it, not to nothing.
    const prompted = message.type === 'entry' && message.entry.kind === 'prompt';
    if (message.type === 'entry' && this.held) {
      this.held.push(message.entry);
      if (prompted) this.queue.prompted();
      return;
    }
    switch (message.type) {
      case 'transcript':
        this.entries = [...message.entries];
        this.start = message.start ?? 0;
        this.context = message.context ?? [];
        this.transcriptKnown = true;
        // The context has the files shown before the page (from workers that send them), so all list at once.
        this.shown = shownFiles([...this.context, ...this.entries], []);
        this.updateGlance();
        break;
      case 'earlier':
        this.entries = [...message.entries, ...this.entries];
        this.start = message.start;
        this.shown = shownFiles([...this.context, ...this.entries], []);
        break;
      case 'entry':
        this.entries.push(message.entry);
        if (message.entry.kind === 'show') this.shown = shownFiles([message.entry], this.shown);
        // A message streams in many small entries: the board reads them a few times a second.
        this.glanceTimer ??= setTimeout(() => {
          this.glanceTimer = undefined;
          this.updateGlance();
        }, GLANCE_MS);
        break;
      case 'permission':
        this.permission = message.request;
        break;
      case 'question':
        this.question = message.request;
        break;
      case 'config':
        this.config = message.options;
        break;
      case 'usage':
        this.usage = message.usage;
        break;
      case 'notice':
        this.notice = message;
        break;
      case 'clearNotice':
        this.notice = null;
        break;
      case 'subagents':
        this.subagents = message.subagents;
        break;
      case 'subagentSettings':
        this.subagentSettings = message.state;
        break;
      case 'draft':
        // A shown view adds it to what it has; else it waits here for the next one.
        if (!this.listeners.size) this.draft = this.draft.trim() ? `${this.draft.trimEnd()}\n\n${message.text}` : message.text;
        break;
    }
    for (const listener of this.listeners) listener(message);
    if (prompted) this.queue.prompted();
  }

  /** The glance from the latest turn: its agent's step now, and its latest message (or the turn before's). */
  private updateGlance(): void {
    const from = Math.max(0, this.entries.length - GLANCE_ENTRIES);
    const turns = foldTurns(buildItems(this.entries.slice(from), this.start + from));
    const turn = turns.at(-1);
    const said = (items: ChatItem[]) => items.findLast((item) => item.kind === 'assistant' && item.text.trim());
    const latest = turn && said(turn.work);
    const message = latest ?? (turns.length > 1 ? said(turns.at(-2)!.work) : undefined);
    const text = message?.kind === 'assistant' ? message.text.replace(/\s+/g, ' ').trim() : '';
    this.glance = {
      activity: turn ? activity(turn.work) : null,
      message: text ? (text.length > GLANCE_CHARS ? `${text.slice(0, GLANCE_CHARS - 1)}…` : text) : null
    };
  }

  setState(update: Partial<ChatState>): void {
    this.state = { ...this.state, ...update };
    if (this.state.agent?.id === 'dsh') this.state.autoApprove ??= true;
    else this.state.autoApprove = undefined;
    if (this.state.agent?.id === 'dsh' && this.state.autoApprove !== undefined) {
      this.actions.setAutoApprove(this, this.state.autoApprove);
    }
    this.post({ type: 'state', state: this.state });
    this.queue.flush();
  }

  /** `action`: the notice's button (`true`: Sign in). */
  notify(level: 'info' | 'error', message: string, action: NoticeAction | boolean = false): void {
    const id = action === true ? 'signIn' : action || undefined;
    this.post({ type: 'notice', level, message, ...(id ? { action: { id, label: NOTICE_ACTION_LABELS[id] } } : {}) });
  }

  private replay(listener: (message: HostMessage) => void): void {
    listener({ type: 'state', state: this.state });
    if (this.transcriptKnown) {
      listener({ type: 'transcript', entries: [...this.entries], start: this.start, context: this.context });
    }
    listener({ type: 'permission', request: this.permission });
    listener({ type: 'question', request: this.question });
    listener({ type: 'config', options: this.config });
    listener({ type: 'usage', usage: this.usage });
    listener(this.queue.message());
    listener({ type: 'subagents', subagents: this.subagents });
    listener({ type: 'subagentSettings', state: this.subagentSettings });
    if (this.notice) listener(this.notice);
  }

  private async handle(message: WebviewMessage): Promise<void> {
    switch (message.type) {
      case 'ready':
        for (const listener of this.listeners) this.replay(listener);
        break;
      case 'loadEarlier':
        await this.loadEarlier();
        break;
      case 'prompt':
        this.lastUsed = Date.now();
        this.notice = null;
        this.queue.compose(message.text, message.now ?? false, message.attachments);
        break;
      case 'shell':
        this.lastUsed = Date.now();
        this.shellsRunning++;
        try {
          await this.actions.shell(this, message.command);
        } finally {
          this.shellsRunning--;
        }
        break;
      case 'cancelShell':
        this.actions.cancelShell(this, message.runId);
        break;
      case 'cancel':
        // The user's queued messages go back to the composer instead of after the stop.
        await this.queue.stop();
        break;
      case 'setConfig':
        await this.actions.setConfig(this, message.configId, message.value);
        break;
      case 'setAutoApprove':
        if (this.state.agent?.id === 'dsh') this.setState({ autoApprove: message.enabled });
        break;
      case 'permissionResponse':
        this.actions.answerPermission(this, message.requestId, message.optionId, message.uploaded);
        break;
      case 'questionResponse':
        this.actions.answerQuestion(this, message.requestId, message.action, message.content);
        break;
      case 'upload': {
        const { type: _, id, ...call } = message;
        try {
          this.post({ type: 'uploadResult', id, result: await this.actions.upload(this, call) });
        } catch (error) {
          this.post({ type: 'uploadResult', id, error: error instanceof Error ? error.message : String(error) });
        }
        break;
      }
      case 'fileData':
        this.post({
          type: 'fileData',
          key: message.key,
          dataUrl: await this.actions.fileData(this, message.path, message.thumbnail)
        });
        break;
      case 'openFile':
        this.actions.openFile(this, message.path);
        break;
      case 'action':
        if (message.id === 'signIn') this.actions.signIn(this);
        else if (message.id === 'takeOver') this.actions.takeOver(this);
        else this.runAction(message.id);
        break;
      case 'removeQueued':
        this.queue.remove(message.id);
        break;
      case 'sendQueued':
        void this.queue.sendNow(message.id);
        break;
      case 'editQueued':
        await this.queue.edit(message.id);
        break;
      case 'resumeQueue':
        this.queue.resume();
        break;
      case 'queueTogether':
        this.queue.setTogether(message.together);
        break;
      case 'openSubagent':
        this.actions.openSubagent(this, message.key);
        break;
      case 'openParent':
        this.actions.openParent(this);
        break;
      case 'stopSubagent':
        await this.failing('Could not stop the subagent', this.actions.stopSubagent(this, message.key));
        break;
      case 'openCommand':
        this.actions.openCommand(this, message.commandId);
        break;
      case 'cancelJob':
        await this.failing('Could not cancel the job', this.actions.cancelJob(this, message.id));
        break;
      case 'stopWatch':
        await this.failing('Could not stop the watch', this.actions.stopWatch(this, message.id));
        break;
      case 'checkWatch':
        await this.failing('Could not check the watch', this.actions.checkWatch(this, message.id));
        break;
      case 'openShell':
        await this.failing('Could not open a terminal', this.actions.openShell(this));
        break;
      case 'openBrowser':
        this.actions.openBrowser(this);
        break;
      case 'openRoots':
        this.actions.openRoots(this);
        break;
      case 'subagentSettings':
        await this.failing('Could not change the subagent settings', this.actions.setSubagentSettings(this, message.settings));
        break;
      case 'restartAgent':
        await this.failing('Could not restart the agent', this.actions.restartAgent(this));
        break;
      case 'listChats':
        await this.actions.listChats(this);
        break;
      case 'openChat':
        this.actions.openChat(this, message.key);
        break;
      case 'newChat':
        await this.failing('Could not start a chat', this.actions.newChat(this));
        break;
      case 'forkChat':
        await this.failing('Could not fork the chat', this.actions.forkChat(this, message.beforeEntry));
        break;
      case 'setOrchestratorAccess':
        await this.failing("Could not change what the orchestrator may do", this.actions.setOrchestratorAccess(this, message.key, message.access));
        break;
      case 'disconnectOrchestrator':
        await this.failing('Could not disconnect the orchestrator', this.actions.disconnectOrchestrator(this, message.key));
        break;
      case 'shareWithOrchestrator':
        await this.failing('Could not share it with the orchestrator', this.actions.shareWithOrchestrator(this, message.path));
        break;
    }
  }

  private async failing(what: string, work: Promise<void>): Promise<void> {
    try {
      await work;
    } catch (error) {
      this.notify('error', `${what}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** The files shown in the entries, after those shown before: the latest last, each once. */
export function shownFiles(entries: TranscriptEntry[], before: string[]): string[] {
  const files = [...before];
  for (const entry of entries) {
    if (entry.kind !== 'show') continue;
    for (const file of entry.files) {
      const at = files.indexOf(file);
      if (at >= 0) files.splice(at, 1);
      files.push(file);
    }
  }
  return files;
}
