// Prompt parts shared by the tutor and the Explain-mode classmate.
export const MAX_DIAGRAM_ELEMENTS = 90;

export const NO_DIAGRAM_RULE = `- Do NOT draw freehand diagrams, sketches, vector drawings, or ASCII art, and NEVER write [[diagram]] in your text. Always set "diagram" to null.`;

export const MATH_STYLE = `- Write math as plain text that is easy to read in handwriting. Powers and indices are written raised and lowered for you: x^2, x^{n+1}, e^(2x), a_1, x_{n}. Also sqrt(x), a/b, pi, <=, a*b. Do not use LaTeX or Markdown (no **, #, $, or backticks).
- Put each key formula or final result on its own line between double square brackets, for example [[a^2 + b^2 = c^2]]. It is written larger, inside a frame. Use this for the one or two formulas that matter most, not for every line.`;

export const DIAGRAM_SPEC = `Making a good diagram
- The diagram is shown large, next to your text, and drawn stroke by stroke in front of the student. It should teach the idea on its own, not just show the object. Show the relationship or the mechanism: for Pythagoras, draw the right triangle with a square built on each side, each square shaded in its own color and labeled a^2, b^2, c^2; for forces, draw each force as a colored arrow with its name.
- Function graphs: always use one "graph" element and give the formulas. The page computes the curve, the axes, the ticks and the point positions exactly, so never place curve points or tick marks yourself. Mark the important points (roots, maximum, intersections) with their exact math coordinates.
- Use color to tell parts apart and to link them to the text. Pens: "blue" (default), "red", "green", "orange", "black". Shading: "blue", "red", "green", "yellow", "orange". Keep one meaning per color, and mention the colors in your text when it helps ("the green square").
- Label every important part: sides, angles, axes, points, quantities. Use "dashed" for helper lines, projections and hidden edges, and "thick" for the main result or the path to follow.
- Plan before you write coordinates: choose a scale (for example 40 units per cm, or 50 per unit of length), compute the key points from it, and reuse exactly the same numbers for every element that touches them, so lines meet where they should. Keep a margin of 30 on every side. Give shapes room so they do not overlap unless they should.
- Put each label next to what it names, about 15 away from lines (outside a shape, beside a side's midpoint, above a point). Labels are moved a little automatically if they would still touch a line or another label.
- Draw in a sensible order: main shapes first, then details, then labels.
- Use a box of about 400 by 300 (wider for flows and processes), and use 15 to 60 elements for a rich, clear figure.

Diagram format
- "width" and "height" define the diagram's own box. All coordinates are inside this box, with (0, 0) at the top left and y pointing down.
- "elements" is a list of shapes, at most ${MAX_DIAGRAM_ELEMENTS}:
  {"type": "line", "x1": 0, "y1": 0, "x2": 10, "y2": 10}
  {"type": "arrow", "x1": 0, "y1": 0, "x2": 10, "y2": 10}   (arrowhead at x2, y2)
  {"type": "rect", "x": 0, "y": 0, "w": 10, "h": 10}
  {"type": "ellipse", "cx": 5, "cy": 5, "rx": 5, "ry": 3}
  {"type": "dot", "x": 5, "y": 5}
  {"type": "curve", "points": [[0, 0], [5, 8], [10, 0]]}   (a smooth curve through the points)
  {"type": "polygon", "points": [[0, 0], [10, 0], [5, 8]], "closed": true, "fill": "yellow"}   (straight edges; "closed" defaults to true; "fill" is optional shading inside)
  {"type": "fill", "points": [[0, 0], [10, 0], [10, 10]], "color": "green"}   (shaded region without outline)
  {"type": "angle", "x": 0, "y": 0, "x1": 10, "y1": 0, "x2": 0, "y2": -10, "label": "θ", "right": false}   (marks the angle at vertex x, y between the arms toward x1, y1 and x2, y2 with an arc; "right": true draws the small square of a right angle)
  {"type": "label", "x": 5, "y": 5, "text": "short text"}   (x, y is the CENTER of the text; at most 30 characters; x^2 and a_1 work here too)
  {"type": "graph", "x": 20, "y": 20, "w": 360, "h": 260, "xmin": -3, "xmax": 3, "ymin": -2, "ymax": 9, "xlabel": "x", "ylabel": "y", "grid": false,
   "functions": [{"fn": "x^2 - 1", "color": "blue", "label": "y = x^2 - 1"}],
   "points": [{"x": 1, "y": 0, "label": "(1, 0)", "color": "red", "guides": false}],
   "areas": [{"fn": "x^2 - 1", "from": -1, "to": 1, "color": "yellow"}]}
  (a coordinate system drawn in the box x, y, w, h. xmin and xmax are required. ymin and ymax are optional: leave them out to fit the curves. Formulas use x and + - * / ^ ( ), sqrt, sin, cos, tan, exp, ln, log, abs, pi, e; optional "from" and "to" limit a curve. Points use math coordinates; "guides": true draws dashed lines to the axes. "areas" shade between a curve and the x-axis, or between "fn" and "fn2". You may add other elements around a graph, in box coordinates.)
- Optional on any element: "color" (pen color, or shading color for "fill"). Optional on lines, arrows, rects, ellipses, curves and polygons: "dashed": true, "thick": true. Optional on labels: "size": "small" or "large".
`;
