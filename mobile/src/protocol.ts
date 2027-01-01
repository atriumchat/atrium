import type { Message } from '../../web/src/types';
export type { Attachment, Bootstrap, CallState, Category, Channel, Dm, Friend, InboxItem, Message, MyInvite, MyStatus, Session, Upload, User, VoiceEntry } from '../../web/src/types';

export function parseMediaCookie(header: string | null): string | null {
  const value = header?.match(/(?:^|,\s*)gx_media=([^;,\s]+)/)?.[1];
  return value && /^[A-Za-z0-9_.-]+$/.test(value) ? `gx_media=${value}` : null;
}

export function normalizeServer(raw: string): string {
  const url = new URL(raw.includes('://') ? raw.trim() : `https://${raw.trim()}`);
  const local = ['localhost', '127.0.0.1', '10.0.2.2', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('server');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('https');
  return url.origin;
}

export function mergeMessages(current: Message[], incoming: Message[], limit = 500): Message[] {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id)).slice(0, limit);
}

export function historyPath(id: string, dm: boolean, oldest?: Message): string {
  const path = `/api/${dm ? 'dms' : 'channels'}/${encodeURIComponent(id)}/messages`;
  if (!oldest) return path;
  return `${path}?before=${oldest.createdAt}&beforeId=${encodeURIComponent(oldest.id)}`;
}

/** The latest page is authoritative after a reconnect. Reuse older pages only with a
 * shared boundary; preserve deliveries/edits and deletions made during this request. */
export function reconcileHistory(start: Message[], current: Message[], page: Message[], limit: number, older: boolean) {
  const original = new Map(start.map(m => [m.id, m]));
  const now = new Map(current.map(m => [m.id, m]));
  const ids = new Set(page.map(m => m.id));
  const boundary = page.at(-1);
  const keepOlder = !older && page.length === 50 && page.some(m => original.has(m.id));
  const arrived = current.filter(m => {
    if (older || original.get(m.id) !== m) return true;
    return keepOlder && boundary && !ids.has(m.id) &&
      (m.createdAt < boundary.createdAt || (m.createdAt === boundary.createdAt && m.id < boundary.id));
  });
  const snapshot = page.filter(m => !original.has(m.id) || now.has(m.id));
  return mergeMessages(snapshot, arrived, limit);
}
