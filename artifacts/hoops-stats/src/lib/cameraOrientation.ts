/**
 * Works out how far the camera picture has to be turned before it is drawn
 * into the recording canvas, and how it fits that canvas.
 *
 * iPhone Duo: opening the phone turns the interface a quarter turn relative to
 * the rear cameras, so on the inner screen an upright picture is always the
 * OPPOSITE shape to the screen (tall on the wide screen, wide on the tall one).
 * Safari versions without WebKit bug 329983's fix still turn frames as if the
 * phone were closed: they arrive the SAME shape as the screen and a quarter
 * turn clockwise. Versions with the fix deliver them upright. Comparing the two
 * shapes tells the cases apart without knowing the iOS version. The regular
 * iPhone/iPad rule would get both wrong, so the inner screen has its own.
 */

export type VideoRotation = -90 | 0 | 90;

export type ScreenInfo = {
  viewportWidth: number;
  viewportHeight: number;
  /** Shorter side of `screen`, in CSS pixels. */
  screenShortSide: number;
  /** iPhone or iPad, including one that asks for desktop websites. */
  isAppleTouch: boolean;
  /** screen.orientation, or null where the browser lacks it. */
  orientationType: string | null;
  orientationAngle: number | null;
  /** Legacy window.orientation, or null where the browser lacks it. */
  windowOrientation: number | null;
};

export function readScreenInfo(): ScreenInfo {
  const legacy = (window as unknown as { orientation?: unknown }).orientation;
  const orientation = typeof screen !== "undefined" ? screen.orientation : undefined;
  const ua = navigator.userAgent;
  return {
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    screenShortSide: typeof screen !== "undefined" ? Math.min(screen.width, screen.height) : 0,
    isAppleTouch: /iPhone|iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1),
    orientationType: orientation?.type ?? null,
    orientationAngle: orientation?.angle ?? null,
    windowOrientation: typeof legacy === "number" ? legacy : null,
  };
}

/**
 * True on the iPhone Duo's inner screen. Apple offers web pages no fold signal
 * that is on by default, so this goes by size: the inner screen is 669 x 951
 * points (less Safari's bars). No other iPhone has a short side over 440, and
 * no iPad has a screen narrower than 744. The upper limit keeps out an iPhone
 * showing a desktop site, whose viewport is 980 wide.
 */
export function isDuoInnerScreen(info: ScreenInfo): boolean {
  const short = Math.min(info.viewportWidth, info.viewportHeight);
  return info.isAppleTouch && info.screenShortSide < 744 && short > 500 && short <= 700;
}

export function detectVideoRotation(videoWidth: number, videoHeight: number, info: ScreenInfo): VideoRotation {
  const videoIsLandscape = videoWidth > videoHeight;

  if (isDuoInnerScreen(info)) {
    const screenIsLandscape = info.viewportWidth > info.viewportHeight;
    return videoIsLandscape === screenIsLandscape ? -90 : 0;
  }

  // Use orientation APIs rather than window.innerWidth/innerHeight.
  // On iOS, innerWidth/innerHeight can lag by a full layout cycle after an
  // orientationchange event — so the delayed callback can still read stale
  // portrait dimensions. screen.orientation.type and window.orientation
  // update synchronously with the event.
  let deviceIsLandscape: boolean;
  if (info.orientationType) {
    deviceIsLandscape = info.orientationType.startsWith("landscape");
  } else if (info.windowOrientation !== null) {
    deviceIsLandscape = info.windowOrientation === 90 || info.windowOrientation === -90;
  } else {
    // Desktop fallback only — these browsers always have correct innerWidth.
    deviceIsLandscape = info.viewportWidth > info.viewportHeight;
  }

  // If video and device orientations already match, no canvas rotation needed.
  if (videoIsLandscape === deviceIsLandscape) return 0;

  if (videoIsLandscape) {
    // Portrait device, landscape camera.
    const angle = info.orientationAngle ?? info.windowOrientation ?? 0;
    return ((angle % 360) + 360) % 360 === 180 ? 90 : -90;
  }
  // Landscape device, portrait-reporting camera.
  //
  // IMPORTANT: screen.orientation.angle and window.orientation use OPPOSITE
  // conventions. Do NOT mix them after normalization.
  //   screen.orientation.angle: 90 = landscape-left → need -90°
  //                            270 = landscape-right → need +90°
  //   window.orientation (old iOS): -90 = landscape-left → need -90°
  //                                  90 = landscape-right → need +90°
  if (info.orientationAngle !== null) return info.orientationAngle === 270 ? 90 : -90;
  return info.windowOrientation === 90 ? 90 : -90;
}

/** Size of the picture once turned. */
export function turnedSize(videoWidth: number, videoHeight: number, rotation: VideoRotation) {
  return rotation === 0
    ? { width: videoWidth, height: videoHeight }
    : { width: videoHeight, height: videoWidth };
}

/**
 * Canvas (and so film) size, fixed for the whole recording. On the Duo's inner
 * screen held wide the upright picture is tall. Film stays 16:9 there, as on an
 * iPad, by trimming floor and ceiling; nothing is lost from the sides.
 */
export function recordingCanvasSize(videoWidth: number, videoHeight: number, rotation: VideoRotation, info: ScreenInfo) {
  const turned = turnedSize(videoWidth, videoHeight, rotation);
  if (!isDuoInnerScreen(info) || turned.width >= turned.height) return turned;
  // H.264 needs even sides.
  return { width: turned.width, height: Math.round((turned.width * 9) / 32) * 2 };
}

/**
 * Scale from the turned picture to the canvas. Normally the whole picture fits
 * inside ("contain"), so turning the phone mid-game only adds black bars. A
 * tall picture from the Duo's inner screen fills a wide canvas instead.
 */
export function pictureScale(
  turned: { width: number; height: number },
  canvas: { width: number; height: number },
  onDuoInnerScreen: boolean,
): number {
  const x = canvas.width / turned.width;
  const y = canvas.height / turned.height;
  const fill = onDuoInnerScreen && turned.height > turned.width && canvas.width > canvas.height;
  return fill ? Math.max(x, y) : Math.min(x, y);
}

/**
 * Where the turned picture sits on the recording screen, in the box's pixels.
 * The screen shows the whole film ("contain"), as viewers and the saved video
 * get it, with black bars where the box has another shape. With `fill` on, the
 * film covers the box and its edges run off the screen ("cover"). The picture
 * can reach past the film where pictureScale() fills it.
 */
export function previewPicture(
  box: { width: number; height: number },
  canvas: { width: number; height: number },
  turned: { width: number; height: number },
  onDuoInnerScreen: boolean,
  fill = false,
) {
  const x = box.width / canvas.width;
  const y = box.height / canvas.height;
  const filmScale = fill ? Math.max(x, y) : Math.min(x, y);
  const scale = filmScale * pictureScale(turned, canvas, onDuoInnerScreen);
  const centred = (width: number, height: number) =>
    ({ left: (box.width - width) / 2, top: (box.height - height) / 2, width, height });
  return {
    film: centred(canvas.width * filmScale, canvas.height * filmScale),
    picture: centred(turned.width * scale, turned.height * scale),
  };
}

/**
 * Turns a tap on the recording screen into a point of the turned picture (0–1),
 * or null when it landed on a black bar.
 */
export function tapToTurned(x: number, y: number, { film, picture }: ReturnType<typeof previewPicture>) {
  const inside = (r: typeof film) =>
    x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height;
  if (!inside(film) || !inside(picture)) return null;
  return { x: (x - picture.left) / picture.width, y: (y - picture.top) / picture.height };
}

// These two mirror ctx.rotate(), where positive turns the picture clockwise.
// All values are 0–1 across the picture, measured from its top left.

/** Where a point of the camera frame lands once the picture is turned. */
export function frameToTurned(x: number, y: number, rotation: VideoRotation): { x: number; y: number } {
  if (rotation === -90) return { x: y, y: 1 - x };
  if (rotation === 90) return { x: 1 - y, y: x };
  return { x, y };
}

/** Inverse of frameToTurned. */
export function turnedToFrame(x: number, y: number, rotation: VideoRotation): { x: number; y: number } {
  if (rotation === -90) return { x: 1 - y, y: x };
  if (rotation === 90) return { x: y, y: 1 - x };
  return { x, y };
}
