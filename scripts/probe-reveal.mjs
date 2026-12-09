// Verifies the scroll reveal actually runs, that the stagger is staggered, and
// that the photo drifts. Headless screenshots cannot scroll, so this drives Chrome
// over the DevTools protocol, overrides the host OS reduce-motion setting, scrolls,
// and reads computed styles - waiting two frames after each scroll, because the
// timeline only updates on the next frame.
//
// Usage: npm run build && (python3 -m http.server 8899 --directory dist &) && npm run probe
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const URL_TO_TEST = process.argv[2] || "http://localhost:8899/";
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const profile = mkdtempSync(path.join(tmpdir(), "cdp-"));
const PORT = 9333;

const chrome = spawn(CHROME, [
  "--headless=new", "--disable-gpu", "--hide-scrollbars",
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  "--window-size=1440,900", "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* not up yet */ }
    await sleep(150);
  }
  throw new Error("chrome devtools never came up");
}

const ws = new WebSocket(await getTarget());
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let nextId = 1;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
  }
};
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

const evaluate = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description || ""));
  return r.result?.value;
};

const READ_AT = (offsetExpr) => `(async () => {
  const img = document.querySelector('.band .media img');
  const band = img.closest('.band');
  const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  scrollTo({ top: ${offsetExpr}, behavior: 'instant' });
  await frame();
  const cs = getComputedStyle(img);
  const byName = (n) => document.getAnimations()
    .filter(a => a.effect && a.effect.target === img)
    .find(a => a.animationName === n);
  const range = (sel) => getComputedStyle(document.querySelector(sel)).animationRange;
  return {
    scrollY: Math.round(scrollY),
    imgTop: Math.round(img.getBoundingClientRect().top),
    opacity: Number(cs.opacity),
    scale: cs.scale,
    translate: cs.translate,
    names: document.getAnimations()
      .filter(a => a.effect && a.effect.target === img)
      .map(a => a.animationName),
    settleProgress: (() => { const a = byName('settle-photo'); return a ? Math.round(a.effect.getComputedTiming().progress * 100) / 100 : null })(),
    driftProgress: (() => { const a = byName('drift'); return a ? Math.round(a.effect.getComputedTiming().progress * 100) / 100 : null })(),
    ranges: [range('.band .text .mono'), range('.band .text h2'), range('.band .text h2 + p')],
    supports: CSS.supports('animation-timeline: view()'),
  };
})()`;

const setMotion = (value) =>
  send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-reduced-motion", value },
      { name: "prefers-reduced-transparency", value: "no-preference" },
    ],
  });

await send("Page.enable");
await send("Runtime.enable");
await setMotion("no-preference");
await send("Page.navigate", { url: URL_TO_TEST });
await sleep(2500);

const pct = (t) => Number.parseFloat(String(t).replace("0px", "")) || 0;

const atTop = await evaluate(READ_AT("0"));
const atEntry = await evaluate(READ_AT("document.querySelector('.band').offsetTop + 150"));
const atLeave = await evaluate(READ_AT("document.querySelector('.band').offsetTop + 600"));

await setMotion("reduce");
await evaluate("window.scrollTo({ top: 0, behavior: 'instant' }); 1");
await sleep(400);
const reduced = await evaluate(READ_AT("document.querySelector('.band').offsetTop + 150"));

console.log("animation-timeline supported:", atTop.supports);
console.log("");
console.log("motion allowed");
console.log("  at page top:   ", JSON.stringify({ op: atTop.opacity, scale: atTop.scale, tr: atTop.translate, names: atTop.names }));
console.log("  band entering: ", JSON.stringify({ op: atEntry.opacity, scale: atEntry.scale, tr: atEntry.translate, drift: atEntry.driftProgress }));
console.log("  band leaving:  ", JSON.stringify({ op: atLeave.opacity, scale: atLeave.scale, tr: atLeave.translate, drift: atLeave.driftProgress }));
console.log("  text ranges:   ", JSON.stringify(atTop.ranges));
console.log("reduce motion");
console.log("  band in view:  ", JSON.stringify({ op: reduced.opacity, scale: reduced.scale, tr: reduced.translate, names: reduced.names }));

const settled = (s) => s === "none" || Number.parseFloat(s) === 1;
const checks = [
  ["timeline supported by this browser", atTop.supports],
  ["photo hidden at page top", atTop.opacity < 0.5],
  ["photo starts slightly scaled up", Number.parseFloat(atTop.scale) > 1],
  ["photo visible once the band is in view", atEntry.opacity > 0.95],
  ["photo settles back to scale 1", settled(atEntry.scale)],
  ["kicker/headline/body have three distinct ranges", new Set(atTop.ranges).size === 3],
  ["drift is a second animation on the photo", atEntry.names.includes("drift")],
  ["drift travels further as the band leaves", pct(atLeave.translate) > pct(atEntry.translate)],
  ["reduce motion: still fades", reduced.names.includes("fade-in")],
  ["reduce motion: no scale", settled(reduced.scale)],
  ["reduce motion: no drift", reduced.translate === "none"],
  ["reduce motion: visible when in view", reduced.opacity > 0.95],
];

console.log("");
for (const [label, ok] of checks) console.log((ok ? "  PASS  " : "  FAIL  ") + label);
const failed = checks.filter(([, ok]) => !ok).length;
console.log("\n" + (checks.length - failed) + " passed, " + failed + " failed");

ws.close();
chrome.kill();
process.exit(failed ? 1 : 0);
