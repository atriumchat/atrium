import { api } from '../api';
import { t } from '../i18n';
import type { Dm, Friend, User } from '../types';
import { get, getSessionEpoch, set, showError } from './core';
import { getNavigationRevision, isHomePage, openDm } from './shell';

/** Everyone else: users, friends, DMs and groups, who's online. */
export type PeopleSlice = {
  users: Record<string, User>;
  friends: Friend[];
  dms: Dm[];
  blocked: string[];
  /** Bumped when someone signs up with your invite link, so an open invite window refreshes. */
  inviteVersion: number;
  online: string[];
  syncStatus: 'online' | 'offline' | 'syncing' | 'failed';
};

export function peopleSlice(): PeopleSlice {
  return {
    users: {},
    friends: [],
    dms: [],
    blocked: [],
    inviteVersion: 0,
    online: [],
    syncStatus: 'online',
  };
}

let messageUserRequest = 0;
let dmRefreshRequest = 0;
let dmRevision = 0;

/** Open (creating if needed) the DM with a user and switch to it if the request is still current. */
export async function messageUser(userId: string, stillWanted: () => boolean = () => true) {
  const epoch = getSessionEpoch();
  const request = ++messageUserRequest;
  const navigation = getNavigationRevision();
  const current = () => epoch === getSessionEpoch() && request === messageUserRequest && navigation === getNavigationRevision() && stillWanted();
  try {
    const dm = await api.openDm(userId);
    if (epoch !== getSessionEpoch()) return;
    addDm(dm);
    if (!current()) return;
    openDm(dm.id);
    return dm;
  } catch (e) {
    if (current()) showError(e instanceof Error ? e.message : t('common.openDmFailed'));
  }
}

export function addDm(dm: Dm) {
  dmRevision++;
  set((s) => ({ dms: [dm, ...s.dms.filter((d) => d.id !== dm.id)].sort((a, b) => b.lastMessageAt - a.lastMessageAt) }));
}

export async function refreshFriends(strict = false) {
  const epoch = getSessionEpoch();
  try {
    const friends = await api.friends();
    if (epoch === getSessionEpoch()) set({ friends });
  } catch (error) {
    if (strict) throw error;
    // Keep the old list; the next change event retries.
  }
}

export async function refreshDms(strict = false): Promise<void> {
  const epoch = getSessionEpoch();
  const request = ++dmRefreshRequest;
  const revision = dmRevision;
  try {
    const dms = await api.dms();
    if (epoch !== getSessionEpoch() || request !== dmRefreshRequest) return;
    if (revision !== dmRevision) return refreshDms(strict);
    const ids = new Set(dms.map((d) => d.id));
    set((s) => ({
      dms,
      // Left a group (or it was deleted): forget its call, and close it if it was open.
      calls: Object.fromEntries(Object.entries(s.calls).filter(([id]) => ids.has(id))),
      ...(!isHomePage(s.homeView) && !ids.has(s.homeView) ? { homeView: 'friends', mobileDetail: s.mode === 'home' ? false : s.mobileDetail } : {}),
    }));
  } catch (error) {
    if (strict) throw error;
    // Keep the old list; the next message retries.
  }
}

export function addUser(user: User) {
  set((s) => ({ users: { ...s.users, [user.id]: user } }));
}

/** How a DM or group is called in lists and headers: the person, the group name, or its members. */
export function dmTitle(dm: Dm, users: Record<string, User>, meId: string | undefined): string {
  if (dm.kind === 'dm') return users[dm.userId ?? '']?.name ?? '…';
  if (dm.name) return dm.name;
  const others = dm.members.filter((id) => id !== meId).map((id) => users[id]?.name ?? '…');
  return others.length ? others.join(', ') : t('common.emptyGroup');
}

export const isDmId = (id: string | null) => !!id && get().dms.some((d) => d.id === id);
