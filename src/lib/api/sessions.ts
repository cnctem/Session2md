import { Channel, invoke } from "@tauri-apps/api/core";

import { generateUUID } from "@/utils/uuid";
import type {
  ContentRef,
  ImageRef,
  SessionContentSearchResult,
  SessionIndexStatus,
  SessionMessage,
  SessionMeta,
  TranscriptChunk,
} from "@/types";

export interface SessionExportDirectory {
  id: number;
  path: string;
}

export interface DeleteSessionOptions {
  providerId: string;
  sessionId: string;
  sourcePath: string;
}

export interface DeleteSessionResult extends DeleteSessionOptions {
  success: boolean;
  error?: string;
}

/** get_session_block_content 的返回：按字符分页取全文 */
export interface BlockContent {
  text: string;
  totalLen: number;
  truncated: boolean;
  nextOffset?: number;
}

export interface BlockContentPage {
  offset?: number;
  limit?: number;
}

export const sessionsApi = {
  /**
   * Scan the session stores. Without `providerIds` every visible provider is
   * scanned; with it only those providers are rescanned, which lets the browser
   * merge newly visible agents without rebuilding the whole list.
   */
  async list(providerIds?: string[]): Promise<SessionMeta[]> {
    return await invoke("list_sessions", providerIds ? { providerIds } : {});
  },

  /** 后台同步正文索引；立即返回当前进度，之后的进度走 session-index-status 事件。
   *  传入 providerIds 时只扫描并重建这些来源的索引行。 */
  async syncContentIndex(providerIds?: string[]): Promise<SessionIndexStatus> {
    return await invoke(
      "sync_session_index",
      providerIds ? { providerIds } : {},
    );
  },

  /** 在消息正文里搜索（按会话聚合）；providerIds 为空时不按应用过滤 */
  async searchContent(
    query: string,
    providerIds?: string[],
    signal?: AbortSignal,
  ): Promise<SessionContentSearchResult> {
    if (signal?.aborted)
      throw new DOMException("Search cancelled", "AbortError");
    const requestId = generateUUID();
    const cancel = () => {
      void invoke("cancel_session_content_search", { requestId }).catch(
        (error) =>
          console.warn("Cancelling session content search failed", error),
      );
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const result = await invoke<SessionContentSearchResult>(
        "search_session_content",
        { query, providerIds, requestId },
      );
      if (signal?.aborted)
        throw new DOMException("Search cancelled", "AbortError");
      return result;
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  },

  /** 删除正文索引文件（关闭「搜索消息正文」时） */
  async clearContentIndex(): Promise<boolean> {
    return await invoke("clear_session_index");
  },

  async getMessages(
    providerId: string,
    sourcePath: string,
  ): Promise<SessionMessage[]> {
    return await invoke("get_session_messages", { providerId, sourcePath });
  },

  /**
   * 分块读取会话：后端先推 Header，再按批推 Messages，最后 Done；
   * 失败时先推 Error 再以同一文案 reject。
   */
  async streamMessages(
    providerId: string,
    sourcePath: string,
    onChunk: (chunk: TranscriptChunk) => void,
  ): Promise<void> {
    const channel = new Channel<TranscriptChunk>();
    channel.onmessage = onChunk;
    await invoke("stream_session_messages", {
      providerId,
      sourcePath,
      onChunk: channel,
    });
  },

  /** 按 ContentRef 取全文（引用原样回传，前端不解析），按字符分页 */
  async getBlockContent(
    providerId: string,
    sourcePath: string,
    contentRef: ContentRef,
    page: BlockContentPage = {},
  ): Promise<BlockContent> {
    return await invoke("get_session_block_content", {
      providerId,
      sourcePath,
      contentRef,
      offset: page.offset,
      limit: page.limit,
    });
  },

  /** 取图片原始字节；调用方按 mediaType 转 Blob */
  async getImage(
    providerId: string,
    sourcePath: string,
    image: ImageRef,
  ): Promise<ArrayBuffer> {
    return await invoke("get_session_image", {
      providerId,
      sourcePath,
      image,
    });
  },

  /** 弹出保存对话框把会话存成 Markdown 文件；取消时返回 null */
  async exportMarkdown(
    defaultName: string,
    content: string,
  ): Promise<string | null> {
    return await invoke("export_session_markdown", { defaultName, content });
  },

  async beginExport(
    defaultName: string,
    title: string,
  ): Promise<SessionExportDirectory | null> {
    return invoke("begin_session_export", { defaultName, title });
  },

  async writeExport(
    id: number,
    fileName: string,
    content: string,
  ): Promise<void> {
    return invoke("write_session_export", { id, fileName, content });
  },

  async finishExport(id: number): Promise<void> {
    return invoke("finish_session_export", { id });
  },

  async delete(options: DeleteSessionOptions): Promise<boolean> {
    const { providerId, sessionId, sourcePath } = options;
    return await invoke("delete_session", {
      providerId,
      sessionId,
      sourcePath,
    });
  },

  async deleteMany(
    items: DeleteSessionOptions[],
  ): Promise<DeleteSessionResult[]> {
    return await invoke("delete_sessions", { items });
  },

  async openExternalUrl(url: string): Promise<boolean> {
    return await invoke("open_external_url", { url });
  },

  /** 在文件管理器中显示文件或目录（reader 的路径 chip 使用） */
  async revealPath(path: string): Promise<boolean> {
    return await invoke("reveal_session_path", { path });
  },
};
