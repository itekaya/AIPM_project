// Phase S spike prompts. Local prompt objects in the lib/llm.js shape; NOT registered in prompts/README.md.
const num = (v) => typeof v === "number" && Number.isFinite(v);
const dataUrl = (png) => `data:image/png;base64,${png.toString("base64")}`;

const STEP_RULES = `Split the solution into steps: one step per line of reasoning (usually one written line; a fraction or a matrix spanning several lines is one step). For each step give:
- "text": what is written, as plain math text (x^2, sqrt(x), a/b, pi, <=, ->); words as written, in their original language;`;
const TAIL = `Steps are listed top to bottom. Do not correct mistakes; transcribe exactly what is written. If something is unreadable write "?" for that part.`;

export const stepsBbox = {
  id: "spike_steps_bbox", version: 1, role: "tutor", feature: "review", temperature: 0.1, maxTokens: 3000, requireKey: "steps",
  system: ({ width, height }) => `You read handwritten math and science solutions. The image shows a student's handwritten solution, dark ink on white. The image is ${width} pixels wide and ${height} pixels high; (0,0) is the top-left corner.
${STEP_RULES}
- "box": the smallest rectangle containing that step's ink, as [x, y, width, height] in pixels of this image.
${TAIL}
Return one JSON object and nothing else: {"steps": [{"text": "...", "box": [x, y, w, h]}]}`,
  user: ({ png }) => [{ type: "text", text: "Read the steps." }, { type: "image_url", image_url: { url: dataUrl(png) } }],
  validate(obj) {
    if (!Array.isArray(obj?.steps)) return { ok: false, errors: ["steps must be an array"] };
    for (const s of obj.steps) {
      if (typeof s?.text !== "string" || !Array.isArray(s.box) || s.box.length !== 4 || !s.box.every(num) || s.box[2] <= 0 || s.box[3] <= 0) {
        return { ok: false, errors: ["every step needs a text string and box [x, y, width, height] with positive size"] };
      }
    }
    return { ok: true, value: obj };
  }
};

export const stepsGrid = {
  id: "spike_steps_grid", version: 1, role: "tutor", feature: "review", temperature: 0.1, maxTokens: 3000, requireKey: "steps",
  system: ({ cols, rows }) => `You read handwritten math and science solutions. The image shows a student's handwritten solution, dark ink on white. A light grey grid of ${cols} columns and ${rows} rows is drawn over the image to help you locate things; cell (1,1) is top-left.
${STEP_RULES}
- "cells": [firstRow, lastRow, firstCol, lastCol], 1-based, rows counted top to bottom and columns left to right: the grid cells that contain that step's ink.
${TAIL}
Return one JSON object and nothing else: {"steps": [{"text": "...", "cells": [firstRow, lastRow, firstCol, lastCol]}]}`,
  user: ({ png }) => [{ type: "text", text: "Read the steps." }, { type: "image_url", image_url: { url: dataUrl(png) } }],
  validate(obj, { cols, rows }) {
    if (!Array.isArray(obj?.steps)) return { ok: false, errors: ["steps must be an array"] };
    for (const s of obj.steps) {
      const c = s?.cells;
      if (typeof s?.text !== "string" || !Array.isArray(c) || c.length !== 4 || !c.every(Number.isInteger) ||
          c[0] < 1 || c[1] < c[0] || c[1] > rows || c[2] < 1 || c[3] < c[2] || c[3] > cols) {
        return { ok: false, errors: [`every step needs a text string and cells [firstRow, lastRow, firstCol, lastCol] inside ${rows} rows and ${cols} columns`] };
      }
    }
    return { ok: true, value: obj };
  }
};

export const lineRead = {
  id: "spike_line_read", version: 1, role: "tutor", feature: "review", temperature: 0.1, maxTokens: 1500, requireKey: "lines",
  system: ({ pngs }) => `Each image is one line of a student's handwritten math or science solution, dark ink on white, in reading order. Transcribe each line exactly as written, as plain math text (x^2, sqrt(x), a/b, pi, <=, ->); words in their original language. Do not correct mistakes. Write "?" for unreadable parts.
Return one JSON object and nothing else: {"lines": ["line 1 text", "line 2 text", ...]} with exactly ${pngs.length} entries, in image order.`,
  user: ({ pngs }) => [
    { type: "text", text: `Transcribe these ${pngs.length} lines.` },
    ...pngs.map((png) => ({ type: "image_url", image_url: { url: dataUrl(png) } }))
  ],
  validate(obj, { pngs }) {
    if (!Array.isArray(obj?.lines) || obj.lines.length !== pngs.length || !obj.lines.every((l) => typeof l === "string")) {
      return { ok: false, errors: [`lines must be an array of exactly ${pngs.length} strings`] };
    }
    return { ok: true, value: obj };
  }
};
