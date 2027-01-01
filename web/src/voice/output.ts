import { useSyncExternalStore } from 'react';
import { RoomEvent, type Room } from 'livekit-client';
import { onStoreReset, useStore } from '../store';
import { watchCallBackground } from './background';

// Keep the normal call responsive. Only ask for extra headroom on a subsequent join after
// repeated measured underruns. Browsers may round or ignore the requested buffer duration.
const BUFFER_SECONDS = 0.02;
const RECOVERY_BUFFER_SECONDS = 0.04;
const SAMPLE_MS = 2000;
const RECOVER_COOLDOWN = 10_000;
type PlaybackIssue = 'interrupted' | 'underrun' | null;
type PlaybackStats = { underrunDuration: number };

let context: AudioContext | null = null;
let reported = 0;
let stopMonitor: (() => void) | undefined;
let preferBufferUntil = 0;
let issue: PlaybackIssue = null;
let clockStopped = false;
let cycling: AudioContext | null = null;
const observers = new Set<() => void>();

export const getCallOutputContext = () => context;
function publish(next: PlaybackIssue) {
  if (next === issue) return;
  issue = next;
  observers.forEach(listener => listener());
}
function subscribe(listener: () => void) {
  observers.add(listener);
  return () => { observers.delete(listener); };
}
const snapshot = () => issue;
export const usePlaybackIssue = () => useSyncExternalStore(subscribe, snapshot);

export function openCallOutput(): AudioContext | undefined {
  closeCallOutput();
  const latencyHint = performance.now() < preferBufferUntil ? RECOVERY_BUFFER_SECONDS : BUFFER_SECONDS;
  try {
    context = new AudioContext({ latencyHint });
  } catch {
    return undefined;
  }
  return context;
}

export function closeCallOutput() {
  stopMonitor?.();
  stopMonitor = undefined;
  publish(null);
  if (context && context.state !== 'closed') void context.close().catch(() => undefined);
  context = null;
  clockStopped = false;
  cycling = null;
  reported = 0;
}

function underruns(ctx: AudioContext | null) {
  const stats = (ctx as (AudioContext & { playbackStats?: PlaybackStats }) | null)?.playbackStats;
  if (typeof stats?.underrunDuration !== 'number') return undefined;
  return stats.underrunDuration * 1000;
}

/** Delta for the quality report. The UI samples the same counter with a separate baseline. */
export function outputGlitchMs(): number | undefined {
  const total = underruns(context);
  if (total === undefined) return;
  const since = Math.max(0, total - reported);
  reported = total;
  return Math.round(since);
}

// No track restart, rejoin, device change or microphone access. A click also unlocks autoplay.
export function resumeCallOutput(room: Room) {
  if (useStore.getState().room !== room || useStore.getState().deafened) return;
  const ctx = context;
  if (ctx && cycling === ctx) return;
  if (ctx?.state === 'running' && clockStopped) {
    // resume() is a no-op on an ostensibly running context. Only cycle playback after
    // two consecutive samples with no clock movement, never based on voice amplitude.
    cycling = ctx;
    void ctx.suspend().then(() => {
      if (context === ctx && useStore.getState().room === room && !useStore.getState().deafened) {
        return ctx.resume();
      }
    }).catch(() => {}).finally(() => {
      if (cycling === ctx) cycling = null;
    });
  } else if (ctx && ctx.state !== 'running' && ctx.state !== 'closed') {
    void ctx.resume().catch(() => {});
  }
  void room.startAudio().catch(() => {});
}

/** Observe local playback independently of network loss. Never infer a failure from quiet speech. */
export function monitorCallOutput(room: Room) {
  stopMonitor?.();
  const ctx = context;
  if (!ctx) return;
  let lastTry = -Infinity;
  let lastTime = ctx.currentTime;
  let lastUnderruns = underruns(ctx);
  let consecutive = 0;
  let stalled = 0;
  let showUntil = 0;
  let attempts = 0;
  const inspect = (sample = false) => {
    const state = useStore.getState();
    if (context !== ctx || state.room !== room) return;
    const now = performance.now();
    if (sample) {
      stalled = ctx.state === 'running' && ctx.currentTime === lastTime ? stalled + 1 : 0;
      lastTime = ctx.currentTime;
    }
    if (state.deafened || state.voiceRecovery || !room.remoteParticipants.size) {
      lastUnderruns = underruns(ctx);
      consecutive = attempts = stalled = showUntil = 0;
      clockStopped = false;
      publish(null);
      return;
    }
    clockStopped = stalled >= 2;
    if (ctx.state !== 'running' || clockStopped || !room.canPlaybackAudio) {
      publish('interrupted');
      if (attempts < 2 && now - lastTry >= RECOVER_COOLDOWN && ctx.state !== 'closed') {
        attempts++;
        lastTry = now;
        resumeCallOutput(room);
      }
      return;
    }
    attempts = 0;
    if (sample) {
      const total = underruns(ctx);
      const missed = total === undefined || lastUnderruns === undefined ? 0 : total - lastUnderruns;
      lastUnderruns = total;
      consecutive = missed >= 40 ? consecutive + 1 : 0;
      if (consecutive >= 2) {
        preferBufferUntil = now + 10 * 60_000;
        showUntil = now + 15_000;
      }
    }
    publish(now < showUntil ? 'underrun' : null);
  };
  const changed = () => inspect();
  const unwatch = watchCallBackground(changed);
  const timer = setInterval(() => inspect(true), SAMPLE_MS);
  ctx.addEventListener('statechange', changed);
  room.on(RoomEvent.AudioPlaybackStatusChanged, changed);
  stopMonitor = () => {
    clearInterval(timer);
    ctx.removeEventListener('statechange', changed);
    room.off(RoomEvent.AudioPlaybackStatusChanged, changed);
    unwatch();
  };
}
onStoreReset(closeCallOutput);
