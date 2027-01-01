import { Track } from 'livekit-client';
import { useStore } from '../store';
import { watchMic } from './micLevel';
import type { VoicePrefs } from '../prefs';

/** The SDK mutes the capture. A processor may use a different track in the sender, so also
 * gate that track synchronously, before waiting for permission, SDK locks, or signalling. */
export function micWanted() {
  const { muted, deafened, voicePrefs, pttDown } = useStore.getState();
  return !muted && !deafened && (!voicePrefs.ptt || pttDown);
}

const HOLD_MS = 450;
const CLOSE_MARGIN_DB = 3;
const AUTO_ABOVE_DB = 12;

let stopWatching: (() => void) | null = null;
let open = false;
let lastLoud = 0;
let floor = -70;

const gateOn = (prefs: VoicePrefs) => prefs.autoSensitivity || prefs.sensitivity > -100;
export const micOutputWanted = () => micWanted() && (!gateOn(useStore.getState().voicePrefs) || open);

// Do not turn on a track disabled by another component or a previous call.
const held = new WeakSet<MediaStreamTrack>();
export function holdMicOutput(media: MediaStreamTrack) {
  held.add(media);
  if (media.enabled) media.enabled = false;
}

export function syncMicOutput() {
  const { room } = useStore.getState();
  const pub = room?.localParticipant.getTrackPublication?.(Track.Source.Microphone);
  const track = pub?.track;
  if (!track) return;
  const enabled = micOutputWanted() && !track.isMuted && !pub.isMuted;
  for (const media of [track.mediaStreamTrack, track.sender?.track]) {
    if (!media || media.readyState === 'ended') continue;
    if (!enabled) {
      holdMicOutput(media);
    } else if (held.delete(media)) {
      media.enabled = true;
    }
  }
}

function onLevel(db: number) {
  const { voicePrefs } = useStore.getState();
  // The noise floor follows a quiet moment down quickly and creeps up slowly.
  floor = db < floor ? floor * 0.8 + db * 0.2 : floor + 0.01;
  const threshold = voicePrefs.autoSensitivity ? Math.min(-25, Math.max(-75, floor + AUTO_ABOVE_DB)) : voicePrefs.sensitivity;
  const now = performance.now();
  if (db > threshold) {
    lastLoud = now;
    open = true;
  } else if (open && db < threshold - CLOSE_MARGIN_DB && now - lastLoud > HOLD_MS) {
    open = false;
  }
  // The SDK can replace a sender between samples, even while the gate stays closed.
  syncMicOutput();
}

useStore.subscribe((state, prev) => {
  if (state.room === prev.room && state.voiceStatus === prev.voiceStatus && state.voicePrefs === prev.voicePrefs &&
    state.muted === prev.muted && state.deafened === prev.deafened && state.pttDown === prev.pttDown) return;
  const wanted = state.voiceStatus === 'connected' && gateOn(state.voicePrefs) && micWanted();
  if (stopWatching && (!wanted || state.room !== prev.room)) {
    stopWatching();
    stopWatching = null;
    open = false;
    lastLoud = 0;
    floor = -70;
  }
  if (wanted && !stopWatching) stopWatching = watchMic(onLevel);
  syncMicOutput();
});
