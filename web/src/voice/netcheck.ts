import { toast } from '@heroui/react';
import { getSessionEpoch, useStore } from '../store';
import { setVoicePrefs } from './voice';
import { attempt } from './ConnectionCheck';
import { t } from '../i18n';

const CHECKED = 'atrium_net_checked';

/**
 * The first time Atrium runs on a device (right after sign-up, or a new device), quietly try a call: if it
 * goes through directly, leave things as they are; if only the relay on 443 gets through — a restrictive
 * network — switch the relay on so the person's first call just works. Once per device: the network depends
 * on where they sit, and they can flip the switch themselves any time.
 */
export async function firstRunNetCheck() {
  try {
    if (localStorage.getItem(CHECKED)) return;
  } catch {
    return;
  }
  const { serverRelayOnly, voicePrefs, voiceStatus } = useStore.getState();
  if (voiceStatus !== 'idle') return;
  const epoch = getSessionEpoch();
  const remember = () => {
    try {
      localStorage.setItem(CHECKED, String(Date.now()));
    } catch {
      // Private mode: it checks again next time, which is harmless.
    }
  };
  if (serverRelayOnly || voicePrefs.relayOnly) return remember();

  // A background probe must never override a manual change or continue into another account.
  const controller = new AbortController();
  const unsubscribe = useStore.subscribe((s) => {
    if (s.voiceStatus !== 'idle' || s.serverRelayOnly || s.voicePrefs !== voicePrefs || epoch !== getSessionEpoch()) {
      controller.abort();
    }
  });
  try {
    const direct = await attempt(false, controller.signal);
    if (controller.signal.aborted) return;
    if (direct.state === 'ok') return remember();
    const relay = await attempt(true, controller.signal);
    if (controller.signal.aborted || relay.state !== 'ok' || !relay.path?.startsWith('relay-')) return;
    remember();
    await setVoicePrefs({ relayOnly: true });
    if (epoch === getSessionEpoch()) toast.success(t('voice.antiLag.enabled'));
  } finally {
    unsubscribe();
  }
}
