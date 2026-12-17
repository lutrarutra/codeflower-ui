<script lang="ts">
  // The page's own app refused it: opened without its key (only host and port), or with one the app
  // no longer takes (the client was started again). The user pastes the link, or only its key, and
  // the page checks it with the app before keeping it; a link with another host or port works too,
  // e.g. the one a sandbox printed on a cluster, opened here through ssh -L.
  import { app } from './lib/app.svelte.ts';
  import { hasPageKey, keepPageKey, keyFromInput } from './lib/pageKey.ts';

  const missing = !hasPageKey();
  let text = $state('');
  let error = $state('');
  let checking = $state(false);

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const key = keyFromInput(text);
    if (!key) {
      error = 'Paste the whole link, which ends in ?key=…, or only the key.';
      return;
    }
    checking = true;
    error = '';
    try {
      const response = await fetch('./api/system', { headers: { Authorization: `Bearer ${key}` } });
      if (response.status === 403) {
        error = 'That is not this page’s key: it may belong to another sandbox, or to an earlier run.';
      } else if (!response.ok) {
        error = `The app answered ${response.status}; try again.`;
      } else {
        keepPageKey(key);
        app.begin();
      }
    } catch {
      error = 'The app did not answer; is it still running?';
    } finally {
      checking = false;
    }
  }
</script>

<main class="grid h-full place-items-center p-8">
  <div class="flex w-full max-w-lg flex-col gap-4">
    <h1 class="m-0 font-display text-2xl font-medium">{missing ? 'This page needs its key' : 'This page’s key no longer works'}</h1>
    <p class="m-0">
      {#if missing}
        The address has only the host and port. Open the whole link that was printed when the sandbox, or
        <code>codeflower client</code>, started: it ends in <code>?key=…</code>.
      {:else}
        The key this browser kept is not the one the app takes now, e.g. because it was started again. Open the
        link it printed when it started: it ends in <code>?key=…</code>.
      {/if}
    </p>
    <form class="flex flex-col gap-2" onsubmit={submit}>
      <label class="text-[0.9em] text-muted" for="page-key">Or paste that link, or only its key, here:</label>
      <div class="flex gap-2">
        <!-- svelte-ignore a11y_autofocus -->
        <input
          id="page-key"
          class="field min-w-0 flex-1 font-mono"
          type="password"
          autocomplete="off"
          spellcheck="false"
          placeholder="http://127.0.0.1:7720/?key=…"
          bind:value={text}
          autofocus
        />
        <button class="pill pill-primary" type="submit" disabled={checking || !text.trim()}>{checking ? 'Checking…' : 'Open'}</button>
      </div>
      {#if error}<p class="m-0 text-[0.9em] text-red" role="alert">{error}</p>{/if}
    </form>
    <p class="m-0 text-[0.9em] text-muted">
      A link with another host or port is fine, e.g. one printed on a cluster that you opened here through
      <code>ssh -L</code>: only its key is used. Running <code>codeflower client</code> again opens its page with
      the key.
    </p>
  </div>
</main>
