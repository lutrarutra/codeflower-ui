<script lang="ts">
  // The agent asks the user for files (codeflower-upload): a dialog over the
  // chat with its message and links, where the user drops or chooses the
  // files; they go into the sandbox's attachments/ folder and the answer gives
  // the agent their paths. "Later" leaves a card in the chat that opens it again.
  import type { PendingPermission } from '../../protocol/messages.ts';
  import { droppedFiles, filesOfInput, type PickedFile } from '../../client/uploads.ts';
  import { chatHost, type ChatHost } from './host.ts';
  import { pendingOf, uploadAttachments, type ChatUploads, type PendingAttachment } from './attachments.ts';
  import { formatSize } from './files.ts';

  let { request, uploads }: { request: PendingPermission & { upload: NonNullable<PendingPermission['upload']> }; uploads: ChatUploads } = $props();

  const host = chatHost();
  const send: ChatHost['send'] = (message) => host.send(message);

  let dialog: HTMLDialogElement | undefined = $state();
  let open = $state(true);
  let chosen = $state<PendingAttachment[]>([]);
  let over = $state(false);
  let sending = $state<{ sent: number; total: number } | null>(null);
  let failed = $state('');
  let controller: AbortController | undefined;
  let fileInput: HTMLInputElement | undefined = $state();
  let folderInput: HTMLInputElement | undefined = $state();

  const ask = $derived(request.upload);
  const total = $derived(chosen.reduce((sum, item) => sum + item.size, 0));

  $effect(() => {
    if (open && dialog && !dialog.open) dialog.showModal();
    else if (!open && dialog?.open) dialog.close();
  });

  async function add(files: PickedFile[]): Promise<void> {
    failed = '';
    if (files.length) chosen = [...chosen, ...(await pendingOf(files))];
  }

  async function dropped(event: DragEvent): Promise<void> {
    event.preventDefault();
    over = false;
    if (!event.dataTransfer || sending) return;
    const files = droppedFiles(event.dataTransfer);
    try {
      await add(await files);
    } catch (error) {
      failed = error instanceof Error ? error.message : String(error);
    }
  }

  function picked(input: HTMLInputElement): void {
    try {
      void add(filesOfInput(input.files ?? []));
    } catch (error) {
      failed = error instanceof Error ? error.message : String(error);
    }
    input.value = '';
  }

  async function upload(): Promise<void> {
    if (!chosen.length || sending) return;
    failed = '';
    controller = new AbortController();
    sending = { sent: 0, total };
    try {
      const uploaded = await uploadAttachments(uploads, chosen, (sent, all) => (sending = { sent, total: all }), controller.signal);
      send({ type: 'permissionResponse', requestId: request.requestId, optionId: 'upload', uploaded });
    } catch (error) {
      failed = controller.signal.aborted ? '' : `The upload failed: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      sending = null;
      controller = undefined;
    }
  }

  function decline(): void {
    controller?.abort();
    send({ type: 'permissionResponse', requestId: request.requestId, optionId: 'decline' });
  }
</script>

{#snippet body()}
  <div class="flex items-center gap-2">
    <span class="codicon codicon-cloud-upload text-indigo"></span>
    <span class="eyebrow text-muted">{ask.folder ? 'The agent asks for a folder' : 'The agent asks for files'}</span>
  </div>
  <p class="m-0 whitespace-pre-wrap">{ask.message}</p>
  {#if ask.urls.length}
    <div class="flex flex-col gap-1">
      <span class="text-[0.85em] text-muted">Download {ask.urls.length === 1 ? 'it' : 'them'} on your computer from:</span>
      {#each ask.urls as url (url)}
        <a class="link truncate font-mono text-[0.85em]" href={url} target="_blank" rel="noopener noreferrer" title={url}>
          <span class="codicon codicon-link-external text-[11px]!"></span> {url}
        </a>
      {/each}
    </div>
  {/if}
{/snippet}

<dialog
  bind:this={dialog}
  class="m-auto w-full max-w-[min(34rem,calc(100vw-2rem))] border-none bg-transparent p-0 text-ink backdrop:bg-black/35"
  aria-label="Upload files for the agent"
  onclose={() => (open = false)}
>
  <div class="card flex flex-col gap-3 p-5">
    {@render body()}
    <div
      class="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-5 text-center {over ? 'border-indigo bg-indigo/10' : 'border-soft-line'}"
      role="region"
      aria-label="Drop files here"
      ondragover={(event) => {
        if (!event.dataTransfer?.types.includes('Files')) return;
        event.preventDefault();
        over = true;
      }}
      ondragleave={() => (over = false)}
      ondrop={dropped}
    >
      <span class="codicon codicon-files text-[22px]! text-muted"></span>
      <span class="text-[0.9em] text-muted">Drop {ask.folder ? 'the folder' : 'files'} here, or</span>
      <div class="flex flex-wrap justify-center gap-2">
        {#if !ask.folder}
          <button type="button" class="pill pill-small" disabled={!!sending} onclick={() => fileInput?.click()}>
            <span class="codicon codicon-file-add"></span> Choose files…
          </button>
        {/if}
        <button type="button" class="pill pill-small" disabled={!!sending} onclick={() => folderInput?.click()}>
          <span class="codicon codicon-folder"></span> Choose a folder…
        </button>
      </div>
      <input bind:this={fileInput} type="file" multiple hidden onchange={(event) => picked(event.currentTarget)} />
      <input bind:this={folderInput} type="file" webkitdirectory hidden onchange={(event) => picked(event.currentTarget)} />
    </div>
    {#if chosen.length}
      <ul class="m-0 flex list-none flex-col gap-1 p-0">
        {#each chosen as item (item.id)}
          <li class="flex items-center gap-2 text-[0.9em]">
            <span class="codicon codicon-{item.folder ? 'folder' : 'file'} text-muted"></span>
            <span class="min-w-0 flex-1 truncate font-mono">{item.name}</span>
            <span class="shrink-0 text-[0.85em] text-muted">
              {item.folder ? `${item.files.length} files · ` : ''}{formatSize(item.size)}
            </span>
            <button
              type="button"
              class="grid size-6 place-items-center rounded-md text-muted hover:bg-soft-line hover:text-ink"
              aria-label="Remove {item.name}"
              disabled={!!sending}
              onclick={() => (chosen = chosen.filter((other) => other !== item))}
            >
              <span class="codicon codicon-close"></span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if sending}
      <div class="flex items-center gap-2 text-[0.85em] text-muted" aria-live="polite">
        <progress class="h-1.5 flex-1" max={sending.total || 1} value={sending.sent}></progress>
        {formatSize(sending.sent)} of {formatSize(sending.total)}
      </div>
    {/if}
    {#if failed}<p class="m-0 text-[0.9em] text-red">{failed}</p>{/if}
    <p class="m-0 text-[0.8em] text-muted">They go into <span class="font-mono">attachments/</span> in the workspace, where the agent reads them.</p>
    <footer class="flex flex-wrap items-center gap-2">
      <button type="button" class="link" onclick={decline}>Decline</button>
      <span class="flex-1"></span>
      <button type="button" class="pill" onclick={() => (open = false)}>Later</button>
      <button type="button" class="pill pill-primary" disabled={!chosen.length || !!sending} onclick={upload}>
        <span class="codicon codicon-cloud-upload"></span>
        Upload{chosen.length ? ` ${chosen.reduce((count, item) => count + item.files.length, 0)}` : ''}
      </button>
    </footer>
  </div>
</dialog>

{#if !open}
  <div class="card mx-4 mb-3 flex flex-col gap-2.5 bg-yellow-soft! px-4 py-3">
    {@render body()}
    <div class="flex flex-wrap items-center gap-2 pt-1">
      <button type="button" class="pill pill-primary" onclick={() => (open = true)}>
        <span class="codicon codicon-cloud-upload"></span> Choose {ask.folder ? 'the folder' : 'files'}…
      </button>
      <button type="button" class="link ml-auto" onclick={decline}>Decline</button>
    </div>
  </div>
{/if}
