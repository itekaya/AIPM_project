// Topic mastery: an exponentially weighted score per course topic (0..1) with the number of observations.
export function updateMastery(db, courseId, topicId, topicName, score, { alpha = 0.3 } = {}) {
  const s = Math.min(1, Math.max(0, score));
  const now = Date.now();
  const old = db.prepare("SELECT score, evidence FROM topic_mastery WHERE course_id = ? AND topic_id = ?").get(courseId, topicId);
  if (!old) {
    db.prepare("INSERT INTO topic_mastery (course_id, topic_id, topic_name, score, evidence, updated_at) VALUES (?, ?, ?, ?, 1, ?)")
      .run(courseId, topicId, topicName, s, now);
    return s;
  }
  const next = alpha * s + (1 - alpha) * old.score;
  db.prepare("UPDATE topic_mastery SET topic_name = ?, score = ?, evidence = evidence + 1, updated_at = ? WHERE course_id = ? AND topic_id = ?")
    .run(topicName, next, now, courseId, topicId);
  return next;
}

export function listMastery(db, courseId) {
  return db.prepare("SELECT topic_id, topic_name, score, evidence FROM topic_mastery WHERE course_id = ? ORDER BY score ASC, topic_name")
    .all(courseId).map((r) => ({ topicId: r.topic_id, topicName: r.topic_name, score: r.score, evidence: r.evidence }));
}

// Topics with a score below 0.6 (weakest first) that have at least `minEvidence` observations.
export function weakTopics(db, courseId, { limit = 5, minEvidence = 1 } = {}) {
  return listMastery(db, courseId).filter((t) => t.score < 0.6 && t.evidence >= minEvidence).slice(0, limit);
}
