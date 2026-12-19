<script lang="ts">
  import {
    sessionStatus,
    type Attachment,
    type ChatState,
    type HostMessage,
    type PendingPermission,
    type PendingQuestion,
    type QueuedPromptSummary,
    type SendingPrompt,
    type QueuePaused,
    type SandboxChat,
    type SessionStatus,
    type TranscriptEntry
  } from '../protocol/messages.ts';
  import type { ChatUsage } from '../protocol/usage.ts';
  import { runningCommands, type BackgroundWork } from '../protocol/commands.ts';
  import { choiceLabel, subagentActive, subagentStatus, subagentTitle, type SubagentSettingsState, type SubagentSummary } from '../protocol/subagents.ts';
  import type { AvailableCommand, SessionConfigOption } from '@agentclientprotocol/sdk';
  import CommandMenu from './lib/CommandMenu.svelte';
  import AgentIcon from './lib/AgentIcon.svelte';
  import ActionsMenu from './lib/ActionsMenu.svelte';
  import OrchestratorAccess from './lib/OrchestratorAccess.svelte';
  import PairLine from './lib/PairLine.svelte';
  import ShownFilesMenu from './lib/ShownFilesMenu.svelte';
  import ChatSwitcher from './lib/ChatSwitcher.svelte';
  import { provideChatHost, type ChatHost } from './lib/host.ts';
  import { provideSandboxFiles, SandboxFiles } from './lib/sandboxFiles.svelte.ts';
  import PermissionPrompt from './lib/PermissionPrompt.svelte';
  import UploadRequest from './lib/UploadRequest.svelte';
  import { tick } from 'svelte';
  import { ChatUploads, isLargePaste, lineCount, pastedName, pastedTextFile, pendingOf, uploadAttachments, type PendingAttachment } from './lib/attachments.ts';
  import { droppedFiles, filesOfInput, type PickedFile } from '../client/uploads.ts';
  import { formatSize } from './lib/files.ts';
  import { shownFiles, withKnownToolCall } from './lib/transcript.ts';
  import QuestionCard from './lib/QuestionCard.svelte';
  import SettingsBar from './lib/SettingsBar.svelte';
  import Transcript from './lib/Transcript.svelte';
  import Tulip from './lib/Tulip.svelte';
  import UsageMeter from './lib/UsageMeter.svelte';
  import Elapsed from './lib/Elapsed.svelte';
  import { epoch } from './lib/time.ts';

  let {
    host,
    fold,
    onFold,
    onFocus,
    favoriteModels,
    onFavoriteModel
  }: {
    host: ChatHost;
    /** Whether the turns' steps fold, when the view keeps the choice itself; else the host keeps it (`chat.foldSteps`). */
    fold?: boolean;
    onFold?: (fold: boolean) => void;
    /** Opens the chat in the page's Focus view; without it, no such button. */
    onFocus?: () => void;
    /** The models pinned for this chat's agent, when the view keeps them itself; else the host keeps them (`chat.favoriteModels`). */
    favoriteModels?: readonly string[];
    onFavoriteModel?: (value: string, pinned: boolean) => void;
  } = $props();
  // svelte-ignore state_referenced_locally
  provideChatHost(host);
  // svelte-ignore state_referenced_locally
  const files = new SandboxFiles(host);
  provideSandboxFiles(files);
  const send = (message: Parameters<ChatHost['send']>[0]) => host.send(message);
  // svelte-ignore state_referenced_locally
  const uploads = new ChatUploads(host);

  let chat = $state<ChatState>({ title: '', subtitle: '', live: false, busy: false });
  const folded = $derived(fold ?? chat.foldSteps ?? false);
  /** Why the worker paused the queue: the turn before did not end normally. */
  function pausedReason(stopReason: string | null): string {
    switch (stopReason) {
      case 'cancelled':
        return 'the turn was stopped';
      case 'refusal':
        return 'the agent refused';
      case 'max_tokens':
      case 'max_turn_requests':
        return 'the turn hit its limit';
      default:
        return 'the turn failed';
    }
  }

  function toggleFold(): void {
    if (onFold) onFold(!folded);
    else send({ type: 'foldSteps', fold: !folded });
  }
  const pinnedModels = $derived(favoriteModels ?? chat.favoriteModels ?? []);
  function pinModel(value: string, pinned: boolean): void {
    if (onFavoriteModel) onFavoriteModel(value, pinned);
    else send({ type: 'favoriteModel', value, favorite: pinned });
  }
  let entries = $state<TranscriptEntry[]>([]);
  /** The index of `entries[0]` in the chat's transcript; earlier entries load on request. */
  let start = $state(0);
  /** Entries from before those shown that the view needs, e.g. the agent's slash commands. */
  let context = $state<TranscriptEntry[]>([]);
  /** The host sent the transcript; until then it is loading, not empty. */
  let transcriptLoaded = $state(false);
  /** The files the agent showed the user in this chat, also before the loaded page. */
  const shown = $derived(shownFiles([...context, ...entries]));
  let permission = $state<PendingPermission | null>(null);
  let question = $state<PendingQuestion | null>(null);
  let notice = $state<Extract<HostMessage, { type: 'notice' }> | null>(null);
  // svelte-ignore state_referenced_locally
  let draft = $state(host.draft?.read() ?? '');
  $effect(() => host.draft?.write(draft));
  // Files for the next message: those the user added (sent with it), and those
  // already in the sandbox that came back with a queued message to edit.
  let attaching = $state<PendingAttachment[]>([]);
  let attached = $state<Attachment[]>([]);
  let uploading = $state<{ sent: number; total: number } | null>(null);
  let attachError = $state('');
  let dropping = $state(false);
  let fileInput: HTMLInputElement | undefined = $state();
  let folderInput: HTMLInputElement | undefined = $state();
  const hasFiles = $derived(attaching.length > 0 || attached.length > 0);
  let config = $state<SessionConfigOption[]>([]);
  let usage = $state<ChatUsage>({ session: null, account: null });
  let queued = $state<QueuedPromptSummary[]>([]);
  /** The user's messages on their way to the agent, shown muted until it has them. */
  let sending = $state<SendingPrompt[]>([]);
  /** The worker stopped sending the queue after a turn that did not end normally. */
  let queuePaused = $state<QueuePaused | undefined>(undefined);
  /** All the queued messages go in the next turn, as one; offered once two or more wait. */
  let queueTogether = $state(false);
  // Held messages (another chat's, for the user's next message) do not go on their own.
  const goingOnTheirOwn = $derived(queued.filter((item) => !item.held).length);
  const together = $derived(queueTogether && goingOnTheirOwn > 1);
  /** The chat's subagents, and the worker's defaults for them. */
  let subagents = $state<SubagentSummary[]>([]);
  /** The sandbox's chats, for the title's list; asked for when it opens. */
  let sandboxChats = $state<SandboxChat[] | undefined>();
  let subagentSettings = $state<SubagentSettingsState | null>(null);
  let settings: SettingsBar | undefined = $state();

  /** Shows the choice at once; the agent's reply confirms or corrects it. */
  function setConfig(configId: string, value: string | boolean): void {
    config = config.map((option) =>
      option.id === configId ? ({ ...option, currentValue: value } as SessionConfigOption) : option
    );
    send({ type: 'setConfig', configId, value });
  }

  function receive(message: HostMessage): void {
    switch (message.type) {
      case 'state':
        chat = message.state;
        break;
      case 'transcript':
        entries = message.entries;
        start = message.start ?? 0;
        context = message.context ?? [];
        transcriptLoaded = true;
        break;
      case 'earlier':
        entries = [...message.entries, ...entries];
        start = message.start;
        break;
      case 'entry':
        entries.push(message.entry);
        break;
      case 'permission':
        permission = message.request;
        break;
      case 'question':
        question = message.request;
        break;
      case 'notice':
        notice = message;
        break;
      case 'clearNotice':
        notice = null;
        break;
      case 'config':
        config = message.options;
        break;
      case 'usage':
        usage = message.usage;
        break;
      case 'queue':
        queued = message.items;
        sending = message.sending ?? [];
        queuePaused = message.paused;
        queueTogether = message.together === true;
        break;
      case 'draft':
        // Next to what the user is writing, never over it.
        if (message.text) draft = draft.trim() ? `${draft.trimEnd()}\n\n${message.text}` : message.text;
        if (message.attachments?.length) attached = [...attached, ...message.attachments];
        queueMicrotask(fitInput);
        input?.focus();
        break;
      case 'fileData':
        files.received(message.key, message.dataUrl);
        break;
      case 'uploadResult':
        uploads.received(message);
        break;
      case 'subagents':
        subagents = message.subagents;
        break;
      case 'subagentSettings':
        subagentSettings = message.state;
        break;
      case 'chats':
        sandboxChats = message.chats;
        break;
    }
  }

  $effect(() => {
    const stop = host.listen(receive);
    send({ type: 'ready' });
    return stop;
  });

  // `!command` runs in the sandbox instead of going to the agent, as in Claude Code.
  // An orchestrator's chat runs no commands: their output would go to its hosted model.
  const shellMode = $derived(!chat.orchestrator && draft.trimStart().startsWith('!'));

  // The agent's slash commands, as it last listed them for this session.
  const commands = $derived.by(() => {
    const known = [...context, ...entries];
    for (let index = known.length - 1; index >= 0; index--) {
      const entry = known[index];
      if (entry.kind === 'update' && entry.update.sessionUpdate === 'available_commands_update') {
        return entry.update.availableCommands;
      }
    }
    return [] as AvailableCommand[];
  });

  // While the user types a command's name, the menu offers the matching ones.
  const commandQuery = $derived(/^\/(\S*)$/.exec(draft)?.[1]?.toLowerCase());
  const commandMatches = $derived.by(() => {
    if (commandQuery === undefined) return [];
    const starts = commands.filter((command) => command.name.toLowerCase().startsWith(commandQuery));
    const contains = commands.filter(
      (command) => !starts.includes(command) && command.name.toLowerCase().includes(commandQuery)
    );
    return [...starts, ...contains];
  });
  let commandIndex = $state(0);
  let commandMenuClosed = $state(false);
  const commandMenuOpen = $derived(chat.live && !commandMenuClosed && commandMatches.length > 0);
  $effect(() => {
    void commandQuery;
    commandIndex = 0;
    commandMenuClosed = false;
  });
  // A known command typed out in full: its argument hint shows under the composer.
  const typedCommand = $derived(commands.find((command) => draft.trimStart().split(/\s/, 1)[0] === `/${command.name}`));

  /** Enter or a click runs the command as is, as in Claude Code; Tab completes it to add arguments. */
  function chooseCommand(command: AvailableCommand, run: boolean): void {
    if (run) {
      draft = `/${command.name}`;
      submit();
      return;
    }
    draft = `/${command.name} `;
    input?.focus();
  }

  /** Files the user pasted, dropped or chose: listed in the message box, sent with the message. */
  async function attach(files: PickedFile[]): Promise<void> {
    attachError = '';
    if (!files.length || !chat.attach) return;
    attaching = [...attaching, ...(await pendingOf(files))];
    input?.focus();
  }

  function pasted(event: ClipboardEvent): void {
    const files = [...(event.clipboardData?.files ?? [])];
    if (!chat.attach || shellMode) return;
    if (!files.length) {
      // A long text (a log, say) goes as a file, as a pasted screenshot does: the agent gets its path.
      const text = event.clipboardData?.getData('text/plain') ?? '';
      if (!isLargePaste(text)) return;
      event.preventDefault();
      void attachPaste(text);
      return;
    }
    // Text copied with a picture of it (e.g. from an office app) pastes as text, the files besides.
    if (!event.clipboardData?.types.includes('text/plain')) event.preventDefault();
    void attach(files.map((file) => ({ file: new File([file], pastedName(file), { type: file.type }), relativePath: pastedName(file) })));
  }

  async function attachPaste(text: string): Promise<void> {
    attachError = '';
    const file = pastedTextFile(text);
    const [item] = await pendingOf([{ file, relativePath: file.name }]);
    attaching = [...attaching, { ...item!, pasted: { text, lines: lineCount(text) } }];
    input?.focus();
  }

  /** A large paste back in the message as text, where the cursor is. */
  async function unpaste(item: PendingAttachment): Promise<void> {
    if (!item.pasted) return;
    attaching = attaching.filter((other) => other !== item);
    const at = Math.min(input?.selectionStart ?? draft.length, draft.length);
    // On a line of its own, not glued to the word before it.
    const text = (at && !/\s$/.test(draft.slice(0, at)) ? '\n' : '') + item.pasted.text;
    draft = draft.slice(0, at) + text + draft.slice(at);
    await tick();
    fitInput();
    input?.focus();
    input?.setSelectionRange(at + text.length, at + text.length);
  }

  const carriesFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files');

  async function dropped(event: DragEvent): Promise<void> {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    dropping = false;
    if (!chat.attach || !chat.live) return;
    const files = droppedFiles(event.dataTransfer!);
    try {
      await attach(await files);
    } catch (error) {
      attachError = error instanceof Error ? error.message : String(error);
    }
  }

  function chosen(field: HTMLInputElement): void {
    try {
      void attach(filesOfInput(field.files ?? []));
    } catch (error) {
      attachError = error instanceof Error ? error.message : String(error);
    }
    field.value = '';
  }

  /** While the agent works a message waits for its turn to end, unless sent `now`. */
  async function submit(now = false): Promise<void> {
    const text = draft.trim();
    if ((!text && !hasFiles) || !chat.live || uploading) return;
    if (hasFiles && !shellMode) {
      // The files go first; the message links them once they are in the sandbox.
      const adding = attaching;
      attachError = '';
      uploading = { sent: 0, total: adding.reduce((sum, item) => sum + item.size, 0) };
      let sent: Attachment[];
      try {
        sent = await uploadAttachments(uploads, adding, (done, total) => (uploading = { sent: done, total }), new AbortController().signal);
      } catch (error) {
        attachError = `Could not send the files: ${error instanceof Error ? error.message : String(error)}`;
        return;
      } finally {
        uploading = null;
      }
      const attachments = [...attached, ...sent];
      attaching = attaching.filter((item) => !adding.includes(item));
      attached = [];
      notice = null;
      const typed = draft.trim();
      send({ type: 'prompt', text: typed, ...(chat.busy && now ? { now: true } : {}), attachments });
      draft = '';
      if (input) input.style.height = '';
      return;
    }
    if (!text) return;
    if (shellMode) {
      const command = text.slice(1).trim();
      if (!command) return;
      notice = null;
      send({ type: 'shell', command });
      draft = '';
      if (input) input.style.height = '';
      return;
    }
    notice = null;
    send({ type: 'prompt', text, ...(chat.busy && now ? { now: true } : {}) });
    draft = '';
    if (input) input.style.height = '';
  }

  const attachLabel = (item: PendingAttachment) =>
    item.pasted
      ? `${item.pasted.lines} ${item.pasted.lines === 1 ? 'line' : 'lines'}`
      : item.folder
        ? `${item.files.length} files · ${formatSize(item.size)}`
        : formatSize(item.size);
  // A pasted text's chip shows its first lines on hover.
  const pastedPeek = (text: string) =>
    text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .slice(0, 12)
      .map((line) => (line.length > 120 ? `${line.slice(0, 120)}…` : line))
      .join('\n');

  let input: HTMLTextAreaElement | undefined = $state();
  // A kept draft opens at its full height, also in a tab shown later; its lines wrap anew as the width changes.
  $effect(() => {
    if (!input) return;
    let width = 0;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === width) return;
      width = entry.contentRect.width;
      fitInput();
    });
    observer.observe(input);
    return () => observer.disconnect();
  });

  function fitInput(): void {
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${input.scrollHeight}px`;
  }

  const modKey = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
  // On a touch screen Enter types a new line, as phone keyboards expect; the Send button sends.
  let touch = $state(false);
  $effect(() => {
    const query = matchMedia('(pointer: coarse)');
    touch = query.matches;
    const changed = () => (touch = query.matches);
    query.addEventListener('change', changed);
    return () => query.removeEventListener('change', changed);
  });
  // Agents that take a message mid-turn read it at once; others stop first.
  const sendNowHint = $derived(
    chat.steer
      ? `${modKey}+Enter: the agent reads it right away, without stopping`
      : `${modKey}+Enter: stops the agent's turn, and any command it is running, then sends this`
  );

  function suggest(text: string): void {
    draft = text;
    input?.focus();
  }

  // A subagent's chat works while the subagent runs; the user never types there.
  const status = $derived(
    chat.subagent
      ? subagentActive(chat.subagent)
        ? 'working'
        : 'offline'
      : sessionStatus(chat, permission !== null || question !== null)
  );
  // Dot, label color, tooltip, label; the tab icon uses the same colors.
  const statusLook: Record<SessionStatus, [string, string, string, string]> = {
    ready: ['bg-[#3fbf57]', 'text-green', 'The agent is ready for your next message', 'ready'],
    waiting: ['bg-[#ff9f1c]', 'text-orange', 'The agent is waiting for your answer', 'needs you'],
    working: ['bg-[#1ec8f0]', 'text-cyan', 'The agent is working', 'working'],
    offline: ['bg-muted', 'text-muted', 'Read-only: the worker is not connected or runs elsewhere', 'read-only']
  };

  // A subagent's chat only shows its work: no composer, its state instead.
  const subagent = $derived(chat.subagent);
  const subagentRunning = $derived(subagent ? subagentActive(subagent) : false);

  // What goes on outside the turn, in the footer: the commands the agent runs
  // (with the last few that ended), which the bridge tells of, and its other
  // background tasks (with older bridges, its background commands too); the
  // chat's running subagents have their own badge. All of them carry on after
  // the turn and bring the agent back.
  const agentCommands = $derived(subagent ? [] : (chat.commands ?? []));
  const background = $derived<BackgroundWork[]>(
    subagent
      ? []
      : (chat.background ?? [])
          // Its background commands are among the commands, when the bridge tells of them.
          .filter((task) => chat.commands === undefined || (task.taskType !== 'shell' && task.taskType !== 'monitor'))
          .map((task) => ({ id: `task:${task.id}`, name: task.name, kind: task.taskType, ...(task.description ? { detail: task.description } : {}) }))
  );
  const runningCount = $derived(
    runningCommands(agentCommands).length + background.length + (subagent ? 0 : subagents.filter(subagentActive).length)
  );
  const runningNote = $derived(runningCount ? ` · ${runningCount} running in the background` : '');

  // An orchestrator's chat, and the chat it directs; and what the user may share with this chat's orchestrators.
  const orchestrator = $derived(chat.orchestrator);
  // An executor chat: the orchestrator it works for, and what it got.
  const executor = $derived(chat.executor);
  const workingExecutor = $derived(executor && !executor.disconnected ? executor : undefined);
  // An orchestrator's chat offers the actions that are its to do (the report), with their own prompt.
  const chatActions = $derived(orchestrator ? (chat.actions ?? []).filter((action) => action.orchestratorPrompt !== undefined) : (chat.actions ?? []));
  const shareWith = $derived.by(() => {
    const connected = (chat.orchestrators ?? []).filter((one) => !one.disconnected);
    return [
      ...(connected.some((one) => one.access.figures === 'ask') ? (['figure'] as const) : []),
      ...(connected.some((one) => one.access.report === 'ask') ? (['report'] as const) : [])
    ];
  });

  // "Claude Code · 127.0.0.1:7710": the agent, then where it runs.
  const [agentLabel, location] = $derived(chat.subtitle.split(' · '));
  /** The header's icon buttons: the box of the Tools button, so their icons line up. */
  const iconButton =
    'grid size-7 shrink-0 place-items-center rounded-lg border-none bg-transparent text-muted hover:bg-sunken hover:text-ink disabled:opacity-50';
</script>

<main class="flex h-full flex-col">
  <!-- One line: the chat, its agent, the tools and the status; a narrow chat keeps only the status dot. -->
  <header class="@container flex items-center gap-2 border-b-[1.5px] border-soft-line bg-card/60 px-3 py-1.5">
    <span class="contents max-[640px]:hidden"><Tulip size={20} /></span>
    <h1 class="m-0 flex min-w-0 flex-1 font-display text-[1rem] leading-tight font-medium">
      <ChatSwitcher
        title={chat.title}
        chats={sandboxChats}
        list={() => send({ type: 'listChats' })}
        choose={(key) => send({ type: 'openChat', key })}
        create={() => send({ type: 'newChat' })}
        fork={chat.fork === true && chat.live && !chat.subagent && !orchestrator ? () => send({ type: 'forkChat' }) : undefined}
      />
    </h1>
    {#if subagent}
      <button
        type="button"
        class="inline-flex min-w-0 shrink items-center gap-1 rounded-full border-[1.5px] border-line bg-violet-soft px-2 py-px text-[0.8em] font-semibold"
        title="Show the chat that started this subagent"
        onclick={() => send({ type: 'openParent' })}
      >
        <span class="codicon codicon-organization text-[12px]!"></span>
        <span class="truncate">Subagent{subagent.parentTitle ? ` of ${subagent.parentTitle}` : ''}</span>
      </button>
    {/if}
    {#if agentLabel}
      <span
        class="inline-flex shrink-0 items-center gap-1.5 rounded-full border-[1.5px] border-line bg-card px-2 py-px text-[0.8em] font-semibold"
        title={location ? `${agentLabel} on ${location}` : agentLabel}
      >
        <AgentIcon agent={chat.agent} size="1.1em" />
        <span class="hidden @xs:inline">{agentLabel}</span>
      </span>
    {/if}
    {#if chatActions.length && !orchestrator?.disconnected}
      <ActionsMenu
        actions={chatActions}
        busy={chat.busy}
        live={chat.live}
        choose={(id) => send({ type: 'action', id })}
        toOrchestrator={Boolean(workingExecutor)}
      />
    {/if}
    {#if shown.length}
      <ShownFilesMenu files={shown} open={(path) => send({ type: 'openFile', path })} />
    {/if}
    {#if chat.browser?.running}
      <!-- The chat's browser (codeflower-browser): watch it, or take it over; marked when the agent needs the user in it. -->
      <button
        type="button"
        class={chat.browser.needsYou ? 'chip shrink-0 border-orange! text-orange!' : iconButton}
        title={chat.browser.needsYou ? 'The agent needs you in its browser' : "Show the chat's browser"}
        aria-label={chat.browser.needsYou ? 'The agent needs you in its browser' : "Show the chat's browser"}
        onclick={() => send({ type: 'openBrowser' })}
      >
        <span class="codicon codicon-globe"></span>{#if chat.browser.needsYou}Needs you{/if}
      </button>
    {/if}
    {#if chat.shells}
      <!-- A shell in the chat's sandbox, where the window keeps terminals (a panel at the foot). -->
      <button
        type="button"
        class={iconButton}
        title="Open a terminal in the sandbox's workspace"
        aria-label="Open a terminal"
        disabled={!chat.live}
        onclick={() => send({ type: 'openShell' })}
      >
        <span class="codicon codicon-terminal"></span>
      </button>
    {/if}
    <button
      type="button"
      class={iconButton}
      title="Show the sandbox's map of ideas (Roots)"
      aria-label="Show the sandbox's map of ideas"
      onclick={() => send({ type: 'openRoots' })}
    >
      <span class="codicon codicon-type-hierarchy"></span>
    </button>
    <button
      type="button"
      class={iconButton}
      title={folded ? 'Show every step' : 'Show only the messages'}
      aria-label={folded ? 'Show every step' : 'Show only the messages'}
      aria-pressed={!folded}
      onclick={toggleFold}
    >
      <span class="codicon {folded ? 'codicon-eye-closed' : 'codicon-eye'}"></span>
    </button>
    {#if onFocus}
      <button type="button" class={iconButton} title="Open in Focus" aria-label="Open in Focus" onclick={onFocus}>
        <span class="codicon codicon-pulse"></span>
      </button>
    {/if}
    <span
      class="inline-flex shrink-0 items-center gap-1.5 text-[0.8em] font-semibold {statusLook[status][1]}"
      title={statusLook[status][2] + runningNote}
      role="status"
      aria-label={statusLook[status][3]}
    >
      <span class="size-2 rounded-full {statusLook[status][0]} {status === 'working' ? 'animate-pulse' : ''}"></span>
      <span class="hidden @md:inline">{statusLook[status][3]}</span>
    </span>
  </header>

  {#if notice}
    <div
      class="mx-4 mt-3 flex items-start gap-2.5 rounded-xl border-[1.5px] border-line px-3 py-2 {notice.level === 'error'
        ? 'bg-pink-soft'
        : 'bg-indigo-soft'}"
    >
      <span class="codicon mt-[3px] {notice.level === 'error' ? 'codicon-warning text-pink' : 'codicon-info text-indigo'}"></span>
      <span class="flex-1">{notice.message}</span>
      {#if notice.action}
        <button class="pill pill-primary pill-small" onclick={() => send({ type: 'action', id: notice!.action!.id })}>
          {notice.action.label}
        </button>
      {/if}
      <button class="link" aria-label="Dismiss" onclick={() => (notice = null)}>
        <span class="codicon codicon-close"></span>
      </button>
    </div>
  {/if}

  {#if orchestrator}
    <!-- The chat it directs, for good; and what it may do, which the user changes here. -->
    <PairLine
      label="Orchestrator of"
      other={orchestrator.executor}
      otherTitle={orchestrator.executorTitle}
      openTitle="Open the chat it directs"
      note={orchestrator.disconnected ? 'disconnected: read-only' : 'it may not see the data, only what that chat sends it'}
      more="What it may do"
    >
      <OrchestratorAccess {orchestrator} disabled={orchestrator.disconnected} />
    </PairLine>
  {:else if executor}
    <!-- The orchestrator it works for: a chat of its own role, with a short prompt and, where its agent allows, fewer tools. -->
    <PairLine
      tone="executor"
      label="Executor of"
      other={executor.orchestrator}
      otherTitle={executor.orchestratorTitle}
      openTitle="Open the orchestrator's chat"
      note={executor.disconnected
        ? 'disconnected: an ordinary chat again'
        : executor.limited
          ? 'a limited chat: one step at a time, short prompt, fewer tools'
          : "a limited chat: one step at a time, short prompt; full tools: this agent can't be limited"}
      more="What it has"
    >
      <div class="flex flex-col gap-2 text-[0.9em]">
        <div>
          <span class="font-semibold">Tools:</span>
          {executor.tools ? `${executor.tools.join(', ')}; no web, no subagents` : "the agent's usual ones (its tools can't be limited per chat)"}
        </div>
        {#if executor.prompt}
          <div>
            <span class="font-semibold">Its prompt:</span>
            <button type="button" class="link" title={executor.prompt} onclick={() => send({ type: 'openFile', path: executor.prompt! })}
              >AGENTS.md of its folder</button
            >, short and for executors only, with the sandbox's facts
          </div>
        {/if}
        <div class="flex flex-col gap-1">
          <span class="font-semibold">What the orchestrator may do <span class="font-normal text-muted">(change it in the orchestrator's chat)</span></span>
          <OrchestratorAccess
            orchestrator={{ key: executor.orchestrator, access: executor.access }}
            disabled
          />
        </div>
      </div>
    </PairLine>
  {/if}

  <Transcript
    {entries}
    {start}
    loadEarlier={() => send({ type: 'loadEarlier' })}
    loading={!transcriptLoaded}
    busy={chat.busy || subagentRunning}
    live={chat.live}
    {suggest}
    {subagents}
    subagentFeatures={subagentSettings?.features}
    fold={folded}
    waiting={!!permission || !!question}
    fork={chat.fork === true && chat.live && !chat.subagent && !orchestrator}
    origin={chat.origin}
    {shareWith}
    {sending}
  />

  {#if permission?.upload}
    {#key permission.requestId}
      <UploadRequest request={{ ...permission, upload: permission.upload }} {uploads} />
    {/key}
  {:else if permission}
    <PermissionPrompt request={withKnownToolCall(permission, [...context, ...entries])} />
  {/if}

  {#if question}
    {#key question.requestId}
      <QuestionCard request={question} />
    {/key}
  {/if}

  {#if queued.length}
    <section class="mx-4 mb-2 flex flex-col gap-1 rounded-xl bg-sunken p-1.5 text-[0.9em]" aria-label="Queued messages" aria-live="polite">
      <div class="flex items-center gap-2 px-1.5 text-[0.85em] text-muted">
        {#if queuePaused}
          <span class="codicon codicon-debug-pause text-[12px]!"></span>
          <span class="min-w-0 flex-1">Paused: {pausedReason(queuePaused.stopReason)}</span>
          <button
            type="button"
            class="rounded-md px-1.5 py-0.5 text-ink hover:bg-soft-line"
            title={together ? 'Send the queued messages again, all together' : 'Send the queued messages again, one per turn'}
            onclick={() => send({ type: 'resumeQueue' })}>Resume</button
          >
        {:else}
          <span class="codicon codicon-history text-[12px]!"></span>
          <span class="min-w-0 flex-1">
            {!goingOnTheirOwn
              ? 'Next, with your next message'
              : chat.busy
                ? together
                  ? 'Next, all together once the agent is done'
                  : 'Next, one per turn once the agent is done'
                : chat.live
                  ? 'Next'
                  : 'Next, once the session is back'}
          </span>
        {/if}
        {#if goingOnTheirOwn > 1}
          <!-- One per turn unless the user ticks it; a second queued message sets it back. -->
          <button
            type="button"
            role="switch"
            aria-checked={together}
            class="flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 hover:bg-soft-line hover:text-ink {together ? 'text-ink' : ''}"
            title={together
              ? 'All the queued messages go together, as one message, in the next turn. Click for one per turn.'
              : 'The queued messages go one per turn. Click to send them all together in the next turn.'}
            onclick={() => send({ type: 'queueTogether', together: !together })}
          >
            <span>All together</span>
            <span class="relative h-3.5 w-6 rounded-full border border-line transition-colors {together ? 'bg-teal' : 'bg-soft-line'}">
              <span
                class="absolute top-px size-2.5 rounded-full border border-line bg-card transition-all {together ? 'left-[11px]' : 'left-px'}"
              ></span>
            </span>
          </button>
        {/if}
      </div>
      {#each queued as item, index (item.id)}
        {#if item.sending}
          <!-- On its way to the worker's queue: nothing to change on it yet. -->
          <div class="flex items-center gap-2 rounded-lg py-1 pr-1 pl-2.5 text-muted" title="Sending…">
            <span class="text-[0.85em] tabular-nums">{index + 1}</span>
            <span class="min-w-0 flex-1 truncate">{item.title}</span>
            <span class="codicon codicon-loading codicon-modifier-spin grid size-6 shrink-0 place-items-center" aria-label="Sending"></span>
          </div>
        {:else if item.held}
          <!-- Another chat's message (or the bridge's note) the user's next message takes along: only removed. -->
          <div
            class="flex items-center gap-2 rounded-lg border-[1.5px] border-dashed border-soft-line py-1 pr-1 pl-2.5 text-muted"
            title="Goes with your next message"
          >
            <span class="codicon codicon-comment-discussion shrink-0 text-violet"></span>
            <span class="min-w-0 flex-1 truncate">{item.title}</span>
            <span class="shrink-0 text-[0.8em] max-[640px]:hidden">with your next message</span>
            <button
              type="button"
              class="grid size-6 shrink-0 place-items-center rounded-md hover:bg-soft-line hover:text-ink"
              title="Remove: it does not go"
              aria-label="Remove {item.title}"
              onclick={() => send({ type: 'removeQueued', id: item.id })}
            >
              <span class="codicon codicon-close"></span>
            </button>
          </div>
        {:else}
        <div class="flex items-center gap-2 rounded-lg bg-card py-1 pr-1 pl-2.5 shadow-(--cf-elevation)">
          <span class="text-[0.85em] text-muted tabular-nums">{index + 1}</span>
          {#if item.editable}
            <button
              type="button"
              class="min-w-0 flex-1 cursor-text truncate text-left"
              title="Edit: back into the message box"
              onclick={() => send({ type: 'editQueued', id: item.id })}>{item.title}</button
            >
          {:else}
            <span class="min-w-0 flex-1 truncate">{item.title}</span>
          {/if}
          <button
            type="button"
            class="grid size-6 shrink-0 place-items-center rounded-md text-muted hover:bg-soft-line hover:text-ink"
            title={chat.steer && item.editable
              ? 'Send now: the agent reads it right away'
              : 'Interrupt and send now: stops the agent and any command it is running'}
            aria-label={chat.steer && item.editable ? `Send ${item.title} now` : `Interrupt and send ${item.title} now`}
            onclick={() => send({ type: 'sendQueued', id: item.id })}
          >
            <span class="codicon codicon-arrow-up"></span>
          </button>
          <button
            type="button"
            class="grid size-6 shrink-0 place-items-center rounded-md text-muted hover:bg-soft-line hover:text-ink"
            title="Remove from the queue"
            aria-label="Remove {item.title} from the queue"
            onclick={() => send({ type: 'removeQueued', id: item.id })}
          >
            <span class="codicon codicon-close"></span>
          </button>
        </div>
        {/if}
      {/each}
    </section>
  {/if}

  {#if subagent}
    <!-- A subagent works for its parent: the user watches here, and answers it in its parent's chat. -->
    <div class="card mx-4 mb-4 flex items-center gap-2 px-3 py-2 max-[640px]:mx-2 max-[640px]:mb-2">
      <span class="codicon codicon-organization text-violet"></span>
      <span class="min-w-0 flex-1">
        <span class="block truncate font-semibold">{subagentTitle(subagent)}</span>
        <span class="block text-[0.8em] text-muted">
          {[
            subagentStatus(subagent),
            subagent.model && choiceLabel(subagent.model),
            subagent.effort && choiceLabel(subagent.effort),
            "its parent's chat takes your messages and answers its questions"
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
      <Elapsed started={epoch(subagent.startedAt)} ended={subagentRunning ? null : epoch(subagent.endedAt)} running={subagentRunning} />
      {#if subagentRunning && subagent.capabilities?.cancel}
        <button type="button" class="pill pill-pink pill-small" onclick={() => send({ type: 'stopSubagent', key: subagent.key })}>
          <span class="codicon codicon-debug-stop"></span> Stop
        </button>
      {/if}
    </div>
  {:else}
  <form
    class="composer card relative mx-4 mb-4 flex max-[640px]:mx-2 max-[640px]:mb-2 flex-col gap-1 px-3 pt-2 pb-2 {shellMode ? 'border-teal!' : 'focus-within:border-indigo'} {dropping ? 'border-indigo! bg-indigo/5' : ''}"
    onsubmit={(event) => {
      event.preventDefault();
      void submit();
    }}
    ondragover={(event) => {
      if (!carriesFiles(event) || !chat.attach || !chat.live) return;
      event.preventDefault();
      dropping = true;
    }}
    ondragleave={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) dropping = false;
    }}
    ondrop={dropped}
  >
    {#if commandMenuOpen}
      <CommandMenu matches={commandMatches} selected={commandIndex} choose={(command) => chooseCommand(command, true)} />
    {/if}
    {#if dropping}
      <div class="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-[inherit] text-[0.9em] font-semibold text-indigo">
        <span><span class="codicon codicon-cloud-upload"></span> Drop to attach</span>
      </div>
    {/if}
    {#if hasFiles}
      <div class="flex flex-wrap gap-1.5 pt-0.5" aria-label="Attached files">
        {#each attached as file (file.path)}
          <span class="chip max-w-56 min-w-0" title="{file.path} (in the sandbox)">
            <span class="codicon codicon-{file.files !== undefined ? 'folder' : 'file'} shrink-0"></span>
            <span class="min-w-0 truncate font-mono">{file.name}</span>
            <button type="button" class="grid shrink-0 place-items-center text-muted hover:text-ink" aria-label="Remove {file.name}" disabled={!!uploading} onclick={() => (attached = attached.filter((other) => other !== file))}>
              <span class="codicon codicon-close text-[12px]!"></span>
            </button>
          </span>
        {/each}
        {#each attaching as item (item.id)}
          <span class="chip max-w-64 min-w-0 gap-1.5! py-0.5!" title={item.pasted ? `Pasted text, sent as ${item.name}:\n${pastedPeek(item.pasted.text)}` : `${item.name} · ${attachLabel(item)}`}>
            {#if item.preview}
              <img src={item.preview} alt="" class="size-7 shrink-0 rounded object-cover" />
            {:else if item.pasted}
              <span class="codicon codicon-note shrink-0"></span>
            {:else}
              <span class="codicon codicon-{item.folder ? 'folder' : 'file'} shrink-0"></span>
            {/if}
            {#if item.pasted}
              <span class="min-w-0 truncate">Pasted text</span>
            {:else}
              <span class="min-w-0 truncate font-mono">{item.name}</span>
            {/if}
            <span class="shrink-0 text-[0.85em] text-muted">{attachLabel(item)}</span>
            {#if item.pasted}
              <button type="button" class="grid shrink-0 place-items-center text-muted hover:text-ink" title="Put it in the message as text" aria-label="Paste {item.name} as text" disabled={!!uploading} onclick={() => unpaste(item)}>
                <span class="codicon codicon-discard text-[12px]!"></span>
              </button>
            {/if}
            <button type="button" class="grid shrink-0 place-items-center text-muted hover:text-ink" aria-label="Remove {item.name}" disabled={!!uploading} onclick={() => (attaching = attaching.filter((other) => other !== item))}>
              <span class="codicon codicon-close text-[12px]!"></span>
            </button>
          </span>
        {/each}
      </div>
      {#if uploading}
        <div class="flex items-center gap-2 text-[0.8em] text-muted" aria-live="polite">
          <progress class="h-1.5 flex-1" max={uploading.total || 1} value={uploading.sent}></progress>
          Sending {formatSize(uploading.sent)} of {formatSize(uploading.total)}
        </div>
      {/if}
    {/if}
    {#if attachError}<p class="m-0 text-[0.85em] text-red">{attachError}</p>{/if}
    <textarea
      bind:this={input}
      rows="2"
      class="max-h-60 min-h-[2.8em] resize-none pointer-coarse:text-base border-none bg-transparent p-0.5 outline-none placeholder:text-muted disabled:cursor-not-allowed {shellMode
        ? 'font-mono'
        : ''}"
      placeholder={!chat.live || orchestrator?.disconnected
        ? 'This session is read-only here'
        : orchestrator
          ? 'Ask the orchestrator… it sees what you write here, so write no data'
          : workingExecutor
            ? "Message the executor… your messages come before the orchestrator's"
            : touch
            ? chat.busy
              ? 'Follow up…'
              : 'Ask the agent…'
            : chat.busy
              ? `Follow up… Enter sends it when the agent is done, ${modKey}+Enter now`
              : `Ask the agent…  (${commands.length ? '/ for commands, ' : ''}! runs a command in the sandbox)`}
      disabled={!chat.live || orchestrator?.disconnected}
      bind:value={draft}
      oninput={fitInput}
      onpaste={pasted}
      onkeydown={(event) => {
        if (commandMenuOpen) {
          const count = commandMatches.length;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            commandIndex = (commandIndex + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
            return;
          }
          if ((event.key === 'Enter' && !event.shiftKey) || (event.key === 'Tab' && !event.shiftKey)) {
            event.preventDefault();
            chooseCommand(commandMatches[commandIndex], event.key === 'Enter');
            return;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            commandMenuClosed = true;
            return;
          }
        }
        if (event.key === 'Enter' && !event.shiftKey && !(touch && !event.ctrlKey && !event.metaKey)) {
          event.preventDefault();
          void submit(event.ctrlKey || event.metaKey);
        } else if (event.key === 'Tab' && event.shiftKey && config.length) {
          event.preventDefault();
          settings?.cycleMode();
        }
      }}
    ></textarea>
    <div class="flex items-center gap-2">
      {#if chat.live && chat.attach && !shellMode}
        <button
          type="button"
          class="grid size-7 shrink-0 place-items-center rounded-md text-muted hover:bg-soft-line hover:text-ink"
          title="Attach files (or paste, or drop them here); Shift+click for a folder"
          aria-label="Attach files"
          disabled={!!uploading}
          onclick={(event) => (event.shiftKey ? folderInput : fileInput)?.click()}
        >
          <span class="codicon codicon-attach"></span>
        </button>
        <input bind:this={fileInput} type="file" multiple hidden onchange={(event) => chosen(event.currentTarget)} />
        <input bind:this={folderInput} type="file" webkitdirectory hidden onchange={(event) => chosen(event.currentTarget)} />
      {/if}
      <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {#if chat.live && shellMode}
          <span class="chip border-teal! text-teal" title="Runs in the sandbox's workspace; the agent sees it with your next message">
            <span class="codicon codicon-terminal"></span> Shell command
          </span>
        {:else if chat.live && typedCommand}
          <span class="chip min-w-0 border-indigo! text-indigo" title={typedCommand.description}>
            <span class="codicon codicon-symbol-event"></span>
            <span class="font-mono">/{typedCommand.name}</span>
            {#if typedCommand.input?.hint}<span class="truncate font-mono text-muted">{typedCommand.input.hint}</span>{/if}
          </span>
        {:else if chat.live}
          <SettingsBar
            bind:this={settings}
            options={config}
            set={setConfig}
            autoApprove={chat.agent?.id === 'dsh' ? (chat.autoApprove ?? true) : undefined}
            setAutoApprove={(enabled) => send({ type: 'setAutoApprove', enabled })}
            subagents={subagentSettings}
            setSubagents={(changed) => send({ type: 'subagentSettings', settings: changed })}
            restartAgent={() => send({ type: 'restartAgent' })}
            favoriteModels={pinnedModels}
            setFavoriteModel={pinModel}
          />
        {/if}
      </div>
      {#if chat.busy && !shellMode}
        <button
          type="button"
          class="pill pill-pink pill-small"
          title={queued.some((item) => item.editable) ? 'Stop the turn; your queued messages go back into the message box' : 'Stop the turn'}
          aria-label="Stop"
          onclick={() => send({ type: 'cancel' })}
        >
          <span class="codicon codicon-debug-stop"></span><span class="wide-only">Stop</span>
        </button>
        {#if draft.trim() || hasFiles}
          <button type="button" class="pill pill-small" title={sendNowHint} disabled={!chat.live || !!uploading} onclick={() => void submit(true)}>
            {chat.steer ? 'Send now' : 'Interrupt & send'}
          </button>
        {/if}
      {/if}
      <button
        type="submit"
        aria-label={shellMode ? 'Run' : chat.busy ? 'Queue' : 'Send'}
        class="pill pill-small {shellMode ? 'pill-teal' : 'pill-primary'}"
        title={shellMode
          ? 'Run in the sandbox (Enter)'
          : chat.busy
            ? 'Enter: sent when the agent is done, one message per turn · Shift+Enter for a new line'
            : `Enter to send · Shift+Enter for a new line${config.length ? ' · Shift+Tab to change mode' : ''}`}
        disabled={!chat.live || !!uploading || (!draft.trim() && !(hasFiles && !shellMode))}
      >
        {#if shellMode}<span class="wide-only">Run</span> <span class="codicon codicon-play"></span>
        {:else if chat.busy}<span class="wide-only">Queue</span> <span class="codicon codicon-list-ordered"></span>
        {:else}<span class="wide-only">Send</span> <span class="codicon codicon-arrow-up"></span>{/if}
      </button>
    </div>
  </form>
  {/if}

  <UsageMeter
    {usage}
    {subagents}
    commands={agentCommands}
    {background}
    jobs={subagent ? [] : (chat.jobs ?? [])}
    watches={subagent ? [] : (chat.watches ?? [])}
    orchestrators={subagent ? [] : (chat.orchestrators ?? [])}
    orchestrator={orchestrator}
  />
</main>
