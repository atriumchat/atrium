import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@heroui/react';
import { StartAudio } from '@livekit/components-react';
import { Track } from 'livekit-client';
import { dmTitle, useStore } from '../store';
import { declineCall, ringAgain } from '../socket';
import { joinVoice } from './voice';
import { useCallBackground } from './background';
import { useRoomSwitch } from './roomSwitch';
import { startRing } from './sounds';
import { desktop } from '../desktop';
import type { CallState, Dm } from '../types';
import { Avatar } from '../ui/Avatar';
import { BubbleCloud, BubblePair, BubblePeanut } from './Bubbles';
import { DmAvatar } from '../ui/DmAvatar';
import { CallDuration } from './CallDuration';
import { useIsMobile, useMediaQuery } from '../hooks';
import { MediaStage, useLiveVideo } from './VoiceView';
import { CallControls } from './CallControls';
import { PhoneArrowUpRightIcon } from '@heroicons/react/24/solid';
import { PhoneDownIcon, PhoneIcon, RefreshIcon, VideoIcon } from '../ui/icons';
import { t as tr, useT } from '../i18n';

/**
 * Phone and camera buttons in a DM/group header. On a computer the call is the white pill with its name (from Webex),
 * the camera a quiet icon beside it; on a phone both are icons. Hidden once you're in that call.
 */
export function CallButtons({ dm }: { dm: Dm }) {
  const { t } = useT();
  const inThisCall = useStore((s) => s.voiceChannelId === dm.id);
  const live = useStore((s) => !!s.calls[dm.id]);
  const incoming = useStore((s) => !!s.me && !!s.calls[dm.id]?.ringing.includes(s.me.id));
  if (inThisCall || incoming) return null;
  const label = t('voice.call.start');
  const cameraLabel = t(live ? 'voice.call.joinVideo' : 'voice.call.video');
  const camera = <button type="button" className="header-action" aria-label={cameraLabel} title={cameraLabel} onClick={() => joinVoice(dm.id, { video: true })}><VideoIcon /></button>;
  if (live) return camera;
  return (
    <>
      <button
        onClick={() => joinVoice(dm.id)}
        aria-label={label}
        className="mr-1 hidden h-(--app-header-control) items-center gap-2 whitespace-nowrap rounded-full bg-[#f2f2f4] px-(--app-radius-control-sm) text-[15px] font-medium text-[#0c0c0e] transition-colors hover:bg-white @min-[38rem]/chat-header:flex"
      >
        <PhoneIcon size={16} />
        {label}
      </button>
      <button type="button" className="header-action @min-[38rem]/chat-header:hidden!" aria-label={label} title={label} onClick={() => joinVoice(dm.id)}><PhoneIcon /></button>
      {camera}
    </>
  );
}

/** The call area across the top of a DM or group chat: everyone's avatars in circles, or video once someone turns it on. */
export function DmCallPanel({ dm }: { dm: Dm }) {
  const { t } = useT();
  const call = useStore((s) => s.calls[dm.id]);
  const mine = useStore((s) => s.voiceChannelId === dm.id);
  const connected = useStore((s) => s.voiceChannelId === dm.id && s.voiceStatus === 'connected' && s.room !== null);
  const meId = useStore((s) => s.me?.id);
  if (!mine && (!call || (meId && call.ringing.includes(meId)))) return null;

  return (
    <section aria-label={t('voice.call.title')} className="relative flex shrink-0 flex-col">
      {connected ? <LiveCall dm={dm} call={call} /> : <CallPreview dm={dm} call={call} connecting={mine} />}
    </section>
  );
}

function LiveCall({ dm, call }: { dm: Dm; call: CallState | undefined }) {
  const { t } = useT();
  const live = useLiveVideo([Track.Source.Camera, Track.Source.ScreenShare]);
  const cameraPending = useStore((s) => s.cameraPending);
  // Your tile shows up the moment you switch the camera on, loading until the video arrives.
  const media = live.length > 0 || cameraPending ? [true] : [];
  const alone = (call?.participants.length ?? 1) <= 1;
  const ringing = (call?.ringing.length ?? 0) > 0;
  const missing = dm.members.some((id) => !call?.participants.some((p) => p.userId === id));
  const isMobile = useIsMobile();
  // Tiles, as in a room, once someone else is in or anyone shows video; on a computer that's the rule, on a phone
  // only for video. Waiting for an answer stays bubbles: they show who's being rung.
  const tiles = media.length > 0 || (!isMobile && !alone);

  const controls = (viewActions?: ReactNode, fullscreen?: boolean) => (
    <>
      {/* Call state is separate from the measured connection quality. */}
      {!fullscreen && <div className="flex items-center justify-center gap-3 pt-3 text-[13px]">
        <CallStatus tone={alone && !ringing ? 'idle' : alone ? 'ringing' : 'live'}>
          {alone && ringing ? t('voice.call.ringing') : alone ? t('voice.call.noAnswer') : <>{t('voice.call.title')} · <CallDuration /></>}
        </CallStatus>
        {missing && !ringing && (
          <button onClick={() => ringAgain(dm.id)} className="rounded-full bg-white/10 px-3 py-1 font-medium text-foreground hover:bg-white/20">
            {dm.kind === 'group' ? t('voice.call.ringOthers') : t('voice.call.ringAgain')}
          </button>
        )}
      </div>}
      <CallControls viewActions={viewActions} fullscreen={fullscreen} />
    </>
  );

  return (
    <div className={`flex flex-col ${tiles ? (media.length > 0 ? 'h-[clamp(10rem,100dvh-15rem,min(66dvh,600px))] pt-4' : 'h-[min(50vh,440px)] pt-4') : ''}`}>
      <MediaStage
        fallback={tiles ? undefined : <CallBubbles dm={dm} call={call} live />}
        renderControls={controls}
      />
      <StartAudio
        label={t('voice.audio.enable')}
        className="absolute left-1/2 top-2 -translate-x-1/2 rounded-full bg-accent px-5 py-2 text-[14px] font-medium text-accent-foreground"
      />
    </div>
  );
}

function CallStatus({ tone, children }: { tone: 'live' | 'ringing' | 'connecting' | 'idle'; children: ReactNode }) {
  const color = tone === 'idle' ? 'text-muted' : tone === 'connecting' ? 'text-warning' : 'text-success';
  return (
    <span className={`flex items-center gap-1.5 font-medium tabular-nums ${color}`}>
      {tone === 'ringing' ? <PhoneArrowUpRightIcon className="size-4" aria-hidden="true" />
        : tone === 'connecting' ? <RefreshIcon size={16} />
        : tone === 'idle' ? <PhoneDownIcon size={16} /> : <PhoneIcon size={16} />}
      {children}
    </span>
  );
}

function CallPreview({ dm, call, connecting }: { dm: Dm; call: CallState | undefined; connecting: boolean }) {
  const { t } = useT();

  return (
    <div className="flex flex-col items-center pb-5">
      <CallBubbles dm={dm} call={call} live={false} />
      <div className="pb-4 text-[13px]">
        <CallStatus tone={connecting ? 'connecting' : 'live'}>
          {connecting ? t('voice.call.connecting') : <>{t('voice.call.ongoing')} · <CallDuration since={call?.startedAt} /></>}
        </CallStatus>
      </div>
      {!connecting && (
        <div className="flex gap-3">
          <Button onPress={() => joinVoice(dm.id)} className="h-10 rounded-full px-5 [--button-bg:var(--success)] [--button-fg:#06210f] [&_svg]:size-5">
            <PhoneIcon />
            {t('voice.call.joinShort')}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * Everyone in the call as bubbles, plus the people being rung (faded, pulsing): side by side for two,
 * the peanut once three or more are in a group call.
 */
function CallBubbles({ dm, call, live }: { dm: Dm; call: CallState | undefined; live: boolean }) {
  const background = useCallBackground();
  const speaking = useStore((s) => live && !background ? s.speaking : null);
  const present = call?.participants ?? [];
  const ringing = (call?.ringing ?? []).filter((id) => !present.some((p) => p.userId === id));
  const people = [
    ...present.map((p) => ({ id: p.userId, muted: p.muted, deafened: p.deafened })),
    ...ringing.map((id) => ({ id, ringing: true })),
  ];
  const mobile = useIsMobile();
  const group = dm.kind === 'group' && people.length >= 3;
  // In a live phone call each person needs a name and mute badge, even in landscape.
  // Keep the waiting animation and its overflow counter for larger groups.
  const Layout = !group ? BubblePair : live && mobile && people.length <= 9 ? BubbleCloud : BubblePeanut;
  return (
    <div className={`flex w-full max-h-[max(6rem,100dvh-21rem)] px-6 pt-2 ${group ? 'h-[300px]' : 'h-[230px]'}`}>
      <Layout people={people} speaking={speaking ?? []} live={live} />
    </div>
  );
}

/** "Someone is calling you": over everything, until you answer or decline. */
export function IncomingCall() {
  const { t } = useT();
  const meId = useStore((s) => s.me?.id);
  const call = useStore((s) =>
    Object.values(s.calls).find((c) => !!meId && c.ringing.includes(meId) && s.voiceChannelId !== c.dmId),
  );
  const dm = useStore((s) => (call ? s.dms.find((d) => d.id === call.dmId) : undefined));
  const users = useStore((s) => s.users);
  const request = useRoomSwitch();
  const dialog = useRef<HTMLDialogElement>(null);
  const small = useMediaQuery('(max-height: 26rem)');
  const size = small ? 60 : 104;
  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    const before = document.activeElement;
    modal.showModal();
    // Do not make Enter accept or decline the call while somebody is typing.
    modal.querySelector('h2')?.focus({ preventScroll: true });
    return () => {
      modal.close();
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [dm?.id, request]);
  if (request) {
    return createPortal(
      <dialog ref={dialog} role="alertdialog" aria-modal="true" aria-labelledby="share-switch-title"
        aria-describedby="share-switch-body" data-room-switch=""
        onCancel={(event) => { event.preventDefault(); request.answer(false); }}
        className="m-auto w-[min(24rem,100vw-2rem)] rounded-panel bg-island p-5 text-foreground shadow-2xl backdrop:bg-black/70">
        <h2 id="share-switch-title" tabIndex={-1} className="wrap-anywhere text-xl font-semibold outline-none">
          {t('shell.share.switchTitle', { name: request.destination })}
        </h2>
        <p id="share-switch-body" className="mt-2 text-sm text-muted">{t('shell.share.switchBody')}</p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" className="min-h-10 rounded-full bg-default px-4 text-sm font-medium hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-focus" onClick={() => request.answer(false)}>
            {t('shell.share.stay')}
          </button>
          <button type="button" className="min-h-10 rounded-full bg-foreground px-4 text-sm font-medium text-background hover:opacity-90 focus-visible:ring-2 focus-visible:ring-focus" onClick={() => request.answer(true)}>
            {t('shell.share.switch')}
          </button>
        </div>
      </dialog>,
      document.body,
    );
  }
  if (!call || !dm) return null;

  const caller = users[call.participants[0]?.userId ?? ''];
  const group = dm.kind === 'group';

  return createPortal(
    <dialog
      ref={dialog}
      role="alertdialog"
      aria-modal="true"
      aria-label={t('voice.call.incoming')}
      onCancel={(event) => { event.preventDefault(); declineCall(dm.id); }}
      className="m-auto w-full max-w-[368px] bg-transparent p-6 text-foreground outline-none backdrop:bg-black/60 max-md:backdrop:bg-background [@media(max-height:26rem)]:p-2"
    >
      <div
        className="flex w-full max-w-[320px] flex-col items-center rounded-large bg-surface px-6 pb-7 pt-9 text-center shadow-2xl max-md:bg-transparent max-md:shadow-none [@media(max-height:26rem)]:py-2"
      >
        <div className="call-ringing rounded-full">
          {group ? <DmAvatar dm={dm} size={size} ringBg="var(--surface)" /> : <Avatar user={caller} size={size} />}
        </div>
        <h2 tabIndex={-1} className="mt-5 max-w-full truncate text-[22px] font-bold outline-none">{group ? dmTitle(dm, users, meId) : caller?.name}</h2>
        <p className="mt-1 text-[15px] text-muted">{group ? t('voice.call.groupCalling', { name: caller?.name ?? t('voice.call.someone') }) : t('voice.call.incomingDots')}</p>
        <div className="mt-9 flex gap-12 [@media(max-height:26rem)]:mt-3">
          <CallAction label={t('voice.call.decline')} className="bg-danger text-white" onPress={() => declineCall(dm.id)}>
            <PhoneDownIcon size={28} />
          </CallAction>
          <CallAction label={t('voice.call.answer')} className="bg-success text-[#06210f]" onPress={() => joinVoice(dm.id)}>
            <PhoneIcon size={28} />
          </CallAction>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}

function CallAction({ label, className, onPress, children }: { label: string; className: string; onPress: () => void; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2">
      <button onClick={onPress} aria-label={label} className={`flex h-16 w-16 items-center justify-center rounded-full transition-transform active:scale-95 ${className}`}>
        {children}
      </button>
      <span className="text-[13px] text-muted">{label}</span>
    </div>
  );
}

/** Plays the ring: incoming while someone calls you, ringback while you wait for an answer. */
export function CallRinger() {
  const { t } = useT();
  const ringingDmId = useStore((s) => {
    const meId = s.me?.id;
    return Object.values(s.calls).find((c) => !!meId && c.ringing.includes(meId) && s.voiceChannelId !== c.dmId)?.dmId;
  });
  const incoming = !!ringingDmId;
  const outgoing = useStore((s) => {
    const call = s.calls[s.voiceChannelId ?? ''];
    return !!call && s.voiceStatus === 'connected' && call.participants.length === 1 && call.ringing.length > 0;
  });

  useEffect(() => {
    if (incoming) return startRing('ringIn');
    if (outgoing) return startRing('ringOut');
  }, [incoming, outgoing]);

  useEffect(() => {
    if (!incoming) return;
    const title = document.title;
    document.title = t('voice.call.pageTitle');
    return () => {
      document.title = title;
    };
  }, [incoming, t]);

  // In the desktop app: bring the window up and show a system notification, even if it was closed to the tray.
  useEffect(() => {
    if (!desktop || !ringingDmId) return;
    const s = useStore.getState();
    const call = s.calls[ringingDmId];
    const dm = s.dms.find((d) => d.id === ringingDmId);
    const caller = s.users[call?.participants[0]?.userId ?? '']?.name ?? tr('voice.call.someone');
    if (dm?.kind === 'group') desktop.incomingCall(dmTitle(dm, s.users, s.me?.id), tr('voice.call.groupCalling', { name: caller }));
    else desktop.incomingCall(caller, tr('voice.call.incoming'));
    return () => desktop?.callHandled();
  }, [ringingDmId]);

  return null;
}
