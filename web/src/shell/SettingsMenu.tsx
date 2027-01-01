import { useState } from 'react';
import { useT } from '../i18n';
import { GearIcon } from '../ui/icons';
import { SettingsDialog } from './SettingsDialog';
export { DevicePanel, MicMenu as DeviceMenu } from '../voice/MicMenu';

/** Gear in the user panel: opens the settings. */
export function SettingsMenu() {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        aria-label={t('settings.title')}
        className="flex h-9 w-9 items-center justify-center rounded-full text-muted outline-none transition-colors hover:bg-default hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus"
      >
        <GearIcon size={20} />
      </button>
      {open && <SettingsDialog onClose={() => setOpen(false)} />}
    </>
  );
}
