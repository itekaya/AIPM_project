// Deterministic diagram rendering endpoint: POST /api/diagrams/render and GET /api/diagrams/templates.
import express from "express";
import { DIAGRAM_TEMPLATES, renderDiagram } from "../lib/diagrams.js";
import { sanitizeDiagram } from "../tutor.js";

export function diagramsRouter() {
  const r = express.Router();

  r.get("/api/diagrams/templates", (req, res) => {
    res.json({ templates: DIAGRAM_TEMPLATES });
  });

  r.post("/api/diagrams/render", express.json({ limit: "64kb" }), (req, res) => {
    const { template, params } = req.body || {};
    if (!template || typeof template !== "string") {
      return res.status(400).json({
        error: `Provide a diagram template (${DIAGRAM_TEMPLATES.join(", ")}).`,
        assertionsPassed: false,
        templates: DIAGRAM_TEMPLATES
      });
    }
    try {
      const rendered = renderDiagram(template, params || {});
      const diagram = sanitizeDiagram(rendered.diagram);
      if (!diagram) {
        return res.status(400).json({
          error: "Rendered diagram did not pass schema validation.",
          assertionsPassed: false
        });
      }
      res.json({
        diagram,
        assertionsPassed: true,
        meta: rendered.meta
      });
    } catch (err) {
      res.status(err.status || 400).json({
        error: err.message || "Could not render diagram.",
        code: err.code || "invalid_diagram_params",
        assertionsPassed: false
      });
    }
  });

  return r;
}
