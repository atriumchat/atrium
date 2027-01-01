import { useId, type ComponentType, type SVGProps } from 'react';
import * as Solid from '@heroicons/react/24/solid';

type GlyphProps = Omit<SVGProps<SVGSVGElement>, 'children'>;
type IconProps = GlyphProps & { size?: number };
type Glyph = ComponentType<GlyphProps>;

function sized(Icon: Glyph) {
  return function SizedIcon({ size = 20, ...props }: IconProps) {
    return <Icon width={size} height={size} aria-hidden={!props['aria-label']} {...props} />;
  };
}

function slashed(Icon: Glyph, slash = 'M3 3l18 18') {
  return function SlashedIcon({ size = 20, ...props }: IconProps) {
    const id = useId();
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden={!props['aria-label']} {...props}>
        <defs>
          <mask id={id}>
            <rect width="24" height="24" fill="white" />
            <path d={slash} stroke="black" strokeWidth="4.4" strokeLinecap="round" />
          </mask>
        </defs>
        <g mask={`url(#${id})`}><Icon style={{ width: 24, height: 24 }} /></g>
        <path d={slash} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  };
}

function locked(Icon: Glyph) {
  return function LockedIcon({ size = 20, ...props }: IconProps) {
    const id = useId();
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden={!props['aria-label']} {...props}>
        <defs>
          <mask id={id}>
            <rect width="24" height="24" fill="white" />
            {/* The cut-out around the lock: a rounded corner, so the glyph keeps its shape instead of being sliced. */}
            <rect x="10" y="9.5" width="15" height="15" rx="5.5" fill="black" />
          </mask>
        </defs>
        <g mask={`url(#${id})`}>
          <g transform="translate(0.5 0.5) scale(0.88)"><Icon style={{ width: 24, height: 24 }} /></g>
        </g>
        {/* The lock, drawn by hand: a heroicon this small loses its shape. */}
        <path d="M14.3 17.2v-1.9a3.2 3.2 0 0 1 6.4 0v1.9" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        <rect x="12.1" y="17" width="10.8" height="6.9" rx="1.8" />
      </svg>
    );
  };
}

// Heroicons has no headphones glyph. Use a filled headband and cushions for the deafen control.
function HeadphonesGlyph(props: GlyphProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
      <path d="M12 2.5A9.5 9.5 0 0 0 2.5 12v3h2.4v-3a7.1 7.1 0 1 1 14.2 0v3h2.4v-3A9.5 9.5 0 0 0 12 2.5Z" />
      <rect x="2.5" y="12" width="5.75" height="9.5" rx="2.5" />
      <rect x="15.75" y="12" width="5.75" height="9.5" rx="2.5" />
    </svg>
  );
}

export const MicIcon = sized(Solid.MicrophoneIcon);
export const MicSlashIcon = slashed(Solid.MicrophoneIcon);
export const HeadphonesIcon = sized(HeadphonesGlyph);
export const HeadphonesSlashIcon = slashed(HeadphonesGlyph, 'M2.5 5l17 17');
export const VideoIcon = sized(Solid.VideoCameraIcon);
export const VideoSlashIcon = sized(Solid.VideoCameraSlashIcon);
export const HashIcon = sized(Solid.HashtagIcon);
export const HashLockIcon = locked(Solid.HashtagIcon);
export const BellIcon = sized(Solid.BellIcon);
export const BellSlashIcon = sized(Solid.BellSlashIcon);
export const SpeakerIcon = sized(Solid.SpeakerWaveIcon);
export const SpeakerLockIcon = locked(Solid.SpeakerWaveIcon);
export const SpeakerSlashIcon = sized(Solid.SpeakerXMarkIcon);
export const ScreenIcon = sized(Solid.ComputerDesktopIcon);
/** One monitor for three different meanings: viewing, starting a share, stopping it. */
function ShareGlyph({ stop = false, ...props }: GlyphProps & { stop?: boolean }) {
  const symbol = stop
    ? 'M8.05 7.65 9.6 6.1 12 8.5l2.4-2.4 1.55 1.55-2.4 2.4 2.4 2.4L14.4 14 12 11.6 9.6 14l-1.55-1.55 2.4-2.4Z'
    : 'M12 5.2 6.85 10.35l1.5 1.5 2.55-2.55v5.35h2.2V9.3l2.55 2.55 1.5-1.5Z';
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
      <path fillRule="evenodd" d={`M4.5 2.5h15a3.25 3.25 0 0 1 3.25 3.25v8.5a3.25 3.25 0 0 1-3.25 3.25h-15a3.25 3.25 0 0 1-3.25-3.25v-8.5A3.25 3.25 0 0 1 4.5 2.5Z${symbol}`} />
      <path d="M9 18.75h6l.5 1H17a1 1 0 0 1 0 2H7a1 1 0 1 1 0-2h1.5Z" />
    </svg>
  );
}
export const ScreenShareIcon = sized(ShareGlyph);
export const ScreenOffIcon = sized((props) => <ShareGlyph stop {...props} />);

function WaveformGlyph(props: GlyphProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" {...props}>
      <path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4" />
    </svg>
  );
}
export const WaveformIcon = sized(WaveformGlyph);
export const WaveformSlashIcon = slashed(WaveformGlyph);

/** A handset on its cradle reads as hang up even at 16px, without a tiny X. */
export const PhoneDownIcon = sized((props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
    <path d="M1.2 12.1C2.5 9.3 7.4 7.5 12 7.5s9.5 1.8 10.8 4.6c.5 1.1.05 2.6-.55 3.75-.37.72-1.12 1.05-1.94.84l-3.68-1.15a1.65 1.65 0 0 1-1.14-1.7l.1-2.1a13.2 13.2 0 0 0-7.18 0l.1 2.1a1.65 1.65 0 0 1-1.14 1.7l-3.68 1.15c-.82.21-1.57-.12-1.94-.84-.6-1.15-1.05-2.65-.55-3.75Z" />
  </svg>
));
export const PhoneIcon = sized(Solid.PhoneIcon);

/** 0 = no measurement. Bar count remains legible without colour. */
export function SignalIcon({ size = 20, bars = 0, ...props }: IconProps & { bars?: 0 | 1 | 2 | 3 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden={!props['aria-label']} {...props}>
      <rect x="2" y="13" width="5.25" height="8" rx="1.4" opacity={bars >= 1 ? 1 : 0.5} />
      <rect x="9.375" y="8" width="5.25" height="13" rx="1.4" opacity={bars >= 2 ? 1 : bars ? 0.28 : 0.5} />
      <rect x="16.75" y="3" width="5.25" height="18" rx="1.4" opacity={bars >= 3 ? 1 : bars ? 0.28 : 0.5} />
    </svg>
  );
}
export const AppIcon = sized(Solid.WindowIcon);
export const WarningIcon = sized(Solid.ExclamationTriangleIcon);
export const GearIcon = sized(Solid.Cog6ToothIcon);
export const UsersIcon = sized(Solid.UsersIcon);
// The destination is the list of conversations and friends, labelled “Chats”.
export const HomeIcon = sized(Solid.ChatBubbleLeftRightIcon);
export const HomeFilledIcon = HomeIcon;
export const PlusIcon = sized(Solid.PlusIcon);
export const ArrowUpIcon = sized(Solid.ArrowUpIcon);
export const SearchIcon = sized(Solid.MagnifyingGlassIcon);
export const BubbleIcon = sized(Solid.ChatBubbleLeftIcon);
export const ChevronDownIcon = sized(Solid.ChevronDownIcon);
export const ChevronLeftIcon = sized(Solid.ChevronLeftIcon);
export const ChevronRightIcon = sized(Solid.ChevronRightIcon);
export const DotsIcon = sized(Solid.EllipsisHorizontalIcon);
export const DotsVerticalIcon = sized(Solid.EllipsisVerticalIcon);
export const CheckIcon = sized(Solid.CheckIcon);
export const XIcon = sized(Solid.XMarkIcon);
export const FolderIcon = sized(Solid.FolderIcon);
export const LockIcon = sized(Solid.LockClosedIcon);
export const ShieldIcon = sized(Solid.ShieldCheckIcon);
export const PencilIcon = sized(Solid.PencilIcon);
export const TrashIcon = sized(Solid.TrashIcon);
export const CameraIcon = sized(Solid.CameraIcon);
export const UserPlusIcon = sized(Solid.UserPlusIcon);
export const FriendIcon = sized((props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
    <circle cx="8.75" cy="7" r="4.25" />
    <path d="M1 19.3C1 15.7 4 13 8.75 13s7.75 2.7 7.75 6.3c0 2.6-15.5 2.6-15.5 0Z" />
    <path d="m15 10 2.6 2.5 5-5.5" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
));
export const DownloadIcon = sized(Solid.ArrowDownTrayIcon);
export const CopyIcon = sized(Solid.DocumentDuplicateIcon);
export const LinkIcon = sized(Solid.LinkIcon);
export const ExternalLinkIcon = sized(Solid.ArrowTopRightOnSquareIcon);
export const ShareIcon = sized(Solid.ArrowUpOnSquareIcon);
export const PlusSquareIcon = sized((props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
    <path fillRule="evenodd" d="M6.5 2h11A4.5 4.5 0 0 1 22 6.5v11a4.5 4.5 0 0 1-4.5 4.5h-11A4.5 4.5 0 0 1 2 17.5v-11A4.5 4.5 0 0 1 6.5 2ZM11 6v5H6v2h5v5h2v-5h5v-2h-5V6Z" />
  </svg>
));
export const RefreshIcon = sized(Solid.ArrowPathIcon);
export const ExpandIcon = sized(Solid.ArrowsPointingOutIcon);
export const LogoutIcon = sized(Solid.ArrowRightStartOnRectangleIcon);
export const ReplyIcon = sized(Solid.ArrowUturnLeftIcon);
export const SmileIcon = sized(Solid.FaceSmileIcon);
export const PaperclipIcon = sized((props) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.7" strokeLinecap="round" {...props}>
    <path d="M21.3 11 12.9 19.4a5.93 5.93 0 0 1-8.4-8.4l7-7a4 4 0 0 1 5.66 5.66l-7 7a2.04 2.04 0 0 1-2.88-2.88l5-5" />
  </svg>
));
export const AtIcon = sized(Solid.AtSymbolIcon);
export const GlobeIcon = sized(Solid.GlobeAltIcon);
export const UserIcon = sized(Solid.UserIcon);
// Four sample pads, with a play key to distinguish them from an app grid.
export const SoundboardIcon = sized((props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
    <rect x="2.25" y="2.25" width="8.5" height="8.5" rx="2.3" />
    <rect x="13.25" y="2.25" width="8.5" height="8.5" rx="2.3" />
    <rect x="2.25" y="13.25" width="8.5" height="8.5" rx="2.3" />
    <path d="M14.25 14a1 1 0 0 1 1.5-.87l6.05 3.5a1 1 0 0 1 0 1.74l-6.05 3.5a1 1 0 0 1-1.5-.87Z" />
  </svg>
));

// A plus cut out of the star means "add". A full star means already saved.
export const StarIcon = sized((props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
    <path fillRule="evenodd" d="M10.75 2.6a1.36 1.36 0 0 1 2.5 0l2.2 5.25 5.6.5a1.35 1.35 0 0 1 .8 2.35l-4.3 3.75 1.3 5.5a1.35 1.35 0 0 1-2 1.45L12 18.45 7.15 21.4a1.35 1.35 0 0 1-2-1.45l1.3-5.5-4.3-3.75a1.35 1.35 0 0 1 .8-2.35l5.6-.5ZM11 8v3H8v2h3v3h2v-3h3v-2h-3V8Z" />
  </svg>
));
export const StarFilledIcon = sized(Solid.StarIcon);
export const PlayIcon = sized(Solid.PlayIcon);
export const StopIcon = sized(Solid.StopIcon);

function PushpinGlyph(props: GlyphProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
      <path transform="rotate(42 12 12)" d="M7.5 1h9a1.5 1.5 0 0 1 0 3H16l.8 6 2.4 2.5c.9.9.35 2.5-1 2.5H13v5.6L12 24l-1-3.4V15H5.8c-1.35 0-1.9-1.6-1-2.5L7.2 10 8 4h-.5a1.5 1.5 0 1 1 0-3Z" />
    </svg>
  );
}
export const PinIcon = sized(PushpinGlyph);
export const UnpinIcon = slashed(PushpinGlyph);
export const UnreadIcon = sized(Solid.EnvelopeIcon);
export const ReadIcon = sized(Solid.EnvelopeOpenIcon);
export const StickerIcon = sized((props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
    <path fillRule="evenodd" d="M6 2.5h12A3.5 3.5 0 0 1 21.5 6v6.5H17a4.5 4.5 0 0 0-4.5 4.5v4.5H6A3.5 3.5 0 0 1 2.5 18V6A3.5 3.5 0 0 1 6 2.5Zm1 6a1.2 1.2 0 1 0 2.4 0 1.2 1.2 0 1 0-2.4 0Zm6.5 0a1.2 1.2 0 1 0 2.4 0 1.2 1.2 0 1 0-2.4 0ZM14.3 17a2.7 2.7 0 0 1 2.7-2.7h4l-6.7 6.7Z" />
  </svg>
));
export const ReactionIcon = sized((props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
    <path fillRule="evenodd" d="M13.2 3.4A9.6 9.6 0 1 0 20.6 10.8 6.8 6.8 0 0 1 13.2 3.4ZM6.8 11a1.25 1.4 0 1 0 2.5 0 1.25 1.4 0 1 0-2.5 0Zm5.7 0a1.25 1.4 0 1 0 2.5 0 1.25 1.4 0 1 0-2.5 0ZM6.6 15.6a5.2 5.2 0 0 0 8.6 0L13.6 14.5a3.3 3.3 0 0 1-5.4 0Z" />
    <path d="M19 1.5v6.8M15.6 4.9h6.8" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
  </svg>
));
