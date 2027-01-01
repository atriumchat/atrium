import { useSyncExternalStore } from 'react';
import type { Room } from 'livekit-client';
import { dmTitle, useStore } from '../store';

type SwitchRequest = {
  destination: string;
  answer: (allow: boolean) => void;
};

// All entry points to joinVoice share one prompt, including an incoming call over a screen share.
let pending: SwitchRequest | null = null;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) pending?.answer(false);
  };
}
const snapshot = () => pending;
export const useRoomSwitch = () => useSyncExternalStore(subscribe, snapshot);

export function requestRoomSwitch(from: Room, toId: string): Promise<boolean> {
  const initial = useStore.getState();
  const me = initial.me?.id;
  const source = initial.voiceChannelId;
  if (!me || !source || initial.room !== from || !listeners.size || pending) return Promise.resolve(false);

  const dm = initial.dms.find((d) => d.id === toId);
  const channel = initial.channels.find((c) => c.kind === 'voice' && c.id === toId);
  const destination = dm ? dmTitle(dm, initial.users, me) : channel?.name;
  if (!destination) return Promise.resolve(false);

  const ringing = initial.calls[toId]?.ringing.includes(me) ? initial.calls[toId] : undefined;
  const valid = (s: typeof initial) =>
    s.me?.id === me && s.room === from && s.voiceChannelId === source && s.screenSharing &&
    (dm ? s.dms.some((d) => d.id === toId) : s.channels.some((c) => c.kind === 'voice' && c.id === toId)) &&
    // Never turn a missed or already answered call into a new outgoing call.
    (!ringing || (s.calls[toId]?.callId === ringing.callId && s.calls[toId]?.startedAt === ringing.startedAt &&
      !!s.calls[toId]?.ringing.includes(me) && !s.calls[toId]?.participants.some((p) => p.userId === me)));

  return new Promise((resolve) => {
    const answer = (allow: boolean) => {
      if (pending?.answer !== answer) return;
      unsubscribe();
      pending = null;
      resolve(allow && valid(useStore.getState()));
      listeners.forEach((notify) => notify());
    };
    const unsubscribe = useStore.subscribe((s) => { if (!valid(s)) answer(false); });
    pending = { destination, answer };
    listeners.forEach((notify) => notify());
  });
}
