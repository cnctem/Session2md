import type { SessionMeta } from "@/types";
import { getSessionMarkdownFileName, groupSessionsByProject } from "./utils";

export const filePrefixes = ["number", "none", "date", "dateTime"] as const;
export type FilePrefix = (typeof filePrefixes)[number];

const pad = (value: number) => String(value).padStart(2, "0");

const localDate = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

// Leave room for a collision suffix and .md on filesystems with a 255-byte limit.
const encoder = new TextEncoder();
function limitStem(stem: string) {
  const { read } = encoder.encodeInto(stem, new Uint8Array(240));
  return stem
    .slice(0, read)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trimEnd();
}

export function batchDirectoryName(sessions: SessionMeta[], now = new Date()) {
  const projects = groupSessionsByProject(sessions, "", "");
  const project = projects.length === 1 ? projects[0].label : "";
  const name = project
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .trim()
    .slice(0, 80);
  return `${limitStem(name) || "Session2md"}-${localDate(now)}`;
}

function filePrefix(
  session: SessionMeta,
  prefix: FilePrefix,
  index: number,
  total: number,
) {
  if (prefix === "none") return "";
  if (prefix === "number")
    return String(index + 1).padStart(String(total).length, "0");

  const timestamp = session.createdAt ?? session.lastActiveAt;
  if (timestamp == null) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  if (prefix === "date") return localDate(date);
  return `${localDate(date)} ${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

export function batchFileName(
  session: SessionMeta,
  prefix: FilePrefix,
  index: number,
  total: number,
) {
  const label = filePrefix(session, prefix, index, total);
  const title = getSessionMarkdownFileName(session).slice(0, -3);
  const stem = limitStem(label ? `${label} ${title}` : title);
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(stem);
  return `${reserved ? "_" : ""}${stem}.md`;
}
