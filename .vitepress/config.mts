import { defineConfig } from "vitepress";
import nav from "./guide/nav";
import sidebar from "./guide/sidebar";
import timeline from "vitepress-markdown-timeline";
import { withMermaid } from "vitepress-plugin-mermaid";
import process from "node:process";
import { teekConfig } from "./teekConfig";

// 部署平台决定站点 base：GitHub Pages 与 GitLab Pages 都托管在「用户/组织」根域下的
// 项目子路径里，必须各自声明；未设置 DEPLOY_PLATFORM 时（本地 dev、Cloudflare Pages）
// 直接使用根路径。
const DEPLOY_PLATFORM = process.env.DEPLOY_PLATFORM;
const BASE_BY_PLATFORM: Record<string, string> = {
  github: "/Li6Daily/",
  gitlab: "/li6daliy/",
};
const base = (DEPLOY_PLATFORM && BASE_BY_PLATFORM[DEPLOY_PLATFORM]) || "/";

export default withMermaid(
  defineConfig({
  extends: teekConfig,
  appearance: true,
  title: "Li6Daily",
  description: "个人技术博客，记录学习和工作中的点滴。",
  head: [
    // 站内资源必须带上 base，否则子路径部署（GitHub/GitLab Pages）下会 404。
    // 为了国内访问速度，这里不引入任何境外字体/CDN：
    //   1. 主题实际使用 Inter，Roboto 从未被 CSS 引用，而 Google Fonts 在国内基本不可达，
    //      留着只会让首屏卡到请求超时；
    //   2. anime.js 与点击烟花脚本已无任何代码引用，且烟花脚本的源站已 404。
    // 多尺寸 ICO 兜底（16–256），PNG 给现代浏览器与 apple-touch-icon
    ["link", { rel: "icon", href: `${base}favicon.ico`, sizes: "any" }],
    ["link", { rel: "icon", type: "image/png", href: `${base}favicon.png`, sizes: "256x256" }],
    ["link", { rel: "apple-touch-icon", href: `${base}favicon.png` }],
  ],
  base,
  srcDir: "./src",
  // 代码示例目录不是站点页面，排除后不会生成 README.html 之类的产物
  srcExclude: ["**/demo/**"],
  outDir: ".vitepress/dist",
  cleanUrls: true,
  lastUpdated: true,
  themeConfig: {
    siteTitle: "Li6Daily",
    search: {
      provider: "local",
      options: {
        translations: {
          button: { buttonText: "查找", buttonAriaLabel: "查找" },
          modal: {
            noResultsText: "无法找到相关结果",
            resetButtonTitle: "清除查找条件",
            footer: {
              selectText: "选择",
              navigateText: "切换",
              closeText: "关闭",
            },
          },
        },
      },
    },
    nav: nav,
    sidebar: sidebar,
    lastUpdatedText: "最后更新",
    outline: {
      level: [2, 3],
      label: "本页目录",
    },
  },

  markdown: {
    lineNumbers: true,
    image: {
      // 默认禁用图片懒加载
      lazyLoading: true,
    },
    // 更改容器默认值标题
    container: {
      tipLabel: "提示",
      warningLabel: "警告",
      dangerLabel: "危险",
      infoLabel: "信息",
      detailsLabel: "详细信息",
    },
    config: (md) => {
      md.use(timeline);
    },
  },
  // mermaid 渲染：浅色主题用 neutral（浅灰底、柔和线条），深色模式下插件会自动切换为 dark
  mermaid: {
    theme: "neutral",
    fontFamily: "'PingFang SC', 'Microsoft YaHei', 'Helvetica Neue', Arial, sans-serif",
    flowchart: {
      curve: "basis",
      padding: 14,
      nodeSpacing: 48,
      rankSpacing: 58,
      htmlLabels: false,
      wrappingWidth: 400,
    },
    sequence: { mirrorActors: false, messageAlign: "center" },
  },
  }),
);
