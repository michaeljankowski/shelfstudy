import OpenAI from 'openai';

export const EMBEDDING_MODEL = 'text-embedding-3-small';   // 1536 dimensions, matches note_chunks.embedding
const MAX_BATCH = 96;

// Off unless ENABLE_EMBEDDINGS=true, so a deploy without the setting never makes paid embedding calls.
export function embeddingsEnabled(): boolean {
  return process.env.ENABLE_EMBEDDINGS === 'true';
}

let client: OpenAI | null = null;

// Returns one vector per input, in order.
export async function embedTexts(texts: string[]): Promise<number[][]> {
  client ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += MAX_BATCH) {
    const response = await client.embeddings.create({ model: EMBEDDING_MODEL, input: texts.slice(start, start + MAX_BATCH) });
    vectors.push(...response.data.sort((a, b) => a.index - b.index).map((item) => item.embedding));
  }
  return vectors;
}

// How pgvector reads a vector through PostgREST.
export const toVectorLiteral = (vector: number[]) => `[${vector.join(',')}]`;
