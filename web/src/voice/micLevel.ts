import { showError } from '../store';
import { t } from '../i18n';
import { getPreferredDevice } from './devices';

/**
 * The microphone's loudness in dBFS, read from a capture of our own that no processor and no mute touches: the settings'
 * meter and the sensitivity gate both listen to it, so the gate can tell a voice is back while the call's own
 * track is being held silent. One capture is shared by everyone who listens, and it ends with the last of them.
 */

type Listener = (db: number) => void;

const listeners = new Set<Listener>();
const observers = new Set<Listener>();

/** Settings can show the gate's existing signal without keeping a second capture alive. */
export function observeMicLevel(listener: Listener) {
  observers.add(listener);
  return () => { observers.delete(listener); };
}
let running: { stop: () => void; device: string | undefined } | null = null;
let starting: { device?: string } | null = null;

export function watchMic(listener: Listener): () => void {
  listeners.add(listener);
  if (!running && !starting) void start();
  return () => {
    listeners.delete(listener);
    if (!listeners.size) stop();
  };
}

/** Only a confirmed device change in this tab can move the gate. Also retry a failed start. */
export function refreshMicLevel() {
  if (!listeners.size) return;
  const device = getPreferredDevice('audioinput');
  if ((starting && starting.device === device) || (running && running.device === device)) return;
  stop();
  void start();
}

function stop() {
  starting = null;
  running?.stop();
  running = null;
  for (const observer of observers) observer(-100);
}

async function start() {
  // Invalidate only the previous attempt. A stopped meter must be startable again.
  const device = getPreferredDevice('audioinput');
  const ticket = { device };
  starting = ticket;
  let stream: MediaStream;
  try {
    // Echo cancelled like what goes into the call, so the people you hear don't count as you speaking; no suppression
    // and no gain control, so the numbers are the microphone's own.
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: device ? { exact: device } : undefined, echoCancellation: true, noiseSuppression: false, autoGainControl: false },
    });
  } catch {
    if (ticket === starting) {
      starting = null;
      showError(t('voice.err.meter'));
    }
    return;
  }
  if (ticket !== starting || !listeners.size) {
    stream.getTracks().forEach((track) => track.stop());
    return;
  }
  starting = null;
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode;
  let analyser: AnalyserNode;
  try {
    context = new AudioContext();
    source = context.createMediaStreamSource(stream);
    analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
  } catch {
    stream.getTracks().forEach((track) => track.stop());
    void context?.close().catch(() => undefined);
    showError(t('voice.err.meter'));
    return;
  }
  const meter = context;
  // Recover an interrupted meter after sleep or an output change without reopening the mic.
  const resume = () => {
    if (meter.state !== 'running' && meter.state !== 'closed') void meter.resume().catch(() => undefined);
  };
  meter.addEventListener('statechange', resume);
  resume();
  const samples = new Float32Array(analyser.fftSize);
  const timer = window.setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    const db = Math.max(-100, 10 * Math.log10(sum / samples.length));
    for (const listener of listeners) listener(db);
    for (const listener of observers) listener(db);
  }, 25);
  const input = stream.getAudioTracks()[0];
  const ended = () => {
    stop();
    showError(t('voice.err.meter'));
  };
  input?.addEventListener('ended', ended);
  running = {
    device,
    stop: () => {
      input?.removeEventListener('ended', ended);
      window.clearInterval(timer);
      source.disconnect();
      stream.getTracks().forEach((track) => track.stop());
      meter.removeEventListener('statechange', resume);
      void meter.close().catch(() => undefined);
    },
  };
}
