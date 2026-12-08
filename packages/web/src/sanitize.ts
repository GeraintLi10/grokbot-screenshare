/**
 * Real-time prosody & tone tag sanitizer for live subtitles.
 * Strips XML/HTML-style prosody tags (<soft>, </lower-pitch>, etc.),
 * incomplete trailing streaming tags (<lo, </lower-, [pa),
 * and bracketed stage/tone cues ([pause], [sigh], [exhale], [轻笑], etc.).
 */
export function sanitizeSubtitleText(rawText: string): string {
  if (!rawText) return "";
  let text = String(rawText);
  // 1. Strip complete XML/HTML-style prosody/tone tags
  text = text.replace(/<\/?[a-zA-Z][a-zA-Z0-9_-]*(?:\s+[^>]*)?>/g, "");
  // 2. Streaming safety: strip incomplete trailing tag or cue
  text = text.replace(/<[a-zA-Z/_-]*$/g, "");
  text = text.replace(/\[[^\]]*$/g, "");
  // 3. Strip bracketed stage/tone cues
  text = text.replace(/\[[^\]]{1,24}\]/g, "");
  // 4. Normalize whitespace and tidy spaces before punctuation
  text = text.replace(/[ \t]{2,}/g, " ");
  text = text.replace(/\s+([,.;!?，。！？、])/g, "$1");
  return text.trim();
}
