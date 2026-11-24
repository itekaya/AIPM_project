// UI strings: every key used by static HTML exists, and no string is empty.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { S, lookupString } from "../public/strings.js";

const pages = ["public/index.html", "public/review.html"].map((f) => [f, readFileSync(new URL(`../${f}`, import.meta.url), "utf8")]);

test("every data-s and data-s-attr key in the HTML exists in S", () => {
  let checked = 0;
  for (const [file, html] of pages) {
    for (const m of html.matchAll(/data-s="([^"]+)"/g)) {
      assert.equal(typeof lookupString(m[1]), "string", `${file}: missing string ${m[1]}`);
      checked++;
    }
    for (const m of html.matchAll(/data-s-attr="([^"]+)"/g)) {
      for (const pair of m[1].split(";")) {
        const key = pair.split(":")[1]?.trim();
        assert.equal(typeof lookupString(key), "string", `${file}: missing string ${key}`);
        checked++;
      }
    }
  }
  assert.ok(checked > 20);
});

test("no string in S is empty", () => {
  const walk = (o, path) => {
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === "string") assert.ok(v.trim().length > 0, `S.${path}${k} is empty`);
      else if (Array.isArray(v)) v.forEach((x, i) => typeof x === "string" && assert.ok(x.trim(), `S.${path}${k}[${i}] is empty`));
      else if (v && typeof v === "object") walk(v, `${path}${k}.`);
    }
  };
  walk(S, "");
});
