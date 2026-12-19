<script lang="ts">
  import Markdown from './Markdown.svelte';

  // The user's message in its bubble: markdown, its HTML shown as typed. A
  // long one (a pasted log or file) is cut to its first lines, faded out,
  // with a button that shows the rest.
  let { text, openFile }: { text: string; openFile?: (path: string) => void } = $props();

  /** Cut to this height, in ems, once the message is taller than CUT_FROM: never to hide a line or two. */
  const CUT_TO = 16;
  const CUT_FROM = 22;

  let body: HTMLElement | undefined = $state();
  let tall = $state(false);
  let open = $state(false);

  $effect(() => {
    if (!body) return;
    const element = body;
    const measure = () => {
      tall = element.scrollHeight > parseFloat(getComputedStyle(element).fontSize) * CUT_FROM;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  });
</script>

<div
  bind:this={body}
  class="user-text {tall && !open ? 'user-text-cut' : ''}"
  style:max-height={tall && !open ? `${CUT_TO}em` : undefined}
>
  <Markdown {text} {openFile} literalHtml />
</div>
{#if tall}
  <button
    type="button"
    class="mt-1 flex items-center gap-1 text-[0.85em] font-semibold opacity-85 hover:opacity-100"
    aria-expanded={open}
    onclick={() => (open = !open)}
  >
    <span class="codicon codicon-chevron-{open ? 'up' : 'down'} text-[12px]!"></span>
    {open ? 'Show less' : 'Show more'}
  </button>
{/if}
