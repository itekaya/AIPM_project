// 2-Step Paper-Math Capture Studio:
// Step 1 (Capture): multi-camera enumerateDevices() switcher, honest aspect-matched preview,
//   optional mirror preview (captured unmirrored so equations stay legible), 3-second countdown
//   timer toggle, and Spacebar shutter.
// Step 2 (Review & Enhance): stops camera stream immediately, offers Rotate 90°, adaptive
//   high-contrast grayscale Scan Enhance for handwritten paper math, Retake, and Use Photo.
// Always releases every MediaStreamTrack on step transition, close, Escape, backdrop click,
// visibility change, or pagehide so the camera indicator light never leaks.

import { h, kbd } from "./ui.js";

const MAX_CAPTURE_SIDE = 1400;
const JPEG_QUALITY = 0.91;
const STYLE_ID = "lt-webcam-modal-styles";

function ensureBaseStyles() {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  // Zero-specificity :where() defaults prepended to <head> so styles.css always overrides cleanly.
  style.textContent = `
:where(.webcam-backdrop) {
  position: fixed; inset: 0; z-index: 70;
  display: flex; align-items: center; justify-content: center; padding: 16px;
  background: rgba(20, 20, 19, 0.58); backdrop-filter: blur(8px);
}
:where(.webcam-modal) {
  position: relative; width: min(620px, 94vw); max-height: 92vh;
  display: flex; flex-direction: column; gap: 14px; padding: 18px 20px 20px;
  background: #ffffff; color: #141413; border: 1px solid rgba(20, 20, 19, 0.14);
  border-radius: 16px; box-shadow: 0 22px 54px -14px rgba(15, 23, 42, 0.28);
  overflow: auto;
}
:where(.webcam-head) { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
:where(.webcam-head-left) { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; min-width: 0; }
:where(.webcam-title) { margin: 0; font-family: "Newsreader", Georgia, serif; font-size: 21px; font-weight: 500; }
:where(.webcam-step-pill) {
  padding: 2px 8px; border-radius: 999px; background: #f1efea; border: 1px solid rgba(20, 20, 19, 0.1);
  font-family: "JetBrains Mono", monospace; font-size: 10.5px; color: #575652; text-transform: uppercase; letter-spacing: 0.06em;
}
:where(.webcam-stage) {
  position: relative; width: 100%; aspect-ratio: 4 / 3; max-height: 54vh;
  border-radius: 12px; overflow: hidden; background: #141413;
  border: 1px solid rgba(20, 20, 19, 0.14); display: flex; align-items: center; justify-content: center;
}
:where(.webcam-video) { width: 100%; height: 100%; object-fit: contain; display: block; background: #141413; }
:where(.webcam-video.mirrored) { transform: scaleX(-1); }
:where(.webcam-review-canvas) { max-width: 100%; max-height: 100%; width: auto; height: auto; object-fit: contain; display: block; }
:where(.webcam-guides) { position: absolute; inset: 16px; pointer-events: none; }
:where(.webcam-guide) {
  position: absolute; width: 22px; height: 22px; border-color: rgba(255, 255, 255, 0.88);
  border-style: solid; border-width: 0; filter: drop-shadow(0 1px 3px rgba(0, 0, 0, 0.6));
}
:where(.webcam-guide.tl) { top: 0; left: 0; border-top-width: 2.5px; border-left-width: 2.5px; border-top-left-radius: 5px; }
:where(.webcam-guide.tr) { top: 0; right: 0; border-top-width: 2.5px; border-right-width: 2.5px; border-top-right-radius: 5px; }
:where(.webcam-guide.bl) { bottom: 0; left: 0; border-bottom-width: 2.5px; border-left-width: 2.5px; border-bottom-left-radius: 5px; }
:where(.webcam-guide.br) { bottom: 0; right: 0; border-bottom-width: 2.5px; border-right-width: 2.5px; border-bottom-right-radius: 5px; }
:where(.webcam-countdown) {
  position: absolute; inset: 0; display: grid; place-items: center;
  background: rgba(15, 18, 24, 0.42); pointer-events: none;
}
:where(.webcam-countdown-num) {
  width: 84px; height: 84px; border-radius: 50%; display: grid; place-items: center;
  background: rgba(15, 18, 24, 0.82); border: 2px solid #ffffff; color: #ffffff;
  font-family: "JetBrains Mono", monospace; font-size: 38px; font-weight: 600;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
}
:where(.webcam-flash) {
  position: absolute; inset: 0; background: #ffffff; opacity: 0; pointer-events: none;
  transition: opacity 120ms ease-out;
}
:where(.webcam-flash.on) { opacity: 0.85; }
:where(.webcam-tip) {
  position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%);
  max-width: calc(100% - 28px); margin: 0; padding: 5px 12px; border-radius: 999px;
  background: rgba(20, 20, 19, 0.76); backdrop-filter: blur(6px); color: #ffffff;
  font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none;
}
:where(.webcam-loading),
:where(.webcam-error) {
  position: absolute; inset: 0; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 10px; padding: 24px; text-align: center;
}
:where(.webcam-loading) { background: rgba(20, 20, 19, 0.82); color: #ffffff; font-size: 14px; }
:where(.webcam-spinner) {
  width: 26px; height: 26px; border-radius: 50%; border: 2.5px solid rgba(255, 255, 255, 0.25);
  border-top-color: #ffffff; animation: lt-webcam-spin 0.8s linear infinite;
}
@keyframes lt-webcam-spin { to { transform: rotate(360deg); } }
:where(.webcam-error) { background: #faf9f6; color: #141413; }
:where(.webcam-error-title) { margin: 0; font-weight: 600; font-size: 15px; }
:where(.webcam-error-msg) { margin: 0; max-width: 360px; font-size: 13px; color: #575652; }
:where(.webcam-actions) { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; }
:where(.webcam-actions-left),
:where(.webcam-actions-right) { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
:where(.webcam-device-select) {
  max-width: 200px; min-height: 32px; padding: 0 8px; border: 1px solid rgba(20, 20, 19, 0.16);
  border-radius: 8px; background: #ffffff; color: #141413; font: inherit; font-size: 12.5px;
}
:where(.webcam-timer-btn[aria-pressed="true"]),
:where(.webcam-enhance-btn[aria-pressed="true"]),
:where(.webcam-mirror-btn[aria-pressed="true"]) {
  background: rgba(37, 70, 166, 0.09); border-color: rgba(37, 70, 166, 0.35); color: #2546a6; font-weight: 600;
}
:where([hidden]) { display: none !important; }
`;
  document.head.prepend(style);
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
  const name = `paper-math-${Date.now()}.jpg`;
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

// Adaptive high-contrast grayscale document scanner filter tailored for handwritten math on paper.
// Finds adaptive dark ink floor and bright paper ceiling from the luminance histogram, lifts shaded
// paper cleanly to crisp white while preserving thin pencil/pen strokes.
function applyScanEnhance(ctx, w, hgt) {
  const imgData = ctx.getImageData(0, 0, w, hgt);
  const d = imgData.data;
  const total = w * hgt;
  if (!total) return;

  const hist = new Uint32Array(256);
  const lum = new Uint8Array(total);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const y = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    lum[p] = y;
    hist[y]++;
  }

  // Estimate ink low-percentile (3%) and paper white-point (85%)
  const lowTarget = total * 0.03;
  const highTarget = total * 0.84;
  let acc = 0;
  let lo = 24;
  let hi = 215;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc >= lowTarget) { lo = b; break; }
  }
  acc = 0;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc >= highTarget) { hi = b; break; }
  }
  const blackPt = Math.max(0, Math.min(lo + 12, 110));
  const whitePt = Math.max(blackPt + 35, Math.min(242, hi - 4));
  const invSpan = 1 / (whitePt - blackPt);

  // Precompute 256-entry LUT with crisp contrast curve pushing paper -> 252 and ink -> deep graphite.
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    let t = (v - blackPt) * invSpan;
    if (t <= 0) t = 0;
    else if (t >= 1) t = 1;
    // Slight gamma + S-curve: darkens ink strokes and whitens ruled grid lines / shadows.
    const curved = t < 0.5
      ? 0.5 * Math.pow(t * 2, 1.32)
      : 1 - 0.5 * Math.pow((1 - t) * 2, 1.48);
    lut[v] = Math.min(255, Math.max(12, Math.round(12 + curved * 243)));
  }

  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const out = lut[lum[p]];
    d[i] = out;
    d[i + 1] = out;
    d[i + 2] = out;
    d[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
}

export function createWebcamModal({ onCapture, onFallbackUpload, onError } = {}) {
  let backdrop = null;
  let stepPillEl = null;
  let videoEl = null;
  let reviewCanvas = null;
  let guidesEl = null;
  let tipEl = null;
  let countdownEl = null;
  let countdownNumEl = null;
  let flashEl = null;
  let loadingEl = null;
  let errorEl = null;
  let errorMsgEl = null;

  // Step 1 controls
  let captureBar = null;
  let deviceSelect = null;
  let timerBtn = null;
  let mirrorBtn = null;
  let snapBtn = null;

  // Step 2 controls
  let reviewBar = null;
  let rotateBtn = null;
  let enhanceBtn = null;
  let retakeBtn = null;
  let useBtn = null;

  let stream = null;
  let selectedDeviceId = "";
  let facingMode = "environment";
  let reqSeq = 0;
  let stageMode = "capture"; // "capture" | "review"
  let cameraReady = false;
  let timerEnabled = false;
  let mirrorPreview = false;
  let countdownTimer = 0;
  let countdownLeft = 0;
  let busy = false;
  let prevFocus = null;

  // Step 2 state
  let rawCanvas = null;
  let rotation = 0;
  let enhanced = false;

  function cancelCountdown() {
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = 0;
    }
    countdownLeft = 0;
    if (countdownEl) countdownEl.hidden = true;
    if (snapBtn && stageMode === "capture") snapBtn.disabled = !cameraReady || busy;
  }

  function stopStream() {
    cameraReady = false;
    if (stream) {
      for (const track of stream.getTracks()) {
        try { track.stop(); } catch { /* track already ended */ }
      }
      stream = null;
    }
    if (videoEl) {
      try { videoEl.pause(); } catch { /* detached */ }
      videoEl.srcObject = null;
    }
  }

  function syncStepUI() {
    if (!backdrop) return;
    const isReview = stageMode === "review";
    if (stepPillEl) stepPillEl.textContent = isReview ? "Step 2 · Review & Enhance" : "Step 1 · Capture";
    if (videoEl) videoEl.hidden = isReview;
    if (reviewCanvas) reviewCanvas.hidden = !isReview;
    if (captureBar) captureBar.hidden = isReview;
    if (reviewBar) reviewBar.hidden = !isReview;
    if (isReview) {
      if (guidesEl) guidesEl.hidden = true;
      if (tipEl) tipEl.hidden = true;
      if (loadingEl) loadingEl.hidden = true;
      if (errorEl) errorEl.hidden = true;
    }
  }

  function setCaptureStage(mode, message = "") {
    if (!backdrop || stageMode !== "capture") return;
    const isLoading = mode === "loading";
    const isError = mode === "error";
    const isReady = mode === "ready";
    cameraReady = isReady;
    loadingEl.hidden = !isLoading;
    errorEl.hidden = !isError;
    guidesEl.hidden = !isReady;
    tipEl.hidden = !isReady;
    if (isError && errorMsgEl) errorMsgEl.textContent = message;
    if (snapBtn) snapBtn.disabled = !isReady || busy;
    if (deviceSelect) deviceSelect.disabled = isLoading || busy;
  }

  function renderReviewCanvas() {
    if (!rawCanvas || !reviewCanvas) return;
    const rw = rawCanvas.width;
    const rh = rawCanvas.height;
    const swap = rotation === 90 || rotation === 270;
    const outW = swap ? rh : rw;
    const outH = swap ? rw : rh;
    reviewCanvas.width = outW;
    reviewCanvas.height = outH;
    const ctx = reviewCanvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, outW, outH);
    ctx.save();
    ctx.translate(outW / 2, outH / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.drawImage(rawCanvas, -rw / 2, -rh / 2);
    ctx.restore();
    if (enhanced) applyScanEnhance(ctx, outW, outH);
    if (enhanceBtn) {
      enhanceBtn.setAttribute("aria-pressed", String(enhanced));
      enhanceBtn.textContent = enhanced ? "Scan Enhance: On" : "Scan Enhance";
    }
  }

  function onKeyDown(e) {
    if (!backdrop) return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (countdownTimer) cancelCountdown();
      else close();
      return;
    }
    const inSelect = e.target instanceof HTMLSelectElement;
    if (stageMode === "capture") {
      if ((e.code === "Space" || e.key === " ") && !inSelect) {
        e.preventDefault();
        if (countdownTimer) cancelCountdown();
        else if (cameraReady && !busy) triggerSnap();
      }
    } else if (stageMode === "review" && !busy) {
      if (e.key === "Enter") {
        e.preventDefault();
        confirmUsePhoto();
      } else if (e.key.toLowerCase() === "r") {
        e.preventDefault();
        rotateRight();
      } else if (e.key.toLowerCase() === "e") {
        e.preventDefault();
        toggleEnhance();
      } else if (e.key === "Backspace") {
        e.preventDefault();
        retake();
      }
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
    cancelCountdown();
    stopStream();
    busy = false;
    rawCanvas = null;
    document.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("pagehide", onPageHide);
    if (backdrop) {
      backdrop.remove();
      backdrop = null;
    }
    if (prevFocus && typeof prevFocus.focus === "function" && prevFocus.isConnected) {
      prevFocus.focus();
    }
    prevFocus = null;
  }

  function triggerFallback() {
    close();
    onFallbackUpload?.();
  }

  async function refreshCameraDevices(activeTrack) {
    if (!navigator.mediaDevices?.enumerateDevices || !deviceSelect) return;
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const cams = all.filter((d) => d.kind === "videoinput");
      if (cams.length <= 1) {
        deviceSelect.hidden = true;
        return;
      }
      const activeId = activeTrack?.getSettings?.()?.deviceId || selectedDeviceId;
      deviceSelect.replaceChildren(...cams.map((c, idx) => {
        const label = c.label?.trim() || `Camera ${idx + 1}`;
        const opt = h("option", { value: c.deviceId }, label);
        if (c.deviceId === activeId) opt.selected = true;
        return opt;
      }));
      deviceSelect.hidden = false;
    } catch {
      deviceSelect.hidden = true;
    }
  }

  async function requestStream(deviceId, mode) {
    const media = navigator.mediaDevices;
    if (!media || typeof media.getUserMedia !== "function") {
      const err = new Error("Camera access is not supported in this browser.");
      err.name = "NotSupportedError";
      throw err;
    }
    const videoConstraint = deviceId
      ? { deviceId: { exact: deviceId }, width: { ideal: 1600 }, height: { ideal: 1200 } }
      : { facingMode: mode, width: { ideal: 1600 }, height: { ideal: 1200 } };
    try {
      return await media.getUserMedia({ video: videoConstraint, audio: false });
    } catch (err) {
      if (err?.name === "OverconstrainedError") {
        return await media.getUserMedia({ video: true, audio: false });
      }
      throw err;
    }
  }

  async function startCamera() {
    const seq = ++reqSeq;
    stageMode = "capture";
    syncStepUI();
    cancelCountdown();
    stopStream();
    setCaptureStage("loading");

    let mediaStream;
    try {
      mediaStream = await requestStream(selectedDeviceId, facingMode);
    } catch (err) {
      if (!backdrop || seq !== reqSeq) return;
      const msg = err?.name === "NotSupportedError"
        ? "Camera capture isn't supported in this browser or context. You can upload an image file instead."
        : friendlyCameraError(err);
      setCaptureStage("error", msg);
      return;
    }

    if (!backdrop || seq !== reqSeq) {
      for (const track of mediaStream.getTracks()) {
        try { track.stop(); } catch { /* ignore */ }
      }
      return;
    }

    stream = mediaStream;
    videoEl.srcObject = mediaStream;
    const vTrack = mediaStream.getVideoTracks()[0];
    const settings = vTrack?.getSettings?.() || {};
    if (settings.deviceId) selectedDeviceId = settings.deviceId;
    if (settings.facingMode === "user" && !mirrorPreview) {
      mirrorPreview = true;
      videoEl.classList.add("mirrored");
      if (mirrorBtn) mirrorBtn.setAttribute("aria-pressed", "true");
    }

    try {
      await new Promise((resolve, reject) => {
        if (videoEl.readyState >= 1) return resolve();
        const onLoaded = () => { cleanup(); resolve(); };
        const onErr = () => { cleanup(); reject(new Error("Video stream failed.")); };
        const cleanup = () => {
          videoEl?.removeEventListener("loadedmetadata", onLoaded);
          videoEl?.removeEventListener("error", onErr);
        };
        videoEl.addEventListener("loadedmetadata", onLoaded, { once: true });
        videoEl.addEventListener("error", onErr, { once: true });
      });
      await videoEl.play().catch(() => {});
    } catch {
      if (!backdrop || seq !== reqSeq) { stopStream(); return; }
      stopStream();
      setCaptureStage("error", "Could not start the camera preview. You can upload an image file instead.");
      return;
    }

    if (!backdrop || seq !== reqSeq) { stopStream(); return; }
    await refreshCameraDevices(vTrack);
    setCaptureStage("ready");
    snapBtn?.focus();
  }

  function captureFrameToReview() {
    if (busy || !videoEl || !stream) return;
    const vw = videoEl.videoWidth || 0;
    const vh = videoEl.videoHeight || 0;
    if (!vw || !vh) return;

    // Brief visual shutter flash
    if (flashEl) {
      flashEl.classList.add("on");
      setTimeout(() => flashEl?.classList.remove("on"), 120);
    }

    const scale = Math.min(1, MAX_CAPTURE_SIDE / Math.max(vw, vh));
    const w = Math.max(1, Math.round(vw * scale));
    const hgt = Math.max(1, Math.round(vh * scale));
    rawCanvas = document.createElement("canvas");
    rawCanvas.width = w;
    rawCanvas.height = hgt;
    const ctx = rawCanvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, hgt);
    // Always capture UNMIRRORED pixels so handwritten math reads left-to-right!
    ctx.drawImage(videoEl, 0, 0, w, hgt);

    // Immediately stop camera tracks to release hardware & turn off camera LED.
    stopStream();
    rotation = 0;
    enhanced = false;
    stageMode = "review";
    syncStepUI();
    renderReviewCanvas();
    useBtn?.focus();
  }

  function triggerSnap() {
    if (!cameraReady || busy || countdownTimer) return;
    if (!timerEnabled) {
      captureFrameToReview();
      return;
    }
    countdownLeft = 3;
    if (countdownNumEl) countdownNumEl.textContent = String(countdownLeft);
    if (countdownEl) countdownEl.hidden = false;
    if (snapBtn) snapBtn.disabled = true;
    countdownTimer = setInterval(() => {
      countdownLeft--;
      if (countdownLeft <= 0) {
        cancelCountdown();
        captureFrameToReview();
      } else if (countdownNumEl) {
        countdownNumEl.textContent = String(countdownLeft);
      }
    }, 1000);
  }

  function rotateRight() {
    rotation = (rotation + 90) % 360;
    renderReviewCanvas();
  }

  function toggleEnhance() {
    enhanced = !enhanced;
    renderReviewCanvas();
  }

  function retake() {
    rawCanvas = null;
    rotation = 0;
    enhanced = false;
    startCamera();
  }

  async function confirmUsePhoto() {
    if (busy || !reviewCanvas) return;
    busy = true;
    if (useBtn) useBtn.disabled = true;
    if (retakeBtn) retakeBtn.disabled = true;
    try {
      let blob = await new Promise((resolve) => reviewCanvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
      if (!blob) blob = dataUrlToBlob(reviewCanvas.toDataURL("image/jpeg", JPEG_QUALITY), "image/jpeg");
      const file = blobToJpegFile(blob);
      close();
      onCapture?.(file);
    } catch {
      busy = false;
      if (useBtn) useBtn.disabled = false;
      if (retakeBtn) retakeBtn.disabled = false;
      onError?.("Could not prepare the captured photo. Please retake or upload a file instead.");
    }
  }

  function open() {
    ensureBaseStyles();
    if (backdrop) close();

    prevFocus = document.activeElement;
    stageMode = "capture";
    selectedDeviceId = "";
    facingMode = "environment";
    timerEnabled = false;
    mirrorPreview = false;
    rawCanvas = null;
    rotation = 0;
    enhanced = false;

    backdrop = h("div", {
      class: "modal-backdrop webcam-backdrop",
      onclick: (e) => { if (e.target === backdrop) close(); }
    });

    stepPillEl = h("span", { class: "webcam-step-pill" }, "Step 1 · Capture");
    const closeBtn = h("button", { type: "button", class: "icon-btn small webcam-close", "aria-label": "Close", onclick: close }, "×");
    const head = h("div", { class: "webcam-head" },
      h("div", { class: "webcam-head-left" }, h("h2", { class: "webcam-title" }, "Paper-Math Capture Studio"), stepPillEl),
      closeBtn);

    videoEl = h("video", { class: "webcam-video", autoplay: true, playsinline: true, muted: true });
    videoEl.autoplay = true;
    videoEl.playsInline = true;
    videoEl.muted = true;

    reviewCanvas = h("canvas", { class: "webcam-review-canvas", hidden: true, "aria-label": "Captured photo preview" });

    guidesEl = h("div", { class: "webcam-guides", "aria-hidden": "true", hidden: true },
      h("span", { class: "webcam-guide tl" }),
      h("span", { class: "webcam-guide tr" }),
      h("span", { class: "webcam-guide bl" }),
      h("span", { class: "webcam-guide br" }));

    countdownNumEl = h("span", { class: "webcam-countdown-num" }, "3");
    countdownEl = h("div", { class: "webcam-countdown", hidden: true, "aria-live": "assertive" }, countdownNumEl);
    flashEl = h("div", { class: "webcam-flash", "aria-hidden": "true" });

    tipEl = h("p", { class: "webcam-tip", hidden: true }, "Frame your notebook page squarely · Press Space to snap");

    loadingEl = h("div", { class: "webcam-loading" }, h("span", { class: "webcam-spinner" }), h("span", {}, "Starting camera…"));

    errorMsgEl = h("p", { class: "webcam-error-msg" });
    errorEl = h("div", { class: "webcam-error", role: "alert", hidden: true },
      h("p", { class: "webcam-error-title" }, "Camera unavailable"),
      errorMsgEl,
      h("button", { type: "button", class: "btn primary webcam-fallback-primary", onclick: triggerFallback }, "Upload Image File Instead"));

    const stage = h("div", { class: "webcam-stage" },
      videoEl, reviewCanvas, guidesEl, countdownEl, flashEl, tipEl, loadingEl, errorEl);

    // Step 1 action bar
    deviceSelect = h("select", {
      class: "webcam-device-select",
      "aria-label": "Select camera",
      hidden: true,
      onchange: (e) => {
        selectedDeviceId = e.target.value;
        startCamera();
      }
    });

    timerBtn = h("button", {
      type: "button",
      class: "btn small webcam-timer-btn",
      "aria-pressed": "false",
      onclick: () => {
        timerEnabled = !timerEnabled;
        timerBtn.setAttribute("aria-pressed", String(timerEnabled));
        timerBtn.textContent = timerEnabled ? "3s Timer: On" : "3s Timer";
      }
    }, "3s Timer");

    mirrorBtn = h("button", {
      type: "button",
      class: "btn small webcam-mirror-btn",
      "aria-pressed": "false",
      title: "Flip live preview only (captured photo stays readable)",
      onclick: () => {
        mirrorPreview = !mirrorPreview;
        mirrorBtn.setAttribute("aria-pressed", String(mirrorPreview));
        videoEl?.classList.toggle("mirrored", mirrorPreview);
      }
    }, "Mirror");

    const fileBtn = h("button", { type: "button", class: "btn small webcam-file-btn", onclick: triggerFallback }, "Upload File");

    snapBtn = h("button", {
      type: "button",
      class: "btn primary webcam-snap",
      disabled: true,
      onclick: triggerSnap
    }, "Snap Photo ", kbd("Space"));

    captureBar = h("div", { class: "webcam-actions webcam-capture-bar" },
      h("div", { class: "webcam-actions-left" }, deviceSelect, timerBtn, mirrorBtn, fileBtn),
      h("div", { class: "webcam-actions-right" }, snapBtn));

    // Step 2 action bar
    rotateBtn = h("button", {
      type: "button",
      class: "btn small webcam-rotate-btn",
      title: "Rotate 90° clockwise (R)",
      onclick: rotateRight
    }, "↻ Rotate 90° ", kbd("R"));

    enhanceBtn = h("button", {
      type: "button",
      class: "btn small webcam-enhance-btn",
      "aria-pressed": "false",
      title: "Adaptive high-contrast grayscale filter for paper math (E)",
      onclick: toggleEnhance
    }, "Scan Enhance");

    retakeBtn = h("button", {
      type: "button",
      class: "btn small webcam-retake-btn",
      onclick: retake
    }, "Retake");

    useBtn = h("button", {
      type: "button",
      class: "btn primary webcam-use-btn",
      onclick: confirmUsePhoto
    }, "Use Photo ", kbd("↵"));

    reviewBar = h("div", { class: "webcam-actions webcam-review-bar", hidden: true },
      h("div", { class: "webcam-actions-left" }, rotateBtn, enhanceBtn),
      h("div", { class: "webcam-actions-right" }, retakeBtn, useBtn));

    const modal = h("div", { class: "modal webcam-modal", role: "dialog", "aria-modal": "true", "aria-label": "Paper-Math Capture Studio" },
      head, stage, captureBar, reviewBar);

    backdrop.append(modal);
    document.body.append(backdrop);

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);

    startCamera();
  }

  return {
    open,
    close,
    isOpen: () => Boolean(backdrop)
  };
}
