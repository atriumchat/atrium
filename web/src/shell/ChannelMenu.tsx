import { useState, type ReactNode } from 'react';
import { Button, Input, TextField } from '@heroui/react';
import { api } from '../api';
import { addDm, channelMuteState, getSessionEpoch, markRead, selectChannel, setChannels, setVoiceChat, showError, useStore, voiceMembers } from '../store';
import { sendMessage } from '../socket';
import { localeOf, useT } from '../i18n';
import { roomToken } from '../ui/Markdown';
import { Avatar } from '../ui/Avatar';
import type { Channel } from '../types';
import { ConfirmDialog, Dialog } from '../ui/Dialog';
import { EmptyState } from '../ui/Illustrations';
import { BellIcon, BellSlashIcon, BubbleIcon, CheckIcon, FolderIcon, LockIcon, PencilIcon, ReadIcon, SearchIcon, TrashIcon, UserPlusIcon } from '../ui/icons';
import { ContextMenu, Menu, MenuItem, MenuSeparator, SubMenu, useContextMenu, type MenuSpec } from '../ui/Menu';
import { ChannelAccessDialog } from './ChannelAccess';
import { DURATIONS, untilText } from './MeCard';
import { EllipsisHorizontalIcon } from '@heroicons/react/24/solid';
import { CopyButton } from '../ui/CopyButton';
import { useMyInvite } from '../people/Invites';
import { inviteLink } from '../people/invite';

type Action = 'read' | 'mute' | 'chat' | 'invite' | 'rename' | 'move' | 'access' | 'delete';

/**
 * What a server channel's menu has: everyone can mark a text channel read and mute it, open a voice room's chat and
 * call friends into it; the admin also renames, moves and deletes (and reorders by dragging in the list). The same
 * rows come from the "..." and from a right-click on the channel's row. `spec` is null when there's nothing to offer.
 */
function useChannelMenu(channelId: string) {
  const { t } = useT();
  const channels = useStore((s) => s.channels);
  const canManage = useStore((s) => s.canManageChannels);
  const unread = useStore((s) => s.unread[channelId] ?? 0);
  const muted = useStore((s) => s.mutedChannels.includes(channelId));
  const until = useStore((s) => s.mutedUntil === null ? null : s.mutedUntil[channelId]);
  // Which channel a dialog is for: the same menu may be showing another channel once this one is gone.
  const [dialog, setDialog] = useState<{ action: 'invite' | 'rename' | 'move' | 'access' | 'delete'; id: string } | null>(null);
  const hasCategories = useStore((s) => s.categories.length > 0);
  const channel = channels.find((c) => c.id === channelId);
  if (!channel) return { channel: undefined, spec: null, dialogs: null };
  const isText = channel.kind === 'text';

  async function run(action: Action, minutes?: number) {
    if (!channel) return;
    try {
      if (action === 'read') markRead(channel.id);
      if (action === 'mute') {
        const epoch = getSessionEpoch();
        const state = await api.muteChannel(channel.id, !muted, minutes || undefined);
        if (epoch === getSessionEpoch()) useStore.setState(channelMuteState(Array.isArray(state) ? { mutedChannels: state } : state));
      }
      if (action === 'chat') {
        selectChannel(channel.id);
        setVoiceChat(true);
      }
      if (action === 'invite' || action === 'rename' || action === 'move' || action === 'access' || action === 'delete') setDialog({ action, id: channel.id });
    } catch (e) {
      showError(e instanceof Error ? e.message : t('shell.menu.failed'));
    }
  }

  const spec: MenuSpec = {
    label: isText ? t('shell.menu.channelActions') : t('shell.menu.roomActions'),
    onAction: (key) => void run(key as Action),
    children: [
      // Nothing to read isn't a reason to hide it: the row stays, greyed.
      isText && <MenuItem key="read" id="read" label={t('shell.menu.markRead')} icon={<ReadIcon />} disabled={unread === 0} />,
      isText && (!muted && until !== null ? (
        <SubMenu key="duration" id="duration" label={t('shell.menu.mute')} description={t('chat.mute.description')} icon={<BellSlashIcon />}
          onAction={(key) => void run('mute', Number(key))}>
          {DURATIONS.map(([minutes, key]) => <MenuItem key={minutes} id={String(minutes)} label={minutes ? t(key) : t('chat.mute.manual')} />)}
        </SubMenu>
      ) : (
        <MenuItem key="mute" id="mute" label={muted ? t('shell.menu.unmute') : t('shell.menu.mute')}
          description={until ? untilText(until) : t('chat.mute.description')} icon={muted ? <BellIcon /> : <BellSlashIcon />} />
      )),
      !isText && <MenuItem key="chat" id="chat" label={t('shell.menu.openChat')} icon={<BubbleIcon />} />,
      !isText && <MenuItem key="invite" id="invite" label={t('shell.menu.inviteToRoom')} icon={<UserPlusIcon />} />,
      canManage && <MenuSeparator key="admin" />,
      canManage && <MenuItem key="rename" id="rename" label={t('shell.menu.rename')} icon={<PencilIcon />} />,
      canManage && hasCategories && <MenuItem key="move" id="move" label={t('shell.menu.move')} icon={<FolderIcon />} />,
      canManage && <MenuItem key="access" id="access" label={t('shell.menu.access')} icon={<LockIcon />} />,
      canManage && <MenuSeparator key="danger" />,
      canManage && <MenuItem key="delete" id="delete" label={isText ? t('shell.menu.deleteChannel') : t('shell.menu.deleteRoom')} icon={<TrashIcon />} danger />,
    ],
  };

  const dialogs = (
    <>
      {dialog?.id === channel.id && dialog.action === 'invite' && <InviteToRoom channel={channel} onClose={() => setDialog(null)} />}
      {dialog?.id === channel.id && dialog.action === 'rename' && <RenameChannel channel={channel} onClose={() => setDialog(null)} />}
      {dialog?.id === channel.id && dialog.action === 'move' && <MoveChannel channel={channel} onClose={() => setDialog(null)} />}
      {dialog?.id === channel.id && dialog.action === 'access' && <ChannelAccessDialog channel={channel} onClose={() => setDialog(null)} />}
      {dialog?.id === channel.id && dialog.action === 'delete' && <DeleteChannel channel={channel} onClose={() => setDialog(null)} />}
    </>
  );
  return { channel, spec, dialogs };
}

/** A server channel's "...", in its header and on its row in the list. */
export function ChannelMenu({ channelId, className = '' }: { channelId: string; className?: string }) {
  const { t } = useT();
  const { channel, spec, dialogs } = useChannelMenu(channelId);
  if (!channel || !spec) return null;
  return (
    <>
      <Menu
        {...spec}
        triggerLabel={channel.kind === 'text' ? t('shell.menu.channelActionsNamed', { name: channel.name }) : t('shell.menu.roomActionsNamed', { name: channel.name })}
        triggerClassName={className ? `flex shrink-0 items-center justify-center rounded-full outline-none transition-colors hover:bg-default data-[focus-visible=true]:ring-2 data-[focus-visible=true]:ring-focus ${className}` : 'header-action'}
        trigger={<EllipsisHorizontalIcon className="size-5" aria-hidden="true" />}
      />
      {dialogs}
    </>
  );
}

/** A channel's row in the list: a right-click on it opens the same menu as its "...". */
export function ChannelContext({ channelId, className, children }: { channelId: string; className?: string; children: ReactNode }) {
  const { spec, dialogs } = useChannelMenu(channelId);
  const ctx = useContextMenu(({ point, close }) => spec && <ContextMenu point={point} onClose={close} {...spec} />);
  return (
    <div className={className} {...ctx.bind(null)}>
      {children}
      {ctx.menu}
      {dialogs}
    </div>
  );
}

/**
 * Friends to call into a voice room: each "Invite" sends them a room card in your DM, with a button to
 * join. People already in the room aren't offered.
 */
export function InviteToRoom({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const { t, lang } = useT();
  const friends = useStore((s) => s.friends);
  const users = useStore((s) => s.users);
  const voiceState = useStore((s) => s.voiceState);
  const inside = new Set(voiceMembers(voiceState, channel.id).map((e) => e.userId));
  const [filter, setFilter] = useState('');
  const [sent, setSent] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [mine] = useMyInvite();
  const full = !!mine && mine.limit !== null && mine.invited.length >= mine.limit;
  const link = mine && !full ? inviteLink(mine.code) : '';
  const q = filter.trim().toLowerCase();
  const candidates = friends
    .filter((f) => f.status === 'friend' && !inside.has(f.userId))
    .map((f) => users[f.userId])
    .filter((u) => u && (!q || u.name.toLowerCase().includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name, localeOf(lang)));

  async function invite(userId: string) {
    setBusy(userId);
    try {
      const dm = await api.openDm(userId);
      addDm(dm);
      if (await sendMessage(dm.id, roomToken(channel.id))) setSent((list) => [...list, userId]);
    } catch (e) {
      showError(e instanceof Error ? e.message : t('shell.menu.failed'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog
      sheet
      title={t('shell.menu.inviteToRoom')}
      subtitle={channel.name}
      onClose={onClose}
      footer={
        <Button onPress={onClose} className="rounded-full">
          {t('shell.menu.done')}
        </Button>
      }
    >
      <label className="mb-2 flex h-10 items-center gap-2 rounded-row bg-default px-3 text-muted focus-within:ring-2 focus-within:ring-focus">
        <SearchIcon size={16} />
        <input
          autoFocus
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t('shell.menu.findFriend')}
          aria-label={t('shell.menu.findFriend')}
          className="min-w-0 flex-1 bg-transparent text-[16px] text-foreground outline-none placeholder:text-muted"
        />
      </label>
      {candidates.length === 0 ? (
        q ? (
          <EmptyState compact art="search" title={t('shell.menu.noOne.title')} text={t('shell.menu.noOne.text')} plate="var(--overlay)" />
        ) : (
          <EmptyState compact art="group" title={t('shell.menu.allHere.title')} text={t('shell.menu.allHere.text')} plate="var(--overlay)" />
        )
      ) : (
        <ul className="md:max-h-[280px] md:overflow-y-auto">
          {candidates.map((u) => {
            const done = sent.includes(u.id);
            return (
              <li key={u.id} className="flex h-12 items-center gap-3 rounded-row px-2">
                <Avatar user={u} size={32} ringBg="var(--overlay)" />
                <span className="min-w-0 flex-1 truncate text-[16px]">{u.name}</span>
                <Button
                  size="sm"
                  variant={done ? 'tertiary' : 'secondary'}
                  isDisabled={done}
                  isPending={busy === u.id}
                  onPress={() => invite(u.id)}
                  className="h-8 rounded-full px-3 text-[13px]"
                >
                  {done ? t('shell.menu.invited') : t('shell.menu.invite')}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-3 border-t border-white/[0.07] pt-4">
        <span className="mb-2 block text-[13px] text-muted">{t('shell.menu.inviteLink')}</span>
        <div className="flex h-[46px] items-center gap-1 rounded-row border border-white/[0.07] bg-white/[0.03] pl-3.5 pr-1.5">
          <span className={`min-w-0 flex-1 truncate text-[14px] ${full ? 'text-faint' : ''}`}>{mine ? inviteLink(mine.code).replace(/^https?:\/\//, '') : ''}</span>
          <CopyButton text={link} />
        </div>
      </div>
    </Dialog>
  );
}

/** Into one of the categories, or out of them (the plain sections): one tap moves it, to the category's end. */
function MoveChannel({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const { t } = useT();
  const categories = useStore((s) => s.categories);
  const current = channel.categoryId ?? null;

  async function move(categoryId: string | null) {
    if (categoryId === current) return onClose();
    try {
      setChannels(await api.moveChannel(channel.id, categoryId));
      onClose();
    } catch (e) {
      showError(e instanceof Error ? e.message : t('shell.menu.failed'));
    }
  }

  const options: { id: string | null; name: string }[] = [{ id: null, name: t('shell.menu.noCategory') }, ...categories.map((c) => ({ id: c.id, name: c.name }))];
  return (
    <Dialog sheet title={t('shell.menu.move')} subtitle={channel.kind === 'text' ? `# ${channel.name}` : channel.name} onClose={onClose}>
      <div className="flex flex-col gap-0.5 pb-2">
        {options.map((o) => (
          <button
            key={o.id ?? 'none'}
            type="button"
            onClick={() => void move(o.id)}
            className={`flex h-11 items-center justify-between gap-3 rounded-full px-4 text-left text-[15px] transition-colors hover:bg-white/[0.06] ${o.id === current ? 'bg-default font-medium' : ''}`}
          >
            <span className="truncate">{o.name}</span>
            {o.id === current && <CheckIcon size={16} className="shrink-0" />}
          </button>
        ))}
      </div>
    </Dialog>
  );
}

function RenameChannel({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const { t } = useT();
  const [name, setName] = useState(channel.name);
  const [busy, setBusy] = useState(false);
  const isText = channel.kind === 'text';
  // What the server will make of it: text channels are lower-case-with-dashes.
  const squeezed = name.split(/\s+/).filter(Boolean).join(' ');
  const result = isText ? squeezed.toLowerCase().replace(/ /g, '-') : squeezed;

  async function save() {
    if (!result) return;
    if (result === channel.name) return onClose();
    setBusy(true);
    try {
      setChannels(await api.renameChannel(channel.id, name));
      onClose();
    } catch (e) {
      showError(e instanceof Error ? e.message : t('shell.menu.renameFailed'));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={isText ? t('shell.sidebar.nameChannel') : t('shell.sidebar.nameRoom')}
      onClose={onClose}
      footer={
        <>
          <Button variant="tertiary" onPress={onClose} className="rounded-full">
            {t('shell.menu.cancel')}
          </Button>
          <Button onPress={save} isPending={busy} isDisabled={!result} className="rounded-full">
            {t('shell.menu.save')}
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
        <TextField fullWidth value={name} onChange={setName} maxLength={32} autoFocus aria-label={isText ? t('shell.sidebar.nameChannel') : t('shell.sidebar.nameRoom')}>
          <Input className="h-11 bg-default text-[16px]" onFocus={(e) => e.currentTarget.select()} />
        </TextField>
        {isText && result && result !== name && <p className="px-1 pt-2 text-[13px] text-muted">{t('shell.menu.becomes', { name: result })}</p>}
      </form>
    </Dialog>
  );
}

function DeleteChannel({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const { t } = useT();
  const isText = channel.kind === 'text';
  return (
    <ConfirmDialog
      title={isText ? t('shell.menu.deleteChannelTitle', { name: channel.name }) : t('shell.menu.deleteRoomTitle', { name: channel.name })}
      text={isText ? t('shell.menu.deleteChannelText') : t('shell.menu.deleteRoomText')}
      confirmLabel={t('shell.menu.delete')}
      onConfirm={async () => setChannels(await api.deleteChannel(channel.id))}
      onClose={onClose}
    />
  );
}
