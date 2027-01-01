import type { VoicePrefs } from '../prefs';
import { useStore } from '../store';
import { setVoicePrefs } from './voice';

export type Profile = 'isolation' | 'studio' | 'custom';

export function profileOf(p: VoicePrefs): Profile {
  if (p.noise === 'rnnoise' && p.autoSensitivity) return 'isolation';
  if (p.noise === 'off' && !p.autoSensitivity && p.sensitivity <= -100) return 'studio';
  return 'custom';
}

// Presets control the sound, never the user's explicit push-to-talk or mute choice.
export function chooseProfile(profile: Profile) {
  if (profile === profileOf(useStore.getState().voicePrefs)) return;
  if (profile === 'isolation') void setVoicePrefs({ noise: 'rnnoise', autoSensitivity: true });
  else if (profile === 'studio') void setVoicePrefs({ noise: 'off', autoSensitivity: false, sensitivity: -100, inputVolume: 1 });
  else void setVoicePrefs({ noise: 'browser', autoSensitivity: false });
}
