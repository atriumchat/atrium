import { useSyncExternalStore } from 'react';
import { RoomEvent, Track, type Room, type RemoteParticipant } from 'livekit-client';
import { getCallOutputContext } from './output';
import { refreshMicLevel } from './micLevel';
import { onStoreReset, showError, useStore } from '../store';
import { t, type Key } from '../i18n';

/** How loud each person plays, and which microphone and speakers calls use. */

const get = useStore.getState;

// Per-person volume (0..2), kept for the session so it survives reconnects and channel switches.
const userVolumes = new Map<string, number>();
const audibleVolumes = new Map<string, number>();

// How loud the whole call plays (0..2), on top of each person's own volume; kept on this device.
const OUTPUT_KEY = 'atrium_output_volume';
let output = (() => {
  try {
    const saved = Number(localStorage.getItem(OUTPUT_KEY));
    return localStorage.getItem(OUTPUT_KEY) !== null && Number.isFinite(saved) ? Math.min(2, Math.max(0, saved)) : 1;
  } catch {
    return 1;
  }
})();

export const getOutputVolume = () => output;

export function setOutputVolume(volume: number) {
  output = volume;
  try {
    localStorage.setItem(OUTPUT_KEY, String(volume));
  } catch {
    // Not remembered; still applied to this call.
  }
  get().room?.remoteParticipants.forEach(applyVolume);
}

export function applyVolume(participant: RemoteParticipant) {
  const volume = (userVolumes.get(participant.identity) ?? 1) * output;
  participant.setVolume(volume);
  participant.setVolume(volume, Track.Source.ScreenShareAudio);
}

export function getUserVolume(userId: string) {
  return userVolumes.get(userId) ?? 1;
}

// The volume slider and the profile menu can both mute a person locally. A tile only
// needs the zero/nonzero transition, never a render on every step of a volume drag.
const muteListeners = new Set<() => void>();
onStoreReset(() => {
  userVolumes.clear();
  audibleVolumes.clear();
  muteListeners.forEach((notify) => notify());
});
function subscribeMute(notify: () => void) {
  muteListeners.add(notify);
  return () => { muteListeners.delete(notify); };
}

export function useUserMuted(userId: string) {
  return useSyncExternalStore(subscribeMute, () => getUserVolume(userId) === 0);
}

/** In our active call the controls know our own state before the server echoes it back.
 * A preview or another session of the same account must keep its reported state. */
export function useParticipantAudio(userId: string, entry: { muted?: boolean; deafened?: boolean } | undefined, live: boolean) {
  const self = useStore((s) => live && s.me?.id === userId
    ? s.deafened ? 'deafened' : s.muted ? 'muted' : 'on'
    : null);
  const silenced = useUserMuted(userId);
  return {
    muted: self ? self === 'muted' : entry?.muted,
    deafened: self ? self === 'deafened' : entry?.deafened,
    mutedHere: live && !self && silenced,
  };
}

export function setUserVolume(userId: string, volume: number) {
  const wasMuted = getUserVolume(userId) === 0;
  userVolumes.set(userId, volume);
  if (wasMuted !== (volume === 0)) muteListeners.forEach((notify) => notify());
  if (volume > 0) audibleVolumes.set(userId, volume);
  const participant = get().room?.remoteParticipants.get(userId);
  if (participant) applyVolume(participant);
}

export function toggleUserMute(userId: string) {
  const volume = getUserVolume(userId) === 0 ? audibleVolumes.get(userId) ?? 1 : 0;
  setUserVolume(userId, volume);
  return volume;
}

// Devices used by calls, remembered across sessions.
export type AudioDeviceKind = 'audioinput' | 'audiooutput';
export type DeviceKind = AudioDeviceKind | 'videoinput';
const DEVICE_KEYS: Record<DeviceKind, string> = { audioinput: 'hangout_mic', audiooutput: 'hangout_speaker', videoinput: 'hangout_camera' };

const sessionDevices = new Map<DeviceKind, string | undefined>();

export function getPreferredDevice(kind: DeviceKind): string | undefined {
  if (sessionDevices.has(kind)) return sessionDevices.get(kind);
  try {
    const id = localStorage.getItem(DEVICE_KEYS[kind]);
    return id && id !== 'default' ? id : undefined;
  } catch {
    return undefined;
  }
}

/** Resolve only verified, explicit output ids before joining. An opaque list cannot prove
 * a device was removed. Keep the saved choice intact in either case. */
export async function resolveDeviceForCall(kind: AudioDeviceKind) {
  const preferred = getPreferredDevice(kind);
  if (!preferred) return;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const devices = await Promise.race([
      navigator.mediaDevices.enumerateDevices(),
      new Promise<MediaDeviceInfo[]>((resolve) => { timeout = setTimeout(() => resolve([]), 1200); }),
    ]);
    if (devices.some((d) => d.kind === kind && d.deviceId === preferred)) return preferred;
  } catch {
    // Don't pass an unverified sink to the SDK. It doesn't await Web Audio sink changes.
  } finally {
    clearTimeout(timeout);
  }
}

type Inventory = {
  devices?: MediaDeviceInfo[];
  failure?: 'denied' | 'failed';
  mic?: PermissionState;
  camera?: PermissionState;
};
const idle: Inventory = {};
let inventory = idle;
let sequence = 0;
const observers = new Set<() => void>();
let stopObserving: (() => void) | undefined;

function publish(next: Inventory) {
  inventory = next;
  for (const notify of observers) notify();
}

async function permission(name: 'microphone' | 'camera') {
  try {
    return (await navigator.permissions?.query({ name: name as PermissionName }))?.state;
  } catch {
    // Older engines don't support querying these permissions without prompting.
    return undefined;
  }
}

// A single, passive list for every open picker and the in-call warning. Never use getUserMedia
// to discover devices. A permission prompt belongs to the explicit mic test or camera preview.
export async function refreshDevices() {
  if (!observers.size) return;
  const ticket = ++sequence;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const [mic, camera] = await Promise.all(['audioinput', 'videoinput'].map((kind) =>
      devices.some((d) => d.kind === kind && d.label && d.deviceId) ? undefined
        : permission(kind === 'audioinput' ? 'microphone' : 'camera')));
    if (ticket !== sequence) return;
    for (const kind of ['audioinput', 'audiooutput', 'videoinput'] as const) {
      const current = getPreferredDevice(kind);
      const selected = current && devices.find((d) => d.kind === kind && d.deviceId === current);
      if (current && selected && selected.label) known.set(kind, { id: current, name: selected.label });
    }
    publish({ devices, mic, camera });
  } catch (error) {
    const denied = error instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(error.name);
    if (ticket === sequence) publish({ failure: denied ? 'denied' : 'failed' });
  }
}

function listen(notify: () => void) {
  observers.add(notify);
  if (observers.size === 1) {
    const media = navigator.mediaDevices;
    let timer: number | undefined;
    const schedule = () => {
      clearTimeout(timer);
      timer = window.setTimeout(refreshDevices, 120);
    };
    const visible = () => { if (!document.hidden) schedule(); };
    const changed = () => publish({ ...inventory });
    const attach = (room: Room | null) => {
      const context = getCallOutputContext();
      room?.on?.(RoomEvent.ActiveDeviceChanged, changed);
      room?.on?.(RoomEvent.LocalTrackPublished, schedule);
      room?.on?.(RoomEvent.LocalTrackUnpublished, changed);
      context?.addEventListener?.('sinkchange', changed);
      return () => {
        room?.off?.(RoomEvent.ActiveDeviceChanged, changed);
        room?.off?.(RoomEvent.LocalTrackPublished, schedule);
        room?.off?.(RoomEvent.LocalTrackUnpublished, changed);
        context?.removeEventListener?.('sinkchange', changed);
      };
    };
    let detach = attach(get().room);
    const unsubscribe = useStore.subscribe((state, last) => {
      if (state.room !== last.room) {
        detach();
        detach = attach(state.room);
        schedule();
      }
    });
    media?.addEventListener?.('devicechange', schedule);
    document.addEventListener('visibilitychange', visible);
    stopObserving = () => {
      unsubscribe();
      detach();
      media?.removeEventListener?.('devicechange', schedule);
      document.removeEventListener('visibilitychange', visible);
      clearTimeout(timer);
      sequence++;
      inventory = idle;
    };
    void refreshDevices();
  }
  return () => {
    observers.delete(notify);
    if (!observers.size) {
      stopObserving?.();
      stopObserving = undefined;
    }
  };
}

const ignore = () => () => {};
const snapshot = () => inventory;
const inactive = () => idle;

export function useDeviceInventory(open = true) {
  return useSyncExternalStore(open ? listen : ignore, open ? snapshot : inactive);
}

function source(room: Room, kind: DeviceKind) {
  const track = room.localParticipant.getTrackPublication?.(kind === 'videoinput' ? Track.Source.Camera : Track.Source.Microphone)?.track;
  return track?.mediaStreamTrack?.readyState === 'live' ? track : undefined;
}

// LiveKit's activeDeviceMap also contains preferences for *future* tracks. Only show an actual
// route when we can read it from the capture source or the call's Web Audio destination.
function activeId(kind: DeviceKind) {
  const { room } = get();
  if (!room) return;
  if (kind === 'audiooutput') {
    const sink = (getCallOutputContext() as (AudioContext & { sinkId?: unknown }) | null)?.sinkId;
    if (typeof sink === 'string') return sink || 'default';
    return;
  }
  const track = source(room, kind);
  if (!track || track.isMuted) return;
  return track.getSourceTrackSettings?.().deviceId ?? track.mediaStreamTrack.getSettings?.().deviceId;
}

export type DeviceChoice = {
  current: string;
  label: string;
  options: { id: string; name: string }[];
  active?: string;
  issue?: Key;
  missing: boolean;
  canReset: boolean;
  pending: boolean;
};
const switching = new WeakMap<Room, Set<DeviceKind>>();
// Remember only the most recent choice for each kind in memory. Never log names or send them.
const known = new Map<DeviceKind, { id: string; name: string }>();

export function deviceChoice(list: Inventory, kind: DeviceKind, supported = true): DeviceChoice {
  const current = supported ? getPreferredDevice(kind) ?? 'default' : 'default';
  const all = list.devices?.filter((d) => d.kind === kind) ?? [];
  const usable = all.filter((d) => d.deviceId && d.deviceId !== 'default');
  const system = all.find((d) => d.deviceId === 'default');
  const sameGroup = system?.groupId && usable.find((d) => d.groupId === system.groupId);
  const name = (sameGroup && sameGroup.label) || system?.label;
  const options = [
    { id: 'default', name: name ? t('voice.devices.systemNamed', { name }) : t('voice.devices.system') },
    ...usable.map((d, index) => ({ id: d.deviceId, name: d.label || t('voice.devices.number', { number: index + 1 }) })),
  ];
  const selected = options.find((d) => d.id === current);
  const grant = kind === 'audioinput' ? list.mic : kind === 'videoinput' ? list.camera : undefined;
  let issue: Key | undefined;
  if (!supported) issue = 'voice.devices.systemOutput';
  else if (list.failure === 'denied' || grant === 'denied') issue = 'voice.devices.denied';
  else if (list.failure) issue = 'voice.devices.failed';
  else if (!list.devices) issue = 'settings.device.loading';
  else if (grant === 'prompt' || (kind === 'audiooutput' && !all.length && list.mic === 'prompt')
    || (all.length && !all.some((d) => d.deviceId && d.label))) {
    issue = kind === 'videoinput' ? 'voice.camera.deviceHint' : 'voice.devices.private';
  } else if (!all.length) issue = 'settings.device.empty';
  else if (!selected) issue = 'voice.devices.unavailable';

  const actual = supported ? activeId(kind) : undefined;
  const equivalent = sameGroup && (
    (actual === 'default' && sameGroup.deviceId === current) || (current === 'default' && sameGroup.deviceId === actual)
  );
  const active = actual && actual !== current && !equivalent ? options.find((d) => d.id === actual)?.name : undefined;
  const room = get().room;
  const previous = known.get(kind);
  const label = selected?.name ?? (previous?.id === current ? previous.name : t('voice.devices.saved'));
  return {
    current, label, options, active, issue,
    missing: !selected && (issue === 'voice.devices.unavailable' || issue === 'settings.device.empty'),
    canReset: !selected && !!list.devices,
    pending: !!room && !!switching.get(room)?.has(kind),
  };
}

export async function setPreferredDevice(kind: DeviceKind, deviceId: string) {
  const system = deviceId === 'default';
  const { room } = get();
  if (!deviceId || (room && switching.get(room)?.has(kind))) return false;
  if (room) {
    const pending = switching.get(room) ?? new Set<DeviceKind>();
    switching.set(room, pending.add(kind));
  }
  publish({ ...inventory });
  try {
    if (room) {
      const before = kind === 'audiooutput' ? undefined : source(room, kind);
      const oldId = before?.id;
      const target = system && kind === 'audiooutput' ? '' : deviceId;
      // The SDK updates its preference before the audio context resolves. Await a real
      // sink change first, and roll it back if updating the participant elements fails.
      const context = kind === 'audiooutput' ? getCallOutputContext() as
        (AudioContext & { sinkId?: unknown; setSinkId?: (id: string) => Promise<void> }) | null : null;
      const previous = context?.sinkId;
      if (context?.setSinkId && previous !== target) await context.setSinkId(target);
      if (get().room !== room) return false;
      let switched = false;
      try {
        switched = await room.switchActiveDevice(kind, target, !system);
      } finally {
        if (!switched && context?.setSinkId && typeof previous === 'string' && get().room === room) {
          await context.setSinkId(previous);
        }
      }
      // Browsers without a "default" alias may report the physical id after a successful restart.
      const replaced = system && oldId && before?.id !== oldId && before?.mediaStreamTrack.readyState === 'live';
      if (get().room !== room) return false;
      if (!switched && !replaced) {
        showError(t('voice.err.device'));
        return false;
      }
    }
    const label = inventory.devices?.find((d) => d.kind === kind && d.deviceId === deviceId)?.label;
    if (label && !system) known.set(kind, { id: deviceId, name: label });
    else known.delete(kind);
    try {
      if (system) localStorage.removeItem(DEVICE_KEYS[kind]);
      else localStorage.setItem(DEVICE_KEYS[kind], deviceId);
      sessionDevices.delete(kind);
    } catch {
      // The selected call device may be active even if browser storage is disabled.
      sessionDevices.set(kind, system ? undefined : deviceId);
      showError(t('voice.devices.saveFailed'));
    }
    if (kind === 'audioinput') refreshMicLevel();
    return true;
  } catch {
    if (get().room === room) showError(t('voice.err.device'));
    return false;
  } finally {
    if (room) switching.get(room)?.delete(kind);
    publish({ ...inventory });
  }
}
