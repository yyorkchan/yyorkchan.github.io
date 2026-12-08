// Asserts image weight and format coverage in the build.
import { readdir, stat, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const BUDGET = 250 * 1024; // normal responsive image
const HERO_BUDGET = 420 * 1024; // the full-bleed hero earns more
const fails = [];
const oks = [];

const dir = "dist/_astro";
if (!existsSync(dir)) {
  console.error("dist/_astro missing - run `npm run build`");
  process.exit(1);
}

const rows = [];
for (const f of await readdir(dir)) {
  if (!/\.(webp|avif|jpe?g|png)$/i.test(f)) continue;
  const s = await stat(path.join(dir, f));
  rows.push({ f, kb: Math.round(s.size / 1024), bytes: s.size });
}

const webp = rows.filter((r) => r.f.endsWith(".webp"));
const avif = rows.filter((r) => r.f.endsWith(".avif"));
const legacy = rows.filter((r) => /\.(jpe?g|png)$/i.test(r.f));

oks.push(webp.length + " webp, " + avif.length + " avif emitted");
if (avif.length === 0) fails.push("no .avif emitted - Picture formats not applied");
if (webp.length === 0) fails.push("no .webp emitted");

const biggest = rows.reduce((a, b) => (b.bytes > a.bytes ? b : a), { bytes: 0, f: "none", kb: 0 });
for (const r of rows) {
  const limit = r.f === biggest.f ? HERO_BUDGET : BUDGET;
  if (r.bytes > limit) {
    fails.push(r.f + " is " + r.kb + "KB - over " + Math.round(limit / 1024) + "KB");
  }
}
oks.push("largest " + biggest.f + " = " + biggest.kb + "KB (hero budget " + Math.round(HERO_BUDGET / 1024) + "KB)");

// no multi-megabyte originals copied straight through
const fat = legacy.filter((r) => r.bytes > 600 * 1024);
if (fat.length) fails.push("unprocessed originals in _astro: " + fat.map((r) => r.f).join(", "));

const html = await readFile("dist/index.html", "utf8");
if (!/<picture|<img/.test(html)) fails.push("no <img>/<picture> in output");

for (const m of oks) console.log("  PASS  " + m);
for (const m of fails) console.log("  FAIL  " + m);
console.log("\n" + oks.length + " passed, " + fails.length + " failed");
process.exit(fails.length ? 1 : 0);
