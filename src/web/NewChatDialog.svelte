<script lang="ts">
  // A new chat in a sandbox: which of its agents, and a title if the user wants
  // one; else the chat is named after its first prompt, as always. Opened without a sandbox (the
  // rail's +), it first lists the sandboxes ready to chat, and offers to make a new one.
  import AgentSwitch from './AgentSwitch.svelte';
  import Skeleton from '../chat/lib/Skeleton.svelte';
  import { app } from './lib/app.svelte.ts';
  import { newChatAgent, rememberAgent } from './lib/newChatAgent.ts';
  import { plural, workerTitle } from './lib/format.ts';
  import { chatty } from './lib/focus.svelte.ts';
  import StatusDot from './lib/StatusDot.svelte';
  import type { AgentName } from '../protocol/messages.ts';

  /** `onstarted` shows the new chat; `onNavigate` follows whatever the dialog showed. */
  let { onstarted, onNavigate }: { onstarted: (workerId: string, key: string) => void; onNavigate: () => void } = $props();

  let dialog: HTMLDialogElement | undefined = $state();
  let workerId = $state<string | undefined>();
  /** The sandbox is the user's to choose here. */
  let choosing = $state(false);
  const ready = $derived(app.workers.filter((worker) => chatty(worker) && worker.status === 'ready'));
  /** The agent the user chose here; else the one remembered for the project. */
  let chosen = $state<AgentName | undefined>();
  let title = $state('');
  /** An orchestrated pair: the agent chosen is the executor, a Claude orchestrator directs it. */
  let orchestrated = $state(false);
  let creating = $state(false);
  let error = $state('');

  const sandbox = $derived(workerId ? app.agent(workerId) : undefined);
  const project = $derived((workerId && app.workers.find((worker) => worker.id === workerId)?.project) || workerId || '');
  const choice = $derived(sandbox ? newChatAgent(sandbox.agents, project, chosen) : undefined);
  /** The agents that could chat once signed in. */
  const signedOut = $derived(sandbox?.agents.filter((agent) => !agent.unavailable && !agent.signedIn) ?? []);
  /** The agents this sandbox can install. */
  const notInstalled = $derived(sandbox?.agents.filter((agent) => agent.unavailable && agent.install?.available) ?? []);
  const canOrchestrate = $derived(Boolean(sandbox?.orchestratorAgents.includes('claude')));

  /** Asks for a new chat in the sandbox. */
  export function open(id: string): void {
    choosing = false;
    title = '';
    orchestrated = false;
    pick(id);
    dialog?.showModal();
  }

  /** Asks for a new chat in a sandbox the user chooses, the one `preferred` names first if it is ready. */
  export function openAny(preferred?: string | null): void {
    choosing = true;
    title = '';
    orchestrated = false;
    const id = ready.find((worker) => worker.id === preferred)?.id ?? (ready.length === 1 ? ready[0].id : undefined);
    if (id) pick(id);
    else {
      workerId = undefined;
      chosen = undefined;
      error = '';
    }
    dialog?.showModal();
  }

  function pick(id: string): void {
    workerId = id;
    chosen = undefined;
    error = '';
    // Connecting tells the sandbox's agents; it starts none.
    void app.agent(id).connect().catch((failure) => (error = failure instanceof Error ? failure.message : String(failure)));
  }

  /** A new sandbox instead: its dialog, on the computer of the sandbox chosen here. */
  function newSandbox(): void {
    dialog?.close();
    app.creating = { tab: 'start', machine: workerId ? app.machine(workerId).key : undefined };
    onNavigate();
  }

  async function start(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const name = choice;
    const current = sandbox;
    const id = workerId;
    if (!name || !current || !id) return;
    rememberAgent(project, name);
    creating = true;
    error = '';
    try {
      if (orchestrated && canOrchestrate) {
        const key = await current.createOrchestrator({ agent: name }, { ...(title.trim() ? { title: title.trim() } : {}) });
        onstarted(id, key);
        dialog?.close();
        onNavigate();
        return;
      }
      const key = await current.newChat(name);
      // Undefined when the agent turned out not to be signed in: its sign-in opens instead.
      if (key) {
        const named = title.trim();
        // The chat started anyway; without its title it is named after its first prompt.
        if (named) await current.rename(key, named).catch(() => undefined);
        onstarted(id, key);
      }
      dialog?.close();
      onNavigate();
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    } finally {
      creating = false;
    }
  }

  /** An agent's sign-in, over this dialog; once signed in, the agent can be chosen here. */
  function signIn(name: AgentName): void {
    if (!sandbox) return;
    chosen = name;
    void app.signIn.start(sandbox, name);
  }

  /** The sandbox's Manage tab, where its agents are installed. */
  function manage(): void {
    if (!workerId) return;
    dialog?.close();
    app.go({ view: 'chat', worker: workerId });
    app.workbench.openOverview(workerId);
    onNavigate();
  }
</script>

<dialog bind:this={dialog} aria-labelledby="new-chat-title">
  <form class="card flex flex-col gap-4 p-5" onsubmit={start} autocomplete="off">
    <h2 id="new-chat-title" class="m-0 font-display text-lg font-medium">New chat</h2>
    {#if choosing}
      <div class="flex flex-col gap-1.5" role="radiogroup" aria-label="Sandbox">
        <span class="text-[0.9em] text-muted">Sandbox</span>
        <div class="flex max-h-60 flex-col gap-1 overflow-y-auto">
          {#each ready as worker (worker.id)}
            {@const [name, where] = workerTitle(worker)}
            {@const selected = worker.id === workerId}
            <button
              type="button"
              role="radio"
              aria-checked={selected}
              class="flex flex-col rounded-lg border-[1.5px] px-3 py-1.5 text-left {selected ? 'border-indigo bg-card' : 'border-soft-line hover:bg-card'}"
              onclick={() => selected || pick(worker.id)}
            >
              <span class="flex items-center gap-2">
                <StatusDot {worker} />
                <span class="min-w-0 flex-1 truncate font-semibold">{name}</span>
              </span>
              {#if where}<span class="truncate pl-[1.1rem] text-[0.85em] text-muted">{where}</span>{/if}
            </button>
          {:else}
            <p class="m-0 text-[0.85em] text-muted">No sandbox is ready to chat.</p>
          {/each}
          <button type="button" class="flex items-center gap-2 rounded-lg border-[1.5px] border-dashed border-line px-3 py-1.5 text-left text-muted hover:text-ink" onclick={newSandbox}>
            <span class="codicon codicon-add"></span>New sandbox…
          </button>
        </div>
      </div>
    {/if}
    {#if workerId}
      <div class="flex flex-col gap-1.5">
        <span class="text-[0.9em] text-muted">Agent</span>
        {#if sandbox?.agents.length}
          <AgentSwitch agents={sandbox.agents} selected={choice} onselect={(name) => (chosen = name)} onsignin={signIn} />
          {#if signedOut.length && !choice}
            <p class="m-0 text-[0.85em] text-muted">
              Sign in to {signedOut.length === 1 ? signedOut[0].name : 'one of the agents'} to start a chat.
            </p>
          {/if}
          {#if notInstalled.length}
            <p class="m-0 text-[0.85em] text-muted">
              {plural(notInstalled.length, 'agent is', 'agents are')} not installed ({notInstalled.map((agent) => agent.name).join(', ')}).
              Install {notInstalled.length === 1 ? 'it' : 'them'} from
              <button type="button" class="cursor-pointer border-0 bg-transparent p-0 font-semibold text-indigo underline" onclick={manage}>Manage</button>.
            </p>
          {/if}
          {#if !choice && !signedOut.length}<p class="m-0 text-[0.85em] text-red">No agent of this sandbox can start a chat yet.</p>{/if}
        {:else}
          <Skeleton lines={['100%']} height="3.25rem" />
        {/if}
      </div>
    {/if}
    {#if workerId && canOrchestrate}
      <label class="flex items-start gap-2 text-[0.9em]">
        <input type="checkbox" class="mt-1" bind:checked={orchestrated} />
        <span>
          <span class="font-semibold">Orchestrated</span>
          <span class="block text-muted">
            A Claude orchestrator plans and checks the work without seeing the data; the agent above is its executor, which works
            with the data one step at a time, with a short prompt and fewer tools. You can still write to both.
          </span>
        </span>
      </label>
    {/if}
    <label class="flex flex-col gap-1.5">
      <span class="text-[0.9em] text-muted">Title (optional)</span>
      <!-- svelte-ignore a11y_autofocus -->
      <input class="field" bind:value={title} placeholder="Leave empty for auto generated title" maxlength="200" spellcheck="false" autofocus />
    </label>
    {#if error}<p class="m-0 text-[0.9em] text-red">{error}</p>{/if}
    <footer class="flex justify-end gap-2">
      <button type="button" class="pill" onclick={() => dialog?.close()}>Cancel</button>
      <button type="submit" class="pill pill-primary" disabled={creating || !choice}>
        {creating ? 'Starting…' : orchestrated && canOrchestrate ? 'Start the pair' : 'Start chat'}
      </button>
    </footer>
  </form>
</dialog>
