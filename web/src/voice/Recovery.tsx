import { useStore } from '../store';
import { useT } from '../i18n';
import { CallDuration } from './CallDuration';
import { joinVoice } from './voice';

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
