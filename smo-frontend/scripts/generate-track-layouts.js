// Collects the dispatcher track layout images (basic, CCTV, switch speeds, ETCS levels) from the SimRail wiki
// pages listed in src/assets/wiki-links.json into src/assets/track-layouts.json.
// Run with `yarn generate-track-layouts` after the wiki gets new stations or images.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ASSETS = join(__dirname, "..", "src", "assets");
const WIKI_ORIGIN = "https://wiki.simrail.eu";
const IMAGE_RE = /\.(jpe?g|png|webp)$/i;
const LAYOUT_IMAGE_RE = /layout|speeds|etcs/i;

/** Maps a wiki tab label to a stable key (the labels have typos, e.g. "CCTV posiion"). */
function tabKey(label) {
  const l = label.toLowerCase();
  if (l.includes("basic")) return "basic";
  if (l.includes("cctv")) return "cctv";
  if (l.includes("speed")) return "speeds";
  if (l.includes("etcs")) return "etcs";
  return label;
}

/** The images of an HTML fragment: the shown (preview) image and the linked full-size one. */
function imagesIn(html) {
  const result = [];
  for (const m of html.matchAll(/<img[^>]*\ssrc="([^"]+)"/g)) {
    const preview = m[1];
    const before = html.slice(0, m.index);
    const linkStart = before.lastIndexOf("<a ");
    let full = null;
    if (linkStart > before.lastIndexOf("</a>")) {
      full = /href="([^"]+)"/.exec(before.slice(linkStart))?.[1] ?? null;
    }
    if (!full || !IMAGE_RE.test(full)) full = preview.replace("_preview", "");
    result.push({ preview, full });
  }
  return result;
}

/** The track layout tabs of a wiki page: [{ tab, label, images: [{ preview, full }] }]. */
function parseTrackLayouts(html) {
  const tabs = [];
  for (const tabset of html.split("<tabset>").slice(1)) {
    const body = tabset.split("</tabset>")[0];
    if (!LAYOUT_IMAGE_RE.test(body)) continue;
    const tabsStart = body.indexOf('v-slot:tabs="">');
    const tabList = tabsStart < 0 ? "" : body.slice(tabsStart, body.indexOf("</template>", tabsStart));
    const labels = tabList
      .split("<li>")
      .slice(1)
      .map((item) =>
        item
          .split("</li>")[0]
          .split(/[<>]/)
          .filter((_, i) => i % 2 === 0)
          .join("")
          .trim(),
      );
    body
      .split('class="tabset-panel"')
      .slice(1)
      .forEach((panel, i) => {
        const images = imagesIn(panel).filter((img) => LAYOUT_IMAGE_RE.test(img.full + img.preview));
        if (images.length) tabs.push({ tab: tabKey(labels[i] ?? "basic"), images });
      });
  }
  return tabs;
}

const reachable = new Map();
async function isImage(path) {
  if (!reachable.has(path)) {
    reachable.set(
      path,
      fetch(WIKI_ORIGIN + path, { method: "HEAD" })
        .then((r) => r.ok && (r.headers.get("content-type") ?? "").startsWith("image/"))
        .catch(() => false),
    );
  }
  return reachable.get(path);
}

/** Drops the images the wiki doesn't serve (broken links on the wiki), falling back between preview and full. */
async function checkImages(images) {
  const checked = await Promise.all(
    images.map(async ({ preview, full }) => {
      const [previewOk, fullOk] = await Promise.all([isImage(preview), isImage(full)]);
      if (!previewOk && !fullOk) {
        console.warn(`  missing image: ${preview}`);
        return null;
      }
      const shown = previewOk ? preview : full;
      const linked = fullOk ? full : preview;
      return shown === linked ? { preview: shown } : { preview: shown, full: linked };
    }),
  );
  return checked.filter(Boolean);
}

const wikiLinks = JSON.parse(readFileSync(join(ASSETS, "wiki-links.json"), "utf8").replace(/^\uFEFF/, ""));
const urls = [...new Set(Object.values(wikiLinks))].sort((a, b) => a.localeCompare(b));
const output = {};

// one page at a time, so the wiki isn't flooded with requests
for (const url of urls) {
  const response = await fetch(url);
  if (!response.ok) {
    console.warn(`${url}: HTTP ${response.status}`);
    continue;
  }
  const parsed = parseTrackLayouts(await response.text());
  const checked = await Promise.all(parsed.map(({ images }) => checkImages(images)));
  const tabs = parsed.map(({ tab }, i) => ({ tab, images: checked[i] })).filter((t) => t.images.length);
  if (tabs.length) {
    output[url] = tabs;
    console.log(`${decodeURIComponent(url)}: ${tabs.map((t) => `${t.tab} ${t.images.length}`).join(", ")}`);
  } else {
    console.warn(`${url}: no track layout images`);
  }
}

writeFileSync(join(ASSETS, "track-layouts.json"), JSON.stringify(output, null, 2) + "\n");
console.log(`${Object.keys(output).length} of ${urls.length} wiki pages have track layouts`);
