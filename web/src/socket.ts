import { io, type Socket } from 'socket.io-client';
import type { CallState, ChannelMutes, Channel, CustomEmoji, Message, MyStatus, Permission, Reaction, Role, Sticker, User, VoiceEntry, Category } from './types';
import { api, ApiError, setToken } from './api';
import { desktop } from './desktop';
import { errorText, t } from './i18n';
import {
  applyUnreadMarker, forgetUnreadMarker, addUser, channelMuted, channelMuteState,
  getSessionEpoch,
  initStore,
  dmTitle,
  isDmId,
  markTyping,
  mergeMessages,
  openConversationId,
  pageActive,
  patchMessage,
  receiveMessage,
  readMessagePage,
  removeMessage,
  refreshDms,
  refreshFriends,
  setChannels,
  showError,
  useStore,
  voiceMembers,
} from './store';
import { playSound } from './voice/sounds';
import { leaveVoice } from './voice/voice';
import { initSoundboard, onSoundPlayed, onSoundStopped, stopCallSounds, type SoundPlayedEvent, type SoundStoppedEvent } from './voice/soundboard';
import { checkSiteUpdate } from './updates';
import { plainText } from './ui/Markdown';
import { invalidateHistory, refreshNewest } from './chat/history';

let socket: Socket | null = null;

/*
 * Read marks. Whenever a conversation's unread count drops to zero (it was opened or marked read) or a message
 * lands in the one on screen, the server hears how far we've read, so every device shows the same counts.
 * Only while the person can see the page (pageActive): a hidden or unfocused window reads nothing, and the
 * mark goes out once it's back in front. They go over the socket, at most one per conversation every 2.5 s
 * (the last one always follows), so a busy chat doesn't turn into a request per message.
 */
const READ_GAP = 2500;
/** The furthest mark sent (or on its way) per conversation; also raised by read:state from other devices. */
const sentRead: Record<string, number> = {};
const queuedRead: Record<string, number> = {};
const lastReadSend: Record<string, number> = {};
const readTimers: Record<string, ReturnType<typeof setTimeout>> = {};

function latestAt(conversationId: string) {
  return useStore.getState().messages[conversationId]?.at(-1)?.createdAt ?? Date.now();
}

function sendRead(conversationId: string, at: number) {
  if (useStore.getState().manualUnread[conversationId]) return;
  if ((sentRead[conversationId] ?? 0) >= at) return;
  queuedRead[conversationId] = Math.max(queuedRead[conversationId] ?? 0, at);
  if (readTimers[conversationId]) return;
  const wait = (lastReadSend[conversationId] ?? 0) + READ_GAP - Date.now();
  if (wait <= 0) flushRead(conversationId);
  else readTimers[conversationId] = setTimeout(() => flushRead(conversationId), wait);
}

function flushRead(conversationId: string) {
  delete readTimers[conversationId];
  const at = queuedRead[conversationId];
  delete queuedRead[conversationId];
  if (at === undefined || (sentRead[conversationId] ?? 0) >= at) return;
  sentRead[conversationId] = at;
  lastReadSend[conversationId] = Date.now();
  // Failed: forget it, so the next chance to send tries again.
  const failed = () => {
    if (sentRead[conversationId] === at) delete sentRead[conversationId];
  };
  if (socket?.connected) {
    socket
      .timeout(10_000)
      .emitWithAck('read', { conversationId, at })
      .then((res: { ok?: boolean } | undefined) => !res?.ok && failed(), failed);
  } else {
    api.markRead(conversationId, at).catch(failed);
  }
}

// Counts straight from the server (after a reconnect) aren't something we read here: nothing to send back.
let serverCounts = false;

useStore.subscribe((s, prev) => {
  if (s.me?.id !== prev.me?.id) return;
  if (!serverCounts) for (const [id, n] of Object.entries(prev.unread)) if (n > 0 && !s.unread[id]) sendRead(id, latestAt(id));
  const open = openConversationId(s);
  if (open && open !== openConversationId(prev) && pageActive()) sendRead(open, latestAt(open));
  // Mentions are part of the unread messages: read the conversation and its red badge goes too.
  const stale = Object.keys(s.mentions).filter((id) => s.mentions[id] > 0 && !s.unread[id]);
  if (stale.length) useStore.setState({ mentions: { ...s.mentions, ...Object.fromEntries(stale.map((id) => [id, 0])) } });
});

/** The window is back in front: what's on screen has now been read. */
function readOpenConversation() {
  const open = openConversationId();
  if (!open || !pageActive() || useStore.getState().manualUnread[open]) return;
  // Clearing the count sends the mark (above); with nothing counted, just catch the mark up.
  if (useStore.getState().unread[open]) useStore.setState((s) => ({ unread: { ...s.unread, [open]: 0 } }));
  else sendRead(open, latestAt(open));
}

if (typeof window !== 'undefined') {
  window.addEventListener('focus', readOpenConversation);
  document.addEventListener('visibilitychange', readOpenConversation);
}

// A new transport invalidates every outstanding attempt on the old one. A single
// temporary failure must not leave the UI connected with a stale conversation.
let everConnected = false;
let syncGeneration = 0;
let catchUpTimer: ReturnType<typeof setTimeout> | null = null;
const lastBeforeDrop = new Map<string, string>();

function cancelCatchUp() {
  syncGeneration++;
  if (catchUpTimer) clearTimeout(catchUpTimer);
  catchUpTimer = null;
}

function scheduleCatchUp(attempt = 0, immediate = false) {
  cancelCatchUp();
  const generation = syncGeneration;
  useStore.setState({ syncStatus: 'syncing' });
  const delay = attempt ? 500 * 2 ** (attempt - 1) + Math.random() * 300 : Math.random() * 1500;
  catchUpTimer = setTimeout(() => {
    catchUpTimer = null;
    if (!socket?.connected || generation !== syncGeneration) return;
    void catchUp(generation).catch((error) => {
      if (generation !== syncGeneration || !socket?.connected) return;
      if (error instanceof ApiError && error.status === 401 && Date.now() > ignoreAuthErrorsUntil) {
        unauthorized();
        return;
      }
      if (attempt < 4) scheduleCatchUp(attempt + 1);
      else useStore.setState({ syncStatus: 'failed' });
    });
  }, immediate ? 0 : delay);
}

export function retrySync() {
  if (!socket?.connected) socket?.connect();
  else {
    scheduleCatchUp(0, true);
    announceVoice(true);
  }
}

async function catchUp(generation = syncGeneration) {
  const epoch = getSessionEpoch();
  const current = () => epoch === getSessionEpoch() && generation === syncGeneration;
  const data = await api.bootstrap();
  if (!current()) return;
  try {
    serverCounts = true;
    initStore(data);
  } finally {
    serverCounts = false;
  }
  await Promise.all([refreshFriends(true), refreshDms(true)]);
  if (!current()) return;
  const { voiceChannelId, channels, dms } = useStore.getState();
  if (voiceChannelId && !channels.some((c) => c.id === voiceChannelId) && !dms.some((d) => d.id === voiceChannelId)) {
    void leaveVoice({ silent: true });
  }
  const open = openConversationId();
  const { hasMore } = useStore.getState();
  for (const id of Object.keys(hasMore)) if (id !== open) invalidateHistory(id);
  if (open) await refreshNewest(open, isDmId(open) ? 'dm' : 'channel', lastBeforeDrop.get(open));
  if (!current()) return;
  lastBeforeDrop.clear();
  useStore.setState({ syncStatus: 'online' });
  readOpenConversation();
}

let voiceAnnouncement = 0;
let announceTimer: ReturnType<typeof setTimeout> | null = null;

function cancelAnnouncement() {
  voiceAnnouncement++;
  if (announceTimer) clearTimeout(announceTimer);
  announceTimer = null;
}

/** Reconcile voice membership on the current socket. A reconnect must never restart DM ringing. */
export function announceVoice(resume = false) {
  cancelAnnouncement();
  const client = socket;
  const { room, voiceChannelId } = useStore.getState();
  if (!client?.connected || !room || !voiceChannelId) return;
  const generation = voiceAnnouncement;
  const current = () => generation === voiceAnnouncement && client === socket && client.connected && useStore.getState().room === room;
  async function send(attempt: number) {
    if (!client || !current()) return;
    const { muted, deafened, screenSharing: screen, cameraOn: video } = useStore.getState();
    let retry = 500 * 2 ** attempt;
    try {
      const ack = await client.timeout(5000).emitWithAck('voice:join', { channelId: voiceChannelId, muted, deafened, video, screen, resume });
      if (!current() || ack?.ok || ack?.code === 'superseded') return;
      if (ack == null) {
        // Earlier servers accept joins but ignore the video/screen fields.
        const now = useStore.getState();
        client.emit('voice:update', { screen: now.screenSharing, video: now.cameraOn });
        return;
      }
      if (ack.code === 'noCall') {
        void leaveVoice({ silent: true });
        showError(errorText(ack.code, ack.error));
        return;
      }
      if (Number.isFinite(ack.retryAfter)) retry = Math.max(retry, Math.min(15_000, ack.retryAfter * 1000));
    } catch {
      if (!current()) return;
    }
    if (attempt >= 3) {
      useStore.setState({ syncStatus: 'failed' });
      return;
    }
    announceTimer = setTimeout(() => void send(attempt + 1), retry + Math.random() * 250);
  }
  void send(0);
}

export function getSocket() {
  return socket;
}

let unauthorized: () => void = () => {};
// While a password change is on its way the server drops our socket (the old token just died); that refusal
// mustn't sign us out, the new token is coming.
let ignoreAuthErrorsUntil = 0;

/** Call before changing the password. */
export function expectNewToken() {
  ignoreAuthErrorsUntil = Date.now() + 15_000;
}

/** The fresh token after a password change: keep it and reconnect with it. */
export function switchToken(token: string) {
  setToken(token);
  ignoreAuthErrorsUntil = 0;
  connectSocket(token, unauthorized);
}

/** Mute suppresses both sounds. Read state and visual mentions are handled separately. */
export function messageSound(message: Message, isOpen: boolean, hidden = document.hidden) {
  const state = useStore.getState();
  const me = state.me?.id;
  if (!me || state.myStatus === 'dnd' || message.userId === me || (isOpen && !hidden)) return null;
  if (!message.dm && channelMuted(message.channelId, state)) return null;
  return message.mentionsAll || message.mentions?.includes(me) ? 'mention' : 'message';
}

export function connectSocket(token: string, onUnauthorized: () => void) {
  unauthorized = onUnauthorized;
  // Starts watching calls for the sounds to preload; only the first connect actually registers it.
  initSoundboard();
  socket?.disconnect();
  socket = io({ path: '/socket.io', auth: { token } });

  socket.on('connect', () => {
    if (everConnected) scheduleCatchUp();
    else {
      useStore.setState({ syncStatus: 'online' });
      void refreshFriends();
      void refreshDms();
    }
    everConnected = true;
    void checkSiteUpdate();
    announceVoice(true);
  });

  // Calls may end while we're offline. Preserve active WebRTC media until the
  // refreshed account/room data or the media transport tells us to leave.
  socket.on('disconnect', () => {
    cancelAnnouncement();
    cancelCatchUp();
    const { messages } = useStore.getState();
    for (const [id, list] of Object.entries(messages)) {
      const latest = list.at(-1);
      if (latest && !lastBeforeDrop.has(id)) lastBeforeDrop.set(id, latest.id);
    }
    useStore.setState({ calls: {}, online: [], syncStatus: 'offline' });
    stopCallSounds();
  });

  socket.on('connect_error', (err) => {
    useStore.setState({ syncStatus: 'offline' });
    if (err.message === 'unauthorized' && Date.now() > ignoreAuthErrorsUntil) onUnauthorized();
  });
  socket.on('session:ended', () => {
    void leaveVoice({ silent: true });
    if (Date.now() > ignoreAuthErrorsUntil) onUnauthorized();
  });
  socket.on('voice:ended', ({ channelId }: { channelId: string }) => {
    if (useStore.getState().voiceChannelId === channelId) void leaveVoice({ silent: true });
  });

  socket.on('presence', (online: string[]) => useStore.setState({ online }));
  socket.on('categories', (categories: Category[]) => useStore.setState({ categories }));
  socket.on('channels', (channels: Channel[]) => {
    setChannels(channels);
    // The voice room you're in was deleted: hang up.
    const { voiceChannelId } = useStore.getState();
    if (voiceChannelId && !isDmId(voiceChannelId) && !channels.some((c) => c.id === voiceChannelId)) leaveVoice();
  });
  // An admin renamed the server or changed its icon.
  socket.on('server:updated', ({ serverName, serverIcon }: { serverName: string; serverIcon: string | null }) =>
    useStore.setState({ serverName, serverIcon }),
  );
  socket.on('klipy:updated', ({ klipyKey }: { klipyKey: string }) => useStore.setState({ klipyKey }));
  socket.on('stickers:updated', (stickers: Sticker[]) => useStore.setState({ stickers }));
  socket.on('emoji:updated', (customEmoji: CustomEmoji) => useStore.setState({ customEmoji }));
  // Roles changed (names, colours, order), or what you may do did.
  socket.on('roles', (roles: Role[]) => useStore.setState({ roles }));
  socket.on('me:access', ({ permissions, canManageChannels }: { permissions: Permission[]; canManageChannels: boolean }) =>
    useStore.setState({ permissions, canManageChannels }),
  );
  socket.on('channels:muted', (mutedChannels: string[], timing?: Omit<ChannelMutes, 'mutedChannels'>) =>
    useStore.setState(channelMuteState({ mutedChannels, ...timing })));
  socket.on('user:new', (user: User) => addUser(user));
  socket.on('user:updated', (user: User) => {
    addUser(user);
    if (useStore.getState().me?.id === user.id) useStore.setState({ me: user });
  });
  socket.on('friends:changed', () => refreshFriends());
  socket.on('dms:changed', () => refreshDms());
  socket.on('invite:used', () => useStore.setState((s) => ({ inviteVersion: s.inviteVersion + 1 })));

  socket.on('call:state', (call: CallState) => {
    const { me, voiceChannelId, voiceStatus, calls, dms } = useStore.getState();
    // Join/leave cues for the call we're in, like in voice rooms.
    if (me && voiceChannelId === call.dmId && voiceStatus === 'connected') {
      const others = (c?: CallState) => new Set((c?.participants ?? []).map((p) => p.userId).filter((id) => id !== me.id));
      const before = others(calls[call.dmId]);
      const after = others(call);
      if ([...after].some((id) => !before.has(id))) playSound('join');
      else if ([...before].some((id) => !after.has(id))) playSound('leave');
    }
    useStore.setState((s) => {
      const next = { ...s.calls };
      if (call.participants.length > 0) next[call.dmId] = call;
      else delete next[call.dmId];
      return { calls: next };
    });
    // A call from a group we haven't loaded yet (just added to it).
    if (!dms.some((d) => d.id === call.dmId)) refreshDms();
  });
  socket.on('typing', ({ channelId, userId }: { channelId: string; userId: string }) => markTyping(channelId, userId));

  socket.on('message:new', (message: Message) => {
    const { me } = useStore.getState();
    const isOpen = message.channelId === openConversationId();
    receiveMessage(message);
    if (isOpen && message.userId !== me?.id && pageActive()) sendRead(message.channelId, message.createdAt);
    const quiet = useStore.getState().myStatus === 'dnd';
    const sound = messageSound(message, isOpen);
    if (sound) playSound(sound);
    // Desktop app, window in the background: a system notification for personal messages (not channel chatter).
    if (!quiet && desktop && message.dm && message.userId !== me?.id && (document.hidden || !document.hasFocus())) {
      const s = useStore.getState();
      const dm = s.dms.find((d) => d.id === message.channelId);
      const author = s.users[message.userId]?.name ?? t('common.notify.someone');
      const title = dm?.kind === 'group' ? `${author} · ${dmTitle(dm, s.users, me?.id)}` : author;
      const images = message.attachments.length;
      desktop.notify(title, plainText(message.content, s.users) || (images > 1 ? t('common.notify.images', { n: images }) : t('common.notify.attachment')), message.channelId);
    }
  });

  // Read on another tab or device.
  socket.on('unread:marker', applyUnreadMarker);
  socket.on('pins:changed', ({ channelId, id, pinned }: {channelId: string; id: string; pinned: boolean}) => {
    patchMessage(channelId, id, {pinned});
    window.dispatchEvent(new CustomEvent('atrium:pins', {detail: channelId}));
  });
  socket.on('read:state', ({ conversationId, at, marker }: { conversationId: string; at: number; marker?: string }) => {
    const state = useStore.getState();
    if (state.manualUnread[conversationId] && state.manualUnread[conversationId] !== marker) return;
    if (marker) forgetUnreadMarker(conversationId, marker);
    if (state.messages[conversationId]?.some(m => m.createdAt > at && m.userId !== state.me?.id)) return;
    sentRead[conversationId] = Math.max(sentRead[conversationId] ?? 0, at);
    useStore.setState((s) => ({ unread: { ...s.unread, [conversationId]: 0 }, mentions: { ...s.mentions, [conversationId]: 0 } }));
  });
  socket.on('blocks', (blocked: string[]) => useStore.setState({ blocked }));
  socket.on('me:status', ({ status, text, until }: { status: MyStatus; text: string; until?: number | null }) =>
    useStore.setState({ myStatus: status, myStatusText: text, myStatusUntil: until ?? null }),
  );
  socket.on('message:updated', (message: Message) => patchMessage(message.channelId, message.id, message));
  socket.on('message:deleted', ({ id, channelId }: { id: string; channelId: string }) => {
    const state = useStore.getState();
    removeMessage(channelId, id);
    if (state.firstUnread[channelId] === id) {
      const epoch = getSessionEpoch();
      void api.bootstrap().then(data => {
        const current = useStore.getState();
        if (epoch !== getSessionEpoch() || current.firstUnread[channelId] !== id ||
            current.manualUnread[channelId] !== state.manualUnread[channelId]) return;
        const firstUnread = {...current.firstUnread};
        const next = data.firstUnread?.[channelId];
        if (next) firstUnread[channelId] = next;
        else delete firstUnread[channelId];
        serverCounts = true;
        try {
          useStore.setState({ firstUnread, unread: {...current.unread, [channelId]: data.unread[channelId] ?? 0},
            mentions: {...current.mentions, [channelId]: data.mentions[channelId] ?? 0} });
        } finally { serverCounts = false; }
      }).catch(() => undefined);
    }
    window.dispatchEvent(new CustomEvent('atrium:pins', {detail: channelId}));
  });
  socket.on('message:reactions', ({ id, channelId, reactions }: { id: string; channelId: string; reactions: Reaction[] }) =>
    patchMessage(channelId, id, { reactions }),
  );

  socket.on('voice:state', (entries: VoiceEntry[]) => {
    const { me, voiceChannelId, voiceStatus, voiceState } = useStore.getState();
    if (me && voiceChannelId && voiceStatus === 'connected') {
      const others = (list: VoiceEntry[]) =>
        new Set(voiceMembers(list, voiceChannelId).filter((e) => e.userId !== me.id).map((e) => e.userId));
      const before = others(voiceState);
      const after = others(entries);
      if ([...after].some((id) => !before.has(id))) playSound('join');
      else if ([...before].some((id) => !after.has(id))) playSound('leave');
    }
    useStore.setState({ voiceState: entries });
  });

  // You joined from another tab or device: the server moved you there, this one hangs up.
  socket.on('voice:moved', () => {
    if (!useStore.getState().voiceChannelId) return;
    void leaveVoice({ silent: true });
    showError(movedText());
  });

  // Someone (you included) played a soundboard clip in your call: play it here too.
  socket.on('sound:played', (event: SoundPlayedEvent) => onSoundPlayed(event));
  // Someone stopped the clips in your call: silence theirs here too.
  socket.on('sound:stopped', (event: SoundStoppedEvent) => onSoundStopped(event));
}

export const movedText = () => t('common.callMoved');

export function disconnectSocket() {
  socket?.disconnect();
  socket = null;
  everConnected = false;
  cancelAnnouncement();
  cancelCatchUp();
  lastBeforeDrop.clear();
  for (const id of Object.keys(readTimers)) clearTimeout(readTimers[id]);
  for (const map of [sentRead, queuedRead, lastReadSend, readTimers]) for (const key of Object.keys(map)) delete map[key];
}

/**
 * Send to a text channel or, when `channelId` is a DM id, privately to that conversation.
 * `attachments` are upload ids from api.uploadImage.
 */
/** Emits and waits for the server's answer; shows the error (or "no connection") and returns null on failure. */
async function ask<T = unknown>(event: string, data: unknown, failure: string): Promise<(T & { ok: true }) | null> {
  if (!socket?.connected) {
    showError(t('common.noConnection'));
    return null;
  }
  try {
    const res = await socket.timeout(10_000).emitWithAck(event, data);
    if (!res?.ok) {
      showError(res?.error ? errorText(res.code, res.error) : failure);
      return null;
    }
    return res;
  } catch {
    showError(t('common.noReply'));
    return null;
  }
}

/** An unconfirmed write may already be stored. Reuse its key and never auto-retry against an old server. */
export async function sendMessage(
  channelId: string, content: string, attachments: string[] = [], replyTo?: string,
  gifId?: string, stickerId?: string, clientMessageId: string = crypto.randomUUID(),
  delivery?: (state: 'checking' | 'unknown') => void,
): Promise<boolean> {
  const { dms, messageReceipts } = useStore.getState();
  const dm = dms.some((d) => d.id === channelId);
  const payload = { ...(dm ? { dmId: channelId } : { channelId }), content, attachments, replyTo, gifId, stickerId, clientMessageId };
  const epoch = getSessionEpoch();
  const client = socket;
  if (!client?.connected) {
    showError(t('common.noConnection'));
    return false;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // A delayed acknowledgement must obey the same socket edits/deletes as a history response.
      let rejection: string | undefined;
      const { list: [message] } = await readMessagePage(channelId, async () => {
        const ack = await client.timeout(10_000).emitWithAck(dm ? 'dm:send' : 'message:send', payload);
        if (!ack?.ok) rejection = ack?.error ? errorText(ack.code, ack.error, ack.params) : t('chat.sendFailed');
        return ack?.ok && ack.message ? [ack.message] : [];
      });
      if (epoch !== getSessionEpoch()) return false;
      if (rejection) {
        showError(rejection);
        return false;
      }
      // On a replay only the ack is sent. An echo already in the store may have fresher edits.
      if (message && !useStore.getState().messages[channelId]?.some((m) => m.id === message.id)) {
        mergeMessages(channelId, [message]);
      }
      return true;
    } catch {
      if (epoch !== getSessionEpoch()) return false;
      if (!attempt && messageReceipts && client === socket && client.connected) {
        delivery?.('checking');
        continue;
      }
      delivery?.('unknown');
      showError(t('common.noReply'));
      return false;
    }
  }
  return false;
}

export async function editMessage(id: string, content: string): Promise<boolean> {
  return (await ask('message:edit', { id, content }, t('chat.editFailed'))) !== null;
}

export async function deleteMessage(id: string): Promise<boolean> {
  return (await ask('message:delete', { id }, t('chat.deleteFailed'))) !== null;
}

/** Play a soundboard clip for the whole call; the sound comes back to everyone as sound:played. */
export const playSoundboard = (soundId: string) => ask('sound:play', { soundId }, t('voice.sound.failed'));

/** Stop every soundboard clip sounding in the call; everyone silences them on sound:stopped. */
export const stopSoundboard = () => ask('sound:stop', {}, t('voice.sound.failed'));

export function toggleReaction(messageId: string, emoji: string) {
  void ask('reaction:toggle', { messageId, emoji }, t('chat.reactFailed'));
}

export function declineCall(dmId: string) {
  socket?.emit('call:decline', { dmId, callId: useStore.getState().calls[dmId]?.callId });
}

/** From inside a call: ring everyone in the DM/group who isn't in it. */
export function ringAgain(dmId: string) {
  if (socket?.connected) socket.emit('call:ring', { dmId });
}

let lastTypingSent = 0;

export function sendTyping(channelId: string) {
  const now = Date.now();
  if (now - lastTypingSent < 2500) return;
  lastTypingSent = now;
  socket?.emit('typing', { channelId });
}
