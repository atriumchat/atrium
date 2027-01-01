import { lazy, Suspense, useEffect, useState } from 'react';
import { Button, Spinner, Toast } from '@heroui/react';
import { api, ApiError, getToken, setToken } from './api';
import { initStore } from './store';
import { clearInviteFromUrl } from './people/invite';
import { FlowProvider } from '@atrium/ui-web';
import { Login } from './account/Login';
import { DEMO, DEMO_KEY, DEMO_RESET_TOKEN, demo, demoPlatform } from './account/demo';
import { TruncationHint } from './ui/TruncationHint';
import { RecoveryKeyScreen, loadNewKey, storeNewKey, type NewKey } from './account/RecoveryKey';
import { ResetPassword } from './account/ResetPassword';
import { clearResetFromUrl, resetFromUrl } from './account/resetLink';
import { WhereToUse, whereToUseNeeded } from './account/WhereToUse';
import type { Session } from './types';
import { useT } from './i18n';

const MetroShell = lazy(() => import('./metro/MetroShell').then(({ MetroShell }) => ({ default: MetroShell })));

type Phase = 'checking' | 'loading' | 'login' | 'setup' | 'reset' | 'key' | 'where' | 'ready' | 'offline';

export function App() {
  const { t } = useT();
  const [workspace, setWorkspace] = useState<typeof import('./shell/Workspace')>();
  const [wizard, setWizard] = useState<typeof import('./account/SetupWizard')>();
  // Opened from an admin's reset link; or reloaded on the recovery key's screen, where the key waits (see RecoveryKey).
  const [resetToken] = useState(resetFromUrl);
  const [newKey, setNewKey] = useState<NewKey | null>(() => (getToken() ? loadNewKey() : null));
  const [phase, setPhase] = useState<Phase>(
    DEMO ? 'setup' : resetToken ? 'reset' : newKey ? 'key' : getToken() ? 'loading' : 'checking',
  );

  // An installer or a signed-out visitor need not download the media stack just to see the first screen.
  useEffect(() => {
    if (phase !== 'setup') return;
    let active = true;
    void import('./account/SetupWizard').then(
      (module) => { if (active) setWizard(module); },
      () => { if (active) setPhase('offline'); },
    );
    return () => { active = false; };
  }, [phase]);

  // Signed out: the server says what comes next. No accounts yet is a fresh install, so the setup wizard; a public
  // demo (guest mode) lets you straight in as a guest; anywhere else, sign-in.
  useEffect(() => {
    if (getToken() || resetToken || demo || DEMO) return;
    let active = true;
    api.setupStatus().then(
      async (s) => {
        if (!active) return;
        if (s.needed) return setPhase('setup');
        if (!s.guest) return setPhase('login');
        try {
          const session = await api.guest();
          if (!active) return;
          setToken(session.token);
          signedIn(session);
        } catch {
          if (active) setPhase('login');
        }
      },
      () => { if (active) setPhase('login'); },
    );
    return () => { active = false; };
  }, [resetToken]);

  // Sign-up, recovery and a reset link end here: the new recovery key comes first, then the app.
  function signedIn(session?: Session, signedUp = false) {
    if (!session?.recoveryKey) {
      storeNewKey(null);
      return setPhase('loading');
    }
    const fresh = { key: session.recoveryKey, name: session.user.name, serverName: session.serverName ?? '', newcomer: signedUp };
    storeNewKey(fresh);
    setNewKey(fresh);
    setPhase('key');
  }

  // The order after sign-up is: the key, then the "where to use Atrium" screen (not in the desktop app or a Home
  // Screen app, and not after a recovery), then the app.
  function keySeen() {
    const newcomer = newKey?.newcomer;
    storeNewKey(null);
    setNewKey(null);
    setPhase(newcomer && whereToUseNeeded() ? 'where' : 'loading');
  }

  useEffect(() => {
    // A design mock (account/demo.ts) has no server to ask.
    if (phase !== 'loading' || demo) return;
    let active = true;
    async function start() {
      try {
        const [data, client] = await Promise.all([api.bootstrap(), import('./shell/Workspace')]);
        if (!active) return;
        initStore(data);
        // Already a member: an invite link opened again has nothing left to do.
        clearInviteFromUrl();
        client.connectSocket(getToken()!, () => {
          storeNewKey(null);
          client.endSession();
        });
        setWorkspace(client);
        setPhase('ready');
      } catch (e) {
        if (!active) return;
        if (e instanceof ApiError && e.status === 401) {
          storeNewKey(null);
          setToken(null);
          window.location.reload();
        } else {
          setPhase('offline');
        }
      }
    }
    void start();
    return () => { active = false; };
  }, [phase]);

  return (
    // The flows' own words (the back button's label) in the app's language, for every flow screen below.
    <FlowProvider labels={{ back: t('setup.back') }}>
      <Toast.Provider placement="top" />
      <TruncationHint />
      {demo ? (
        // Design work, development only (account/demo.ts): one screen on made-up answers.
        demo === 'signin' ? (
          <Login onLoggedIn={signedIn} />
        ) : demo === 'key' ? (
          <RecoveryKeyScreen value={DEMO_KEY} onDone={() => undefined} />
        ) : demo === 'reset' ? (
          <ResetPassword token={DEMO_RESET_TOKEN} onDone={() => undefined} onCancel={() => undefined} />
        ) : demo === 'metro' ? (
          <Suspense fallback={<Spinner />}><MetroShell /></Suspense>
        ) : (
          <WhereToUse platform={demoPlatform} onDone={() => undefined} />
        )
      ) : phase === 'setup' && wizard ? (
        <wizard.SetupWizard onDone={() => setPhase('loading')} />
      ) : phase === 'reset' && resetToken ? (
        <ResetPassword
          token={resetToken}
          onDone={signedIn}
          onCancel={() => {
            clearResetFromUrl();
            setPhase(getToken() ? 'loading' : 'login');
          }}
        />
      ) : phase === 'key' && newKey ? (
        <RecoveryKeyScreen value={newKey} onDone={keySeen} />
      ) : phase === 'where' ? (
        <WhereToUse onDone={() => setPhase('loading')} />
      ) : phase === 'login' ? (
        <Login onLoggedIn={signedIn} />
      ) : phase === 'ready' && workspace ? (
        <workspace.Workspace />
      ) : (
        <Splash offline={phase === 'offline'} retry={() => window.location.reload()} />
      )}
    </FlowProvider>
  );
}

function Splash({ offline, retry }: { offline: boolean; retry: () => void }) {
  const { t } = useT();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 text-txt-2">
      {offline ? (
        <>
          <span>{t('account.app.offline')}</span>
          <Button onPress={retry}>{t('account.app.retry')}</Button>
        </>
      ) : (
        <Spinner />
      )}
    </div>
  );
}
