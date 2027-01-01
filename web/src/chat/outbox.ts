import { useSyncExternalStore } from 'react';
import { sendMessage } from '../socket';
import { getSessionEpoch, useStore } from '../store';
import type { Upload } from '../types';
import { blockAutomaticReload } from '../updates';
import type { Gif } from './giphy';

export type PendingFile = { key: string; name: string; size: number; image?: boolean; preview?: string; upload?: Upload };

type Outgoing = {
  key: string;
  channel: string;
  text: string;
  content: string;
  files: PendingFile[];
  gif?: Gif;
  gifId?: string;
  stickerId?: string;
  answering?: string;
  delivery?: 'checking' | 'unknown' | 'failed';
};

// Every tab is on one server origin. Preserve unresolved sends over a reload for that account only.
// A reload never sends by itself: it restores a retry button with the original idempotency key.
const storageKey = (userId: string) => `atrium_outbox:${userId}`;
const queues = new Map<string, Promise<boolean>>();
const sending = new Map<string, Outgoing>();
const listeners = new Set<() => void>();

function restore(userId?: string): Outgoing[] {
  if (!userId) return [];
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey(userId)) ?? '[]');
    if (!Array.isArray(saved)) return [];
    return saved.filter((m) =>
      typeof m?.key === 'string' && typeof m.channel === 'string' && typeof m.text === 'string' &&
      typeof m.content === 'string' && Array.isArray(m.files) && m.files.every((f: PendingFile) => typeof f?.upload?.id === 'string'),
    ).map((m) => ({ ...m, delivery: m.delivery === 'failed' ? 'failed' : 'unknown' }));
  } catch {
    return [];
  }
}

let notices = restore(useStore.getState().me?.id);

function save() {
  const userId = useStore.getState().me?.id;
  if (!userId) return;
  const rows = [...sending.values(), ...notices.filter((m) => !sending.has(m.key))];
  try {
    if (rows.length) sessionStorage.setItem(storageKey(userId), JSON.stringify(rows));
    else sessionStorage.removeItem(storageKey(userId));
    blockAutomaticReload(false);
  } catch {
    blockAutomaticReload(rows.length > 0);
  }
}

function publish(next: Outgoing[]) {
  notices = next;
  save();
  listeners.forEach((listener) => listener());
}

useStore.subscribe((state, previous) => {
  if (state.me?.id === previous.me?.id) return;
  queues.clear();
  sending.clear();
  if (previous.me) {
    try {
      sessionStorage.removeItem(storageKey(previous.me.id));
      const prefix = `atrium_draft:${previous.me.id}:`;
      for (const key of Object.keys(sessionStorage)) if (key.startsWith(prefix)) sessionStorage.removeItem(key);
    } catch {
      // Storage disabled: the in-memory queue is still cleared.
    }
  }
  blockAutomaticReload(false);
  publish(restore(state.me?.id));
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useUnsent(channel: string) {
  return useSyncExternalStore(subscribe, () => notices).filter((m) => m.channel === channel);
}

export function dismissSend(key: string) {
  publish(notices.filter((m) => m.key !== key));
}

/** Per-conversation ordering, independent of whether the composer stays mounted. */
export function deliver(message: Outgoing): Promise<boolean> {
  const epoch = getSessionEpoch();
  const { channel, key } = message;
  if (sending.has(key)) return Promise.resolve(false);
  sending.set(key, { ...message, delivery: 'unknown' });
  dismissSend(key);
  const notice = (delivery: Outgoing['delivery']) => {
    publish([...notices.filter((m) => m.key !== key), { ...message, delivery }]);
  };
  const run = (queues.get(channel) ?? Promise.resolve()).then(async () => {
    if (epoch !== getSessionEpoch()) return false;
    let uncertain = false;
    let sent = false;
    try {
      sent = await sendMessage(channel, message.content, message.files.map((f) => f.upload!.id), message.answering,
        message.gif?.id ?? message.gifId, message.stickerId, key, (state) => {
          if (state === 'checking') notice(state);
          else uncertain = true;
        });
    } catch {
      uncertain = true;
    }
    if (epoch !== getSessionEpoch()) return false;
    sending.delete(key);
    if (queues.get(channel) === run) queues.delete(channel);
    if (sent) dismissSend(key);
    else notice(uncertain ? 'unknown' : 'failed');
    return sent;
  });
  queues.set(channel, run);
  return run;
}
