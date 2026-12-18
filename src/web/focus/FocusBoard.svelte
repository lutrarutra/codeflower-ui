<script lang="ts">
  // Focus as a board: every chat of every sandbox in columns, by what it needs (or by sandbox).
  // A chat that waits is answered on its card (a permission, a choice, a plan) when the page has it
  // open, which the board does for the waiting chats of the sandboxes it is connected to. A click
  // opens the chat in Focus's chat mode; the eye shows it in a drawer without leaving the board.
  import { untrack } from 'svelte';
  import App from '../../chat/App.svelte';
  import AgentIcon from '../../chat/lib/AgentIcon.svelte';
  import ChatTitle from '../../chat/lib/ChatTitle.svelte';
  import Markdown from '../../chat/lib/Markdown.svelte';
  import Skeleton from '../../chat/lib/Skeleton.svelte';
  import { agentOfKey } from '../../client/workerConnection.ts';
  import { agentPresentation, formFields, type FormField, type PendingPermission } from '../../protocol/messages.ts';
  import { subagentActive } from '../../protocol/subagents.ts';
  import { app } from '../lib/app.svelte.ts';
  import type { ChatSession } from '../lib/chatSession.svelte.ts';
  import { favoriteModels, setFavoriteModel } from '../lib/favoriteModels.svelte.ts';
  import { boardColumns, type BoardCard } from '../lib/focusList.ts';
  import { foldSteps, setFoldSteps } from '../lib/foldSteps.svelte.ts';
  import { WAITING_FOR } from '../lib/format.ts';
  import { age, PHASE_DOT } from './phase.ts';

  // The ages count up while the board shows.
  let now = $state(Date.now());
  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 5000);
    return () => clearInterval(timer);
  });

  const columns = $derived(boardColumns(app.focus.boardGroups, app.focus.grouping));
  const COLUMN_DOT: Record<string, string> = { waiting: 'bg-orange', working: 'bg-cyan', done: 'bg-indigo', idle: 'bg-green' };
  const HINT: Record<string, string> = {
    waiting: 'longest waiting first',
    working: 'live',
    done: 'finished while you were away',
    idle: 'the last hours, and pinned'
  };

  // The waiting chats open on the page, so their cards can be answered; a sandbox with one connects.
  $effect(() => {
    const waiting = columns.flatMap((column) => column.cards).filter((card) => card.group === 'waiting');
    untrack(() => {
      for (const { chat } of waiting) {
        if (chat.unreachable) continue;
        const worker = app.worker(chat.workerId);
        if (!worker || worker.status !== 'ready' || app.elsewhere(worker)) continue;
        const agent = app.agent(chat.workerId);
        const openAll = () => {
          for (const key of [chat.key, chat.partner?.phase === 'waiting' ? chat.partner.key : undefined]) {
            if (key && !agent.chats[key]) void agent.open(key).catch(() => undefined);
          }
        };
        if (agent.state === 'connected') openAll();
        else if (agent.state !== 'connecting' && agent.state !== 'taken-over') void agent.connect().then(openAll, () => undefined);
      }
    });
  });

  /** A chat's agent, as its card shows it. */
  function chatAgent(workerId: string, key: string) {
    const id = agentOfKey(key);
    return agentPresentation(id, app.agent(workerId).agent(id));
  }

  /** The open chat behind a card, if the page has it: the one that asks, for an orchestrator's row. */
  function session(card: BoardCard): ChatSession | undefined {
    const chats = app.agent(card.chat.workerId).chats;
    const own = chats[card.chat.key];
    const partner = card.chat.partner ? chats[card.chat.partner.key] : undefined;
    if (!own?.permission && !own?.question && (partner?.permission || partner?.question)) return partner;
    return own;
  }

  /** A permission's command or what it asks, in a line. */
  function asked(request: PendingPermission): { text: string; code: boolean; plan: boolean } {
    if (request.toolCall?.kind === 'switch_mode') return { text: 'The agent wants to go ahead with its plan', code: false, plan: true };
    const input = request.toolCall?.rawInput as { command?: unknown } | undefined;
    const command =
      typeof input?.command === 'string'
        ? input.command
        : Array.isArray(input?.command) && input.command.every((part) => typeof part === 'string')
          ? input.command.join(' ')
          : undefined;
    if (command) return { text: command, code: true, plan: false };
    return { text: request.toolCall?.title || 'The agent asks to go on', code: false, plan: false };
  }

  const OPTION_STYLE: Record<string, string> = { allow_once: 'pill-primary', allow_always: 'pill-teal' };

  /** A question that one click answers: a single field with choices, or yes and no. */
  function oneClick(fields: FormField[]): FormField | undefined {
    const [field] = fields;
    if (fields.length !== 1 || !field) return undefined;
    return field.kind === 'single' || field.kind === 'boolean' ? field : undefined;
  }

  function answerPermission(chat: ChatSession, optionId: string): void {
    if (!chat.permission) return;
    chat.host.send({ type: 'permissionResponse', requestId: chat.permission.requestId, optionId });
  }

  function answerQuestion(chat: ChatSession, field: FormField, value: string | boolean): void {
    if (!chat.question) return;
    chat.host.send({ type: 'questionResponse', requestId: chat.question.requestId, action: 'accept', content: { [field.key]: value } });
  }

  const basename = (path: string) => path.split('/').pop() ?? path;

  // The drawer: the chat beside the board, opened on the page if it is not yet.
  const peek = $derived(app.focus.peek);
  const peekAgent = $derived(peek ? app.agent(peek.workerId) : undefined);
  const peekChat = $derived(peek && peekAgent ? peekAgent.chats[peek.key] : undefined);
  const peekRow = $derived(peek ? columns.flatMap((column) => column.cards).find((card) => card.chat.workerId === peek.workerId && card.chat.key === peek.key) : undefined);
  $effect(() => {
    if (!peek || !peekAgent || peekAgent.chats[peek.key]) return;
    const worker = app.worker(peek.workerId);
    if (!worker || worker.status !== 'ready' || app.elsewhere(worker)) return;
    const key = peek.key;
    untrack(() => void peekAgent.open(key).catch(() => undefined));
  });

  function keydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && app.focus.peek) {
      event.preventDefault();
      app.focus.peek = null;
    }
  }
</script>

<svelte:window onkeydown={keydown} />

<div class="relative h-full overflow-auto">
  {#if !columns.some((column) => column.cards.length)}
    <div class="grid h-full place-items-center p-8 text-center text-muted">
      <div class="max-w-sm">
        <span class="codicon codicon-pulse text-[32px]!"></span>
        <h1 class="font-display text-xl font-medium text-ink">Nothing on the board</h1>
        {#if app.focus.hidden.length && app.focus.groups.length}
          <p>The chats at work are in sandboxes the board leaves out: show them again in the sidebar.</p>
        {:else}
          <p>Start chats in your sandboxes: they show here while they work, wait for you or finished while you were away.</p>
        {/if}
      </div>
    </div>
  {:else}
    <div class="grid items-start gap-3 p-3 [grid-template-columns:repeat(auto-fit,minmax(16rem,1fr))] min-[800px]:p-4">
      {#each columns as column (column.id)}
          {@const hint = column.group ? HINT[column.group] : column.needs ? `${column.needs} need${column.needs === 1 ? 's' : ''} you` : ''}
        <section
          aria-label={column.label}
          class="flex min-w-0 flex-col gap-2 rounded-2xl p-2 {column.group === 'waiting' && column.cards.length ? 'bg-yellow-soft' : 'bg-sunken'}"
        >
          <!-- The hint has a line of its own: beside the name, a column's width cut it short. -->
          <header class="flex flex-col px-1.5 pt-1 pb-0.5">
            <div class="flex min-w-0 items-center gap-2">
              {#if column.group}<span class="size-2.5 shrink-0 rounded-full {COLUMN_DOT[column.group]}"></span>{/if}
              <h2 class="m-0 min-w-0 truncate text-[0.95em] font-bold" title={column.label}>{column.label}</h2>
              <span class="shrink-0 text-muted">{column.cards.length}</span>
            </div>
            {#if hint}
              <p class="m-0 truncate text-[0.8em] text-muted {column.group ? 'pl-[1.125rem]' : ''}" title={hint}>{hint}</p>
            {/if}
          </header>
          {#each column.cards as card (card.chat.workerId + '/' + card.chat.key)}
            {@const chat = card.chat}
            {@const open = session(card)}
            {@const agent = chatAgent(chat.workerId, chat.key)}
            {@const waiting = card.group === 'waiting'}
            <article
              class="card group relative flex flex-col gap-2 p-3 {app.focus.peek?.workerId === chat.workerId && app.focus.peek.key === chat.key
                ? 'shadow-[0_0_0_2px_var(--cf-indigo)]!'
                : ''}"
            >
              <button class="flex min-w-0 flex-col gap-1 text-left" title="Open the chat" onclick={() => app.focus.open(chat)}>
                <span class="flex w-full min-w-0 items-start gap-2 pr-6">
                  <span class="mt-0.5 shrink-0"><AgentIcon {agent} size="1.05em" title={agent?.name} /></span>
                  <span class="flex min-w-0 flex-1 leading-snug" class:font-semibold={waiting || card.group === 'done'}><ChatTitle title={chat.title} /></span>
                  {#if card.group !== 'idle'}
                    <span class="mt-0.5 shrink-0 text-[0.8em] text-muted tabular-nums" title="For {age(now - chat.since)}">{age(now - chat.since)}</span>
                  {/if}
                </span>
                <span class="flex min-w-0 items-center gap-1.5 pl-6 text-[0.82em] text-muted">
                  <span class="size-2 shrink-0 rounded-full {PHASE_DOT[card.group === 'done' ? 'done' : chat.phase]}" class:animate-pulse={chat.phase === 'working'}></span>
                  <span class="truncate">
                    {chat.sandbox}{#if chat.partner}{' · '}directs {chat.partner.title}{/if}{#if chat.waitingFor}{' · '}<span class="text-orange"
                        >wants {WAITING_FOR[chat.waitingFor]}</span
                      >{/if}{#if chat.unreachable}{' · '}its computer does not answer{/if}
                  </span>
                </span>
              </button>
              <button
                class="absolute top-2 right-2 grid size-7 place-items-center rounded-md text-muted hover:bg-sunken hover:text-ink focus-visible:opacity-100 pointer-coarse:opacity-100 {app.focus.peek?.key ===
                chat.key
                  ? ''
                  : 'opacity-0 group-hover:opacity-100'}"
                title="Peek: the chat beside the board"
                aria-label="Peek at {chat.title}"
                onclick={() => (app.focus.peek = { workerId: chat.workerId, key: chat.key })}
              >
                <span class="codicon codicon-eye text-[14px]!"></span>
              </button>

              {#if waiting}
                {#if open?.permission}
                  {@const request = open.permission}
                  {@const what = asked(request)}
                  <div class="flex flex-col gap-2 rounded-xl bg-yellow-soft p-2.5">
                    {#if request.subagent}<span class="text-[0.8em] text-muted"><span class="codicon codicon-organization text-[12px]!"></span> {request.subagent.title ?? 'A subagent'} asks</span>{/if}
                    {#if what.code}
                      <code class="block max-h-24 overflow-auto rounded-md bg-card px-2 py-1.5 font-mono text-[0.82em] break-words whitespace-pre-wrap">{what.text}</code>
                    {:else}
                      <span class="text-[0.9em]">{what.text}</span>
                    {/if}
                    {#if request.upload}
                      <button class="pill pill-small pill-primary self-start" onclick={() => app.focus.open(chat)}>Upload the files</button>
                    {:else}
                      <span class="flex flex-wrap gap-1.5">
                        {#each request.options as option (option.optionId)}
                          <button class="pill pill-small {OPTION_STYLE[option.kind] ?? ''}" onclick={() => answerPermission(open, option.optionId)}>{option.name}</button>
                        {/each}
                        {#if what.plan}<button class="pill pill-small" onclick={() => app.focus.open(chat)}>Read the plan</button>{/if}
                      </span>
                    {/if}
                  </div>
                {:else if open?.question}
                  {@const question = open.question}
                  {@const field = oneClick(formFields(question.requestedSchema))}
                  <div class="flex flex-col gap-2 rounded-xl bg-yellow-soft p-2.5">
                    <div class="max-h-40 overflow-y-auto text-[0.9em] leading-snug"><Markdown text={question.message} /></div>
                    {#if field?.kind === 'single'}
                      <span class="flex flex-col gap-1">
                        {#each field.choices as choice (choice.value)}
                          <button
                            class="rounded-lg border-[1.5px] border-soft-line bg-card px-2.5 py-1.5 text-left text-[0.9em] hover:border-indigo"
                            title={choice.description ?? undefined}
                            onclick={() => answerQuestion(open, field, choice.value)}>{choice.title}</button
                          >
                        {/each}
                      </span>
                      <button class="link self-start text-[0.85em]" onclick={() => app.focus.open(chat)}>Answer in the chat</button>
                    {:else if field?.kind === 'boolean'}
                      <span class="flex gap-1.5">
                        <button class="pill pill-small pill-primary" onclick={() => answerQuestion(open, field, true)}>Yes</button>
                        <button class="pill pill-small" onclick={() => answerQuestion(open, field, false)}>No</button>
                      </span>
                    {:else}
                      <button class="pill pill-small pill-primary self-start" onclick={() => app.focus.open(chat)}>Answer in the chat</button>
                    {/if}
                  </div>
                {:else if chat.waitingFor === 'browser'}
                  <div class="flex items-center gap-2 rounded-xl bg-yellow-soft p-2.5">
                    <span class="codicon codicon-globe text-orange"></span>
                    <span class="min-w-0 flex-1 text-[0.9em]">The agent handed you its browser.</span>
                    <button class="pill pill-small pill-primary" onclick={() => app.focus.open(chat)}>Take over</button>
                  </div>
                {:else if !chat.unreachable && app.worker(chat.workerId)?.status === 'ready' && !app.elsewhere(app.worker(chat.workerId)!)}
                  <div class="rounded-xl bg-yellow-soft p-2.5" role="status" aria-label="Loading what it asks"><Skeleton lines={['70%', '45%']} height="0.7rem" /></div>
                {:else}
                  <button class="pill pill-small pill-primary self-start" onclick={() => app.focus.open(chat)}>Open to answer</button>
                {/if}
              {:else if card.group === 'working'}
                {@const running = open ? open.subagents.filter(subagentActive).length : 0}
                {@const background = open?.state.background?.length ?? 0}
                <span class="line-clamp-2 pl-6 text-[0.9em] text-muted italic">{open?.glance.activity ?? 'Working…'}</span>
                {#if running || background}
                  <span class="flex flex-wrap gap-1.5 pl-6">
                    {#if running}<span class="tag bg-soft-line text-muted">{running} subagent{running === 1 ? '' : 's'}</span>{/if}
                    {#if background}<span class="tag bg-soft-line text-muted">{background} in the background</span>{/if}
                  </span>
                {/if}
              {:else if card.group === 'done'}
                {#if open?.glance.message}<p class="m-0 line-clamp-3 pl-6 text-[0.9em] leading-snug">{open.glance.message}</p>{/if}
                {#if open?.shown.length}
                  <span class="flex flex-wrap gap-1.5 pl-6">
                    {#each open.shown.slice(-3).reverse() as path (path)}
                      <span class="tag max-w-full truncate bg-soft-line text-muted" title={path}><span class="codicon codicon-file text-[11px]!"></span> {basename(path)}</span>
                    {/each}
                  </span>
                {/if}
                <span class="flex gap-1.5 pl-6">
                  <button class="pill pill-small" onclick={() => app.focus.open(chat)}>Read the answer</button>
                  <button class="link text-[0.85em]" onclick={() => app.focus.markSeen(chat)}>Mark seen</button>
                </span>
              {:else if open?.glance.message}
                <p class="m-0 line-clamp-2 pl-6 text-[0.85em] leading-snug text-muted">{open.glance.message}</p>
              {/if}
            </article>
          {:else}
            <p class="m-0 px-2 py-4 text-center text-[0.9em] text-muted">Nothing here.</p>
          {/each}
        </section>
      {/each}
    </div>
  {/if}

  {#if peek}
    <button class="fixed inset-0 z-30 cursor-default bg-black/20" aria-label="Close the peek" onclick={() => (app.focus.peek = null)}></button>
    <aside
      aria-label="Peek at the chat"
      class="fixed inset-y-0 right-0 z-40 flex w-[min(40rem,100%)] flex-col border-l-[1.5px] border-line bg-paper shadow-[-8px_0_32px_rgb(0_0_0/0.15)]"
    >
      <header class="flex items-center gap-2 border-b-[1.5px] border-soft-line px-3 py-2">
        <span class="min-w-0 flex-1 truncate font-semibold">{peekRow?.chat.title ?? peekChat?.state.title ?? 'Chat'}</span>
        {#if peekRow}<span class="shrink-0 truncate text-[0.85em] text-muted">{peekRow.chat.sandbox}</span>{/if}
        <button class="pill pill-small" title="Open it in Focus's chat mode" onclick={() => peek && app.focus.open(peek)}>Open</button>
        <button class="grid size-8 place-items-center rounded-lg text-muted hover:bg-sunken hover:text-ink" title="Close (Esc)" aria-label="Close" onclick={() => (app.focus.peek = null)}>
          <span class="codicon codicon-close"></span>
        </button>
      </header>
      <div class="min-h-0 flex-1">
        {#if peekChat}
          {#key peekChat}<App
              host={peekChat.host}
              fold={foldSteps.focus}
              onFold={(fold) => setFoldSteps('focus', fold)}
              favoriteModels={favoriteModels[peekChat.state.agent?.id ?? ''] ?? []}
              onFavoriteModel={(value, pinned) => setFavoriteModel(peekChat.state.agent?.id, value, pinned)}
            />{/key}
        {:else}
          <div class="p-4"><Skeleton lines={['40%', '90%', '75%']} /></div>
        {/if}
      </div>
    </aside>
  {/if}
</div>
