// The Focus view: the chats of every sandbox in one list, in the order the user
// should get to them (see focusList.ts), the one it shows, and the file shown
// beside it. It reads what the page already knows: the activity the app polls,
// the chats open on the page, and the sandboxes' lists of chats.
import { untrack } from 'svelte';
import type { Worker } from './api.ts';
import type { Need } from './attention.svelte.ts';
import { workerTitle } from './format.ts';
import {
  arrange,
  chatPhase,
  joinPair,
  nextUp,
  older,
  pairs,
  partnerOf,
  step,
  type BoardGrouping,
  type ChatPhase,
  type FocusChat,
  type FocusGroup
} from './focusList.ts';
import { chatTab, tabOf } from './workbench.svelte.ts';
import type { WebWorker } from './worker.svelte.ts';

export interface ChatRef {
  workerId: string;
  key: string;
}

/** What the Focus view reads from the page. */
export interface FocusOwner {
  workers(): Worker[];
  /** The sandbox's agent; made on first use, without connecting. */
  agent(id: string): WebWorker;
  /** The page can reach the sandbox's computer now. */
  reachable(id: string): boolean;
  /** Connecting would take an older sandbox over from another window. */
  elsewhere(worker: Worker): boolean;
  /** The name of the computer the sandbox runs on, when the page shows several; else none. */
  machineName?(id: string): string | undefined;
  need(workerId: string, key: string): Need | undefined;
  /** The user saw the chat's finished turn without opening it (the board's Mark seen). */
  seen(workerId: string, key: string): void;
  /** The page shows the Focus view. */
  active(): boolean;
  /** The chat it shows changed, e.g. for the page's address. */
  selected(chat: ChatRef): void;
}

const PINS = 'codeflower.focusPins';
const MODE = 'codeflower.focusMode';
const GROUPING = 'codeflower.focusBoardGrouping';
const HIDDEN = 'codeflower.focusBoardHidden';

/** Focus shows one chat with the list beside it, or every chat on a board. */
export type FocusMode = 'chat' | 'board';
/** How often the sandboxes' lists of chats are read while the view shows, for the titles of idle chats. */
const SESSIONS_MS = 10_000;

function loadList(key: string): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(list) ? list.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function loadChoice<T extends string>(key: string, choices: readonly T[], fallback: T): T {
  try {
    const value = localStorage.getItem(key);
    return choices.includes(value as T) ? (value as T) : fallback;
  } catch {
    return fallback;
  }
}

function keepChoice(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not kept, e.g. in a private window.
  }
}

/** A sandbox with chats: running, and not one that runs a task by itself. */
export const chatty = (worker: Worker) => !!worker.url && worker.kind !== 'task';

export class Focus {
  groups = $state<FocusGroup[]>([]);
  /** The chats the list leaves out, the latest first. */
  older = $state<FocusChat[]>([]);
  selected = $state<ChatRef | null>(null);
  /** The file the pane beside the chat shows, by the chat's tab. */
  showing = $state<Record<string, string>>({});
  /** The view is too narrow for the chat and the pane side by side: one shows at a time. */
  narrow = $state(false);
  /** Narrow: the chat or the pane, whichever shows. */
  front = $state<'chat' | 'pane'>('chat');
  /** One chat, or the board; it stays so. */
  mode = $state<FocusMode>(loadChoice(MODE, ['chat', 'board'] as const, 'chat'));
  /** The board's columns: by status or by sandbox; it stays so. */
  grouping = $state<BoardGrouping>(loadChoice(GROUPING, ['status', 'sandbox'] as const, 'status'));
  /** The sandboxes whose chats the board leaves out, by id; it stays so. */
  hidden = $state<string[]>(loadList(HIDDEN));
  /** The chat the board shows in its drawer, without leaving the board. */
  peek = $state<ChatRef | null>(null);
  private pins = $state<string[]>(loadList(PINS));
  private readonly owner: FocusOwner;
  /** Each chat's phase as last seen and since when, by tab. */
  private readonly phases = new Map<string, { phase: ChatPhase; since: number }>();

  constructor(owner: FocusOwner) {
    this.owner = owner;
    $effect.root(() => {
      $effect(() => this.track());
      // The next chat's sandbox connects ahead, so going there does not wait for its connection
      // (through the tunnel: a stream to its computer, the handshake and the agent's setup).
      $effect(() => {
        if (!owner.active()) return;
        const next = this.next;
        if (!next || next.unreachable) return;
        untrack(() => {
          const worker = owner.workers().find((one) => one.id === next.workerId);
          const agent = owner.agent(next.workerId);
          if (!worker || worker.status !== 'ready' || owner.elsewhere(worker)) return;
          if (agent.state !== 'connected' && agent.state !== 'connecting' && agent.state !== 'taken-over')
            void agent.connect().catch(() => undefined);
        });
      });
      $effect(() => {
        if (!owner.active()) return;
        const list = () => {
          for (const worker of untrack(() => owner.workers()))
            if (chatty(worker) && worker.status === 'ready' && owner.reachable(worker.id)) void owner.agent(worker.id).listSessions();
        };
        list();
        const timer = setInterval(list, SESSIONS_MS);
        return () => clearInterval(timer);
      });
    });
  }

  /** The chat to go to next, never the one shown. */
  get next(): FocusChat | undefined {
    return nextUp(this.groups, this.selected);
  }

  select(chat: ChatRef): void {
    if (this.selected?.workerId !== chat.workerId || this.selected.key !== chat.key) this.selected = { workerId: chat.workerId, key: chat.key };
    this.owner.selected(this.selected);
  }

  setMode(mode: FocusMode): void {
    this.mode = mode;
    if (mode === 'chat') this.peek = null;
    keepChoice(MODE, mode);
  }

  /** The list's groups without the sandboxes the board leaves out. */
  get boardGroups(): FocusGroup[] {
    if (!this.hidden.length) return this.groups;
    return this.groups.map((group) => ({ ...group, chats: group.chats.filter((chat) => !this.hidden.includes(chat.workerId)) }));
  }

  /** Shows or leaves out a sandbox's chats on the board. */
  toggleHidden(workerId: string): void {
    this.hidden = this.hidden.includes(workerId) ? this.hidden.filter((id) => id !== workerId) : [...this.hidden, workerId];
    keepChoice(HIDDEN, JSON.stringify(this.hidden));
  }

  setGrouping(grouping: BoardGrouping): void {
    this.grouping = grouping;
    keepChoice(GROUPING, grouping);
  }

  /** From the board: the chat itself, in the chat mode. */
  open(chat: ChatRef): void {
    this.peek = null;
    this.select(chat);
    this.setMode('chat');
  }

  /** A finished chat leaves the board's Done column without being opened. */
  markSeen(chat: ChatRef): void {
    this.owner.seen(chat.workerId, chat.key);
  }

  /** The chat before or after the one shown, in the list's order. */
  move(by: 1 | -1): void {
    const chat = step(this.groups, this.selected, by);
    if (chat) this.select(chat);
  }

  /** The next chat that needs the user; from the board, it opens in the chat mode. */
  goNext(): void {
    const chat = this.next;
    if (!chat) return;
    if (this.mode === 'board') this.open(chat);
    else this.select(chat);
  }

  pinned(chat: ChatRef): boolean {
    return this.pins.includes(tabOf(chat.workerId, chatTab(chat.key)));
  }

  togglePin(chat: ChatRef): void {
    const tab = tabOf(chat.workerId, chatTab(chat.key));
    this.pins = this.pins.includes(tab) ? this.pins.filter((pin) => pin !== tab) : [...this.pins, tab];
    try {
      localStorage.setItem(PINS, JSON.stringify(this.pins));
    } catch {
      // Not kept, e.g. in a private window.
    }
  }

  /** The chat paired with this one (an orchestrator's executor, or an executor's orchestrator), if any. */
  partnerOf(chat: ChatRef): string | undefined {
    return partnerOf(this.owner.agent(chat.workerId).sessions, chat.key);
  }

  /** The tab of the file shown beside the chat, if any. */
  shownTab(): string | undefined {
    const chat = this.selected;
    const path = chat && this.showing[tabOf(chat.workerId, chatTab(chat.key))];
    return chat && path ? tabOf(chat.workerId, path) : undefined;
  }

  private track(): void {
    const now = Date.now();
    const chats: FocusChat[] = [];
    const present = new Set<string>();
    const workers = this.owner.workers().filter(chatty);
    // Sandboxes of the same name (e.g. two of one agent) say where they run too.
    const names = workers.map((worker) => workerTitle(worker)[0]);
    for (const worker of workers) {
      const agent = untrack(() => this.owner.agent(worker.id));
      const polled = new Map((worker.activity?.chats ?? []).map((chat) => [chat.key, chat]));
      const sessions = new Map(agent.sessions.map((session) => [session.key, session]));
      const keys = new Set([...polled.keys(), ...Object.keys(agent.chats), ...sessions.keys()]);
      const [name, place] = workerTitle(worker);
      // Through the tunnel, the computer says where too.
      const machine = this.owner.machineName?.(worker.id);
      const where = machine ? (place ? `${machine}: ${place}` : machine) : place;
      const sandbox = names.filter((other) => other === name).length > 1 && where ? `${name} · ${where}` : name;
      const unreachable = !this.owner.reachable(worker.id);
      // An orchestrator and the chat it directs share one row.
      const paired = pairs(agent.sessions);
      const rows = new Map<string, FocusChat>();
      for (const key of keys) {
        // A subagent's chat, opened from its parent's, is no chat of the list.
        if (!sessions.has(key) && !polled.has(key) && agent.isSubagent(key)) continue;
        const chat = agent.chats[key];
        const activity = polled.get(key);
        const session = sessions.get(key);
        const phase = chatPhase(chat?.status, activity, chat?.backgroundWork);
        const tab = tabOf(worker.id, chatTab(key));
        present.add(tab);
        const updated = session?.updatedAt ? Date.parse(session.updatedAt) : NaN;
        const updatedAt = Number.isNaN(updated) ? undefined : updated;
        const before = this.phases.get(tab);
        // A chat seen for the first time: an idle one since its last change, an active one from now on.
        const since = before?.phase === phase ? before.since : !before && phase === 'idle' ? (updatedAt ?? now) : now;
        this.phases.set(tab, { phase, since });
        const waitingFor = activity?.waitingFor ?? (chat?.permission ? 'permission' : chat?.question ? 'question' : undefined);
        rows.set(key, {
          workerId: worker.id,
          key,
          title: (chat?.state.title !== 'Chat' && chat?.state.title) || activity?.title || session?.title || 'Untitled chat',
          sandbox,
          phase,
          ...(phase === 'waiting' && waitingFor ? { waitingFor } : {}),
          since,
          ...(updatedAt !== undefined ? { updatedAt } : {}),
          pinned: this.pins.includes(tab),
          unseen: this.owner.need(worker.id, key) === 'done',
          ...(unreachable ? { unreachable } : {})
        });
      }
      // Each of an executor's orchestrators shows it; it has no row of its own.
      const directed = new Map<string, FocusChat>();
      for (const [orchestrator, executor] of paired) {
        const own = rows.get(orchestrator);
        const executorRow = directed.get(executor) ?? rows.get(executor);
        if (!own || !executorRow) continue;
        directed.set(executor, executorRow);
        rows.set(orchestrator, joinPair(own, executorRow));
        rows.delete(executor);
      }
      chats.push(...rows.values());
    }
    for (const tab of this.phases.keys()) if (!present.has(tab)) this.phases.delete(tab);
    const shown = this.selected;
    this.groups = arrange(chats, now, shown);
    this.older = older(chats, now, shown);
  }
}
