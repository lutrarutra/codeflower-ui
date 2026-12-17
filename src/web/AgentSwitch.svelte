<script lang="ts">
  // A sandbox's agents as a row of their logos and names, to choose the agent of
  // a new chat. One that cannot run here, or is not signed in yet, is greyed
  // out and says why; with `onsignin`, one only signed out offers its sign-in.
  import AgentIcon from '../chat/lib/AgentIcon.svelte';
  import type { AgentState } from '../client/workerConnection.ts';
  import { agentPresentation, type AgentName } from '../protocol/messages.ts';
  import { canChat } from './lib/newChatAgent.ts';

  let {
    agents,
    selected,
    onselect,
    onsignin
  }: {
    agents: AgentState[];
    selected: AgentName | undefined;
    onselect: (agent: AgentName) => void;
    onsignin?: (agent: AgentName) => void;
  } = $props();

  function describe(agent: AgentState): string {
    if (agent.unavailable) return `${agent.name}: ${agent.unavailable}`;
    if (agent.signedIn) return agent.name;
    return `${agent.name}: not signed in yet; sign in to it ${onsignin ? 'below' : 'in Manage'}`;
  }
</script>

<div class="flex gap-0.5 rounded-lg bg-soft-line p-0.5" role="radiogroup" aria-label="Agent of the new chat">
  {#each agents as agent (agent.id)}
    {@const chosen = agent.id === selected}
    {@const signedOut = !agent.unavailable && !agent.signedIn}
    <div class="flex min-w-0 flex-1 flex-col items-stretch gap-1">
      <button
        type="button"
        role="radio"
        aria-checked={chosen}
        aria-label={describe(agent)}
        title={describe(agent)}
        disabled={!canChat(agent)}
        class="flex min-w-0 flex-1 flex-col items-center gap-1 rounded-md px-1 py-1.5 text-[0.8em] leading-tight disabled:cursor-not-allowed disabled:opacity-30 {chosen
          ? 'bg-card font-semibold shadow-sm'
          : 'text-muted hover:text-current'}"
        onclick={() => onselect(agent.id)}
      >
        <span class="flex"><AgentIcon agent={agentPresentation(agent.id, agent)} size="1.5rem" /></span>
        <span class="max-w-full text-center">{agent.name}</span>
      </button>
      {#if signedOut && onsignin}
        <button
          type="button"
          class="mx-auto mb-1 cursor-pointer rounded-full border-0 bg-indigo px-2 py-0.5 text-[0.75em] font-semibold text-white hover:opacity-90"
          aria-label="Sign in to {agent.name}"
          onclick={() => onsignin(agent.id)}>Sign in</button
        >
      {/if}
    </div>
  {/each}
</div>
