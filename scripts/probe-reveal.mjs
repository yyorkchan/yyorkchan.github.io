// Verifies the scroll reveal actually runs, and that the stagger is really
// staggered. Headless screenshots cannot scroll, so this drives Chrome over the
// DevTools protocol, overrides the host OS reduce-motion setting, scrolls, and
// reads computed styles.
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
  return r.result?.value;
};

// photo: opacity + scale. text: the three ranges, to prove the stagger exists.
const PROBE = `(() => {
  const img = document.querySelector('.band .media img');
  const cs = getComputedStyle(img);
  const range = (sel) => getComputedStyle(document.querySelector(sel)).animationRange;
  return {
    supports: CSS.supports('animation-timeline: view()'),
    opacity: Number(cs.opacity),
    scale: cs.scale,
    name: cs.animationName,
    timeline: cs.animationTimeline,
    ranges: [range('.band .text .mono'), range('.band .text h2'), range('.band .text h2 + p')],
  };
})()`;

const setMotion = (value) =>
  send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-reduced-motion", value },
      { name: "prefers-reduced-transparency", value: "no-preference" },
    ],
  });

const toTop = () => evaluate("window.scrollTo({ top: 0, behavior: 'instant' }); 1");
const toBand = () =>
  evaluate("window.scrollTo({ top: document.querySelector('.band').offsetTop + 120, behavior: 'instant' }); 1");

await send("Page.enable");
await send("Runtime.enable");
await setMotion("no-preference");
await send("Page.navigate", { url: URL_TO_TEST });
await sleep(2500);

const a0 = await evaluate(PROBE);
await toBand();
await sleep(900);
const a1 = await evaluate(PROBE);

await setMotion("reduce");
await toTop();
await sleep(500);
await toBand();
await sleep(900);
const r1 = await evaluate(PROBE);

const scaled = (s) => Number.parseFloat(s) > 1;
const settled = (s) => s === "none" || Number.parseFloat(s) === 1;

console.log("animation-timeline supported:", a0.supports);
console.log("");
console.log("motion allowed");
console.log("  before scroll:", JSON.stringify({ opacity: a0.opacity, scale: a0.scale, name: a0.name }));
console.log("  after scroll: ", JSON.stringify({ opacity: a1.opacity, scale: a1.scale, name: a1.name }));
console.log("  text ranges:  ", JSON.stringify(a0.ranges));
console.log("reduce motion, in view");
console.log("  ", JSON.stringify({ opacity: r1.opacity, scale: r1.scale, name: r1.name }));

const checks = [
  ["timeline supported by this browser", a0.supports],
  ["photo hidden before it enters view", a0.opacity < 0.5],
  ["photo starts slightly scaled up", scaled(a0.scale)],
  ["photo fully visible after entering view", a1.opacity > 0.95],
  ["photo settles back to scale 1", settled(a1.scale)],
  ["kicker/headline/body have three distinct ranges", new Set(a0.ranges).size === 3],
  ["reduce motion: still fades", r1.name.includes("fade")],
  ["reduce motion: no scale", settled(r1.scale)],
  ["reduce motion: visible when in view", r1.opacity > 0.95],
];

console.log("");
for (const [label, ok] of checks) console.log((ok ? "  PASS  " : "  FAIL  ") + label);
const failed = checks.filter(([, ok]) => !ok).length;
console.log("\n" + (checks.length - failed) + " passed, " + failed + " failed");

ws.close();
chrome.kill();
process.exit(failed ? 1 : 0);
