import { useStore } from '../store';
import { useT } from '../i18n';
import { CallDuration } from './CallDuration';
import { joinVoice } from './voice';
import { deviceChoice, setPreferredDevice, useDeviceInventory } from './devices';
import { supportsOutputSelection } from './micTest';

export function RecoveryStatus({ compact = false }: { compact?: boolean }) {
  const { t } = useT();
  const recovery = useStore((s) => s.voiceRecovery);
  const since = useStore((s) => s.recoveryStartedAt);
  if (!recovery) return null;
  return (
    <span className="text-warning">
      <span role="status">{t(compact ? 'voice.recovery.short' : recovery === 'media' ? 'voice.recovery.media' : 'voice.recovery.signal')}</span>
      {!compact && since && <span aria-hidden className="ml-1 tabular-nums"><CallDuration since={since} /></span>}
    </span>
  );
}

/** Shown only after both the SDK and the bounded application retry have finished. */
export function RetryCall() {
  const { t } = useT();
  const id = useStore((s) => s.retryVoiceId);
  if (!id) return null;
  return (
    <div className="shrink-0 rounded-card bg-warning/10 px-3 py-2 text-sm">
      <p role="status" className="text-warning">{t('voice.recovery.lost')}</p>
      <div className="flex flex-wrap gap-3">
        <button className="min-h-9 font-medium" onClick={() => joinVoice(id, { reconnect: true })}>{t('voice.recovery.retry')}</button>
        <button className="min-h-9 text-muted" onClick={() => useStore.setState({ retryVoiceId: null })}>{t('voice.recovery.dismiss')}</button>
      </div>
    </div>
  );
}

/** Keep an explicit selection on disconnect. An SDK or OS fallback is visible, never persisted
 * as the user's choice. Handle one missing route at a time so which one changes is unambiguous. */
export function DeviceRecovery() {
  const { t } = useT();
  const enabled = useStore((s) => !!s.room && s.voiceStatus === 'connected' && !s.voiceRecovery);
  const devices = useDeviceInventory(enabled);
  if (!enabled || !devices.devices) return null;
  for (const kind of ['audioinput', 'audiooutput'] as const) {
    const device = deviceChoice(devices, kind, kind === 'audioinput' || supportsOutputSelection());
    const { issue, current, active, missing } = device;
    if (current === 'default' || (!missing && (!active || issue))) continue;
    const title = t(kind === 'audioinput' ? 'voice.devices.input' : 'voice.devices.output');
    const text = missing ? t('voice.devices.notFound', { device: title, name: device.label })
      : t('voice.devices.different', { device: title, name: active ?? '' });
    return (
      <div className="shrink-0 rounded-card bg-warning/10 px-3 py-1 text-[13px]">
        <div role="status" className="text-warning">
          <p className="truncate" title={text}>{text}</p>
          {missing && active && <p className="truncate" title={active}>{t('shell.audio.active', { name: active })}</p>}
        </div>
        <button type="button" className="min-h-8 rounded underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-focus"
          disabled={device.pending} onClick={() => void setPreferredDevice(kind, missing ? 'default' : current)}>
          {t(missing ? 'voice.devices.useDefault' : 'voice.devices.useSaved')}
        </button>
      </div>
    );
  }
  return null;
}
