#!/usr/bin/env node
/**
 * 为 permalink 生成静态跳转页。
 *
 * 背景
 * ----
 * 本站用 vitepress-theme-teek，它依赖 vitepress-plugin-permalink 的 **Proxy 方式**
 * 实现永久链接：构建产物仍按源文件路径输出（AI/xxx.html），permalink 只存在于
 * 客户端 JS 的 themeConfig.permalinks 里。
 *
 * 后果：访问 /pages/memloc1 时，GitHub Pages 找不到该文件，返回 404.html（SPA 壳），
 * 再由浏览器执行 JS 查出真实路径并 router.go 跳转。这条链路上有个 3 秒兜底
 * （NotFoundDelay.vue 的 setTimeout(unDisableNotFoundPage, 3000)）：弱网下正文
 * 3 秒内没渲染完，就会把 404 页面露出来。
 *
 * 本脚本的做法
 * ------------
 * 不动源文件、不动路由、不动侧边栏。只在构建产物里**补一个真实的静态文件**：
 *
 *     dist/pages/memloc1.html   →  200 + <meta refresh> 立即跳到真实文章
 *
 * 收益：
 *   - HTTP 状态码从 404 变成 200
 *   - 不依赖 JavaScript（meta refresh 由 HTML 解析器直接处理）
 *   - 没有 3 秒竞速，弱网不再露出 404
 *   - 目录结构、自动侧边栏、152 个相对链接全部不受影响
 *
 * 安全约束
 * --------
 *   1. 绝不覆盖已存在的真实页面（存在则跳过并计入 skipped）
 *   2. 目标文章文件必须真实存在（不存在则跳过并告警，例如 demo/ 被 srcExclude 排除）
 *   3. 不写入 dist 之外的任何路径
 */

import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { join, resolve, dirname, sep, posix } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_DIR = join(ROOT, "src");
const DIST_DIR = join(ROOT, ".vitepress", "dist");

// 与 .vitepress/config.mts 的 BASE_BY_PLATFORM 保持一致
const BASE_BY_PLATFORM = {
  github: "/Li6Daily/",
  gitlab: "/li6daliy/",
};
const base = BASE_BY_PLATFORM[process.env.DEPLOY_PLATFORM] || "/";

// 与 vitePlugins.autoFrontmatterOption.globOptions.ignore 保持一致
const IGNORE_DIRS = new Set(["node_modules", "dist", ".vitepress", "public", "demo", "assets", "images"]);

/** 递归收集 src 下所有 .md，返回相对 src 的 posix 路径（不含扩展名） */
function collectMarkdown(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (IGNORE_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectMarkdown(full, acc);
    } else if (name.endsWith(".md")) {
      const rel = full.slice(SRC_DIR.length + 1).replace(/\.md$/, "").split(sep).join(posix.sep);
      acc.push({ full, rel });
    }
  }
  return acc;
}

/** 读取 frontmatter 里的 permalink（只认文件开头那段 --- ... ---） */
function readPermalink(file) {
  const head = readFileSync(file, "utf8").slice(0, 4000);
  const m = head.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return "";
  const pm = m[1].match(/^permalink:\s*(\S+)\s*$/m);
  return pm ? pm[1].trim() : "";
}

/** 与插件 standardLink 一致的归一化：补前导 /，去尾部 / */
function standardLink(p) {
  let v = p;
  if (!v.startsWith("/")) v = "/" + v;
  if (v.endsWith("/")) v = v.replace(/\/$/, "");
  return v;
}

/**
 * 源 md 相对路径 → 构建产物 URL 路径（cleanUrls=true，故不带 .html）
 *   AI/index            → /AI/
 *   AI/01.核心概念       → /AI/01.核心概念
 */
function relToUrlPath(rel) {
  if (rel === "index") return "/";
  if (rel.endsWith("/index")) return "/" + rel.slice(0, -"/index".length) + "/";
  return "/" + rel;
}

/** URL 路径 → dist 里的真实文件 */
function urlPathToDistFile(urlPath) {
  const clean = urlPath.replace(/^\//, "");
  if (clean === "" || clean.endsWith("/")) return join(DIST_DIR, clean, "index.html");
  return join(DIST_DIR, clean + ".html");
}

const escapeHtml = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** 生成跳转页 HTML：meta refresh + JS 兜底 + 可点击链接 */
function buildRedirectHtml(targetPath, title) {
  const target = escapeHtml(targetPath);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title || "跳转中")}</title>
<link rel="canonical" href="${target}">
<meta name="robots" content="noindex,follow">
<meta http-equiv="refresh" content="0;url=${target}">
<script>location.replace(${JSON.stringify(targetPath)});</script>
<style>
  html,body{height:100%;margin:0;font:15px/1.7 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;
    display:flex;align-items:center;justify-content:center;background:#fff;color:#333}
  @media (prefers-color-scheme:dark){html,body{background:#1b1b1f;color:#ddd}a{color:#6cb6ff}}
  .box{text-align:center;padding:24px}
  a{color:#3451b2;text-decoration:none}
  a:hover{text-decoration:underline}
</style>
</head>
<body>
<div class="box">
  <p>正在跳转到文章…</p>
  <p><a href="${target}">如果没有自动跳转，点这里</a></p>
</div>
</body>
</html>
`;
}

function main() {
  if (!existsSync(DIST_DIR)) {
    console.error("[gen-permalinks] 找不到构建产物目录：" + DIST_DIR);
    console.error("[gen-permalinks] 请先运行 vitepress build。");
    process.exit(1);
  }

  const entries = collectMarkdown(SRC_DIR);
  const stats = { total: entries.length, withPermalink: 0, created: 0, skippedExists: 0, skippedNoTarget: 0, skippedSame: 0 };
  const created = [];
  const warnings = [];

  for (const { full, rel } of entries) {
    const permalink = readPermalink(full);
    if (!permalink) continue;
    stats.withPermalink++;

    const permalinkPath = standardLink(permalink); // 例：/pages/memloc1
    const realUrlPath = relToUrlPath(rel); // 例：/AI/13.Agent设计模式/记忆宫殿式长期记忆

    // 目标文章必须真实存在于产物中
    const realFile = urlPathToDistFile(realUrlPath);
    if (!existsSync(realFile)) {
      stats.skippedNoTarget++;
      warnings.push(`目标产物不存在，跳过：${permalinkPath} → ${realUrlPath}`);
      continue;
    }

    // permalink 与真实路径相同，无需生成
    if (permalinkPath === realUrlPath.replace(/\/$/, "")) {
      stats.skippedSame++;
      continue;
    }

    // 落地文件：/pages/memloc1 → dist/pages/memloc1.html
    const outFile = urlPathToDistFile(permalinkPath);

    // 绝不覆盖真实页面
    if (existsSync(outFile)) {
      stats.skippedExists++;
      warnings.push(`已存在同名页面，跳过（不覆盖）：${permalinkPath}`);
      continue;
    }

    // 取标题用于 <title>
    const head = readFileSync(full, "utf8").slice(0, 4000);
    const tm = head.match(/^title:\s*(.+)$/m);
    const title = tm ? tm[1].trim().replace(/^["']|["']$/g, "") : "";

    const targetWithBase = base + realUrlPath.replace(/^\//, "");
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, buildRedirectHtml(targetWithBase, title), "utf8");
    stats.created++;
    created.push(`${permalinkPath} → ${targetWithBase}`);
  }

  console.log("[gen-permalinks] 扫描 md：%d 篇，含 permalink：%d 篇", stats.total, stats.withPermalink);
  console.log(
    "[gen-permalinks] 生成跳转页 %d 个；跳过：已存在 %d、目标缺失 %d、路径相同 %d",
    stats.created,
    stats.skippedExists,
    stats.skippedNoTarget,
    stats.skippedSame,
  );
  console.log("[gen-permalinks] base = %s", base);
  if (created.length && created.length <= 8) {
    created.forEach((c) => console.log("  + " + c));
  } else if (created.length > 8) {
    created.slice(0, 3).forEach((c) => console.log("  + " + c));
    console.log("  + …（共 %d 个）", created.length);
  }
  if (warnings.length) {
    warnings.slice(0, 10).forEach((w) => console.warn("  ! " + w));
    if (warnings.length > 10) console.warn("  ! …共 %d 条告警", warnings.length);
  }

  // 一个都没生成，说明规则出了问题，应当让构建失败
  if (stats.created === 0 && stats.withPermalink > 0) {
    console.error("[gen-permalinks] 未生成任何跳转页，规则可能已失效，请检查。");
    process.exit(1);
  }
}

main();
