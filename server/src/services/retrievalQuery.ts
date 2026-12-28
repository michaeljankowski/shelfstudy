// Pure query-building and context-formatting for chunk retrieval. No database access, so tests and
// the retrieval eval can import it without Supabase credentials.

export interface RetrievedChunk {
  id: number;
  noteId: number;
  chunkIndex: number;
  content: string;
  score: number;
}

// What the model gets per message: about 6,000 tokens of the best passages instead of every note.
export const RETRIEVAL_LIMIT = 8;
export const MAX_RETRIEVED_CONTEXT_CHARACTERS = 24_000;
// Cosine similarity below this is treated as unrelated and dropped before merging. A starting
// point for text-embedding-3-small, where unrelated text usually scores under 0.2; tune it with
// the retrieval eval's hybrid mode, not by feel.
export const MIN_VECTOR_SIMILARITY = 0.2;
const MAX_QUERY_TERMS = 24;

const STOP_WORDS = new Set([
  'about', 'after', 'again', 'also', 'answer', 'class', 'could', 'does', 'explain', 'from', 'have',
  'into', 'notes', 'question', 'should', 'study', 'summarize', 'that', 'their', 'these', 'they',
  'this', 'what', 'when', 'where', 'which', 'with', 'would', 'your', 'tell', 'give', 'show', 'make',
  'and', 'the', 'for', 'are', 'was', 'were', 'not', 'but', 'you', 'can', 'how', 'why', 'who', 'its',
  'has', 'had', 'any', 'all', 'our', 'out', 'use', 'used', 'using', 'than', 'then', 'them', 'there',
  'here', 'been', 'being', 'will', 'just', 'like', 'more', 'most', 'some', 'such', 'only', 'over',
  'very', 'much', 'between', 'mean', 'means',
]);

// Terms from the parts, most important part first, joined with OR for to_tsquery. Letters and digits
// only, so nothing the student types can be read as tsquery syntax. Postgres stems the terms and
// drops its own stop words.
export function buildTsQuery(parts: Array<string | undefined>, maxTerms = MAX_QUERY_TERMS): string | null {
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    for (const term of (part ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? []) {
      if (term.length < 3 || STOP_WORDS.has(term) || seen.has(term)) continue;
      seen.add(term);
      terms.push(term);
      if (terms.length >= maxTerms) return terms.join(' | ');
    }
  }
  return terms.length ? terms.join(' | ') : null;
}

// Best chunks first, cut off at the character budget. Each chunk says which note it came from,
// so the model can cite it and the student can find it.
export function buildChunkContext(chunks: RetrievedChunk[], filenames: Map<number, string | null>, maxChars = MAX_RETRIEVED_CONTEXT_CHARACTERS): string {
  const parts: string[] = [];
  let remaining = maxChars;
  for (const chunk of chunks) {
    const header = `[Source: ${filenames.get(chunk.noteId) ?? 'Untitled'}, part ${chunk.chunkIndex + 1}]\n`;
    const room = remaining - header.length;
    if (room <= 0) break;
    const body = chunk.content.slice(0, room);
    parts.push(`${header}${body}`);
    remaining -= header.length + body.length;
  }
  return parts.join('\n\n---\n\n');
}


// Reciprocal rank fusion: merges ranked lists (keyword, embedding) without comparing their scores,
// which are on unrelated scales. A chunk scores 1/(60 + rank) in each list it appears in; the
// constant 60 is the value from the original paper and keeps one list's top hit from dominating.
export function fuseRankings(lists: RetrievedChunk[][], limit: number, constant = 60): RetrievedChunk[] {
  const fused = new Map<number, { chunk: RetrievedChunk; score: number }>();
  for (const list of lists) {
    list.forEach((chunk, rank) => {
      const entry = fused.get(chunk.id) ?? { chunk, score: 0 };
      entry.score += 1 / (constant + rank + 1);
      fused.set(chunk.id, entry);
    });
  }
  return [...fused.values()]
    .sort((a, b) => b.score - a.score || a.chunk.noteId - b.chunk.noteId || a.chunk.chunkIndex - b.chunk.chunkIndex)
    .slice(0, limit)
    .map(({ chunk, score }) => ({ ...chunk, score }));
}
