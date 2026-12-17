<script lang="ts">
  // The Focus view's sidebar: the chats of every sandbox, those that need the user first. Beside the
  // board, which shows those chats itself, it says which sandboxes the board shows instead.
  import AgentIcon from '../../chat/lib/AgentIcon.svelte';
  import ChatTitle from '../../chat/lib/ChatTitle.svelte';
  import { agentPresentation } from '../../protocol/messages.ts';
  import { app } from '../lib/app.svelte.ts';
  import NewChatDialog from '../NewChatDialog.svelte';
  import { agentOfKey } from '../../client/workerConnection.ts';
  import { chatty } from '../lib/focus.svelte.ts';
  import { same } from '../lib/focusList.ts';
  import { WAITING_FOR, workerTitle } from '../lib/format.ts';
  import StatusDot from '../lib/StatusDot.svelte';
  import { age, PHASE_DOT } from './phase.ts';

  let { onNavigate, board = false }: { onNavigate: () => void; board?: boolean } = $props();
  /** The sandboxes the board can show: those with chats. */
  const boardable = $derived(app.workers.filter(chatty));
  const onBoard = (workerId: string) => app.focus.groups.reduce((sum, group) => sum + group.chats.filter((chat) => chat.workerId === workerId).length, 0);

  // The ages count up while the list shows.
  let now = $state(Date.now());
  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 5000);
    return () => clearInterval(timer);
  });

  const ready = $derived(app.workers.filter((worker) => chatty(worker) && worker.status === 'ready'));
  let choosing = $state(false);
  let newChat: NewChatDialog | undefined = $state();

  /** A chat's agent, as its row shows it. */
  function chatAgent(workerId: string, key: string) {
    const id = agentOfKey(key);
    return agentPresentation(id, app.agent(workerId).agent(id));
  }

  /** A new chat: in the one sandbox ready, else in the one chosen from the menu. */
  function startChat(workerId?: string): void {
    choosing = false;
    const id = workerId ?? (ready.length === 1 ? ready[0].id : undefined);
    if (id) newChat?.open(id);
    else choosing = true;
  }

  // The chats the list leaves out, found by their title or sandbox.
  const OLDER_SHOWN = 50;
  let browsing = $state(false);
  let query = $state('');
  let search: HTMLInputElement | undefined = $state();
  const found = $derived.by(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return app.focus.older.filter((chat) => words.every((word) => `${chat.title} ${chat.sandbox}`.toLowerCase().includes(word)));
  });

  function toggleOlder(): void {
    browsing = !browsing;
    query = '';
    if (browsing) queueMicrotask(() => search?.focus());
  }

  const HINT: Record<string, string> = {
    waiting: 'Agents waiting for an answer, longest first',
    working: 'Agents working on a turn',
    done: 'Agents that finished while you were elsewhere',
    idle: 'Chats changed in the last hours, and the ones you pinned'
  };
</script>

<div class="flex min-h-0 flex-1 flex-col">
  <div class="relative px-2 pt-2 pb-1">
    <button
      class="pill pill-small pill-primary w-full justify-center"
      disabled={!ready.length}
      title={ready.length ? undefined : 'No sandbox is ready'}
      aria-haspopup={ready.length > 1 ? 'menu' : 'dialog'}
      aria-expanded={ready.length > 1 ? choosing : undefined}
      onclick={() => (choosing ? (choosing = false) : startChat())}
    >
      <span class="codicon codicon-add"></span>New chat
      {#if ready.length > 1}<span class="codicon codicon-chevron-down text-[12px]!"></span>{/if}
    </button>
    {#if choosing}
      <button class="fixed inset-0 z-40 cursor-default" aria-label="Close the menu" onclick={() => (choosing = false)}></button>
      <div role="menu" aria-label="Sandbox" class="card absolute inset-x-2 top-full z-50 flex flex-col p-1 text-[0.9em]">
        <div class="eyebrow px-2 pt-1 pb-0.5 text-muted">Start the chat in</div>
        {#each ready as worker (worker.id)}
          {@const [name, where] = workerTitle(worker)}
          {@const busy = (worker.activity?.working ?? 0) + (worker.activity?.waiting ?? 0)}
          <button role="menuitem" class="flex flex-col rounded-md px-2 py-1.5 text-left hover:bg-soft-line" onclick={() => startChat(worker.id)}>
            <span class="flex items-center gap-2">
              <StatusDot {worker} />
              <span class="min-w-0 flex-1 truncate font-semibold">{name}</span>
              {#if busy}<span class="shrink-0 text-[0.85em] text-muted">{busy} at work</span>{/if}
            </span>
            <span class="truncate pl-[1.1rem] text-[0.85em] text-muted">{where}</span>
          </button>
        {/each}
      </div>
    {/if}
  </div>

  <div class="min-h-0 flex-1 overflow-auto px-2 pb-2">
    {#if board}
      <div class="eyebrow px-2 pt-3 pb-1 text-muted" title="Leave a sandbox you are not working on off the board">Show on the board</div>
      <ul class="m-0 flex list-none flex-col gap-0.5 p-0">
        {#each boardable as worker (worker.id)}
          {@const [name, where] = workerTitle(worker)}
          {@const count = onBoard(worker.id)}
          <li>
            <label class="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[0.9em] hover:bg-card pointer-coarse:py-2.5" title={where}>
              <input type="checkbox" checked={!app.focus.hidden.includes(worker.id)} onchange={() => app.focus.toggleHidden(worker.id)} />
              <StatusDot {worker} />
              <span class="min-w-0 flex-1 truncate font-semibold">{name}</span>
              <span class="shrink-0 text-[0.85em] text-muted tabular-nums" title="{count} on the board">{count}</span>
            </label>
          </li>
        {:else}
          <li class="px-2 py-1.5 text-[0.9em] text-muted">No sandbox is running. Start one with + in the rail.</li>
        {/each}
      </ul>
    {:else}
      {#each app.focus.groups as group (group.id)}
        <div class="eyebrow flex items-center gap-1.5 px-2 pt-3 pb-1 text-muted" title={HINT[group.id]}>
          {group.label}<span class="font-normal">· {group.chats.length}</span>
        </div>
        <ul class="m-0 flex list-none flex-col gap-0.5 p-0">
          {#each group.chats as chat (chat.workerId + '/' + chat.key)}
            {@const selected = same(chat, app.focus.selected)}
            <li class="group relative">
              <button
                class="flex w-full min-w-0 flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left text-[0.9em] pointer-coarse:py-2.5 {selected
                  ? 'bg-card shadow-[0_0_0_1px_var(--cf-line)]'
                  : 'hover:bg-card'}"
                aria-current={selected ? 'page' : undefined}
                onclick={() => {
                  app.focus.select(chat);
                  onNavigate();
                }}
              >
                <span class="flex w-full min-w-0 items-center gap-2 pr-5">
                  <span class="size-2 shrink-0 rounded-full {PHASE_DOT[group.id === 'done' ? 'done' : chat.phase]}" class:animate-pulse={chat.phase === 'working'}></span>
                  <AgentIcon agent={chatAgent(chat.workerId, chat.key)} size="0.95em" title={chatAgent(chat.workerId, chat.key)?.name} />
                  <span class="flex min-w-0 flex-1" class:font-semibold={group.id === 'waiting' || group.id === 'done'}><ChatTitle title={chat.title} /></span>
                  {#if group.id !== 'idle'}
                    <span class="shrink-0 text-[0.8em] text-muted tabular-nums" title="For {age(now - chat.since)}">{age(now - chat.since)}</span>
                  {/if}
                </span>
                {#if chat.partner}
                  <!-- The chat it directs, which has no row of its own. -->
                  <span class="flex w-full min-w-0 items-center gap-2 pl-4 text-[0.85em] text-muted" title="The chat this orchestrator directs">
                    <span class="codicon codicon-arrow-small-right shrink-0 text-[12px]!"></span>
                    <span class="size-1.5 shrink-0 rounded-full {PHASE_DOT[chat.partner.phase]}" class:animate-pulse={chat.partner.phase === 'working'}></span>
                    <AgentIcon agent={chatAgent(chat.workerId, chat.partner.key)} size="0.9em" title={chatAgent(chat.workerId, chat.partner.key)?.name} />
                    <span class="min-w-0 flex-1 truncate">{chat.partner.title}</span>
                  </span>
                {/if}
                <span class="truncate pl-4 text-[0.85em] text-muted">
                  {chat.sandbox}{#if chat.waitingFor}{' · '}<span class="text-orange"
                      >{chat.partner?.waitingFor === chat.waitingFor && chat.partner.phase === 'waiting' ? 'executor: ' : ''}{WAITING_FOR[chat.waitingFor]}</span
                    >{/if}
                </span>
              </button>
              <button
                class="absolute top-1.5 right-1 grid size-6 place-items-center rounded-md text-muted hover:bg-sunken hover:text-ink focus-visible:opacity-100 pointer-coarse:opacity-100 {chat.pinned
                  ? ''
                  : 'opacity-0 group-hover:opacity-100'}"
                title={chat.pinned ? 'Unpin: it leaves the list once idle for a while' : 'Pin: keep it in the list while idle'}
                aria-label={chat.pinned ? `Unpin ${chat.title}` : `Pin ${chat.title}`}
                aria-pressed={chat.pinned}
                onclick={() => app.focus.togglePin(chat)}
              >
                <span class="codicon {chat.pinned ? 'codicon-pinned' : 'codicon-pin'} text-[13px]!"></span>
              </button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="m-0 px-2 py-3 text-[0.9em] text-muted">
          {ready.length ? 'No agent at work. Start a chat, and it shows here while it works or waits for you.' : 'No sandbox is ready. Start one with + in the rail.'}
        </p>
      {/each}
    {/if}

    {#if app.focus.older.length}
      <button
        class="eyebrow mt-2 flex w-full items-center gap-1.5 rounded-md px-2 pt-2 pb-1 text-left text-muted hover:text-ink"
        title="Chats idle for a while and not pinned, from every sandbox"
        aria-expanded={browsing}
        onclick={toggleOlder}
      >
        <span class="codicon {browsing ? 'codicon-chevron-down' : 'codicon-chevron-right'} text-[12px]!"></span>
        Older chats<span class="font-normal">· {app.focus.older.length}</span>
      </button>
      {#if browsing}
        <input
          class="field my-1 w-full text-[0.9em]"
          type="search"
          placeholder="Find by title or sandbox"
          aria-label="Find an older chat"
          bind:this={search}
          bind:value={query}
          onkeydown={(event) => {
            if (event.key === 'Escape') browsing = false;
          }}
        />
        <ul class="m-0 flex list-none flex-col gap-0.5 p-0">
          {#each found.slice(0, OLDER_SHOWN) as chat (chat.workerId + '/' + chat.key)}
            {@const last = Math.max(chat.updatedAt ?? 0, chat.since)}
            <li>
              <button
                class="flex w-full min-w-0 flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left text-[0.9em] hover:bg-card pointer-coarse:py-2.5"
                onclick={() => {
                  browsing = false;
                  // From beside the board, the chat opens in the chat mode.
                  if (board) app.focus.open(chat);
                  else app.focus.select(chat);
                  onNavigate();
                }}
              >
                <span class="flex w-full min-w-0 items-center gap-2">
                  <AgentIcon agent={chatAgent(chat.workerId, chat.key)} size="0.95em" title={chatAgent(chat.workerId, chat.key)?.name} />
                  <span class="flex min-w-0 flex-1"><ChatTitle title={chat.title} /></span>
                  <span class="shrink-0 text-[0.8em] text-muted tabular-nums" title="Changed {age(now - last)} ago">{age(now - last)}</span>
                </span>
                <span class="truncate text-[0.85em] text-muted">{chat.sandbox}</span>
              </button>
            </li>
          {:else}
            <li class="px-2 py-1.5 text-[0.9em] text-muted">No chat matches.</li>
          {/each}
          {#if found.length > OLDER_SHOWN}
            <li class="px-2 py-1 text-[0.85em] text-muted">{found.length - OLDER_SHOWN} more: narrow the search.</li>
          {/if}
        </ul>
      {/if}
    {/if}
  </div>
</div>

<NewChatDialog bind:this={newChat} onstarted={(workerId, key) => app.go({ view: 'focus', worker: workerId, session: key })} {onNavigate} />
