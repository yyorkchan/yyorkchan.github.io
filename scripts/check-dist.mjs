// Asserts the built page is indexable and pre-rendered. Run after `npm run build`.
import { readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const DIST = "dist";
const fails = [];
const oks = [];
const check = (cond, okMsg, failMsg) => (cond ? oks.push(okMsg) : fails.push(failMsg));

const indexPath = path.join(DIST, "index.html");
if (!existsSync(indexPath)) {
  console.error("dist/index.html missing - run `npm run build` first");
  process.exit(1);
}
const html = await readFile(indexPath, "utf8");
const journeys = JSON.parse(await readFile("src/data/journeys.json", "utf8"));

// --- structure ---
const h1s = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)];
check(h1s.length === 1, "one <h1>", "expected exactly 1 <h1>, found " + h1s.length);

const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1]?.trim();
check(
  Boolean(title) && title.length <= 65,
  "title (" + (title?.length ?? 0) + " chars)",
  "title missing or over 65 chars: " + (title ?? "none")
);

const desc = html.match(/<meta[^>]+name="description"[^>]+content="([^"]*)"/)?.[1];
check(
  Boolean(desc) && desc.length >= 50 && desc.length <= 160,
  "meta description (" + (desc?.length ?? 0) + " chars)",
  "meta description missing or outside 50-160 chars: " + (desc ? desc.length + " chars" : "none")
);

// --- canonical ---
const canonical = html.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/)?.[1];
check(
  canonical === "https://yyorkchan.github.io/",
  "canonical " + canonical,
  "canonical missing or not https://yyorkchan.github.io/ - got " + (canonical ?? "none")
);

// --- Google Search Console ownership proof must survive every build ---
const gsv = html.match(/<meta name="google-site-verification" content="([^"]+)"/)?.[1];
check(
  gsv === "CNmMmM_z2W_0TO_HHgbX0N5B88PsIYGEBJ0t8K5vsd8",
  "google-site-verification meta present",
  "google-site-verification meta missing or changed: " + (gsv ?? "none")
);

// --- JSON-LD ---
const blocks = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
let person = false;
for (const raw of blocks) {
  try {
    const o = JSON.parse(raw);
    if (o["@type"] === "Person" && o.name) person = true;
  } catch (e) {
    fails.push("JSON-LD block does not parse: " + e.message);
  }
}
check(person, "JSON-LD Person parses", "no valid JSON-LD Person block (found " + blocks.length + " block(s))");

// --- must not be excluded from search ---
check(!/noindex/i.test(html), "no noindex", "page contains 'noindex'");

// --- journey content must be PRE-RENDERED, not injected by JS ---
const missing = journeys.filter((j) => !html.includes(j.place) || !html.includes(j.headline));
check(
  missing.length === 0,
  "all " + journeys.length + " journeys pre-rendered",
  "journeys missing from pre-rendered HTML: " + missing.map((m) => m.place).join(", ")
);
// the region label must come from the data, not a second hand-maintained list
const badLabels = journeys.filter((j) => !j.country || !html.includes(j.country));
check(
  badLabels.length === 0,
  "all " + journeys.length + " region labels rendered from journeys.json",
  "region labels missing or hand-maintained: " + badLabels.map((m) => m.place).join(", ")
);
check(
  html.includes("I haven't been") || html.includes("I haven&#39;t been"),
  "closing line pre-rendered",
  "closing line missing from HTML"
);

// --- every <img> is sized (protects CLS) ---
const imgs = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
const unsized = imgs.filter((t) => !/\bwidth=/.test(t) || !/\bheight=/.test(t));
check(
  imgs.length > 0 && unsized.length === 0,
  "all " + imgs.length + " <img> have width+height",
  "<img> without width/height: " + unsized.length
);

// --- crawlability files ---
check(existsSync(path.join(DIST, "sitemap-index.xml")), "sitemap-index.xml exists", "dist/sitemap-index.xml missing");
// /sitemap.xml is what people and most tools try first
check(existsSync(path.join(DIST, "sitemap.xml")), "sitemap.xml alias exists", "dist/sitemap.xml missing - is scripts/sitemap-alias.mjs wired into the build?");
if (existsSync(path.join(DIST, "robots.txt"))) {
  const robots = await readFile(path.join(DIST, "robots.txt"), "utf8");
  check(
    /User-agent:\s*\*/i.test(robots) && /Allow:\s*\//i.test(robots) && /Sitemap:/i.test(robots),
    "robots.txt allows and points at sitemap",
    "robots.txt must Allow: / and name a Sitemap"
  );
} else {
  fails.push("dist/robots.txt missing");
}

// --- internal refs must resolve to real files ---
const refs = [...html.matchAll(/(?:href|src)="(\/[^"#?]*)"/g)].map((m) => m[1]);
const broken = refs.filter((r) => {
  return !existsSync(path.join(DIST, r)) && !existsSync(path.join(DIST, r, "index.html"));
});
check(broken.length === 0, refs.length + " internal refs resolve", "broken internal refs: " + broken.join(", "));

// --- every in-page anchor must land on a real element ---
// (a fragment pointing at a mid-band column slices the photo above it, which is
// how the old #about link produced a half-cut Japan photo)
const fragments = [...html.matchAll(/href="#([\w-]+)"/g)].map((m) => m[1]);
const danglingFragments = fragments.filter((id) => !new RegExp('id="' + id + '"').test(html));
check(
  danglingFragments.length === 0,
  fragments.length + " in-page anchors resolve to ids",
  "anchors with no matching id: " + (danglingFragments.join(", ") || "none")
);

// --- motion must not be able to hide the page ---
// The band/horizon reveal starts at opacity:0 and only becomes visible as it
// enters the viewport, which is a scroll-timeline feature. If that start state
// were not inside the @supports guard, every browser without scroll-driven
// animations (and any crawler) would get a blank page. So: the guard must exist,
// and the reveal keyframes must sit inside it.
const cssFiles = (await readdir(path.join(DIST, "_astro"))).filter((f) => f.endsWith(".css"));
if (cssFiles.length === 0) {
  fails.push("no built CSS found in dist/_astro");
} else {
  const css = (
    await Promise.all(cssFiles.map((f) => readFile(path.join(DIST, "_astro", f), "utf8")))
  ).join("\n");

  const guard = css.match(/@supports\s*\(animation-timeline:\s*view\(\)\)\s*\{/);
  check(Boolean(guard), "scroll reveals sit behind @supports (animation-timeline: view())", "no @supports (animation-timeline: view()) guard in the built CSS");

  // every keyframes block that drives a reveal must sit inside a view() guard,
  // so a browser without scroll timelines can never be left at opacity:0
  const guardRanges = [];
  for (const m of css.matchAll(/@supports\s*\(animation-timeline:\s*view\(\)\)\s*\{/g)) {
    let depth = 0;
    const start = m.index + m[0].length - 1;
    let end = css.length;
    for (let i = start; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") {
        depth--;
        if (depth === 0) { end = i; break; }
      }
    }
    guardRanges.push([start, end]);
  }
  const inside = (i) => guardRanges.some(([s, e]) => i > s && i < e);

  const settleAt = [...css.matchAll(/@keyframes (settle|light-up|drift)\b/g)].map((m) => m.index);
  check(
    settleAt.length > 0 && settleAt.every(inside),
    "reveal keyframes live inside the guard",
    "@keyframes settle is not inside a @supports view() guard - unsupported browsers would sit at opacity:0"
  );
  // The failure mode that would blank the page for a crawler or an older
  // browser is an `animation-timeline` declared without an @supports guard: the
  // timeline never advances there, so a `from { opacity: 0 }` start state is
  // never left. Comments are stripped first - they discuss timelines without
  // declaring one.
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const supportsRanges = [];
  for (const m of bare.matchAll(/@supports\s*\((?:[^()]|\([^()]*\))*\)\s*\{/g)) {
    if (!m[0].includes("animation-timeline")) continue;
    let depth = 0;
    const start = m.index + m[0].length - 1;
    let end = bare.length;
    for (let i = start; i < bare.length; i++) {
      if (bare[i] === "{") depth++;
      else if (bare[i] === "}") {
        depth--;
        if (depth === 0) { end = i; break; }
      }
    }
    supportsRanges.push([start, end]);
  }
  // Only declarations, which always follow "{" or ";" - the same words also
  // appear inside the @supports condition that guards them.
  const unguardedTimelines = [...bare.matchAll(/[;{]\s*animation-timeline:/g)].filter(
    (m) => {
      const at = m.index + m[0].indexOf("animation-timeline");
      return !supportsRanges.some(([s, e]) => at > s && at < e);
    }
  );
  check(
    unguardedTimelines.length === 0,
    "every animation-timeline sits inside an @supports guard",
    unguardedTimelines.length +
      " animation-timeline declarations outside an @supports guard - a browser without scroll timelines would hold the element at its start state"
  );
  check(
    /prefers-reduced-motion:\s*no-preference/.test(css),
    "motion gated on prefers-reduced-motion",
    "motion is not gated on prefers-reduced-motion: no-preference"
  );

  // Chrome rejects a timeline inside the `animation` shorthand, and the CSS
  // minifier will happily produce exactly that from shorthand + animation-timeline.
  // The result is an animation-name of `none` and a reveal that never runs.
  const folded = css.match(/animation:[^;}]*view\(/);
  check(
    !folded,
    "animation-timeline is not folded into the animation shorthand",
    "minifier folded the timeline into the animation shorthand (" +
      (folded ? folded[0].slice(0, 60) : "") +
      ") - Chrome rejects that declaration and the reveal never runs"
  );
}

for (const m of oks) console.log("  PASS  " + m);
for (const m of fails) console.log("  FAIL  " + m);
console.log("\n" + oks.length + " passed, " + fails.length + " failed");
process.exit(fails.length ? 1 : 0);
