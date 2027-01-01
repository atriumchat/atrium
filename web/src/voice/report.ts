import { ConnectionState, RoomEvent, Track, type Room } from 'livekit-client';
import { api, ApiError } from '../api';
import { getSessionEpoch } from '../store';
import { noiseReport } from './noise';
import { outputGlitchMs } from './output';
import { collect, outgoingLoss, pathOf, transports, type Stat } from './stats';

export type QualityReporter = { stop(): Promise<void>; drop(): void };
const ids = new WeakMap<Room, string>();
export function callDiagnosticId(room: Room) {
  let id = ids.get(room);
  if (!id) { id = crypto.randomUUID().slice(0, 8); ids.set(room, id); }
  return id;
}

type Join = { started: number; tokenMs?: number };
type When = 'tick' | 'leave' | 'drop' | 'recovered';
const round = (n: number) => Math.round(n * 10) / 10;
const mean = (xs: number[]) => xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length) : undefined;
const worst = (xs: number[]) => xs.length ? round(Math.max(...xs)) : undefined;

// Bounded best-effort retries, always scoped to the session that created the report.
let queued = 0;
async function deliver(report: Record<string, unknown>, epoch: number, retry = 0): Promise<void> {
  if (getSessionEpoch() !== epoch) return;
  try {
    await api.callQuality(report);
  } catch (e) {
    if ((e instanceof ApiError && e.status < 500) || retry >= 2 || queued >= 4) return;
    queued++;
    setTimeout(() => {
      queued--;
      void deliver(report, epoch, retry + 1);
    }, (retry ? 12_000 : 3000) + Math.random() * 500);
  }
}

export function reportJoinFailure(channelId: string, started: number, tokenMs?: number) {
  void deliver({ channelId, when: 'failed', tokenMs, joinMs: performance.now() - started }, getSessionEpoch());
}

function transportOf(list: Stat[]) {
  const { path, rtt } = pathOf(list);
  const name = path === 'relay-tls' ? 'relay/turn-tls' : path === 'relay-tcp' ? 'relay/turn-tcp' : path === 'relay-udp' ? 'relay/turn-udp' : path === 'tcp' ? 'tcp' : path ? 'udp' : '';
  return { transport: name, rtt };
}

function delta(now: Stat, before: Stat | undefined, key: string) {
  const value = now[key];
  const base = before ? before[key] : 0;
  return typeof value === 'number' && typeof base === 'number' && value >= base ? value - base : undefined;
}

/** Receiver stats disappear on a new peer connection. Report reconnection time independently of loss. */
export function startQualityReports(room: Room, channelId: string, join?: Join): QualityReporter {
  const epoch = getSessionEpoch();
  const before = new Map<string, Stat>();
  const joinMs = join && performance.now() - join.started;
  // Short-lived correlation code. No token, device or network address is part of it.
  const attemptId = callDiagnosticId(room);
  let firstSubscriptionMs: number | undefined;
  function subscribed(track: { kind: Track.Kind }) {
    if (join && track.kind === Track.Kind.Audio && firstSubscriptionMs === undefined)
      firstSubscriptionMs = performance.now() - join.started;
  }
  room.remoteParticipants?.forEach(peer => peer.audioTrackPublications.forEach(pub => {
    if (pub.track) subscribed(pub.track);
  }));
  room.on?.(RoomEvent.TrackSubscribed, subscribed);
  let ended = false;
  let recoveryStart: number | null = null;
  let recoveryMs = 0;
  let recoveries = 0;
  let lastRecoveryReport = -Infinity;
  let sequence = 0;
  let interval = 0;

  async function send(when: When) {
    const now = performance.now();
    const seq = ++sequence;
    const metrics = {
      channelId, when, attemptId, firstSubscriptionMs, joinMs, tokenMs: join?.tokenMs, recoveries,
      recoveryMs: recoveryMs + (recoveryStart === null ? 0 : now - recoveryStart),
      screenAudio: !!room.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio),
      glitch: outputGlitchMs(), ...noiseReport(),
    };
    // A report crossing an ICE restart is not a valid baseline for the new connection.
    const current = interval;
    try {
      const { pub, sub } = transports(room);
      const [publishing, subscribing] = await Promise.all([collect(pub), collect(sub)]);
      if (current !== interval || seq !== sequence || recoveryStart !== null) return deliver(metrics, epoch);
      const incoming = (sub ? subscribing : publishing).filter(s => s.type === 'inbound-rtp' && (s.kind ?? s.mediaType) === 'audio');
      const audio = (type: string) => publishing.filter(s => s.type === type && (s.kind ?? s.mediaType) === 'audio');
      const losses: number[] = [], jitters: number[] = [];
      let samples = 0, concealed = 0, delay = 0, emitted = 0;
      for (const s of incoming) {
        const prev = before.get(s.id);
        const lost = delta(s, prev, 'packetsLost');
        const got = delta(s, prev, 'packetsReceived');
        if (lost !== undefined && got !== undefined && lost + got > 0) losses.push(lost / (lost + got) * 100);
        if (got && typeof s.jitter === 'number') jitters.push(s.jitter * 1000);
        const hidden = delta(s, prev, 'concealedSamples');
        const total = delta(s, prev, 'totalSamplesReceived');
        const buffer = delta(s, prev, 'jitterBufferDelay');
        const count = delta(s, prev, 'jitterBufferEmittedCount');
        if (total && hidden !== undefined && hidden <= total) { samples += total; concealed += hidden; }
        if (count && buffer !== undefined) { delay += buffer; emitted += count; }
      }
      before.clear();
      for (const s of incoming) before.set(s.id, s);
      return deliver({
        ...metrics, ...transportOf(subscribing.length ? subscribing : publishing),
        lossIn: mean(losses), lossInWorst: worst(losses), jitter: mean(jitters), jitterWorst: worst(jitters),
        lossOut: outgoingLoss(audio('outbound-rtp'), audio('remote-inbound-rtp')),
        concealed: samples ? round(100 * concealed / samples) : undefined,
        bufferMs: emitted ? round(1000 * delay / emitted) : undefined,
      }, epoch);
    } catch {
      return deliver(metrics, epoch);
    }
  }

  function stateChanged(state: ConnectionState) {
    if (state === ConnectionState.Reconnecting || state === ConnectionState.SignalReconnecting) {
      if (recoveryStart === null) {
        recoveries++;
        recoveryStart = performance.now();
        interval++;
        before.clear();
      }
    } else if (state === ConnectionState.Connected && recoveryStart !== null) {
      const now = performance.now();
      recoveryMs += now - recoveryStart;
      recoveryStart = null;
      // Collapse flapping into the cumulative counters. Do not exhaust the API's rate limit.
      if (now - lastRecoveryReport >= 15_000) {
        lastRecoveryReport = now;
        void send('recovered').catch(() => {});
      }
    }
  }
  room.on?.(RoomEvent.ConnectionStateChanged, stateChanged);
  const timer = setInterval(() => { void send('tick').catch(() => {}); }, 60_000);
  async function finish(when: 'leave' | 'drop') {
    if (ended) return;
    ended = true;
    clearInterval(timer);
    room.off?.(RoomEvent.ConnectionStateChanged, stateChanged);
    room.off?.(RoomEvent.TrackSubscribed, subscribed);
    await send(when).catch(() => {});
  }
  return { stop: () => finish('leave'), drop: () => { void finish('drop'); } };
}
