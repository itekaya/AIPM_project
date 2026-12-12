// Live webcam photo capture modal for snapping handwritten math/notebook pages.
// Always releases every MediaStreamTrack on capture, close, Escape, backdrop click,
// visibility change, or pagehide so the camera indicator light never leaks.

const MAX_CAPTURE_SIDE = 1400;
const JPEG_QUALITY = 0.9;
const STYLE_ID = "lt-webcam-modal-styles";

function ensureBaseStyles() {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  // Zero-specificity :where() defaults prepended to <head> so styles.css always overrides cleanly.
  style.textContent = `
:where(.webcam-backdrop) {
  position: fixed;
  inset: 0;
  z-index: 70;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(24, 24, 27, 0.56);
  backdrop-filter: blur(6px);
}
:where(.webcam-modal) {
  position: relative;
  width: min(560px, 94vw);
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px 20px 20px;
  background: #fcfbf8;
  color: #262626;
  border: 1px solid rgba(38, 38, 38, 0.12);
  border-radius: 18px;
  box-shadow: 0 20px 48px rgba(15, 15, 30, 0.24), 0 2px 8px rgba(15, 15, 30, 0.08);
  overflow: auto;
}
:where(.webcam-head) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
:where(.webcam-title) {
  margin: 0;
  font-family: "Newsreader", Georgia, serif;
  font-size: 19px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: #262626;
}
:where(.webcam-close) {
  width: 32px;
  height: 32px;
  border-radius: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 20px;
  line-height: 1;
  color: #52525b;
  background: transparent;
  border: 1px solid transparent;
  cursor: pointer;
}
:where(.webcam-close:hover) {
  background: rgba(38, 38, 38, 0.07);
  color: #262626;
}
:where(.webcam-stage) {
  position: relative;
  width: 100%;
  aspect-ratio: 4 / 3;
  max-height: 54vh;
  border-radius: 14px;
  overflow: hidden;
  background: #18181b;
  border: 1px solid rgba(38, 38, 38, 0.14);
  display: flex;
  align-items: center;
  justify-content: center;
}
:where(.webcam-video) {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  background: #18181b;
}
:where(.webcam-guides) {
  position: absolute;
  inset: 14px;
  pointer-events: none;
}
:where(.webcam-guide) {
  position: absolute;
  width: 24px;
  height: 24px;
  border-color: rgba(252, 251, 248, 0.88);
  border-style: solid;
  border-width: 0;
  filter: drop-shadow(0 1px 3px rgba(0, 0, 0, 0.55));
}
:where(.webcam-guide.tl) { top: 0; left: 0; border-top-width: 2.5px; border-left-width: 2.5px; border-top-left-radius: 6px; }
:where(.webcam-guide.tr) { top: 0; right: 0; border-top-width: 2.5px; border-right-width: 2.5px; border-top-right-radius: 6px; }
:where(.webcam-guide.bl) { bottom: 0; left: 0; border-bottom-width: 2.5px; border-left-width: 2.5px; border-bottom-left-radius: 6px; }
:where(.webcam-guide.br) { bottom: 0; right: 0; border-bottom-width: 2.5px; border-right-width: 2.5px; border-bottom-right-radius: 6px; }
:where(.webcam-tip) {
  position: absolute;
  left: 50%;
  bottom: 12px;
  transform: translateX(-50%);
  max-width: calc(100% - 28px);
  margin: 0;
  padding: 4px 14px;
  border-radius: 999px;
  background: rgba(24, 24, 27, 0.72);
  backdrop-filter: blur(6px);
  color: #fcfbf8;
  font-family: "Instrument Sans", system-ui, sans-serif;
  font-size: 12.5px;
  line-height: 1.25;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}
:where(.webcam-loading),
:where(.webcam-error) {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px;
  text-align: center;
}
:where(.webcam-loading[hidden]),
:where(.webcam-error[hidden]),
:where(.webcam-guides[hidden]),
:where(.webcam-tip[hidden]) {
  display: none;
}
:where(.webcam-loading) {
  background: rgba(24, 24, 27, 0.8);
  color: #fcfbf8;
  font-size: 14px;
}
:where(.webcam-spinner) {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 2.5px solid rgba(252, 251, 248, 0.28);
  border-top-color: #fcfbf8;
  animation: lt-webcam-spin 0.8s linear infinite;
}
@keyframes lt-webcam-spin {
  to { transform: rotate(360deg); }
}
:where(.webcam-error) {
  background: #fcfbf8;
  color: #262626;
}
:where(.webcam-error-title) {
  margin: 0;
  font-weight: 600;
  font-size: 15px;
  color: #262626;
}
:where(.webcam-error-msg) {
  margin: 0;
  max-width: 360px;
  font-size: 13.5px;
  line-height: 1.45;
  color: #52525b;
}
:where(.webcam-actions) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}
:where(.webcam-actions-left) {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
:where(.webcam-file-btn) {
  background: transparent;
  border-color: rgba(38, 38, 38, 0.14);
  color: #52525b;
  box-shadow: none;
}
:where(.webcam-file-btn:hover) {
  background: rgba(38, 38, 38, 0.05);
  color: #262626;
}
:where(.webcam-snap),
:where(.webcam-fallback-primary) {
  background: #141413;
  border-color: transparent;
  color: #ffffff;
  font-weight: 600;
}
:where(.webcam-snap:hover:not(:disabled)),
:where(.webcam-fallback-primary:hover:not(:disabled)) {
  background: #2b2b29;
}
:where(.webcam-snap:disabled),
:where(.webcam-flip:disabled) {
  opacity: 0.5;
  cursor: not-allowed;
}
`;
  document.head.prepend(style);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function friendlyCameraError(err) {
  const name = err?.name || "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
    return "Camera permission was denied. Allow camera access in your browser, or upload an image file instead.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No camera was detected on this device. You can upload an image file instead.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "Your camera is currently in use by another application. Close it or upload an image file instead.";
  }
  return "Could not start the camera right now. You can upload an image file instead.";
}

function dataUrlToBlob(dataUrl, mime) {
  const [, base64] = String(dataUrl).split(",");
  const bin = atob(base64 || "");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function blobToJpegFile(blob) {
  const name = `webcam-snap-${Date.now()}.jpg`;
  try {
    return new File([blob], name, { type: "image/jpeg" });
  } catch {
    try {
      Object.defineProperty(blob, "name", { value: name, configurable: true });
    } catch {
      blob.name = name;
    }
    return blob;
  }
}

export function createWebcamModal({ onCapture, onFallbackUpload, onError } = {}) {
  let backdrop = null;
  let videoEl = null;
  let guidesEl = null;
  let tipEl = null;
  let loadingEl = null;
  let errorEl = null;
  let errorMsgEl = null;
  let flipBtn = null;
  let snapBtn = null;
  let stream = null;
  let facingMode = "environment";
  let reqSeq = 0;
  let capturing = false;
  let prevFocus = null;

  function stopStream() {
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Track already ended.
        }
      }
      stream = null;
    }
    if (videoEl) {
      try {
        videoEl.pause();
      } catch {
        // Ignore pause errors on detached video.
      }
      videoEl.srcObject = null;
    }
  }

  function setStageState(mode, message = "") {
    if (!backdrop) return;
    const isLoading = mode === "loading";
    const isError = mode === "error";
    const isReady = mode === "ready";
    loadingEl.hidden = !isLoading;
    errorEl.hidden = !isError;
    guidesEl.hidden = !isReady;
    tipEl.hidden = !isReady;
    if (isError && errorMsgEl) errorMsgEl.textContent = message;
    snapBtn.disabled = !isReady || capturing;
    flipBtn.disabled = !isReady || capturing;
  }

  function onKeyDown(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  }

  function onVisibilityChange() {
    if (document.hidden) close();
  }

  function onPageHide() {
    close();
  }

  function close() {
    reqSeq++;
    stopStream();
    capturing = false;
    document.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("pagehide", onPageHide);
    if (backdrop) {
      backdrop.remove();
      backdrop = null;
    }
    videoEl = null;
    guidesEl = null;
    tipEl = null;
    loadingEl = null;
    errorEl = null;
    errorMsgEl = null;
    flipBtn = null;
    snapBtn = null;
    if (prevFocus && typeof prevFocus.focus === "function" && prevFocus.isConnected) {
      prevFocus.focus();
    }
    prevFocus = null;
  }

  function triggerFallback() {
    close();
    onFallbackUpload?.();
  }

  async function requestStream(mode) {
    const media = navigator.mediaDevices;
    if (!media || typeof media.getUserMedia !== "function") {
      const err = new Error("Camera access is not supported in this browser.");
      err.name = "NotSupportedError";
      throw err;
    }
    try {
      return await media.getUserMedia({
        video: { facingMode: mode, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false
      });
    } catch (err) {
      if (err?.name === "OverconstrainedError") {
        return await media.getUserMedia({ video: true, audio: false });
      }
      throw err;
    }
  }

  async function startCamera(mode) {
    const seq = ++reqSeq;
    stopStream();
    setStageState("loading");

    let mediaStream;
    try {
      mediaStream = await requestStream(mode);
    } catch (err) {
      if (!backdrop || seq !== reqSeq) return;
      const msg = err?.name === "NotSupportedError"
        ? "Camera capture isn't supported in this browser or context. You can upload an image file instead."
        : friendlyCameraError(err);
      setStageState("error", msg);
      return;
    }

    if (!backdrop || seq !== reqSeq) {
      for (const track of mediaStream.getTracks()) {
        try { track.stop(); } catch {}
      }
      return;
    }

    stream = mediaStream;
    videoEl.srcObject = mediaStream;

    try {
      await new Promise((resolve, reject) => {
        if (videoEl.readyState >= 1) {
          resolve();
          return;
        }
        const onLoaded = () => {
          cleanup();
          resolve();
        };
        const onErr = () => {
          cleanup();
          reject(new Error("Video stream failed to initialize."));
        };
        const cleanup = () => {
          videoEl?.removeEventListener("loadedmetadata", onLoaded);
          videoEl?.removeEventListener("error", onErr);
        };
        videoEl.addEventListener("loadedmetadata", onLoaded, { once: true });
        videoEl.addEventListener("error", onErr, { once: true });
      });
      await videoEl.play().catch(() => {});
    } catch {
      if (!backdrop || seq !== reqSeq) {
        stopStream();
        return;
      }
      stopStream();
      setStageState("error", "Could not start the camera preview. You can upload an image file instead.");
      return;
    }

    if (!backdrop || seq !== reqSeq) {
      stopStream();
      return;
    }

    setStageState("ready");
    snapBtn?.focus();
  }

  async function snapPhoto() {
    if (capturing || !videoEl || !stream) return;
    const vw = videoEl.videoWidth || 0;
    const vh = videoEl.videoHeight || 0;
    if (!vw || !vh) return;

    capturing = true;
    snapBtn.disabled = true;
    flipBtn.disabled = true;

    try {
      const scale = Math.min(1, MAX_CAPTURE_SIDE / Math.max(vw, vh));
      const w = Math.max(1, Math.round(vw * scale));
      const h = Math.max(1, Math.round(vh * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(videoEl, 0, 0, w, h);

      let blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
      if (!blob) {
        blob = dataUrlToBlob(canvas.toDataURL("image/jpeg", JPEG_QUALITY), "image/jpeg");
      }
      const file = blobToJpegFile(blob);
      stopStream();
      close();
      onCapture?.(file);
    } catch {
      capturing = false;
      if (backdrop) {
        snapBtn.disabled = false;
        flipBtn.disabled = false;
      }
      onError?.("Could not capture the photo. Please try again or upload a file instead.");
    }
  }

  function open() {
    ensureBaseStyles();
    if (backdrop) close();

    prevFocus = document.activeElement;
    facingMode = "environment";

    backdrop = el("div", "modal-backdrop webcam-backdrop");
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) close();
    });

    const modal = el("div", "modal webcam-modal");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", "Snap Handwritten Work");

    // Header
    const head = el("div", "webcam-head");
    const title = el("h2", "webcam-title", "Snap Handwritten Work");
    const closeBtn = el("button", "icon-btn small webcam-close", "×");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.addEventListener("click", close);
    head.append(title, closeBtn);

    // Stage
    const stage = el("div", "webcam-stage");
    videoEl = el("video", "webcam-video");
    videoEl.autoplay = true;
    videoEl.playsInline = true;
    videoEl.muted = true;
    videoEl.setAttribute("autoplay", "");
    videoEl.setAttribute("playsinline", "");
    videoEl.setAttribute("muted", "");

    guidesEl = el("div", "webcam-guides");
    guidesEl.setAttribute("aria-hidden", "true");
    guidesEl.hidden = true;
    guidesEl.append(
      el("span", "webcam-guide tl"),
      el("span", "webcam-guide tr"),
      el("span", "webcam-guide bl"),
      el("span", "webcam-guide br")
    );

    tipEl = el("p", "webcam-tip", "Hold your notebook page steady under good light");
    tipEl.hidden = true;

    loadingEl = el("div", "webcam-loading");
    loadingEl.append(el("span", "webcam-spinner"), el("span", "", "Starting camera…"));

    errorEl = el("div", "webcam-error");
    errorEl.hidden = true;
    errorEl.setAttribute("role", "alert");
    const errTitle = el("p", "webcam-error-title", "Camera unavailable");
    errorMsgEl = el("p", "webcam-error-msg", "");
    const fallbackPrimary = el("button", "btn primary webcam-fallback-primary", "Upload Image File Instead");
    fallbackPrimary.type = "button";
    fallbackPrimary.addEventListener("click", triggerFallback);
    errorEl.append(errTitle, errorMsgEl, fallbackPrimary);

    stage.append(videoEl, guidesEl, tipEl, loadingEl, errorEl);

    // Action bar
    const actions = el("div", "webcam-actions");
    const leftGroup = el("div", "webcam-actions-left");

    flipBtn = el("button", "btn small webcam-flip", "Flip Camera");
    flipBtn.type = "button";
    flipBtn.disabled = true;
    flipBtn.addEventListener("click", () => {
      facingMode = facingMode === "environment" ? "user" : "environment";
      startCamera(facingMode);
    });

    const fileBtn = el("button", "btn small webcam-file-btn", "Use File Instead");
    fileBtn.type = "button";
    fileBtn.addEventListener("click", triggerFallback);

    leftGroup.append(flipBtn, fileBtn);

    snapBtn = el("button", "btn primary webcam-snap", "Snap Photo");
    snapBtn.type = "button";
    snapBtn.disabled = true;
    snapBtn.addEventListener("click", snapPhoto);

    actions.append(leftGroup, snapBtn);

    modal.append(head, stage, actions);
    backdrop.append(modal);
    document.body.append(backdrop);

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);

    startCamera(facingMode);
  }

  return {
    open,
    close,
    isOpen: () => Boolean(backdrop)
  };
}
