// The page's secret: the app (or the sandbox, with --server) prints the page's
// address with it, `?key=…`. The page keeps it in its origin's storage and
// sends it as a bearer token, never as a cookie: browsers send cookies to every
// port of a host, so a server another program (a sandbox's agent, another
// user) runs on 127.0.0.1 would receive it. Storage is the origin's own, port
// included. Through the tunnel the page has no key: the connector
// authenticates the browser end to end. Opened without it (or with one the
// app no longer takes), the page asks for the link or the key.

const STORAGE = 'codeflower-key';

interface Place {
  location: { search: string; pathname: string; hash: string };
  history: { replaceState(data: unknown, unused: string, url: string): void };
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
}

let key: string | null = null;

/**
 * Takes the key out of the address (keeping the rest of the query, e.g.
 * quit=1 from the tray) into storage, and returns the key: the address's, or
 * the one kept from before.
 */
export function takePageKey(place: Place = { location, history, storage: safeStorage() }): string | null {
  const query = new URLSearchParams(place.location.search);
  const given = query.get('key');
  if (given) {
    query.delete('key');
    const rest = query.toString();
    place.history.replaceState(null, '', `${place.location.pathname}${rest ? `?${rest}` : ''}${place.location.hash}`);
    try {
      place.storage?.setItem(STORAGE, given);
    } catch {
      // Without storage the key lasts as long as the page.
    }
    key = given;
    return key;
  }
  try {
    key = place.storage?.getItem(STORAGE) ?? null;
  } catch {
    key = null;
  }
  return key;
}

/** The headers that authorize a request to the page's own app. */
export function keyHeaders(): Record<string, string> {
  return key ? { Authorization: `Bearer ${key}` } : {};
}

/** Whether the page started with a key (from its address or kept from before). */
export function hasPageKey(): boolean {
  return key !== null;
}

/**
 * The key in what the user pasted: the page's link (`?key=…`, from any host
 * and port, e.g. one forwarded with ssh -L), a sandbox's codeflower:// line
 * (`?token=…`, which is its page's key), or the key alone.
 */
export function keyFromInput(text: string): string {
  const trimmed = text.trim();
  const query = trimmed.match(/[?&](?:key|token)=([^&#\s]+)/);
  if (query) {
    try {
      return decodeURIComponent(query[1]);
    } catch {
      return query[1];
    }
  }
  return /^\S+$/.test(trimmed) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : '';
}

/** Keeps a key the user gave, as if the page had been opened with it. */
export function keepPageKey(given: string, storage: Pick<Storage, 'setItem'> | undefined = safeStorage()): void {
  try {
    storage?.setItem(STORAGE, given);
  } catch {
    // Without storage the key lasts as long as the page.
  }
  key = given;
}

function safeStorage(): Storage | undefined {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
}
