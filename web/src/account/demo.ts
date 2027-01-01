import type { Platform } from './WhereToUse';
import type { NewKey } from './RecoveryKey';

/**
 * Design work, development only: #signin, #key, #reset and #where (=ios, android, mac, windows) open those screens
 * with made-up answers and nothing sent to the server (the setup wizard has its own, #step=…); #metro the main window
 * in the Metro look (metro/MetroShell.tsx).
 */
const match = import.meta.env.DEV ? window.location.hash.match(/#(signin|key|reset|where|metro)(?:=(\w+))?/) : null;

export const demo = match?.[1] as 'signin' | 'key' | 'reset' | 'where' | 'metro' | undefined;
export const demoPlatform = match?.[1] === 'where' ? (match[2] as Platform | undefined) : undefined;
export const DEMO_KEY: NewKey = { key: 'K7QM-2XPA-9DHR-T4WC', name: 'Тимур', serverName: 'Подвал' };
export const DEMO_RESET_TOKEN = 'demo';

// Design work, development only: #step=server (or code, admin, key, discord, invite) opens that step with made-up answers and
// nothing sent to the server.
const DEMO_HASH = import.meta.env.DEV ? window.location.hash.match(/step=(intro|code|server|admin|key|early|discord|invite|done)\b/)?.[1] : undefined;
export const DEMO = (DEMO_HASH === 'intro' ? 'server' : DEMO_HASH === 'done' ? 'invite' : DEMO_HASH) as import('@atrium/setup').FirstRunStep | undefined;
