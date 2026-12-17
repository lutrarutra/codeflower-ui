<script lang="ts">
  // Focus: one chat from any sandbox, what its agent showed beside it, and the
  // way to the next agent that waits for the user. Alt+J goes there; Alt+↑/↓
  // steps through the list. It never changes the chat by itself while one shows.
  import { untrack } from 'svelte';
  import App from '../../chat/App.svelte';
  import Skeleton from '../../chat/lib/Skeleton.svelte';
  import { agentOfKey } from '../../client/workerConnection.ts';
  import { app } from '../lib/app.svelte.ts';
  import { foldSteps, setFoldSteps } from '../lib/foldSteps.svelte.ts';
  import { favoriteModels, setFavoriteModel } from '../lib/favoriteModels.svelte.ts';
  import { WAITING_FOR, workerTitle } from '../lib/format.ts';
  import FocusBoard from './FocusBoard.svelte';
  import ShowPane from './ShowPane.svelte';

  const board = $derived(app.focus.mode === 'board');
  // The board shows no chat of its own: the chat mode's chat waits until it shows again.
  const selected = $derived(board ? null : app.focus.selected);
  const worker = $derived(selected ? app.worker(selected.workerId) : undefined);
  const agent = $derived(selected ? app.agent(selected.workerId) : undefined);
  const chat = $derived(selected && agent ? agent.chats[selected.key] : undefined);
  // The chat's agent, which may not be signed in.
  const chatAgent = $derived(selected && agent ? agent.agent(agentOfKey(selected.key)) : undefined);
  const elsewhere = $derived(!!worker && app.elsewhere(worker));
  const next = $derived(app.focus.next);
  // The way on shows once this chat no longer waits for the user.
  const offerNext = $derived(!!next && chat?.status !== 'waiting');

  // Nothing chosen yet: the chat that needs the user most, else the first.
  $effect(() => {
    if (board || selected || !app.focus.groups.length) return;
    untrack(() => {
      const first = app.focus.next ?? app.focus.groups[0]!.chats[0];
      if (first) app.focus.select(first);
    });
  });

  // The chat connects once its sandbox is ready, unless another window has it.
  $effect(() => {
    if (!selected || !worker || !agent || agent.chats[selected.key]) return;
    if (worker.status === 'ready' && !elsewhere) {
      const key = selected.key;
      untrack(() => void agent.open(key));
    }
  });

  // The split between the chat and the pane, and whether the pane shows; they stay so.
  const SPLIT = 'codeflower.focusSplit';
  const PANE = 'codeflower.focusPane';
  let split = $state(stored(SPLIT, 0.5));
  let pane = $state(stored(PANE, 1) === 1);
  let width = $state(0);
  let main: HTMLElement | undefined = $state();
  let resizing = $state(false);
  const narrow = $derived(width > 0 && width < 720);
  /** Narrow: the chat or the pane, one at a time; on a phone, the toggle in the page's top bar picks. */
  const front = $derived(app.focus.front);
  $effect(() => {
    app.focus.narrow = narrow;
    return () => (app.focus.narrow = false);
  });

  // An orchestrator and the chat it directs show side by side: the pane shows the other one,
  // unless the user picks what the agent showed instead. The other chat opens with this one.
  const partnerKey = $derived(selected ? app.focus.partnerOf(selected) : undefined);
  const partnerChat = $derived(partnerKey && agent ? agent.chats[partnerKey] : undefined);
  // The chat shown is the orchestrator: the other one is its executor.
  const partnerIsExecutor = $derived(!!partnerKey && agent?.sessions.find((session) => session.key === selected?.key)?.role === 'orchestrator');
  let paneView = $state<'partner' | 'shown'>('partner');
  $effect(() => {
    if (!partnerKey || !worker || !agent || agent.chats[partnerKey] || worker.status !== 'ready' || elsewhere) return;
    const key = partnerKey;
    untrack(() => void agent.open(key));
  });
  // The executor waits for the user (a permission): its chat comes to the pane, where it is answered.
  $effect(() => {
    if (partnerChat?.status === 'waiting') untrack(() => (paneView = 'partner'));
  });

  // The chat's browser takes the pane while the agent waits for the user in it, or the user has it.
  const browser = $derived(selected && agent ? agent.browsers[selected.key] : undefined);
  const paneBrowser = $derived(Boolean(browser?.running && (browser.handoff || browser.yours)));
  const showPartner = $derived(!!partnerKey && paneView === 'partner' && !paneBrowser);
  const partnerLabel = $derived(partnerIsExecutor ? 'Executor' : 'Orchestrator');
  $effect(() => {
    if (!browser?.handoff || browser.yours) return;
    untrack(() => {
      pane = true;
      if (narrow) app.focus.front = 'pane';
    });
  });

  function stored(key: string, fallback: number): number {
    try {
      const value = Number(localStorage.getItem(key) ?? NaN);
      return Number.isFinite(value) ? value : fallback;
    } catch {
      return fallback;
    }
  }

  function keep(key: string, value: number): void {
    try {
      localStorage.setItem(key, String(value));
    } catch {
      // Not kept, e.g. in a private window.
    }
  }

  function togglePane(): void {
    pane = !pane;
    keep(PANE, pane ? 1 : 0);
  }

  function setSplit(next: number): void {
    split = Math.min(Math.max(next, 0.25), 0.75);
  }

  function startResize(event: PointerEvent): void {
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    resizing = true;
  }

  function moveResize(event: PointerEvent): void {
    if (!resizing || !main) return;
    const box = main.getBoundingClientRect();
    setSplit((event.clientX - box.left) / box.width);
  }

  function endResize(): void {
    if (!resizing) return;
    resizing = false;
    keep(SPLIT, split);
  }

  function keydown(event: KeyboardEvent): void {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    // By the key's place: Alt+J types a letter on a Mac.
    if (event.code === 'KeyJ') app.focus.goNext();
    else if (event.key === 'ArrowDown' && !board) app.focus.move(1);
    else if (event.key === 'ArrowUp' && !board) app.focus.move(-1);
    else return;
    event.preventDefault();
  }
</script>

<svelte:window onkeydown={keydown} />

<div class="flex h-full flex-col" bind:clientWidth={width}>
  <div class="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b-[1.5px] border-soft-line px-3 py-1.5 text-[0.9em]">
    <div class="flex rounded-full border-[1.5px] border-soft-line bg-card p-0.5" role="tablist" aria-label="Focus shows">
      {#each [{ id: 'board', label: 'Board', icon: 'project', title: 'Every chat on a board, by what it needs' }, { id: 'chat', label: 'Chat', icon: 'comment-discussion', title: 'One chat, with the list beside it' }] as const as mode (mode.id)}
        <button
          role="tab"
          aria-selected={app.focus.mode === mode.id}
          title={mode.title}
          class="flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold pointer-coarse:py-1.5 {app.focus.mode === mode.id ? 'bg-indigo text-on-accent' : 'text-muted hover:text-ink'}"
          onclick={() => app.focus.setMode(mode.id)}
        >
          <span class="codicon codicon-{mode.icon} text-[13px]!"></span>{mode.label}
        </button>
      {/each}
    </div>
    {#if board}
      <div class="flex items-center gap-1.5" role="group" aria-label="Columns">
        <span class="text-muted">By</span>
        {#each [{ id: 'status', label: 'Status' }, { id: 'sandbox', label: 'Sandbox' }] as const as by (by.id)}
          <button class="chip" aria-pressed={app.focus.grouping === by.id} onclick={() => app.focus.setGrouping(by.id)}>{by.label}</button>
        {/each}
      </div>
    {/if}
    {#if next}
      <span class="ml-auto hidden text-muted min-[700px]:inline" title="Go to the chat that needs you next">
        <kbd class="rounded border-[1.5px] border-soft-line px-1 font-sans text-[0.85em]">Alt+J</kbd> the next that needs you
      </span>
    {/if}
  </div>
  {#if board}
    <div class="min-h-0 flex-1"><FocusBoard /></div>
  {:else if !selected}
    <div class="grid h-full place-items-center p-8 text-center text-muted">
      <div class="max-w-sm">
        <span class="codicon codicon-pulse text-[32px]!"></span>
        <h1 class="font-display text-xl font-medium text-ink">Focus</h1>
        <p>
          Every agent at work, in one list: those waiting for you on top, longest first. Start chats in your sandboxes and keep them moving from
          here.
        </p>
      </div>
    </div>
  {:else}
    {#if !worker}
      <p class="m-0 border-b-[1.5px] border-soft-line px-4 py-2.5 text-muted">This chat's sandbox is gone from the list.</p>
    {:else if agent?.state === 'taken-over' || elsewhere}
      <section class="flex flex-wrap items-center gap-3 border-b-[1.5px] border-orange bg-yellow-soft px-4 py-2.5" role="status">
        <span class="min-w-0 flex-1">
          {agent?.state === 'taken-over'
            ? 'Another window took this sandbox over: VS Code, or another tab. It keeps working there.'
            : 'This sandbox is open in another window, e.g. VS Code. Opening the chat here moves the sandbox to this page; the other window can take it back.'}
        </span>
        <button class="pill pill-small pill-primary" onclick={() => void app.openHere(worker)}>Open here</button>
      </section>
    {:else if agent?.connected && chatAgent?.signedIn === false}
      <section class="flex flex-wrap items-center gap-3 border-b-[1.5px] border-orange bg-yellow-soft px-4 py-2.5" role="status">
        <span class="min-w-0 flex-1">{chatAgent.name} is not signed in for this project, so it cannot answer yet.</span>
        <button class="pill pill-small pill-primary" onclick={() => void app.signIn.start(agent, chatAgent.id)}>Sign in</button>
      </section>
    {:else if agent?.state === 'connecting'}
      <p class="m-0 px-4 py-2.5 text-muted"><span class="spinner"></span> Connecting to {workerTitle(worker)[0]}…</p>
    {:else if agent?.state === 'disconnected' && agent.error}
      <p class="m-0 border-b-[1.5px] border-soft-line px-4 py-2.5 text-red">Could not reach the sandbox: {agent.error}. Trying again…</p>
    {/if}

    {#if narrow}
      <!-- On a phone, the page's top bar holds the toggle (FocusToggle). -->
      <div class="flex gap-1 border-b-[1.5px] border-soft-line px-2 py-1.5 max-[799px]:hidden" role="tablist" aria-label="Show">
        <button role="tab" class="chip" aria-selected={front === 'chat'} aria-expanded={front === 'chat'} onclick={() => (app.focus.front = 'chat')}>
          <span class="codicon codicon-comment-discussion"></span>Chat
        </button>
        <button role="tab" class="chip" aria-selected={front === 'pane'} aria-expanded={front === 'pane'} onclick={() => (app.focus.front = 'pane')}>
          {#if paneBrowser}
            <span class="codicon codicon-globe"></span>Browser
          {:else if showPartner}
            <span class="codicon codicon-compass"></span>{partnerLabel}
          {:else}
            <span class="codicon codicon-preview"></span>Shown{#if chat?.shown.length}<span class="text-muted">{chat.shown.length}</span>{/if}
          {/if}
        </button>
      </div>
    {/if}

    <div class="relative flex min-h-0 flex-1" bind:this={main} class:select-none={resizing}>
      {#if !narrow || front === 'chat'}
        <div class="min-w-0 {narrow || !pane ? 'flex-1' : ''}" style={!narrow && pane ? `width: ${split * 100}%` : undefined}>
          {#if chat}
            {#key chat}<App
          host={chat.host}
          fold={foldSteps.focus}
          onFold={(fold) => setFoldSteps('focus', fold)}
          favoriteModels={favoriteModels[chat.state.agent?.id ?? ''] ?? []}
          onFavoriteModel={(value, pinned) => setFavoriteModel(chat.state.agent?.id, value, pinned)}
        />{/key}
          {:else}
            <div class="mx-auto w-full max-w-3xl p-4"><Skeleton lines={['40%', '90%', '75%']} /></div>
          {/if}
        </div>
      {/if}
      {#if !narrow && pane}
        <!-- A focusable separator is a widget: it moves with the arrow keys too. -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the chat and the pane"
          aria-valuenow={Math.round(split * 100)}
          tabindex="0"
          title="Drag to resize; double-click to share evenly"
          class="group relative z-10 -mx-[2px] w-[5px] shrink-0 cursor-col-resize"
          onpointerdown={startResize}
          onpointermove={moveResize}
          onpointerup={endResize}
          onpointercancel={endResize}
          ondblclick={() => (setSplit(0.5), keep(SPLIT, split))}
          onkeydown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            setSplit(split + (event.key === 'ArrowLeft' ? -0.05 : 0.05));
            keep(SPLIT, split);
          }}
        >
          <span class="absolute inset-y-0 left-[2px] w-[1.5px] bg-soft-line transition-colors group-hover:bg-indigo group-focus-visible:bg-indigo {resizing ? 'bg-indigo' : ''}"></span>
        </div>
      {/if}
      {#if narrow ? front === 'pane' : pane}
        <div class="flex min-w-0 flex-1 flex-col">
          {#if partnerKey && !paneBrowser}
            <!-- A pair: the other chat, or what this one's agent showed. -->
            <div class="flex shrink-0 items-center gap-1 border-b-[1.5px] border-soft-line px-2 py-1" role="tablist" aria-label="Beside the chat">
              <button role="tab" class="chip" aria-selected={paneView === 'partner'} onclick={() => (paneView = 'partner')}>
                <span class="codicon codicon-compass"></span>{partnerLabel}
              </button>
              <button role="tab" class="chip" aria-selected={paneView === 'shown'} onclick={() => (paneView = 'shown')}>
                <span class="codicon codicon-preview"></span>Shown{#if chat?.shown.length}<span class="text-muted">{chat.shown.length}</span>{/if}
              </button>
              <span class="flex-1"></span>
              <button
                class="grid size-6 place-items-center rounded-md text-muted hover:bg-sunken hover:text-ink"
                title="Show only this chat in Focus, the other one beside it"
                aria-label="Bring the {partnerLabel.toLowerCase()} to the front"
                onclick={() => app.focus.select({ workerId: selected.workerId, key: partnerKey })}
              >
                <span class="codicon codicon-arrow-swap text-[13px]!"></span>
              </button>
              {#if !narrow}
                <button class="grid size-6 place-items-center rounded-md text-muted hover:bg-sunken hover:text-ink" title="Hide the pane" aria-label="Hide the pane" onclick={togglePane}>
                  <span class="codicon codicon-layout-sidebar-right-off text-[13px]!"></span>
                </button>
              {/if}
            </div>
          {/if}
          <div class="min-h-0 flex-1">
          {#key selected.workerId + '/' + selected.key + '/' + (showPartner ? 'partner' : 'shown')}
            {#if showPartner}
              {#if partnerChat}
                <App
                  host={partnerChat.host}
                  fold={foldSteps.focus}
                  onFold={(fold) => setFoldSteps('focus', fold)}
                  favoriteModels={favoriteModels[partnerChat.state.agent?.id ?? ''] ?? []}
                  onFavoriteModel={(value, pinned) => setFavoriteModel(partnerChat.state.agent?.id, value, pinned)}
                />
              {:else}
                <div class="p-4"><Skeleton lines={['40%', '90%', '75%']} /></div>
              {/if}
            {:else if paneBrowser}
              {#await import('../BrowserTab.svelte') then { default: BrowserTab }}
                <BrowserTab workerId={selected.workerId} chatKey={selected.key} visible />
              {/await}
            {:else}
              <ShowPane workerId={selected.workerId} chatKey={selected.key} onCollapse={narrow || partnerKey ? undefined : togglePane} />
            {/if}
          {/key}
          </div>
        </div>
      {/if}
      {#if !narrow && !pane}
        <button
          class="chip absolute top-2 right-3 z-10"
          title={partnerKey ? `Show the ${partnerLabel.toLowerCase()} beside this chat` : 'Show what the agent showed you'}
          onclick={togglePane}
        >
          <span class="codicon codicon-layout-sidebar-right"></span>{#if partnerKey}{partnerLabel}{:else}Shown{#if chat?.shown.length}<span class="text-muted">{chat.shown.length}</span>{/if}{/if}
        </button>
      {/if}
    </div>

    {#if offerNext && next}
      <div class="flex items-center gap-2 border-t-[1.5px] border-soft-line bg-sunken px-3 py-1.5 text-[0.9em]" role="status">
        <span class="size-2 shrink-0 rounded-full {next.phase === 'waiting' ? 'bg-orange' : 'bg-indigo'}"></span>
        <span class="min-w-0 flex-1 truncate">
          <span class="text-muted">Next:</span>
          <span class="font-semibold">{next.title}</span>
          <span class="text-muted">
            · {next.sandbox} · {next.phase === 'waiting' ? `waits for ${next.waitingFor ? WAITING_FOR[next.waitingFor] : 'you'}` : 'finished'}
          </span>
        </span>
        <button class="pill pill-small pill-primary shrink-0" title="Go to it (Alt+J)" onclick={() => app.focus.goNext()}>
          Go<span class="hidden text-[0.85em] opacity-80 min-[600px]:inline">Alt+J</span>
        </button>
      </div>
    {/if}
  {/if}
</div>
