import type { ContextEvent } from "@earendil-works/pi-coding-agent";

type AgentMessage = ContextEvent["messages"][number];
export type Picture = { type: "image"; data: string; mimeType: string };

const isDeviceTool = (name: string): boolean => name.startsWith("phone_") || name.startsWith("device_");
const isPictureTool = (name: string): boolean => name === "screenshot" || isDeviceTool(name);

const SCREENSHOT_KEEP = 1;
const SCREENSHOT_BLOCK = 2;
const SCREENSHOT_STUB = "[screenshot from an earlier step removed; take a new one if you need to look again]";

function elideScreenshots(messages: AgentMessage[]): { messages: AgentMessage[]; elided: number } {
  const images: Array<{ m: number; p: number }> = [];
  messages.forEach((msg, m) => {
    if (msg.role !== "toolResult" || !isPictureTool(msg.toolName)) return;
    msg.content.forEach((part, p) => {
      if (part.type === "image") images.push({ m, p });
    });
  });
  const count = Math.floor(Math.max(0, images.length - SCREENSHOT_KEEP) / SCREENSHOT_BLOCK) * SCREENSHOT_BLOCK;
  if (!count) return { messages, elided: 0 };
  const next = messages.slice();
  for (const { m, p } of images.slice(0, count)) {
    const msg = next[m]!;
    if (msg.role !== "toolResult") continue;
    const content = msg.content.slice();
    content[p] = { type: "text", text: SCREENSHOT_STUB };
    next[m] = { ...msg, content };
  }
  return { messages: next, elided: count };
}

export function elideWithHeldPictures(messages: AgentMessage[], held: ReadonlyMap<string, Picture[]>): { messages: AgentMessage[]; elided: number } {
  let restored = messages;
  messages.forEach((msg, m) => {
    const pictures = msg.role === "toolResult" && isDeviceTool(msg.toolName) ? held.get(msg.toolCallId) : undefined;
    if (!pictures || msg.role !== "toolResult" || msg.content.some((p) => p.type === "image")) return;
    if (restored === messages) restored = messages.slice();
    restored[m] = { ...msg, content: [...msg.content, ...pictures] };
  });
  return elideScreenshots(restored);
}
