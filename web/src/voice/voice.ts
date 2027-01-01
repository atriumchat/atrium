import { ConnectionState, createLocalVideoTrack, type AudioCaptureOptions, DisconnectReason, LocalVideoTrack, Room, RoomEvent, ScreenSharePresets, Track, VideoPresets } from 'livekit-client';
import { api, ApiError } from '../api';
import { announceVoice, getSocket, movedText } from '../socket';
import { getSessionEpoch, isDmId, onStoreReset, openDm, selectChannel, selfEntry, showError, useStore } from '../store';
import { attempt } from './ConnectionCheck';
import { playSound } from './sounds';
import { pauseVideoOffscreen } from './offscreen';
import { closeCallOutput, openCallOutput, monitorCallOutput } from './output';
import { applyNoise, callCaptureOptions, closeNoise, micTrack, noiseModeChanged, primeNoise } from './noise';
import { applyVolume, getPreferredDevice, resolveDeviceForCall } from './devices';
import { requestRoomSwitch } from './roomSwitch';
import { savePrefs, type VoicePrefs } from '../prefs';
import { desktop } from '../desktop';
import { reportJoinFailure, startQualityReports, type QualityReporter } from './report';
// Push-to-talk listens from the moment the call code loads; it calls back into applyMic() below.
import './ptt';
// The sensitivity gate watches the call from the moment the call code loads too.
import { holdMicOutput, micWanted, syncMicOutput } from './gate';
import { t } from '../i18n';

/** The call itself: connecting to LiveKit, the mic, camera and screen, leaving. */

const set = useStore.setState;
const get = useStore.getState;

const cameraOperations = new WeakMap<Room, object>();
const cancelledCameras = new WeakSet<MediaStreamTrack>();
const cameraPublications = new WeakMap<Room, Promise<void>>();

async function changeCameraPublication(room: Room, change: () => Promise<void>) {
  const previous = cameraPublications.get(room);
  const update = previous ? previous.catch(() => {}).then(change) : change();
  cameraPublications.set(room, update);
  try {
    await update;
  } finally {
    if (cameraPublications.get(room) === update) cameraPublications.delete(room);
  }
}

function publishedCamera(room: Room) {
  const track = room.localParticipant.getTrackPublication(Track.Source.Camera)?.track;
  return room.localParticipant.isCameraEnabled && !!track && track.mediaStreamTrack.readyState === 'live' && !cancelledCameras.has(track.mediaStreamTrack);
}

function emitVoiceUpdate() {
  const { room, voiceStatus, muted, deafened, screenSharing } = get();
  if (!room || voiceStatus !== 'connected') return;
  const socket = getSocket();
  if (socket?.connected) socket.emit('voice:update', { muted, deafened, screen: screenSharing, video: publishedCamera(room) });
}

function syncLocalMedia(room: Room) {
  const before = get();
  if (before.room !== room) return;
  const screenSharing = room.localParticipant.isScreenShareEnabled;
  const cameraOn = cameraOperations.has(room) ? before.cameraOn : publishedCamera(room);
  // Covers our buttons and the browser's own "Stop sharing" bar alike.
  if ((screenSharing && !before.screenSharing) || (cameraOn && !before.cameraOn)) playSound('mediaOn');
  else if ((!screenSharing && before.screenSharing) || (!cameraOn && before.cameraOn)) playSound('mediaOff');
  set({ screenSharing, cameraOn });
  emitVoiceUpdate();
}

// If an SDK control call stalls, don't leave the UI permanently out of sync with the sender.
async function withDeadline<T>(operation: Promise<T>, ms = 3000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(t('voice.check.timeout'))), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function stopSending(room: Room, source: Track.Source) {
  const track = room.localParticipant.getTrackPublication(source)?.track;
  if (!track) return;
  const sender = track.sender?.track;
  if (sender) sender.enabled = false;
  const capture = track.mediaStreamTrack;
  capture.enabled = false;
  try {
    track.stop();
  } finally {
    capture.stop();
    sender?.stop();
  }
}

// A failed off command must never leave an ambiguous active publication behind.
function safetyDisconnect(room: Room) {
  if (get().room !== room) return;
  set({ muted: true });
  void leaveVoice({ silent: true });
  showError(t('voice.err.safetyDisconnect'));
}

const micUpdates = new WeakMap<Room, Promise<void>>();

export async function applyMic() {
  const { room } = get();
  if (!room) return;
  syncMicOutput();
  const pending = micUpdates.get(room);
  if (pending) return pending;
  const update = updateMic(room);
  micUpdates.set(room, update);
  await update;
  if (get().room !== room) return;
  if (micTrack()) await applyNoise();
}

async function updateMic(room: Room) {
  try {
    let live = micWanted();
    while (get().room === room) {
      await updateMicTrack(room, live);
      if (get().room !== room) return;
      syncMicOutput();
      const wanted = micWanted();
      if (wanted === live) break;
      live = wanted;
    }
  } finally {
    micUpdates.delete(room);
  }
  emitVoiceUpdate();
}

async function updateMicTrack(room: Room, live: boolean) {
  try {
    const local = room.localParticipant;
    if (live && !local.getTrackPublication?.(Track.Source.Microphone) && local.createTracks) {
      // Do not publish a delayed permission grant if the user has released PTT or left.
      const [capture] = await local.createTracks({ audio: callCaptureOptions(), video: false });
      if (get().room !== room || !micWanted()) {
        capture.stop();
        return;
      }
      // Do not let the sender transmit until publication has finished and intent is rechecked.
      holdMicOutput(capture.mediaStreamTrack);
      try {
        await withDeadline(local.publishTrack(capture), 15_000);
      } catch (error) {
        capture.stop();
        throw error;
      }
      if (get().room !== room) capture.stop();
    } else if (live) {
      await local.setMicrophoneEnabled(true, callCaptureOptions());
    } else {
      await withDeadline(local.setMicrophoneEnabled(false));
      if (local.isMicrophoneEnabled) throw new Error('microphone still enabled');
    }
  } catch (e) {
    if (get().room !== room || micWanted() !== live) return;
    // Only a mic that really didn't come on counts as muted: a publish can time out on a slow network after the
    // mic is already live, and a muted icon over a live mic is worse than no change.
    if (live && !room.localParticipant.isMicrophoneEnabled) {
      set({ muted: true });
      showError(
        e instanceof Error && e.name === 'NotAllowedError'
          ? t('voice.err.micDenied')
          : t('voice.err.micFailed', { error: e instanceof Error ? e.message : String(e) }),
      );
    } else if (!live) {
      // Even a rejected mute can arrive after a processor was attached. Stop both tracks now.
      try { stopSending(room, Track.Source.Microphone); }
      finally { safetyDisconnect(room); }
    }
  }
}

/** The microphone's volume: saved and applied to the live microphone without touching anything else of the call. */
export async function setInputVolume(inputVolume: number) {
  const prefs = { ...get().voicePrefs, inputVolume };
  set({ voicePrefs: prefs });
  savePrefs(prefs);
  await applyNoise();
}

/** Change voice settings: saved on this device and applied to the call right away where possible. */
export async function setVoicePrefs(patch: Partial<VoicePrefs>) {
  const before = get().voicePrefs;
  const prefs = { ...before, ...patch };
  set({ voicePrefs: prefs, pttDown: false });
  savePrefs(prefs);
  // The mode change is applied to the live microphone by applyNoise below: it knows which capture settings the
  // chosen mode needs and whether RNNoise has to be put on or taken off.
  if (patch.noise !== undefined && patch.noise !== before.noise) noiseModeChanged();
  await applyMic();
  await applyNoise();
}

let reporter: QualityReporter | null = null;
let joiningRoom: Room | null = null;
let joinAbort: AbortController | undefined;
let routeProbe: AbortController | undefined;
let lastRecovery = 0;

function cancelPending() {
  joinAbort?.abort();
  joinAbort = undefined;
  routeProbe?.abort();
  routeProbe = undefined;
}

onStoreReset(() => {
  cancelPending();
  void joiningRoom?.disconnect().catch(() => {});
  joiningRoom = null;
  reporter?.drop();
  reporter = null;
});

function sendLeave(resume = false) {
  const socket = getSocket();
  if (socket?.connected) socket.emit('voice:leave', { resume });
}

const transientDrops = new Set<DisconnectReason>([
  DisconnectReason.SERVER_SHUTDOWN,
  DisconnectReason.STATE_MISMATCH,
  DisconnectReason.MIGRATION,
  DisconnectReason.SIGNAL_CLOSE,
  DisconnectReason.CONNECTION_TIMEOUT,
  DisconnectReason.MEDIA_FAILURE,
]);


function resetVoice() {
  cancelPending();
  reporter?.drop();
  reporter = null;
  closeCallOutput();
  closeNoise();
  // Gone from the room's list at once, not when the server's next update comes round.
  const { me, voiceChannelId } = get();
  get().cameraPreview?.stop();
  set((s) => ({
    voiceState: s.voiceState.filter((e) => !(e.userId === me?.id && e.channelId === voiceChannelId)),
    pttDown: false,
    room: null,
    voiceChannelId: null,
    voiceStatus: 'idle',
    voiceRecovery: null,
    recoveryStartedAt: null,
    routePending: false,
    joinedAt: null,
    speaking: [],
    screenSharing: false,
    cameraOn: false,
    cameraPending: false,
    cameraPreview: null,
  }));
}

const LAST_ROOM = 'atrium_last_room';

/** The server voice room you were in last: the home screen offers it back when everyone's quiet. */
export function lastRoomId(): string | null {
  try {
    return localStorage.getItem(LAST_ROOM);
  } catch {
    return null;
  }
}

type SwitchRoute = { relay: boolean; grant: Awaited<ReturnType<typeof api.voiceToken>>; tokenMs: number };
type JoinOptions = { video?: boolean; navigate?: boolean; reconnect?: boolean; route?: SwitchRoute };

/**
 * Join a server voice room, or start/answer the call in a DM or group (`channelId` = DM id). `navigate`
 * opens it on screen; a reconnect in place leaves the screen alone.
 */
export async function joinVoice(channelId: string, { video = false, navigate = true, reconnect = false, route }: JoinOptions = {}): Promise<void> {
  const sharing = get();
  if (!reconnect && sharing.room && sharing.screenSharing && sharing.voiceChannelId !== channelId) {
    if (!await requestRoomSwitch(sharing.room, channelId) || get().room !== sharing.room) return;
  }
  if (isDmId(channelId)) {
    if (navigate) openDm(channelId);
  } else {
    if (navigate) selectChannel(channelId);
    try {
      localStorage.setItem(LAST_ROOM, channelId);
    } catch {
      // Private mode: the home screen falls back to the first room.
    }
  }
  const current = get();
  if (!reconnect && current.voiceChannelId === channelId && current.voiceStatus !== 'idle') return;
  const epoch = getSessionEpoch();
  const started = performance.now();
  let tokenMs: number | undefined;
  if (!reconnect) lastRecovery = 0;
  const leaving = leaveVoice({ silent: true, resume: reconnect });
  const abort = new AbortController();
  joinAbort = abort;
  // Inside the click that joins: the context and the model start loading now, not after the first push-to-talk.
  primeNoise(true);
  const audioContext = openCallOutput();
  const room = new Room({
    adaptiveStream: true,
    dynacast: true,
    // Per-person volume goes up to 200%: only through a GainNode, as HTMLMediaElement.volume caps at 1.
    webAudioMix: audioContext ? { audioContext } : true,
    audioCaptureDefaults: callCaptureOptions(),
    // Throttled networks and a 1-CPU server: the camera at about 540p / 800 kbps is plenty for faces.
    videoCaptureDefaults: { resolution: VideoPresets.h540.resolution, deviceId: getPreferredDevice('videoinput') },
    publishDefaults: {
      videoEncoding: { maxBitrate: 800_000, maxFramerate: 30 },
      // Mostly games: 720p at 30 fps (~2 Mbps, was 1080p at 5) stays smooth, plus one small layer for weak connections.
      screenShareEncoding: ScreenSharePresets.h720fps30.encoding,
      screenShareSimulcastLayers: [ScreenSharePresets.h360fps15],
    },
  });
  joiningRoom = room;
  set({
    voiceChannelId: channelId, voiceStatus: 'connecting', routePending: !!route, retryVoiceId: null,
    voiceRecovery: reconnect ? 'media' : null,
    recoveryStartedAt: reconnect ? current.recoveryStartedAt ?? Date.now() : null,
  });
  const stillJoining = () => joiningRoom === room && getSessionEpoch() === epoch;
  room
    .on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
      if (get().room === room) set({ speaking: speakers.map((p) => p.identity) });
    })
    .on(RoomEvent.ParticipantConnected, applyVolume)
    .on(RoomEvent.LocalTrackPublished, (publication) => {
      syncLocalMedia(room);
      if (get().room !== room) {
        publication.track?.stop();
        return;
      }
      if (publication.source === Track.Source.Microphone) {
        syncMicOutput();
        void applyNoise();
      }
    })
    .on(RoomEvent.TrackUnmuted, (publication, participant) => {
      if (get().room === room && participant === room.localParticipant && publication.source === Track.Source.Microphone) syncMicOutput();
    })
    .on(RoomEvent.ActiveDeviceChanged, (kind) => {
      if (get().room === room && kind === 'audioinput') syncMicOutput();
    })
    .on(RoomEvent.LocalTrackUnpublished, () => syncLocalMedia(room))
    .on(RoomEvent.ConnectionStateChanged, (state) => {
      if (get().room !== room) return;
      if (state === ConnectionState.SignalReconnecting || state === ConnectionState.Reconnecting) {
        set({
          voiceRecovery: state === ConnectionState.Reconnecting ? 'media' : 'signal',
          recoveryStartedAt: get().recoveryStartedAt ?? Date.now(),
        });
      } else if (state === ConnectionState.Connected) {
        set({ voiceRecovery: null, recoveryStartedAt: null });
        syncMicOutput();
        syncLocalMedia(room);
      }
    })
    .on(RoomEvent.Disconnected, (reason) => {
      // Only an unexpected drop lands here: leaveVoice() detaches the room from the store first.
      if (get().room !== room) return;
      // Allow one application-level fallback only after the SDK has stopped trying.
      // Explicit departure, duplicate identity, removal and access changes never rejoin.
      const transient = reason === undefined || reason === DisconnectReason.UNKNOWN_REASON
        ? !!get().voiceRecovery
        : transientDrops.has(reason);
      if (transient && Date.now() - lastRecovery > 60_000 && getSessionEpoch() === epoch) {
        lastRecovery = Date.now();
        void joinVoice(channelId, { navigate: false, reconnect: true });
        return;
      }
      resetVoice();
      sendLeave();
      if (transient) set({ retryVoiceId: channelId });
      // The same person joined the same room from another tab or device, and LiveKit let only one stay.
      showError(reason === DisconnectReason.DUPLICATE_IDENTITY ? movedText() : t('voice.err.lost'));
    });

  try {
    await leaving;
    if (!stillJoining()) return;
    if (reconnect && !route) {
      await new Promise((resolve) => setTimeout(resolve, 250 + Math.random() * 750));
      if (!stillJoining()) return;
    }
    const output = resolveDeviceForCall('audiooutput');
    const { token, url } = route?.grant ?? await api.voiceToken(channelId, abort.signal);
    tokenMs = route?.tokenMs ?? performance.now() - started;
    if (!stillJoining()) return;
    const sink = await output;
    if (!stillJoining()) return;
    if (sink) {
      // Before connect the SDK does not yet own our AudioContext. Apply the real sink first.
      const ctx = audioContext as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | undefined;
      try {
        if (ctx?.setSinkId) await withDeadline(ctx.setSinkId(sink));
        if (!stillJoining()) return;
        await withDeadline(room.switchActiveDevice('audiooutput', sink));
      } catch {
        if (stillJoining()) showError(t('voice.err.device'));
      }
      if (!stillJoining()) return;
    }
    const relay = get().serverRelayOnly || (route?.relay ?? get().voicePrefs.relayOnly);
    await withDeadline(room.connect(url, token, relay ? { rtcConfig: { iceTransportPolicy: 'relay' } } : undefined), 15_000);
  } catch (e) {
    await room.disconnect().catch(() => {});
    if (stillJoining()) {
      reportJoinFailure(channelId, started, tokenMs);
      if (route && !(e instanceof ApiError && e.status >= 400 && e.status < 500)) {
        // The saved preference is still the old route. Never restart camera or screen here.
        showError(t('voice.route.rollback'));
        return joinVoice(channelId, { navigate: false, reconnect: true });
      }
      joiningRoom = null;
      resetVoice();
      if (reconnect) {
        sendLeave();
        if (!(e instanceof ApiError && e.status >= 400 && e.status < 500)) set({ retryVoiceId: channelId });
      }
      showError(t('voice.err.connect', { error: e instanceof Error ? e.message : String(e) }));
    }
    return;
  }

  if (!stillJoining()) {
    // The user switched channels or left while we were connecting.
    await room.disconnect().catch(() => {});
    return;
  }

  joiningRoom = null;
  joinAbort = undefined;
  if (route) {
    const voicePrefs = { ...get().voicePrefs, relayOnly: route.relay };
    set({ voicePrefs });
    savePrefs(voicePrefs);
  }
  room.remoteParticipants.forEach(applyVolume);
  const self = selfEntry(channelId);
  set((s) => ({
    room,
    voiceStatus: 'connected',
    voiceRecovery: null,
    recoveryStartedAt: null,
    routePending: false,
    joinedAt: reconnect && current.joinedAt ? current.joinedAt : Date.now(),
    voiceState: self ? [...s.voiceState.filter((entry) => entry.userId !== self.userId), self] : s.voiceState,
  }));
  reporter = startQualityReports(room, channelId, { started, tokenMs });
  monitorCallOutput(room);
  pauseVideoOffscreen(room);
  announceVoice(reconnect);
  if (!reconnect) playSound('join');
  room.startAudio().catch(() => {
    // Autoplay blocked; the StartAudio button in the voice view covers this.
  });
  await applyMic();
  if (video && get().room === room && !get().cameraOn) await toggleCamera();
}

// Probe the requested path in a separate check room. Publishing the same identity twice
// in the current room would eject the working connection before the replacement is ready.
export async function setBypass(on: boolean) {
  const { room, voiceChannelId, serverRelayOnly, voicePrefs, routePending, voiceRecovery } = get();
  if (routePending || serverRelayOnly || voicePrefs.relayOnly === on || joiningRoom || voiceRecovery) return;
  if (!room || !voiceChannelId) return setVoicePrefs({ relayOnly: on });
  if (get().screenSharing) return showError(t('voice.route.stopShare'));
  const probe = new AbortController();
  routeProbe = probe;
  set({ routePending: true });
  const current = () => routeProbe === probe && get().room === room && !get().serverRelayOnly && !get().voiceRecovery;
  try {
    const started = performance.now();
    const grant = await api.voiceToken(voiceChannelId, probe.signal);
    const tokenMs = performance.now() - started;
    if (!current()) return;
    const result = await attempt(on, probe.signal);
    if (!current()) return;
    if (result.state !== 'ok' || (on && !result.path?.startsWith('relay-'))) return showError(t('voice.route.unavailable'));
    if (get().screenSharing) return showError(t('voice.route.stopShare'));
    await joinVoice(voiceChannelId, {
      video: get().cameraOn && !get().cameraPending, navigate: false, reconnect: true, route: { relay: on, grant, tokenMs },
    });
  } catch {
    if (current()) showError(t('voice.route.unavailable'));
  } finally {
    if (routeProbe === probe) {
      routeProbe = undefined;
      set({ routePending: false });
    }
  }
}

/** Phones and tablets' browsers can't capture the screen. */
export const canShareScreen = typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';

export async function leaveVoice({ silent = false, resume = false } = {}) {
  const { room, voiceChannelId } = get();
  const pending = joiningRoom;
  joiningRoom = null;
  if (!voiceChannelId && !pending) return;
  // Taken before resetVoice() drops it: the last report needs the room still connected.
  const last = reporter;
  // Telemetry must never keep a microphone/camera alive after hangup.
  void last?.stop().catch(() => {});
  room?.localParticipant.trackPublications.forEach(({ track }) => {
    if (!track) return;
    try { track.stop(); } catch {
      track.mediaStreamTrack.stop();
      track.sender?.track?.stop();
    }
  });
  resetVoice();
  sendLeave(resume);
  if (room && !silent) playSound('leave');
  await (room ?? pending)?.disconnect().catch(() => {});
}

export async function toggleMute() {
  const { muted, deafened } = get();
  // Unmuting while deafened undeafens too, like Discord.
  if (muted || deafened) {
    set({ muted: false, deafened: false });
    playSound('unmute');
  } else {
    set({ muted: true });
    playSound('mute');
  }
  await applyMic();
}

export async function toggleDeafen() {
  const deafened = !get().deafened;
  set({ deafened });
  // The deafen cue must play even though we've just silenced everything else.
  playSound(deafened ? 'deafen' : 'undeafen', { force: true });
  await applyMic();
}

// The shared system sound without Atrium's own: otherwise everyone in the call hears their own voice back. Chrome and
// the desktop app honour it on Windows 11 (elsewhere it is ignored); livekit's types don't list it yet.
const sharedSound: AudioCaptureOptions & { restrictOwnAudio: boolean } = { restrictOwnAudio: true };
const screenOperations = new WeakMap<Room, { changingSource: boolean }>();

const screenNames = new WeakMap<MediaStreamTrack, string>();

export function screenSource(room: Room | null) {
  const track = room?.localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track?.mediaStreamTrack;
  if (!track) return '';
  return screenNames.get(track) || track.label || t('voice.controls.screen');
}

/** The computer's sound inside your screen share: null when this share carries none, otherwise whether it is on. */
export function screenAudioOn(room: Room | null) {
  const publication = room?.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio);
  const media = publication?.track?.mediaStreamTrack;
  if (!media || media.readyState === 'ended') return null;
  return media.enabled !== false && !publication.isMuted;
}

export async function setScreenAudio(on: boolean) {
  const { room } = get();
  if (!room) return;
  const publication = room.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio);
  if (!publication?.track) return;
  if (!on) publication.track.mediaStreamTrack.enabled = false;
  try {
    await withDeadline(on ? publication.unmute() : publication.mute());
  } catch {
    if (get().room !== room) return;
    if (!on) safetyDisconnect(room);
    else showError(t('voice.err.shareSound'));
  }
}

async function screenOperation(switchSource: boolean) {
  const { room } = get();
  if (!room) return;
  const enable = !room.localParticipant.isScreenShareEnabled;
  const pending = screenOperations.get(room);
  // A Stop click outranks an open source picker. Its eventual selection must be discarded.
  if (pending && !(pending.changingSource && !switchSource && !enable)) return;
  const operation = { changingSource: switchSource };
  screenOperations.set(room, operation);
  let chosenName = '';
  const unsubscribe = desktop?.onScreenChosen?.((name) => { chosenName = name; });
  try {
    if (switchSource) {
      const participant = room.localParticipant;
      const video = participant.getTrackPublication(Track.Source.ScreenShare)?.videoTrack;
      if (!video) return;
      const current = () => screenOperations.get(room) === operation && get().room === room && participant.getTrackPublication(Track.Source.ScreenShare)?.videoTrack === video;
      const options = {
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: 30 },
        audio: sharedSound, systemAudio: 'include', selfBrowserSurface: 'exclude',
      };
      const capture = await navigator.mediaDevices.getDisplayMedia(options);
      const next = capture.getVideoTracks()[0];
      const sound = capture.getAudioTracks()[0];
      let publishedSound = false;
      try {
        if (!current() || !next || next.readyState !== 'live') return;
        next.contentHint = 'motion';
        // Once the new choice is confirmed, stop sending sound from the previous surface.
        const oldAudio = participant.getTrackPublication(Track.Source.ScreenShareAudio)?.track;
        if (oldAudio) {
          oldAudio.stop();
          await participant.unpublishTrack(oldAudio);
        }
        if (!current()) return;
        await video.replaceTrack(next, false);
        if (chosenName) screenNames.set(next, chosenName);
        if (sound && sound.readyState === 'ended') {
          // macOS without the system-audio permission hands out a dead track: say so and publish nothing.
          showError(t('voice.err.shareSound'));
        } else if (sound && current()) {
          await participant.publishTrack(sound, { source: Track.Source.ScreenShareAudio });
          publishedSound = current();
          if (!publishedSound) await participant.unpublishTrack(sound);
        }
      } finally {
        for (const track of capture.getTracks()) {
          if (!(track === next && current() && video.mediaStreamTrack === next) && !(track === sound && publishedSound)) track.stop();
        }
      }
    } else {
      if (!enable) {
        stopSending(room, Track.Source.ScreenShareAudio);
        stopSending(room, Track.Source.ScreenShare);
      }
      const change = room.localParticipant.setScreenShareEnabled(
        enable,
        {
          audio: sharedSound,
          systemAudio: 'include',
          selfBrowserSurface: 'exclude',
          contentHint: 'motion',
          resolution: ScreenSharePresets.h720fps30.resolution,
        },
        { screenShareEncoding: ScreenSharePresets.h720fps30.encoding, screenShareSimulcastLayers: [ScreenSharePresets.h360fps15] },
      );
      await (enable ? change : withDeadline(change));
      if (get().room !== room) {
        stopSending(room, Track.Source.ScreenShareAudio);
        stopSending(room, Track.Source.ScreenShare);
        return;
      }
      const track = room.localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track?.mediaStreamTrack;
      if (enable && track && chosenName) screenNames.set(track, chosenName);
      const sound = enable ? room.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)?.track : undefined;
      if (sound && sound.mediaStreamTrack.readyState === 'ended') {
        // A dead audio track (macOS without the system-audio permission): drop it and say why.
        showError(t('voice.err.shareSound'));
        await room.localParticipant.unpublishTrack(sound);
        sound.stop();
      }
    }
  } catch (e) {
    if (!enable && !switchSource) return safetyDisconnect(room);
    // Closing the screen picker throws NotAllowedError; that's a cancel, not an error. The desktop app's own picker
    // says it with an AbortError ("Invalid capture constraints"): Electron has no way to deny from there.
    const cancelled = e instanceof Error && (e.name === 'NotAllowedError' || (desktop && e.name === 'AbortError'));
    if (!cancelled && get().room === room) {
      showError(t('voice.err.share', { error: e instanceof Error ? e.message : String(e) }));
    }
  } finally {
    unsubscribe?.();
    if (screenOperations.get(room) === operation) screenOperations.delete(room);
    syncLocalMedia(room);
  }
}

export function toggleScreenShare() {
  return screenOperation(false);
}

export function switchScreenSource() {
  return screenOperation(true);
}

// The camera shuts down synchronously. Signalling may finish later, fail, or never respond.
export async function toggleCamera() {
  const { room, cameraOn, cameraPreview } = get();
  if (!room) return;
  const local = room.localParticipant;
  const operation = {};
  cameraOperations.set(room, operation);
  const current = () => get().room === room && cameraOperations.get(room) === operation;

  let track: LocalVideoTrack | null = null;
  try {
    if (cameraOn) {
      const published = local.getTrackPublication(Track.Source.Camera)?.track;
      const capture = published?.mediaStreamTrack ?? cameraPreview;
      if (capture) cancelledCameras.add(capture);
      if (published) stopSending(room, Track.Source.Camera);
      cameraPreview?.stop();
      playSound('mediaOff');
      set({ cameraOn: false, cameraPending: false, cameraPreview: null });
      await withDeadline(changeCameraPublication(room, async () => {
        if (published && local.getTrackPublication(Track.Source.Camera)?.track === published) {
          await local.unpublishTrack(published, true);
        }
      }));
      return;
    }

    playSound('mediaOn');
    set({ cameraOn: true, cameraPending: true });
    const capturing = await createLocalVideoTrack({ resolution: VideoPresets.h720.resolution, deviceId: getPreferredDevice('videoinput') });
    track = capturing;
    if (!current()) {
      capturing.stop();
      return;
    }
    set({ cameraPreview: capturing.mediaStreamTrack });
    await changeCameraPublication(room, async () => {
      if (current()) await local.publishTrack(capturing, { source: Track.Source.Camera });
      if (!current()) {
        if (local.getTrackPublication(Track.Source.Camera)?.track === capturing) await local.unpublishTrack(capturing, true);
        else capturing.stop();
      }
    });
  } catch {
    track?.stop();
    if (current()) {
      if (cameraOn) safetyDisconnect(room);
      else {
        const published = local.getTrackPublication(Track.Source.Camera)?.track;
        published?.stop();
        showError(t('voice.err.camera'));
      }
    }
  } finally {
    if (current()) {
      cameraOperations.delete(room);
      set({ cameraOn: publishedCamera(room), cameraPending: false, cameraPreview: null });
      syncLocalMedia(room);
    }
  }
}
