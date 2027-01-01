import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Label, Popover, Slider } from '@heroui/react';
import { t, useT } from '../i18n';
import type { Attachment } from '../types';
import { DownloadIcon, PlayIcon, SpeakerIcon, SpeakerSlashIcon, XIcon } from '../ui/icons';
import { useAttachmentMenu } from './AttachmentMenu';
import { useStore } from '../store';
import { isGifId, loadChatGif, type Gif } from './giphy';
import { isKlipySlug, klipySlug } from './klipy';
import { FavoriteGifButton, toggleFavorite } from './GifPanel';
import { usePersonalItems } from './expressionPreferences';

const SINGLE_MAX_W = 420;
const SINGLE_MAX_H = 360;
const TILE = 180;

/** Pictures, video, audio and files under a message. */
export function MessageAttachments({ attachments }: { attachments: Attachment[] }) {
  const images = attachments.filter((a) => !a.kind);
  const files = attachments.filter((a) => a.kind === 'file');
  const gifs = attachments.filter((a) => a.kind === 'giphy' || a.kind === 'klipy');
  const stickers = attachments.filter((a) => a.kind === 'sticker');
  return (
    <>
      <MessageImages attachments={images} />
      {gifs.map((gif) => gif.gifId && <GifAttachment key={gif.kind + ':' + gif.gifId} id={gif.gifId} provider={gif.kind === 'klipy' ? 'klipy' : 'giphy'} />)}
      {stickers.map((sticker) => <StickerAttachment key={sticker.url} sticker={sticker} />)}
      {files.length > 0 && (
        <div className="mt-1 flex flex-col gap-1.5">
          {files.map((f) => {
            const media = playable(f.name);
            return media ? <MediaFile key={f.url} file={f} kind={media} /> : <FileCard key={f.url} file={f} />;
          })}
        </div>
      )}
    </>
  );
}

function StickerAttachment({ sticker }: { sticker: Attachment }) {
  const { t } = useT();
  const [failed, setFailed] = useState(false);
  const [play, setPlay] = useState(false);
  if (failed) return <p className="mt-1 text-sm text-muted">{t('chat.sticker.unavailable')}</p>;
  return (
    <div className="relative mt-1 w-fit">
      <picture>
        {sticker.animated && !play && <source media="(prefers-reduced-motion: reduce)" srcSet={sticker.url + '?still=true'} />}
        <img src={sticker.url} width={sticker.width} height={sticker.height} alt={sticker.description || sticker.name || t('chat.expression.sticker')} loading="lazy" onError={() => setFailed(true)} className="block h-auto max-h-40 w-auto max-w-40 object-contain" />
      </picture>
      {sticker.animated && !play && <button type="button" aria-label={t('chat.sticker.play')} onClick={() => setPlay(true)} className="absolute inset-0 grid place-items-center motion-safe:hidden"><span className="rounded-full bg-black/75 p-2 text-white" aria-hidden="true"><PlayIcon size={18} /></span></button>}
    </div>
  );
}

function GifAttachment({ id, provider }: { id: string; provider: 'klipy' | 'giphy' }) {
  const apiKey = useStore((s) => provider === 'klipy' ? s.klipyKey : s.giphyKey);
  return (provider === 'klipy' ? isKlipySlug(id) : isGifId(id)) ? <ChatGif key={apiKey + ':' + id} id={id} apiKey={apiKey} provider={provider} /> : null;
}

function ChatGif({ id, apiKey, provider }: { id: string; apiKey: string; provider: 'klipy' | 'giphy' }) {
  const { t } = useT();
  const user = useStore((s) => s.me?.id);
  const [favorites, saveFavorites] = usePersonalItems('favorite-gifs', user);
  const frame = useRef<HTMLDivElement>(null);
  const [gif, setGif] = useState<Gif | null | undefined>(undefined);
  const [play, setPlay] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!apiKey || !frame.current) return;
    let active = true;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void loadChatGif(apiKey, id, provider).then((result) => { if (active) setGif(result); });
    }, { rootMargin: '120px' });
    observer.observe(frame.current);
    return () => { active = false; observer.disconnect(); };
  }, [apiKey, id, provider]);

  if (!apiKey || gif === null || failed) {
    return <p className="mt-1 text-sm text-muted">{t('chat.gif.unavailable')}</p>;
  }

  return (
    <figure
      ref={frame}
      aria-busy={!gif}
      style={gif ? { aspectRatio: gif.aspect, maxWidth: Math.min(320, 300 * gif.aspect) } : undefined}
      className={`group relative mt-1 aspect-[4/3] w-full max-w-xs overflow-hidden rounded-card ${gif ? '' : 'bg-default'}`}
    >
      {gif && (
        <>
          <picture>
            {!play && <source media="(prefers-reduced-motion: reduce)" srcSet={gif.preview} />}
            <img src={gif.animated} alt={gif.title} onError={() => setFailed(true)} referrerPolicy="no-referrer" className="block h-full w-full object-contain" />
          </picture>
          {!play && (
            <button type="button" aria-label={t('chat.gif.play')} onClick={() => setPlay(true)} className="absolute inset-0 grid place-items-center motion-safe:hidden">
              <span className="rounded-full bg-black/75 p-2 text-white" aria-hidden="true"><PlayIcon size={18} /></span>
            </button>
          )}
          {gif.credit && <figcaption className="pointer-events-none absolute bottom-1 left-1 max-w-[90%] truncate rounded-full bg-black/80 px-2 py-0.5 text-xs text-white">{gif.credit}</figcaption>}
          {provider === 'klipy' && <FavoriteGifButton saved={favorites.some((saved) => klipySlug(saved) === gif.id)} onPress={() => saveFavorites(toggleFavorite(favorites, gif.id))} />}
        </>
      )}
    </figure>
  );
}

export function fileSize(bytes = 0) {
  if (bytes < 1024) return t('chat.size.b', { n: bytes });
  if (bytes < 1024 * 1024) return t('chat.size.kb', { n: (bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0) });
  return t('chat.size.mb', { n: (bytes / 1024 / 1024).toFixed(1) });
}

// What the server sends as video or audio (PLAYABLE_TYPES in uploads.py), by the same extensions.
const VIDEO = new Set(['mp4', 'm4v', 'mov', 'webm', 'ogv']);
const AUDIO = new Set(['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac']);

function playable(name = ''): 'video' | 'audio' | null {
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return VIDEO.has(ext) ? 'video' : AUDIO.has(ext) ? 'audio' : null;
}

/**
 * Video and audio play right in the chat, with the browser's own controls in their dark look. A codec the browser
 * can't play falls back to the plain file card, so it can still be downloaded.
 */
function MediaFile({ file, kind }: { file: Attachment; kind: 'video' | 'audio' }) {
  const [failed, setFailed] = useState(false);
  const [volume, setVolume] = useState(loadMediaVolume);
  const [muted, setMuted] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const { open, menu } = useAttachmentMenu();
  // The browser's own player has no volume slider in Safari, and one laid out inside the card pushes it out of shape.
  useEffect(() => {
    if (audio.current) audio.current.volume = volume;
  }, [volume]);
  if (failed) return <FileCard file={file} />;
  if (kind === 'video') {
    return (
      <>
        <video
          src={file.url}
          controls
          preload="metadata"
          playsInline
          onError={() => setFailed(true)}
          onContextMenu={open(file)}
          className="max-h-[360px] w-full max-w-[420px] rounded-row bg-black [color-scheme:dark]"
        />
        {menu}
      </>
    );
  }
  const changeVolume = (value: number) => {
    setVolume(value);
    saveMediaVolume(value);
  };
  return (
    <>
      <div onContextMenu={open(file)} className="flex w-full max-w-[420px] flex-col gap-2 rounded-panel bg-default px-4 py-3">
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[14px] text-foreground">{file.name}</span>
          <span className="shrink-0 text-[12px] text-muted">{fileSize(file.size)}</span>
          <MediaVolume volume={volume} silent={muted || volume === 0} onChange={changeVolume} />
        </span>
        <audio
          ref={audio} src={file.url} controls preload="metadata"
          onVolumeChange={({ currentTarget }) => {
            // The native player has independent mute and volume controls.
            setMuted(currentTarget.muted);
            setVolume(currentTarget.volume);
          }}
          onError={() => setFailed(true)}
          className="h-9 w-full [color-scheme:dark]"
        />
      </div>
      {menu}
    </>
  );
}

const MEDIA_VOLUME_KEY = 'atrium_media_volume';

function loadMediaVolume() {
  try {
    const raw = localStorage.getItem(MEDIA_VOLUME_KEY);
    // No saved value means full volume: Number(null) is 0, which used to start every player muted.
    if (raw === null || raw === '') return 1;
    const saved = Number(raw);
    return Number.isFinite(saved) ? Math.min(1, Math.max(0, saved)) : 1;
  } catch {
    return 1;
  }
}

function saveMediaVolume(value: number) {
  try {
    localStorage.setItem(MEDIA_VOLUME_KEY, String(value));
  } catch {
    // Not remembered; still applied to this player.
  }
}

/** The speaker in the file's header: a popover with the player's volume, kept out of the player's own layout. */
function MediaVolume({ volume, silent, onChange }: { volume: number; silent: boolean; onChange: (value: number) => void }) {
  const { t } = useT();
  const label = t('chat.attach.volume');
  const title = silent ? t('chat.attach.silent') : label;
  return (
    <Popover>
      <Popover.Trigger
        aria-label={title}
        title={title}
        className={`flex size-7 shrink-0 items-center justify-center rounded-full outline-none transition-colors hover:bg-white/[0.08] hover:text-foreground aria-expanded:bg-white/[0.08] aria-expanded:text-foreground data-[focus-visible=true]:ring-2 data-[focus-visible=true]:ring-focus ${silent ? 'text-foreground' : 'text-muted'}`}
      >
        {silent ? <SpeakerSlashIcon size={16} /> : <SpeakerIcon size={16} />}
      </Popover.Trigger>
      <Popover.Content placement="bottom end" className="w-56">
        <Popover.Dialog aria-label={label} className="flex flex-col gap-4 p-4 outline-none">
          <Slider
            value={volume}
            onChange={(value) => onChange(Array.isArray(value) ? value[0] : value)}
            minValue={0}
            maxValue={1}
            step={0.01}
            formatOptions={{ style: 'percent' }}
            className="w-full"
          >
            <Label>{label}</Label>
            <Slider.Output />
            <Slider.Track>
              <Slider.Fill />
              <Slider.Thumb />
            </Slider.Track>
          </Slider>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}

/** Any non-picture file: its type in a circle, name, size, and the whole card downloads it. */
function FileCard({ file }: { file: Attachment }) {
  const { t } = useT();
  const ext = (file.name ?? '').split('.').pop()?.slice(0, 4).toUpperCase() || t('chat.attach.fileExt');
  const { open, menu } = useAttachmentMenu();
  return (
    <>
      <a
        href={file.url}
        download={file.name}
        onContextMenu={open(file)}
        className="flex w-full max-w-[420px] items-center gap-3 rounded-full bg-default py-2 pl-2 pr-4 transition-colors hover:bg-surface-tertiary"
      >
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white text-[10px] font-semibold text-black">{ext}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] text-foreground">{file.name}</span>
          <span className="block text-[12px] text-muted">{fileSize(file.size)}</span>
        </span>
        <DownloadIcon size={18} className="shrink-0 text-muted" />
      </a>
      {menu}
    </>
  );
}

/** Images under a message. Space is reserved from the stored size so the chat doesn't jump while they load. */
function MessageImages({ attachments }: { attachments: Attachment[] }) {
  const { t } = useT();
  const [open, setOpen] = useState<Attachment | null>(null);
  const { open: openMenu, menu } = useAttachmentMenu();
  if (attachments.length === 0) return null;
  const single = attachments.length === 1;

  return (
    <>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {attachments.map((a) => {
          // One image keeps its shape; several become equal square tiles.
          const scale = Math.min(1, SINGLE_MAX_W / a.width, SINGLE_MAX_H / a.height);
          const width = single ? Math.max(1, Math.round(a.width * scale)) : TILE;
          const height = single ? Math.max(1, Math.round(a.height * scale)) : TILE;
          return (
            <button
              key={a.url}
              type="button"
              onClick={() => setOpen(a)}
              onContextMenu={openMenu(a)}
              aria-label={t('chat.attach.openImage')}
              className="max-w-full cursor-zoom-in overflow-hidden rounded-row bg-default outline-none focus-visible:ring-2 focus-visible:ring-accent"
              style={{ width, aspectRatio: `${width} / ${height}` }}
            >
              {/* The small preview in the chat; the full picture only in the lightbox. */}
              <img src={a.previewUrl ?? a.url} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
            </button>
          );
        })}
      </div>
      {open && <Lightbox image={open} onClose={() => setOpen(null)} onContextMenu={openMenu(open)} />}
      {menu}
    </>
  );
}

function Lightbox({ image, onClose, onContextMenu }: { image: Attachment; onClose: () => void; onContextMenu: (e: MouseEvent<HTMLElement>) => void }) {
  const { t } = useT();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('chat.attach.image')}
      onClick={onClose}
      className="fixed inset-0 z-50 flex cursor-zoom-out flex-col items-center justify-center gap-3 bg-black/85 p-6"
    >
      <button
        type="button"
        aria-label={t('common.close')}
        onClick={onClose}
        className="absolute right-5 top-5 flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20"
      >
        <XIcon size={20} />
      </button>
      <img src={image.url} alt="" onContextMenu={onContextMenu} className="max-h-[calc(100vh-96px)] max-w-full rounded-fine object-contain" />
      <a
        href={image.url}
        target="_blank"
        rel="noreferrer noopener"
        onClick={(e) => e.stopPropagation()}
        className="text-[14px] text-white/70 hover:text-white hover:underline"
      >
        {t('chat.attach.openTab')}
      </a>
    </div>,
    document.body,
  );
}
