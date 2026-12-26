import { onStoreReset } from '../store';

/**
 * Where a call's sound comes out: one context per call, with a longer buffer than LiveKit's own, which asks for the
 * shortest there is (about 5 ms). A game that takes every core leaves such a buffer empty, and that is heard as
 * crackling. 20 ms gives it four times the slack for about 15 ms of delay; more was too much for a conversation.
 */
const BUFFER_SECONDS = 0.02;

/** Chrome's counters of a buffer that ran dry; other browsers have none. Not in TypeScript's DOM types yet. */
type PlaybackStats = { underrunDuration: number };

let context: AudioContext | null = null;
let reported = 0;

/** Opens the output for a call that is starting; undefined where the browser can't, and LiveKit makes its own. */
export function openCallOutput(): AudioContext | undefined {
  closeCallOutput();
  try {
    context = new AudioContext({ latencyHint: BUFFER_SECONDS });
  } catch {
    return undefined;
  }
  return context;
}

/** LiveKit leaves a context that isn't its own alone, so whoever opened it closes it. */
export function closeCallOutput() {
  if (context && context.state !== 'closed') void context.close().catch(() => undefined);
  context = null;
  reported = 0;
}

/** How long the sound was broken since the last question, ms: the computer didn't fill the buffer in time. */
export function outputGlitchMs(): number | undefined {
  const stats = (context as (AudioContext & { playbackStats?: PlaybackStats }) | null)?.playbackStats;
  if (typeof stats?.underrunDuration !== 'number') return undefined;
  const total = stats.underrunDuration * 1000;
  const since = Math.max(0, total - reported);
  reported = total;
  return Math.round(since);
}

// Signing out drops the call without going through leaveVoice().
onStoreReset(closeCallOutput);
