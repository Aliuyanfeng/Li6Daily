export default [
  // { text: "Home", link: "/" },
  { text: "AI", link: "/AI/index.md", activeMatch: "/AI/" },
  { text: "论文精读", link: "/论文精读/index.md", activeMatch: "/论文精读/" },
  { text: "Anthropic", link: "/Anthropic/index.md", activeMatch: "/Anthropic/" },
  { text: "基础设施", link: "/基础设施/index.md", activeMatch: "/基础设施/" },
  { text: "编程语言", link: "/编程语言/index.md", activeMatch: "/编程语言/" },
  { text: "安全", link: "/安全/index.md", activeMatch: "/安全/" },
  { text: "文件格式", link: "/文件格式/index.md", activeMatch: "/文件格式/" },
  { text: "Travel", items: [{ text: "大兴安岭小环线", link: "/20261001.html", target: "_blank" }] },
  {
    text: "More",
    items: [
      {
        text: "本站",
        items: [
          { text: "分类", link: "/categories/" },
          { text: "标签", link: "/tags/" },
          { text: "归档", link: "/archives/" },
          { text: "清单", link: "/articleOverview/" },
        ],
      },
    ],
  },
];
