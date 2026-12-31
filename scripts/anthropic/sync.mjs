#!/usr/bin/env node
/**
 * 同步 Anthropic 工程博客（https://www.anthropic.com/engineering）：
 *   1. 抓取列表页，取出 category 为 Engineering 的文章
 *   2. 对比 src/Anthropic/ 下已有文章（按 frontmatter 的 sourceSlug）
 *   3. 对新文章：抓正文 → 转 Markdown → 下载图片 → 翻译 → 写入 src/Anthropic/
 *
 * 用法：
 *   node scripts/anthropic/sync.mjs                # 最多同步 3 篇新文章
 *   node scripts/anthropic/sync.mjs --dry-run      # 只列出将要同步的文章
 *   node scripts/anthropic/sync.mjs --slug xxx     # 只同步指定 slug
 *   node scripts/anthropic/sync.mjs --limit 10     # 调整本次上限
 *   node scripts/anthropic/sync.mjs --all          # 不限数量（首次回填可用）
 *   node scripts/anthropic/sync.mjs --force        # 已存在也重新翻译
 *
 * 跳过名单：scripts/anthropic/skip-slugs.json
 *   收录「列表页里还有、但已经同步不了」的文章（例如原文迁走、正文结构变化）。
 *   这些 slug 会被自动排除在待同步队列之外，避免每次同步都撞在同一个失败项上。
 *   --slug 显式指定时仍会尝试（只告警），便于排查。
 *
 * 翻译相关环境变量见 scripts/anthropic/translate.mjs。
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractArticleHtml,
  extractPageTitle,
  hasJunkMarkers,
  isJunkText,
  toMarkdown,
  localizeImages,
} from "./convert.mjs";
import { resolveLlmConfig, translateMarkdown, translateTitle, closeAcpClient } from "./translate.mjs";

const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const CATEGORY_DIR = path.join(ROOT, "src", "Anthropic");
const IMAGES_DIR = path.join(CATEGORY_DIR, "images");
const SKIP_LIST_FILE = path.join(ROOT, "scripts", "anthropic", "skip-slugs.json");
const INDEX_URL = "https://www.anthropic.com/engineering";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function log(message = "") {
  console.log(message);
}

function parseArgs(argv) {
  const args = { limit: 3, dryRun: false, force: false, slug: "", all: false, model: "" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--force") args.force = true;
    else if (arg === "--all") args.all = true;
    else if (arg === "--slug") args.slug = argv[++i] || "";
    else if (arg === "--model") args.model = argv[++i] || "";
    else if (arg === "--limit") args.limit = Number(argv[++i]) || args.limit;
    else if (arg === "--help" || arg === "-h") args.help = true;
  }
  return args;
}

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { "user-agent": UA, accept: "text/html" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`请求失败 ${res.status}：${url}`);
  return res.text();
}

/**
 * 在 slug 块附近找该卡片的 title。
 * title 字段与 slug 块的相对位置不固定，这里按「距离最近」挑一个，
 * 并拒绝混入 RSC payload 的超长/含特征串结果。
 */
function findNearbyTitle(html, blockStart, blockLength) {
  const windowStart = Math.max(0, blockStart - 4000);
  const windowEnd = Math.min(html.length, blockStart + blockLength + 2000);
  const window = html.slice(windowStart, windowEnd);
  const anchor = blockStart - windowStart;

  const candidates = [];
  const re = /\\"title\\":\\"([^"\\]{0,300})\\"/g;
  let match;
  while ((match = re.exec(window))) {
    candidates.push({ title: match[1].trim(), distance: Math.abs(match.index - anchor) });
  }
  if (!candidates.length) return "";

  candidates.sort((a, b) => a.distance - b.distance);
  const best = candidates[0].title;
  return isJunkText(best) ? "" : best;
}

/**
 * 列表页的卡片数据内嵌在 RSC payload 里（JSON 被转义过）。
 * slug → articleType → publishedOn → category 这几个字段在 payload 中是连续的，
 * 但 title 的位置并不固定：早先按「title 紧跟 slug」写死的非贪婪正则会跨字段
 * 一路吞到下一个 slug，把整段导航数据当成标题（effective-harnesses 的卡片就是这样）。
 * 因此这里只依赖稳定的 slug 块，title 单独在邻域窗口里查找。
 */
export function parseEngineeringPosts(html) {
  const blockRe =
    /\\"slug\\":\{\\"current\\":\\"([^\\]+)\\"\},\\"articleType\\":\\"([^\\]+)\\",\\"publishedOn\\":\\"([^\\]+)\\",\\"category\\":\\"([^\\]+)\\"/g;

  const posts = new Map();
  let match;
  while ((match = blockRe.exec(html))) {
    const [block, slug, type, publishedOn, category] = match;
    if (category !== "Engineering") continue;
    if (posts.has(slug)) continue;

    posts.set(slug, {
      slug,
      type,
      title: findNearbyTitle(html, match.index, block.length),
      date: publishedOn,
    });
  }

  return [...posts.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/**
 * 读跳过名单（scripts/anthropic/skip-slugs.json）。
 * 文件不存在或格式不对时只告警并返回空数组，绝不因此中断同步。
 */
async function readSkipList() {
  let raw;
  try {
    raw = await fs.readFile(SKIP_LIST_FILE, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") log(`[warn] 跳过名单读取失败，本次不使用：${error.message}`);
    return [];
  }

  try {
    // 用记事本等编辑器保存时可能带上 BOM，JSON.parse 会因此失败
    const doc = JSON.parse(raw.replace(/^\uFEFF/, ""));
    if (!Array.isArray(doc?.slugs)) {
      log("[warn] 跳过名单缺少 slugs 数组，本次不使用。");
      return [];
    }
    return doc.slugs
      .map((item) => (typeof item === "string" ? { slug: item, reason: "" } : item))
      .filter((item) => item?.slug);
  } catch (error) {
    log(`[warn] 跳过名单不是合法 JSON，本次不使用：${error.message}`);
    return [];
  }
}

/** 读已有文章，收集 sourceSlug → 文件路径 */
async function readExisting() {
  const files = await fs.readdir(CATEGORY_DIR).catch(() => []);
  const map = new Map();

  for (const name of files) {
    if (!name.endsWith(".md") || name === "index.md") continue;
    const file = path.join(CATEGORY_DIR, name);
    const head = (await fs.readFile(file, "utf8")).slice(0, 2000);
    const slug =
      head.match(/^sourceSlug:\s*["']?([^"'\r\n]+)["']?\s*$/m)?.[1]?.trim() ||
      head.match(/^source:\s*["']?https?:\/\/[^\s"']*\/research\/([^"'\s/]+)/m)?.[1]?.trim() ||
      "";
    if (slug) map.set(slug, { file, name });
  }

  return map;
}

function yamlString(value) {
  return JSON.stringify(String(value).replace(/\s+/g, " ").trim());
}

/**
 * 从文章页 HTML 提取原文发布日期：
 *   1. <meta property="article:published_time" content="YYYY-MM-DD...">
 *   2. JSON-LD 里的 "datePublished"
 * 取不到返回空串，由调用方退回列表页的 publishedOn。
 */
function extractPublished(html) {
  const meta =
    html.match(/<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']article:published_time["']/);
  if (meta) return meta[1].trim().slice(0, 10);
  const jsonLd = html.match(/"datePublished"\s*:\s*"([^"]+)"/);
  return jsonLd ? jsonLd[1].trim().slice(0, 10) : "";
}

/**
 * 抓取文章页 Topics 区块里的全部主题，返回英文标签数组（保持原顺序、去重）。
 * 页面上 Topics 是 <dt>Topics</dt> 后跟 <dd> 里的 <a href="/search?topic=...">标签</a>，
 * 有的标签折叠在 <li class="ZRjNxq_HiddenTopic"> 中，这里一并取出。
 */
function extractTopics(html) {
  const dtIdx = html.search(/>Topics<\/dt>/);
  if (dtIdx < 0) return [];
  const ddStart = html.indexOf("<dd", dtIdx);
  if (ddStart < 0) return [];
  const ddEnd = html.indexOf("</dd>", ddStart);
  const block = html.slice(ddStart, ddEnd > 0 ? ddEnd : ddStart + 4000);
  const re = /<a[^>]*href="\/search\?topic=([^"&]+)"[^>]*>([^<]+)<\/a>/g;
  const topics = [];
  let m;
  while ((m = re.exec(block))) {
    const label = m[2]
      .trim()
      .replace(/&amp;/g, "&")
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">");
    if (label && !topics.includes(label)) topics.push(label);
  }
  return topics;
}

function buildDocument({ titleZh, titleEn, date, published, topics, slug, body }) {
  const source = `${INDEX_URL}/${slug}`;
  // tags：Anthropic + 原文 + 官方 Topics 英文标签（原文页面上 Topics 区列出的主题）
  const tagLines = ["Anthropic", "原文", ...topics].map((tag) => `  - ${tag}`).join("\n");
  return `---
title: ${yamlString(titleZh)}
date: ${date}
published: ${published || date}
categories:
  - Anthropic
source: ${source}
sourceTitle: ${yamlString(titleEn)}
sourceSlug: ${slug}
tags:
${tagLines}
---

> 本文译自 Anthropic 工程博客《${titleEn}》：${source}
> 原文版权归 Anthropic 所有，译文仅供学习交流，如有出入以原文为准。

${body}
`;
}

async function syncOne(post, { config, dryRun }) {
  log(`\n→ ${post.date}  ${post.slug}`);
  log(`  ${INDEX_URL}/${post.slug}`);

  if (dryRun) return { status: "planned" };

  const html = await fetchText(`${INDEX_URL}/${post.slug}`);
  await sleep(1000);

  const articleHtml = extractArticleHtml(html);
  let markdown = toMarkdown(articleHtml);
  markdown = await localizeImages(markdown, { slug: post.slug, imagesRoot: IMAGES_DIR, log });

  // 列表页的 title 可能因 RSC 字段顺序变化而解析失败，以文章页的 og:title 为准
  const pageTitle = extractPageTitle(html);
  const titleEn = pageTitle || post.title;
  if (isJunkText(titleEn)) {
    throw new Error(`文章标题异常（${titleEn.slice(0, 80)}…），疑似抓取到导航/RSC 数据`);
  }
  if (!markdown.trim() || hasJunkMarkers(markdown)) {
    throw new Error("正文疑似抓取到导航/RSC 数据，已中止写入");
  }

  const titleZh = await translateTitle(titleEn, config);
  log(`  标题：${titleZh}`);

  // 原始发布日期优先取文章页 meta / JSON-LD，取不到再退回列表页的 publishedOn
  const published = extractPublished(html) || post.date;
  const topics = extractTopics(html);
  log(`  原文发布：${published}  主题：${topics.join(", ") || "（无）"}`);

  const body = await translateMarkdown(markdown, { config, title: titleEn, log });

  const fileName = `${await nextIndex()}.${post.slug}.md`;
  const filePath = path.join(CATEGORY_DIR, fileName);
  await fs.writeFile(
    filePath,
    buildDocument({ titleZh, titleEn, date: post.date, published, topics, slug: post.slug, body }),
    "utf8",
  );

  log(`  已写入 ${path.relative(ROOT, filePath).replace(/\\/g, "/")}`);
  return { status: "written", file: fileName };
}

/**
 * 目录页/侧边栏插件把文件名前缀当序号用，同一年份的日期前缀（2025-01-06）会被解析成
 * 同一个序号 2025，从而互相覆盖、只剩一篇。这里统一改用递增序号。
 */
async function nextIndex() {
  const files = await fs.readdir(CATEGORY_DIR).catch(() => []);
  let max = 0;
  for (const name of files) {
    const matched = name.match(/^(\d{2,})\./);
    if (matched) max = Math.max(max, Number(matched[1]));
  }
  return String(max + 1).padStart(2, "0");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    log(
      "node scripts/anthropic/sync.mjs [--dry-run] [--slug <slug>] [--limit N] [--all] [--force] [--model <id>]",
    );
    return;
  }

  const config = args.dryRun ? null : resolveLlmConfig(process.env, { model: args.model });
  if (!config && !args.dryRun) {
    throw new Error(
      "缺少翻译接口配置：请设置 LLM_API_KEY（可选 LLM_BASE_URL / LLM_MODEL），或 DEEPSEEK_API_KEY / OPENAI_API_KEY。",
    );
  }
  if (config) log(`翻译模型：${config.model}（来自 ${config.source}）`);

  log(`抓取列表：${INDEX_URL}`);
  const posts = parseEngineeringPosts(await fetchText(INDEX_URL));
  if (!posts.length) throw new Error("没有从列表页解析到任何 Engineering 文章，页面结构可能已变化。");
  log(`列表中共 ${posts.length} 篇工程博客`);

  const existing = await readExisting();
  log(`本地已有 ${existing.size} 篇`);

  const skipList = await readSkipList();
  const skipMap = new Map(skipList.map((item) => [item.slug, item]));

  let pending = posts.filter((post) => args.force || !existing.has(post.slug));

  if (args.slug) {
    pending = posts.filter((post) => post.slug === args.slug);
    if (!pending.length) throw new Error(`列表中没有 slug 为 ${args.slug} 的文章`);
    if (skipMap.has(args.slug)) {
      const reason = skipMap.get(args.slug).reason;
      log(`[warn] ${args.slug} 在跳过名单里${reason ? `（${reason}）` : ""}，但本次是显式指定，仍然尝试。`);
    }
  } else {
    // 自动挑选时，把已知同步不了的 slug 排除掉，否则它会一直占着队列头部
    const skipped = pending.filter((post) => skipMap.has(post.slug));
    pending = pending.filter((post) => !skipMap.has(post.slug));

    if (skipped.length) {
      log(`\n跳过名单忽略 ${skipped.length} 篇：`);
      skipped.forEach((post) => {
        const reason = skipMap.get(post.slug).reason;
        log(`  - ${post.slug}${reason ? `（${reason}）` : ""}`);
      });
    }
  }

  if (!pending.length) {
    log("没有新文章，本次无需同步。");
    return;
  }

  const limit = args.all ? pending.length : Math.max(1, args.limit);
  const batch = pending.slice(0, limit);

  log(`\n待同步 ${pending.length} 篇，本次处理 ${batch.length} 篇：`);
  batch.forEach((post) => log(`  - ${post.date}  ${post.slug}  ${post.title}`));

  const results = [];
  for (const post of batch) {
    try {
      results.push(await syncOne(post, { config, dryRun: args.dryRun }));
    } catch (error) {
      log(`  失败：${error.message}`);
      results.push({ status: "failed", slug: post.slug });
    }
  }

  const written = results.filter((r) => r.status === "written").length;
  const failed = results.filter((r) => r.status === "failed").length;
  const planned = results.filter((r) => r.status === "planned").length;

  log(
    `\n完成：写入 ${written} 篇，计划 ${planned} 篇，失败 ${failed} 篇${
      pending.length > batch.length ? `，剩余 ${pending.length - batch.length} 篇留待下次` : ""
    }`,
  );

  if (failed) process.exitCode = 1;
}

// 只在直接执行时运行：被 import（例如测试 parseEngineeringPosts）时不应触发同步
const isDirectRun = !!process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main()
    .catch((error) => {
      console.error(`\n同步失败：${error.message}`);
      process.exitCode = 1;
    })
    .finally(() => closeAcpClient());
}
