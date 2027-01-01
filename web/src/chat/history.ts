import { api } from '../api';
import { compareMessages, getSessionEpoch, mergeMessages, readMessagePage, setHasMore, useStore } from '../store';

const inFlight = new Map<string, Promise<void>>();

/**
 * Load a conversation's latest messages once, sharing the request between whoever asks first — the open
 * chat, a hover over its row, or the background warm-up — so opening a chat shows it right away.
 */
export function ensureHistory(id: string, kind: 'channel' | 'dm', { quiet = false } = {}): Promise<void> {
  if (useStore.getState().hasMore[id] !== undefined) return Promise.resolve();
  const epoch = getSessionEpoch();
  const key = `${epoch}:${id}`;
  let job = inFlight.get(key);
  if (!job) {
    job = readMessagePage(id, () => kind === 'dm' ? api.dmMessages(id) : api.messages(id))
      .then(({ list, hasMore }) => {
        if (epoch !== getSessionEpoch() || inFlight.get(key) !== job) return;
        mergeMessages(id, list);
        setHasMore(id, hasMore);
      })
      .finally(() => { if (inFlight.get(key) === job) inFlight.delete(key); });
    inFlight.set(key, job);
  }
  return quiet ? job.catch(() => undefined) : job;
}

/** Warm only a bounded set of likely destinations. The rest load on hover or selection. */
export async function warmUpHistory() {
  const epoch = getSessionEpoch();
  const { dms, channels, selectedChannelId, unread } = useStore.getState();
  const queue: [string, 'channel' | 'dm'][] = [
    ...dms.slice(0, 3).map((d) => [d.id, 'dm'] as [string, 'dm']),
    ...channels.filter((c) => c.kind === 'text' && (c.id === selectedChannelId || unread[c.id]))
      .slice(0, 3).map((c) => [c.id, 'channel'] as [string, 'channel']),
  ];
  for (const [id, kind] of queue) {
    if (epoch !== getSessionEpoch() || document.hidden || useStore.getState().voiceStatus !== 'idle') return;
    await ensureHistory(id, kind, { quiet: true });
  }
}

/**
 * After a reconnect: the newest page of a loaded conversation again, for whatever was sent, edited or deleted
 * while we were offline. Older pages already loaded stay, unless more than a page was missed, in which case
 * the list restarts from the newest page so it never has a hole in the middle.
 */
const newest = new Map<string, symbol>();

export async function refreshNewest(id: string, kind: 'channel' | 'dm', beforeDisconnect?: string) {
  const epoch = getSessionEpoch();
  const ticket = Symbol();
  newest.set(id, ticket);
  inFlight.delete(`${epoch}:${id}`);
  if (useStore.getState().searchContext?.conversation === id) useStore.setState({ searchContext: null });
  const known = new Set((useStore.getState().messages[id] ?? []).map((m) => m.id));
  const result = await readMessagePage(id, () => kind === 'dm' ? api.dmMessages(id) : api.messages(id)).catch((error) => {
    if (newest.get(id) === ticket) newest.delete(id);
    throw error;
  });
  if (newest.get(id) !== ticket) return;
  newest.delete(id);
  if (epoch !== getSessionEpoch()) return;
  const { list: page, hasMore } = result;
  const first = page[0];
  useStore.setState((s) => {
    const have = s.messages[id] ?? [];
    // Nothing left on the server: keep only what arrived over the socket while we were asking.
    if (!first) return { messages: { ...s.messages, [id]: have.filter((m) => !known.has(m.id)) }, hasMore: { ...s.hasMore, [id]: false } };
    const keepOlder = hasMore && page.some((m) => beforeDisconnect === undefined ? known.has(m.id) : m.id === beforeDisconnect);
    // Only ids unknown at request start arrived while it was in flight; known ids may have been deleted.
    const inPage = new Set(page.map((m) => m.id));
    const kept = have.filter((m) => !inPage.has(m.id) && (!known.has(m.id) || (keepOlder && compareMessages(m, first) < 0)));
    return {
      messages: { ...s.messages, [id]: [...kept, ...page].sort(compareMessages) },
      hasMore: { ...s.hasMore, [id]: keepOlder ? (s.hasMore[id] ?? true) : hasMore },
    };
  });
}

/** Forget a conversation's messages, so they're fetched fresh the next time it's opened. */
export function invalidateHistory(id: string) {
  newest.delete(id);
  inFlight.delete(`${getSessionEpoch()}:${id}`);
  useStore.setState((s) => {
    const { [id]: _messages, ...messages } = s.messages;
    const { [id]: _more, ...hasMore } = s.hasMore;
    return { messages, hasMore };
  });
}
