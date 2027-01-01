import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { create } from 'zustand';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';

// Run the real controller in isolation. Every test gets its own generation counter, audio session,
// permission requests and Socket.IO state. No native bridge or physical microphone is required.
const source = transpileModule(readFileSync(new URL('../src/voice.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
}).outputText;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

const nextTurn = () => new Promise<void>(resolve => setImmediate(resolve));
const Source = { Camera: 'camera', Microphone: 'microphone' };

class TrackStub {
  mediaStreamTrack = { enabled: true };
  sender = { track: { enabled: true } };
  stopped = false;
  isMuted = false;
  stop() { this.stopped = true; }
}

function fixture(platform = 'ios') {
  const events: { name: string; data?: Record<string, unknown> }[] = [];
  const errors: Error[] = [];
  const audio: string[] = [];
  const hooks = {
    grant: async (_channel: string) => {},
    microphone: async (_on: boolean) => {},
    camera: async (_on: boolean) => {},
    speaker: async () => {},
    connect: async () => {},
  };
  const rooms: RoomStub[] = [];
  class RoomStub extends EventEmitter {
    state = 'disconnected';
    tracks = new Map<string, { track: TrackStub }>();
    disconnected = false;
    localParticipant = {
      trackPublications: this.tracks,
      getTrackPublication: (source: string) => this.tracks.get(source),
      isMicrophoneEnabled: false, isCameraEnabled: false,
      setCameraEnabled: async (on: boolean) => {
        await hooks.camera(on);
        this.publish(Source.Camera, on);
        this.localParticipant.isCameraEnabled = on;
      },
      setMicrophoneEnabled: async (on: boolean) => {
        await hooks.microphone(on);
        this.publish(Source.Microphone, on);
        this.localParticipant.isMicrophoneEnabled = on;
      },
    };
    constructor() { super(); rooms.push(this); }
    publish(key: string, on: boolean) {
      if (on) {
        const track = new TrackStub();
        this.tracks.set(key, { track });
        this.emit('publish', { source: key, track });
      } else {
        this.tracks.get(key)?.track.stop();
        this.tracks.delete(key);
      }
    }
    transition(state: string) { this.state = state; this.emit('connection', state); }
    async connect() { await hooks.connect(); this.transition('connected'); }
    async disconnect() { this.disconnected = true; this.emit('disconnected'); }
  }
  const socket = {
    connected: true,
    timeout() { return socket; },
    emit(name: string, data?: Record<string, unknown>, ack?: (err: null, result: { ok: true }) => void) {
      events.push({ name, data });
      ack?.(null, { ok: true });
    },
  };
  const state = create(() => ({ connected: true, data: { relayOnly: false }, voice: [] }));
  const audioSession = {
    async configureAudio() { audio.push('configure'); },
    async startAudioSession() { audio.push('start'); },
    async stopAudioSession() { audio.push('stop'); },
    async selectAudioOutput(output: string) { audio.push(output); await hooks.speaker(); },
    async showAudioRoutePicker() { audio.push('picker'); await hooks.speaker(); },
  };
  const modules: Record<string, unknown> = {
    '@livekit/react-native': { AudioSession: audioSession, AndroidAudioTypePresets: { communication: {} } },
    'react-native': {
      Platform: { OS: platform },
      PermissionsAndroid: { request: async () => 'yes', PERMISSIONS: {}, RESULTS: { GRANTED: 'yes' } },
    },
    'livekit-client': {
      Room: RoomStub, Track: { Source },
      RoomEvent: { LocalTrackPublished: 'publish', ActiveSpeakersChanged: 'speakers', ConnectionStateChanged: 'connection', Disconnected: 'disconnected' },
      ConnectionState: { Connected: 'connected', Reconnecting: 'reconnecting', SignalReconnecting: 'signalReconnecting' },
    },
    zustand: { create },
    './store': { useStore: state, showError: (e: Error) => errors.push(e), getSocket: () => socket, registerVoiceCleanup() {} },
    './api': { api: { async voiceToken(channel: string) { await hooks.grant(channel); return { token: 'test', url: 'local' }; } } },
    './haptics': { haptic: { success() {}, soft() {}, rigid() {}, knock() {} } },
  };
  const api = {} as typeof import('../src/voice');
  runInNewContext(source, { exports: api, require: (key: string) => modules[key], setTimeout, clearTimeout, Error });
  return { ...api, get: api.useVoice.getState, hooks, rooms, state, events, audio, errors };
}

test('leaving during camera publication cannot resurrect a room or leave the camera active', async () => {
  const v = fixture();
  const wait = deferred();
  v.hooks.camera = () => wait.promise;
  const joining = v.joinVoice('a', { video: true });
  await nextTurn();
  assert.equal(v.rooms[0]?.state, 'connected');
  await v.leaveVoice();
  wait.resolve();
  await joining;
  assert.equal(v.get().room, null);
  assert.equal(v.get().channelId, null);
  assert.equal(v.get().status, 'idle');
  assert.equal(v.get().camera, false);
  assert.ok(v.rooms[0]?.tracks.get(Source.Camera)?.track.stopped);
  assert.equal(v.events.at(-1)?.name, 'voice:leave');
});

test('a delayed token and a late disconnect cannot clobber a newer join', async () => {
  const v = fixture();
  const wait = deferred();
  v.hooks.grant = async id => { if (id === 'a') await wait.promise; };
  const old = v.joinVoice('a');
  await nextTurn();
  await v.joinVoice('b');
  wait.resolve();
  await old;
  assert.equal(v.get().channelId, 'b');
  assert.equal(v.get().status, 'connected');
  assert.ok(v.rooms[0]?.disconnected);
  assert.equal(v.audio.filter(e => e === 'start').length, 1);
  assert.equal(v.events.filter(e => e.name === 'voice:join').length, 1);
});

test('mute requested while connecting never starts an unmuted microphone', async () => {
  const v = fixture();
  const wait = deferred();
  const requests: boolean[] = [];
  v.hooks.connect = () => wait.promise;
  v.hooks.microphone = async on => { requests.push(on); };
  const joining = v.joinVoice('a');
  await nextTurn();
  await v.toggleMute();
  wait.resolve();
  await joining;
  assert.deepEqual(requests, [false]);
  assert.equal(v.get().muted, true);
  assert.equal(v.events.find(e => e.name === 'voice:join')?.data?.muted, true);
});

test('a rejected mute cuts the sender synchronously and closes the call', async () => {
  const v = fixture();
  await v.joinVoice('a');
  const track = v.rooms[0]!.tracks.get(Source.Microphone)!.track;
  v.hooks.microphone = async () => { throw new Error('SDK failure'); };
  const mute = v.toggleMute();
  assert.equal(track.mediaStreamTrack.enabled, false);
  assert.equal(track.sender.track.enabled, false);
  await mute;
  assert.equal(v.get().status, 'idle');
  assert.ok(track.stopped);
  assert.ok(v.rooms[0]?.disconnected);
  assert.equal(v.errors.length, 1);
});

test('a failed camera stop also closes the call', async () => {
  const v = fixture();
  await v.joinVoice('a', { video: true });
  const track = v.rooms[0]!.tracks.get(Source.Camera)!.track;
  v.hooks.camera = async () => { throw new Error('SDK failure'); };
  await v.toggleCamera();
  assert.ok(track.stopped);
  assert.equal(v.get().camera, false);
  assert.equal(v.get().room, null);
});

test('Android output change cannot finish after another call starts, iOS uses its route picker', async () => {
  const v = fixture('android');
  const wait = deferred();
  v.hooks.speaker = () => wait.promise;
  await v.joinVoice('a');
  const switching = v.toggleSpeaker();
  await nextTurn();
  const next = v.joinVoice('b');
  wait.resolve();
  await Promise.all([switching, next]);
  assert.equal(v.get().channelId, 'b');
  assert.equal(v.get().speaker, true);
  assert.deepEqual(v.audio, ['configure', 'start', 'earpiece', 'stop', 'configure', 'start']);
  const ios = fixture();
  await ios.joinVoice('a');
  await ios.toggleSpeaker();
  assert.equal(ios.audio.at(-1), 'picker');
});

test('socket recovery during RTC recovery announces once the SDK is connected and preserves mute', async () => {
  const v = fixture();
  await v.joinVoice('a', { muted: true });
  const room = v.rooms[0]!;
  room.transition('signalReconnecting');
  assert.equal(v.get().status, 'connecting');
  room.transition('reconnecting');
  v.state.setState({ connected: false });
  v.state.setState({ connected: true });
  assert.equal(v.events.length, 1);
  room.transition('connected');
  assert.equal(v.get().status, 'connected');
  assert.equal(v.events.length, 2);
  assert.equal(v.events.at(-1)?.data?.resume, true);
  assert.equal(v.events.at(-1)?.data?.muted, true);
  await v.leaveVoice();
  room.transition('connected');
  assert.equal(v.get().status, 'idle');
});
