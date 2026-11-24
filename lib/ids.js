// Time-sortable, URL-safe ids with a one-letter prefix (c course, n notebook, p page, ...).
import { randomBytes } from "node:crypto";

export function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${randomBytes(5).toString("hex")}`;
}
