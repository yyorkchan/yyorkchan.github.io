// Palette contrast guard.
// The tokens are read straight out of global.css, so editing a colour in the
// stylesheet and breaking contrast actually fails this check. A copy of the
// hex values living in here would silently drift from the stylesheet.
import { readFile } from "node:fs/promises";

const CSS_PATH = "src/styles/global.css";
const css = await readFile(CSS_PATH, "utf8");

const fails = [];
const oks = [];

const rootBlock = css.match(/:root\s*\{([\s\S]*?)\}/)?.[1];
if (!rootBlock) {
  console.error("could not find the :root block in " + CSS_PATH);
  process.exit(1);
}

const TOKENS = {};
for (const m of rootBlock.matchAll(/--([\w-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\s*;/g)) {
  TOKENS[m[1]] = m[2];
}

const REQUIRED = ["ink", "ink2", "night", "cream", "muted", "gold", "orange", "teal-b"];
const missing = REQUIRED.filter((t) => !TOKENS[t]);
if (missing.length) {
  console.error("tokens missing from " + CSS_PATH + ": " + missing.join(", "));
  process.exit(1);
}

// #rgb -> #rrggbb, then to [r,g,b]
const hex = (h) => {
  let s = h.slice(1);
  if (s.length === 3) s = s.split("").map((c) => c + c).join("");
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
};

const lum = ([r, g, b]) => {
  const f = (c) => {
    c /= 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};

const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

// text painted at an alpha is not the token colour - composite it first
const over = (fg, bg, a) => fg.map((c, i) => Math.round(c * a + bg[i] * (1 - a)));

// Alphas are read from the stylesheet too: if these rules change shape, the
// check fails loudly instead of quietly measuring something else.
const heroSubAlpha = Number(
  css.match(/\.hero-sub\s*\{[^}]*color:\s*rgba\(\s*244,\s*237,\s*228,\s*([\d.]+)\s*\)/)?.[1]
);
const navLinkOpacity = Number(css.match(/\.nav a\s*\{[^}]*opacity:\s*([\d.]+)/)?.[1]);

if (!Number.isFinite(heroSubAlpha)) fails.push("could not read .hero-sub text alpha from " + CSS_PATH);
if (!Number.isFinite(navLinkOpacity)) fails.push("could not read .nav a opacity from " + CSS_PATH);

// [foreground, background, minimum, why]
const PAIRS = [
  ["cream", "ink", 4.5, "body text on ink"],
  ["cream", "night", 4.5, "body text on night"],
  ["gold", "ink", 4.5, "hero em and closing em"],
  ["teal-b", "ink", 4.5, "links, focus ring, information labels"],
  ["muted", "ink", 4.5, "mono captions and footer"],
  ["teal-b", "ink2", 4.5, "links over the hero vignette"],
  ["gold", "night", 4.5, "gold over the night canvas"],
  ["orange", "ink", 3.0, "large display only"],
];

for (const [fg, bg, min, why] of PAIRS) {
  const r = ratio(hex(TOKENS[fg]), hex(TOKENS[bg]));
  if (r >= min) oks.push(fg + " on " + bg + ": " + r.toFixed(2) + ":1 (needs " + min + ") - " + why);
  else fails.push(fg + " on " + bg + ": " + r.toFixed(2) + ":1 - BELOW " + min + " - " + why);
}

// Composited text: the painted colour is the token at reduced alpha.
if (Number.isFinite(heroSubAlpha)) {
  const r = ratio(over(hex(TOKENS.cream), hex(TOKENS.ink), heroSubAlpha), hex(TOKENS.ink));
  const msg = "cream@" + heroSubAlpha + " over ink: " + r.toFixed(2) + ":1 (needs 4.5) - .hero-sub";
  if (r >= 4.5) oks.push(msg);
  else fails.push(msg.replace("needs 4.5", "BELOW 4.5"));
}
if (Number.isFinite(navLinkOpacity)) {
  const r = ratio(over(hex(TOKENS.cream), hex(TOKENS.ink), navLinkOpacity), hex(TOKENS.ink));
  const msg = "cream@" + navLinkOpacity + " over ink: " + r.toFixed(2) + ":1 (needs 4.5) - .nav a";
  if (r >= 4.5) oks.push(msg);
  else fails.push(msg.replace("needs 4.5", "BELOW 4.5"));
}

for (const m of oks) console.log("  PASS  " + m);
for (const m of fails) console.log("  FAIL  " + m);
console.log(
  "\n" + oks.length + " passed, " + fails.length + " failed" +
  "\n  INFO  text painted over a photograph (hero copy, nav pill, band chips) is not\n" +
  "        modelled here; that case is measured from a screenshot, see the hero probe."
);
process.exit(fails.length ? 1 : 0);
