import { useCallback, useEffect, useRef, useState } from 'react';
import { Track } from 'livekit-client';
import { getCallOutputContext } from './output';
import { useCallBackground } from './background';
import { keyLabel } from '../prefs';
import { Label, ListBox, Select } from '@heroui/react';
import { ChevronDownIcon } from '@heroicons/react/24/solid';
import { useT, type Key } from '../i18n';
import { useStore } from '../store';
import { Row, Secondary, Primary, fieldLabel } from '../ui/settings';
import { deviceChoice, refreshDevices, setPreferredDevice, useDeviceInventory, type AudioDeviceKind, type DeviceChoice } from './devices';
import { MicTestFailure, runMicTest, supportsMicTest, supportsOutputSelection, type MicTestError } from './micTest';

const ERROR: Record<MicTestError, Key> = {
  unsupported: 'voice.micTest.unsupported',
  denied: 'voice.micTest.denied',
  missing: 'voice.micTest.missing',
  capture: 'voice.micTest.captureError',
  output: 'voice.micTest.outputError',
  play: 'voice.micTest.playError',
  noise: 'voice.micTest.noiseError',
};

export type TestMeter = React.RefObject<((db: number) => void) | null>;
type Phase = 'idle' | 'requesting' | 'running';

type MediaDevicesWithOutput = MediaDevices & { selectAudioOutput?: () => Promise<MediaDeviceInfo> };

export function VoiceDevices({ testMeter, inputVolume, outputVolume }: {
  testMeter?: TestMeter;
  inputVolume?: React.ReactNode;
  outputVolume?: React.ReactNode;
}) {
  const { t } = useT();
  const callActive = useStore((s) => s.voiceStatus !== 'idle');
  const noise = useStore((s) => s.voicePrefs.noise);
  const devices = useDeviceInventory();
  const canSelectOutput = supportsOutputSelection();
  const input = deviceChoice(devices, 'audioinput');
  const output = deviceChoice(devices, 'audiooutput', canSelectOutput);
  const [phase, setPhase] = useState<Phase>('idle');
  const [raw, setRaw] = useState<number>();
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<MicTestError | null>(null);
  const [choosingOutput, setChoosingOutput] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const media = navigator.mediaDevices as MediaDevicesWithOutput | undefined;
  const canTest = supportsMicTest();

  const cancel = useCallback(() => {
    operation.current?.abort();
    operation.current = null;
    setLevel(0);
    setRaw(undefined);
    setError(null);
    setPhase('idle');
    testMeter?.current?.(-100);
  }, [testMeter]);

  useEffect(() => {
    mounted.current = true;
    // Stop synchronously when the app starts joining a call, before the call can acquire its microphone.
    const unsubscribe = useStore.subscribe((s, prev) => {
      if (s.voiceStatus !== 'idle' && prev.voiceStatus === 'idle') cancel();
    });
    const onPageHide = () => cancel();
    window.addEventListener('pagehide', onPageHide);
    return () => {
      mounted.current = false;
      operation.current?.abort();
      operation.current = null;
      window.removeEventListener('pagehide', onPageHide);
      unsubscribe();
    };
  }, [cancel]);

  const pick = (kind: AudioDeviceKind, id: string) => {
    cancel();
    void setPreferredDevice(kind, id);
  };

  const chooseOutput = async () => {
    if (!media?.selectAudioOutput) return;
    cancel();
    setChoosingOutput(true);
    try {
      const picked = await media.selectAudioOutput();
      if (mounted.current) {
        void refreshDevices();
        pick('audiooutput', picked.deviceId);
      }
    } catch {
      if (mounted.current) setError('output');
    } finally {
      if (mounted.current) setChoosingOutput(false);
    }
  };

  const start = async () => {
    if (useStore.getState().voiceStatus !== 'idle' || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setError(null);
    setPhase('requesting');
    try {
      await runMicTest({
        inputId: input.current,
        outputId: output.current,
        noise,
        signal: controller.signal,
        onStarted: () => {
          setPhase('running');
          void refreshDevices();
        },
        onLevel: (processed, raw) => {
          setLevel(processed);
          setRaw(raw);
          const inputLevel = raw ?? processed;
          testMeter?.current?.(inputLevel > 0 ? inputLevel * 0.6 - 60 : -100);
        },
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      testMeter?.current?.(-100);
      void refreshDevices();
      setError(err instanceof MicTestFailure ? err.reason : 'capture');
      setLevel(0);
      setRaw(undefined);
      setPhase('idle');
    } finally {
      if (operation.current === controller) operation.current = null;
    }
  };

  // Switching the noise mode while the test runs restarts it, so the difference is heard, not remembered.
  const startRef = useRef(start);
  useEffect(() => {
    startRef.current = start;
  });
  const noiseRef = useRef(noise);
  useEffect(() => {
    if (noiseRef.current === noise) return;
    noiseRef.current = noise;
    const restart = Boolean(operation.current);
    cancel();
    if (!restart) return;
    void startRef.current();
  }, [noise, cancel]);

  const button: Record<Phase, Key> = {
    idle: 'voice.micTest.start',
    requesting: 'voice.settings.cancel',
    running: 'voice.micTest.stop',
  };
  const messages: Record<Phase, Key> = {
    idle: 'voice.micTest.hint',
    requesting: 'voice.micTest.requesting',
    running: 'voice.micTest.running',
  };
  const status = error ? ERROR[error] : canTest ? messages[phase] : ERROR.unsupported;

  return (
    <>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-5 max-md:px-4 max-md:pt-3 md:gap-6">
        <div className="flex min-w-0 flex-col gap-4">
          <DeviceSelect
            title={t('voice.devices.input')}
            device={input}
            onChange={(id) => pick('audioinput', id)}
          />
          {inputVolume}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <DeviceSelect
            title={t('voice.devices.output')}
            device={output}
            onChange={(id) => pick('audiooutput', id)}
            disabled={!canSelectOutput || choosingOutput}
          />
          {outputVolume}
        </div>
      </div>
      {canSelectOutput && media?.selectAudioOutput && (
        <Row title={t('voice.devices.grant')}>
          <Secondary onPress={chooseOutput} isPending={choosingOutput}>{t('voice.devices.choose')}</Secondary>
        </Row>
      )}
      <div className="flex flex-col gap-2 border-b border-white/[0.07] pb-6 pt-5 max-md:px-4">
        {callActive ? <InCallLevel /> : (
          <>
            <h3 className="text-[15px] font-medium">{t('voice.micTest.title')}</h3>
            <div className="flex items-center gap-3">
              <Primary onPress={phase === 'idle' ? start : cancel} isDisabled={!canTest || choosingOutput || input.pending || output.pending}
                className="h-10! min-w-28 shrink-0 whitespace-nowrap max-md:w-auto! max-md:px-3! max-md:text-[14px]!">
                {t(button[phase])}
              </Primary>
              <div className="min-w-0 flex-1 text-xs text-muted">
                {raw !== undefined && <><span>{t('shell.audio.input')}</span><LevelRuler level={raw} label={t('shell.audio.input')} /></>}
                {raw !== undefined && <span>{t('shell.audio.processed')}</span>}
                <LevelRuler level={level} label={t('shell.audio.processed')} />
              </div>
            </div>
            <p role="status" className={`text-[13px] ${error ? 'text-danger' : 'text-muted'}`}>{t(status)}</p>
          </>
        )}
      </div>
    </>
  );
}

const METER_SEGMENTS = 40;

function LevelRuler({ level, label }: { level: number; label: string }) {
  const active = Math.round(level / 100 * METER_SEGMENTS);
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={level}
      className="grid w-full min-w-0 grid-cols-[repeat(40,minmax(0,1fr))] gap-px md:gap-[3px]">
      {Array.from({ length: METER_SEGMENTS }, (_, i) => (
        <span key={i} aria-hidden="true" className={`h-6 rounded-full ${i < active ? 'bg-[#ededef]' : 'bg-white/[0.11]'}`} />
      ))}
    </div>
  );
}

function DeviceSelect({ title, device, disabled, onChange }: {
  title: string;
  device: DeviceChoice;
  disabled?: boolean;
  onChange: (deviceId: string) => void;
}) {
  const { current, options } = device;
  const listed = options.some((option) => option.id === current);
  const items = listed ? options : [...options, { id: current, name: device.label }];

  return (
    <div className="min-w-0">
      <span className={fieldLabel}>{title}</span>
      <Select
        aria-label={title}
        className="w-full min-w-0"
        isDisabled={disabled || device.pending}
        value={current}
        variant="secondary"
        onChange={(key) => {
          if (typeof key === 'string' && key !== current) onChange(key);
        }}
      >
        <Select.Trigger className="flex h-10! min-h-10 w-full min-w-0 items-center justify-between! gap-2 rounded-full! border border-white/[0.07] px-4!">
          <Select.Value title={device.label} className="min-w-0 flex-1 truncate text-left text-[14px]" />
          <ChevronDownIcon className="size-4 shrink-0 text-muted" aria-hidden="true" />
        </Select.Trigger>
        <Select.Popover className="max-w-[min(24rem,90vw)]">
          <ListBox items={items} disabledKeys={listed ? [] : [current]} className="gap-0.5 p-2">
            {({ id, name }) => (
              <ListBox.Item id={id} textValue={name} className="min-h-9 rounded-surface px-3 py-2">
                <Label className="min-w-0 flex-1 wrap-anywhere">{name}</Label>
                <ListBox.ItemIndicator />
              </ListBox.Item>
            )}
          </ListBox>
        </Select.Popover>
      </Select>
      <DeviceHint device={device} onChange={onChange} />
    </div>
  );
}

export function DeviceHint({ device, onChange }: { device: DeviceChoice; onChange: (id: string) => void }) {
  const { t } = useT();
  const { active, issue, canReset, current, pending } = device;
  const retry = issue === 'voice.devices.failed' || (issue === 'voice.devices.denied' && !canReset);
  const restore = !issue && active && current !== 'default';
  if (!issue && !active) return null;
  return (
    <div className="mt-1 wrap-anywhere text-[13px] text-muted">
      <div role="status">
        {issue && <p className={device.missing ? 'text-warning' : undefined}>{t(issue)}</p>}
        {active && <p>{t('shell.audio.active', { name: active })}</p>}
      </div>
      {(canReset || retry || restore) && (
        <button type="button" className="min-h-8 rounded px-1 text-left text-foreground underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-focus"
          disabled={pending} onClick={() => retry ? void refreshDevices() : onChange(restore ? current : 'default')}>
          {t(retry ? 'voice.devices.refresh' : restore ? 'voice.devices.useSaved' : 'voice.devices.useDefault')}
        </button>
      )}
    </div>
  );
}

/** Read the post-processor track. Never acquire a second microphone, create an output
 * context, turn on a muted track, or route microphone audio back to the speakers. */
export function InCallLevel() {
  const { t } = useT();
  const room = useStore((s) => s.room);
  const connected = useStore((s) => s.voiceStatus === 'connected');
  const muted = useStore((s) => s.muted);
  const deafened = useStore((s) => s.deafened);
  const pushKey = useStore((s) => s.voicePrefs.ptt && !s.pttDown ? s.voicePrefs.pttKey : null);
  const zero = useStore((s) => s.voicePrefs.inputVolume === 0);
  const background = useCallBackground();
  const [reading, setReading] = useState<{ level: number; hint: Key }>({ level: 0, hint: 'voice.micTest.noTrack' });
  const blocked: Key | null = !connected ? 'voice.quality.connecting' : deafened ? 'voice.micTest.deafened'
    : muted ? 'voice.micTest.muted' : pushKey ? 'voice.micTest.ptt' : zero ? 'voice.micTest.volumeZero' : null;
  useEffect(() => {
    if (background || blocked || !room) return;
    let input: MediaStreamTrack | undefined;
    let source: MediaStreamAudioSourceNode | undefined;
    let analyser: AnalyserNode | undefined;
    let last = performance.now();
    const samples = new Float32Array(1024);
    const update = (level: number, hint: Key) => {
      setReading((previous) => previous.level === level && previous.hint === hint ? previous : { level, hint });
    };
    const cleanup = () => {
      source?.disconnect();
      source = undefined;
      analyser?.disconnect();
      analyser = undefined;
    };
    const read = () => {
      const pub = room.localParticipant.getTrackPublication?.(Track.Source.Microphone);
      const track = pub?.track;
      const media = track?.sender?.track ?? track?.mediaStreamTrack;
      const context = getCallOutputContext();
      if (media !== input && !track?.isMuted && !pub?.isMuted) {
        cleanup();
        input = media;
        last = performance.now();
        if (context && media?.readyState === 'live') {
          try {
            source = context.createMediaStreamSource(new MediaStream([media]));
            analyser = context.createAnalyser();
            analyser.fftSize = samples.length;
            source.connect(analyser);
          } catch {
            cleanup();
          }
        }
      }
      if (!media || media.readyState !== 'live' || track?.isMuted || pub?.isMuted) {
        cleanup();
        input = undefined;
        return update(0, 'voice.micTest.noTrack');
      }
      if (!analyser || context?.state !== 'running') return update(0, 'voice.micTest.noMeter');
      let sum = 0;
      if (media.enabled && !media.muted) {
        analyser.getFloatTimeDomainData(samples);
        for (const sample of samples) sum += sample * sample;
      }
      const db = 10 * Math.log10(sum / samples.length || 1e-12);
      const level = Math.round(Math.max(0, Math.min(100, (db + 60) * (100 / 60))));
      if (level > 0) last = performance.now();
      update(level, performance.now() - last >= 3000 ? 'voice.micTest.noInput' : 'voice.micTest.speak');
    };
    read();
    const timer = window.setInterval(read, 100);
    return () => { clearInterval(timer); cleanup(); };
  }, [room, blocked, background]);

  const label = t('voice.micTest.live');
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[15px] font-medium">{label}</span>
      <LevelRuler level={blocked || background ? 0 : reading.level} label={label} />
      <p role="status" className="text-[13px] text-muted">{t(blocked ?? reading.hint, { key: pushKey ? keyLabel(pushKey) : '' })}</p>
    </div>
  );
}
