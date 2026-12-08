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

/** 页面导航 / RSC payload 的特征串，用来判断抓到的到底是不是正文 */
const JUNK_MARKERS = [
  "self.__next_f.push",
  "_next/static/chunks",
  "opensInNewTab",
  "AccordionRoot",
  "AccordionItem",
  "ConsentContainer",
];

/** 粗略判断一段 HTML 像不像文章正文 */
function looksLikeArticleBody(html) {
  if (!html) return false;
  // 垃圾标记比结构更能说明问题：命中的种类越多，越可能是导航/脚本块
  if (JUNK_MARKERS.filter((m) => html.includes(m)).length >= 2) return false;

  const paragraphs = (html.match(/<p\b/gi) || []).length;
  const headings = (html.match(/<h[1-6]\b/gi) || []).length;
  return paragraphs >= 2 || (paragraphs >= 1 && headings >= 1);
}

/** 收集页面里所有 <article> 片段（文章页不会嵌套 article） */
function collectArticleBlocks(html) {
  const blocks = [];
  const openRe = /<article\b[^>]*>/gi;
  let match;
  while ((match = openRe.exec(html))) {
    const end = html.indexOf("</article>", match.index);
    if (end === -1) break;
    blocks.push(html.slice(match.index, end + "</article>".length));
  }
  return blocks;
}

/**
 * 取出正文 HTML。
 * Anthropic 文章页把正文放在 data-article-body 的 div 里；
 * 直接取 <article> 会把目录、发布信息、相关文章一起带出来。
 *
 * 部分文章（如 effective-harnesses-for-long-running-agents）的 DOM 与其它页不同，
 * 上述两个选择器都可能命中整页导航或 RSC payload。因此这里对候选内容做一次
 * 「像不像正文」的校验，并从多个 <article> 里挑段落最多的一个；全都不可用就报错，
 * 让上层按失败处理，而不是写出 150 KB 的垃圾文件。
 */
export function extractArticleHtml(html) {
  const marker = html.indexOf("data-article-body");
  if (marker !== -1) {
    const start = html.lastIndexOf("<div", marker);
    const end = findElementEnd(html, start);
    if (start !== -1 && end > start) {
      const candidate = html.slice(start, end);
      if (looksLikeArticleBody(candidate)) return candidate;
    }
  }

  const blocks = collectArticleBlocks(html);
  const best = blocks
    .map((block) => ({
      block,
      paragraphs: (block.match(/<p\b/gi) || []).length,
      headings: (block.match(/<h[1-6]\b/gi) || []).length,
      junk: JUNK_MARKERS.filter((m) => block.includes(m)).length,
    }))
    .filter((item) => item.junk < 2 && (item.paragraphs >= 2 || (item.paragraphs >= 1 && item.headings >= 1)))
    .sort((a, b) => b.paragraphs - a.paragraphs)[0];

  if (best) return best.block;

  throw new Error(
    "页面里没有找到可用的文章正文（data-article-body 与 <article> 均未命中，" +
      `或命中内容疑似页面导航/RSC payload；共发现 ${blocks.length} 个 <article> 片段）`,
  );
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
 * 把 Next.js 的图片代理路径还原成真实外链。
 *   /_next/image?url=https%3A%2F%2F...&w=2560&q=75  →  https://...
 * 这类路径是站内相对地址，直接留在 Markdown 里会被 Rollup 当成模块导入而构建失败。
 */
export function resolveNextImageUrl(src) {
  if (!src || !src.startsWith("/_next/image")) return src;
  try {
    const query = src.slice(src.indexOf("?") + 1);
    const raw = new URLSearchParams(query).get("url");
    if (!raw) return src;
    const decoded = decodeURIComponent(raw);
    return /^https?:\/\//i.test(decoded) ? decoded : src;
  } catch {
    return src;
  }
}

const ENTITY_MAP = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeHtmlEntities(text) {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (whole, name) => ENTITY_MAP[name.toLowerCase()] ?? whole);
}

/**
 * 从文章页 HTML 取真实标题，作为列表页解析结果的权威来源。
 * 列表页的 RSC payload 字段顺序并不固定，按位置抽取 title 会跨字段误吞整段导航数据。
 * 优先级：og:title → twitter:title → <title>（去掉 “\ Anthropic” 后缀）→ <h1>。
 */
export function extractPageTitle(html) {
  const patterns = [
    /<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:title["']/i,
    /<meta[^>]+name=["']twitter:title["'][^>]*content=["']([^"']+)["']/i,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m) {
      const title = decodeHtmlEntities(m[1]).trim();
      if (title) return title;
    }
  }

  const docTitle = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (docTitle) {
    const title = decodeHtmlEntities(docTitle[1])
      .replace(/\s*\\\s*Anthropic\s*$/i, "")
      .trim();
    if (title && !isJunkText(title)) return title;
  }

  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1) {
    const title = decodeHtmlEntities(h1[1].replace(/<[^>]+>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
    if (title && !isJunkText(title)) return title;
  }

  return "";
}

/** 文本里是否混入了 RSC payload / 导航数据的特征串 */
export function hasJunkMarkers(text) {
  return JUNK_MARKERS.some((marker) => String(text ?? "").includes(marker));
}

/** 判断一段短文本（标题之类）是否异常 */
export function isJunkText(text, { maxLength = 300 } = {}) {
  if (!text) return true;
  if (text.length > maxLength) return true;
  return hasJunkMarkers(text);
}

/** 从 Markdown 里取出所有图片地址（外链 + Next.js 代理路径） */
function collectImageSources(md) {
  const found = new Set();
  for (const m of md.matchAll(/!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const src = m[1];
    if (/^https?:\/\//i.test(src) || src.startsWith("/_next/image")) found.add(src);
  }
  return [...found];
}

/**
 * 下载正文图片并把 Markdown 里的外链替换成相对路径。
 * 单张图片失败只告警，保留原外链，不影响整篇文章。
 */
export async function localizeImages(md, { slug, imagesRoot, log = () => {} }) {
  // 先把 Next.js 代理路径还原成真实外链，后续统一按外链处理
  let out = md.replace(/!\[([^\]]*)\]\((\/_next\/image[^)\s]*)\)/g, (whole, alt, src) => {
    const real = resolveNextImageUrl(src);
    if (real === src) return whole;
    log(`  图片代理路径已还原：${real}`);
    return `![${alt}](${real})`;
  });

  const urls = collectImageSources(out).filter((u) => /^https?:\/\//i.test(u));
  if (!urls.length) return out;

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

  out = out.replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (whole, alt, url) => {
    const local = mapping.get(url);
    return local ? `![${alt}](${local})` : whole;
  });

  return out;
}
