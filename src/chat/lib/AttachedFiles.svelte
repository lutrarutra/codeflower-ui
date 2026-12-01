<script lang="ts">
  // The files the user attached to a message, or uploaded when the agent asked:
  // images as thumbnails, text files with their first lines, the rest (and
  // folders) as chips. Each opens beside the chat.
  import type { Attachment } from '../../protocol/messages.ts';
  import { chatHost, type ChatHost } from './host.ts';
  import Thumbnail from './Thumbnail.svelte';
  import { fileKind, formatSize, isImage, kindIcon } from './files.ts';

  let { files, id }: { files: Attachment[]; id: string } = $props();

  const host = chatHost();
  const send: ChatHost['send'] = (message) => host.send(message);

  const image = (file: Attachment) => file.files === undefined && (isImage(file.path) || !!file.mimeType?.startsWith('image/'));
  const images = $derived(files.filter(image));
  const texts = $derived(files.filter((file) => !image(file) && file.snippet));
  const others = $derived(files.filter((file) => !image(file) && !file.snippet));
  const icon = (file: Attachment) => (file.files !== undefined ? 'folder' : kindIcon[fileKind(file.mimeType ?? '')]);
  const detail = (file: Attachment) =>
    file.files !== undefined
      ? `${file.files} ${file.files === 1 ? 'file' : 'files'}`
      : file.size !== undefined
        ? formatSize(file.size)
        : '';
  const open = (file: Attachment) => {
    if (file.files === undefined) send({ type: 'openFile', path: file.path });
  };
</script>

<div class="flex max-w-full flex-col items-end gap-1.5" aria-label="Attached files">
  {#if images.length}
    <div class="flex flex-wrap justify-end gap-1.5">
      {#each images as file (file.path)}
        <button
          type="button"
          class="flex w-36 min-w-0 flex-col overflow-hidden rounded-lg border-[1.5px] border-soft-line bg-white p-0 text-left hover:border-indigo"
          title="Open {file.path}"
          onclick={() => open(file)}
        >
          <Thumbnail path={file.path} key="{id}|{file.path}" height={110} alt={file.name} />
          <span class="truncate border-t-[1.5px] border-soft-line bg-card px-2 py-0.5 font-mono text-[0.72em] text-muted">{file.name}</span>
        </button>
      {/each}
    </div>
  {/if}
  {#each texts as file (file.path)}
    <button
      type="button"
      class="flex w-80 max-w-full min-w-0 flex-col overflow-hidden rounded-lg border-[1.5px] border-soft-line bg-card p-0 text-left hover:border-indigo"
      title="Open {file.path}"
      onclick={() => open(file)}
    >
      <span class="flex items-center gap-1.5 border-b-[1.5px] border-soft-line px-2 py-1 text-[0.78em]">
        <span class="codicon codicon-{icon(file)} shrink-0 text-muted"></span>
        <span class="min-w-0 flex-1 truncate font-mono">{file.name}</span>
        {#if detail(file)}<span class="shrink-0 text-muted">{detail(file)}</span>{/if}
      </span>
      <pre class="m-0 max-h-32 overflow-hidden px-2 py-1.5 font-mono text-[0.72em] leading-snug whitespace-pre text-muted">{file.snippet}</pre>
    </button>
  {/each}
  {#if others.length}
    <div class="flex flex-wrap justify-end gap-1.5">
      {#each others as file (file.path)}
        <button
          type="button"
          class="chip max-w-full min-w-0 {file.files !== undefined ? 'cursor-default' : ''}"
          title={file.path}
          onclick={() => open(file)}
        >
          <span class="codicon codicon-{icon(file)} shrink-0"></span>
          <span class="min-w-0 truncate font-mono">{file.name}</span>
          {#if detail(file)}<span class="shrink-0 text-muted">{detail(file)}</span>{/if}
        </button>
      {/each}
    </div>
  {/if}
</div>
