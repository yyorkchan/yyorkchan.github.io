// Verifies the journey motion actually runs: the ink veil lifting as a band
// arrives, the staggered text, and the photo drifting. Headless screenshots
// cannot scroll, so this drives Chrome over DevTools, overrides the host OS
// reduce-motion setting, scrolls, and reads computed styles - waiting two frames
// after each scroll, because scroll timelines only update on the next frame.
//
// Usage: npm run build && npm run probe
// Serves dist itself on a free port, so no separate server is needed. Pass a URL
// as an argument to probe something else, or CHROME_PATH if Chrome is elsewhere.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const DIST = path.join(process.cwd(), "dist");
const TYPES = {
  ".html": "text/html", ".css": "text/css", ".js": "text/javascript",
  ".avif": "image/avif", ".webp": "image/webp", ".jpg": "image/jpeg",
  ".png": "image/png", ".svg": "image/svg+xml", ".xml": "application/xml",
  ".txt": "text/plain",
};

function serveDist() {
  const server = createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    if (p.endsWith("/")) p += "index.html";
    const file = path.join(DIST, p);
    if (!file.startsWith(DIST) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404);
      return res.end("not found");
    }
    res.writeHead(200, {
      "content-type": TYPES[path.extname(file)] || "application/octet-stream",
    });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, url: "http://127.0.0.1:" + server.address().port + "/" })
    )
  );
}

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/opt/google/chrome/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);
const CHROME = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!CHROME) {
  console.error("No Chrome found. Set CHROME_PATH to the browser binary.");
  process.exit(1);
}

let served = null;
let URL_TO_TEST = process.argv[2];
if (!URL_TO_TEST) {
  if (!existsSync(path.join(DIST, "index.html"))) {
    console.error("No dist/index.html - run `npm run build` first.");
    process.exit(1);
  }
  served = await serveDist();
  URL_TO_TEST = served.url;
}

const profile = mkdtempSync(path.join(tmpdir(), "cdp-"));
const PORT = 9333 + Math.floor(Math.random() * 500);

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

// Drift geometry, measured at five points across the whole cover range. Gives
// the travel in real pixels, how it is distributed (linear vs eased), and - the
// part that matters for a photo - whether the travel still fits inside the
// overhang, since anything larger slides the image off its own window.
const driftProfile = await evaluate(`(async () => {
  const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const band = document.querySelector('.band');
  const media = band.querySelector('.media');
  const img = band.querySelector('.media img');
  const box = media.getBoundingClientRect();
  const top = box.top + scrollY, h = box.height;
  const span = innerHeight + h;
  const at = async (y) => {
    scrollTo({ top: Math.round(y), behavior: 'instant' });
    await frame();
    const t = getComputedStyle(img).translate.split(' ')[1];
    return Number.parseFloat(t) || 0;
  };
  const start = top - innerHeight;
  const samples = [];
  for (let i = 0; i <= 4; i++) samples.push(await at(start + span * (i / 4)));
  return { samples, span, imgH: img.getBoundingClientRect().height, boxH: h };
})()`);
const travelPct = Math.abs(driftProfile.samples[4] - driftProfile.samples[0]);
const travelPx = (travelPct / 100) * driftProfile.imgH;
const overhangPx = (driftProfile.imgH - driftProfile.boxH) / 2;
const lagPct = (travelPx / driftProfile.span) * 100;
const firstStep = Math.abs(driftProfile.samples[1] - driftProfile.samples[0]);
const midStep = Math.abs(driftProfile.samples[2] - driftProfile.samples[1]);
console.log("drift");
console.log("  samples:       ", JSON.stringify(driftProfile.samples.map((v) => Number(v.toFixed(2)))));
console.log("  travel:        ", travelPct.toFixed(1) + "% of image = " + travelPx.toFixed(1) + "px");
console.log("  overhang/side: ", overhangPx.toFixed(1) + "px");
console.log("  lags scroll by:", lagPct.toFixed(1) + "%");
console.log("  step 1 vs 2:   ", firstStep.toFixed(2) + " vs " + midStep.toFixed(2));

// The ending is the one screen the bands never reach, so it gets its own
// arrival. Sampled across the whole entry rather than at one guessed offset:
// the widest spread of opacities is where the stagger is most visible.
const endTop = await evaluate("document.querySelector('.end').offsetTop");
const readEnding = async (y) => evaluate(`(async () => {
  const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  scrollTo({ top: ${y}, behavior: 'instant' });
  await frame();
  const o = (s) => Number(getComputedStyle(document.querySelector(s)).opacity);
  return { mono: o('.end .mono'), h2: o('.end h2'), sub: o('.end-sub'), links: o('.end-links') };
})()`);
let endingSpread = null;
for (let i = 0; i <= 10; i++) {
  const s = await readEnding(endTop - 1113 + i * 60);
  const vals = Object.values(s);
  const spread = Math.max(...vals) - Math.min(...vals);
  if (!endingSpread || spread > endingSpread.spread) endingSpread = { ...s, spread };
}
const endingSettled = await evaluate(`(async () => {
  const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
  await frame();
  const o = (s) => Number(getComputedStyle(document.querySelector(s)).opacity);
  return [o('.end .mono'), o('.end h2'), o('.end-sub'), o('.end-links')];
})()`);
console.log("ending");
console.log("  widest spread: ", JSON.stringify(endingSpread));
console.log("  at the bottom: ", JSON.stringify(endingSettled.map((v) => Number(v.toFixed(2)))));

// The reduce tier is what someone with "reduce motion" on actually gets, so the
// ending has to arrive there too - opacity only, same sequence, no travel.
await setMotion("reduce");
let endingReduceSpread = null;
for (let i = 0; i <= 10; i++) {
  const s = await readEnding(endTop - 1113 + i * 60);
  const vals = Object.values(s);
  const spread = Math.max(...vals) - Math.min(...vals);
  if (!endingReduceSpread || spread > endingReduceSpread.spread) endingReduceSpread = { ...s, spread };
}
console.log("  reduce tier:   ", JSON.stringify(endingReduceSpread));
await setMotion("no-preference");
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
  ["ending text arrives in sequence, not all at once", endingSpread.spread > 0.3],
  ["ending kicker leads the links", endingSpread.mono > endingSpread.links],
  ["ending text is fully lit at the bottom", endingSettled.every((v) => v > 0.99)],
  ["reduce motion: ending still arrives in sequence", endingReduceSpread.spread > 0.3],
  // Amplitude is deliberately not asserted: +/-8% was tried against +/-4.2% and
  // bought nothing but a tighter crop, so the target is "all the travel this
  // frame can carry", which is what the overhang ratio below measures.
  ["drift uses most of the overhang available to it", travelPx / 2 >= overhangPx * 0.8],
  ["drift eases instead of running at constant speed", midStep > firstStep * 1.15],
  ["drift travel stays inside the overhang (no exposed edge)", travelPx / 2 <= overhangPx + 0.5],
];
for (const [label, ok] of checks) console.log((ok ? "  PASS  " : "  FAIL  ") + label);
const failed = checks.filter(([, ok]) => !ok).length;
console.log("\n" + (checks.length - failed) + " passed, " + failed + " failed");

ws.close();
chrome.kill();
served?.server.close();
process.exit(failed ? 1 : 0);
