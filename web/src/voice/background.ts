import { useSyncExternalStore } from 'react';
import { desktop } from '../desktop';

// Electron keeps signalling and PTT alive in the tray. With background throttling off the DOM
// reports "visible" even for a hidden window. Blur alone must not cut video on a second screen.
let hiddenByShell = false;
let unpainted = false;
let hidden = typeof document !== 'undefined' && document.hidden;
const listeners = new Set<() => void>();

function refresh() {
  const next = document.hidden || hiddenByShell || unpainted;
  if (next === hidden) return;
  hidden = next;
  for (const listener of listeners) listener();
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', refresh);
  desktop?.onWindowHidden?.((value) => {
    hiddenByShell = value;
    if (!value) unpainted = false;
    refresh();
  });
}

export function setUnpainted(value: boolean) {
  unpainted = value;
  refresh();
}

export const isCallBackground = () => hidden;
export function watchCallBackground(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const useCallBackground = () => useSyncExternalStore(watchCallBackground, isCallBackground);
