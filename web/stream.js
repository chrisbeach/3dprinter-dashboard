// The chamber camera's player: go2rtc's (WebRTC, MSE fallback) set up for a wall screen — muted, no controls, and
// letting go of its stream the moment it leaves the page. printer-screen.js sets `src` to the service's relay of
// go2rtc's socket, and removes the player whenever the page is hidden or the printer is not heard from.

import { VideoRTC } from './vendor/go2rtc/video-rtc.js';

export class KioskStream extends VideoRTC {
  constructor() {
    super();
    this.media = 'video';            // muted: no audio track is even requested
    this.visibilityCheck = false;    // the page decides when the player exists
    this.DISCONNECT_TIMEOUT = 0;     // a removed player lets go of its stream at once
    this.RECONNECT_TIMEOUT = 3000;
  }
  oninit() {
    super.oninit();
    this.video.controls = false;
    this.video.muted = true;
  }
}
