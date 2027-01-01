import type { ReactNode } from 'react';
import { Avatar } from '../ui/Avatar';
import type { User } from '../types';
import { PhoneIcon, UsersIcon } from '../ui/icons';

/** Distinguish a room headcount from an ongoing call's elapsed time. */
export function CallPill({ children, count = false }: { children: ReactNode; count?: boolean }) {
  return (
    <span className="flex h-6 shrink-0 items-center gap-1 rounded-full bg-white/[0.08] px-1.5 text-[12px] font-medium tabular-nums text-foreground">
      {count ? <UsersIcon size={12} /> : <PhoneIcon size={12} />}
      {children}
    </span>
  );
}

/** Who's somewhere, as overlapping faces with a ring of the surface they sit on. */
export function FaceStack({ users, size = 20, ringBg, max = 4 }: { users: (User | undefined)[]; size?: number; ringBg: string; max?: number }) {
  return (
    <span className="flex shrink-0">
      {users.slice(0, max).map((u, i) => (
        <span key={u?.id ?? i} className="rounded-full" style={{ marginLeft: i ? -Math.round(size * 0.3) : 0, boxShadow: `0 0 0 2px ${ringBg}` }}>
          <Avatar user={u} size={size} ringBg={ringBg} />
        </span>
      ))}
    </span>
  );
}
