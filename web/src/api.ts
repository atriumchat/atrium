import { errorText, t, type Params } from './i18n';
import type { CustomEmoji, Sticker } from './types';
import type { Bootstrap, ChannelMutes, Channel, ChannelAccess, DeletedChannel, Dm, Friend, InboxItem, Message, MyInvite, MyStatus, Permission, Role, Session, Sound, SoundPatch, Upload, User, Category, DiscordPreview, EarlyAccess } from './types';

type ServerInfo = { serverName: string; serverIcon: string | null };
type RoleIn = { name: string; color: string | null; permissions: Permission[] };

const TOKEN_KEY = 'hangout_token';

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage unavailable (private mode): the session just won't survive a reload.
  }
}

export class ApiError extends Error {
  /** `message` is the server's Russian text (what old clients show); `code` lets us show our own translation. */
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public params?: Params,
  ) {
    super(code ? errorText(code, message, params) : message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });
  if (!res.ok) {
    let detail = t('err.http', { status: res.status });
    let code: string | undefined;
    let params: Params | undefined;
    try {
      const body = await res.json();
      if (typeof body.detail === 'string') detail = body.detail;
      else if (Array.isArray(body.detail)) detail = t('err.invalidFields');
      if (typeof body.code === 'string') code = body.code;
      params = body.params;
    } catch {
      // Non-JSON error body, keep the generic message.
    }
    throw new ApiError(res.status, detail, code, params);
  }
  return res.json() as Promise<T>;
}

const post = (body?: unknown): RequestInit => ({ method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });

function voiceDeadline(signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(15_000);
  return signal && AbortSignal.any ? AbortSignal.any([signal, timeout]) : timeout;
}

function historyQuery(before?: number, beforeId?: string) {
  if (before === undefined) return '';
  const params = new URLSearchParams({ before: String(before) });
  if (beforeId) params.set('beforeId', beforeId);
  return `?${params}`;
}

export type SearchHit = Pick<Message, 'id' | 'channelId' | 'userId' | 'content' | 'createdAt'> & { dm: number; fileCount: number };

export type UnreadMarker = { conversationId: string; first: string | null; token: string; count: number; mentions: number };

export const api = {
  markUnread: (id: string) => request<UnreadMarker>(`/api/messages/${encodeURIComponent(id)}/unread`, post()),
  pins: (channel: string) => request<Message[]>(`/api/channels/${encodeURIComponent(channel)}/pins`),
  setPin: (channel: string, id: string, pinned: boolean) => request<{ok: boolean}>(`/api/channels/${encodeURIComponent(channel)}/pins/${encodeURIComponent(id)}`, {method: 'PUT', body: JSON.stringify({ pinned })}),
  messageContext: (id: string) => request<Message[]>(`/api/messages/${encodeURIComponent(id)}/context`),
  searchMessages: (params: URLSearchParams, signal: AbortSignal) =>
    request<SearchHit[]>(`/api/messages/search?${params}`, { signal }),
  register: (invite: string, name: string, password: string) => request<Session>('/api/register', post({ invite, name, password })),
  login: (name: string, password: string) => request<Session>('/api/login', post({ name, password })),
  /** A public demo's way in (GUEST_MODE on the server): an account made on the spot, no form. */
  guest: () => request<Session>('/api/guest', post({})),
  updateMe: (bio: string) => request<User>('/api/me', { method: 'PATCH', body: JSON.stringify({ bio }) }),
  uploadAvatar: (file: File) =>
    request<User>('/api/me/avatar', { method: 'POST', body: file, headers: { 'Content-Type': file.type || 'application/octet-stream' } }),
  deleteAvatar: () => request<User>('/api/me/avatar', { method: 'DELETE' }),
  /** Pictures come back resized; any other file is kept as is and offered as a download. */
  upload: (file: File) =>
    request<Upload>(`/api/uploads?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      body: file,
      // Browsers report no type for HEIC: without one the server keeps the photo as a plain file.
      headers: { 'Content-Type': file.type || (/\.(heic|heif)$/i.test(file.name) ? 'image/heic' : 'application/octet-stream') },
    }),
  friends: () => request<Friend[]>('/api/friends', { signal: AbortSignal.timeout(15_000) }),
  addFriend: (name: string) => request<Friend[]>('/api/friends', post({ name })),
  acceptFriend: (userId: string) => request<Friend[]>(`/api/friends/${userId}/accept`, post()),
  removeFriend: (userId: string) => request<Friend[]>(`/api/friends/${userId}`, { method: 'DELETE' }),
  logout: () => request<{ ok: boolean }>('/api/logout', post()),
  /** Ends every token of this account, on all devices (tokens can't be revoked one by one). */
  logoutAll: () => request<{ ok: boolean }>('/api/logout-all', post()),
  myInvite: () => request<MyInvite>('/api/invite'),
  resetInvite: () => request<MyInvite>('/api/invite/reset', post()),
  checkInvite: (code: string) => request<{ inviter: string; left: number | null }>(`/api/invite/check/${encodeURIComponent(code)}`),
  dms: () => request<Dm[]>('/api/dms', { signal: AbortSignal.timeout(15_000) }),
  openDm: (userId: string) => request<Dm>('/api/dms', post({ userId })),
  createGroup: (userIds: string[]) => request<Dm>('/api/groups', post({ userIds })),
  addGroupMembers: (groupId: string, userIds: string[]) => request<Dm>(`/api/groups/${groupId}/members`, post({ userIds })),
  renameGroup: (groupId: string, name: string) => request<Dm>(`/api/groups/${groupId}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  leaveGroup: (groupId: string) => request<{ ok: boolean }>(`/api/groups/${groupId}/members/me`, { method: 'DELETE' }),
  dmMessages: (dmId: string, before?: number, beforeId?: string) =>
    request<Message[]>(`/api/dms/${dmId}/messages${historyQuery(before, beforeId)}`, { signal: AbortSignal.timeout(15_000) }),
  bootstrap: () => request<Bootstrap>('/api/bootstrap', { signal: AbortSignal.timeout(15_000) }),
  messages: (channelId: string, before?: number, beforeId?: string) =>
    request<Message[]>(`/api/channels/${channelId}/messages${historyQuery(before, beforeId)}`, { signal: AbortSignal.timeout(15_000) }),
  createChannel: (name: string, kind: Channel['kind'], categoryId?: string | null) =>
    request<Channel[]>('/api/channels', post({ name, kind, ...(categoryId ? { categoryId } : {}) })),
  createCategory: (name: string) => request<Category[]>('/api/categories', post({ name })),
  renameCategory: (id: string, name: string) => request<Category[]>(`/api/categories/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  deleteCategory: (id: string) => request<Category[]>(`/api/categories/${id}`, { method: 'DELETE' }),
  moveChannel: (id: string, categoryId: string | null) =>
    request<Channel[]>(`/api/channels/${id}/category`, { method: 'PUT', body: JSON.stringify({ categoryId }) }),
  discordPreview: (link: string) => request<DiscordPreview>('/api/import/discord/preview', post({ link })),
  discordImport: (link: string, skip: string[], replaceEmpty: boolean) =>
    request<{ channels: Channel[]; categories: Category[]; added: number; removed: number }>('/api/import/discord', post({ link, skip, replaceEmpty })),
  renameChannel: (id: string, name: string) =>
    request<Channel[]>(`/api/channels/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  reorderChannels: (ids: string[]) => request<Channel[]>('/api/channels/order', { method: 'PUT', body: JSON.stringify({ ids }) }),
  muteChannel: (id: string, muted: boolean, minutes?: number) =>
    request<ChannelMutes | string[]>(`/api/channels/${id}/mute?details=1`, {
      method: 'PUT', body: JSON.stringify({ muted, minutes }), signal: AbortSignal.timeout(10_000),
    }),
  deletedChannels: () => request<DeletedChannel[]>('/api/channels/deleted'),
  restoreChannel: (id: string) => request<Channel[]>(`/api/channels/${id}/restore`, { method: 'POST' }),
  deleteChannel: (id: string) => request<Channel[]>(`/api/channels/${id}`, { method: 'DELETE' }),
  setStatus: (status: MyStatus, text: string, minutes?: number) =>
    request<{ status: MyStatus; text: string; until: number | null }>('/api/me/status', {
      method: 'PATCH',
      body: JSON.stringify({ status, text, minutes }),
    }),
  changeName: (name: string, password: string) => request<User>('/api/me/name', { method: 'PATCH', body: JSON.stringify({ name, password }) }),
  changePassword: (current: string, next: string) => request<{ token: string }>('/api/me/password', post({ current, new: next })),
  makeRecoveryKey: (password: string) => request<{ key: string }>('/api/me/recovery-key', post({ password })),
  recover: (name: string, key: string, password: string) => request<Session>('/api/recover', post({ name, key, password })),
  /** Admin only: a one-time token for a new password for this person. A newer one replaces it. */
  makeResetLink: (userId: string) => request<{ token: string; expiresAt: number }>(`/api/users/${userId}/reset-link`, post()),
  removeUser: (userId: string) => request<User>(`/api/users/${userId}/remove`, post()),
  letBack: (userId: string) => request<User>(`/api/users/${userId}/removed`, { method: 'DELETE' }),
  createRole: (role: RoleIn) => request<Role[]>('/api/roles', post(role)),
  updateRole: (id: string, role: RoleIn) => request<Role[]>(`/api/roles/${id}`, { method: 'PUT', body: JSON.stringify(role) }),
  deleteRole: (id: string) => request<Role[]>(`/api/roles/${id}`, { method: 'DELETE' }),
  /** The roles one may move (below one's own), highest first. */
  reorderRoles: (ids: string[]) => request<Role[]>('/api/roles/order', { method: 'PUT', body: JSON.stringify({ ids }) }),
  setUserRoles: (userId: string, roleIds: string[]) => request<User>(`/api/users/${userId}/roles`, { method: 'PUT', body: JSON.stringify({ roleIds }) }),
  channelAccess: (id: string) => request<ChannelAccess>(`/api/channels/${id}/access`),
  setChannelAccess: (id: string, access: ChannelAccess) =>
    request<ChannelAccess>(`/api/channels/${id}/access`, { method: 'PUT', body: JSON.stringify(access) }),
  checkReset: (token: string) => request<{ name: string }>('/api/reset/check', post({ token })),
  reset: (token: string, password: string) => request<Session>('/api/reset', post({ token, password })),
  block: (userId: string) => request<string[]>(`/api/blocks/${userId}`, { method: 'PUT' }),
  unblock: (userId: string) => request<string[]>(`/api/blocks/${userId}`, { method: 'DELETE' }),
  setupStatus: () => request<{ needed: boolean; serverName: string; serverIcon: string | null; guest?: boolean }>('/api/setup'),
  setupCheck: (code: string) => request<{ ok: boolean }>('/api/setup/check', post({ code })),
  setup: (code: string, serverName: string, name: string, password: string) =>
    request<{ token: string; user: User }>('/api/setup', post({ code, serverName, name, password })),
  /** The server's icon and name, for its admin: raw image bytes, as for avatars. */
  uploadServerIcon: (image: Blob) =>
    request<ServerInfo>('/api/server/icon', { method: 'POST', body: image, headers: { 'Content-Type': image.type || 'application/octet-stream' } }),
  deleteServerIcon: () => request<ServerInfo>('/api/server/icon', { method: 'DELETE' }),
  renameServer: (name: string) => request<ServerInfo>('/api/server', { method: 'PATCH', body: JSON.stringify({ name }) }),
  setKlipyKey: (key: string) => request<{ klipyKey: string }>('/api/server/klipy', { method: 'PUT', body: JSON.stringify({ key }) }),
  uploadSticker: (file: File, fields: { name: string; emoji: string; description: string }) =>
    request<Sticker[]>(`/api/server/stickers?${new URLSearchParams(fields)}`, { method: 'POST', body: file, headers: { 'Content-Type': file.type || 'application/octet-stream' } }),
  setStickerActive: (id: string, active: boolean) =>
    request<Sticker[]>(`/api/server/stickers/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ active }) }),
  uploadEmoji: (name: string, file: File) =>
    request<CustomEmoji>(`/api/server/emoji/${encodeURIComponent(name)}`, { method: 'POST', body: file, headers: { 'Content-Type': file.type } }),
  setEmojiActive: (name: string, active: boolean) =>
    request<CustomEmoji>(`/api/server/emoji/${encodeURIComponent(name)}`, { method: 'PUT', body: JSON.stringify({ active }) }),
  /** Early access: pre-releases for this server, and the weekly numbers it sends (exactly these). */
  earlyAccess: () => request<EarlyAccess>('/api/server/early-access'),
  setEarlyAccess: (enabled: boolean) => request<EarlyAccess>('/api/server/early-access', { method: 'PUT', body: JSON.stringify({ enabled }) }),
  checkToken: (signal?: AbortSignal) => request<{ token: string; url: string }>('/api/check-token', { ...post(), signal: voiceDeadline(signal) }),
  markRead: (conversationId: string, at: number, marker?: string) => request<{ ok: boolean }>('/api/read', post({ conversationId, at, marker })),
  inbox: (before?: number, beforeId?: string) => request<InboxItem[]>(`/api/inbox${historyQuery(before, beforeId)}`, { signal: AbortSignal.timeout(15_000) }),
  callQuality: (report: Record<string, unknown>) => request<{ ok: boolean }>('/api/call-quality', { ...post(report), signal: AbortSignal.timeout(5000) }),
  voiceToken: (channelId: string, signal?: AbortSignal) => request<{ token: string; url: string }>('/api/voice-token', { ...post({ channelId }), signal: voiceDeadline(signal) }),
  /** Your soundboard clips; `volume`, the name/emoji and the kept part (ms) go as query params, the bytes as the body. */
  sounds: () => request<Sound[]>('/api/sounds'),
  uploadSound: (file: File, name: string, emoji: string, volume: number, startMs = 0, endMs = 0) =>
    request<Sound>(
      `/api/sounds?name=${encodeURIComponent(name)}&emoji=${encodeURIComponent(emoji)}&volume=${volume}` +
        (endMs > startMs ? `&start=${startMs}&end=${endMs}` : ''),
      {
        method: 'POST',
        body: file,
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
      },
    ),
  updateSound: (id: string, patch: SoundPatch) => request<Sound>(`/api/sounds/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteSound: (id: string) => request<{ ok: boolean }>(`/api/sounds/${id}`, { method: 'DELETE' }),
  /** Everyone's clips in a call you're in (the server checks that you are). */
  roomSounds: (channelId: string) => request<Sound[]>(`/api/voice/${channelId}/sounds`),
};
