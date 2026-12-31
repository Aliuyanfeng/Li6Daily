<script setup lang="ts" name="OriginalPublished">
import { computed } from "vue";
import { useData } from "vitepress";

// 这些字段由 scripts/anthropic/sync.mjs 从 Anthropic 官方文章页的
// article:published_time 与 Topics 区块抓取写入；其他分类文章不渲染
const { frontmatter } = useData();

// VitePress 会把 frontmatter 里形如 YYYY-MM-DD 的字符串解析成 Date 对象，
// 模板插值时默认会带出完整 ISO 时间，这里统一裁成日期部分
const published = computed(() => {
  const raw = frontmatter.value.published;
  if (!raw) return "";
  if (raw instanceof Date) return raw.toISOString().slice(0, 10);
  return String(raw).slice(0, 10);
});
</script>

<template>
  <p v-if="published" class="li6-original-published">
    原文发布：<time :datetime="published">{{ published }}</time>
  </p>
</template>

<style scoped>
.li6-original-published {
  margin: 0 0 1.5rem;
  font-size: 0.875rem;
  line-height: 1.5;
  color: var(--vp-c-text-2);
}
</style>
