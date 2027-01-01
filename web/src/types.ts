export type User = {
  id: string;
  name: string;
  color: string;
  bio: string;
  avatarUrl: string | null;
  /** Who sent the invite this person signed up with. */
  invitedBy: string | null;
  createdAt: number;
  /** "dnd" shows a red "do not disturb" mark; invisible people look offline and appear as "online" here. */
  status?: 'online' | 'dnd';
  statusText?: string;
  /** Holds the server's admin flag. */
  admin?: true;
  /** The admin took them off the server until they let them back; their messages stay. */
  removed?: true;
  /** Their role ids, highest first (servers from before roles send none). */
  roles?: string[];
};

/** What a role may do; the admin may do all of it. */
export type Permission = 'manageChannels' | 'manageRoles' | 'removeMembers' | 'manageMessages' | 'seeAllChannels';

/** A server role: a higher `position` is a higher role. `color` colours the nick of whoever has it as their top coloured role. */
export type Role = { id: string; name: string; color: string | null; position: number; permissions: Permission[] };

/** Who sees a private channel besides the admins and roles that see every channel. */
export type ChannelAccess = { private: boolean; roleIds: string[]; userIds: string[] };

export type MyStatus = 'online' | 'dnd' | 'invisible';

/**
 * What signing in returns. Sign-up, recovery with a key and a reset link also hand out a recovery key, shown once on
 * the screen before the app (the old one is spent or replaced), with the server's name for the file it can be saved to.
 */
export type Session = { token: string; user: User; recoveryKey?: string; serverName?: string };

/** Your personal invite link: its code, who signed up with it, and how many may (null = no limit). */
export type MyInvite = {
  code: string;
  invited: string[];
  limit: number | null;
};

/** A channel in the trash: when it was deleted (ms) and how many messages it still holds. */
export type DeletedChannel = Channel & { deletedAt: number; messages: number };
/** A server channel; `categoryId` is the category it's in (none: the plain text/voice sections; older servers send none). */
export type Channel = { id: string; name: string; kind: 'text' | 'voice'; position: number; categoryId?: string | null; private?: boolean };

/** A group of channels in the list, as Discord's categories. */
export type Category = { id: string; name: string; position: number };

/** A Discord server template as the server read it: what moving it over would make (keys for leaving things out). */
export type DiscordChannel = { key: string; name: string; kind: 'text' | 'voice' };
/** What an early-access server sends once a week, counted on the server over the last 7 days. */
export type EarlyAccessNumbers = {
  server: string;
  version: string;
  days_since_install: number;
  members: number;
  voice3_people: number;
  active2d: number;
  voice3_days: number;
};
export type EarlyAccess = { enabled: boolean; numbers: EarlyAccessNumbers; lastSent: { at: number; numbers: EarlyAccessNumbers } | null };

export type DiscordPreview = { name: string; categories: { key: string; name: string; channels: DiscordChannel[] }[]; loose: DiscordChannel[]; roles: number };

/**
 * Something attached to a message: a picture (width/height are its stored size, to reserve space before it
 * loads) or, with kind "file", any other file offered as a download. Pictures may carry `previewUrl`, a small
 * WebP (≤960px) for the chat itself; older messages don't have one.
 */
export type Attachment = { url: string; previewUrl?: string; width: number; height: number; kind?: 'file' | 'giphy' | 'klipy' | 'sticker'; gifId?: string; name?: string; description?: string; animated?: boolean; size?: number };
export type Sticker = { id: string; name: string; emoji: string; description: string; width: number; height: number; active: boolean };
export type CustomEmoji = Record<string, boolean>;

export type Reaction = { emoji: string; users: string[] };

/** What a reply points at: a short copy of the original, or just its id once it's been deleted. */
export type ReplyRef = { id: string; userId: string; content: string; attachments: number; deleted?: false } | { id: string; deleted: true };

/** A fresh upload, not yet sent; `id` goes into the message's attachments. */
export type Upload = Attachment & { id: string };

export type Message = {
  pinned?: boolean;
  id: string;
  /** Text channel id, or DM id when `dm` is true. */
  channelId: string;
  userId: string;
  content: string;
  attachments: Attachment[];
  createdAt: number;
  dm?: boolean;
  editedAt?: number | null;
  reactions?: Reaction[];
  /** People mentioned as <@id> in the text, and whether it says <@all>. */
  mentions?: string[];
  mentionsAll?: boolean;
  replyTo?: ReplyRef | null;
};

export type VoiceEntry = {
  /** Voice room id, or DM/group id for a call. */
  channelId: string;
  userId: string;
  muted: boolean;
  deafened: boolean;
  video: boolean;
  screen: boolean;
  kind: 'channel' | 'dm';
};

export type Friend = { userId: string; status: 'friend' | 'incoming' | 'outgoing' };

/** A private conversation: two people ("dm") or a group of up to 10. */
export type Dm = {
  id: string;
  kind: 'dm' | 'group';
  /** Group name; empty means "list the members". */
  name: string;
  ownerId: string | null;
  members: string[];
  /** The other person, for kind "dm". */
  userId?: string;
  lastMessageAt: number;
  preview: { userId: string; text: string; images: number } | null;
};

/** A call going on in a DM or group. */
export type CallState = {
  callId?: string | null;
  dmId: string;
  participants: VoiceEntry[];
  /** People being rung right now. */
  ringing: string[];
  startedAt: number | null;
};

export type ChannelMutes = {
  mutedChannels: string[];
  /** A server without timed mutes only sends the list. */
  mutedUntil?: Record<string, number>;
  muteTime?: number;
};

export type Bootstrap = ChannelMutes & {
  messageReceipts?: boolean;
  me: User;
  users: User[];
  channels: Channel[];
  /** Since categories came in; older servers send none. */
  categories?: Category[];
  livekitUrl: string;
  serverName: string;
  /** The server's own icon (/api/server/icon?v=…), or null for Atrium's mark. */
  serverIcon?: string | null;
  giphyKey?: string;
  klipyKey?: string;
  stickers?: Sticker[];
  customEmoji?: CustomEmoji;
  canManageChannels: boolean;
  /** Since roles: every role, highest first, and what you may do. */
  roles?: Role[];
  permissions?: Permission[];
  /** Unread messages and unread mentions of you, per channel and DM, from the server's read marks. */
  firstUnread?: Record<string, string>;
  manualUnread?: Record<string, string>;
  unread: Record<string, number>;
  mentions: Record<string, number>;
  /** People you blocked. */
  blocked: string[];
  /** Only you see these: your real status (including invisible) and whether you've made a recovery key. */
  myStatus: MyStatus;
  myStatusText: string;
  /** When a timed status runs out (ms), or null. */
  myStatusUntil?: number | null;
  hasRecoveryKey: boolean;
  /** This account holds the admin flag (canManageChannels is also true while the server has no admin at all). */
  isAdmin: boolean;
  /** A public demo's guest: in without a password, so nothing here asks for one. */
  isGuest?: boolean;
  /** Every call goes only through the relay on 443 (RELAY_ONLY on the server). */
  relayOnly?: boolean;
};

/** A message in the inbox: it mentions you or answers you; unread if it's past your read mark there. */
export type InboxItem = Message & { unread: boolean };

/** A soundboard clip someone uploaded; `url` loads with the media cookie and is cached by the browser. */
export type Sound = {
  id: string;
  userId: string;
  name: string;
  emoji: string;
  volume: number;
  url: string;
  createdAt: number;
  /** How long the clip is in ms (0 when the server doesn't know); clips over 10 s stream instead of decoding. */
  durationMs: number;
  /** The server cut the uploaded file down to its first minute. */
  trimmed?: boolean;
};

/** What may be changed on a sound after it's uploaded. */
export type SoundPatch = Partial<Pick<Sound, 'name' | 'emoji' | 'volume'>>;
