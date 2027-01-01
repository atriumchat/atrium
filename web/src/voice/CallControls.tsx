import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { RoomEvent, Track } from 'livekit-client';
import { useIsMobile } from '../hooks';
import { RoundButton } from '../ui/ui';
import { Button, Dropdown, Label, Popover, Tooltip } from '@heroui/react';
import {
  ArrowsRightLeftIcon,
  ChevronLeftIcon,
  ClockIcon,
  ChevronRightIcon,
  Cog6ToothIcon,
  EllipsisHorizontalIcon,
  UserPlusIcon,
} from '@heroicons/react/24/solid';
import { useT } from '../i18n';
import { useStore } from '../store';
import type { Channel } from '../types';
import { InviteToRoom } from '../shell/ChannelMenu';
import { DeviceMenu, DevicePanel } from '../shell/SettingsMenu';
import { SettingsDialog } from '../shell/SettingsDialog';
import {
  CheckIcon, ChevronDownIcon, HeadphonesIcon, HeadphonesSlashIcon, MicIcon, MicSlashIcon, PhoneDownIcon,
  ScreenIcon, ScreenOffIcon, ScreenShareIcon, SpeakerIcon, SpeakerSlashIcon, VideoIcon, VideoSlashIcon,
} from '../ui/icons';
import type { DeviceKind } from './devices';
import { CameraPreview } from './CameraPreview';
import { SoundboardButton } from './SoundPad';
import { useCallView } from './callView';
import { canShareScreen, leaveVoice, screenAudioOn, screenSource, setScreenAudio, switchScreenSource, toggleCamera, toggleDeafen, toggleMute, toggleScreenShare } from './voice';

export function CallBarButton({ label, onPress, children, pressed, alert, end, hint }: {
  hint?: string;
  label: string;
  onPress: () => void;
  children: ReactNode;
  pressed?: boolean;
  alert?: boolean;
  end?: boolean;
}) {
  const tone = alert
    ? '[--button-bg:color-mix(in_srgb,var(--danger)_15%,var(--default))] [--button-bg-hover:color-mix(in_srgb,var(--danger)_24%,var(--default))] [--button-fg:var(--danger)]'
    : pressed && !end ? '[--button-bg:var(--surface-tertiary)] [--button-bg-hover:var(--default-hover)]' : '';

  return (
    <Tooltip delay={250} closeDelay={0}>
      <Button isIconOnly variant={end ? 'danger' : 'tertiary'} aria-label={label} aria-description={hint} aria-pressed={pressed} onPress={onPress} className={`call-control ${tone}`}>
        {children}
      </Button>
      <Tooltip.Content placement="top">{label}{hint && ` · ${hint}`}</Tooltip.Content>
    </Tooltip>
  );
}

const deviceButton = 'grid size-7 shrink-0 place-items-center rounded-full text-muted outline-none transition-colors hover:text-foreground hover:bg-white/[0.08] aria-expanded:bg-white/[0.08] data-[focus-visible=true]:ring-2 data-[focus-visible=true]:ring-inset data-[focus-visible=true]:ring-focus';

/** The publication mutates in place. A track can disappear without the screen video stopping. */
function useShareAudio() {
  const room = useStore((s) => s.screenSharing ? s.room : null);
  const track = useStore((s) => s.screenSharing
    ? s.room?.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)?.track?.mediaStreamTrack
    : undefined);
  const subscribe = useCallback((update: () => void) => {
    room?.on(RoomEvent.TrackMuted, update).on(RoomEvent.TrackUnmuted, update);
    track?.addEventListener('ended', update);
    return () => {
      room?.off(RoomEvent.TrackMuted, update).off(RoomEvent.TrackUnmuted, update);
      track?.removeEventListener('ended', update);
    };
  }, [room, track]);
  return useSyncExternalStore(subscribe, () => screenAudioOn(room));
}

/** Keep the source and actual audio state visible even when the call isn't the open page. */
export function ShareStatus({ stop = true }: { stop?: boolean }) {
  const { t } = useT();
  const sharing = useStore((s) => s.screenSharing);
  const source = useStore((s) => s.screenSharing ? screenSource(s.room) : '');
  const audio = useShareAudio();
  if (!sharing) return null;
  const title = t('voice.screen.source', { name: source || t('voice.controls.screen') });
  return (
    <div data-share-status="" className="flex min-w-0 flex-1 items-center gap-2">
      <ScreenIcon className="size-5 shrink-0 text-danger" />
      <div role="status" className="min-w-0 flex-1 text-[13px] leading-4">
        <bdi className="block truncate font-medium" title={title}>{source || t('voice.controls.screen')}</bdi>
        <span className="block text-xs text-muted">
          {t('shell.sidebar.live')} · {t(audio === null ? 'shell.share.noAudio' : audio ? 'shell.share.audioOn' : 'shell.share.audioOff')}
        </span>
      </div>
      {stop && <RoundButton size="sm" label={t('voice.screen.stop')} alert onPress={toggleScreenShare}>
        <ScreenOffIcon />
      </RoundButton>}
    </div>
  );
}

/** A row of the "More" menu that switches something on or off; the check says which. */
function ViewToggle({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Button variant="ghost" aria-pressed={on} className="w-full justify-between rounded-full px-3" onPress={onPress}>
      {label}
      <span className="grid size-5 place-items-center">{on && <CheckIcon size={18} />}</span>
    </Button>
  );
}

/** While you share: the stop button and, glued to it, the menu with what else can be done with the share. */
function ScreenShareControl({ audio }: { audio: boolean | null }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <CallBarButton pressed alert label={t('voice.screen.stop')} onPress={toggleScreenShare}>
        <ScreenOffIcon />
      </CallBarButton>
      <Dropdown isOpen={open} onOpenChange={setOpen}>
        <Dropdown.Trigger
          aria-label={t('voice.screen.menu')}
          className={deviceButton}
        >
          <ChevronDownIcon className="chevron-flip size-3.5" aria-hidden="true" />
        </Dropdown.Trigger>
        <Dropdown.Popover placement="top end" className="min-w-60">
          <Dropdown.Menu
            aria-label={t('voice.screen.menu')}
            onAction={(key) => {
              if (key === 'stop') void toggleScreenShare();
              if (key === 'change') void switchScreenSource();
              if (key === 'audio' && audio !== null) void setScreenAudio(!audio);
            }}
          >
            <Dropdown.Item id="stop" textValue={t('voice.screen.stop')} variant="danger">
              <Label>{t('voice.screen.stop')}</Label>
              <ScreenOffIcon className="ml-auto size-5 text-danger" />
            </Dropdown.Item>
            <Dropdown.Item id="change" textValue={t('voice.screen.change')}>
              <Label>{t('voice.screen.change')}</Label>
              <ArrowsRightLeftIcon className="ml-auto size-5 text-muted" aria-hidden="true" />
            </Dropdown.Item>
            {audio !== null && (
              <Dropdown.Item id="audio" textValue={t(audio ? 'voice.screen.mute' : 'voice.screen.unmute')}>
                <Label>{t(audio ? 'voice.screen.mute' : 'voice.screen.unmute')}</Label>
                {audio ? <SpeakerSlashIcon className="ml-auto size-5 text-muted" /> : <SpeakerIcon className="ml-auto size-5 text-muted" />}
              </Dropdown.Item>
            )}
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
    </div>
  );
}

export function CallControls({ className = '', channel, viewActions, fullscreen = false }: {
  className?: string;
  channel?: Channel;
  viewActions?: ReactNode;
  fullscreen?: boolean;
}) {
  const { t } = useT();
  const micOff = useStore((s) => s.muted || s.deafened);
  const deafened = useStore((s) => s.deafened);
  const cameraOn = useStore((s) => s.cameraOn);
  const cameraPending = useStore((s) => s.cameraPending);
  const screenSharing = useStore((s) => s.screenSharing);
  const mobile = useIsMobile();
  const audio = useShareAudio();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [device, setDevice] = useState<DeviceKind | null>(null);
  const [preview, setPreview] = useState(false);
  const morePanel = useRef<HTMLDivElement>(null);
  const previousDevice = useRef<DeviceKind | null>(null);
  useLayoutEffect(() => {
    if (!moreOpen) {
      previousDevice.current = null;
      setDevice(null);
      return;
    }
    const focus = device ? '[data-back]' : previousDevice.current ? `[data-device="${previousDevice.current}"]` : null;
    if (focus && morePanel.current) {
      morePanel.current.scrollTop = 0;
      morePanel.current.querySelector<HTMLButtonElement>(focus)?.focus();
    }
    previousDevice.current = device;
  }, [device, moreOpen]);
  const { showSelf, showNoVideo, set: setView } = useCallView();
  // Measure the actual dock area: opening a side chat can make even a desktop call narrow.
  type Layout = 'narrow' | 'stack' | 'compact' | 'wide';
  const [layout, setLayout] = useState<Layout>('wide');
  const compact = layout !== 'wide';
  const toolbar = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = toolbar.current;
    if (!element) return;
    let previous: Layout | undefined;
    const update = (width: number) => {
      const next = width < 348 ? 'narrow' : width < 456 ? 'stack' : width < 696 ? 'compact' : 'wide';
      if (next === previous) return;
      if (previous !== undefined) setMoreOpen(false);
      previous = next;
      setLayout(next);
    };
    const style = getComputedStyle(element);
    update(element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    const observer = new ResizeObserver(([entry]) => update(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const screenAvailable = canShareScreen || screenSharing;
  const soundInMenu = layout === 'narrow' && screenAvailable;
  const showShareInfo = screenSharing && (mobile || fullscreen);
  const detachedActions = fullscreen && !compact ? null : viewActions;
  const stack = layout === 'narrow' || layout === 'stack' || (showShareInfo && compact);
  const outputs: [DeviceKind, string, string][] = [
    ['audioinput', t('voice.devices.mic'), t('shell.call.pickMic')],
    ['audiooutput', t('voice.devices.output'), t('shell.call.pickOutput')],
    ['videoinput', t('voice.devices.camera'), t('voice.camera.choose')],
  ];
  const deviceMenu = (kind: DeviceKind, label: string) => (
    <DeviceMenu kind={kind} label={label} disabled={kind === 'videoinput' && cameraPending}
      className={deviceButton} />
  );
  const openVoiceSettings = () => {
    setMoreOpen(false);
    setSettingsOpen(true);
  };
  const openInvite = () => {
    setMoreOpen(false);
    setInviteOpen(true);
  };

  return (
    <div ref={toolbar} role="group" aria-label={t('voice.controls.title')} className={`@container shrink-0 px-(--app-pane-inset) py-3 ${className}`}>
      {(showShareInfo || (stack && detachedActions)) && (
        <div className="mb-1 flex min-w-0 items-center justify-end gap-1">
          {showShareInfo && <ShareStatus stop={false} />}
          {stack && detachedActions}
        </div>
      )}
      <div className="relative flex items-center justify-center gap-1">
        {!fullscreen && !compact && channel && (
          <div className="absolute left-0">
            <CallBarButton label={t('shell.menu.inviteToRoom')} onPress={openInvite}><UserPlusIcon /></CallBarButton>
          </div>
        )}
        <div data-call-dock className="no-scrollbar min-w-0 overflow-x-auto rounded-full bg-island ring-1 ring-inset ring-separator @max-[18.25rem]:[&_.call-control]:size-[14cqw]! @max-[18.25rem]:[&_.call-control]:min-w-0!">
          <div className="flex w-max items-center gap-1.5 p-1.5 @max-[23rem]:gap-1 @max-[23rem]:p-1">
            <div role="group" aria-label={t('voice.controls.devices')} className="flex shrink-0 items-center gap-1.5 @max-[23rem]:gap-1">
              <div className="flex items-center gap-0.5">
                <CallBarButton label={t(micOff ? 'voice.mic.unmute' : 'voice.mic.mute')} pressed={micOff} alert={micOff} onPress={toggleMute}>
                  {micOff ? <MicSlashIcon /> : <MicIcon />}
                </CallBarButton>
                {!compact && deviceMenu('audioinput', t('shell.call.pickMic'))}
              </div>
              <div className="flex items-center gap-0.5">
                <CallBarButton label={t(deafened ? 'voice.deafen.off' : 'voice.deafen.on')} pressed={deafened} alert={deafened} onPress={toggleDeafen}>
                  {deafened ? <HeadphonesSlashIcon /> : <HeadphonesIcon />}
                </CallBarButton>
                {!compact && deviceMenu('audiooutput', t('shell.call.pickOutput'))}
              </div>
              <div className="flex items-center gap-0.5">
                <CallBarButton label={t(cameraPending ? 'voice.camera.cancel' : cameraOn ? 'voice.camera.off' : 'voice.camera.on')} pressed={cameraOn && !cameraPending} onPress={toggleCamera}>
                  {cameraPending ? <ClockIcon aria-hidden="true" /> : cameraOn ? <VideoIcon /> : <VideoSlashIcon />}
                </CallBarButton>
                {!compact && deviceMenu('videoinput', t('voice.camera.choose'))}
              </div>
            </div>
            <div role="group" aria-label={t('voice.controls.actions')} className="flex shrink-0 items-center gap-1.5 @max-[23rem]:gap-1">
              {screenSharing ? (
                compact ? <CallBarButton pressed alert label={t('voice.screen.stop')} onPress={toggleScreenShare}><ScreenOffIcon /></CallBarButton> : <ScreenShareControl audio={audio} />
              ) : canShareScreen && (
                <CallBarButton label={t('voice.screen.start')} hint={t('shell.share.target')} onPress={toggleScreenShare}>
                  <ScreenShareIcon />
                </CallBarButton>
              )}
              {!soundInMenu && <SoundboardButton look="control" stopsPlayback />}
              <Popover isOpen={moreOpen} onOpenChange={setMoreOpen}>
                <Tooltip delay={250} closeDelay={0}>
                  <Button
                    isIconOnly
                    variant="tertiary"
                    aria-label={t('voice.controls.more')}
                    className="call-control aria-expanded:[--button-bg:var(--surface-tertiary)]"
                  >
                    <EllipsisHorizontalIcon aria-hidden="true" />
                  </Button>
                  <Tooltip.Content placement="top">{t('voice.controls.more')}</Tooltip.Content>
                </Tooltip>
                <Popover.Content placement="top end" className="w-72 max-w-[calc(100vw-16px)]">
                  <Popover.Dialog aria-label={t('voice.controls.more')} className="p-0">
                    <div ref={morePanel} className="max-h-[calc(100dvh-32px)] overflow-y-auto overscroll-contain p-1.5">
                    {device ? (
                      <>
                        <button type="button" data-back="" aria-label={t('shell.header.back')} onClick={() => setDevice(null)}
                          className="flex w-full items-center gap-2 rounded-full px-2 py-2 text-sm font-medium hover:bg-default focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus">
                          <ChevronLeftIcon aria-hidden="true" className="size-4" />
                          {t('shell.header.back')}
                        </button>
                        <div role="separator" className="my-1 h-px bg-separator" />
                        <DevicePanel kind={device} onSettings={openVoiceSettings} onPreview={() => { setMoreOpen(false); setPreview(true); }} />
                      </>
                    ) : (
                      <>
                        {compact && screenSharing && (
                          <>
                            <Button variant="ghost" className="w-full justify-start rounded-full px-3" onPress={() => {
                              setMoreOpen(false);
                              void switchScreenSource();
                            }}>
                              <ArrowsRightLeftIcon className="size-5" aria-hidden="true" />
                              {t('voice.screen.change')}
                            </Button>
                            {audio !== null && (
                              <Button variant="ghost" className="w-full justify-start rounded-full px-3" onPress={() => void setScreenAudio(!audio)}>
                                {audio ? <SpeakerSlashIcon size={20} /> : <SpeakerIcon size={20} />}
                                {t(audio ? 'voice.screen.mute' : 'voice.screen.unmute')}
                              </Button>
                            )}
                            <div role="separator" className="mx-2 my-1 h-px bg-separator" />
                          </>
                        )}
                        {compact && outputs.map(([kind, title, label]) => (
                          <Button key={kind} data-device={kind} aria-label={label} variant="ghost"
                            className="w-full justify-between rounded-full px-3" isDisabled={kind === 'videoinput' && cameraPending}
                            onPress={() => setDevice(kind)}>
                            <span className="flex items-center gap-2">
                              {kind === 'audioinput' ? <MicIcon /> : kind === 'audiooutput' ? <HeadphonesIcon /> : <VideoIcon />}
                              {title}
                            </span>
                            <ChevronRightIcon aria-hidden="true" className="size-4 text-muted" />
                          </Button>
                        ))}
                        {soundInMenu && (
                          <div className="flex items-center justify-between gap-2 px-3 text-sm">
                            <span>{t('voice.soundboard.label')}</span>
                            <SoundboardButton look="control" stopsPlayback />
                          </div>
                        )}
                        {compact && channel && (
                          <Button variant="ghost" className="w-full justify-start rounded-full px-3" onPress={openInvite}>
                            <UserPlusIcon className="size-5" aria-hidden="true" />
                            {t('shell.menu.inviteToRoom')}
                          </Button>
                        )}
                        {compact && <div role="separator" className="mx-2 my-1 h-px bg-separator" />}
                        <ViewToggle label={t('voice.view.self')} on={showSelf} onPress={() => setView({ showSelf: !showSelf })} />
                        <ViewToggle label={t('voice.view.noVideo')} on={showNoVideo} onPress={() => setView({ showNoVideo: !showNoVideo })} />
                        <div role="separator" className="mx-2 my-1 h-px bg-separator" />
                        <Button variant="ghost" className="w-full justify-start rounded-full px-3" onPress={openVoiceSettings}>
                          <Cog6ToothIcon className="size-5" aria-hidden="true" />
                          {t('voice.controls.settings')}
                        </Button>
                      </>
                    )}
                    </div>
                  </Popover.Dialog>
                </Popover.Content>
              </Popover>
              {fullscreen && !compact && viewActions}
              <CallBarButton label={t('voice.leave')} onPress={() => void leaveVoice()} end><PhoneDownIcon /></CallBarButton>
            </div>
          </div>
        </div>
        {!stack && detachedActions && (
          <div className={`flex items-center ${compact ? '' : 'absolute right-0'}`}>
            {detachedActions}
          </div>
        )}
      </div>
      {inviteOpen && channel && <InviteToRoom channel={channel} onClose={() => setInviteOpen(false)} />}
      {preview && <CameraPreview onClose={() => setPreview(false)} />}
      {settingsOpen && <SettingsDialog start="voice" onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}
