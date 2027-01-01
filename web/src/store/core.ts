import { create } from 'zustand';
import { toast } from '@heroui/react';
import { shellSlice, watchChannelMutes, type ShellSlice } from './shell';
import { accountSlice, type AccountSlice } from './account';
import { peopleSlice, type PeopleSlice } from './people';
import { chatSlice, trimLeftConversation, type ChatSlice } from './chat';
import { voiceSlice, type VoiceSlice } from './voice';

/*
 * One store, one slice per domain. The slices import `set`/`get` from here while this file takes their starting
 * state, so the imports go both ways: a slice file must not touch the store while it loads, only inside functions.
 */
export type State = ShellSlice & AccountSlice & PeopleSlice & ChatSlice & VoiceSlice;

export const useStore = create<State>(() => ({
  ...shellSlice(),
  ...accountSlice(),
  ...peopleSlice(),
  ...chatSlice(),
  ...voiceSlice(),
}));

let sessionEpoch = 0;
export const getSessionEpoch = () => sessionEpoch;

/** Things outside the store that must let go when the store is reset (a sign-out): the call, the noise context. */
const resetHandlers = new Set<() => void>();
export function onStoreReset(handler: () => void) {
  resetHandlers.add(handler);
  return () => resetHandlers.delete(handler);
}

export function resetStore() {
  sessionEpoch++;
  const room = useStore.getState().room;
  room?.localParticipant.trackPublications.forEach((publication) => publication.track?.stop());
  void room?.disconnect().catch(() => {});
  const { isMobile, siteUpdate, desktopUpdate, voicePrefs } = useStore.getState();
  useStore.setState({ ...shellSlice(), ...accountSlice(), ...peopleSlice(), ...chatSlice(), ...voiceSlice(), isMobile, siteUpdate, desktopUpdate, voicePrefs });
  resetHandlers.forEach((handler) => handler());
}

export function set(partial: Partial<State> | ((state: State) => Partial<State>)) {
  useStore.setState(partial);
}

export function get(): State {
  return useStore.getState();
}

export function showError(message: string) {
  toast.danger(message);
}

useStore.subscribe(trimLeftConversation);
useStore.subscribe(watchChannelMutes);

// Local development only: lets the browser console poke the state (e.g. fake who is talking).
if (import.meta.env.DEV) (window as unknown as { __atrium: typeof useStore }).__atrium = useStore;
