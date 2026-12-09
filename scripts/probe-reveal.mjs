// Verifies the journey motion actually runs: the ink veil lifting as a band
// arrives, the staggered text, and the photo drifting. Headless screenshots
// cannot scroll, so this drives Chrome over DevTools, overrides the host OS
// reduce-motion setting, scrolls, and reads computed styles - waiting two frames
// after each scroll, because scroll timelines only update on the next frame.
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
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
};

const READ_AT = (offsetExpr) => `(async () => {
  const img = document.querySelector('.band .media img');
  const band = img.closest('.band');
  const veil = band.querySelector('.veil');
  const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  scrollTo({ top: ${offsetExpr}, behavior: 'instant' });
  await frame();
  const cs = getComputedStyle(img);
  const range = (sel) => getComputedStyle(document.querySelector(sel)).animationRange;
  return {
    scrollY: Math.round(scrollY),
    veilOpacity: Number(getComputedStyle(veil).opacity),
    photoOpacity: Number(cs.opacity),
    scale: cs.scale,
    translate: cs.translate,
    names: document.getAnimations()
      .filter(a => a.effect && a.effect.target === img)
      .map(a => a.animationName),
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
const atMid = await evaluate(READ_AT("document.querySelector('.band').offsetTop - 300"));
const atEntry = await evaluate(READ_AT("document.querySelector('.band').offsetTop + 150"));
const atLeave = await evaluate(READ_AT("document.querySelector('.band').offsetTop + 600"));

await setMotion("reduce");
await evaluate("window.scrollTo({ top: 0, behavior: 'instant' }); 1");
await sleep(400);
const reduced = await evaluate(READ_AT("document.querySelector('.band').offsetTop + 150"));

console.log("animation-timeline supported:", atTop.supports);
console.log("");
console.log("motion allowed");
console.log("  at page top:   ", JSON.stringify({ veil: atTop.veilOpacity, photo: atTop.photoOpacity, names: atTop.names }));
console.log("  band rising:   ", JSON.stringify({ veil: atMid.veilOpacity }));
console.log("  band entering: ", JSON.stringify({ veil: atEntry.veilOpacity, tr: atEntry.translate }));
console.log("  band leaving:  ", JSON.stringify({ veil: atLeave.veilOpacity, tr: atLeave.translate }));
console.log("  text ranges:   ", JSON.stringify(atTop.ranges));
console.log("reduce motion");
console.log("  band in view:  ", JSON.stringify({ veil: reduced.veilOpacity, photo: reduced.photoOpacity, names: reduced.names }));

// back-to-top: hidden on the hero, present once you are into the journeys
await setMotion("no-preference");
const totopAt = async (y) => evaluate(`(async () => {
  const b = document.querySelector('.totop');
  const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  scrollTo({ top: ${y}, behavior: 'instant' });
  await frame();
  const cs = getComputedStyle(b);
  return { opacity: Number(cs.opacity), visibility: cs.visibility };
})()`);
const topBtnTop = await totopAt("0");
const topBtnMid = await totopAt("document.querySelector('.band').offsetTop + 600");
console.log("back to top");
console.log("  on the hero:   ", JSON.stringify(topBtnTop));
console.log("  in a journey:  ", JSON.stringify(topBtnMid));

const settled = (s) => s === "none" || Number.parseFloat(s) === 1;
// the closing horizon must actually finish drawing by the bottom of the page.
// A view() range on a 1px-tall element cannot complete, which left it stuck at
// about 40% width - this asserts it reaches the same width as the footer.
const horizon = await evaluate(`(async () => {
  const h = document.querySelector('.horizon');
  const withSameBox = document.querySelector('.foot');
  const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
  await frame();
  return { drawn: Math.round(h.getBoundingClientRect().width),
           target: Math.round(withSameBox.getBoundingClientRect().width) };
})()`);
console.log("closing horizon");
console.log("  at the bottom: ", JSON.stringify(horizon));

const checks = [
  ["timeline supported by this browser", atTop.supports],
  ["veil covers the frame before it arrives", atTop.veilOpacity > 0.75],
  ["veil lifts gradually rather than snapping", atMid.veilOpacity > 0.05 && atMid.veilOpacity < 0.75],
  ["veil is gone once the band is in view", atEntry.veilOpacity < 0.1],
  ["photo itself is never faded out (no generic zoom/fade)", atTop.photoOpacity > 0.95],
  ["no scale on the photo", settled(atTop.scale)],
  ["kicker/headline/body have three distinct ranges", new Set(atTop.ranges).size === 3],
  ["photo drifts through its frame", atTop.names.includes("drift")],
  ["drift travels further as the band leaves", pct(atLeave.translate) > pct(atEntry.translate)],
  ["reduce motion: veil never used", reduced.veilOpacity === 0],
  ["reduce motion: photo fades instead", reduced.names.includes("fade-in")],
  ["reduce motion: no drift", reduced.translate === "none"],
  ["reduce motion: visible when in view", reduced.photoOpacity > 0.95],
  ["back-to-top is hidden on the hero", topBtnTop.visibility === "hidden" && topBtnTop.opacity < 0.05],
  ["back-to-top is available in the journeys", topBtnMid.visibility === "visible" && topBtnMid.opacity > 0.9],
  ["closing horizon finishes drawing at the bottom", horizon.drawn >= horizon.target * 0.98],
];

console.log("");
for (const [label, ok] of checks) console.log((ok ? "  PASS  " : "  FAIL  ") + label);
const failed = checks.filter(([, ok]) => !ok).length;
console.log("\n" + (checks.length - failed) + " passed, " + failed + " failed");

ws.close();
chrome.kill();
process.exit(failed ? 1 : 0);
