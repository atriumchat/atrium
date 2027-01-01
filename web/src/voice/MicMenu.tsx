import { useRef, useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon, Cog6ToothIcon, EyeIcon } from '@heroicons/react/24/solid';
import { Dropdown, Label, Popover, Slider } from '@heroui/react';
import { useT } from '../i18n';
import { useStore } from '../store';
import { SettingsDialog } from '../shell/SettingsDialog';
import { Radio } from '../ui/Radio';
import { useIsMobile } from '../hooks';
import { deviceChoice, getOutputVolume, setOutputVolume, setPreferredDevice, useDeviceInventory, type DeviceKind } from './devices';
import { DeviceHint, InCallLevel } from './VoiceDevices';
import { CameraPreview } from './CameraPreview';
import { supportsOutputSelection } from './micTest';
import { setInputVolume } from './voice';
import { chooseProfile, profileOf, type Profile } from './profiles';

const row = 'flex w-full items-center gap-2 rounded-row px-3 py-2 text-left text-[15px] outline-none transition-colors hover:bg-default focus-visible:ring-2 focus-visible:ring-focus aria-expanded:bg-default';
type Choice = { id: string; name: string };

function ChoiceRow({ title, value, items, selected, onSelect, disabled, inline }: {
  title: string; value: string; items: Choice[]; selected: string; onSelect: (id: string) => void; disabled?: boolean; inline: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const content = (
    <>
      <span className="flex min-w-0 flex-1 flex-col">
        <span>{title}</span>
        <span title={value} className="truncate text-[13px] text-muted">{value}</span>
      </span>
      <ChevronRightIcon className={expanded ? 'size-4 shrink-0 rotate-90' : 'size-4 shrink-0 text-muted'} aria-hidden="true" />
    </>
  );
  // A nested floating menu would cover its parent in a narrow window.
  if (inline) return (
    <>
      <button className={row} type="button" ref={trigger} aria-expanded={expanded} disabled={disabled}
        onClick={() => setExpanded(!expanded)}>{content}</button>
      {expanded && <div role="group" aria-label={title} className="border-l border-separator pl-1.5">
        {items.map(item => (
          <button type="button" key={item.id} className={row} aria-pressed={item.id === selected}
            disabled={disabled} onClick={() => { onSelect(item.id); setExpanded(false); trigger.current?.focus(); }}>
            <span className="min-w-0 flex-1 wrap-anywhere">{item.name}</span>
            <Radio on={item.id === selected} />
          </button>
        ))}
      </div>}
    </>
  );
  return (
    <Dropdown>
      <Dropdown.Trigger isDisabled={disabled} className={row}>{content}</Dropdown.Trigger>
      <Dropdown.Popover placement="right top" className="min-w-56 max-w-80">
        <Dropdown.Menu aria-label={title} selectionMode="single" disallowEmptySelection selectedKeys={[selected]}
          onAction={key => onSelect(String(key))}>
          {items.map(item => (
            <Dropdown.Item key={item.id} id={item.id} textValue={item.name}>
              {({ isSelected }) => (
                <>
                  <Label className="min-w-0 wrap-anywhere whitespace-normal">{item.name}</Label>
                  <Radio on={isSelected} />
                </>
              )}
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

type PanelProps = { kind: DeviceKind; onSettings: () => void; onPreview: () => void; inline?: boolean };

/** One device, its own controls and a direct path into full voice settings. */
export function DevicePanel({ kind, onSettings, onPreview, inline = true }: PanelProps) {
  const { t } = useT();
  const input = kind === 'audioinput';
  const camera = kind === 'videoinput';
  const supported = kind !== 'audiooutput' || supportsOutputSelection();
  const device = deviceChoice(useDeviceInventory(), kind, supported);
  const pick = (id: string) => { void setPreferredDevice(kind, id); };
  const [output, setOutput] = useState(getOutputVolume);
  const inputVolume = useStore(s => s.voicePrefs.inputVolume ?? 1);
  const profile = useStore(s => profileOf(s.voicePrefs));
  const callActive = useStore(s => s.voiceStatus !== 'idle');
  const profiles: { id: Profile; name: string }[] = [
    { id: 'isolation', name: t('voice.profile.isolation') },
    { id: 'studio', name: t('voice.profile.studio') },
    { id: 'custom', name: t('voice.profile.custom') },
  ];
  const volume = t(input ? 'voice.menu.inputVolume' : 'voice.menu.outputVolume');
  return (
    <div data-device-panel={kind}>
      <ChoiceRow title={t(camera ? 'voice.devices.camera' : input ? 'voice.devices.mic' : 'voice.devices.output')}
        value={device.label} selected={device.current} disabled={!supported || device.pending} inline={inline}
        items={device.options} onSelect={pick} />
      <div className="px-2.5"><DeviceHint device={device} onChange={pick} /></div>
      {input && (
        <ChoiceRow title={t('voice.profile.title')} value={profiles.find(item => item.id === profile)!.name}
          selected={profile} inline={inline} items={profiles} onSelect={id => chooseProfile(id as Profile)} />
      )}
      {camera ? (
        <button type="button" className={row} onClick={onPreview}>
          <EyeIcon className="size-5 text-muted" aria-hidden="true" />
          {t('voice.camera.preview')}
        </button>
      ) : (
        <div className="my-1.5 border-y border-separator px-2.5 py-3">
          <Slider aria-label={volume} value={input ? inputVolume : output} minValue={0} maxValue={2} step={0.01}
            formatOptions={{ style: 'percent' }} className="thin-slider w-full"
            onChange={(value) => {
              const next = Array.isArray(value) ? value[0] : value;
              if (input) void setInputVolume(next);
              else { setOutput(next); setOutputVolume(next); }
            }}>
            <div className="flex items-baseline justify-between gap-2">
              <Label className="text-[15px] font-medium">{volume}</Label>
              <Slider.Output className="text-xs text-muted tabular-nums" />
            </div>
            <Slider.Track><Slider.Fill /><Slider.Thumb /></Slider.Track>
          </Slider>
          {input && callActive && <div className="mt-2"><InCallLevel /></div>}
        </div>
      )}
      <button type="button" className={row} onClick={onSettings}>
        <Cog6ToothIcon className="size-5 shrink-0 text-muted" aria-hidden="true" />
        {t(camera ? 'voice.camera.settings' : 'voice.controls.settings')}
      </button>
    </div>
  );
}

export function MicMenu({ kind = 'audioinput', label, className, disabled }: {
  kind?: DeviceKind; label: string; className?: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const [preview, setPreview] = useState(false);
  const small = useIsMobile();
  return (
    <>
      <Popover isOpen={open} onOpenChange={setOpen}>
        <Popover.Trigger<'button'>
          render={(props) => <button {...props} type="button" title={label} disabled={disabled} />}
          aria-label={label}
          className={className ?? 'flex h-9 w-5 items-center justify-center rounded-r-full text-muted outline-none transition-colors hover:bg-default hover:text-foreground data-[focus-visible=true]:ring-2 data-[focus-visible=true]:ring-focus'}
        >
          <ChevronDownIcon className="chevron-flip size-3.5" aria-hidden="true" />
        </Popover.Trigger>
        <Popover.Content placement="top start" className="w-[280px] max-w-[calc(100vw-16px)]">
          <Popover.Dialog aria-label={label} className="max-h-[calc(100dvh-32px)] overflow-y-auto overscroll-contain p-2 outline-none">
            <DevicePanel kind={kind} inline={small} onSettings={() => { setOpen(false); setSettings(true); }}
              onPreview={() => { setOpen(false); setPreview(true); }} />
          </Popover.Dialog>
        </Popover.Content>
      </Popover>
      {settings && <SettingsDialog start="voice" onClose={() => setSettings(false)} />}
      {preview && <CameraPreview onClose={() => setPreview(false)} />}
    </>
  );
}
