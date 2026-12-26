import { Room, RoomEvent, Track, type RemoteTrackPublication } from 'livekit-client';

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
  let offscreen = false;

  const resume = (publication: RemoteTrackPublication) => {
    paused.delete(publication);
    if (!publication.isDesired) return;
    publication.setEnabled(true);
    // An explicit "enabled" outranks LiveKit's own rule (no video for tiles that aren't shown) for good. There is no
    // public way to take it back, so the choice is dropped here and the publication asked to report again.
    Reflect.deleteProperty(publication, 'requestedDisabled');
    publication.emitTrackUpdate();
  };

  const sync = () => {
    for (const participant of room.remoteParticipants.values()) {
      for (const publication of participant.trackPublications.values()) {
        if (publication.kind !== Track.Kind.Video || !publication.isSubscribed) continue;
        const pause = offscreen && !inOwnWindow(publication);
        if (pause && !paused.has(publication)) {
          paused.add(publication);
          publication.setEnabled(false);
        } else if (!pause && paused.has(publication)) {
          resume(publication);
        }
      }
    }
  };

  const painted = () => {
    frame = 0;
    missed = 0;
    if (!offscreen) return;
    offscreen = false;
    sync();
  };

  const timer = setInterval(() => {
    if (frame) {
      missed++;
      if (missed >= MISSED) {
        offscreen = true;
        // Every time, not only at the start: a stream's own window may have been closed since.
        sync();
      }
    } else {
      frame = requestAnimationFrame(painted);
    }
  }, CHECK_MS);

  const forget = (_track: unknown, publication: RemoteTrackPublication) => paused.delete(publication);
  room
    .on(RoomEvent.TrackSubscribed, sync)
    .on(RoomEvent.TrackUnsubscribed, forget)
    .once(RoomEvent.Disconnected, () => {
      clearInterval(timer);
      cancelAnimationFrame(frame);
      room.off(RoomEvent.TrackSubscribed, sync).off(RoomEvent.TrackUnsubscribed, forget);
      paused.clear();
    });
}
