import { useId, type ReactNode, type Ref } from 'react';
import Svg, { Circle, Defs, G, Mask, Path, Rect } from 'react-native-svg';
import { colors } from './theme';

// The same 24-unit grid as web icons. Cutouts let the button surface show through in any state.
// `ref` reaches the <Svg>, so the native tab bar can be handed a PNG of the very same glyph (shell/TabIcons).
export type IconProps = { size?: number; color?: string; strokeWidth?: number; ref?: Ref<Svg> };

function Base({ size = 20, color = colors.text, strokeWidth = 2, children, ref }: IconProps & { children: ReactNode }) {
  return (
    <Svg ref={ref} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" color={color}>
      {children}
    </Svg>
  );
}
const icon = (paths: (c: string) => ReactNode) =>
  function Icon(props: IconProps) {
    return <Base {...props}>{paths(props.color ?? colors.text)}</Base>;
  };

const solid = (d: string) => icon((c) => <Path fill={c} fillRule="evenodd" stroke="none" d={d} />);

/** Muted variant: the glyph is cut where the slash crosses it. */
const slashed = (paths: (c: string) => ReactNode, slash = 'M3 3l18 18') =>
  function SlashedIcon(props: IconProps) {
    const id = `m${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
    const c = props.color ?? colors.text;
    return (
      <Base {...props}>
        <Defs>
          <Mask id={id}>
            <Rect width="24" height="24" fill="white" stroke="none" />
            <Path d={slash} stroke="black" strokeWidth={5.5} />
          </Mask>
        </Defs>
        <G mask={`url(#${id})`}>{paths(c)}</G>
        <Path d={slash} />
      </Base>
    );
  };

const mic = (c: string) => (
  <>
    <Rect x="8.5" y="2" width="7" height="12.5" rx="3.5" fill={c} stroke="none" />
    <Path d="M5 11a7 7 0 0 0 14 0" />
    <Path d="M12 18v3.5" />
  </>
);
const headphones = (c: string) => (
  <>
    <Path d="M3.5 15v-3a8.5 8.5 0 0 1 17 0v3" />
    <Rect x="2.5" y="13.5" width="5.5" height="8" rx="2.2" fill={c} stroke="none" />
    <Rect x="16" y="13.5" width="5.5" height="8" rx="2.2" fill={c} stroke="none" />
  </>
);
const video = (c: string) => (
  <>
    <Rect x="1.5" y="6" width="14" height="12" rx="3" fill={c} stroke="none" />
    <Path d="M17 10.3 21.4 7.6a.6.6 0 0 1 .9.5v7.8a.6.6 0 0 1-.9.5L17 13.7z" fill={c} stroke="none" />
  </>
);
const bell = (c: string) => (
  <Path fill={c} stroke="none" d="M12 2a7 7 0 0 1 7 7c0 3 .6 4.7 2 6.7.6.9-.1 2.1-1.2 2.1H4.2c-1.1 0-1.8-1.2-1.2-2.1C4.4 13.7 5 12 5 9a7 7 0 0 1 7-7ZM9 19.5a3.1 3.1 0 0 0 6 0Z" />
);
const PHONE =
  'M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z';

export const MicIcon = icon(mic);
export const MicSlashIcon = slashed(mic);
export const HeadphonesIcon = icon(headphones);
// Keep both ear cushions recognisable at participant-list sizes.
export const HeadphonesSlashIcon = slashed(headphones, 'M2.5 5.5l16 16');
export const VideoIcon = icon(video);
export const VideoSlashIcon = slashed(video);
export const HashIcon = icon(() => <Path d="M4.5 9h15M4 15h15M10 3.5 8 20.5M16 3.5l-2 17" />);
export const BellIcon = icon(bell);
export const BellSlashIcon = slashed(bell);
export const SpeakerIcon = icon((c) => (
  <>
    <Path d="M3 9.2h3.6L11.2 5v14l-4.6-4.2H3z" fill={c} strokeWidth={1.5} />
    <Path d="M15 9a4.2 4.2 0 0 1 0 6" />
    <Path d="M18 6.3a8 8 0 0 1 0 11.4" />
  </>
));
export const ScreenIcon = solid(
  'M4 2.5h16a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-6v2h2a1 1 0 0 1 0 2H8a1 1 0 0 1 0-2h2v-2H4a3 3 0 0 1-3-3v-9a3 3 0 0 1 3-3Z' +
  'M12 5.1 7 10.3 8.6 12 11 9.4v5.1h2V9.4l2.4 2.6 1.6-1.7Z',
);
export const PhoneDownIcon = solid('M1.2 12.1C2.5 9.3 7.4 7.5 12 7.5s9.5 1.8 10.8 4.6c.5 1.1.05 2.6-.55 3.75-.37.72-1.12 1.05-1.94.84l-3.68-1.15a1.65 1.65 0 0 1-1.14-1.7l.1-2.1a13.2 13.2 0 0 0-7.18 0l.1 2.1a1.65 1.65 0 0 1-1.14 1.7l-3.68 1.15c-.82.21-1.57-.12-1.94-.84-.6-1.15-1.05-2.65-.55-3.75Z');
export const PhoneIcon = icon((c) => <Path transform="translate(12 12) scale(0.86) translate(-12 -12)" fill={c} stroke="none" d={PHONE} />);
/** The iOS system output picker can route audio to headphones, the phone or a wireless device. */
export const AudioRouteIcon = icon((c) => (
  <>
    <Path d="M5.5 18.7a9.5 9.5 0 1 1 13 0M8.3 15.8a5.5 5.5 0 1 1 7.4 0" />
    <Path d="M12 14.2 6.7 22h10.6Z" fill={c} stroke="none" />
  </>
));
export const EarpieceIcon = solid(
  'M8 1h8a3 3 0 0 1 3 3v16a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V4a3 3 0 0 1 3-3ZM10 3h4a1 1 0 1 1 0 2h-4a1 1 0 1 1 0-2ZM10.5 18.5h3a1 1 0 0 1 0 2h-3a1 1 0 0 1 0-2Z',
);
export const ClockIcon = solid('M2 12a10 10 0 1 0 20 0 10 10 0 0 0-20 0ZM11 6h2v5.5l4 2.5-1.2 1.8-4.8-3Z');
export const GearIcon = solid(
  'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z' +
  'M8.25 12a3.75 3.75 0 1 0 7.5 0 3.75 3.75 0 1 0-7.5 0Z',
);
const person = 'M4.5 7a4.25 4.25 0 1 0 8.5 0 4.25 4.25 0 1 0-8.5 0ZM1 19.3C1 15.7 4 13 8.75 13s7.75 2.7 7.75 6.3c0 2.6-15.5 2.6-15.5 0Z';
export const UsersIcon = solid(
  person + 'M14 10.7a6 6 0 0 0 .3-6.6 3.8 3.8 0 1 1-.3 6.6ZM15.6 13c4.6-.5 7.4 1.7 7.4 5.4 0 .9-2 1.5-4.9 1.5.3-3.1-1-5.4-2.5-6.9Z',
);
/** Two conversations for the Chats tab. The single bubble opens one conversation. */
export const ChatsIcon = solid(
  'M4.5 2H14a3.5 3.5 0 0 1 3.5 3.5v5A3.5 3.5 0 0 1 14 14H9l-5.5 4v-4.2A3.5 3.5 0 0 1 1 10.5v-5A3.5 3.5 0 0 1 4.5 2Z' +
  'M19 8h.5A3.5 3.5 0 0 1 23 11.5v4a3.5 3.5 0 0 1-2.6 3.4v3.6L15.5 19h-4a3.5 3.5 0 0 1-3.1-2l2-1.5H14a5 5 0 0 0 5-5Z',
);
export const PlusIcon = icon(() => <Path d="M12 5v14M5 12h14" />);
export const ArrowUpIcon = icon(() => <Path d="M12 19V5m-6.5 6.5L12 5l6.5 6.5" />);
export const SearchIcon = icon(() => (
  <>
    <Circle cx="11" cy="11" r="7" />
    <Path d="m20 20-3.5-3.5" />
  </>
));
export const BubbleIcon = icon((c) => <Path fill={c} stroke="none" d="M6 3.5h12A3.5 3.5 0 0 1 21.5 7v8a3.5 3.5 0 0 1-3.5 3.5h-6.2l-4.4 3.3a.8.8 0 0 1-1.3-.64V18.5H6A3.5 3.5 0 0 1 2.5 15V7A3.5 3.5 0 0 1 6 3.5z" />);
export const ChevronDownIcon = icon(() => <Path d="m6 9 6 6 6-6" />);
export const ChevronLeftIcon = icon(() => <Path d="m15 18-6-6 6-6" />);
export const ChevronRightIcon = icon(() => <Path d="m9 18 6-6-6-6" />);
export const DotsIcon = icon((c) => (
  <>
    <Circle cx="5" cy="12" r="1.6" fill={c} stroke="none" />
    <Circle cx="12" cy="12" r="1.6" fill={c} stroke="none" />
    <Circle cx="19" cy="12" r="1.6" fill={c} stroke="none" />
  </>
));
export const CheckIcon = icon(() => <Path d="M20 6 9 17l-5-5" />);
export const XIcon = icon(() => <Path d="M18 6 6 18M6 6l12 12" />);
export const PencilIcon = solid('M15 4.2 16.4 3a3.2 3.2 0 0 1 4.6 4.5l-1.4 1.3ZM13.7 5.6l4.7 4.6L8 20.6l-6 1.3 1.3-6Z');
export const TrashIcon = solid(
  'M9 2h6a2.5 2.5 0 0 1 2.5 2.5H21v2H3v-2h3.5A2.5 2.5 0 0 1 9 2ZM5 8h14l-1 12a2.2 2.2 0 0 1-2.2 2H8.2A2.2 2.2 0 0 1 6 20ZM9 10h1.8v9H9Zm4.2 0H15v9h-1.8Z',
);
export const CameraIcon = solid(
  'M4 6.5h3L9 3.5h6l2 3h3A3 3 0 0 1 23 9.5v8a3 3 0 0 1-3 3H4a3 3 0 0 1-3-3v-8a3 3 0 0 1 3-3ZM8 13a4 4 0 1 0 8 0 4 4 0 1 0-8 0Z',
);
const userWithBadge = (badge: string) => icon((c) => (
  <>
    <Path fill={c} stroke="none" d={person} />
    <Path d={badge} strokeWidth={2.2} />
  </>
));
export const UserPlusIcon = userWithBadge('M19 7v7M22.5 10.5h-7');
export const UserCheckIcon = userWithBadge('m15.5 10.5 2.5 2.5 4.5-5');
export const DownloadIcon = icon(() => <Path d="M12 4v11m-5-5 5 5 5-5M5 20h14" />);
export const DocumentIcon = solid(
  'M6 1.5h7V7a2 2 0 0 0 2 2h5v11a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 20V4A2.5 2.5 0 0 1 6 1.5ZM15 2l5 5h-5ZM7 12v2h9v-2ZM7 16v2h6v-2Z',
);
export const CopyIcon = solid('M5 2h8a3 3 0 0 1 3 3v1H10a4 4 0 0 0-4 4v6H5a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3ZM10.5 8H19a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-8a3 3 0 0 1-3-3v-8a3 3 0 0 1 2.5-3Z');
export const LinkIcon = icon(() => (
  <>
    <Path d="M10 13.5a4.5 4.5 0 0 0 6.4.3l3.2-3.2a4.5 4.5 0 0 0-6.4-6.4l-1.8 1.8" />
    <Path d="M14 10.5a4.5 4.5 0 0 0-6.4-.3l-3.2 3.2a4.5 4.5 0 0 0 6.4 6.4l1.8-1.8" />
  </>
));
export const ExternalLinkIcon = icon(() => (
  <>
    <Path d="M14.5 3.5h6v6M20.5 3.5 11 13" />
    <Path d="M18.5 14v4a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 18V8A2.5 2.5 0 0 1 6 5.5h4" />
  </>
));
export const ShareIcon = solid(
  'M12 1 6.5 6.5 8 8l3-3v10h2V5l3 3 1.5-1.5ZM6 9h3v6a3 3 0 0 0 6 0V9h3a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3Z',
);
export const RefreshIcon = icon(() => <Path d="M20 11a8 8 0 0 0-14.6-4.5M4 4v3.5h3.5M4 13a8 8 0 0 0 14.6 4.5M20 20v-3.5h-3.5" />);
export const LogoutIcon = icon(() => (
  <>
    <Path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <Path d="m16 17 5-5-5-5" />
    <Path d="M21 12H9" />
  </>
));
export const ReplyIcon = solid('M2 11 11 3v5c7.4 0 11 4 11 12-2.4-4.1-5.1-6-11-6v5Z');
export const SmileIcon = solid(
  'M2 12a10 10 0 1 0 20 0 10 10 0 0 0-20 0ZM7.5 9.5a1.25 1.25 0 1 0 2.5 0 1.25 1.25 0 1 0-2.5 0ZM14 9.5a1.25 1.25 0 1 0 2.5 0 1.25 1.25 0 1 0-2.5 0ZM6.5 14a5.7 5.7 0 0 0 11 0h-2a3.8 3.8 0 0 1-7 0Z',
);
export const PaperclipIcon = icon(() => (
  <Path strokeWidth={2.7} d="M21.3 11 12.9 19.4a5.93 5.93 0 0 1-8.4-8.4l7-7a4 4 0 0 1 5.66 5.66l-7 7a2.04 2.04 0 0 1-2.88-2.88l5-5" />
));
export const AtIcon = icon(() => (
  <>
    <Circle cx="12" cy="12" r="4" />
    <Path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
  </>
));
export const GlobeIcon = solid(
  'M7.8 3a10 10 0 0 0-5.75 8h4.2C6.4 7 7.1 4.8 7.8 3ZM16.2 3a10 10 0 0 1 5.75 8h-4.2c-.15-4-.85-6.2-1.55-8ZM8.2 11C8.5-.8 15.5-.8 15.8 11Z' +
  'M7.8 21a10 10 0 0 1-5.75-8h4.2c.15 4 .85 6.2 1.55 8ZM16.2 21a10 10 0 0 0 5.75-8h-4.2c-.15 4-.85 6.2-1.55 8ZM8.2 13c.3 11.8 7.3 11.8 7.6 0Z',
);
export const MailIcon = solid(
  'M2 6.5A2.5 2.5 0 0 1 4.5 4h15A2.5 2.5 0 0 1 22 6.5L12 13ZM2 9l10 6.5L22 9v8.5a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 17.5Z',
);
export const KeyIcon = solid('M12 11 21 2l1.5 1.5-1.6 1.6L23 7.2 20.8 9.4l-2.1-2.1-1.8 1.8 2.1 2.1-2.3 2.3-2.1-2.1-1.6 1.6A6 6 0 1 1 12 11ZM5.5 16a2 2 0 1 0 4 0 2 2 0 1 0-4 0Z');
export const UserIcon = solid('M7.5 6.5a4.5 4.5 0 1 0 9 0 4.5 4.5 0 1 0-9 0ZM3 19.5C3 15.3 6.8 13 12 13s9 2.3 9 6.5c0 3.2-18 3.2-18 0Z');
