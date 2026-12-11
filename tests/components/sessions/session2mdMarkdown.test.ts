import { describe, expect, it } from "vitest";
import {
  buildSession2mdMarkdown,
  type LoadFullText,
  type Session2mdExportOptions,
} from "@/components/sessions/session2mdMarkdown";
import type {
  ContentRef,
  ImageBlock,
  SessionMessage,
  TextBlock,
  ThinkingBlock,
  ToolCallBlock,
  ToolResultBlock,
} from "@/types";
import { call, result, text, thinking } from "./reader/helpers";

const OPTIONS: Session2mdExportOptions = {
  includeThinking: false,
  includeToolInputs: false,
  includeToolOutputs: false,
  includeSystem: false,
  includeModel: false,
};

const withOptions = (
  overrides: Partial<Session2mdExportOptions>,
): Session2mdExportOptions => ({ ...OPTIONS, ...overrides });

const ref = (pointer: string): ContentRef => ({
  kind: "file",
  relPath: "session.jsonl",
  pointer,
});

describe("Session2md flat Markdown export", () => {
  it("restores the pre-d1041d7 section layout and assistant grouping", async () => {
    const messages: SessionMessage[] = [
      { role: "user", blocks: [text("Build a greeting.")] },
      {
        role: "assistant",
        blocks: [thinking("hidden"), text("Here it is.")],
        meta: { model: "gpt-5.4" },
      },
      { role: "assistant", blocks: [text("Done")], meta: { model: "gpt-5.4" } },
    ];

    const markdown = await buildSession2mdMarkdown(
      messages,
      withOptions({ includeThinking: true, includeModel: true }),
    );

    expect(markdown).toBe(
      "## User\n\n" +
        "Build a greeting.\n\n" +
        "## Assistant · `gpt-5.4`\n\n" +
        "<thinking>\nhidden\n</thinking>\n\n" +
        "Here it is.\n\n" +
        "Done\n",
    );
    expect(markdown.startsWith("# ")).toBe(false);
  });

  it("pairs tool calls and results into one fenced Tool section", async () => {
    const messages: SessionMessage[] = [
      { role: "user", blocks: [text("list files")] },
      {
        role: "assistant",
        blocks: [
          call("call-1", "shell", {
            rawName: "Bash",
            inputPreview: '{"command":"ls"}',
            inputTotalLen: 14,
          }),
        ],
        meta: { model: "gpt-5.4" },
      },
      {
        role: "tool",
        blocks: [result("call-1", "success", { preview: "file.txt" })],
      },
    ];

    const markdown = await buildSession2mdMarkdown(
      messages,
      withOptions({
        includeToolInputs: true,
        includeToolOutputs: true,
        includeModel: true,
      }),
    );

    expect(markdown).toBe(
      "## User\n\nlist files\n\n" +
        "## Tool: Bash · `gpt-5.4`\n\n" +
        "<Bash>\n\n```bash\nls\n```\n\n</Bash>\n\n" +
        "```text\nfile.txt\n```\n",
    );
  });

  it("does not export injected context or system messages by default", async () => {
    const messages: SessionMessage[] = [
      { role: "user", blocks: [text("real question")] },
      {
        role: "user",
        injected: true,
        blocks: [text("<system-reminder>noise</system-reminder>")],
      },
      { role: "system", blocks: [text("server instructions")] },
    ];

    expect(await buildSession2mdMarkdown(messages, OPTIONS)).toBe(
      "## User\n\nreal question\n",
    );

    expect(
      await buildSession2mdMarkdown(
        messages,
        withOptions({ includeSystem: true }),
      ),
    ).toBe(
      "## User\n\nreal question\n\n" +
        "## System\n\n<system-reminder>noise</system-reminder>\n\n" +
        "## System\n\nserver instructions\n",
    );
  });

  it("resolves full block content when the preview points to a ContentRef", async () => {
    const textBlock: TextBlock = {
      type: "text",
      text: "text preview",
      full: ref("/text"),
    };
    const thinkingBlock: ThinkingBlock = {
      type: "thinking",
      text: "thinking preview",
      full: ref("/thinking"),
    };
    const toolCall: ToolCallBlock = call("call-1", "shell", {
      rawName: "Bash",
      inputPreview: '{"command":"ls"}',
      inputTotalLen: 14,
      inputFull: ref("/input"),
    });
    const toolResult: ToolResultBlock = result("call-1", "success", {
      preview: "output preview",
      truncated: true,
      totalLen: 100,
      full: ref("/output"),
    });

    const loaded: Record<string, string> = {
      "/text": "full user text",
      "/thinking": "full thinking",
      "/input": '{"command":"ls -la"}',
      "/output": "full tool output",
    };
    const loadFullText: LoadFullText = (contentRef) =>
      contentRef.kind === "file" ? loaded[contentRef.pointer] : undefined;

    const messages: SessionMessage[] = [
      { role: "user", blocks: [textBlock] },
      {
        role: "assistant",
        blocks: [thinkingBlock, toolCall],
        meta: { model: "gpt-5.4" },
      },
      { role: "tool", blocks: [toolResult] },
    ];

    const markdown = await buildSession2mdMarkdown(
      messages,
      withOptions({
        includeThinking: true,
        includeToolInputs: true,
        includeToolOutputs: true,
        includeModel: true,
      }),
      loadFullText,
    );

    expect(markdown).toBe(
      "## User\n\nfull user text\n\n" +
        "## Assistant · `gpt-5.4`\n\n" +
        "<thinking>\nfull thinking\n</thinking>\n\n" +
        "## Tool: Bash · `gpt-5.4`\n\n" +
        "<Bash>\n\n```bash\nls -la\n```\n\n</Bash>\n\n" +
        "```text\nfull tool output\n```\n",
    );
  });

  it("falls back to previews when full content cannot be loaded", async () => {
    const messages: SessionMessage[] = [
      {
        role: "assistant",
        blocks: [call("call-1", "shell", { inputFull: ref("/missing") })],
      },
      {
        role: "tool",
        blocks: [
          result("call-1", "success", {
            preview: "preview output",
            truncated: true,
            full: ref("/missing"),
          }),
        ],
      },
    ];

    const markdown = await buildSession2mdMarkdown(
      messages,
      withOptions({ includeToolInputs: true, includeToolOutputs: true }),
      () => {
        throw new Error("cannot read");
      },
    );

    expect(markdown).toBe(
      "## Tool: Bash\n\n" +
        "<Bash>\n\n```json\n{}\n```\n\n</Bash>\n\n" +
        "```text\npreview output\n```\n",
    );
  });

  it("keeps legacy plain-text messages", async () => {
    const messages: SessionMessage[] = [
      { role: "user", content: "legacy prompt" },
      { role: "assistant", content: "legacy answer" },
    ];

    expect(await buildSession2mdMarkdown(messages, OPTIONS)).toBe(
      "## User\n\nlegacy prompt\n\n## Assistant\n\nlegacy answer\n",
    );
  });

  it("exports images without emitting a broken Markdown link", async () => {
    const inlineImage: ImageBlock = {
      type: "image",
      image: {
        source: { kind: "inline", content: ref("/image") },
        mediaType: "image/png",
        size: 1024,
        alt: "screenshot",
      },
    };
    const localImage: ImageBlock = {
      type: "image",
      image: {
        source: { kind: "local_file", path: "/tmp/shot.png" },
        mediaType: "image/png",
        size: 2048,
      },
    };

    const markdown = await buildSession2mdMarkdown(
      [
        { role: "user", blocks: [text("look"), inlineImage] },
        { role: "assistant", blocks: [localImage] },
      ],
      OPTIONS,
    );

    expect(markdown).toBe(
      "## User\n\nlook\n\n[Attachment: screenshot]\n\n" +
        "## Assistant\n\n![shot.png](/tmp/shot.png)\n",
    );
    expect(markdown).not.toContain("![]()");
  });

  it("returns an empty string when nothing is exportable", async () => {
    const messages: SessionMessage[] = [
      { role: "system", blocks: [text("internal only")] },
      {
        role: "tool",
        blocks: [result("call-1", "success", { preview: "tool output" })],
      },
    ];

    expect(await buildSession2mdMarkdown(messages, OPTIONS)).toBe("");
  });

  it("uses a longer fence when the tool output contains backticks", async () => {
    const messages: SessionMessage[] = [
      {
        role: "tool",
        blocks: [
          result("call-1", "success", {
            preview: "```\ninner\n```",
          }),
        ],
      },
    ];

    const markdown = await buildSession2mdMarkdown(
      messages,
      withOptions({ includeToolOutputs: true }),
    );

    expect(markdown).toContain("````text\n```\ninner\n```\n````");
  });
});
