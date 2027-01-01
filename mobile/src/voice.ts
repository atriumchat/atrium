import { AudioSession, AndroidAudioTypePresets } from '@livekit/react-native';
import { Room, RoomEvent, Track, ConnectionState } from 'livekit-client';
import { PermissionsAndroid, Platform } from 'react-native';
import { create } from 'zustand';
import { api } from './api';
import { getSocket, registerVoiceCleanup, showError, useStore } from './store';
import { haptic } from './haptics';

type Voice = { channelId: string | null; status: 'idle' | 'connecting' | 'connected'; muted: boolean; camera: boolean; speaker: boolean; room: Room | null; speaking: string[]; joinedAt: number | null };
export const useVoice = create<Voice>(() => ({ channelId: null, status: 'idle', muted: false, camera: false, speaker: true, room: null, speaking: [], joinedAt: null }));
/** The room you were in last: the home screen offers it back when everyone is quiet. */
let lastRoom: string | null = null;
export const lastRoomId = () => lastRoom;
let generation = 0;

// The OS has one shared audio session. Do not let an old stop finish after a new start.
let audioTask = Promise.resolve();
function audioOperation(fn: () => Promise<void>) {
  const task = audioTask.then(fn);
  audioTask = task.catch(() => {});
  return task;
}
const micChanges = new WeakSet<Room>();
const cameraChanges = new WeakSet<Room>();
const speakerChanges = new WeakSet<Room>();
const joinedRooms = new WeakSet<Room>();
const currentRoom = (room: Room) => useVoice.getState().room === room;
let presenceVersion = 0;

function announce(resume: boolean, retries = 0) {
  const { room, channelId, muted, camera } = useVoice.getState();
  const socket = getSocket();
  if (!room || !channelId || !socket?.connected) return;
  const version = ++presenceVersion;
  socket.timeout(5000).emit('voice:join', { channelId, muted, video: camera, deafened: false, resume },
    (error: Error | null, ack?: { ok: boolean; retryAfter?: number; code?: string }) => {
      if (version !== presenceVersion || !currentRoom(room) || !socket.connected) return;
      // Older servers do not return a payload. Keep sending the legacy camera update.
      if ((error || ack?.code === 'tooFast') && retries < 3) {
        setTimeout(() => {
          if (version === presenceVersion && currentRoom(room)) announce(true, retries + 1);
        }, Math.min(15, Math.max(1, ack?.retryAfter ?? 2 ** retries)) * 1000);
      } else if (ack?.ok === false && ack.code !== 'tooFast') {
        void leaveVoice();
      }
    });
  if (camera) socket.emit('voice:update', { video: true });
}

function stopLocal(room: Room) {
  room.localParticipant.trackPublications.forEach(p => {
    try { p.track?.stop(); } catch { /* still disconnect all remaining senders */ }
  });
}
export async function leaveVoice() {
  generation++;
  presenceVersion++;
  const { room } = useVoice.getState();
  useVoice.setState({ channelId: null, status: 'idle', room: null, muted: false, camera: false, speaking: [], joinedAt: null });
  if (!room) return;
  stopLocal(room);
  const socket = getSocket();
  if (socket?.connected) socket.emit('voice:leave');
  const stopping = audioOperation(async () => { await AudioSession.stopAudioSession(); });
  await Promise.allSettled([room.disconnect(), stopping]);
}
registerVoiceCleanup(leaveVoice);

/** `muted`: come in with the mic off (picked on the room's screen before joining). */
export async function joinVoice(channelId: string, opts?: { video?: boolean; muted?: boolean }) {
  if (useVoice.getState().channelId === channelId) return;
  const leaving = leaveVoice();
  const attempt = generation;
  await leaving;
  if (attempt !== generation) return;
  const room = new Room({ adaptiveStream: { pixelDensity: 'screen' }, dynacast: true, audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, videoCaptureDefaults: { resolution: { width: 640, height: 360, frameRate: 24 } } });
  lastRoom = channelId;
  const muted = !!opts?.muted;
  useVoice.setState({ channelId, status: 'connecting', room, muted, speaker: true });
  try {
    if (Platform.OS === 'android') {
      const permission = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
      if (permission !== PermissionsAndroid.RESULTS.GRANTED) throw new Error('Microphone permission required');
    }
    if (attempt !== generation) return;
    const grant = await api.voiceToken(channelId);
    if (attempt !== generation) { stopLocal(room); await room.disconnect(); return; }
    await audioOperation(async () => {
      if (attempt !== generation) return;
      await AudioSession.configureAudio({ android: { preferredOutputList: ['bluetooth', 'headset', 'speaker', 'earpiece'], audioTypeOptions: AndroidAudioTypePresets.communication }, ios: { defaultOutput: 'speaker' } });
      if (attempt === generation) await AudioSession.startAudioSession();
    });
    if (attempt !== generation) { stopLocal(room); await room.disconnect(); return; }
    room.on(RoomEvent.LocalTrackPublished, (publication) => {
      if (!currentRoom(room)) {
        publication.track?.stop();
        return;
      }
      // The user may have muted during a pending microphone permission or publication.
      if (!joinedRooms.has(room) && publication.source === Track.Source.Microphone && useVoice.getState().muted && publication.track) {
        publication.track.mediaStreamTrack.enabled = false;
      }
    });
    room.on(RoomEvent.ActiveSpeakersChanged, (participants) => { if (attempt === generation) useVoice.setState({ speaking: participants.map((p) => p.identity) }); });
    room.on(RoomEvent.ConnectionStateChanged, (state) => {
      if (attempt !== generation) return;
      if (joinedRooms.has(room) && state === ConnectionState.Connected) {
        useVoice.setState({ status: 'connected' });
        announce(true);
      } else if (state === ConnectionState.Reconnecting || state === ConnectionState.SignalReconnecting) {
        useVoice.setState({ status: 'connecting' });
      }
    });
    room.on(RoomEvent.Disconnected, () => { if (attempt === generation) void leaveVoice(); });
    const relayOnly = useStore.getState().data?.relayOnly;
    await room.connect(grant.url, grant.token, { rtcConfig: relayOnly ? { iceTransportPolicy: 'relay' } : undefined });
    if (attempt !== generation) { stopLocal(room); await room.disconnect(); return; }
    let requestedMute: boolean;
    do {
      requestedMute = useVoice.getState().muted;
      await room.localParticipant.setMicrophoneEnabled(!requestedMute);
      if (attempt !== generation) { stopLocal(room); await room.disconnect(); return; }
    } while (requestedMute !== useVoice.getState().muted);
    if (room.localParticipant.isMicrophoneEnabled === requestedMute) throw new Error('Media state mismatch');
    joinedRooms.add(room);
    announce(false);
    if (opts?.video && !useVoice.getState().camera) await toggleCamera();
    if (attempt !== generation) return;
    useVoice.setState({ status: room.state === ConnectionState.Connected ? 'connected' : 'connecting', joinedAt: Date.now() });
    haptic.success();
  } catch (error) {
    if (attempt === generation) { await leaveVoice(); showError(error); }
    else { stopLocal(room); await room.disconnect(); }
  }
}

/** An SDK failure cannot leave a live sender hidden behind an off indicator. */
async function setDevice(room: Room, camera: boolean, enable: boolean) {
  const local = room.localParticipant;
  const source = camera ? Track.Source.Camera : Track.Source.Microphone;
  const track = local.getTrackPublication(source)?.track;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!enable && track) {
      track.mediaStreamTrack.enabled = false;
      if (track.sender?.track) track.sender.track.enabled = false;
    }
    const op = camera ? local.setCameraEnabled(enable) : local.setMicrophoneEnabled(enable);
    await Promise.race([op, new Promise<never>((_, reject) => {
      deadline = setTimeout(() => reject(new Error('Media timeout')), enable ? 15_000 : 3000);
    })]);
    if (!currentRoom(room)) { stopLocal(room); return; }
    const active = camera ? local.isCameraEnabled : local.isMicrophoneEnabled;
    if (active !== enable) throw new Error('Media state mismatch');
    if (camera) useVoice.setState({ camera: enable });
    else {
      useVoice.setState({ muted: !enable });
      if (enable) haptic.soft(); else haptic.rigid();
    }
    const socket = getSocket();
    if (socket?.connected) socket.emit('voice:update', camera ? { video: enable } : { muted: !enable });
  } catch (e) {
    if (!currentRoom(room)) return;
    const published = local.getTrackPublication(source)?.track;
    // On a failed or timed-out stop, disconnect rather than continuing a potentially live transmission.
    if (!enable || (published && !published.isMuted) || (e instanceof Error && e.message === 'Media timeout')) {
      void leaveVoice();
    }
    showError(e);
  } finally { clearTimeout(deadline); }
}

export async function toggleMute() {
  const { room, muted } = useVoice.getState();
  if (!room || micChanges.has(room)) return;
  if (!joinedRooms.has(room)) {
    const track = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
    if (!muted && track) track.mediaStreamTrack.enabled = false;
    useVoice.setState({ muted: !muted });
    return;
  }
  micChanges.add(room);
  try { await setDevice(room, false, muted); } finally { micChanges.delete(room); }
}
export async function toggleCamera() {
  const { room, camera } = useVoice.getState();
  if (!room || !joinedRooms.has(room) || cameraChanges.has(room)) return;
  cameraChanges.add(room);
  try {
    if (Platform.OS === 'android' && !camera) {
      const permission = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA);
      if (!currentRoom(room) || permission !== PermissionsAndroid.RESULTS.GRANTED) return;
    }
    await setDevice(room, true, !camera);
  } catch (e) { if (currentRoom(room)) showError(e); }
  finally { cameraChanges.delete(room); }
}
export async function toggleSpeaker() {
  const { room, speaker } = useVoice.getState();
  if (!room || !joinedRooms.has(room) || speakerChanges.has(room)) return;
  speakerChanges.add(room);
  try {
    if (Platform.OS === 'ios') {
      await AudioSession.showAudioRoutePicker();
    } else {
      const next = !speaker;
      await audioOperation(async () => {
        if (currentRoom(room)) await AudioSession.selectAudioOutput(next ? 'speaker' : 'earpiece');
      });
      if (currentRoom(room)) useVoice.setState({ speaker: next });
    }
  } catch (e) {
    if (currentRoom(room)) showError(e);
  } finally { speakerChanges.delete(room); }
}

useStore.subscribe((state, prev) => {
  const voice = useVoice.getState();
  // Someone new in the call you're in: a knock you can feel.
  if (voice.status === 'connected' && voice.channelId && state.voice !== prev.voice) {
    const meId = state.data?.me.id;
    const count = (list: typeof state.voice) => list.filter((e) => e.channelId === voice.channelId && e.userId !== meId).length;
    if (count(state.voice) > count(prev.voice)) haptic.knock();
  }
  if (state.connected && !prev.connected && voice.channelId && voice.status === 'connected') {
    announce(true);
  }
  if (voice.channelId && state.data !== prev.data && state.data && !state.data.channels.some((c) => c.id === voice.channelId) && !state.dms.some((d) => d.id === voice.channelId)) void leaveVoice();
});
