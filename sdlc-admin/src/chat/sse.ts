/** One Server-Sent Events frame; the data is JSON on a single line. */
export function sseFrame(event: string, data: unknown, id?: string): string {
  return `event: ${event}\n${id ? `id: ${id}\n` : ""}data: ${JSON.stringify(data)}\n\n`;
}

export interface SseEvent {
  event: string;
  data: unknown;
}

/** Splits buffered stream text into complete events; `rest` is the unfinished tail to keep for the next chunk. */
export function parseSseFrames(buffer: string): { events: SseEvent[]; rest: string } {
  const frames = buffer.split(/\r?\n\r?\n/);
  const rest = frames.pop() ?? "";
  const events: SseEvent[] = [];
  for (const frame of frames) {
    let event = "message";
    const data: string[] = [];
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (!data.length) continue;
    try {
      events.push({ event, data: JSON.parse(data.join("\n")) });
    } catch {
      // Skip malformed frames.
    }
  }
  return { events, rest };
}
