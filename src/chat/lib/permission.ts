/**
 * A bridge request's details (plain text it writes: "Agent: …", "Title: …")
 * may hold a message an agent wrote, which is markdown: a new chat's first
 * message, a message to another chat, an upload request's note. The message
 * is in the request's input whole, and in the details cut at 2000
 * characters. Split the details around it, so the dialog shows the bridge's
 * lines as text and the whole message as markdown; undefined when there is no
 * message or the details do not hold it.
 */
export function splitDetails(
  details: string,
  rawInput: unknown
): { before: string; message: string; after: string } | undefined {
  const message = (rawInput as { message?: unknown } | null | undefined)?.message;
  if (typeof message !== 'string' || !message.trim()) return undefined;
  // The details come trimmed (toolCallText), so a message that starts or ends
  // them has lost its outer whitespace there.
  for (const shown of [message.trim(), `${message.slice(0, 2000)}…`.trim()]) {
    const at = details.indexOf(shown);
    if (at >= 0) return { before: details.slice(0, at).trimEnd(), message, after: details.slice(at + shown.length).trimStart() };
  }
  return undefined;
}
