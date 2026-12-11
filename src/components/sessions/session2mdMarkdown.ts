import type {
  ContentRef,
  EventBlock,
  ImageBlock,
  ImageRef,
  SessionBlock,
  SessionMessage,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  ToolResultBlock,
} from "@/types";

/**
 * Session2md 自己的扁平 Markdown 导出格式。
 *
 * d1041d7 之前由 `formatSessionGroupsMarkdown` 定义，是用户和下游脚本都依赖的
 * 文档布局契约：
 *
 * - 只有 `## User` / `## Assistant` / `## Tool: <name>` / `## System` 小节，
 *   不写标题和会话元信息；
 * - 连续的助手文本合并成一个 `## Assistant` 小节，工具调用与结果按 call id
 *   配对成一个 `## Tool` 小节；
 * - 思考内容放在 `<thinking>` 里，工具参数包在 `<toolName>` 里，工具输出用
 *   text 围栏包住，避免输出里的 Markdown 破坏文档结构；
 * - 模型标签只写在 Assistant / Tool 的标题上。
 *
 * 阅读器（CC Switch）格式在 `reader/exportMarkdown.ts`，两者互不影响。
 */

export interface Session2mdExportOptions {
  includeThinking: boolean;
  includeToolInputs: boolean;
  includeToolOutputs: boolean;
  includeSystem: boolean;
  includeModel: boolean;
}

/** 读取 `ContentRef` 指向的全文；失败时返回 undefined，调用方退回预览。 */
export type LoadFullText = (
  ref: ContentRef,
) => Promise<string | undefined> | string | undefined;

type ContentEntry = TextBlock | ImageBlock | EventBlock;

interface MessageGroup {
  kind: "message";
  role: "user" | "assistant" | "system";
  content: ContentEntry[];
  thinking: ThinkingBlock[];
  models: string[];
}

interface ToolGroup {
  kind: "tool";
  /** 保留源数据里的工具名；没有名字或叫 unknown 时显示为 Tool */
  name?: string;
  calls: ToolCallBlock[];
  results: ToolResultBlock[];
  models: string[];
}

type ExportGroup = MessageGroup | ToolGroup;

const fencedCodeBlock = (content: string, language: string) => {
  const longestFence = Math.max(
    3,
    ...Array.from(content.matchAll(/`+/g), (match) => match[0].length + 1),
  );
  const fence = "`".repeat(longestFence);
  return `${fence}${language}\n${content}\n${fence}`;
};

const inlineCode = (content: string) => {
  const longestRun = Math.max(
    0,
    ...Array.from(content.matchAll(/`+/g), (match) => match[0].length),
  );
  const fence = "`".repeat(longestRun + 1);
  return `${fence}${content}${fence}`;
};

const trimmed = (value: string | undefined) => (value ?? "").trim();

const appendText = (group: MessageGroup, block: TextBlock) => {
  const text = trimmed(block.text);
  if (text) group.content.push({ ...block, text });
  else if (block.full) group.content.push(block);
};

const addModel = (models: string[], model: string | undefined) => {
  const value = trimmed(model);
  if (value && !models.includes(value)) models.push(value);
};

const toolNameOf = (group: ToolGroup) => {
  const name = group.name?.trim();
  return name && name.toLowerCase() !== "unknown" ? name : "Tool";
};

/** 有 blocks 时用 blocks；旧数据的纯文本 content 当作一个 text 块。 */
const blocksOf = (message: SessionMessage): SessionBlock[] => {
  if (message.blocks?.length) return message.blocks;
  const content = trimmed(message.content);
  return content ? [{ type: "text", text: content }] : [];
};

const isSystemMessage = (message: SessionMessage) =>
  message.injected === true || message.role.toLowerCase() === "system";

const roleOf = (message: SessionMessage): MessageGroup["role"] | null => {
  const role = message.role.toLowerCase();
  if (role === "user" || role === "assistant" || role === "system") return role;
  return null;
};

const imageMarkdown = (image: ImageRef) => {
  if (image.source.kind === "local_file") {
    const label = image.alt?.trim() || image.source.path.split(/[\\/]/).pop();
    return `![${label || "image"}](${image.source.path})`;
  }
  const label = image.alt?.trim();
  return label ? `[Attachment: ${label}]` : "[Attachment]";
};

const readFull = async (
  loadFullText: LoadFullText | undefined,
  ref: ContentRef,
): Promise<string | undefined> => {
  if (!loadFullText) return undefined;
  try {
    return await loadFullText(ref);
  } catch {
    return undefined;
  }
};

const renderContentEntries = async (
  entries: ContentEntry[],
  loadFullText?: LoadFullText,
): Promise<string[]> => {
  const parts: string[] = [];
  for (const entry of entries) {
    if (entry.type === "image") {
      parts.push(imageMarkdown(entry.image));
      continue;
    }
    const full = entry.full
      ? await readFull(loadFullText, entry.full)
      : undefined;
    const text = trimmed(full ?? entry.text);
    if (text) parts.push(text);
    else if (entry.type === "event" && entry.url) parts.push(entry.url);
  }
  return parts;
};

const renderThinking = async (
  blocks: ThinkingBlock[],
  options: Session2mdExportOptions,
  loadFullText?: LoadFullText,
): Promise<string> => {
  if (!options.includeThinking) return "";
  const parts: string[] = [];
  for (const block of blocks) {
    const full = block.full
      ? await readFull(loadFullText, block.full)
      : undefined;
    const text = trimmed(full ?? (block.text || block.summary));
    if (text) parts.push(text);
  }
  return parts.length ? `<thinking>\n${parts.join("\n\n")}\n</thinking>` : "";
};

const modelSuffix = (models: string[], options: Session2mdExportOptions) =>
  options.includeModel && models.length
    ? ` · ${models.map(inlineCode).join(", ")}`
    : "";

const renderMessageGroup = async (
  group: MessageGroup,
  options: Session2mdExportOptions,
  loadFullText?: LoadFullText,
): Promise<string | null> => {
  const content = (await renderContentEntries(group.content, loadFullText))
    .join("\n\n")
    .trim();

  if (group.role === "system") {
    if (!options.includeSystem) return null;
    return content ? `## System\n\n${content}` : null;
  }

  const thinking = await renderThinking(group.thinking, options, loadFullText);
  if (!content && !thinking) return null;

  const body = [thinking, content].filter(Boolean).join("\n\n");
  const heading = group.role === "user" ? "User" : "Assistant";
  return `## ${heading}${modelSuffix(group.models, options)}\n\n${body}`;
};

interface ToolInputDisplay {
  language: "bash" | "json" | "text";
  text: string;
}

const toolInputDisplay = (
  toolName: string | undefined,
  input: string,
): ToolInputDisplay => {
  const parse = (value: string): unknown => {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  };

  const parsed = parse(input);
  const isShell = ["bash", "shell", "sh", "zsh"].includes(
    toolName?.toLowerCase() ?? "",
  );

  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const object = parsed as Record<string, unknown>;
    if (isShell || "command" in object || "cmd" in object) {
      const command = object.command ?? object.cmd;
      if (typeof command === "string") {
        return { language: "bash", text: command };
      }
      if (Array.isArray(command)) {
        return { language: "bash", text: command.join(" ") };
      }
    }
    return { language: "json", text: JSON.stringify(parsed, null, 2) };
  }
  if (typeof parsed === "string") {
    return { language: isShell ? "bash" : "text", text: parsed };
  }
  if (parsed !== null) {
    return { language: "json", text: JSON.stringify(parsed, null, 2) };
  }
  return { language: "text", text: input };
};

const renderToolGroup = async (
  group: ToolGroup,
  options: Session2mdExportOptions,
  loadFullText?: LoadFullText,
): Promise<string | null> => {
  const name = toolNameOf(group);
  const sections: string[] = [];

  if (options.includeToolInputs) {
    const inputs: string[] = [];
    for (const call of group.calls) {
      const full = call.inputFull
        ? await readFull(loadFullText, call.inputFull)
        : undefined;
      const input = trimmed(full ?? call.inputPreview);
      if (input) inputs.push(input);
    }
    if (inputs.length) {
      const display = toolInputDisplay(
        name === "Tool" ? undefined : name,
        inputs.join("\n\n"),
      );
      sections.push(
        `<${name}>\n\n${fencedCodeBlock(display.text, display.language)}\n\n</${name}>`,
      );
    }
  }

  if (options.includeToolOutputs) {
    const outputs: string[] = [];
    for (const result of group.results) {
      const full =
        result.truncated && result.full
          ? await readFull(loadFullText, result.full)
          : undefined;
      const output = trimmed(full ?? result.preview);
      if (output) outputs.push(output);
    }
    if (outputs.length) {
      sections.push(fencedCodeBlock(outputs.join("\n"), "text"));
    }
  }

  if (!sections.length) return null;
  const heading = `## Tool${name !== "Tool" ? `: ${name}` : ""}${modelSuffix(group.models, options)}`;
  return `${heading}\n\n${sections.join("\n\n")}`;
};

const createMessageGroup = (
  role: MessageGroup["role"],
  model: string | undefined,
): MessageGroup => {
  const group: MessageGroup = {
    kind: "message",
    role,
    content: [],
    thinking: [],
    models: [],
  };
  addModel(group.models, model);
  return group;
};

const buildGroups = (messages: SessionMessage[]): ExportGroup[] => {
  const groups: ExportGroup[] = [];
  const toolGroupsById = new Map<string, ToolGroup>();
  let currentAssistant: MessageGroup | null = null;
  let lastTool: ToolGroup | null = null;

  const flushAssistant = () => {
    currentAssistant = null;
  };

  const createToolGroup = (
    id: string | undefined,
    model: string | undefined,
  ): ToolGroup => {
    const group: ToolGroup = {
      kind: "tool",
      calls: [],
      results: [],
      models: [],
    };
    addModel(group.models, model);
    groups.push(group);
    if (id) toolGroupsById.set(id, group);
    return group;
  };

  const appendToolCall = (block: ToolCallBlock, model?: string) => {
    const id = block.id;
    const group =
      (id ? toolGroupsById.get(id) : undefined) ?? createToolGroup(id, model);
    if (!group.name && trimmed(block.rawName)) {
      group.name = block.rawName.trim();
    }
    group.calls.push(block);
    lastTool = group;
  };

  const appendToolResult = (block: ToolResultBlock, model?: string) => {
    const id = block.callId;
    let group = id ? toolGroupsById.get(id) : undefined;
    if (!group && lastTool && !lastTool.results.length) {
      group = lastTool;
    }
    if (!group) group = createToolGroup(id, model);
    group.results.push(block);
    lastTool = group;
  };

  /** 角色就是 tool 的纯文本：旧解析器会把它当工具输出。 */
  const appendToolText = (block: TextBlock, model?: string) => {
    const group =
      lastTool && !lastTool.results.length
        ? lastTool
        : createToolGroup(undefined, model);
    group.results.push({
      type: "tool_result",
      callId: "",
      status: "unknown",
      preview: block.text,
      totalLen: block.text.length,
      lineCount: 1,
      truncated: Boolean(block.full),
      ...(block.full ? { full: block.full } : {}),
    });
    lastTool = group;
  };

  const handleToolRoleMessage = (message: SessionMessage) => {
    const model = message.meta?.model;
    flushAssistant();
    for (const block of blocksOf(message)) {
      switch (block.type) {
        case "tool_call":
          appendToolCall(block, model);
          break;
        case "tool_result":
          appendToolResult(block, model);
          break;
        case "text":
          appendToolText(block, model);
          break;
        default:
          break;
      }
    }
  };

  for (const message of messages) {
    const model = message.meta?.model;

    // 注入内容在旧格式里按 system 处理：默认不导出，includeSystem 时才出现。
    if (isSystemMessage(message)) {
      flushAssistant();
      lastTool = null;
      const content = blocksOf(message).filter(
        (block): block is ContentEntry =>
          block.type === "text" ||
          block.type === "image" ||
          block.type === "event",
      );
      const group = createMessageGroup("system", model);
      content.forEach((entry) => {
        if (entry.type === "text") appendText(group, entry);
        else group.content.push(entry);
      });
      if (group.content.length) groups.push(group);
      continue;
    }

    const rawRole = message.role.toLowerCase();
    if (rawRole === "tool") {
      handleToolRoleMessage(message);
      continue;
    }

    const role = roleOf(message);
    if (!role || role === "system") {
      flushAssistant();
      lastTool = null;
      continue;
    }

    let pendingContent: ContentEntry[] = [];
    let pendingThinking: ThinkingBlock[] = [];

    const flushPending = () => {
      if (!pendingContent.length && !pendingThinking.length) return;
      const content = pendingContent;
      const thinking = pendingThinking;
      pendingContent = [];
      pendingThinking = [];

      if (role === "assistant") {
        const nextModel = trimmed(model);
        if (
          currentAssistant?.models.length &&
          nextModel &&
          !currentAssistant.models.includes(nextModel)
        ) {
          flushAssistant();
        }
        const group = currentAssistant ?? createMessageGroup(role, model);
        if (!currentAssistant) groups.push(group);
        content.forEach((entry) => {
          if (entry.type === "text") appendText(group, entry);
          else group.content.push(entry);
        });
        group.thinking.push(...thinking);
        addModel(group.models, model);
        currentAssistant = group;
        return;
      }

      flushAssistant();
      const group = createMessageGroup(role, model);
      groups.push(group);
      content.forEach((entry) => {
        if (entry.type === "text") appendText(group, entry);
        else group.content.push(entry);
      });
      group.thinking.push(...thinking);
    };

    for (const block of blocksOf(message)) {
      switch (block.type) {
        case "text":
        case "image":
          lastTool = null;
          pendingContent.push(block);
          break;
        case "thinking":
          lastTool = null;
          pendingThinking.push(block);
          break;
        case "event":
          // 事件是元信息；只有系统消息导出事件文本。
          break;
        case "tool_call":
          flushPending();
          flushAssistant();
          appendToolCall(block, model);
          break;
        case "tool_result":
          flushPending();
          flushAssistant();
          appendToolResult(block, model);
          break;
        case "step":
          break;
      }
    }

    flushPending();
  }

  return groups;
};
/**
 * 把规范化后的消息导出为 Session2md 的扁平 Markdown。
 * 没有可导出内容时返回空串（调用方据此提示“没有可导出的内容”）。
 */
export const buildSession2mdMarkdown = async (
  messages: SessionMessage[],
  options: Session2mdExportOptions,
  loadFullText?: LoadFullText,
): Promise<string> => {
  const groups = buildGroups(messages);
  const sections: string[] = [];
  for (const group of groups) {
    const section =
      group.kind === "tool"
        ? await renderToolGroup(group, options, loadFullText)
        : await renderMessageGroup(group, options, loadFullText);
    if (section) sections.push(section);
  }
  return sections.length ? `${sections.join("\n\n")}\n` : "";
};
