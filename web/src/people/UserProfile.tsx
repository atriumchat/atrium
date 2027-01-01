import { useRef, useState, type ReactNode } from 'react';
import { Button, Popover } from '@heroui/react';
import { ClockIcon, LockOpenIcon, NoSymbolIcon, UserMinusIcon } from '@heroicons/react/24/solid';
import { api } from '../api';
import { addUser, messageUser, showError, useNameColor, useStore } from '../store';
import { toggleUserMute, useUserMuted } from '../voice/devices';
import { VolumeSlider } from '../ui/ui';
import { ContextMenu, Menu, MenuItem, MenuSeparator, useContextMenu, type MenuSpec } from '../ui/Menu';
import { RoleChips, topOf, useMyTop, UserRolesEditor } from './Roles';
import type { MyStatus, User } from '../types';
import { Avatar } from '../ui/Avatar';
import { ConfirmDialog, Window } from '../ui/Dialog';
import { ResetLinkButton } from './ResetLink';
import { useT, type Key } from '../i18n';
import { dateOnly } from '../chat/format';
import { AtIcon, BubbleIcon, CameraIcon, CheckIcon, PencilIcon, PhoneIcon, SpeakerIcon, SpeakerSlashIcon, TrashIcon, UserIcon, UserPlusIcon, FriendIcon, XIcon } from '../ui/icons';
import { joinVoice } from '../voice/voice';

type Placement = 'top' | 'bottom' | 'left' | 'right' | 'right top' | 'left top' | 'top start' | 'bottom start';

/**
 * Wrap any avatar or name: clicking it opens the person's profile card, a right-click their menu (the same one
 * wherever you meet them: a message, the member list, a call).
 */
export function UserProfile(props: { userId: string; children: ReactNode; placement?: Placement; className?: string }) {
  const [open, setOpen] = useState(false);
  const { t } = useT();
  const name = useStore((s) => s.users[props.userId]?.name ?? '');
  const ctx = useContextMenu(({ point, close }) => <PersonContextMenu userId={props.userId} point={point} onClose={close} onProfile={() => setOpen(true)} />);
  return (
    <span className="contents" {...ctx.bind(null)}>
      <Popover isOpen={open} onOpenChange={(next) => !(next && ctx.justHeld()) && setOpen(next)}>
        <Popover.Trigger aria-label={t('people.profile.label', { name })} className={props.className ?? 'cursor-pointer'}>
          {props.children}
        </Popover.Trigger>
        {/* On a low window the card scrolls instead of losing its last rows under the edge. */}
        <Popover.Content placement={props.placement ?? 'right top'} className="max-h-[calc(100dvh-24px)] w-80 overflow-y-auto p-0">
          <Popover.Dialog className="p-0 outline-none">
            <ProfileCard userId={props.userId} onClose={() => setOpen(false)} />
          </Popover.Dialog>
        </Popover.Content>
      </Popover>
      {ctx.menu}
    </span>
  );
}

/** Puts "@name " at the end of what's typed in the message field, as if it had been picked from the list there. */
function mentionInComposer(name: string) {
  const field = document.querySelector<HTMLTextAreaElement>('textarea[data-composer]');
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  if (!field || !set) return;
  const before = field.value;
  set.call(field, `${before}${before && !/\s$/.test(before) ? ' ' : ''}@${name} `);
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.focus();
}

type Asking = 'friend' | 'block' | 'remove';

/**
 * What the menu of a person has: their profile, a mention (where there is a message field), a message and a call, the
 * friendship, and the red rows last: block, and for those who may, taking them off the server. In a call you're in,
 * their volume on top and "mute for me". `pending` is true from the moment a pick opens a window until it's closed, so a
 * menu that lives only while it's open can wait for it.
 */
export function usePersonMenu(userId: string, options: { voice?: boolean; onProfile?: () => void; onDone?: () => void } = {}) {
  const { t } = useT();
  const user = useStore((s) => s.users[userId]);
  const isMe = useStore((s) => s.me?.id === userId);
  const status = useStore((s) => s.friends.find((f) => f.userId === userId)?.status);
  const blocked = useStore((s) => s.blocked.includes(userId));
  const mayRemove = useStore((s) => s.permissions.includes('removeMembers'));
  const myTop = useMyTop();
  const canRemove = useStore((s) => !!s.users[userId] && !s.users[userId].admin && (s.isAdmin || (mayRemove && topOf(s.users[userId], s.roles) < myTop)));
  const inMyCall = useStore((s) => s.voiceStatus === 'connected' && s.voiceState.some((v) => v.userId === userId && v.channelId === s.voiceChannelId));
  const [asking, setAsking] = useState<Asking | 'profile' | null>(null);
  const pending = useRef(false);
  const name = user?.name ?? '';

  function ask(next: Asking | 'profile') {
    pending.current = true;
    setAsking(next);
  }
  function done() {
    pending.current = false;
    setAsking(null);
    options.onDone?.();
  }
  async function friends(action: () => Promise<unknown>) {
    try {
      useStore.setState({ friends: (await action()) as never });
    } catch (e) {
      showError(e instanceof Error ? e.message : t('people.failed'));
    }
  }
  async function block(action: () => Promise<string[]>) {
    try {
      useStore.setState({ blocked: await action() });
    } catch (e) {
      showError(e instanceof Error ? e.message : t('people.failed'));
    }
  }
  async function serverSide(action: () => Promise<User>) {
    try {
      addUser(await action());
    } catch (e) {
      showError(e instanceof Error ? e.message : t('people.failed'));
    }
  }

  function run(key: string) {
    if (key === 'profile') return options.onProfile ? options.onProfile() : ask('profile');
    if (key === 'mention') return mentionInComposer(name);
    if (key === 'message') return void messageUser(userId);
    if (key === 'call') return void messageUser(userId).then((dm) => dm && joinVoice(dm.id));
    if (key === 'mute') return void toggleUserMute(userId);
    if (key === 'add') return void friends(() => api.addFriend(name));
    if (key === 'accept') return void friends(() => api.acceptFriend(userId));
    if (key === 'unfriend') return ask('friend');
    if (key === 'unblock') return void block(() => api.unblock(userId));
    if (key === 'block') return ask('block');
    if (key === 'letBack') return void serverSide(() => api.letBack(userId));
    if (key === 'remove') return ask('remove');
  }

  const showVolume = !!options.voice && inMyCall && !isMe;
  const mutedForMe = useUserMuted(userId);
  const mentionable = !!document.querySelector('textarea[data-composer]');
  const spec: MenuSpec = {
    label: t('people.menu.actions', { name }),
    onAction: run,
    header: showVolume ? (
      <div className="px-4 pt-3">
        <VolumeSlider userId={userId} name={name} />
      </div>
    ) : undefined,
    children: isMe
      ? [<MenuItem key="profile" id="profile" label={t('people.menu.profile')} icon={<UserIcon />} />]
      : [
          <MenuItem key="profile" id="profile" label={t('people.menu.profile')} icon={<UserIcon />} />,
          mentionable && <MenuItem key="mention" id="mention" label={t('chat.mention')} icon={<AtIcon />} />,
          <MenuItem key="message" id="message" label={t('people.friends.message')} icon={<BubbleIcon />} disabled={blocked} />,
          <MenuItem key="call" id="call" label={t('voice.call.start')} icon={<PhoneIcon />} disabled={blocked} />,
          showVolume && <MenuItem key="mute" id="mute" label={t(mutedForMe ? 'voice.userUnmute' : 'voice.userMute')} icon={mutedForMe ? <SpeakerIcon /> : <SpeakerSlashIcon />} />,
          <MenuSeparator key="friends" />,
          status === 'incoming' ? (
            <MenuItem key="friend" id="accept" label={t('people.profile.acceptRequest')} icon={<CheckIcon />} disabled={blocked} />
          ) : status === 'friend' ? (
            <MenuItem key="friend" id="unfriend" label={t('people.profile.removeFriend')} icon={<UserMinusIcon />} />
          ) : status === 'outgoing' ? (
            <MenuItem key="friend" id="unfriend" label={t('people.friends.cancelRequest')} icon={<XIcon />} />
          ) : (
            <MenuItem key="friend" id="add" label={t('people.menu.addFriend')} icon={<UserPlusIcon />} disabled={blocked} />
          ),
          <MenuSeparator key="danger" />,
          <MenuItem key="block" id={blocked ? 'unblock' : 'block'} label={blocked ? t('people.profile.unblock') : t('people.profile.block')} icon={blocked ? <LockOpenIcon /> : <NoSymbolIcon />} danger={!blocked} />,
          canRemove && (user?.removed
            ? <MenuItem key="server" id="letBack" label={t('people.admin.letBack')} icon={<UserPlusIcon />} />
            : <MenuItem key="server" id="remove" label={t('people.admin.remove')} icon={<UserMinusIcon />} danger />),
        ],
  };

  const dialogs = (
    <>
      {asking === 'profile' && (
        <Window label={t('people.profile.label', { name })} onClose={done} className="w-80 overflow-hidden p-0">
          <ProfileCard userId={userId} onClose={done} />
        </Window>
      )}
      {asking === 'friend' && (
        <ConfirmDialog
          title={status === 'friend' ? t('people.profile.removeFriendTitle', { name }) : t('people.profile.cancelRequestTitle', { name })}
          text=""
          confirmLabel={status === 'friend' ? t('people.profile.removeFriend') : t('people.friends.cancelRequest')}
          onConfirm={() => friends(() => api.removeFriend(userId))}
          onClose={done}
        />
      )}
      {asking === 'block' && (
        <ConfirmDialog title={t('people.profile.blockTitle', { name })} text={t('people.profile.blockText')} confirmLabel={t('people.profile.block')} onConfirm={() => block(() => api.block(userId))} onClose={done} />
      )}
      {asking === 'remove' && (
        <ConfirmDialog title={t('people.admin.removeTitle', { name })} text={t('people.admin.removeText')} confirmLabel={t('people.admin.remove')} onConfirm={() => serverSide(() => api.removeUser(userId))} onClose={done} />
      )}
    </>
  );
  return { spec: user ? spec : null, dialogs, pending };
}

/** A person's menu at a point: lives only while it's open, or while a window it opened is. */
export function PersonContextMenu({ userId, point, onClose, voice, onProfile }: { userId: string; point: { x: number; y: number }; onClose: () => void; voice?: boolean; onProfile?: () => void }) {
  const [open, setOpen] = useState(true);
  const { spec, dialogs, pending } = usePersonMenu(userId, { voice, onProfile, onDone: onClose });
  if (!spec) return null;
  return (
    <>
      {open && (
        <ContextMenu
          point={point}
          onClose={() => {
            setOpen(false);
            if (!pending.current) onClose();
          }}
          {...spec}
        />
      )}
      {dialogs}
    </>
  );
}

/** A person's row or tile in a call: a click or a right-click opens their menu (volume on top), "..." too. */
export function usePersonContext(userId: string, options: { onProfile?: () => void } = {}) {
  const ctx = useContextMenu(({ point, close }) => <PersonContextMenu userId={userId} point={point} onClose={close} voice onProfile={options.onProfile} />);
  return ctx;
}

export function ProfileCard({ userId, onClose }: { userId: string; onClose: () => void }) {
  const { t } = useT();
  const user = useStore((s) => s.users[userId]);
  const inviter = useStore((s) => (s.users[userId]?.invitedBy ? s.users[s.users[userId].invitedBy!] : undefined));
  const isMe = useStore((s) => s.me?.id === userId);
  const online = useStore((s) => s.online.includes(userId));
  const isAdmin = useStore((s) => s.isAdmin);
  const nameColor = useNameColor(userId);
  const manageRoles = useStore((s) => s.permissions.includes('manageRoles'));
  const myTop = useMyTop();
  // Removing someone: the admin, or a role allowed to, and then only someone below one's own top role.
  const canRemove = useStore(
    (s) => !!s.users[userId] && !s.users[userId].admin && (s.isAdmin || (s.permissions.includes('removeMembers') && topOf(s.users[userId], s.roles) < myTop)),
  );
  const [editingRoles, setEditingRoles] = useState(false);
  const room = useStore((s) => {
    const entry = s.voiceState.find((v) => v.userId === userId);
    return entry ? s.channels.find((c) => c.id === entry.channelId)?.name : undefined;
  });
  const blocked = useStore((s) => s.blocked.includes(userId));
  if (!user) return null;

  if (isMe) {
    return (
      <div>
        {/* The banner is your own photo, blurred down to a mood; graphite when there's no photo. */}
        <div className="relative h-20 overflow-hidden bg-surface-tertiary">
          {user.avatarUrl && <img src={user.avatarUrl} alt="" className="h-full w-full scale-150 object-cover opacity-70 blur-2xl" />}
        </div>
        <div className="px-5 pb-5">
          <div className="-mt-11">
            <AvatarPicker />
          </div>
          <h2 className="mt-2 text-[20px] font-bold leading-7" style={nameColor ? { color: nameColor } : undefined}>
            {user.name}
          </h2>
          <StatusPicker />
          <div className="my-3 h-px bg-separator" />
          <h3 className="text-[12px] text-faint">{t('people.profile.about')}</h3>
          <BioEditor initial={user.bio} />
          <h3 className="mt-3 text-[12px] text-faint">{t('people.profile.since')}</h3>
          <p className="mt-1 text-[14px]">{dateOnly(user.createdAt, { day: 'numeric', month: 'long', year: 'numeric' })}</p>
        </div>
      </div>
    );
  }

  const presence = user.removed
    ? t('people.admin.removed')
    : room ? t('people.profile.inRoom', { room }) : online ? (user.status === 'dnd' ? t('people.profile.dnd') : t('people.profile.online')) : t('people.profile.offline');
  const dot = room || (online && user.status !== 'dnd') ? 'bg-success' : online ? 'bg-danger' : 'bg-faint';
  // Someone else's card, top to bottom (as in the native app): who they are and where they are now; what you can
  // do as three equal tiles; what there is to know about them in one group; blocking apart at the foot.
  return (
    <div className="pb-4">
      <div className="relative h-24 overflow-hidden bg-surface-tertiary">
        {user.avatarUrl && <img src={user.avatarUrl} alt="" className="h-full w-full scale-150 object-cover opacity-70 blur-2xl" />}
      </div>
      <div className="flex flex-col items-center px-5">
        <div className="-mt-12 w-fit rounded-full bg-overlay p-1.5">
          <Avatar user={user} size={88} ringBg="var(--overlay)" />
        </div>
        <h2 className="mt-1.5 max-w-full truncate text-[22px] font-bold leading-7" style={nameColor ? { color: nameColor } : undefined}>
          {user.name}
        </h2>
        <p className={`mt-0.5 flex items-center gap-1.5 text-[14px] ${room ? 'text-success' : 'text-muted'}`}>
          <span className={`size-2 rounded-full ${dot}`} />
          {presence}
        </p>
        {user.statusText && <p className="mt-1.5 text-center text-[15px] leading-5">{user.statusText}</p>}
      </div>

      <div className="mt-4 flex flex-col gap-3 px-3">
        <div className="flex gap-2">
          <Tile label={t('people.friends.message')} disabled={blocked} onPress={() => { onClose(); void messageUser(userId); }}>
            <BubbleIcon size={21} />
          </Tile>
          <Tile label={t('voice.call.start')} disabled={blocked} onPress={async () => { onClose(); const dm = await messageUser(userId); if (dm) void joinVoice(dm.id); }}>
            <PhoneIcon size={21} />
          </Tile>
          <FriendTile userId={userId} name={user.name} disabled={blocked} />
        </div>

        <div className="overflow-hidden rounded-compact bg-default">
          <Fact label={t('people.profile.about')}>
            <span className={`whitespace-pre-wrap break-words ${user.bio ? '' : 'text-muted'}`}>{user.bio || t('people.profile.noBio')}</span>
          </Fact>
          <div className="ml-4 h-px bg-white/[0.08]" />
          <Fact label={t('people.profile.since')}>{dateOnly(user.createdAt, { day: 'numeric', month: 'long', year: 'numeric' })}</Fact>
          {(manageRoles || !!user.roles?.length) && (
            <>
              <div className="ml-4 h-px bg-white/[0.08]" />
              <Fact label={t('people.roles.title')}>
                {editingRoles ? (
                  <UserRolesEditor user={user} onDone={() => setEditingRoles(false)} />
                ) : (
                  <>
                    <RoleChips user={user} />
                    {manageRoles && (
                      <button type="button" onClick={() => setEditingRoles(true)} className="mt-1 text-[14px] text-muted hover:text-foreground hover:underline">
                        {t('people.roles.edit')}
                      </button>
                    )}
                  </>
                )}
              </Fact>
            </>
          )}
          {inviter && (
            <>
              <div className="ml-4 h-px bg-white/[0.08]" />
              <Fact label={t('people.profile.invitedBy')}>
                <span className="flex items-center gap-2">
                  <Avatar user={inviter} size={22} ringBg="var(--default)" />
                  <span className="truncate">{inviter.name}</span>
                </span>
              </Fact>
            </>
          )}
        </div>

        <div className="overflow-hidden rounded-compact bg-default">
          <BlockButton userId={userId} name={user.name} />
          {canRemove && <ServerActions user={user} />}
        </div>
        {isAdmin && !user.removed && <ResetLinkButton userId={userId} name={user.name} />}
      </div>
    </div>
  );
}

/** A fact about them: its name small and grey, the fact under it, as in Contacts. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="px-4 py-2.5">
      <div className="text-[13px] text-muted">{label}</div>
      <div className="mt-0.5 text-[15px] leading-5">{children}</div>
    </div>
  );
}

/** One of the three actions under the name: an icon over its word, all three the same size. */
function Tile({ label, action, onPress, children, disabled, accent, busy }: { label: string; action?: string; onPress: () => void; children: ReactNode; disabled?: boolean; accent?: boolean; busy?: boolean }) {
  return (
    <button
      type="button"
      onClick={onPress}
      disabled={disabled || busy}
      aria-description={action}
      title={action}
      className={`flex h-16 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-full transition-[background-color,transform,opacity] active:scale-[0.97] disabled:opacity-40 ${accent ? 'bg-white text-black hover:bg-[#e7e7ea]' : 'bg-default hover:bg-[#28282d]'}`}
    >
      {children}
      <span className="max-w-full truncate px-1 text-[13px] font-medium">{label}</span>
    </button>
  );
}

/**
 * The friendship as a tile: "Add", "Accept" (white: it's waiting for you), or what already is — "Friends",
 * "Requested" — where undoing it asks first instead of happening on a stray click.
 */
function FriendTile({ userId, name, disabled }: { userId: string; name: string; disabled?: boolean }) {
  const { t } = useT();
  const status = useStore((s) => s.friends.find((f) => f.userId === userId)?.status);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      useStore.setState({ friends: (await action()) as never });
    } catch (e) {
      showError(e instanceof Error ? e.message : t('people.failed'));
    } finally {
      setBusy(false);
    }
  }
  const undo = status === 'friend' || status === 'outgoing';
  return (
    <>
      {status === 'incoming' ? (
        <Tile label={t('people.friends.accept')} accent busy={busy} disabled={disabled} onPress={() => void run(() => api.acceptFriend(userId))}>
          <CheckIcon size={21} />
        </Tile>
      ) : status === 'friend' ? (
        <Tile label={t('people.profile.isFriend')} action={t('people.profile.removeFriend')} busy={busy} disabled={disabled} onPress={() => setAsking(true)}>
          <FriendIcon size={21} />
        </Tile>
      ) : status === 'outgoing' ? (
        <Tile label={t('people.profile.requested')} action={t('people.friends.cancelRequest')} busy={busy} disabled={disabled} onPress={() => setAsking(true)}>
          <ClockIcon className="size-[21px]" aria-hidden="true" />
        </Tile>
      ) : (
        <Tile label={t('people.profile.add')} busy={busy} disabled={disabled} onPress={() => void run(() => api.addFriend(name))}>
          <UserPlusIcon size={21} />
        </Tile>
      )}
      {asking && undo && (
        <ConfirmDialog
          title={status === 'friend' ? t('people.profile.removeFriendTitle', { name }) : t('people.profile.cancelRequestTitle', { name })}
          text=""
          confirmLabel={status === 'friend' ? t('people.profile.removeFriend') : t('people.friends.cancelRequest')}
          onConfirm={() => run(() => api.removeFriend(userId))}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}

const STATUSES: { id: MyStatus; label: Key }[] = [
  { id: 'online', label: 'people.profile.online' },
  { id: 'dnd', label: 'people.profile.dnd' },
  { id: 'invisible', label: 'people.profile.invisible' },
];

/** Your status: online, do not disturb (no sounds or notifications), invisible (you look offline), plus a line. */
function StatusPicker() {
  const { t } = useT();
  const status = useStore((s) => s.myStatus);
  const saved = useStore((s) => s.myStatusText);
  const [text, setText] = useState(saved);

  async function save(next: MyStatus, nextText = text) {
    try {
      const r = await api.setStatus(next, nextText.trim());
      useStore.setState({ myStatus: r.status, myStatusText: r.text });
    } catch (e) {
      showError(e instanceof Error ? e.message : t('people.profile.statusFailed'));
    }
  }

  return (
    <div className="mt-3">
      <div className="flex gap-1 rounded-full bg-surface-tertiary p-1">
        {STATUSES.map((o) => (
          <button
            key={o.id}
            onClick={() => save(o.id)}
            aria-pressed={status === o.id}
            className={`h-8 flex-auto whitespace-nowrap rounded-full px-2 text-[12px] font-medium transition-colors ${status === o.id ? 'bg-white text-black' : 'text-muted hover:text-foreground'}`}
          >
            {t(o.label)}
          </button>
        ))}
      </div>
      <input
        value={text}
        maxLength={64}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text.trim() !== saved && save(status)}
        onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
        placeholder={t('people.profile.statusPlaceholder')}
        aria-label={t('people.profile.statusLabel')}
        className="mt-2 h-10 w-full rounded-full bg-surface-tertiary px-4 text-[14px] outline-none placeholder:text-faint focus:ring-2 focus:ring-focus"
      />
      {status === 'dnd' && <p className="mt-1.5 px-1 text-[12px] text-faint">{t('people.profile.dndNote')}</p>}
      {status === 'invisible' && <p className="mt-1.5 px-1 text-[12px] text-faint">{t('people.profile.invisibleNote')}</p>}
    </div>
  );
}

/** Block or unblock: no DMs or calls between you, no friend requests, their messages folded away. */
function BlockButton({ userId, name }: { userId: string; name: string }) {
  const { t } = useT();
  const blocked = useStore((s) => s.blocked.includes(userId));
  const [asking, setAsking] = useState(false);

  async function run(action: () => Promise<string[]>) {
    try {
      useStore.setState({ blocked: await action() });
    } catch (e) {
      showError(e instanceof Error ? e.message : t('people.failed'));
    }
  }

  return (
    <>
      <button
        onClick={() => (blocked ? run(() => api.unblock(userId)) : setAsking(true))}
        className={`w-full px-4 py-3 text-left text-[15px] transition-colors hover:bg-white/[0.06] ${blocked ? 'text-foreground' : 'text-danger'}`}
      >
        {blocked ? t('people.profile.unblock') : t('people.profile.block')}
      </button>
      {asking && (
        <ConfirmDialog
          title={t('people.profile.blockTitle', { name })}
          text={t('people.profile.blockText')}
          confirmLabel={t('people.profile.block')}
          onConfirm={() => run(() => api.block(userId))}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}

/**
 * The admin's say over someone on the server: take them off it (out everywhere, not back in) or let them back. Rows of
 * the card's last group, under the personal block, which only concerns the two of you.
 */
function ServerActions({ user }: { user: User }) {
  const { t } = useT();
  const [asking, setAsking] = useState(false);

  async function run(action: () => Promise<User>) {
    try {
      addUser(await action());
    } catch (e) {
      showError(e instanceof Error ? e.message : t('people.failed'));
    }
  }

  const row = 'w-full px-4 py-3 text-left text-[15px] transition-colors hover:bg-white/[0.06]';
  return (
    <>
      <div className="ml-4 h-px bg-white/[0.08]" />
      {user.removed ? (
        <button onClick={() => void run(() => api.letBack(user.id))} className={row}>
          {t('people.admin.letBack')}
        </button>
      ) : (
        <button onClick={() => setAsking(true)} className={`${row} text-danger`}>
          {t('people.admin.remove')}
        </button>
      )}
      {asking && (
        <ConfirmDialog
          title={t('people.admin.removeTitle', { name: user.name })}
          text={t('people.admin.removeText')}
          confirmLabel={t('people.admin.remove')}
          onConfirm={() => run(() => api.removeUser(user.id))}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}

function applyMe(me: User) {
  useStore.setState((s) => ({ me, users: { ...s.users, [me.id]: me } }));
}

/** Your own avatar in the card: click to pick a picture, with a remove option once one is set. */
export function AvatarPicker({ size = 80 }: { size?: number }) {
  const { t } = useT();
  const me = useStore((s) => s.me);
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function upload(file: File | undefined) {
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) return showError(t('people.profile.imageTooBig'));
    setBusy(true);
    try {
      applyMe(await api.uploadAvatar(file));
    } catch (e) {
      showError(e instanceof Error ? e.message : t('people.profile.uploadFailed'));
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  async function remove() {
    setBusy(true);
    try {
      applyMe(await api.deleteAvatar());
    } catch (e) {
      showError(e instanceof Error ? e.message : t('people.profile.removeFailed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative w-fit rounded-full bg-overlay p-1.5">
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        aria-label={t('people.profile.uploadPhoto')}
        className="group relative block rounded-full outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <Avatar user={me ?? undefined} size={size} ringBg="var(--overlay)" />
        <span
          className={`absolute inset-0 flex items-center justify-center rounded-full bg-black/50 text-white transition-opacity ${
            busy ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'
          }`}
        >
          {busy ? <span className="h-5 w-5 animate-spin rounded-full border-2 border-white/40 border-t-white" /> : <CameraIcon size={24} />}
        </span>
      </button>
      {/* iOS contact-photo style edit badge: upload or remove. */}
      <Menu
        label={t('people.profile.photo')}
        triggerClassName="absolute bottom-1.5 right-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-default text-foreground outline-none ring-[3px] ring-[var(--overlay)] transition-colors hover:bg-default/80 data-[focus-visible=true]:ring-focus"
        trigger={<PencilIcon size={14} strokeWidth={2.2} />}
        placement="bottom start"
        onAction={(key) => (key === 'remove' ? remove() : inputRef.current?.click())}
      >
        <MenuItem id="upload" label={t('people.profile.uploadPhoto')} icon={<CameraIcon />} />
        {me?.avatarUrl ? <MenuSeparator /> : null}
        {me?.avatarUrl ? <MenuItem id="remove" label={t('people.profile.removePhoto')} icon={<TrashIcon />} danger /> : null}
      </Menu>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="hidden"
        onChange={(e) => upload(e.target.files?.[0])}
      />
    </div>
  );
}

export function BioEditor({ initial, className }: { initial: string; className?: string }) {
  const { t } = useT();
  const [bio, setBio] = useState(initial);
  const [saving, setSaving] = useState(false);
  const changed = bio.trim() !== initial;

  async function save() {
    setSaving(true);
    try {
      const me = await api.updateMe(bio);
      useStore.setState((s) => ({ me, users: { ...s.users, [me.id]: me } }));
    } catch (e) {
      showError(e instanceof Error ? e.message : t('people.profile.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-1.5">
      <textarea
        value={bio}
        onChange={(e) => setBio(e.target.value)}
        maxLength={190}
        rows={3}
        placeholder={t('people.profile.bioPlaceholder')}
        aria-label={t('people.profile.about')}
        className={className ?? 'w-full resize-none rounded-compact bg-surface-tertiary px-4 py-2.5 text-[14px] outline-none placeholder:text-faint focus:ring-2 focus:ring-focus'}
      />
      {changed && (
        <Button size="sm" isPending={saving} onPress={save} className="mt-1.5 rounded-full">
          {t('people.profile.save')}
        </Button>
      )}
    </div>
  );
}

/** Add / accept / cancel / remove, depending on the current relationship. */
export function FriendButton({ userId, name }: { userId: string; name: string }) {
  const { t } = useT();
  const status = useStore((s) => s.friends.find((f) => f.userId === userId)?.status);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      useStore.setState({ friends: (await action()) as never });
    } catch (e) {
      showError(e instanceof Error ? e.message : t('people.failed'));
    } finally {
      setBusy(false);
    }
  }

  const common = { size: 'sm' as const, isPending: busy, className: 'flex-1 rounded-full' };
  if (status === 'friend') {
    return (
      <Button {...common} variant="tertiary" onPress={() => run(() => api.removeFriend(userId))}>
        {t('people.profile.removeFriend')}
      </Button>
    );
  }
  if (status === 'incoming') {
    return (
      <Button {...common} onPress={() => run(() => api.acceptFriend(userId))}>
        {t('people.profile.acceptRequest')}
      </Button>
    );
  }
  if (status === 'outgoing') {
    return (
      <Button {...common} variant="tertiary" onPress={() => run(() => api.removeFriend(userId))}>
        {t('people.friends.cancelRequest')}
      </Button>
    );
  }
  return (
    <Button {...common} variant="tertiary" onPress={() => run(() => api.addFriend(name))}>
      {t('people.friends.add')}
    </Button>
  );
}
