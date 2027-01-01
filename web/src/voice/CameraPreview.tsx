import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { useStore } from '../store';
import { Dialog } from '../ui/Dialog';
import { field, Primary, Quiet } from '../ui/settings';
import { Track } from 'livekit-client';
import { deviceChoice, refreshDevices, setPreferredDevice, useDeviceInventory } from './devices';
import { DeviceHint } from './VoiceDevices';
import { toggleCamera } from './voice';

/** The camera as the call would see it, before it goes on: the picture, the camera to use, and "Turn on camera". */
export function CameraPreview({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  const room = useStore((s) => s.room);
  const cameraOn = useStore((s) => s.cameraOn);
  const [initial] = useState({ room, cameraOn });
  const inventory = useDeviceInventory();
  const choice = deviceChoice(inventory, 'videoinput');
  const deviceId = choice.current;
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const capture = useRef<MediaStream | null>(null);
  const pick = (id: string) => { void setPreferredDevice('videoinput', id); };

  useEffect(() => {
    if (initial.room !== room || initial.cameraOn !== cameraOn) onClose();
  }, [room, cameraOn, initial, onClose]);

  useEffect(() => {
    if (initial.room !== room || initial.cameraOn !== cameraOn) return;
    let stopped = false;
    const player = video.current;
    let track: MediaStreamTrack | undefined;
    setFailed(false);
    setReady(false);
    const fail = () => { if (!stopped) { setFailed(true); setReady(false); } };
    const open = async () => {
      // A preview of an active camera borrows the published track. Closing the dialog must
      // neither stop that track nor acquire a new one if the user turns the camera off.
      if (cameraOn) {
        track = room?.localParticipant.getTrackPublication(Track.Source.Camera)?.track?.mediaStreamTrack;
      } else {
        const stream = await navigator.mediaDevices.getUserMedia({ video: deviceId === 'default' ? true : { deviceId: { exact: deviceId } } });
        if (stopped) return stream.getTracks().forEach((item) => item.stop());
        capture.current = stream;
        track = stream.getVideoTracks()[0];
      }
      if (!track || track.readyState !== 'live') return fail();
      if (player) player.srcObject = new MediaStream([track]);
      track.addEventListener('ended', fail, { once: true });
    };
    void open().catch(fail).finally(() => { if (!stopped) void refreshDevices(); });
    return () => {
      stopped = true;
      track?.removeEventListener('ended', fail);
      if (player) player.srcObject = null;
      capture.current?.getTracks().forEach((item) => item.stop());
      capture.current = null;
    };
  }, [cameraOn, room, deviceId, initial]);

  return (
    <Dialog
      title={t('voice.camera.preview')}
      onClose={onClose}
      footer={
        <>
          <Quiet onClick={onClose}>{t('common.cancel')}</Quiet>
          {room && !cameraOn && (
            <Primary
              className="whitespace-nowrap"
              isDisabled={!ready || choice.pending || failed}
              onPress={() => {
                if (useStore.getState().room !== room || !capture.current?.getVideoTracks().some((track) => track.readyState === 'live')) return;
                capture.current.getTracks().forEach((track) => track.stop());
                onClose();
                void toggleCamera();
              }}
            >
              {t('voice.camera.on')}
            </Primary>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="relative aspect-video overflow-hidden rounded-row bg-black">
          <video ref={video} autoPlay muted playsInline onPlaying={() => setReady(true)} className="h-full w-full -scale-x-100 object-cover" />
          {failed && (
            <p className="absolute inset-0 flex items-center justify-center px-6 text-center text-[14px] text-muted">{t(choice.missing ? 'voice.devices.unavailable' : 'voice.err.camera')}</p>
          )}
        </div>
        {!cameraOn && (
          <div>
            <select aria-label={t('voice.camera.choose')} value={deviceId} disabled={choice.pending}
              onChange={(event) => pick(event.target.value)} className={field}>
              {!choice.options.some((option) => option.id === deviceId) && <option value={deviceId} disabled>{choice.label}</option>}
              {choice.options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
            </select>
            <DeviceHint device={choice} onChange={pick} />
          </div>
        )}
      </div>
    </Dialog>
  );
}
