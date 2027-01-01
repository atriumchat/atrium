import { useState } from 'react';
import { Button, Label, Popover, Switch } from '@heroui/react';
import { useStore } from '../store';
import { callDiagnosticId } from './report';
import { resumeCallOutput, usePlaybackIssue } from './output';
import { setBypass } from './voice';
import { pathLabel, useBadConnection, type CallStats } from './stats';
import { RefreshIcon, SignalIcon, XIcon } from '../ui/icons';
import { localeOf, useT } from '../i18n';

const QUALITY = {
  good: { bars: 3, color: 'text-success', label: 'voice.quality.good' },
  fair: { bars: 2, color: 'text-warning', label: 'voice.quality.fair' },
  bad: { bars: 1, color: 'text-danger', label: 'voice.quality.bad' },
  unknown: { bars: 0, color: 'text-muted', label: 'voice.quality.unknown' },
} as const;

/** Never show a full signal until the call has a fresh quality measurement. */
export function ConnectionSignal({ stats, connected }: { stats: CallStats | null; connected: boolean }) {
  const { t } = useT();
  if (!connected) return <RefreshIcon size={18} className="shrink-0 text-warning" />;
  const quality = QUALITY[stats?.quality ?? 'unknown'];
  return <SignalIcon size={18} bars={quality.bars} role="img" aria-label={t(quality.label)} className={`shrink-0 ${quality.color}`} />;
}

/** The signal bars open the call's connection measurements and the Anti-lag switch. */
export function CallQuality({ stats, connected }: { stats: CallStats | null; connected: boolean }) {
  const { t, lang } = useT();
  const recovery = useStore((s) => s.voiceRecovery);
  const room = useStore((s) => s.room);
  if (recovery) {
    connected = false;
    stats = null;
  }
  const quality = QUALITY[stats?.quality ?? 'unknown'];
  const summary = recovery ? t(recovery === 'signal' ? 'voice.recovery.signal' : 'voice.recovery.media')
    : connected ? t(quality.label) : t('voice.quality.connecting');
  const { lossIn, lossOut } = connected && stats ? stats : {};
  const percent = (value: number) => new Intl.NumberFormat(localeOf(lang), { style: 'percent', maximumFractionDigits: 1 }).format(value / 100);
  return (
    <Popover>
      <Popover.Trigger
        aria-label={t('voice.quality.label')}
        aria-description={summary}
        title={`${t('voice.quality.label')} · ${summary}`}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full outline-none hover:bg-white/10 data-[focus-visible=true]:ring-2 data-[focus-visible=true]:ring-focus"
      >
        <ConnectionSignal stats={stats} connected={connected} />
      </Popover.Trigger>
      <Popover.Content placement="top start" className="w-72">
        <Popover.Dialog aria-label={t('voice.quality.label')} className="p-5">
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-[15px] font-medium">{t('voice.ping')}</span>
            <span className="text-[15px] font-medium tabular-nums">{stats?.rtt !== undefined ? t('voice.ms', { value: stats.rtt }) : '—'}</span>
          </div>
          <p className={`text-[13px] ${connected ? quality.color : 'text-warning'}`}>{summary}</p>
          {connected && stats?.path && <p className="mt-1 text-[13px] text-muted">{pathLabel(stats.path)}</p>}
          {(lossIn !== undefined || lossOut !== undefined) && (
            <div className="mt-3 border-t-[0.5px] border-separator pt-3">
              <h3 className="text-[14px] font-medium">{t('voice.quality.loss')}</h3>
              <dl className="mt-1 space-y-0.5 text-[13px]">
                {lossIn !== undefined && (
                  <div className="flex justify-between gap-3">
                    <dt>{t('voice.quality.lossIn')}</dt>
                    <dd className="tabular-nums">{percent(lossIn)}</dd>
                  </div>
                )}
                {lossOut !== undefined && (
                  <div className="flex justify-between gap-3">
                    <dt>{t('voice.quality.lossOut')}</dt>
                    <dd className="tabular-nums">{percent(lossOut)}</dd>
                  </div>
                )}
              </dl>
              <p className="mt-1 text-[13px] leading-snug text-muted">{t('voice.quality.lossHint')}</p>
            </div>
          )}
          {room && <p className="mt-2 select-text text-[13px] text-muted">{t('voice.quality.id')} <code>{callDiagnosticId(room)}</code></p>}
          <div className="mt-3 border-t-[0.5px] border-separator pt-3">
            <BypassSwitch />
          </div>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}

/** Relay-only mode: every call goes only through our relay on 443, the path that holds on the most restrictive networks. */
export function BypassSwitch() {
  const { t } = useT();
  const on = useStore((s) => s.serverRelayOnly || s.voicePrefs.relayOnly);
  const forced = useStore((s) => s.serverRelayOnly);
  const sharing = useStore((s) => s.screenSharing);
  const busy = useStore((s) => s.routePending);
  const blocked = useStore((s) => s.voiceStatus === 'connecting' || !!s.voiceRecovery || s.screenSharing);
  return (
    <Switch
      className="w-full"
      isSelected={on}
      isDisabled={forced || busy || blocked}
      onChange={(value) => void setBypass(value)}
    >
      <Switch.Content className="flex w-full items-center justify-between gap-3">
        <span className="min-w-0">
          <Label className="text-[14px] font-medium max-md:text-[16px] max-md:font-normal">{t('voice.antiLag')}</Label>
          <span className="block text-[13px] leading-snug text-muted">
            {forced ? t('voice.antiLag.forced') : busy ? t('voice.route.checking') : sharing ? t('voice.route.stopShare') : t('voice.antiLag.hint')}
          </span>
        </span>
        {/* Off, the track is a white tint: graphite would vanish in the phone's graphite cards. */}
        <Switch.Control className="shrink-0 [--switch-control-bg:rgb(255_255_255/0.16)]">
          <Switch.Thumb />
        </Switch.Control>
      </Switch.Content>
    </Switch>
  );
}

/**
 * Offered when the call has stayed bad for a few seconds and anti-lag is off: one tap to switch it on.
 * Closing it hides it until the next call.
 */
export function BypassHint({ stats }: { stats: CallStats | null }) {
  const { t } = useT();
  const bad = useBadConnection(stats);
  const room = useStore((s) => s.room);
  const playback = usePlaybackIssue();
  const deafened = useStore((s) => s.deafened);
  const recovering = useStore((s) => !!s.voiceRecovery);
  const on = useStore((s) => s.serverRelayOnly || s.voicePrefs.relayOnly);
  const joinedAt = useStore((s) => s.joinedAt);
  const [dismissedFor, setDismissedFor] = useState<number | null>(null);
  const busy = useStore((s) => s.routePending);
  const blocked = useStore((s) => s.voiceStatus === 'connecting' || !!s.voiceRecovery || s.screenSharing);
  if (playback && room && !deafened && !recovering) {
    return (
      <div role="status" className="mt-2 flex flex-wrap items-center gap-2 rounded-card bg-warning/10 p-2 text-[13px] text-warning">
        <span className="min-w-0 flex-1">{t(playback === 'interrupted' ? 'voice.output.interrupted' : 'voice.output.underrun')}</span>
        {playback === 'interrupted' && <button className="min-h-8 font-medium underline" onClick={() => resumeCallOutput(room)}>{t('voice.output.resume')}</button>}
      </div>
    );
  }
  if (!bad || on || blocked || dismissedFor === joinedAt) return null;
  return (
    <div className="mt-2 flex items-center gap-2 rounded-card bg-danger/10 py-1.5 pl-3 pr-1.5">
      <span className="min-w-0 flex-1 text-[13px] leading-snug text-danger">{t('voice.quality.bad')}</span>
      <Button
        size="sm"
        isPending={busy}
        onPress={() => void setBypass(true)}
        className="h-8 shrink-0 rounded-full px-3 text-[13px] [--button-bg:white] [--button-bg-hover:#e7e7ea] [--button-fg:#0b0b0c]"
      >
        {t('voice.antiLag.enable')}
      </Button>
      <button onClick={() => setDismissedFor(joinedAt)} aria-label={t('voice.notNow')} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted hover:text-foreground">
        <XIcon size={14} />
      </button>
    </div>
  );
}
