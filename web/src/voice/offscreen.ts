import { Room, RoomEvent, Track, type RemoteTrackPublication } from 'livekit-client';
import { isCallBackground, setUnpainted, watchCallBackground } from './background';

/**
 * Other people's video stops while this window isn't on screen: behind a full-screen game, minimised or in the tray.
 * LiveKit does this by itself in a browser tab, but the desktop app turns background throttling off (calls must ring),
 * so there the page always reads as "visible" and kept downloading and decoding pictures nobody saw.
 *
 * What gives it away is painting: a window that isn't on screen gets no animation frames. Sound is never touched, and
 * neither is a video that is out in its own window (StreamWindow).
 */

const CHECK_MS = 2_000;
/** Checks in a row without a single frame. More than one, so a page that was only busy doesn't count. */
const MISSED = 3;

function inOwnWindow(publication: RemoteTrackPublication) {
  return !!publication.videoTrack?.attachedElements.some((el) => el.ownerDocument !== document || document.pictureInPictureElement === el);
}

/** Runs until the room disconnects, however the call ends. */
export function pauseVideoOffscreen(room: Room) {
  const paused = new Set<RemoteTrackPublication>();
  let frame = 0;
  let missed = 0;

  // LiveKit retains the explicit pause on the publication even if the track is detached.
  // Hand control back to adaptive streaming without first requesting an invisible track.
  const releasePause = (publication: RemoteTrackPublication, detached = false) => {
    if (!paused.delete(publication)) return;
    const adaptive = 'requestedDisabled' in publication && Reflect.deleteProperty(publication, 'requestedDisabled');
    if (detached || !publication.isDesired) return;
    if (adaptive) publication.emitTrackUpdate();
    else publication.setEnabled(true);
  };

  const sync = () => {
    for (const participant of room.remoteParticipants.values()) {
      for (const publication of participant.trackPublications.values()) {
        if (publication.kind !== Track.Kind.Video || !publication.isSubscribed) continue;
        const pause = isCallBackground() && !inOwnWindow(publication);
        if (pause && !paused.has(publication)) {
          paused.add(publication);
          publication.setEnabled(false);
        } else if (!pause && paused.has(publication)) {
          releasePause(publication);
        }
      }
    }
  };

  const painted = () => {
    frame = 0;
    missed = 0;
    setUnpainted(false);
  };

  const unwatch = watchCallBackground(sync);
  if (isCallBackground()) sync();
  const timer = setInterval(() => {
    if (frame) {
      missed++;
      if (missed >= MISSED) setUnpainted(true);
    } else {
      frame = requestAnimationFrame(painted);
    }
    // A detached stream window may have opened or closed since the last check.
    if (isCallBackground()) sync();
  }, CHECK_MS);

  const forget = (_track: unknown, publication: RemoteTrackPublication) => releasePause(publication, true);
  room
    .on(RoomEvent.TrackSubscribed, sync)
    .on(RoomEvent.TrackUnsubscribed, forget)
    .once(RoomEvent.Disconnected, () => {
      unwatch();
      setUnpainted(false);
      clearInterval(timer);
      cancelAnimationFrame(frame);
      room.off(RoomEvent.TrackSubscribed, sync).off(RoomEvent.TrackUnsubscribed, forget);
      for (const publication of paused) releasePause(publication, true);
    });
}
