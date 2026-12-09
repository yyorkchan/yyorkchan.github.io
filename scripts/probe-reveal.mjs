// Throwaway-not-throwaway: verifies the scroll reveal actually runs.
// Headless screenshots cannot scroll, so this drives Chrome over the DevTools
// protocol, overrides the host OS reduce-motion setting, and reads the computed
// style of the first band's .media before and after scrolling it into view.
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

const PROBE = `(() => {
  const el = document.querySelector('.band .media');
  const cs = getComputedStyle(el);
  return {
    supports: CSS.supports('animation-timeline: view()'),
    opacity: Number(cs.opacity),
    translate: cs.translate,
    animationName: cs.animationName,
    timeline: cs.animationTimeline,
    scrollY: Math.round(scrollY),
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

console.log("animation-timeline supported:", a0.supports);
console.log("");
console.log("motion allowed");
console.log("  before scroll:", JSON.stringify({ opacity: a0.opacity, translate: a0.translate, name: a0.animationName }));
console.log("  after scroll: ", JSON.stringify({ opacity: a1.opacity, translate: a1.translate, name: a1.animationName }));
console.log("reduce motion, in view");
console.log("  ", JSON.stringify({ opacity: r1.opacity, translate: r1.translate, name: r1.animationName }));

const travels = (t) => t !== "none" && /\d/.test(t);
const checks = [
  ["timeline supported by this browser", a0.supports],
  ["hidden before it enters view", a0.opacity < 0.5],
  ["travels 16px when motion is allowed", travels(a0.translate)],
  ["fully visible after entering view", a1.opacity > 0.95],
  ["settles to zero offset", a1.translate === "0px" || a1.translate === "0px 0px" || a1.translate === "none"],
  ["reduce motion: still fades", r1.animationName.includes("fade")],
  ["reduce motion: does not travel", !travels(r1.translate)],
  ["reduce motion: visible when in view", r1.opacity > 0.95],
];

console.log("");
for (const [label, ok] of checks) console.log((ok ? "  PASS  " : "  FAIL  ") + label);
const failed = checks.filter(([, ok]) => !ok).length;
console.log("\n" + (checks.length - failed) + " passed, " + failed + " failed");

ws.close();
chrome.kill();
process.exit(failed ? 1 : 0);
