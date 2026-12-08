// Palette contrast guard. Deterministic: no browser, no screenshots.
const TOKENS = {
  ink: "#0B0A14",
  ink2: "#12233F",
  night: "#1B1230",
  cream: "#F4EDE4",
  muted: "#9A92AD",
  gold: "#F7C97E",
  orange: "#E8793F",
  tealBright: "#37A3AE",
};

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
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

// [foreground, background, minimum, why]
const PAIRS = [
  ["cream", "ink", 4.5, "body text on ink"],
  ["cream", "night", 4.5, "body text on night"],
  ["gold", "ink", 4.5, "hero em + closing em"],
  ["tealBright", "ink", 4.5, "links and kickers"],
  ["muted", "ink", 4.5, "mono captions and footer"],
  ["tealBright", "ink2", 4.5, "links over hero vignette"],
  ["orange", "ink", 3.0, "large display only"],
];

let failed = 0;
for (const [fg, bg, min, why] of PAIRS) {
  const r = ratio(hex(TOKENS[fg]), hex(TOKENS[bg]));
  const ok = r >= min;
  if (!ok) failed++;
  console.log("  " + (ok ? "PASS" : "FAIL") + "  " + fg + " on " + bg + ": " + r.toFixed(2) + ":1 (needs " + min + ") - " + why);
}

const orangeBody = ratio(hex(TOKENS.orange), hex(TOKENS.ink));
console.log(
  "  INFO  orange on ink = " + orangeBody.toFixed(2) + ":1 - " +
  (orangeBody >= 4.5
    ? "clears body text, but keep it for display: large warm areas vibrate against violet"
    : "below 4.5, so orange is large-display only")
);

console.log("\n" + (PAIRS.length - failed) + " passed, " + failed + " failed");
process.exit(failed ? 1 : 0);
