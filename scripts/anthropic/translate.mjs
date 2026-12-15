/**
 * 调用模型接口，把 Anthropic 工程博客的英文 Markdown 翻译成中文。
 *
 * 配置来源（按优先级）：
 *   1. LLM_API_KEY + LLM_BASE_URL + LLM_MODEL
 *   2. DSH 当前配置：
 *      - ACP CodeBuddy Code（provider: acp-codebuddy）的 deepseek-v4.1-flash
 *      - 新版：profiles/<profile>/cordis.patch.yml 里 agent-default-model 指定的 provider
 *        （llm-pi-ai.config.providers），密钥取自 <DSH_HOME>/.credentials.yaml 的 refs
 *        （当前 profile 默认模型不可用时优先选 deepseek-v4.1-flash-1214）
 *      - 旧版：<DSH_HOME>/settings.yaml 里 api: openai-completions 的 provider
 *   3. DEEPSEEK_API_KEY   —— https://api.deepseek.com/v1
 *   4. OPENAI_API_KEY + OPENAI_BASE_URL
 *
 * DSH 的多个候选会按顺序尝试：ACP 失败时自动回退到下一个 OpenAI 兼容 provider。
 *
 * 环境变量解析：以上变量都会先查进程环境，再查 <DSH_HOME>/.credentials.yaml 与
 * <DSH_HOME>/.env，因此不设置任何环境变量也能直接用 DSH 当前的 provider 翻译。
 */

import { spawn, spawnSync } from "node:child_process";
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

const ACP_PREFERRED_MODEL = "deepseek-v4.1-flash";
const ACP_INIT_TIMEOUT_MS = 120_000;
const ACP_SESSION_TIMEOUT_MS = 60_000;
const ACP_PROMPT_TIMEOUT_MS = 300_000;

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
 * 读取 dsh-acp-provider 插件里启用的 ACP 智能体（优先 CodeBuddy Code）。
 * 它的 provider 由插件按实例 id 注册为 `acp-<id>`，模型目录来自 ACP 会话本身，
 * 不在 cordis.patch.yml 的 llm-pi-ai.providers 里。
 */
function readAcpProvider(effective) {
  const home = dshHome(effective);
  const stateFile = path.join(home, "dsh-acp-provider", "state.json");
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  } catch {
    return null;
  }

  const instances = Array.isArray(doc?.instances) ? doc.instances : [];
  const enabled = instances.filter(
    (item) => item && item.enabled !== false && typeof item.command === "string" && item.command.trim(),
  );
  const preferred =
    enabled.find((item) => typeof item.title === "string" && /codebuddy code/i.test(item.title)) ||
    enabled.find((item) => item.id === "codebuddy");
  if (!preferred) return null;

  return {
    name: `acp-${preferred.id}`,
    command: preferred.command,
    args: Array.isArray(preferred.args) ? preferred.args.map(String) : [],
    defaultModel: ACP_PREFERRED_MODEL,
    source: `ACP/${preferred.title || preferred.id}`,
  };
}

/** 从 provider 的模型列表里挑一个优先的 flash 模型（优先带 1214 的版本） */
function pickPreferredModel(models) {
  if (!Array.isArray(models) || !models.length) return "";
  return (
    models.find((id) => /deepseek-v4\.1-flash/i.test(id) && /1214/.test(id)) ||
    models.find((id) => /deepseek-v4\.1-flash/i.test(id)) ||
    models[0]
  );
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
  const explicit = (modelArg || effective.LLM_MODEL || effective.DSH_MODEL || "").trim();

  if (effective.LLM_API_KEY) {
    return {
      kind: "openai",
      apiKey: effective.LLM_API_KEY,
      baseUrl: (effective.LLM_BASE_URL || "https://api.deepseek.com/v1").replace(/\/+$/, ""),
      model: explicit || "deepseek-chat",
      source: "LLM_*",
    };
  }

  const candidates = [];

  // 1) ACP CodeBuddy Code：优先 deepseek-v4.1-flash
  const acp = readAcpProvider(effective);
  if (acp) {
    candidates.push({
      kind: "acp",
      ...acp,
      model: explicit || acp.defaultModel,
      source: acp.source,
    });
  }

  // 2) DSH 配置里的 OpenAI 兼容 provider；显式指定模型时两边都以它为准
  const dsh = readDshProvider(env);
  if (dsh) {
    // 优先用 DSH 当前 profile 里 agent-default-model 指定的模型，
    // 没有配置时优先 deepseek-v4.1-flash-1214，再退回 provider 模型列表的第一个。
    const chosen = explicit || dsh.defaultModel || pickPreferredModel(dsh.models);
    if (chosen) {
      const source = explicit
        ? `DSH/${dsh.name}`
        : dsh.defaultModel
          ? `DSH/${dsh.name} 当前模型`
          : `DSH/${dsh.name} 默认模型`;
      candidates.push({
        kind: "openai",
        apiKey: dsh.apiKey,
        baseUrl: dsh.baseUrl,
        model: chosen,
        source,
      });
    }
  }

  if (candidates.length) {
    const [primary, ...fallbacks] = candidates;
    return { ...primary, fallbacks };
  }

  if (effective.DEEPSEEK_API_KEY) {
    return {
      kind: "openai",
      apiKey: effective.DEEPSEEK_API_KEY,
      baseUrl: "https://api.deepseek.com/v1",
      model: explicit || "deepseek-chat",
      source: "DEEPSEEK_API_KEY",
    };
  }
  if (effective.OPENAI_API_KEY) {
    return {
      kind: "openai",
      apiKey: effective.OPENAI_API_KEY,
      baseUrl: (effective.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, ""),
      model: explicit || "gpt-4o-mini",
      source: "OPENAI_*",
    };
  }
  return null;
}

/** 把 system/user/assistant 消息压平成 ACP prompt 文本（ACP 没有 system role） */
function flattenAcpMessages(messages) {
  const parts = [];
  for (const message of messages) {
    if (!message) continue;
    const content =
      typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? "");
    if (message.role === "system") parts.push(`【系统指令】\n${content}`);
    else if (message.role === "assistant") parts.push(`【此前的回复】\n${content}`);
    else parts.push(content);
  }
  return parts.join("\n\n");
}

/**
 * 一个 ACP 智能体子进程（codebuddy --acp）。
 * 启动 + 握手较慢，因此进程常驻复用；每次 chat 新建一个 ACP 会话避免上下文互相污染。
 */
class AcpClient {
  #config;
  #proc = null;
  #buffer = "";
  #nextId = 1;
  #pending = new Map();
  #starting = null;
  #text = "";
  #closed = false;
  #onExit;

  constructor(config) {
    this.#config = config;
    this.#onExit = () => this.#killSync();
  }

  async #ensureStarted() {
    if (this.#closed) throw new Error("ACP 连接已关闭");
    if (!this.#starting) this.#starting = this.#start();
    try {
      await this.#starting;
    } catch (error) {
      this.#starting = null;
      await this.close();
      throw error;
    }
  }

  async #start() {
    const { command, args = [] } = this.#config;
    const cwd = process.cwd();
    const stdio = ["pipe", "pipe", "pipe"];
    // Windows 上 codebuddy 是 .cmd 脚本，需要经过 shell 解析
    const proc =
      process.platform === "win32"
        ? spawn([command, ...args].join(" "), { cwd, stdio, shell: true, env: process.env })
        : spawn(command, args, { cwd, stdio, env: process.env });
    this.#proc = proc;
    proc.stderr.on("data", () => {});
    proc.on("error", (error) => this.#rejectAll(new Error(`ACP 进程启动失败：${error.message}`)));
    proc.on("exit", () => this.#rejectAll(new Error("ACP 进程已退出")));
    proc.stdout.on("data", (chunk) => this.#onData(chunk));
    process.once("exit", this.#onExit);

    await this.#request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "li6daily-anthropic-sync", version: "0.1.0" },
      },
      ACP_INIT_TIMEOUT_MS,
    );
  }

  #send(message) {
    const proc = this.#proc;
    if (!proc?.stdin || proc.stdin.destroyed) throw new Error("ACP 进程不可用");
    proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #request(method, params, timeoutMs) {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`ACP 请求超时：${method}（${timeoutMs}ms）`));
      }, timeoutMs);
      this.#pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        this.#send({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        this.#pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  #rejectAll(error) {
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
  }

  #onData(chunk) {
    this.#buffer += chunk.toString("utf8");
    let index;
    while ((index = this.#buffer.indexOf("\n")) !== -1) {
      const line = this.#buffer.slice(0, index).trim();
      this.#buffer = this.#buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      this.#onMessage(message);
    }
  }

  #onMessage(message) {
    if (!message || typeof message !== "object") return;
    if (message.id !== undefined && !message.method) {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      if (message.error) {
        pending.reject(new Error(message.error.message || JSON.stringify(message.error)));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (message.method === "session/update") {
      const update = message.params?.update;
      if (update?.sessionUpdate === "agent_message_chunk") {
        const content = update.content;
        if (content?.type === "text" && typeof content.text === "string") this.#text += content.text;
      }
      return;
    }
    if (message.method === "session/request_permission") {
      const options = Array.isArray(message.params?.options) ? message.params.options : [];
      const rejectOption =
        options.find((option) => typeof option?.kind === "string" && /reject/i.test(option.kind)) ||
        options[0];
      try {
        this.#send({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            outcome: rejectOption
              ? { outcome: "selected", optionId: rejectOption.optionId }
              : { outcome: "cancelled" },
          },
        });
      } catch {
        // 连接已断
      }
      return;
    }
    if (message.id !== undefined && message.method) {
      try {
        this.#send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: `不支持的方法：${message.method}` },
        });
      } catch {
        // 连接已断
      }
    }
  }

  async prompt(messages) {
    await this.#ensureStarted();
    const session = await this.#request(
      "session/new",
      { cwd: process.cwd(), mcpServers: [] },
      ACP_SESSION_TIMEOUT_MS,
    );
    const sessionId = session?.sessionId;
    if (!sessionId) throw new Error("ACP session/new 未返回 sessionId");

    const configOptions = Array.isArray(session.configOptions) ? session.configOptions : [];
    const modelOption = configOptions.find(
      (option) => option?.id === "model" || /model/i.test(String(option?.id || "")),
    );
    if (modelOption && this.#config.model) {
      await this.#request(
        "session/set_config_option",
        { sessionId, configId: modelOption.id, value: this.#config.model },
        ACP_SESSION_TIMEOUT_MS,
      );
    }

    this.#text = "";
    const result = await this.#request(
      "session/prompt",
      { sessionId, prompt: [{ type: "text", text: flattenAcpMessages(messages) }] },
      ACP_PROMPT_TIMEOUT_MS,
    );
    const text = this.#text.trim();
    if (!text) throw new Error(`ACP 翻译接口返回空内容（stopReason=${result?.stopReason ?? "?"}）`);
    return text;
  }

  #killSync(proc = this.#proc) {
    if (!proc) return;
    try {
      if (process.platform === "win32" && proc.pid) {
        spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
      } else {
        proc.kill();
      }
    } catch {
      // 已退出
    }
  }

  async close() {
    if (this.#closed) return;
    this.#closed = true;
    process.removeListener("exit", this.#onExit);
    const proc = this.#proc;
    this.#proc = null;
    this.#rejectAll(new Error("ACP 连接已关闭"));
    if (!proc) return;
    try {
      proc.stdin.end();
    } catch {
      // 已关闭
    }
    // 必须把捕获的 proc 传进去：此时 this.#proc 已清空，
    // 若不传参，#killSync 拿不到进程，stdio pipe 会一直持有事件循环导致进程挂死。
    this.#killSync(proc);
  }
}

let acpClient = null;
let acpClientKey = "";

async function acpChat(config, messages) {
  if (config.acpDisabled) throw new Error("ACP 通道不可用");
  const key = `${config.command}|${(config.args || []).join(" ")}|${config.model}`;
  if (!acpClient || acpClientKey !== key) {
    if (acpClient) await acpClient.close();
    acpClient = new AcpClient(config);
    acpClientKey = key;
  }
  try {
    return await acpClient.prompt(messages);
  } catch (error) {
    // ACP 出错后本轮直接回退到后续候选，不再反复重试这个通道
    config.acpDisabled = true;
    const client = acpClient;
    acpClient = null;
    acpClientKey = "";
    if (client) await client.close();
    throw error;
  }
}

/** 释放常驻 ACP 子进程（同步脚本结束时调用，否则事件循环不会退出） */
export async function closeAcpClient() {
  if (!acpClient) return;
  const client = acpClient;
  acpClient = null;
  acpClientKey = "";
  await client.close();
}

async function openaiChat(config, messages) {
  const url = `${config.baseUrl}/chat/completions`;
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
}

async function chat(config, messages, { retries = 2 } = {}) {
  const chain = [config, ...(Array.isArray(config.fallbacks) ? config.fallbacks : [])];
  let lastError;

  for (const target of chain) {
    const attempts = target.kind === "acp" ? 1 : retries + 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        if (target.kind === "acp") return await acpChat(target, messages);
        return await openaiChat(target, messages);
      } catch (error) {
        lastError = error;
        if (attempt + 1 < attempts) await sleep(2000 * (attempt + 1));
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
