/**
 * 调用 OpenAI 兼容接口，把 Anthropic 工程博客的英文 Markdown 翻译成中文。
 *
 * 配置来源（按优先级）：
 *   1. LLM_API_KEY + LLM_BASE_URL + LLM_MODEL
 *   2. DSH 当前配置：
 *      - 新版：profiles/<profile>/cordis.patch.yml 里 agent-default-model 指定的 provider
 *        （llm-pi-ai.config.providers），密钥取自 <DSH_HOME>/.credentials.yaml 的 refs
 *      - 旧版：<DSH_HOME>/settings.yaml 里 api: openai-completions 的 provider
 *   3. DEEPSEEK_API_KEY   —— https://api.deepseek.com/v1
 *   4. OPENAI_API_KEY + OPENAI_BASE_URL
 *
 * 环境变量解析：以上变量都会先查进程环境，再查 <DSH_HOME>/.credentials.yaml 与
 * <DSH_HOME>/.env，因此不设置任何环境变量也能直接用 DSH 当前的 provider 翻译。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse as parseYaml } from "yaml";

const SYSTEM_PROMPT = `你是 Anthropic 官方工程博客（engineering blog）的资深技术译者，长期翻译 AI Agent、LLM 应用工程方向的文章。

翻译要求：
1. 输出简体中文，语序自然，符合中文技术写作习惯。
2. 严格保留原文的 Markdown 结构：标题层级、列表、引用、表格、图片、链接、空行位置一律保持原样。
3. 代码、命令行、变量名、函数名、API/SDK 名称、模型名称、文件路径、URL 不翻译；行内代码整段保持原样。
4. 专有名词首次出现时可保留英文原文，例如“智能体（agent）”；同一术语全文译法保持一致。
5. 不增删内容，不添加译注、推荐语、总结，也不要说明自己正在翻译。
6. 只输出译文本身，不要用代码块把整段译文包起来。`;

const REQUEST_TIMEOUT_MS = 180_000;
const MAX_CHUNK_CHARS = 2600;

/** DSH 主目录：优先 DSH_HOME，否则 ~/.dsh */
export function dshHome(env = process.env) {
  return env.DSH_HOME || path.join(os.homedir(), ".dsh");
}

/**
 * 解析 KEY=VALUE 形式的 .env（支持 export 前缀、单双引号、# 注释）。
 * 文件不存在或读不动时返回空对象，不抛错。
 */
export function readEnvFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return {};
  }

  const result = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;

    let value = m[2].trim();
    const quoted =
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")));
    if (quoted) {
      value = value.slice(1, -1);
    } else {
      // 未加引号时，行内 " #" 之后视为注释
      const hash = value.indexOf(" #");
      if (hash !== -1) value = value.slice(0, hash).trim();
    }
    result[m[1]] = value;
  }

  return result;
}

/** 读 DSH 的凭据文件（~/.dsh/.credentials.yaml）里的 refs 映射，失败返回空对象 */
export function readCredentialsFile(file) {
  let doc;
  try {
    doc = parseYaml(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
  const refs = doc?.refs;
  if (!refs || typeof refs !== "object" || Array.isArray(refs)) return {};

  const result = {};
  for (const [key, value] of Object.entries(refs)) {
    if (typeof value === "string" && value) result[key] = value;
  }
  return result;
}

/**
 * 合并 DSH 的环境变量来源：
 *   进程环境 > ~/.dsh/.credentials.yaml 的 refs > ~/.dsh/.env
 * 进程环境优先，保证显式设置的变量永远覆盖文件里的值。
 */
export function resolveEnv(env = process.env) {
  const home = dshHome(env);
  return {
    ...readEnvFile(path.join(home, ".env")),
    ...readCredentialsFile(path.join(home, ".credentials.yaml")),
    ...env,
  };
}

/** 找到 DSH 当前 profile 的 cordis.patch.yml */
function findCordisPatch(home, env) {
  const candidates = [];
  if (env.DSH_PROFILE_DIR) candidates.push(path.join(env.DSH_PROFILE_DIR, "cordis.patch.yml"));
  if (env.DSH_PROFILE) {
    candidates.push(path.join(home, "profiles", env.DSH_PROFILE, "cordis.patch.yml"));
  }
  candidates.push(path.join(home, "profiles", "desktop", "cordis.patch.yml"));
  for (const file of candidates) {
    if (fs.existsSync(file)) return file;
  }

  try {
    for (const name of fs.readdirSync(path.join(home, "profiles"))) {
      const file = path.join(home, "profiles", name, "cordis.patch.yml");
      if (fs.existsSync(file)) return file;
    }
  } catch {
    // 没有 profiles 目录
  }
  return "";
}

/**
 * 从新版 DSH profile 配置读取 provider。
 * 优先使用 agent-default-model 指定的 provider 与模型，其次回退到第一个可用的
 * OpenAI 兼容 provider（openai-completions / openai-responses）。
 */
function readProfileProvider(effective) {
  const home = dshHome(effective);
  const file = findCordisPatch(home, effective);
  if (!file) return null;

  let doc;
  try {
    doc = parseYaml(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (!Array.isArray(doc)) return null;

  const pi = doc.find((entry) => entry?.id === "llm-pi-ai");
  const providers = pi?.config?.providers;
  if (!providers || typeof providers !== "object") return null;

  const defEntry = doc.find((entry) => entry?.id === "agent-default-model");
  const preferredName = typeof defEntry?.config?.provider === "string" ? defEntry.config.provider : "";
  const preferredModel = typeof defEntry?.config?.model === "string" ? defEntry.config.model : "";

  const order = Object.keys(providers);
  if (preferredName && providers[preferredName]) {
    order.sort((a, b) => (a === preferredName ? -1 : b === preferredName ? 1 : 0));
  }

  for (const name of order) {
    const provider = providers[name];
    if (!provider?.baseURL) continue;
    if (provider.api !== "openai-completions" && provider.api !== "openai-responses") continue;
    const apiKey = provider.apiKeyEnv ? effective[provider.apiKeyEnv] : "";
    if (!apiKey) continue;
    return {
      name,
      baseUrl: String(provider.baseURL).replace(/\/+$/, ""),
      apiKey,
      models: Array.isArray(provider.models) ? provider.models.map((m) => m?.id).filter(Boolean) : [],
      defaultModel: name === preferredName ? preferredModel : "",
    };
  }

  return null;
}

/** 读取 DSH 配置里可用的 OpenAI 兼容 provider */
export function readDshProvider(env = process.env) {
  // 密钥可能只写在 ~/.dsh/.credentials.yaml 或 .env 里，不一定会进到当前进程环境
  const effective = resolveEnv(env);
  const legacyFile = path.join(dshHome(effective), "settings.yaml");

  if (fs.existsSync(legacyFile)) {
    let doc;
    try {
      doc = parseYaml(fs.readFileSync(legacyFile, "utf8"));
    } catch {
      doc = null;
    }

    const providers = doc?.["llm-pi-ai"]?.providers;
    if (providers && typeof providers === "object") {
      for (const [name, provider] of Object.entries(providers)) {
        if (provider?.api !== "openai-completions" || !provider.baseURL) continue;
        const apiKey = provider.apiKeyEnv ? effective[provider.apiKeyEnv] : "";
        if (!apiKey) continue;
        return {
          name,
          baseUrl: String(provider.baseURL).replace(/\/+$/, ""),
          apiKey,
          models: Array.isArray(provider.models) ? provider.models.map((m) => m?.id).filter(Boolean) : [],
          defaultModel: "",
        };
      }
    }
  }

  return readProfileProvider(effective);
}

export function resolveLlmConfig(env = process.env, { model: modelArg = "" } = {}) {
  // 允许只把密钥写在 ~/.dsh/.env，进程环境里什么都没有
  const effective = resolveEnv(env);
  const model = (modelArg || effective.LLM_MODEL || effective.DSH_MODEL || "").trim();

  if (effective.LLM_API_KEY) {
    return {
      apiKey: effective.LLM_API_KEY,
      baseUrl: (effective.LLM_BASE_URL || "https://api.deepseek.com/v1").replace(/\/+$/, ""),
      model: model || "deepseek-chat",
      source: "LLM_*",
    };
  }

  const dsh = readDshProvider(env);
  if (dsh) {
    // 优先用 DSH 当前 profile 里 agent-default-model 指定的模型，
    // 没有配置时退回 provider 模型列表的第一个；--model / LLM_MODEL 仍可覆盖。
    const chosen = model || dsh.defaultModel || dsh.models[0];
    if (!chosen) {
      throw new Error(`DSH provider ${dsh.name} 没有声明任何模型，请用 --model <id> 指定。`);
    }
    const source = model
      ? `DSH/${dsh.name}`
      : dsh.defaultModel
        ? `DSH/${dsh.name} 当前模型`
        : `DSH/${dsh.name} 默认模型`;
    return {
      apiKey: dsh.apiKey,
      baseUrl: dsh.baseUrl,
      model: chosen,
      source,
    };
  }

  if (effective.DEEPSEEK_API_KEY) {
    return {
      apiKey: effective.DEEPSEEK_API_KEY,
      baseUrl: "https://api.deepseek.com/v1",
      model: model || "deepseek-chat",
      source: "DEEPSEEK_API_KEY",
    };
  }
  if (effective.OPENAI_API_KEY) {
    return {
      apiKey: effective.OPENAI_API_KEY,
      baseUrl: (effective.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, ""),
      model: model || "gpt-4o-mini",
      source: "OPENAI_*",
    };
  }
  return null;
}

async function chat(config, messages, { retries = 2 } = {}) {
  const url = `${config.baseUrl}/chat/completions`;
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: config.model,
          temperature: 0.2,
          messages,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!res.ok) {
        const detail = (await res.text()).slice(0, 300);
        throw new Error(`翻译接口返回 ${res.status}：${detail}`);
      }

      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content?.trim();
      if (!text) throw new Error("翻译接口返回空内容");
      return text;
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        await sleep(2000 * (attempt + 1));
      }
    }
  }

  throw lastError;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 去掉模型有时自作主张加上的 ```markdown 包裹 */
export function unwrapCodeFence(text) {
  const trimmed = text.trim();
  const m = trimmed.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/);
  return m ? m[1].trim() : trimmed;
}

function countFences(md) {
  return (md.match(/^\s*```/gm) || []).length;
}

/**
 * 按空行切块，遇到代码块内的空行不切，保证不会把代码块拆开。
 * 然后再把小块合并到不超过 maxChars 的翻译单元。
 */
export function splitMarkdown(md, maxChars = MAX_CHUNK_CHARS) {
  const blocks = [];
  let lines = [];
  let inFence = false;

  for (const line of md.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    lines.push(line);
    if (!inFence && line.trim() === "") {
      blocks.push(lines.join("\n").trimEnd());
      lines = [];
    }
  }
  if (lines.length) blocks.push(lines.join("\n").trimEnd());

  const chunks = [];
  let current = "";
  for (const block of blocks) {
    if (!block.trim()) continue;
    if (current && current.length + block.length > maxChars) {
      chunks.push(current);
      current = block;
    } else {
      current = current ? `${current}\n\n${block}` : block;
    }
  }
  if (current) chunks.push(current);

  return chunks;
}

/** 只有图片/代码/符号的段落没必要送去翻译 */
function needsTranslation(chunk) {
  const latinLetters = (chunk.match(/[A-Za-z]/g) || []).length;
  return latinLetters >= 30;
}

async function translateChunk(chunk, { config, title, index, total }) {
  const prompt = [
    `文章标题：${title}`,
    total > 1 ? `这是全文第 ${index}/${total} 段，请只翻译“待翻译内容”，保持与前后段落自然衔接。` : "",
    "待翻译内容：",
    chunk,
  ]
    .filter(Boolean)
    .join("\n\n");

  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: prompt },
  ];

  let result = unwrapCodeFence(await chat(config, messages));

  if (countFences(result) !== countFences(chunk)) {
    const retryMessages = [
      ...messages,
      { role: "assistant", content: result },
      {
        role: "user",
        content:
          "译文里的 Markdown 代码块围栏数量与原文不一致（原文 " +
          countFences(chunk) +
          " 个）。请原样保留每个 ``` 代码块（代码内容不翻译），重新输出完整译文，只输出译文。",
      },
    ];
    result = unwrapCodeFence(await chat(config, retryMessages));
  }

  return result;
}

/** 翻译标题：要求单行、不加引号 */
export async function translateTitle(title, config) {
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content: `把下面这篇技术文章的标题翻译成简体中文，只输出一行标题文本，不要引号、不要解释：\n\n${title}`,
    },
  ];
  const result = unwrapCodeFence(await chat(config, messages, { retries: 2 }));
  return result
    .replace(/^["“]|["”]$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 翻译正文 Markdown，返回中文 Markdown */
export async function translateMarkdown(md, { config, title, log = () => {} }) {
  const chunks = splitMarkdown(md);
  const translated = [];
  let translatable = 0;

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (!needsTranslation(chunk)) {
      translated.push(chunk);
      continue;
    }
    translatable++;
    log(`  翻译 ${i + 1}/${chunks.length} 段（${chunk.length} 字符）`);
    translated.push(await translateChunk(chunk, { config, title, index: i + 1, total: chunks.length }));
    await sleep(600);
  }

  log(`  共翻译 ${translatable} 段`);

  return (
    translated
      .join("\n\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim() + "\n"
  );
}
