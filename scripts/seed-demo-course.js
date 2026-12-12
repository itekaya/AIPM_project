// Seeds a rich, PII-free EPFL Analysis I & General Physics I demo course into SQLite
// (6 Moodle weeks, Weekly Study Plan, Topic Mastery heatmap spread, and FSRS flashcards)
// so the app never looks blank on Demo Day! Safe to run multiple times (idempotent).

import { openStorage } from "../lib/storage.js";
import { importMoodleCourse } from "../lib/moodle.js";
import { updateMastery } from "../lib/mastery.js";
import { generateStudyPlan } from "../lib/studyPlan.js";
import { createCards, listCards } from "../lib/cards.js";
import { getCourse, listCourses } from "../lib/courses.js";
import { DEMO_MOODLE_PAYLOAD } from "../public/brand.js";

const storage = openStorage({ dataDir: "data" });
const { db } = storage;

try {
  const existing = listCourses(db).find((c) => c.title === DEMO_MOODLE_PAYLOAD.courseTitle);
  const res = importMoodleCourse(db, {
    ...DEMO_MOODLE_PAYLOAD,
    courseId: existing?.id
  });
  const courseId = res.course.id;

  // Seed realistic weak / review / strong mastery across Moodle weeks so the Heatmap shines!
  const masterySeed = [
    ["t_w1_limits", "Limits & Continuity", 0.88],
    ["t_w2_diff", "Differentiation & Taylor", 0.72],
    ["t_w3_ibp", "Integration by Parts", 0.34],
    ["t_w4_ode", "Differential Equations", 0.48],
    ["t_w5_newton", "Newtonian Mechanics & Inclined Planes", 0.38],
    ["t_w6_proj", "Conservation of Energy & Projectiles", 0.80]
  ];
  for (const [topicId, topicName, score] of masterySeed) {
    updateMastery(db, courseId, topicId, topicName, score);
  }

  // Regenerate study plan so weak weeks surface to Today's Focus!
  const plan = generateStudyPlan(db, courseId, { examDate: DEMO_MOODLE_PAYLOAD.examDate });

  // Seed 6 high-quality course flashcards (idempotent check)
  if (listCards(db, courseId).length === 0) {
    createCards(db, [
      { courseId, topicId: "t_w3_ibp", topicName: "Integration by Parts", kind: "formula", origin: "course", front: "State the integration by parts formula and LIATE rule for choosing u.", back: "∫ u dv = u·v − ∫ v du. Choose u in LIATE order: Logarithmic, Inverse trig, Algebraic, Trigonometric, Exponential.", language: "en" },
      { courseId, topicId: "t_w3_ibp", topicName: "Integration by Parts", kind: "mistake", origin: "mistake", front: "Common mistake: for ∫ x·e^(3x) dx, why is dv = e^(3x) dx better than u = e^(3x)?", back: "Choosing u = x makes du = dx (simpler!), whereas choosing u = e^(3x) raises the power of x to x²/2.", language: "en" },
      { courseId, topicId: "t_w5_newton", topicName: "Newtonian Mechanics & Inclined Planes", kind: "formula", origin: "course", front: "On an inclined plane at angle θ, what are the components of weight mg parallel and perpendicular to the slope?", back: "Parallel (down-slope): mg·sin(θ). Perpendicular (into slope): mg·cos(θ), balanced by Normal force N = mg·cos(θ).", language: "en" },
      { courseId, topicId: "t_w5_newton", topicName: "Newtonian Mechanics & Inclined Planes", kind: "concept", origin: "course", front: "Which direction does static friction f_s point for a block tending to slide down a ramp?", back: "Up the slope, parallel to the surface, opposing impending motion, with |f_s| ≤ μ_s · N.", language: "en" },
      { courseId, topicId: "t_w6_proj", topicName: "Conservation of Energy & Projectiles", kind: "formula", origin: "course", front: "Write the maximum height H_max and horizontal range R of a projectile launched at speed v₀ and angle θ (flat ground).", back: "H_max = (v₀·sin θ)² / (2g) and R = (v₀²·sin 2θ) / g. Maximum range occurs at θ = 45°.", language: "en" },
      { courseId, topicId: "t_w1_limits", topicName: "Limits & Continuity", kind: "concept", origin: "course", front: "When can you apply L'Hôpital's rule to lim f(x)/g(x)?", back: "Only for indeterminate forms 0/0 or ∞/∞ where f and g are differentiable near the limit point and g'(x) ≠ 0.", language: "en" }
    ]);
  }

  console.log("Demo course seeded cleanly:", {
    courseId,
    title: getCourse(db, courseId)?.title,
    weeks: res.weeksCount,
    cards: listCards(db, courseId).length,
    studyPlanItems: plan.weeks.reduce((s, w) => s + w.items.length, 0),
    readinessPct: plan.readinessPct,
    weekStatuses: plan.weeks.map((w) => `W${w.weekNum}:${w.readinessPct}%(${w.status})`)
  });
} finally {
  storage.db.close();
}
