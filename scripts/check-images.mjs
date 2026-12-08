// Asserts image weight and format coverage in the build.
// The hero budget is tied to the <picture> actually marked fetchpriority="high",
// not "the biggest file" - otherwise a fat band photo silently eats the hero
// allowance while the real hero is measured against the small budget.
import { readdir, stat, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const BUDGET = 250 * 1024;
const HERO_BUDGET = 420 * 1024;
const fails = [];
const oks = [];

const dir = "dist/_astro";
if (!existsSync(dir)) {
  console.error("dist/_astro missing - run `npm run build`");
  process.exit(1);
}

const html = await readFile("dist/index.html", "utf8");
const pictures = [...html.matchAll(/<picture>[\s\S]*?<\/picture>/g)].map((m) => m[0]);
const heroPicture = pictures.find((p) => /fetchpriority="high"/.test(p));

let heroFiles = new Set();
if (!heroPicture) {
  fails.push('could not identify the hero image: no <picture> with fetchpriority="high"');
} else {
  heroFiles = new Set([...heroPicture.matchAll(/\/_astro\/([^"\s,]+)/g)].map((m) => m[1]));
  if (heroFiles.size === 0) fails.push("hero <picture> references no _astro files");
  oks.push("hero classified by fetchpriority=high: " + heroFiles.size + " file(s)");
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

let heaviest = { bytes: 0, f: "none", kb: 0 };
for (const r of rows) {
  if (r.bytes > heaviest.bytes) heaviest = r;
  const isHero = heroFiles.has(r.f);
  const limit = isHero ? HERO_BUDGET : BUDGET;
  if (r.bytes > limit) {
    fails.push(
      r.f + " is " + r.kb + "KB - over " + Math.round(limit / 1024) + "KB (" + (isHero ? "hero" : "band") + ")"
    );
  }
}
oks.push("heaviest asset " + heaviest.f + " = " + heaviest.kb + "KB");

// no multi-megabyte originals copied straight through
const fat = legacy.filter((r) => r.bytes > 600 * 1024);
if (fat.length) fails.push("unprocessed originals in _astro: " + fat.map((r) => r.f).join(", "));

if (pictures.length === 0) fails.push("no <picture> elements in output");

for (const m of oks) console.log("  PASS  " + m);
for (const m of fails) console.log("  FAIL  " + m);
console.log("\n" + oks.length + " passed, " + fails.length + " failed");
process.exit(fails.length ? 1 : 0);
