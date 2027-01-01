import { useState } from 'react';
import { Button, Popover } from '@heroui/react';
import { retrySync } from '../socket';
import { useStore } from '../store';
import { useT } from '../i18n';
import { desktop } from '../desktop';
import { INSTALLERS } from '../updates';
import { DownloadIcon, RefreshIcon, WarningIcon, XIcon } from '../ui/icons';

export function SyncBanner() {
  const { t } = useT();
  const status = useStore((s) => s.syncStatus);
  if (status === 'online') return null;
  return (
    <div role="status" className="mx-2 my-1 flex shrink-0 items-center gap-2 rounded-control bg-warning/15 px-3 py-2 text-[13px] leading-tight">
      <span className="min-w-0 flex-1">{t(`shell.sync.${status}`)}</span>
      {status !== 'syncing' && <Button size="sm" variant="secondary" onPress={retrySync}>{t('account.app.retry')}</Button>}
    </div>
  );
}

const DISMISSED_KEY = 'atrium.oldAppBannerDismissed';

/** A title-bar action in the desktop app, an inline notice in the browser. */
export function UpdateNotice() {
  const { t } = useT();
  const app = useStore((s) => s.desktopUpdate);
  const site = useStore((s) => s.siteUpdate);
  const [oldAppDismissed, setOldAppDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISSED_KEY) === '1';
    } catch {
      return false;
    }
  });

  if (app?.status === 'ready') {
    return <Notice kind="refresh" title={t('settings.banner.ready', { version: app.version ?? '' })} action={t('settings.banner.restart')} onAction={() => desktop?.update?.install()} />;
  }
  if (app?.status === 'manual') {
    return <Notice title={t('settings.banner.manual', { version: app.version ?? '' })} action={t('settings.banner.download')} onAction={() => desktop?.update?.install()} />;
  }
  // A build without the release key turns down every update, and would otherwise do it silently, for good.
  const reinstall = desktop ? INSTALLERS[desktop.platform] : undefined;
  if (app?.status === 'error' && app.code === 'no-key' && reinstall) {
    return (
      <Notice
        kind="warning"
        title={t('settings.banner.noAutoUpdate')}
        action={t('settings.banner.download')}
        onAction={() => {
          window.location.href = reinstall;
        }}
      />
    );
  }
  if (site) {
    return <Notice kind="refresh" title={t('settings.banner.siteUpdated')} action={t('settings.banner.refresh')} onAction={() => window.location.reload()} />;
  }
  const installer = desktop && !desktop.update ? INSTALLERS[desktop.platform] : undefined;
  if (installer && !oldAppDismissed) {
    return (
      <Notice
        title={t('settings.banner.newApp')}
        action={t('settings.banner.download')}
        onAction={() => {
          window.location.href = installer;
        }}
        onDismiss={() => {
          setOldAppDismissed(true);
          try {
            localStorage.setItem(DISMISSED_KEY, '1');
          } catch {
            // Private mode: it'll show again next time, that's all.
          }
        }}
      />
    );
  }
  return null;
}

function Notice({ kind = 'download', title, action, onAction, onDismiss }: {
  kind?: 'download' | 'refresh' | 'warning';
  title: string;
  action: string;
  onAction: () => void;
  onDismiss?: () => void;
}) {
  const Icon = kind === 'warning' ? WarningIcon : kind === 'refresh' ? RefreshIcon : DownloadIcon;
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const actions = (
    <>
      <span className="min-w-0 flex-1 text-[13px] font-medium leading-tight">{title}</span>
      <Button size="sm" onPress={() => { setOpen(false); onAction(); }} className="h-8 shrink-0 rounded-full px-3 text-[13px]">
        {action}
      </Button>
      {onDismiss && (
        <button onClick={onDismiss} aria-label={t('settings.banner.hide')} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted hover:bg-default hover:text-foreground">
          <XIcon size={14} />
        </button>
      )}
    </>
  );

  // Installing a ready update quits the app. Opening the menu must never interrupt a call.
  if (desktop) {
    return (
      <Popover isOpen={open} onOpenChange={setOpen}>
        <Popover.Trigger
          aria-label={title}
          title={title}
          className={`flex size-8 shrink-0 items-center justify-center rounded-full outline-none transition-colors hover:bg-white/10 aria-expanded:bg-white/10 data-[focus-visible=true]:ring-2 data-[focus-visible=true]:ring-focus ${kind === 'warning' ? 'text-warning' : 'text-success'}`}
        >
          <Icon size={18} />
        </Popover.Trigger>
        <Popover.Content placement="bottom end" className="max-w-[min(340px,calc(100vw-16px))]">
          <Popover.Dialog aria-label={title} className="flex items-center gap-3 py-3 pl-4 pr-3">
            {actions}
          </Popover.Dialog>
        </Popover.Content>
      </Popover>
    );
  }

  return (
    <div className="mx-2 mb-2 flex items-center gap-2.5 rounded-card bg-accent/15 py-2 pl-3 pr-2">
      <Icon size={18} className="shrink-0 text-accent" />
      {actions}
    </div>
  );
}
