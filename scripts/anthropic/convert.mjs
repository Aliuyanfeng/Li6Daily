/**
 * 把 Anthropic 文章页 HTML 转成 Markdown，并把正文图片下载到本地。
 */

import fs from "node:fs/promises";
import path from "node:path";
import TurndownService from "turndown";
import turndownPluginGfm from "turndown-plugin-gfm";

const { gfm } = turndownPluginGfm;

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

/** 从 start 处的 <div 开始，找到与之配对的 </div> 结束位置 */
function findElementEnd(html, start) {
  const tagRe = /<div\b[^>]*>|<\/div>/g;
  tagRe.lastIndex = start;
  let depth = 0;
  let match;
  while ((match = tagRe.exec(html))) {
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return match.index + match[0].length;
  }
  return -1;
}

/**
 * 取出正文 HTML。
 * Anthropic 文章页把正文放在 data-article-body 的 div 里；
 * 直接取 <article> 会把目录、发布信息、相关文章一起带出来。
 */
export function extractArticleHtml(html) {
  const marker = html.indexOf("data-article-body");
  if (marker !== -1) {
    const start = html.lastIndexOf("<div", marker);
    const end = findElementEnd(html, start);
    if (start !== -1 && end > start) return html.slice(start, end);
  }

  // 兜底：退化成整段 <article>
  const start = html.indexOf("<article");
  const end = html.lastIndexOf("</article>");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("页面里没有找到文章正文（data-article-body / <article>）");
  }
  return html.slice(start, end + "</article>".length);
}

function closestFigure(node) {
  let parent = node.parentNode;
  while (parent && parent.nodeName) {
    if (parent.nodeName === "FIGURE") return parent;
    parent = parent.parentNode;
  }
  return null;
}

function textOf(node) {
  return (node?.textContent || "").replace(/\s+/g, " ").trim();
}

function firstSrcsetUrl(srcset) {
  return (srcset || "").split(",")[0]?.trim().split(/\s+/)[0] || "";
}

export function toMarkdown(articleHtml) {
  const turndown = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "*",
    hr: "---",
  });

  turndown.use(gfm);

  // 这些标签对正文没有意义，或者会引入大量噪音
  turndown.remove(["script", "style", "noscript", "svg", "button", "form", "iframe", "video", "audio"]);

  turndown.addRule("absoluteLink", {
    filter: (node) => node.nodeName === "A" && !!node.getAttribute("href"),
    replacement: (content, node) => {
      const href = node.getAttribute("href");
      if (!href || href.startsWith("#") || href.startsWith("mailto:")) return content;
      const absolute = new URL(href, "https://www.anthropic.com").href;
      const label = content.trim() || absolute;
      return `[${label}](${absolute})`;
    },
  });

  turndown.addRule("imageWithCaption", {
    filter: "img",
    replacement: (_content, node) => {
      let src = node.getAttribute("src") || "";
      if (!src) src = firstSrcsetUrl(node.getAttribute("srcset"));
      if (!src) return "";

      const alt =
        node.getAttribute("alt") || textOf(closestFigure(node)?.querySelector?.("figcaption")) || "";
      return `\n\n![${alt.replace(/\s+/g, " ").trim()}](${src})\n\n`;
    },
  });

  turndown.addRule("figureCaption", {
    filter: "figcaption",
    replacement: (content) => {
      const text = content.trim();
      return text ? `\n\n*${text}*\n\n` : "";
    },
  });

  return turndown
    .turndown(articleHtml)
    .replace(/\u00a0/g, " ")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
}

const EXT_BY_TYPE = {
  "image/webp": "webp",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "image/avif": "avif",
};

function extFrom(url, contentType) {
  const type = (contentType || "").split(";")[0].trim().toLowerCase();
  if (EXT_BY_TYPE[type]) return EXT_BY_TYPE[type];
  const fromUrl = new URL(url).pathname.match(/\.([a-z0-9]{2,5})$/i);
  return (fromUrl?.[1] || "png").toLowerCase().replace("jpeg", "jpg");
}

async function download(url, saveDir, name) {
  const res = await fetch(url, {
    headers: { "user-agent": UA, accept: "image/*,*/*" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`下载图片失败 ${res.status}：${url}`);

  const ext = extFrom(url, res.headers.get("content-type"));
  const file = path.join(saveDir, `${name}.${ext}`);
  await fs.writeFile(file, Buffer.from(await res.arrayBuffer()));
  return path.basename(file);
}

/**
 * 下载正文图片并把 Markdown 里的外链替换成相对路径。
 * 单张图片失败只告警，保留原外链，不影响整篇文章。
 */
export async function localizeImages(md, { slug, imagesRoot, log = () => {} }) {
  const urls = [...new Set([...md.matchAll(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g)].map((m) => m[1]))];

  if (!urls.length) return md;

  const saveDir = path.join(imagesRoot, slug);
  await fs.mkdir(saveDir, { recursive: true });

  const mapping = new Map();
  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    const name = String(i + 1).padStart(2, "0");
    try {
      const file = await download(url, saveDir, name);
      mapping.set(url, `./images/${slug}/${file}`);
      log(`  图片已保存 ${file}`);
    } catch (error) {
      log(`  图片下载失败，保留外链：${error.message}`);
    }
  }

  return md.replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (whole, alt, url) => {
    const local = mapping.get(url);
    return local ? `![${alt}](${local})` : whole;
  });
}
