<script lang="ts">
  import AgentLinkDialog from './AgentLinkDialog.svelte';
  import ChatView from './ChatView.svelte';
  import FocusToggle from './focus/FocusToggle.svelte';
  import FocusView from './focus/FocusView.svelte';
  import KeyNeeded from './KeyNeeded.svelte';
  import QuitDialog from './QuitDialog.svelte';
  import QuittingBanner from './QuittingBanner.svelte';
  import Toasts from './Toasts.svelte';
  import ServerView from './server/ServerView.svelte';
  import NewSandboxDialog from './NewSandboxDialog.svelte';
  import PluginsDialog from './PluginsDialog.svelte';
  import Rail from './Rail.svelte';
  import SearchPalette from './SearchPalette.svelte';
  import SignInDialog from './SignInDialog.svelte';
  import Sidebar from './Sidebar.svelte';
  import { app } from './lib/app.svelte.ts';
  import { workerTitle } from './lib/format.ts';

  // Narrow windows show the sidebar as a drawer.
  let drawer = $state(false);
  let width = $state(0);
  const wide = $derived(width >= 800);

  // Wide windows can fold the sidebar away, leaving the rail (Ctrl/⌘+B, as in VS Code); it stays so.
  const COLLAPSED = 'codeflower.sidebarCollapsed';
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  const shortcut = mac ? '⌘B' : 'Ctrl+B';
  // The search: ⌘K on a Mac (Ctrl+K deletes to the line's end there), else Ctrl+K.
  const searchShortcut = mac ? '⌘K' : 'Ctrl+K';
  let search: SearchPalette | undefined = $state();
  let collapsed = $state(stored());
  const folded = $derived(collapsed && wide);
  // The narrow top bar names the sandbox of the chat in front.
  const sandbox = $derived.by(() => {
    const worker = app.route.view !== 'server' ? app.worker(app.route.worker) : undefined;
    // A sandbox named after its project says it once.
    return worker && [...new Set(workerTitle(worker).filter(Boolean))];
  });
  /** Chats finished or wait for the user somewhere: the closed drawer says so. */
  const needs = $derived(app.workers.some((worker) => app.attention.count(worker.id) > 0));

  function stored(): boolean {
    try {
      return localStorage.getItem(COLLAPSED) === 'true';
    } catch {
      return false;
    }
  }

  function toggle(): void {
    collapsed = !collapsed;
    try {
      localStorage.setItem(COLLAPSED, String(collapsed));
    } catch {
      // Not kept, e.g. in a private window.
    }
  }

  // Into Focus from a chat's Focus button: the chat takes the room, and the sidebar folds. Only for
  // now: the choice the user keeps (Ctrl/⌘+B) stays as it was.
  let folds = app.sidebarFolds;
  $effect(() => {
    if (app.sidebarFolds === folds) return;
    folds = app.sidebarFolds;
    collapsed = true;
    drawer = false;
  });

  // Wide windows: the sidebar's width, dragged at its edge (double-click: back to the default); it stays so.
  const WIDTH = 'codeflower.sidebarWidth';
  const DEFAULT_WIDTH = 264;
  const MIN_WIDTH = 200;
  let sidebarWidth = $state(storedWidth());
  /** The edge being dragged: the pointer and the width where the drag began. */
  let resizing: { from: number; width: number } | null = $state(null);
  // Beside the rail (4.5rem), the tabs keep at least 320px.
  const maxWidth = () => Math.max(MIN_WIDTH, Math.min(640, width - 320 - 72));

  function storedWidth(): number {
    try {
      const stored = Number(localStorage.getItem(WIDTH));
      return stored >= MIN_WIDTH ? stored : DEFAULT_WIDTH;
    } catch {
      return DEFAULT_WIDTH;
    }
  }

  function setWidth(next: number): void {
    sidebarWidth = Math.round(Math.min(Math.max(next, MIN_WIDTH), maxWidth()));
  }

  function keep(): void {
    try {
      localStorage.setItem(WIDTH, String(sidebarWidth));
    } catch {
      // Not kept, e.g. in a private window.
    }
  }

  function startResize(event: PointerEvent): void {
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    resizing = { from: event.clientX, width: sidebarWidth };
  }

  function moveResize(event: PointerEvent): void {
    if (resizing) setWidth(resizing.width + event.clientX - resizing.from);
  }

  function endResize(): void {
    if (!resizing) return;
    resizing = null;
    keep();
  }

  function keydown(event: KeyboardEvent): void {
    // As in VS Code: Ctrl+` shows the terminals (the latest, else a new one), Ctrl+Shift+` opens a new one.
    if (event.code === 'Backquote' && event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      terminal(event.shiftKey);
      return;
    }
    if (event.key.toLowerCase() === 'k' && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey && !event.shiftKey) {
      // A terminal's Ctrl+K is the shell's: it deletes to the line's end.
      if (!mac && (event.target as Element | null)?.closest?.('.xterm')) return;
      event.preventDefault();
      search?.toggle();
      return;
    }
    if (event.key.toLowerCase() !== 'b' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    event.preventDefault();
    if (wide) toggle();
    else drawer = !drawer;
  }

  /** The latest terminal in front, or a new shell in the sandbox the user works in. */
  function terminal(fresh: boolean): void {
    const latest = fresh ? undefined : app.workbench.latestTerminal();
    if (latest) {
      app.workbench.activate(latest);
      return;
    }
    const workerId = app.workbench.focusedWorker() ?? app.workbench.focusedChat()?.workerId;
    if (workerId) app.openShell(workerId).catch((error: unknown) => console.warn('No terminal:', error));
  }
</script>

<svelte:window bind:innerWidth={width} onkeydown={keydown} />

{#if app.stopped}
  <main class="grid h-full place-items-center p-8 text-center">
    <div>
      {#if app.single}
        <h1 class="font-display text-2xl font-medium">The sandbox has stopped.</h1>
        <p class="text-muted">You can close this tab. Its chats are kept in the project: start the sandbox again to continue them.</p>
      {:else}
        <h1 class="font-display text-2xl font-medium">The app has stopped.</h1>
        <p class="text-muted">You can close this tab. Start code flower again to run another sandbox.</p>
      {/if}
    </div>
  </main>
{:else if app.head.keyRefused}
  <!-- Opened without its key, or with an old one: the page asks for it. -->
  <KeyNeeded />
{:else}
  <div class="flex h-full">
    <nav
      aria-label="Sandboxes"
      class="fixed inset-y-0 left-0 z-20 flex shrink-0 -translate-x-full min-[800px]:relative min-[800px]:translate-x-0 {resizing ? '' : 'transition-[translate]'}"
      class:translate-x-0={drawer}
    >
      <Rail
        canFold={wide}
        {folded}
        {shortcut}
        {searchShortcut}
        onToggle={toggle}
        onNavigate={() => (drawer = false)}
        onSearch={() => void search?.open()}
      />
      {#if !folded}
        <div
          class="relative shrink-0 border-r-[1.5px] border-soft-line {wide ? '' : 'w-72 max-w-[calc(85vw-4.5rem)]'}"
          style={wide ? `width: ${Math.min(sidebarWidth, maxWidth())}px` : undefined}
        >
          <Sidebar onNavigate={() => (drawer = false)} />
          {#if wide}
            <!-- A focusable separator is a widget: it moves with the arrow keys too. -->
            <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize the sidebar"
              aria-valuenow={sidebarWidth}
              tabindex="0"
              title="Drag to resize; double-click for the default width"
              class="group absolute inset-y-0 -right-[3px] z-10 w-[5px] cursor-col-resize"
              onpointerdown={startResize}
              onpointermove={moveResize}
              onpointerup={endResize}
              onpointercancel={endResize}
              ondblclick={() => (setWidth(DEFAULT_WIDTH), keep())}
              onkeydown={(event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                setWidth(sidebarWidth + (event.key === 'ArrowLeft' ? -16 : 16));
                keep();
              }}
            >
              <span class="absolute inset-y-0 left-[2px] w-[1.5px] transition-colors group-hover:bg-indigo group-focus-visible:bg-indigo {resizing ? 'bg-indigo' : ''}"></span>
            </div>
          {/if}
        </div>
      {/if}
    </nav>
    {#if drawer}
      <button class="fixed inset-0 z-10 bg-black/30 min-[800px]:hidden" aria-label="Close the sidebar" onclick={() => (drawer = false)}></button>
    {/if}
    <div class="flex min-w-0 flex-1 flex-col">
      <header class="flex items-center gap-2 border-b-[1.5px] border-soft-line px-3 pt-[max(0.375rem,env(safe-area-inset-top))] pb-1.5 min-[800px]:hidden">
        <button class="chip relative size-9 justify-center p-0!" aria-label="Open the sidebar" onclick={() => (drawer = true)}>
          <span class="codicon codicon-menu"></span>
          {#if needs}<span class="absolute top-0.5 right-0.5 size-2.5 rounded-full bg-indigo ring-2 ring-paper"></span>{/if}
        </button>
        <span class="shrink-0 font-display font-medium">code flower</span>
        {#if sandbox}
          <span class="min-w-0 truncate text-[0.85em] text-muted" title={sandbox.join(' · ')}>{sandbox.filter(Boolean).join(' · ')}</span>
        {/if}
        {#if app.route.view === 'focus' && app.focus.mode === 'chat' && app.focus.selected && app.focus.narrow}
          <FocusToggle />
        {/if}
      </header>
      {#if app.quit?.quitting}
        <QuittingBanner />
      {/if}
      {#if app.update}
        {@const update = app.update}
        <!-- The app was restarted as another release: its page is newer than this one. -->
        <section class="flex flex-wrap items-center gap-3 border-b-[1.5px] border-indigo bg-indigo-soft px-4 py-2.5" role="status">
          <span class="min-w-0 flex-1">
            code flower was updated{app.several ? ` on ${app.head.name}` : ''}{update.from ? `, ${update.from} → ${update.to}` : ` to ${update.to}`}.
            Reload for its new page; your sandboxes and chats stay as they are.
          </span>
          <button class="pill pill-small pill-primary" onclick={() => location.reload()}>Reload</button>
          <button class="pill pill-small" onclick={() => app.dismissUpdate()}>Later</button>
        </section>
      {/if}
      {#if app.pageCodeLost}
        {@const others = app.machines.filter((machine) => machine !== app.head && machine.reach === 'reachable')}
        <section class="flex flex-wrap items-center gap-3 border-b-[1.5px] border-orange bg-yellow-soft px-4 py-3" role="status">
          <div class="min-w-0 flex-1">
            <strong>Part of this page could not load.</strong>
            It comes from {app.head.name}, which does not answer. {others.length ? 'Open the page from another computer:' : 'Reload once it is back.'}
          </div>
          {#each others as machine (machine.key)}
            <a class="pill pill-small" href={app.pageFrom(machine)}>{machine.name}</a>
          {/each}
        </section>
      {/if}
      <div class="min-h-0 flex-1 overflow-auto">
        {#if app.route.view === 'server'}
          <ServerView />
        {:else if app.route.view === 'focus'}
          <FocusView />
        {:else}
          <ChatView />
        {/if}
      </div>
    </div>
  </div>
  <Toasts />
  <NewSandboxDialog />
  <QuitDialog />
  <SearchPalette bind:this={search} shortcut={searchShortcut} />
  <SignInDialog />
  <PluginsDialog />
  <AgentLinkDialog />
{/if}
