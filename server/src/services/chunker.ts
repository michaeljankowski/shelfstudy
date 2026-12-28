// Splits extracted note text into passages small enough to retrieve one at a time.
// About 600 tokens per chunk (2,400 characters): big enough to hold a whole explanation,
// small enough that eight of them are a fraction of a class's notes. Consecutive chunks share a
// short overlap so a definition that straddles a boundary is whole in at least one of them.

export interface TextChunk {
  index: number;
  content: string;
}

export interface ChunkOptions {
  targetChars?: number;
  overlapChars?: number;
  maxChars?: number;
}

const SENTENCE_BREAK = /(?<=[.!?])\s+/;

// Breaks anything longer than maxChars on sentence boundaries, then on spaces, then anywhere.
function splitOversize(piece: string, maxChars: number): string[] {
  if (piece.length <= maxChars) return [piece];
  const sentences = piece.split(SENTENCE_BREAK);
  const out: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      if (current) out.push(current);
      current = '';
      for (let start = 0; start < sentence.length; start += maxChars) out.push(sentence.slice(start, start + maxChars));
    } else if (current && current.length + 1 + sentence.length > maxChars) {
      out.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) out.push(current);
  return out;
}

// The last overlapChars of the previous chunk, starting at a word boundary.
function overlapTail(previous: string, overlapChars: number): string {
  if (overlapChars <= 0 || previous.length <= overlapChars) return '';
  const tail = previous.slice(-overlapChars);
  const firstSpace = tail.search(/\s/);
  return firstSpace === -1 ? '' : tail.slice(firstSpace).trim();
}

export function chunkText(text: string, options: ChunkOptions = {}): TextChunk[] {
  const { targetChars = 2_400, overlapChars = 300, maxChars = 3_200 } = options;
  const trimmed = text.trim();
  if (!trimmed) return [];

  const paragraphs = (/\n\s*\n/.test(trimmed) ? trimmed.split(/\n\s*\n/) : trimmed.split('\n'))
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    // Leave room for the overlap prefix a piece may get when it starts a new chunk.
    .flatMap((paragraph) => splitOversize(paragraph, maxChars - overlapChars));

  const chunks: string[] = [];
  let current = '';
  for (const paragraph of paragraphs) {
    if (current && current.length + 2 + paragraph.length > targetChars) {
      chunks.push(current);
      const tail = overlapTail(current, overlapChars);
      current = tail ? `${tail}\n\n${paragraph}` : paragraph;
    } else {
      current = current ? `${current}\n\n${paragraph}` : paragraph;
    }
  }
  if (current) chunks.push(current);

  return chunks.map((content, index) => ({ index, content }));
}
