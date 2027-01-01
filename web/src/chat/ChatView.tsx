import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode, type Ref, type RefObject } from 'react';
import { Button, Input, ScrollShadow, TextField } from '@heroui/react';
import { ArrowDownIcon, ClockIcon, ExclamationCircleIcon, PaperAirplaneIcon, QuestionMarkCircleIcon } from '@heroicons/react/24/solid';
import { MessageTools, PinsButton, QUICK_REACTIONS, useMessageMenu } from './MessageTools';
import { openMessage } from './messageNavigation';
import { forgetUnreadMarker, readMessagePage } from '../store/chat';
import { api } from '../api';
import { addDm, getSessionEpoch, mergeMessages, openFriends, openPicker, refreshDms, setEditing, setHasMore, setReplyingTo, showError, useNameColor, useStore, voiceMembers } from '../store';
import { deleteMessage, editMessage, sendTyping, toggleReaction } from '../socket';
import { joinVoice, leaveVoice } from '../voice/voice';
import { dayDivider, fullStamp, sameDay, timeOf } from './format';
import { localeOf, useT } from '../i18n';
import { useIsMobile } from '../hooks';
import type { Dm, Message, User } from '../types';
import { Avatar } from '../ui/Avatar';
import { DmAvatar } from '../ui/DmAvatar';
import { ChannelHeader, HeaderIcon } from '../shell/ChannelHeader';
import { ChannelMenu } from '../shell/ChannelMenu';
import { CallDuration } from '../voice/CallDuration';
import { CallButtons, DmCallPanel } from '../voice/CallPanel';
import { ConfirmDialog, Dialog } from '../ui/Dialog';
import { UserProfile } from '../people/UserProfile';
import { GroupInfo } from '../people/GroupInfo';
import { fileSize, MessageAttachments } from './Attachments';
import { EmojiPicker } from '../ui/EmojiPicker';
import { Menu, MenuItem, MenuSeparator } from '../ui/Menu';
import { EmojiText, isEmojiOnly } from '../ui/EmojiText';
import { ExpressionPicker } from './ExpressionPicker';
import type { Gif } from './giphy';
import { ensureHistory } from './history';
import { deliver, dismissSend, useUnsent, type PendingFile } from './outbox';
import { invitedRoom, Markdown, mentionsToNames, namesToMentions, plainText } from '../ui/Markdown';
import { RoomCard } from '../voice/RoomCard';
import { RoundButton } from '../ui/ui';
import { EmptyState } from '../ui/Illustrations';
import { AtIcon, DotsIcon, HashIcon, HashLockIcon, LogoutIcon, PaperclipIcon, PencilIcon, PinIcon, ReactionIcon, ReplyIcon, TrashIcon, UserPlusIcon, XIcon } from '../ui/icons';

const GROUP_GAP = 7 * 60_000;
const TYPING_TTL = 4500;
const MAX_ATTACHMENTS = 10;

const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files');

/** A text channel or a direct-message conversation; both render with the same chat. */
export type Conversation = { id: string; kind: 'channel' | 'dm'; title: string; userId?: string };

const fetchHistory = (c: Conversation, before: Message) => (c.kind === 'dm' ? api.dmMessages(c.id, before.createdAt, before.id) : api.messages(c.id, before.createdAt, before.id));

/** `room`: a voice room's own chat, shown beside the call without a header of its own. */
export function ChatView({ conversation, room = false }: { conversation: Conversation; room?: boolean }) {
  const { t } = useT();
  const channel = conversation;
  const isDm = conversation.kind === 'dm';
  const channels = useStore((s) => s.channels);
  const isPrivate = !isDm && !room && channels.some((c) => c.id === channel.id && c.private);
  const ChannelIcon = isPrivate ? HashLockIcon : HashIcon;
  const context = useStore((s) => s.searchContext?.conversation === channel.id ? s.searchContext.messages : null);
  const messages = useStore((s) => context ?? s.messages[channel.id]);
  const loaded = useStore((s) => s.hasMore[channel.id] !== undefined);
  const hasMore = useStore((s) => !context && (s.hasMore[channel.id] ?? false));
  const peer = useStore((s) => (conversation.userId ? s.users[conversation.userId] : undefined));
  const dm = useStore((s) => (isDm ? s.dms.find((d) => d.id === conversation.id) : undefined));
  const isGroup = dm?.kind === 'group';

  // A cached conversation may already have hundreds of items on its first render. Attach the
  // virtualizer after the scroll element exists, including when switching desktop/phone layouts.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const stickToBottom = useRef(true);
  const [awayFromEnd, setAwayFromEnd] = useState(false);
  const [latestRequest, setLatestRequest] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadingOlderRef = useRef(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [entry] = useState(() => {
    const state = useStore.getState();
    return {id: state.firstUnread[channel.id], token: state.manualUnread[channel.id]};
  });
  const manualFirst = useStore(s => s.manualUnread[channel.id] ? s.firstUnread[channel.id] : null);
  const [lastManual, setLastManual] = useState<string | null>(null);
  useEffect(() => { if (manualFirst) setLastManual(manualFirst); }, [manualFirst]);
  const divider = manualFirst ?? lastManual ?? entry.id;
  useEffect(() => {
    if (!entry.id || useStore.getState().jumpTo || location.hash.startsWith('#message=')) return;
    const readAt = Date.now();
    let active = true;
    void openMessage(entry.id, false, () => active).then(async ok => {
      if (!ok || !active) return;
      if (entry.token) {
        try {
          await api.markRead(channel.id, readAt, entry.token);
          if (active) forgetUnreadMarker(channel.id, entry.token);
        } catch (error) { if (active) showError(String(error)); }
      }
      if (useStore.getState().firstUnread[channel.id] === entry.id) {
        useStore.setState(s => {
          const firstUnread = {...s.firstUnread};
          delete firstUnread[channel.id];
          return {firstUnread};
        });
      }
    });
    return () => {active = false;};
  }, [channel.id, entry]);
  const composer = useRef<ComposerHandle>(null);
  const [dragging, setDragging] = useState(false);
  // dragenter/dragleave fire for every child crossed; count them to know when the pointer really left.
  const dragDepth = useRef(0);

  useEffect(() => {
    if (loaded) return;
    let active = true;
    const epoch = getSessionEpoch();
    void ensureHistory(channel.id, conversation.kind).catch((error: unknown) => {
      if (active && epoch === getSessionEpoch()) setHistoryError(error instanceof Error ? error.message : String(error));
    });
    return () => { active = false; };
  }, [channel.id, conversation.kind, historyAttempt, loaded]);

  const keepPinned = useCallback(() => {
    if (scroller && stickToBottom.current) scroller.scrollTop = scroller.scrollHeight;
  }, [scroller]);

  useLayoutEffect(keepPinned, [messages, loaded, keepPinned]);

  async function loadOlder() {
    const oldest = messages?.[0];
    if (!oldest || loadingOlderRef.current) return;
    const epoch = getSessionEpoch();
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const { list, hasMore: older } = await readMessagePage(channel.id, () => fetchHistory(conversation, oldest));
      if (epoch !== getSessionEpoch()) return;
      mergeMessages(channel.id, list);
      setHasMore(channel.id, older);
    } catch (e) {
      if (epoch === getSessionEpoch()) showError(t('chat.loadFailed', { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }

  const list = messages ?? [];
  const fresh = useFreshIds(list, loaded && !context);
  const placeholder = t(isGroup ? 'chat.placeholder.group' : isDm ? 'chat.placeholder.dm' : room ? 'chat.placeholder.room' : 'chat.placeholder.channel', { title: channel.title });

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onDragEnter={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (hasFiles(e)) e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        composer.current?.addFiles(Array.from(e.dataTransfer.files));
      }}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center gap-1 rounded-popover border-2 border-dashed border-accent bg-window/90 text-center">
          <div className="text-[20px] font-medium">{t('chat.drop.title')}</div>
          <div className="text-[15px] text-muted">
            {t(isGroup ? 'chat.drop.group' : isDm ? 'chat.drop.dm' : room ? 'chat.drop.room' : 'chat.drop.channel', { title: channel.title })}
          </div>
        </div>
      )}
      {room ? null : dm ? (
        <>
          <DmHeader dm={dm} title={channel.title} />
          <DmCallPanel dm={dm} />
        </>
      ) : (
        <>
          <ChannelHeader
            leading={
              <HeaderIcon>
                <ChannelIcon />
                {isPrivate && <span className="sr-only">{t('shell.private')}</span>}
              </HeaderIcon>
            }
            title={channel.title}
            actions={<PinsButton channel={channel.id}/>}
            menu={<ChannelMenu channelId={channel.id} />}
          />
          <OngoingCall />
        </>
      )}

      {/* Messages fade out under the header and over the composer instead of being cut off; only on a side that has more. */}
      <ScrollShadow
        ref={setScroller}
        size={32}
        onScroll={(e) => {
          const el = e.currentTarget;
          const away = el.scrollHeight - el.scrollTop - el.clientHeight >= 80;
          stickToBottom.current = !away;
          if (away !== awayFromEnd) setAwayFromEnd(away);
          if (el.scrollTop < 120 && hasMore) loadOlder();
        }}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto px-[calc(var(--app-pane-inset)-8px)] pb-2 [overflow-anchor:none]"
      >
        {/* Nothing written yet: the conversation's drawing in the middle instead of the header at the top. */}
        {loaded && !hasMore && list.length === 0 ? (
          <EmptyState
            art={isGroup ? 'group' : isDm ? 'chat' : 'channel'}
            title={isDm || room ? channel.title : `#${channel.title}`}
            text={t(isGroup ? 'chat.start.group' : isDm ? 'chat.start.dm' : room ? 'chat.start.room' : 'chat.start.channel')}
          />
        ) : (
          <div className="flex-1" />
        )}
        {!loaded && historyError !== null && (
          <div className="flex flex-col items-center gap-2 px-4 py-3 text-center text-[14px] text-muted">
            <p role="status">{t('chat.loadFailed', { error: historyError })}</p>
            <Button size="sm" onPress={() => {
              setHistoryError(null);
              setHistoryAttempt((n) => n + 1);
            }}>{t('chat.retryHistory')}</Button>
          </div>
        )}
        {scroller && !!list.length && (
          <MessageTimeline list={list} fresh={fresh} divider={divider} scroller={scroller} pinned={stickToBottom} latestRequest={latestRequest}>
            {!context && loaded && !hasMore && (
              <div className="px-2 pb-2 pt-6">
                {isGroup && dm ? (
                  <>
                    <DmAvatar dm={dm} size={72} />
                    <h2 className="mt-3 truncate text-[28px] font-light leading-9 tracking-[-0.6px]">{channel.title}</h2>
                    <p className="text-[15px] text-muted">{t('chat.intro.group', { title: channel.title })}</p>
                  </>
                ) : isDm ? (
                  <>
                    <Avatar user={peer} size={72} />
                    <h2 className="mt-3 truncate text-[28px] font-light leading-9 tracking-[-0.6px]">{channel.title}</h2>
                    <p className="text-[15px] text-muted">{t('chat.intro.dm', { title: channel.title })}</p>
                  </>
                ) : room ? (
                  <>
                    <h2 className="truncate text-[22px] font-light leading-8 tracking-[-0.4px]">{channel.title}</h2>
                    <p className="text-[15px] text-muted">{t('chat.start.room')}</p>
                  </>
                ) : (
                  <>
                    <span className="flex h-16 w-16 items-center justify-center rounded-full bg-default text-foreground">
                      <ChannelIcon size={32} />
                    </span>
                    <h2 className="mt-3 truncate text-[28px] font-light leading-9 tracking-[-0.6px]">{t('chat.intro.welcome', { title: channel.title })}</h2>
                    <p className="text-[15px] text-muted">{t('chat.intro.channel')}</p>
                  </>
                )}
              </div>
            )}
            {hasMore && <div className="h-6 shrink-0 text-center text-[13px] leading-6 text-muted">{loadingOlder ? t('chat.loadingOlder') : ''}</div>}
          </MessageTimeline>
        )}
      </ScrollShadow>

      {(context || awayFromEnd) && (
        <div className="relative z-10 flex shrink-0 justify-center">
          <button type="button" className="absolute bottom-2 flex min-h-10 max-w-[95%] items-center gap-2 rounded-full border border-edge bg-default px-4 py-2 text-sm shadow-lg hover:bg-overlay focus-visible:ring-2 focus-visible:ring-focus"
            onClick={() => {
              stickToBottom.current = true;
              setAwayFromEnd(false);
              useStore.setState({ searchContext: null, jumpTo: null });
              setLatestRequest((n) => n + 1);
            }}>
            <ArrowDownIcon className="size-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{t('chat.search.latest')}</span>
          </button>
        </div>
      )}
      <TypingLine channelId={channel.id} onVisibilityChange={keepPinned} />
      <Composer
        ref={composer}
        id={channel.id}
        placeholder={placeholder}
        onResize={keepPinned}
        onSend={() => {
          // Your own message always brings you down to it, even if you were reading history.
          stickToBottom.current = true;
          if (context) useStore.setState({ searchContext: null });
        }}
      />
    </div>
  );
}

/** Stable message ids anchor the viewport during prepends. The first row owns the variable-height intro.
 * Keep the editor and keyboard focus mounted even if a wheel scroll takes them out of the visible window.
 * The virtualizer only re-renders this subtree on scroll, never the composer or its file previews. */
function MessageTimeline({ list, fresh, divider, scroller, pinned, latestRequest, children }: {
  list: Message[];
  fresh: ReadonlySet<string>;
  divider?: string | null;
  scroller: HTMLDivElement;
  pinned: RefObject<boolean>;
  latestRequest: number;
  children: ReactNode;
}) {
  const { t } = useT();
  const editing = useStore((s) => s.editingId);
  const jumpTo = useStore((s) => s.jumpTo);
  const [focused, setFocused] = useState<string | null>(null);
  const getItemKey = useCallback((index: number) => list[index].id, [list]);
  const rangeExtractor = useCallback((range: Range) => {
    const indices = defaultRangeExtractor(range);
    for (const id of [editing, focused]) {
      if (!id) continue;
      const index = list.findIndex((m) => m.id === id);
      if (index !== -1 && !indices.includes(index)) indices.push(index);
    }
    return indices.sort((a, b) => a - b);
  }, [editing, focused, list]);
  // Fonts, attachments and the available height can change after the first layout.
  // Track both boxes, but leave the position alone while reading history or jumping.
  const timeline = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const content = timeline.current;
    if (!content) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (frame || !pinned.current) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (pinned.current) scroller.scrollTop = scroller.scrollHeight;
      });
    });
    observer.observe(scroller);
    observer.observe(content);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [scroller, pinned]);

  const windowed = list.length > 50;
  const rows = useVirtualizer({
    count: list.length,
    getScrollElement: () => scroller,
    getItemKey,
    estimateSize: () => 48,
    // On a remount the very first virtual rows must be the latest, before any measurements
    // of the old top rows can move the viewport. Include the 8px padding below the timeline.
    initialOffset: (view) => windowed ? Math.max(0, view.getTotalSize() - scroller.clientHeight + 8) : 0,
    // Normal-flow rows shrink the scroll range immediately and the browser clamps scrollTop.
    // Only virtual rows need a second, explicit end anchor when their measurements change.
    anchorTo: windowed ? 'end' : 'start',
    useAnimationFrameWithResizeObserver: true,
    followOnAppend: true,
    scrollEndThreshold: 80,
    overscan: 12,
    rangeExtractor,
  });

  useLayoutEffect(() => {
    // After a prepend the old first row loses its day and sender headings. Compensate for that
    // shrink even when it straddles the fold, but don't jump for an image growing below it.
    rows.shouldAdjustScrollPositionOnItemSizeChange = (item, delta, view) => {
      if (!windowed && pinned.current) return false;
      const top = view.scrollOffset ?? 0;
      return item.end <= top || (item.start <= top && (delta < 0 || !view.itemSizeCache.has(item.key)));
    };
  }, [rows, windowed, pinned]);

  // Wait for the current conversation to replace a detached search context before jumping.
  // scrollToEnd follows the last row as virtual estimates are replaced with actual heights.
  useLayoutEffect(() => {
    if (latestRequest) rows.scrollToEnd();
  }, [latestRequest, rows]);

  // Jump by index first. A search result hundreds of rows away has no DOM element yet.
  const target = jumpTo ? list.findIndex((m) => m.id === jumpTo) : -1;
  useEffect(() => {
    if (!jumpTo || target < 0) return;
    pinned.current = false;
    let active = true;
    rows.scrollToIndex(target, {
      align: 'center',
      onSettled: () => {
        if (!active || useStore.getState().jumpTo !== jumpTo) return;
        const el = document.getElementById(`msg-${jumpTo}`);
        if (el) {
          el.scrollIntoView({ block: 'center' });
          el.animate([{ backgroundColor: 'rgba(255,255,255,0.12)' }, { backgroundColor: 'transparent' }], { duration: 1600 });
        }
        useStore.setState({ jumpTo: null });
      },
    });
    return () => { active = false; };
  }, [jumpTo, target, pinned, rows]);

  // The first page stays in normal flow, including during the very first frame before measurement.
  const visible = windowed ? rows.getVirtualItems() : list.map((_, index) => ({ index, start: 0 }));
  return (
    <div ref={timeline} className="relative shrink-0" style={windowed ? { height: rows.getTotalSize() } : undefined}>
      {visible.map(({ index, start }) => {
        const m = list[index];
        const prev = list[index - 1];
        const newDay = !prev || !sameDay(prev.createdAt, m.createdAt);
        const startsGroup = newDay || prev.userId !== m.userId || m.createdAt - prev.createdAt > GROUP_GAP;
        return (
          <div key={m.id} ref={rows.measureElement} data-index={index}
            className="flow-root w-full"
            style={windowed ? { position: 'absolute', top: start } : undefined}
            onFocusCapture={() => setFocused(m.id)}
            onBlurCapture={() => setFocused(null)}
          >
            {index === 0 && children}
            {newDay && (
              <div className="flex justify-center pb-1 pt-5" role="separator">
                <span className="rounded-full bg-default px-3 py-1 text-[12px] font-medium text-muted">{dayDivider(m.createdAt)}</span>
              </div>
            )}
            {m.id === divider && <div role="separator" className="my-2 flex items-center gap-2 px-3 text-xs font-medium text-accent before:h-px before:flex-1 before:bg-current after:h-px after:flex-1 after:bg-current">{t('chat.tools.divider')}</div>}
            <MessageRow message={m} startsGroup={startsGroup || m.id === divider} fresh={fresh.has(m.id)} />
          </div>
        );
      })}
    </div>
  );
}

/** Header of a DM or group: who it is, call buttons, and a menu to add people (and rename or leave a group). */
function DmHeader({ dm, title }: { dm: Dm; title: string }) {
  const { t } = useT();
  const peer = useStore((s) => s.users[dm.userId ?? '']);
  const online = useStore((s) => dm.kind === 'dm' && s.online.includes(dm.userId ?? ''));
  const [renaming, setRenaming] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const group = dm.kind === 'group';

  async function leave() {
    if (useStore.getState().voiceChannelId === dm.id) await leaveVoice();
    await api.leaveGroup(dm.id);
    openFriends();
    await refreshDms();
  }

  return (
    <>
      <ChannelHeader
        showOnline={false}
        leading={
          dm.userId && !group ? (
            <UserProfile userId={dm.userId} placement="bottom" className="cursor-pointer rounded-full">
              <Avatar user={peer} size={36} online={online} />
            </UserProfile>
          ) : (
            <GroupInfo dm={dm} onRename={() => setRenaming(true)} onLeave={() => setLeaving(true)}>
              <DmAvatar dm={dm} size={36} />
            </GroupInfo>
          )
        }
        title={title}
        subtitle={group ? t('chat.members', { n: dm.members.length }) : online ? t('chat.online') : t('chat.offline')}
        actions={<CallButtons dm={dm} />}
        menu={<ConversationMenu dm={dm} onRename={() => setRenaming(true)} onLeave={() => setLeaving(true)} />}
      />
      {renaming && <RenameGroup dm={dm} onClose={() => setRenaming(false)} />}
      {leaving && <ConfirmDialog title={t('chat.leaveTitle')} text={t('chat.leaveText')} confirmLabel={t('chat.leave')} onConfirm={leave} onClose={() => setLeaving(false)} />}
    </>
  );
}

function ConversationMenu({ dm, onRename, onLeave }: { dm: Dm; onRename: () => void; onLeave: () => void }) {
  const { t } = useT();
  const group = dm.kind === 'group';

  return (
    <Menu
      label={t('chat.actions')}
      triggerLabel={t('chat.more')}
      triggerClassName="header-action"
      trigger={<DotsIcon size={20} />}
      onAction={(key) => {
        if (key === 'add') openPicker({ mode: 'add', dmId: dm.id });
        if (key === 'rename') onRename();
        if (key === 'leave') onLeave();
      }}
    >
      <MenuItem id="add" label={group ? t('chat.addPeople') : t('chat.createGroup')} icon={<UserPlusIcon />} />
      {group ? <MenuItem id="rename" label={t('chat.rename')} icon={<PencilIcon />} /> : null}
      {group ? <MenuSeparator /> : null}
      {group ? <MenuItem id="leave" label={t('chat.leaveGroup')} icon={<LogoutIcon />} danger /> : null}
    </Menu>
  );
}

function RenameGroup({ dm, onClose }: { dm: Dm; onClose: () => void }) {
  const { t } = useT();
  const [name, setName] = useState(dm.name);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      addDm(await api.renameGroup(dm.id, name));
      onClose();
    } catch (e) {
      showError(e instanceof Error ? e.message : t('common.failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={t('chat.groupName')}
      subtitle={t('chat.groupNameHint')}
      onClose={onClose}
      footer={
        <>
          <Button variant="tertiary" onPress={onClose} className="rounded-full">
            {t('common.cancel')}
          </Button>
          <Button onPress={save} isPending={busy} className="rounded-full">
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <TextField fullWidth value={name} onChange={setName} maxLength={48} autoFocus aria-label={t('chat.groupName')}>
          <Input className="h-11 bg-default text-[16px]" placeholder={t('chat.groupNameExample')} />
        </TextField>
      </form>
    </Dialog>
  );
}

/** Banner like the reference's call header: who's talking right now, and a way in. */
function OngoingCall() {
  const { t } = useT();
  const voiceState = useStore((s) => s.voiceState);
  const channels = useStore((s) => s.channels);
  const users = useStore((s) => s.users);
  const myRoom = useStore((s) => (s.voiceStatus === 'connected' ? s.voiceChannelId : null));
  const speaking = useStore((s) => s.speaking);

  const rooms = channels
    .filter((c) => c.kind === 'voice')
    .map((c) => ({ channel: c, members: voiceMembers(voiceState, c.id) }))
    .filter((r) => r.members.length > 0)
    .sort((a, b) => (a.channel.id === myRoom ? -1 : b.channel.id === myRoom ? 1 : b.members.length - a.members.length));
  const room = rooms[0];
  if (!room) return null;
  const inside = room.channel.id === myRoom;

  return (
    <div className="mx-(--app-pane-inset) mt-2 flex shrink-0 items-center gap-4 rounded-control bg-default p-2 max-md:gap-3 md:mt-1">
      {/* On a phone only the first three faces, so the room name and the button still fit. */}
      <div className="flex shrink-0 items-center gap-1 max-md:[&>*:nth-child(n+4)]:hidden">
        {room.members.slice(0, 5).map((m) => (
          <Avatar key={m.userId} user={users[m.userId]} size={40} speaking={inside && speaking.includes(m.userId)} ringBg="var(--default)" />
        ))}
        {room.members.length > 5 && <span className="pl-1 text-[13px] text-muted">+{room.members.length - 5}</span>}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] font-medium">{room.channel.name}</div>
        <div className="truncate text-[13px] tabular-nums text-muted">
          {inside ? (
            <>
              {t('chat.call.ongoing')} · <CallDuration />
            </>
          ) : (
            room.members.map((m) => users[m.userId]?.name ?? '…').join(', ')
          )}
        </div>
      </div>
      {!inside && (
        <Button onPress={() => joinVoice(room.channel.id)} className="h-10 shrink-0 whitespace-nowrap rounded-full px-5 font-medium max-md:px-4 [--button-bg-hover:#ffffff] [--button-bg:#f2f2f4] [--button-fg:#0c0c0e]">
          <span className="max-md:hidden">{t('chat.call.join')}</span>
          <span className="md:hidden">{t('chat.call.joinShort')}</span>
        </Button>
      )}
    </div>
  );
}

/**
 * Which messages arrived while this channel was open: the ones appended after the newest one seen so far (a new
 * message from someone, or my own just sent). Whatever was there when it loaded, what loading older history
 * prepends, a jump or a search context that swaps the whole list, all stay plain, so only a live arrival animates
 * (a rise of 4px, which never changes the row's height). Drop the marker once the animation is over
 * so remounting a virtual row never replays old arrivals.
 */
function useFreshIds(list: Message[], enabled: boolean): ReadonlySet<string> {
  const [seen, setSeen] = useState<{ last: string | null; fresh: ReadonlySet<string> } | null>(null);
  const last = list.length ? list[list.length - 1].id : null;
  const arrivals = seen?.fresh;
  useEffect(() => {
    if (!arrivals?.size) return;
    const timer = window.setTimeout(() => setSeen((old) =>
      old?.fresh === arrivals ? { ...old, fresh: NONE } : old), 600);
    return () => clearTimeout(timer);
  }, [arrivals]);
  if (!enabled) {
    if (seen) setSeen(null);
    return NONE;
  }
  if (!seen) {
    setSeen({ last, fresh: NONE });
    return NONE;
  }
  if (seen.last === last) return seen.fresh;
  const at = seen.last === null ? -1 : list.findIndex((m) => m.id === seen.last);
  // The old newest one is gone: the list was replaced, not appended to.
  if (seen.last !== null && at === -1) {
    setSeen({ last, fresh: seen.fresh });
    return seen.fresh;
  }
  const next = new Set([...seen.fresh].slice(-50));
  for (const m of list.slice(at + 1)) next.add(m.id);
  setSeen({ last, fresh: next });
  return next;
}
const NONE: ReadonlySet<string> = new Set();

/**
 * Messages from someone you blocked stay folded into one quiet line, unless you open them. Memoised: a new
 * message, edit or reaction only re-renders its own row (message objects stay the same unless they change).
 */
const MessageRow = memo(function MessageRow(props: { message: Message; startsGroup: boolean; fresh: boolean }) {
  const { t } = useT();
  const blocked = useStore((s) => s.blocked.includes(props.message.userId));
  const [shown, setShown] = useState(false);
  if (blocked && !shown) {
    return (
      <div id={`msg-${props.message.id}`} className="py-1 pl-[60px] pr-2 text-[13px] text-faint">
        {t('chat.blocked.label')} ·{' '}
        <button onClick={() => setShown(true)} className="text-muted hover:text-foreground hover:underline">
          {t('chat.blocked.show')}
        </button>
      </div>
    );
  }
  return <MessageBody {...props} />;
});

function MessageBody({ message, startsGroup, fresh }: { message: Message; startsGroup: boolean; fresh: boolean }) {
  const { t } = useT();
  const user = useStore((s) => s.users[message.userId]);
  const meId = useStore((s) => s.me?.id);
  const manageMessages = useStore((s) => s.permissions.includes('manageMessages'));
  const nameColor = useNameColor(message.userId);
  const editing = useStore((s) => s.editingId === message.id);
  const [confirming, setConfirming] = useState(false);
  const mine = message.userId === meId;
  const canDelete = mine || (!message.dm && manageMessages);
  const onEdit = mine && message.content !== undefined && !invitedRoom(message.content) ? () => setEditing(message.id) : undefined;
  const menu = useMessageMenu(message, {
    onReact: (emoji) => toggleReaction(message.id, emoji),
    onReply: () => setReplyingTo(message.channelId, message.id),
    onEdit,
    onDelete: canDelete ? () => remove() : undefined,
  });
  // A reply always shows who wrote it, like Discord, even in the middle of someone's run of messages.
  const showHeader = startsGroup || !!message.replyTo;
  const pinned = message.pinned && (
    <span role="img" aria-label={t('chat.tools.pinned')} title={t('chat.tools.pinned')} className="inline-flex shrink-0 self-center text-muted">
      <PinIcon size={14} />
    </span>
  );
  const catalog = useStore((s) => s.customEmoji);
  const big = !message.replyTo && isEmojiOnly(message.content, catalog);

  function remove(e?: { shiftKey?: boolean }) {
    // Shift skips the question, as in Discord.
    if (e?.shiftKey) void deleteMessage(message.id);
    else setConfirming(true);
  }

  return (
    <div
      id={`msg-${message.id}`}
      {...menu.bind}
      className={`group @container/message relative rounded-fine pl-[60px] pr-2 transition-colors ${fresh ? 'animate-gx-rise' : ''} ${showHeader ? 'mt-4 pb-0.5 pt-0.5' : 'py-0.5'} ${
        'hover:bg-white/[0.03]'
      } ${editing ? 'bg-white/[0.03]' : ''}`}
    >
      {message.replyTo && <ReplyLine reply={message.replyTo} />}
      {showHeader ? (
        <>
          <UserProfile userId={message.userId} className={`absolute left-2 cursor-pointer rounded-full ${message.replyTo ? 'top-7' : 'top-1'}`}>
            <Avatar user={user} size={40} />
          </UserProfile>
          <div className="flex items-baseline gap-2">
            <UserProfile userId={message.userId} className="cursor-pointer text-[16px] font-medium leading-[22px] hover:underline">
              <span style={nameColor ? { color: nameColor } : undefined}>{user?.name ?? t('chat.someone')}</span>
            </UserProfile>
            {/* Just the time: the day is on the divider above; the full date is on hover. */}
            <span className="text-[12px] text-faint tabular-nums max-md:text-[13px]" title={fullStamp(message.createdAt)}>
              {timeOf(message.createdAt)}
            </span>
            {pinned}
          </div>
        </>
      ) : (
        <span className="absolute left-0 grid w-[52px] select-none justify-items-end text-[11px] leading-[22px] text-faint">
          {pinned && <span className="col-start-1 row-start-1 flex items-center group-hover:opacity-0">{pinned}</span>}
          <span className="col-start-1 row-start-1 whitespace-nowrap opacity-0 group-hover:opacity-100">{timeOf(message.createdAt)}</span>
        </span>
      )}
      {editing ? (
        <EditBox message={message} />
      ) : (
        message.content &&
        (invitedRoom(message.content) ? (
          <RoomCard channelId={invitedRoom(message.content)!} />
        ) : (
          <Markdown
            text={message.content}
            big={big}
            after={
              message.editedAt && (
                <span className="text-[11px] text-faint" title={t('chat.editedAt', { time: fullStamp(message.editedAt) })}>
                  {' '}({t('chat.edited')})
                </span>
              )
            }
          />
        ))
      )}
      <MessageAttachments attachments={message.attachments} />
      <Reactions message={message} meId={meId} />
      {!editing && (
        <MessageActions
          menu={menu}
          onReact={(emoji) => toggleReaction(message.id, emoji)}
          onReply={() => setReplyingTo(message.channelId, message.id)}
          onEdit={onEdit}
          onDelete={canDelete ? remove : undefined}
        />
      )}
      {menu.node}
      {confirming && (
        <ConfirmDialog
          title={t('chat.deleteTitle')}
          text={t('chat.deleteText')}
          confirmLabel={t('chat.delete')}
          onConfirm={async () => {
            await deleteMessage(message.id);
          }}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

/** The answered message above a reply: who and what, in one faint line; a click jumps to it. */
function ReplyLine({ reply }: { reply: NonNullable<Message['replyTo']> }) {
  const { t } = useT();
  const users = useStore((s) => s.users);
  const author = reply.deleted ? undefined : users[reply.userId];
  const text = reply.deleted ? t('chat.messageDeleted') : plainText(reply.content, users) || (reply.attachments ? t('chat.attachment') : '');

  function jump() {
    const el = document.getElementById(`msg-${reply.id}`);
    if (!el) { void openMessage(reply.id); return; }
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.animate([{ backgroundColor: 'rgba(255,255,255,0.12)' }, { backgroundColor: 'transparent' }], { duration: 1400 });
  }

  return (
    <button onClick={jump} disabled={reply.deleted} className="relative mb-0.5 flex max-w-full items-center gap-1.5 text-left text-[14px] text-muted enabled:hover:text-foreground">
      {/* The little spine from the avatar up to the line, as in Discord. */}
      <span className="absolute -left-[46px] top-[9px] h-3 w-[34px] rounded-tl-[8px] border-l-2 border-t-2 border-white/15" />
      {author && <Avatar user={author} size={16} />}
      {author && <span className="shrink-0 font-medium text-foreground/80">{author.name}</span>}
      <span className={`truncate ${reply.deleted ? 'italic' : ''}`}><EmojiText text={text} /></span>
    </button>
  );
}

function Reactions({ message, meId }: { message: Message; meId: string | undefined }) {
  const { t } = useT();
  const users = useStore((s) => s.users);
  const reactions = message.reactions ?? [];
  // The chips there from the start: only one that comes later and is mine pops as it lands.
  const [initial] = useState(() => new Set(reactions.map((r) => r.emoji)));
  if (reactions.length === 0) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {reactions.map((r) => {
        const mine = !!meId && r.users.includes(meId);
        const who = r.users.map((id) => users[id]?.name ?? '…').join(', ');
        return <ReactionChip key={r.emoji} messageId={message.id} emoji={r.emoji} count={r.users.length} mine={mine} who={who} landed={mine && !initial.has(r.emoji)} />;
      })}
      <EmojiPicker
        label={t('chat.addReaction')}
        onPick={(emoji) => toggleReaction(message.id, emoji)}
        className="flex h-7 w-7 items-center justify-center rounded-full bg-default text-muted opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 data-[focus-visible=true]:opacity-100"
      >
        <ReactionIcon size={15} />
      </EmojiPicker>
    </div>
  );
}

/** One reaction. When it becomes mine (or arrives already mine, after the message was shown) it pops once. */
function ReactionChip({ messageId, emoji, count, mine, who, landed }: { messageId: string; emoji: string; count: number; mine: boolean; who: string; landed: boolean }) {
  const [wasMine, setWasMine] = useState(mine);
  const [pop, setPop] = useState(landed);
  if (mine !== wasMine) {
    setWasMine(mine);
    setPop(mine);
  }
  return (
    <button
      onClick={() => toggleReaction(messageId, emoji)}
      onAnimationEnd={() => setPop(false)}
      title={who}
      aria-label={`${emoji} ${count}: ${who}`}
      aria-pressed={mine}
      className={`flex h-7 items-center gap-1 rounded-full px-2 text-[13px] tabular-nums transition-colors ${pop ? 'animate-gx-pop' : ''} ${
        mine ? 'bg-white font-medium text-black hover:bg-[#e7e7ea]' : 'bg-white/[0.16] text-foreground hover:bg-white/[0.22]'
      }`}
    >
      <span className="text-[15px] leading-none"><EmojiText text={emoji} /></span>
      {count}
    </button>
  );
}

/**
 * Hover bar at the message's top right, as small as Discord's: three quick reactions (dropped when the panel is
 * narrow, where they would cover the avatar), any emoji, reply, the tools, edit and delete.
 */
function MessageActions(props: { menu: ReturnType<typeof useMessageMenu>; onReact: (emoji: string) => void; onReply: () => void; onEdit?: () => void; onDelete?: (e?: { shiftKey?: boolean }) => void }) {
  const { t } = useT();
  const btn = 'flex h-7 w-7 items-center justify-center rounded-full text-muted transition-colors hover:bg-white/10 hover:text-foreground [&_svg]:size-[18px]';
  const narrow = '@max-[34rem]/message:hidden';
  return (
    <div className="absolute -top-4 right-2 z-10 hidden animate-gx-fade items-center gap-px rounded-fine border-[0.5px] border-white/10 bg-default p-0.5 shadow-[0_4px_12px_rgba(0,0,0,.35)] group-hover:flex group-has-[button:focus-visible]:flex has-[[aria-expanded=true]]:flex">
      {QUICK_REACTIONS.map((e) => (
        <button key={e} onClick={() => props.onReact(e)} aria-label={t('chat.reaction', { emoji: e })} className={`${btn} ${narrow} text-[16px]`}>
          <EmojiText text={e} />
        </button>
      ))}
      <EmojiPicker label={t('chat.moreReactions')} onPick={props.onReact} className={btn}>
        <ReactionIcon size={18} />
      </EmojiPicker>
      <span className={`mx-0.5 h-4 w-px bg-white/10 ${narrow}`} />
      <button onClick={props.onReply} aria-label={t('chat.reply')} title={t('chat.reply')} className={btn}>
        <ReplyIcon size={18} />
      </button>
      <MessageTools menu={props.menu} className={btn} />
      {props.onEdit && (
        <button onClick={props.onEdit} aria-label={t('chat.edit')} title={t('chat.edit')} className={btn}>
          <PencilIcon size={16} />
        </button>
      )}
      {props.onDelete && (
        <button onClick={(e) => props.onDelete!(e)} aria-label={t('chat.delete')} title={t('chat.deleteHint')} className={`${btn} hover:text-danger`}>
          <TrashIcon size={16} />
        </button>
      )}
    </div>
  );
}

/** Editing your message in place: Enter saves, Esc cancels, an empty text asks to delete instead. */
function EditBox({ message }: { message: Message }) {
  const { t } = useT();
  const users = useStore((s) => s.users);
  const [text, setText] = useState(() => mentionsToNames(message.content, users));
  const ref = useRef<HTMLTextAreaElement>(null);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
  }, [text]);

  useEffect(() => {
    const el = ref.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);

  async function save() {
    if (saving.current) return;
    const content = namesToMentions(text.trim(), users);
    if (content === message.content) return setEditing(null);
    if (!content && message.attachments.length === 0) return showError(t('chat.emptyEdit'));
    saving.current = true;
    setBusy(true);
    const epoch = getSessionEpoch();
    try {
      const saved = await editMessage(message.id, content);
      if (saved && ref.current && epoch === getSessionEpoch() && useStore.getState().editingId === message.id) setEditing(null);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="py-1">
      <textarea
        ref={ref}
        value={text}
        readOnly={busy}
        rows={1}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape') setEditing(null);
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void save();
          }
        }}
        aria-label={t('chat.editMessage')}
        className="w-full resize-none rounded-panel bg-default px-4 py-2.5 text-[16px] leading-6 text-foreground outline-none"
      />
      <div className="px-1 pt-1 text-[12px] text-faint">
        Esc — <button onClick={() => setEditing(null)} className="text-[#64a8ff] hover:underline">{t('chat.editCancel')}</button> · Enter —{' '}
        <button disabled={busy} onClick={() => void save()} className="text-[#64a8ff] hover:underline disabled:opacity-50">{t('chat.editSave')}</button>
      </div>
    </div>
  );
}

function TypingLine({ channelId, onVisibilityChange }: { channelId: string; onVisibilityChange: () => void }) {
  const { t } = useT();
  const typing = useStore((s) => s.typing[channelId]);
  const users = useStore((s) => s.users);
  const meId = useStore((s) => s.me?.id);
  const [now, setNow] = useState(() => Date.now());

  // Wake up once, when the first name shown runs out, instead of ticking every second.
  useEffect(() => {
    let next = Infinity;
    for (const [id, ts] of Object.entries(typing ?? {})) if (id !== meId && now - ts < TYPING_TTL) next = Math.min(next, ts + TYPING_TTL);
    if (next === Infinity) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [typing, now, meId]);

  const names = Object.entries(typing ?? {})
    .filter(([id, ts]) => id !== meId && now - ts < TYPING_TTL)
    .map(([id]) => users[id]?.name)
    .filter(Boolean);
  const visible = names.length > 0;

  useLayoutEffect(onVisibilityChange, [visible, onVisibilityChange]);

  return (
    <div className="flex h-6 shrink-0 items-center gap-1.5 px-(--app-pane-inset) text-[13px] text-muted">
      {visible && (
        <>
          <span className="flex gap-[3px]">
            {[0, 1, 2].map((i) => (
              <span key={i} className="h-1.5 w-1.5 rounded-full bg-muted" style={{ animation: `typing-dot 1.2s ${i * 0.15}s infinite` }} />
            ))}
          </span>
          <span className="truncate">
            <span className="font-medium text-foreground">{names.join(', ')}</span> {names.length > 1 ? t('chat.typing.many') : t('chat.typing.one')}
          </span>
        </>
      )}
    </div>
  );
}

type ComposerHandle = { addFiles: (files: File[]) => void };

type MentionOption = { id: string; label: string; user?: User };

function revokePreview(file: PendingFile) {
  if (file.preview?.startsWith('blob:')) URL.revokeObjectURL(file.preview);
}

/** iPhone photos: browsers report no type for them, so the extension is what says it's a picture. */
function isHeic(file: File) {
  return file.type === 'image/heic' || file.type === 'image/heif' || /\.(heic|heif)$/i.test(file.name);
}

/*
 * What's typed and not sent, per conversation, for this tab only: it lives through a reload (an update reloads the
 * window on its own) and a hop to another chat and back, and goes with the tab.
 */
const DRAFT_KEY = (id: string) => `atrium_draft:${useStore.getState().me?.id}:${id}`;

function loadDraft(id: string): string {
  try {
    return sessionStorage.getItem(DRAFT_KEY(id)) ?? '';
  } catch {
    return '';
  }
}

function saveDraft(id: string, text: string) {
  try {
    if (text) sessionStorage.setItem(DRAFT_KEY(id), text);
    else sessionStorage.removeItem(DRAFT_KEY(id));
  } catch {
    // Storage unavailable: the draft just won't outlive this page.
  }
}

function Composer(props: { ref: Ref<ComposerHandle>; id: string; placeholder: string; onResize: () => void; onSend: () => void }) {
  const { t } = useT();
  const { id, placeholder, onResize, onSend } = props;
  const [text, setText] = useState(() => loadDraft(id));
  const [pending, setPending] = useState<PendingFile[]>([]);
  const [gif, setGif] = useState<Gif | undefined>();
  const klipyKey = useStore((s) => s.klipyKey);
  const [sendingExpression, setSendingExpression] = useState(false);
  const failed = useUnsent(id);
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [dismissedMention, setDismissedMention] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const isMobile = useIsMobile();
  const users = useStore((s) => s.users);
  const replyId = useStore((s) => s.replyingTo[id]);
  const replyTo = useStore((s) => (replyId ? (s.searchContext?.conversation === id ? s.searchContext.messages : s.messages[id])?.find((m) => m.id === replyId) : undefined));
  const uploading = pending.some((p) => !p.upload);
  const hasPending = pending.length > 0 || !!gif;
  const canSend = !sendingExpression && !uploading && (!gif || !!klipyKey) && (text.trim().length > 0 || hasPending);

  // "@" right before the caret opens a list of people to mention.
  const mentionQuery = /(?:^|\s)@([^\s@]{0,32})$/.exec(text.slice(0, caret))?.[1];
  const options: MentionOption[] =
    mentionQuery === undefined
      ? []
      : [
          ...Object.values(users)
            .filter((u) => u.name.toLowerCase().startsWith(mentionQuery.toLowerCase()))
            .sort((a, b) => a.name.localeCompare(b.name, localeOf()))
            .slice(0, 6)
            .map((u) => ({ id: u.id, label: u.name, user: u })),
          ...(t('common.md.everyone').startsWith(mentionQuery.toLowerCase()) ? [{ id: 'all', label: t('common.md.everyone') }] : []),
        ];
  const activeOption = options[pick] ?? options[0];
  const showMentions = !!activeOption && dismissedMention !== text;

  useImperativeHandle(props.ref, () => ({ addFiles }));

  // Leaving the chat with pictures still attached: let the browser drop their local copies.
  const pendingNow = useRef(pending);
  pendingNow.current = pending;
  useEffect(() => () => pendingNow.current.forEach(revokePreview), []);

  // On a phone, focusing would pop the keyboard over the chat the moment it opens.
  useEffect(() => {
    if (!isMobile && !document.activeElement?.closest('[data-message-search-panel]')) ref.current?.focus();
  }, [id, isMobile]);

  // Answering someone puts you straight back in the text field.
  useEffect(() => {
    if (replyId) ref.current?.focus();
  }, [replyId]);

  useEffect(() => setPick(0), [mentionQuery]);

  useEffect(() => saveDraft(id, text), [id, text]);

  const fitText = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, []);
  useLayoutEffect(() => {
    fitText();
    onResize();
  }, [fitText, onResize, text]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === el.clientWidth) return;
      width = el.clientWidth;
      fitText();
      onResize();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fitText, onResize]);

  // The preview strip and the reply line change the composer's height; keep the chat pinned to the newest message.
  useLayoutEffect(onResize, [hasPending, !!replyTo, onResize]);

  function addFiles(files: File[]) {
    const accepted = files.slice(0, Math.max(0, MAX_ATTACHMENTS - pending.length - Number(!!gif)));
    if (accepted.length < files.length) showError(t('chat.maxAttachments', { n: MAX_ATTACHMENTS }));
    for (const file of accepted) {
      const key = crypto.randomUUID();
      const heic = isHeic(file);
      const image = file.type.startsWith('image/') || heic;
      // Neither Chrome nor Electron can show HEIC: no local blob, the server's WebP comes back after the upload.
      const preview = image && !heic ? URL.createObjectURL(file) : undefined;
      setPending((list) => [...list, { key, name: file.name, size: file.size, image, preview }]);
      api.upload(file).then(
        (upload) => setPending((list) => list.map((p) => (p.key === key ? { ...p, upload } : p))),
        (e) => {
          showError(t('chat.uploadFailed', { name: file.name, error: e instanceof Error ? e.message : String(e) }));
          if (preview) URL.revokeObjectURL(preview);
          setPending((list) => list.filter((p) => p.key !== key));
        },
      );
    }
    ref.current?.focus();
  }

  function remove(file: PendingFile) {
    revokePreview(file);
    setPending((list) => list.filter((p) => p.key !== file.key));
  }

  function insertMention(option: MentionOption) {
    const before = text.slice(0, caret).replace(/@[^\s@]*$/, `@${option.label} `);
    const next = before + text.slice(caret);
    setText(next);
    setCaret(before.length);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(before.length, before.length);
    });
  }

  function insertEmoji(value: string, keepOpen: boolean) {
    const el = ref.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? start;
    const next = start + value.length;
    setText(text.slice(0, start) + value + text.slice(end));
    setCaret(next);
    requestAnimationFrame(() => {
      if (!isMobile && !keepOpen) ref.current?.focus();
      ref.current?.setSelectionRange(next, next);
    });
  }

  function attachGif(value: Gif) {
    setGif(value);
    if (!isMobile) requestAnimationFrame(() => ref.current?.focus());
  }

  async function sendExpression(gifId?: string, stickerId?: string) {
    if (sendingExpression) return;
    const epoch = getSessionEpoch();
    const answering = replyId;
    setSendingExpression(true);
    try {
      const sent = await deliver({ key: crypto.randomUUID(), channel: id, text: '', content: '', files: [], answering, gifId, stickerId });
      if (!sent || epoch !== getSessionEpoch()) return;
      if (useStore.getState().replyingTo[id] === answering) setReplyingTo(id, null);
      onSend();
    } finally {
      setSendingExpression(false);
    }
  }

  // Two Enters before React has rendered the cleared field must not send the same text twice.
  const justSent = useRef(false);
  useEffect(() => {
    justSent.current = false;
  });

  function send() {
    if (!canSend || justSent.current) return;
    justSent.current = true;
    const files = pending.map((file) => ({ ...file, preview: file.preview ? file.upload?.previewUrl ?? file.upload?.url : undefined }));
    void deliver({ key: crypto.randomUUID(), channel: id, text, content: namesToMentions(text.trim(), users), files, gif, answering: replyId });
    // The field is free again at once; the message is in the queue.
    pending.forEach(revokePreview);
    setText('');
    setPending([]);
    setGif(undefined);
    setCaret(0);
    saveDraft(id, '');
    if (replyId) setReplyingTo(id, null);
    onSend();
  }

  function editLast() {
    const { me, messages } = useStore.getState();
    const last = [...(messages[id] ?? [])].reverse().find((m) => m.userId === me?.id);
    if (last) setEditing(last.id);
  }

  return (
    <div className="relative shrink-0 px-(--app-pane-inset) pb-4 max-md:pb-[max(12px,env(safe-area-inset-bottom))]">
      {showMentions && (
        <div role="listbox" aria-label={t('chat.mention')} className="absolute bottom-[calc(100%+4px)] inset-x-(--app-pane-inset) z-20 rounded-panel border-[0.5px] border-white/10 bg-default p-1.5 shadow-[0_12px_32px_rgba(0,0,0,.5)]">
          {options.map((o, i) => (
            <button
              key={o.id}
              role="option"
              aria-selected={o === activeOption}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insertMention(o)}
              onMouseEnter={() => setPick(i)}
              className={`flex h-10 w-full items-center gap-2.5 rounded-full px-2 text-left text-[15px] ${i === pick ? 'bg-white/10' : ''}`}
            >
              {o.user ? (
                <Avatar user={o.user} size={26} ringBg="var(--default)" />
              ) : (
                <span className="flex h-[26px] w-[26px] items-center justify-center rounded-full bg-white text-black">
                  <AtIcon size={15} />
                </span>
              )}
              <span className="truncate">{o.label}</span>
              {!o.user && <span className="text-[13px] text-faint">{t('chat.mentionAll')}</span>}
            </button>
          ))}
        </div>
      )}
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          addFiles(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      <div data-chat-composer className="flex min-w-0 flex-col rounded-control bg-default">
        {failed.map((m) => (
          <div key={m.key} role="alert" className="mx-3 mt-3 flex animate-gx-rise-fast items-center gap-2 rounded-row bg-white/[0.06] py-1 pl-2 pr-1 text-[13px]">
            {m.delivery === 'checking' ? (
              <span className="flex max-w-[45%] items-center gap-1 text-muted">
                <ClockIcon aria-hidden="true" className="size-4 shrink-0" />{t('chat.deliveryChecking')}
              </span>
            ) : m.delivery === 'unknown' ? (
              <span className="flex max-w-[45%] items-center gap-1 text-warning">
                <QuestionMarkCircleIcon aria-hidden="true" className="size-4 shrink-0" />{t('chat.deliveryUnknown')}
              </span>
            ) : (
              <span className="flex max-w-[45%] items-center gap-1 text-danger">
                <ExclamationCircleIcon aria-hidden="true" className="size-4 shrink-0" />{t('chat.unsent')}
              </span>
            )}
            <span className="min-w-0 flex-1 truncate text-muted">{m.text.trim() || m.gif?.title || m.files[0]?.name || t('chat.attachmentLower')}</span>
            {m.delivery !== 'checking' && <button type="button" onClick={() => { void deliver(m); onSend(); }} className="shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-foreground hover:bg-white/10">
              {t('chat.unsentRetry')}
            </button>}
            {m.delivery !== 'checking' && <button type="button" aria-label={t('chat.unsentDismiss')} onClick={() => dismissSend(m.key)} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full hover:bg-white/10 hover:text-foreground">
              <XIcon size={14} strokeWidth={2.5} />
            </button>}
          </div>
        ))}
        {replyTo && (
          <div className="mx-3 mt-3 flex animate-gx-rise-fast items-center gap-2 rounded-row bg-white/[0.06] py-1 pl-2 pr-1 text-[13px] text-muted">
            <ReplyIcon size={15} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              {t('chat.replyTo')} <span className="font-medium text-foreground">{users[replyTo.userId]?.name ?? '…'}</span>:{' '}
              <EmojiText text={plainText(replyTo.content, users) || t('chat.attachmentLower')} />
            </span>
            <button onClick={() => setReplyingTo(id, null)} aria-label={t('chat.cancelReply')} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full hover:bg-white/10 hover:text-foreground">
              <XIcon size={14} strokeWidth={2.5} />
            </button>
          </div>
        )}
        {hasPending && (
          <div className="flex gap-2 overflow-x-auto px-3 pt-3">
            {gif && (
              <div className="relative h-24 w-28 shrink-0 overflow-hidden rounded-card bg-window">
                {klipyKey && (
                  <picture>
                    <source media="(prefers-reduced-motion: reduce)" srcSet={gif.preview} />
                    <img src={gif.animated} alt={gif.title} className="h-full w-full object-cover" />
                  </picture>
                )}
                <button type="button" aria-label={t('chat.gif.remove')} onClick={() => setGif(undefined)} className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80">
                  <XIcon size={14} strokeWidth={3} />
                </button>
              </div>
            )}
            {pending.map((p) => {
              const preview = p.preview ?? (p.image && p.upload ? (p.upload.previewUrl ?? p.upload.url) : undefined);
              return (
                <div key={p.key} className={`relative shrink-0 overflow-hidden bg-window ${p.image ? 'h-24 w-24 rounded-card' : 'flex h-24 w-44 flex-col justify-center gap-1 rounded-compact px-3'}`}>
                  {preview ? (
                    <img src={preview} alt="" className={`h-full w-full object-cover transition-opacity ${p.upload ? '' : 'opacity-50'}`} />
                  ) : !p.image ? (
                    <>
                      <PaperclipIcon size={18} className="text-muted" />
                      <span className="truncate text-[13px] text-foreground">{p.name}</span>
                      <span className="text-[12px] text-faint">{fileSize(p.size)}</span>
                    </>
                  ) : null}
                  {!p.upload && (
                    <span className="absolute inset-0 flex items-center justify-center bg-black/30">
                      <span role="progressbar" aria-label={p.name} className="h-6 w-6 rounded-full border-2 border-white/40 border-t-white motion-safe:animate-spin" />
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label={t('chat.removeFile', { name: p.name })}
                    onClick={() => remove(p)}
                    className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80"
                  >
                    <XIcon size={14} strokeWidth={3} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
        <div className="flex min-h-12 min-w-0 items-end gap-2 p-1.5">
          <RoundButton size="sm" tone="ghost" label={t('chat.attachFile')} onPress={() => fileInput.current?.click()} className="rounded-full! [&_svg]:size-5!">
            <PaperclipIcon />
          </RoundButton>
          <textarea
            ref={ref}
            data-composer=""
            rows={1}
            value={text}
            onChange={(e) => {
              setDismissedMention(null);
              setText(e.target.value);
              setCaret(e.target.selectionStart ?? e.target.value.length);
              sendTyping(id);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (showMentions && e.key === 'Escape') {
                e.preventDefault();
                setDismissedMention(text);
                return;
              }
              if (showMentions && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                e.preventDefault();
                setPick((i) => (i + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
                return;
              }
              if (showMentions && (e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
                e.preventDefault();
                insertMention(activeOption);
                return;
              }
              if (e.key === 'Escape' && replyId) {
                setReplyingTo(id, null);
                return;
              }
              if (e.key === 'ArrowUp' && !text && !hasPending) {
                e.preventDefault();
                editLast();
                return;
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files);
              if (files.length === 0) return;
              e.preventDefault();
              addFiles(files);
            }}
            placeholder={placeholder}
            aria-label={placeholder}
            className="max-h-[220px] min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[16px] leading-6 text-foreground outline-none placeholder:text-faint placeholder-shown:overflow-hidden placeholder-shown:text-ellipsis placeholder-shown:whitespace-nowrap"
          />
          <div className="flex shrink-0 items-center gap-1">
            <ExpressionPicker apiKey={klipyKey} busy={sendingExpression} gifDisabled={pending.length >= MAX_ATTACHMENTS}
              onGif={(value, draft) => { if (draft) attachGif(value); else void sendExpression(value.id); }}
              onSticker={(stickerId) => void sendExpression(undefined, stickerId)} onEmoji={insertEmoji} />
            <RoundButton
              size="sm" tone="accent" label={t('chat.send')} isDisabled={!canSend} onPress={send}
              className="rounded-full! disabled:opacity-100 disabled:[--button-fg:var(--muted)] [&_svg]:size-5!"
            >
              <PaperAirplaneIcon aria-hidden="true" />
            </RoundButton>
          </div>
        </div>
      </div>
    </div>
  );
}
