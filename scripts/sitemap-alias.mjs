// GitHub Pages keeps the built sitemap at /sitemap-index.xml (plus sitemap-0.xml).
// Everyone, and most tools, expect /sitemap.xml - so publish that name too as a
// copy of the index. Cheap, and it removes a whole class of "not found".
import { copyFile, access } from "node:fs/promises";
import path from "node:path";

const DIST = "dist";
const from = path.join(DIST, "sitemap-index.xml");
const to = path.join(DIST, "sitemap.xml");

try {
  await access(from);
} catch {
  console.error("sitemap-alias: " + from + " is missing, so the sitemap integration did not run");
  process.exit(1);
}

await copyFile(from, to);
console.log("sitemap-alias: dist/sitemap.xml written");
