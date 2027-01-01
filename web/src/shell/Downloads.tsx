import { useState } from 'react';
import { Tooltip } from '@heroui/react';
import { t, useT } from '../i18n';
import { WhereToUse, whereToUseNeeded } from '../account/WhereToUse';
import { DownloadIcon } from '../ui/icons';
import { Window } from '../ui/Dialog';

/** Installers on the server (deploy/downloads, served by Caddy at /download/). */
export const DOWNLOADS = [
  { id: 'mac-arm64', label: 'Mac', detail: 'M1–M4', file: '/download/Atrium-mac-apple-silicon.dmg' },
  { id: 'mac-intel', label: 'Mac', detail: 'Intel', file: '/download/Atrium-mac-intel.dmg' },
  { id: 'windows', label: 'Windows', get detail() {
      return t('settings.downloads.windowsDetail');
    },
    file: '/download/Atrium-windows.exe' },
] as const;

/** Installer shortcut in the browser's header. The desktop app has its own updater. */
export function DownloadAppButton() {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  if (!whereToUseNeeded()) return null;
  return (
    <>
      <Tooltip delay={0} closeDelay={0}>
        <Tooltip.Trigger<'button'>
          render={(attributes) => <button {...attributes} />}
          onClick={() => setOpen(true)}
          aria-label={t('settings.downloads.button')}
          className="header-action"
        >
          <DownloadIcon size={18} className="text-success" />
        </Tooltip.Trigger>
        <Tooltip.Content placement="bottom">{t('settings.downloads.button')}</Tooltip.Content>
      </Tooltip>
      {open && <DownloadDialog onClose={() => setOpen(false)} />}
    </>
  );
}

/** The same "where to use Atrium" screen as after sign-up, in a window; it brings its own title and buttons. */
function DownloadDialog({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  return (
    <Window label={t('settings.downloads.dialog')} onClose={onClose} className="max-w-[400px] overflow-hidden p-0">
      <WhereToUse onDone={onClose} inWindow />
    </Window>
  );
}
