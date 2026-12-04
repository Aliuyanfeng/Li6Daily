export default [
  // { text: "Home", link: "/" },
  { text: "AI", link: "/AI/index.md", activeMatch: "/AI/" },
  { text: "Anthropic", link: "/Anthropic/index.md", activeMatch: "/Anthropic/" },
  { text: "Linux", link: "/Linux/基础知识.md", activeMatch: "/Linux/" },
  { text: "Golang", link: "/Golang/01.基础环境.md", activeMatch: "/Golang/" },
  { text: "Python", link: "/Python/psycopg2.md", activeMatch: "/Python/" },
  { text: "Protocol", link: "/Protocol/index.md", activeMatch: "/Protocol/" },
  { text: "OCR", link: "/OCR/认识OCR.md", activeMatch: "/OCR/" },
  { text: "PenTest", link: "/PenTest/01.了解PT.md", activeMatch: "/PenTest/" },
  { text: "Other", link: "/Other/Supervisor.md", activeMatch: "/Other/" },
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
