<script lang="ts">
  import type { PermissionOption } from '@agentclientprotocol/sdk';
  import { agentPresentation, type ChatOrigin, type ChatSendOutcome, type SendingPrompt, type TranscriptEntry } from '../../protocol/messages.ts';
  import { shareable } from '../../protocol/orchestrators.ts';
  import { highlighted } from './editor/highlight.ts';
  import Markdown from './Markdown.svelte';
  import { chatHost, type ChatHost } from './host.ts';
  import { activity, buildItems, foldTurns, isPrompt, type ChatItem } from './transcript.ts';
  import Elapsed from './Elapsed.svelte';
  import type { SubagentFeatures, SubagentSummary } from '../../protocol/subagents.ts';
  import SubagentCard from './SubagentCard.svelte';
  import { clock, day, duration, fullTime, sameDay } from './time.ts';
  import Skeleton from './Skeleton.svelte';
  import Thumbnail from './Thumbnail.svelte';
  import AttachedFiles from './AttachedFiles.svelte';
  import UserText from './UserText.svelte';
  import { isImage } from './files.ts';
  import OfflineState from './OfflineState.svelte';
  import Tulip from './Tulip.svelte';

  /** Tool output that is a unified diff, e.g. from `git diff`. */
  const looksLikeDiff = (text: string) => /^@@ .* @@/m.test(text) && /^[+-]/m.test(text);
  // What became of this chat's message to another (peers.js).
  const sentOutcome = (outcome: ChatSendOutcome | null) =>
    outcome === 'steered'
      ? 'it took it in its turn'
      : outcome === 'woken'
        ? 'it started a turn'
        : outcome === 'queued-turn'
          ? 'after its turn'
          : outcome === 'held'
            ? "with the user's next message there"
            : '';

  const host = chatHost();
  const send: ChatHost['send'] = (message) => host.send(message);

  let {
    entries,
    start = 0,
    loadEarlier,
    loading = false,
    busy,
    live,
    suggest,
    subagents = [],
    subagentFeatures,
    fold = false,
    waiting = false,
    fork = false,
    origin,
    shareWith = [],
    sending = []
  }: {
    entries: TranscriptEntry[];
    /** The index of `entries[0]` in the chat's transcript; above 0, earlier entries load on scrolling up. */
    start?: number;
    loadEarlier?: () => void;
    loading?: boolean;
    busy: boolean;
    live: boolean;
    suggest: (text: string) => void;
    /** The chat's subagents as the worker reports them, for their cards. */
    subagents?: SubagentSummary[];
    subagentFeatures?: SubagentFeatures;
    /** Each turn shows its prompt, the agent's messages and a line while it runs; the steps between the messages fold. */
    fold?: boolean;
    /** A permission or question waits for the user. */
    waiting?: boolean;
    /** The user's messages offer to fork the chat from before them (`forkChat`). */
    fork?: boolean;
    /** Where the chat came from: a line atop it that opens that chat. */
    origin?: ChatOrigin;
    /** What the user may share with this chat's orchestrators (those set to ask): a button on such files shown. */
    shareWith?: ('figure' | 'report')[];
    /** The user's messages on their way to the agent: muted, after the rest, until the chat has them. */
    sending?: SendingPrompt[];
  } = $props();
  // Files shared from this view, which say so.
  let shared = $state<string[]>([]);
  const share = (path: string) => {
    shared = [...shared, path];
    send({ type: 'shareWithOrchestrator', path });
  };
  const summaries = $derived(new Map(subagents.map((subagent) => [subagent.sessionId, subagent])));
  const items = $derived(buildItems(entries, start));
  const turns = $derived(fold ? foldTurns(items) : []);
  // A line with the day above the first prompt of each day; none above a chat that began today.
  const days = $derived.by(() => {
    const labels = new Map<string, string>();
    let previous: number = Date.now();
    for (const item of items) {
      if (!isPrompt(item) || item.started === null) continue;
      if (!sameDay(item.started, previous)) labels.set(item.id, day(item.started));
      previous = item.started;
    }
    return labels;
  });
  let container: HTMLElement | undefined = $state();

  // Follow the output while the user is at the bottom: whatever makes the
  // transcript taller (a new item, streamed text, an image or highlighting that
  // arrives later, the window resizing) keeps it there. Only the user scrolling
  // up stops it, and scrolling back down starts it again; growth never moves
  // the view up, so it cannot look like the user leaving the bottom.
  let pinned = true;
  const nearBottom = (element: HTMLElement) => element.scrollHeight - element.scrollTop - element.clientHeight < 40;
  const follow = () => {
    if (pinned && container) container.scrollTop = container.scrollHeight;
  };
  $effect(() => {
    const element = container;
    if (!element) return;
    let lastTop = element.scrollTop;
    const scrolled = () => {
      const top = element.scrollTop;
      if (nearBottom(element)) pinned = true;
      else if (top < lastTop) pinned = false;
      lastTop = top;
    };
    const sizes = new ResizeObserver(follow);
    sizes.observe(element);
    const watch = (node: Node) => node instanceof Element && sizes.observe(node);
    element.childNodes.forEach(watch);
    const children = new MutationObserver((records) => {
      for (const record of records) {
        record.addedNodes.forEach(watch);
        record.removedNodes.forEach((node) => node instanceof Element && sizes.unobserve(node));
      }
      follow();
    });
    children.observe(element, { childList: true });
    element.addEventListener('scroll', scrolled, { passive: true });
    return () => {
      sizes.disconnect();
      children.disconnect();
      element.removeEventListener('scroll', scrolled);
    };
  });

  // Earlier entries load when the top comes into view, once per page; those
  // added above keep what the user is reading where it was.
  let earlier: HTMLElement | undefined = $state();
  let requestedAt = -1;
  $effect(() => {
    // A new observer per page: one still in view asks for the next.
    const page = start;
    const element = earlier;
    if (!element || !container || !loadEarlier) return;
    const request = loadEarlier;
    const seen = new IntersectionObserver(
      ([sighting]) => {
        if (!sighting?.isIntersecting || requestedAt === page) return;
        requestedAt = page;
        request();
      },
      { root: container, rootMargin: '400px 0px 0px 0px' }
    );
    seen.observe(element);
    return () => seen.disconnect();
  });
  let before: { height: number; top: number } | undefined;
  $effect.pre(() => {
    void start;
    if (container) before = { height: container.scrollHeight, top: container.scrollTop };
  });
  $effect(() => {
    void start;
    if (container && before && !pinned) container.scrollTop = before.top + container.scrollHeight - before.height;
    before = undefined;
  });

  // Back to the bottom when the user sends something (also from elsewhere, e.g.
  // feedback from a file preview), and when a chat's transcript has loaded.
  let lastUserItem: string | undefined;
  $effect(() => {
    const lastUser = sending.at(-1)?.id ?? items.findLast((item) => item.kind === 'user' || item.kind === 'action')?.id;
    const sent = lastUserItem !== undefined && lastUser !== lastUserItem;
    lastUserItem = lastUser;
    if (sent || loading) {
      pinned = true;
      follow();
    }
  });

  /** A notice's icon, by what it is about. */
  function noticeIcon(title: string): string {
    if (/batch job/i.test(title)) return 'server-process';
    if (/wrap/i.test(title)) return 'clock';
    if (/browser/i.test(title)) return 'globe';
    return 'info';
  }

  // ACP tool kinds: an icon and a tile color each.
  const toolIcon: Record<string, [string, string]> = {
    read: ['file', 'bg-teal-soft'],
    edit: ['edit', 'bg-indigo-soft'],
    delete: ['trash', 'bg-pink-soft'],
    move: ['arrow-swap', 'bg-indigo-soft'],
    search: ['search', 'bg-yellow-soft'],
    execute: ['terminal', 'bg-indigo-soft'],
    think: ['lightbulb', 'bg-yellow-soft'],
    fetch: ['globe', 'bg-teal-soft'],
    switch_mode: ['settings-gear', 'bg-yellow-soft']
  };

  // A running tool call shows how long it has been going, so one that hangs stands out.
  let now = $state(Date.now());
  const running = $derived(busy && items.some((item) => item.kind === 'tool' && item.started !== null && item.ended === null));
  $effect(() => {
    if (!running) return;
    now = Date.now();
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });
  // Calls that took under a second say nothing; one left running when the turn ended has no end.
  const elapsed = (started: number | null, ended: number | null) => {
    if (started === null) return null;
    if (ended !== null) return ended - started >= 1000 ? duration(ended - started) : null;
    return busy ? duration(now - started) : null;
  };

  const statusIcon: Record<string, string> = {
    completed: 'codicon-pass-filled text-green',
    failed: 'codicon-error text-red',
    in_progress: 'codicon-loading codicon-modifier-spin text-indigo',
    pending: 'codicon-circle-large-outline text-muted'
  };

  const suggestions = [
    'What data is in /data/input?',
    'Explore the data and suggest an analysis plan',
    'Make a figure that summarizes the data'
  ];

  // By the chosen option's kind: ids such as Claude Code's `exit-plan-default` say nothing.
  const allowed = (outcome: string | null, options: PermissionOption[] = []) => {
    const kind = options.find((option) => option.optionId === outcome)?.kind;
    return kind ? kind.startsWith('allow') : !!outcome && /allow|yes|approve/i.test(outcome);
  };
</script>

<!-- A muted time: when the user sent a prompt, or when the agent's turn ended and how long it ran. -->
{#snippet stamp(at: number, took: number | null = null)}
  {@const ran = took !== null && took >= 1000 ? duration(took) : null}
  <span
    class="px-1 text-[0.72em] text-muted tabular-nums opacity-70 select-none"
    title={ran ? `Ended ${fullTime(at)}, after ${ran}` : fullTime(at)}
  >
    {clock(at)}{ran ? ` · ${ran}` : ''}
  </span>
{/snippet}

{#snippet row(item: ChatItem, previous: ChatItem | undefined, open = false)}
  {#if isPrompt(item) && days.has(item.id)}
    <div class="flex items-center gap-3 py-1 text-[0.72em] text-muted opacity-70 select-none" role="separator">
      <span class="h-px flex-1 bg-soft-line"></span>{days.get(item.id)}<span class="h-px flex-1 bg-soft-line"></span>
    </div>
  {/if}
  {#if item.kind === 'user' || item.kind === 'action'}
    <div class="flex max-w-[85%] flex-col items-end gap-0.5 self-end max-[640px]:max-w-[92%]">
      {#if item.kind === 'user'}
        {#if item.text || !item.files?.length}
          <div
            class="bubble-user wrap-anywhere max-w-full min-w-0 rounded-[18px] rounded-br-md bg-indigo px-3.5 py-2 text-on-accent shadow-(--cf-elevation)"
          >
            <UserText text={item.text} openFile={(path) => send({ type: 'openFile', path })} />
          </div>
        {/if}
        {#if item.files?.length}
          <AttachedFiles files={item.files} id={item.id} />
        {/if}
      {:else}
        <details
          class="bubble-user group wrap-anywhere max-w-full rounded-[18px] rounded-br-md bg-indigo px-3.5 py-2 text-on-accent shadow-(--cf-elevation)"
        >
          <summary class="flex cursor-pointer list-none items-center gap-1.5 select-none">
            <span class="codicon codicon-chevron-right text-[11px]! transition-transform group-open:rotate-90"></span>
            {item.title}
          </summary>
          <div class="mt-2 border-t border-white/30 pt-2 whitespace-pre-wrap">{item.text}</div>
        </details>
      {/if}
      {#if item.started !== null || (fork && item.kind === 'user')}
        <div class="group/stamp flex items-center gap-1.5">
          {#if fork && item.kind === 'user'}
            <!-- A copy of the chat up to before this message, to send it (or another) there instead. -->
            <button
              type="button"
              class="link text-[0.72em] text-muted opacity-0 group-hover/stamp:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-70"
              title="Fork the chat from before this message, to send it again or another"
              aria-label="Fork from here"
              onclick={() => send({ type: 'forkChat', beforeEntry: Number(item.id) })}
            >
              <span class="codicon codicon-repo-forked text-[11px]!"></span> Fork from here
            </button>
          {/if}
          {#if item.started !== null}{@render stamp(item.started)}{/if}
        </div>
      {/if}
    </div>
  {:else if item.kind === 'peer'}
    <!-- Another chat's message to this one (its orchestrator's, or its executor's question): not the user's. -->
    {@const sender = agentPresentation(item.from.agent)}
    <div
      class="flex max-w-[85%] min-w-0 flex-col gap-1 self-start rounded-xl border-[1.5px] border-l-4 border-soft-line bg-card px-3 py-2 max-[640px]:max-w-[92%]"
      style:border-left-color={sender?.color ?? 'var(--cf-violet)'}
    >
      <div class="flex min-w-0 items-center gap-1.5 text-[0.85em]">
        <span class="codicon codicon-{item.from.kind === 'orchestrator' ? 'compass' : 'question'} shrink-0" style:color={sender?.color}></span>
        <span class="eyebrow shrink-0" style:color={sender?.color}>{item.from.kind === 'orchestrator' ? 'Orchestrator' : 'Executor asks'}</span>
        <button
          type="button"
          class="link min-w-0 truncate text-muted"
          title="Open the chat it came from"
          onclick={() => send({ type: 'openChat', key: item.from.key })}>{item.from.title ?? item.from.key}</button
        >
        {#if item.started !== null}<span class="ml-auto shrink-0">{@render stamp(item.started)}</span>{/if}
      </div>
      <div class="min-w-0 wrap-anywhere"><Markdown text={item.text} openFile={(path) => send({ type: 'openFile', path })} /></div>
    </div>
  {:else if item.kind === 'chatMessage' || item.kind === 'chatSent'}
    <!-- A message between this chat and another of the sandbox (peers.js): neither the user's nor this agent's words,
         a line apart as the bridge's notices are; open in the chat, folded in focus mode. -->
    {@const other = item.kind === 'chatMessage' ? { key: item.from.key, title: item.from.title ?? null, agent: item.from.agent } : { key: item.to, title: item.title, agent: item.agent ?? undefined }}
    {@const color = agentPresentation(other.agent)?.color ?? 'var(--cf-violet)'}
    <details class="group min-w-0 self-stretch text-muted" open={!fold}>
      <summary
        class="flex min-w-0 cursor-pointer list-none items-center gap-1.5 rounded-xl border-[1.5px] border-dashed border-soft-line px-2.5 py-1 text-[0.85em] select-none hover:text-ink"
        title={item.kind === 'chatMessage' ? "Sent to the agent by another chat's agent, not by you" : 'Sent by the agent to another chat'}
      >
        <span
          class="codicon codicon-{item.kind === 'chatSent' && item.outcome === 'skipped' ? 'circle-slash' : item.kind === 'chatSent' ? 'arrow-small-right' : 'comment-discussion'} shrink-0"
          style:color={color}
        ></span>
        <span class="shrink-0 font-semibold">
          {item.kind === 'chatMessage' ? 'Message from' : item.outcome === 'skipped' ? 'Not sent to' : 'Message to'}
        </span>
        <button
          type="button"
          class="link min-w-0 truncate"
          title="Open the chat"
          onclick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            send({ type: 'openChat', key: other.key });
          }}>{other.title ?? other.key}</button
        >
        {#if item.kind === 'chatMessage' ? item.from.held || item.from.steered : item.outcome && item.outcome !== 'skipped'}
          <span class="min-w-0 truncate">
            · {item.kind === 'chatMessage' ? (item.from.held ? 'came with the next message' : 'while it worked') : sentOutcome(item.outcome)}
          </span>
        {/if}
        <span class="ml-auto flex shrink-0 items-center gap-1">
          {#if item.kind === 'chatMessage' && item.started !== null}{@render stamp(item.started)}{/if}
          <span class="codicon codicon-chevron-right transition-transform group-open:rotate-90"></span>
        </span>
      </summary>
      <div class="mt-1.5 ml-3 min-w-0 border-l-2 pl-3 text-[0.9em] text-ink wrap-anywhere" style:border-left-color={color}>
        <Markdown text={item.text} openFile={(path) => send({ type: 'openFile', path })} />
      </div>
    </details>
  {:else if item.kind === 'sent'}
    <!-- Exactly what went to the orchestrator, or that the user withheld it. -->
    <details class="group min-w-0 self-start text-muted">
      <summary class="inline-flex cursor-pointer list-none items-center gap-1.5 text-[0.8em] select-none hover:text-ink">
        <span class="codicon codicon-{item.withheld ? 'circle-slash' : 'arrow-small-right'}"></span>
        {item.withheld
          ? `Withheld from the orchestrator`
          : item.what === 'question'
            ? 'Asked the orchestrator'
            : item.what === 'code'
              ? `The orchestrator read ${item.path ?? 'a script'}`
              : item.what === 'roots'
                ? 'The orchestrator read the map of ideas'
                : 'Sent to the orchestrator'}
        {#if !item.withheld}<span class="codicon codicon-chevron-right text-[11px]! transition-transform group-open:rotate-90"></span>{/if}
      </summary>
      {#if !item.withheld}
        <div class="mt-1.5 ml-2 max-h-80 overflow-auto border-l-2 border-soft-line pl-3 font-mono text-[0.78em] wrap-anywhere whitespace-pre-wrap">{item.text}</div>
      {/if}
    </details>
  {:else if item.kind === 'notice'}
    <!-- The bridge's own message to the agent, not the user's: a line apart, its text folded. -->
    <details class="group min-w-0 self-stretch text-muted" {open}>
      <summary
        class="flex min-w-0 cursor-pointer list-none items-center gap-1.5 rounded-xl border-[1.5px] border-dashed border-soft-line px-2.5 py-1 text-[0.85em] select-none hover:text-ink"
        title="Sent to the agent by code flower, not by you"
      >
        <span class="codicon codicon-{noticeIcon(item.title)} shrink-0 text-violet"></span>
        <span class="shrink-0 font-semibold">{item.title}</span>
        {#if item.summary}<span class="min-w-0 truncate">· {item.summary}</span>{/if}
        <span class="ml-auto flex shrink-0 items-center gap-1">
          {#if item.started !== null}{@render stamp(item.started)}{/if}
          <span class="codicon codicon-chevron-right transition-transform group-open:rotate-90"></span>
        </span>
      </summary>
      <div class="mt-1.5 ml-3 border-l-2 border-soft-line pl-3 text-[0.85em] wrap-anywhere whitespace-pre-wrap">{item.text}</div>
    </details>
  {:else if item.kind === 'assistant'}
    <div class="max-w-[95%]">
      <Markdown text={item.text} openFile={(path) => send({ type: 'openFile', path })} />
      {#if item.stamp}<div class="-mt-1">{@render stamp(item.stamp.at, item.stamp.took)}</div>{/if}
    </div>
  {:else if item.kind === 'thought'}
    <details class="group self-start text-muted">
      <summary
        class="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-full border-[1.5px] border-dashed border-soft-line px-2.5 py-0.5 text-[0.85em] select-none hover:text-ink"
      >
        <span class="codicon codicon-sparkle text-violet"></span>
        Thinking
        <span class="codicon codicon-chevron-right transition-transform group-open:rotate-90"></span>
      </summary>
      <div class="mt-2 border-l-2 border-soft-line pl-3 text-[0.9em] whitespace-pre-wrap">{item.text}</div>
    </details>
  {:else if item.kind === 'tool'}
    {@const [icon, tile] = toolIcon[item.toolKind] ?? ['tools', 'bg-yellow-soft']}
    {@const took = elapsed(item.started, item.ended)}
    <details class="group rounded-xl border-[1.5px] border-soft-line bg-card" {open}>
      <summary class="flex cursor-pointer list-none items-center gap-2.5 px-2.5 py-1.5 select-none">
        <span class="grid size-6 shrink-0 place-items-center rounded-lg border-[1.5px] border-line {tile}">
          <span class="codicon codicon-{icon} text-[13px]!"></span>
        </span>
        {#if item.description}
          <span class="flex min-w-0 flex-1 items-baseline gap-2" title={item.title}>
            <span class="shrink-0 truncate text-[0.92em]">{item.description}</span>
            <span class="min-w-0 truncate font-mono text-[0.78em] text-muted">{item.title}</span>
          </span>
        {:else}
          <span class="min-w-0 flex-1 truncate font-mono text-[0.85em]">{item.title}</span>
        {/if}
        {#each item.files as path (path)}
          <button
            class="link shrink-0 text-[0.85em]"
            title="Show {path}"
            onclick={(event) => {
              event.preventDefault();
              send({ type: 'openFile', path });
            }}
          >
            <span class="codicon codicon-eye"></span>
          </button>
        {/each}
        {#if took}
          <span class="shrink-0 font-mono text-[0.78em] text-muted tabular-nums" title={item.ended === null ? 'Running for' : 'Took'}>{took}</span>
        {/if}
        <span class="codicon {statusIcon[item.status] ?? statusIcon.pending}"></span>
        {#if item.details.length || item.description || item.output}
          <span class="codicon codicon-chevron-right text-muted transition-transform group-open:rotate-90"></span>
        {/if}
      </summary>
      {#if item.description && item.toolKind === 'execute'}
        <pre
          class="mx-2.5 mb-2.5 max-h-60 overflow-auto rounded-lg bg-code px-2.5 py-2 font-mono text-[0.8em] whitespace-pre-wrap"
          use:highlighted={{ text: item.title, language: 'shell' }}></pre>
      {/if}
      {#each item.details as detail, index (index)}
        <pre
          class="mx-2.5 mb-2.5 max-h-60 overflow-auto rounded-lg bg-code px-2.5 py-2 font-mono text-[0.8em] whitespace-pre-wrap"
          use:highlighted={{ text: detail, language: looksLikeDiff(detail) ? 'diff' : undefined }}></pre>
      {/each}
      {#if item.output || (item.exitCode ?? 0) !== 0}
        <pre
          class="mx-2.5 mb-2.5 max-h-60 overflow-auto rounded-lg bg-code px-2.5 py-2 font-mono text-[0.8em] whitespace-pre-wrap">{item.output}{#if item.exitCode !== null && item.exitCode !== 0}<span
              class="text-muted">{item.output ? '\n' : ''}exited {item.exitCode}</span
            >{/if}</pre>
      {/if}
    </details>
    <!-- Figures the agent looked at, so the user sees them too. -->
    {#if item.status === 'completed' && item.files.some(isImage)}
      <div class="-mt-1.5 flex flex-wrap gap-2 pl-9">
        {#each item.files.filter(isImage) as path (path)}
          <button
            class="max-w-full overflow-hidden rounded-lg border-[1.5px] border-soft-line bg-white p-0 hover:border-indigo"
            title="Show {path}"
            onclick={() => send({ type: 'openFile', path })}
          >
            <Thumbnail {path} key="{item.id}|{path}" height={160} alt={path} />
          </button>
        {/each}
      </div>
    {/if}
  {:else if item.kind === 'plan'}
    <div class="rounded-xl border-[1.5px] border-soft-line bg-card px-3.5 py-2.5">
      <div class="eyebrow mb-1.5 text-indigo">Plan</div>
      <ul class="m-0 flex list-none flex-col gap-1 p-0">
        {#each item.entries as step, index (index)}
          <li class="flex items-start gap-2 {step.status === 'completed' ? 'text-muted line-through' : ''}">
            <span
              class="codicon mt-[3px] {step.status === 'completed'
                ? 'codicon-pass-filled text-green'
                : step.status === 'in_progress'
                  ? 'codicon-circle-large-filled text-yellow'
                  : 'codicon-circle-large-outline text-muted'}"
            ></span>
            <span>{step.content}</span>
          </li>
        {/each}
      </ul>
    </div>
  {:else if item.kind === 'permission' && item.outcome !== null}
    <!-- An unanswered request is the prompt card; answered ones read as a note. -->
    <div class="-mt-1.5 flex items-center gap-1.5 self-start pl-1 text-[0.8em] text-muted">
      {#if allowed(item.outcome, item.options)}
        <span class="codicon codicon-check text-green"></span> Allowed
      {:else}
        <span class="codicon codicon-circle-slash text-pink"></span> Not allowed
      {/if}
      {#if previous?.kind !== 'tool' || previous.title !== item.title}
        <span class="truncate font-mono">{item.title}</span>
      {/if}
    </div>
  {:else if item.kind === 'shell'}
    <!-- The user's own `!command`, run in the sandbox. -->
    <div class="flex max-w-full flex-col overflow-hidden rounded-xl border-[1.5px] border-soft-line bg-code">
      <div class="flex items-center gap-2 px-3 py-1.5">
        <span class="font-mono font-bold text-teal">$</span>
        <span
          class="min-w-0 flex-1 truncate font-mono text-[0.88em]"
          title={item.command}
          use:highlighted={{ text: item.command, language: 'shell' }}
        ></span>
        {#if item.exitCode === null}
          <span class="codicon codicon-loading codicon-modifier-spin text-cyan"></span>
          <button class="link text-[0.85em]" onclick={() => send({ type: 'cancelShell', runId: item.runId })}>Stop</button>
        {:else if item.exitCode === 0}
          <span class="codicon codicon-pass-filled text-green" title="Exit code 0"></span>
        {:else}
          <span class="rounded-full bg-pink-soft px-2 text-[0.8em] font-semibold text-pink">
            {item.timedOut ? 'timed out' : `exit ${item.exitCode}`}
          </span>
        {/if}
      </div>
      {#if item.output}
        <pre
          class="m-0 max-h-72 overflow-auto border-t-[1.5px] border-soft-line px-3 py-2 font-mono text-[0.8em] whitespace-pre-wrap">{item.output}</pre>
      {/if}
    </div>
  {:else if item.kind === 'question' && item.answers !== null}
    <!-- An open question is the card above the composer; answered ones stay in the chat. -->
    <div class="flex max-w-[90%] flex-col gap-1 self-start rounded-xl border-[1.5px] border-soft-line bg-card px-3 py-2">
      <div class="flex items-center gap-1.5 text-[0.85em] text-muted">
        <span class="codicon codicon-comment-unresolved text-orange"></span>
        {item.message || 'The agent asked'}
      </div>
      {#if item.skipped}
        <div class="text-[0.85em] text-muted italic">Skipped</div>
      {:else}
        {#each item.answers as answer, index (index)}
          <div>
            {#if item.answers.length > 1}<span class="text-[0.85em] text-muted">{answer.question} </span>{/if}
            <span class="font-semibold">{answer.answer}</span>
          </div>
        {/each}
      {/if}
    </div>
  {:else if item.kind === 'attached'}
    <!-- Files the user uploaded when the agent asked for them (codeflower-upload): the user's, beside their messages. -->
    <div class="flex max-w-[85%] flex-col items-end gap-1 self-end max-[640px]:max-w-[92%]">
      <div class="flex items-center gap-1.5 text-[0.8em] text-muted">
        <span class="codicon codicon-cloud-upload"></span>
        <span>Uploaded for the agent{item.message ? ':' : ''}</span>
        {#if item.message}<span class="min-w-0 truncate" title={item.message}>{item.message}</span>{/if}
      </div>
      <AttachedFiles files={item.files} id={item.id} />
      {#if item.at !== null}{@render stamp(item.at)}{/if}
    </div>
  {:else if item.kind === 'show'}
    <!-- Files the agent opened for the user; they also open as tabs. -->
    <div class="flex flex-col gap-2 rounded-xl border-[1.5px] border-soft-line bg-card px-3 py-2.5">
      <div class="flex items-start gap-1.5 text-[0.85em]">
        <span class="codicon codicon-eye mt-[2px] text-teal"></span>
        <span class="eyebrow mt-[1px] shrink-0 text-teal">Shown to you</span>
        {#if item.message}<span class="text-muted">· {item.message}</span>{/if}
      </div>
      <!-- Images as equal tiles, as many to a row as fit; the other files as chips under them, each its own height. -->
      {#if item.files.some(isImage)}
        <div class="grid grid-cols-[repeat(auto-fill,minmax(min(100%,10rem),1fr))] gap-2">
          {#each item.files.filter(isImage) as path (path)}
            {@const name = path.split('/').pop()}
            <button
              class="flex min-w-0 flex-col overflow-hidden rounded-lg border-[1.5px] border-soft-line bg-white p-0 text-left hover:border-indigo"
              title="Open {path}"
              onclick={() => send({ type: 'openFile', path })}
            >
              <Thumbnail {path} key="{item.id}|{path}" height={160} alt={name ?? path} />
              <span class="truncate border-t-[1.5px] border-soft-line bg-card px-2 py-0.5 font-mono text-[0.75em] text-muted">{name}</span>
            </button>
          {/each}
        </div>
      {/if}
      {#if !item.files.every(isImage)}
        <div class="flex flex-wrap items-start gap-2">
          {#each item.files.filter((path) => !isImage(path)) as path (path)}
            {@const name = path.split('/').pop()}
            <button class="chip max-w-full min-w-0" title="Open {path}" onclick={() => send({ type: 'openFile', path })}>
              <span class="codicon codicon-file shrink-0"></span>
              <span class="min-w-0 truncate font-mono">{name}</span>
            </button>
          {/each}
        </div>
      {/if}
      {#if shareWith.length && item.files.some((path) => shareWith.includes(shareable(path)!))}
        <!-- The orchestrator sees what the user shares, when it may only see those. -->
        <div class="flex flex-wrap items-center gap-1.5 border-t-[1.5px] border-soft-line pt-2 text-[0.8em] text-muted">
          <span class="codicon codicon-compass"></span>Share with the orchestrator:
          {#each item.files.filter((path) => shareWith.includes(shareable(path)!)) as path (path)}
            {@const name = path.split('/').pop()}
            {#if shared.includes(path)}
              <span class="chip opacity-70"><span class="codicon codicon-check"></span>{name}</span>
            {:else}
              <button class="chip" title="Let the orchestrator see {path}" onclick={() => share(path)}>{name}</button>
            {/if}
          {/each}
        </div>
      {/if}
    </div>
  {:else if item.kind === 'subagent'}
    <SubagentCard {item} summary={summaries.get(item.sessionId)} features={subagentFeatures} />
  {:else if item.kind === 'task'}
    <!-- A subagent's chat: what its parent asked of it. -->
    <div class="max-w-[95%] self-start rounded-xl border-[1.5px] border-soft-line bg-violet-soft px-3.5 py-2">
      <div class="eyebrow mb-1 text-violet">Task</div>
      <Markdown text={item.text} openFile={(path) => send({ type: 'openFile', path })} />
    </div>
  {:else if item.kind === 'stop'}
    <div class="flex items-center gap-1.5 self-start">
      <div class="flex items-center gap-1.5 rounded-full bg-pink-soft px-2.5 py-0.5 text-[0.85em]">
        <span class="codicon codicon-debug-stop text-pink"></span>
        Turn ended: {item.reason}
      </div>
      {#if item.stamp}{@render stamp(item.stamp.at, item.stamp.took)}{/if}
    </div>
  {/if}
{/snippet}

{#snippet empty()}
  {#if loading}
    <div class="flex flex-col gap-4" role="status" aria-label="Loading the chat">
      <div class="skeleton h-9 w-[55%] self-end rounded-[18px]!"></div>
      <Skeleton lines={['92%', '84%', '60%']} />
      <div class="skeleton h-8 w-full rounded-xl!"></div>
      <Skeleton lines={['88%', '45%']} />
    </div>
  {:else if !live}
    <OfflineState title="Not connected" detail="This chat opens when its sandbox is connected to this window again." />
  {:else}
    <div class="m-auto flex max-w-sm flex-col items-center gap-3 py-8 text-center">
      <Tulip size={72} sway />
      <h2 class="m-0 font-display text-2xl font-semibold ">What shall we grow today?</h2>
      <p class="m-0 text-muted">
        Ask the agent about your data. It analyses it in its own sandbox, shows you figures and writes up what it finds.
      </p>
      <div class="flex flex-wrap justify-center gap-2 pt-2">
        {#each suggestions as suggestion (suggestion)}
          <button class="pill pill-small" onclick={() => suggest(suggestion)}>{suggestion}</button>
        {/each}
      </div>
    </div>
  {/if}
{/snippet}

<!-- Items keep their size and the list scrolls; shrinking would squash cards that clip their content. -->
<div bind:this={container} class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 max-[640px]:px-2.5 *:shrink-0">
  {#if start > 0 && items.length}
    <div bind:this={earlier} class="flex items-center justify-center gap-2 py-1 text-[0.85em] text-muted" role="status">
      <span class="codicon codicon-loading codicon-modifier-spin"></span>
      Loading earlier messages…
    </div>
  {/if}
  {#if origin && start === 0}
    <!-- Where the chat came from, which opens that chat. -->
    <div class="flex min-w-0 items-center justify-center gap-1.5 py-1 text-[0.8em] text-muted select-none">
      <span class="codicon codicon-{origin.kind === 'fork' ? 'repo-forked' : 'sparkle'} shrink-0"></span>
      <span class="shrink-0">{origin.kind === 'fork' ? 'Forked from' : 'Started by the chat'}</span>
      <button type="button" class="link min-w-0 truncate" title="Open {origin.title}" onclick={() => send({ type: 'openChat', key: origin.key })}>
        {origin.title}
      </button>
      {#if origin.before}<span class="shrink-0">· before message {origin.before}</span>{/if}
      {#if origin.by}
        <span class="shrink-0">· by</span>
        <button type="button" class="link min-w-0 truncate" title="Open {origin.by.title}" onclick={() => send({ type: 'openChat', key: origin.by!.key })}>
          {origin.by.title}
        </button>
      {/if}
    </div>
  {/if}
  {#if !items.length}
    {@render empty()}
  {:else if fold}
    {#each turns as turn, index (turn.id)}
      {@const last = index === turns.length - 1}
      <!-- The turn runs: what it found is not known yet. -->
      {@const running = busy && last && (turn.prompt?.ended ?? null) === null}
      {#if turn.prompt}{@render row(turn.prompt, undefined)}{/if}
      {#each turn.parts as part (part.kind === 'item' ? part.item.id : `steps-${part.id}`)}
        {#if part.kind === 'item'}
          <!-- A call outside the fold failed and ended the turn: what went wrong shows. -->
          {@render row(part.item, undefined, part.item.kind === 'tool')}
        {:else}
          <!-- Full width, so the steps inside lay out as in the chat. -->
          <details class="group min-w-0 text-muted">
            <summary
              class="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-full border-[1.5px] border-dashed border-soft-line px-2.5 py-0.5 text-[0.85em] select-none hover:text-ink"
            >
              <span class="codicon codicon-checklist"></span>
              {part.steps.length}
              {part.steps.length === 1 ? 'step' : 'steps'}
              <span class="codicon codicon-chevron-right transition-transform group-open:rotate-90"></span>
            </summary>
            <div class="mt-3 flex flex-col gap-3 text-ink *:shrink-0">
              {#each part.steps as item, step (item.id)}{@render row(item, part.steps[step - 1])}{/each}
            </div>
          </details>
        {/if}
      {/each}
      {#if busy && last}
        {@const doing = running ? activity(turn.work) : 'Subagents at work'}
        <div class="flex min-w-0 flex-col gap-0.5 py-1" role="status" aria-label={waiting ? 'The agent waits for you' : 'The agent is working'}>
          <div class="flex items-center gap-2 text-[0.9em]">
            {#if waiting}
              <span class="size-2 shrink-0 rounded-full bg-orange"></span>
              <span class="font-semibold">Waiting for you</span>
            {:else}
              <span class="codicon codicon-loading codicon-modifier-spin text-indigo"></span>
              <span class="font-semibold">Working</span>
            {/if}
            <Elapsed started={turn.prompt?.started ?? null} ended={null} running />
          </div>
          {#if doing}
            <div class="truncate pl-6 text-[0.8em] text-muted" title={doing}>{doing}</div>
          {/if}
        </div>
      {/if}
    {/each}
  {:else}
    {#each items as item, index (item.id)}{@render row(item, items[index - 1])}{/each}
  {/if}

  {#each sending as message (message.id)}
    <!-- Sent, but the agent does not have it yet (e.g. a slow network): muted, so the send shows at once. -->
    <div class="flex max-w-[85%] flex-col items-end gap-0.5 self-end max-[640px]:max-w-[92%]" aria-busy="true">
      {#if message.text || !message.files?.length}
        <div
          class="wrap-anywhere max-w-full rounded-[18px] rounded-br-md border-[1.5px] border-dashed border-indigo bg-indigo-soft px-3.5 py-2 whitespace-pre-wrap text-ink"
        >
          {#if message.action}<span class="codicon codicon-chevron-right text-[11px]!"></span>{/if}
          {message.text}
        </div>
      {/if}
      {#if message.files?.length}
        <AttachedFiles files={message.files} id={message.id} />
      {/if}
      <span class="flex items-center gap-1 text-[0.72em] text-muted">
        <span class="codicon codicon-loading codicon-modifier-spin text-[11px]!"></span> Sending…
      </span>
    </div>
  {/each}

  {#if busy && !fold}
    <div class="flex items-center gap-1.5 py-1" aria-label="The agent is working">
      {#each ['bg-indigo', 'bg-pink', 'bg-yellow'] as color, index (color)}
        <span
          class="size-2 rounded-full border-[1.5px] border-line {color}"
          style="animation: cf-bounce 1.1s ease-in-out {index * 0.15}s infinite"
        ></span>
      {/each}
    </div>
  {/if}
</div>
