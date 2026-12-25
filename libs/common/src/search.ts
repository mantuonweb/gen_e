import OpenAI from 'openai';
import { Pool } from 'pg';

let pool: Pool | undefined;
let openai: OpenAI | undefined;
export function database(): Pool {
  if (!pool) pool = new Pool({ connectionString: process.env.DATABASE_URL });
  return pool;
}

export async function embed(text: string): Promise<number[]> {
  const [embedding] = await embedMany([text]);
  return embedding;
}

export async function embedMany(texts: string[]): Promise<number[][]> {
  if (!texts.length) return [];
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is required by the ingest and search services');
  openai ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const result = await openai.embeddings.create({
    model: process.env.EMBEDDING_MODEL ?? 'text-embedding-3-small',
    input: texts,
    dimensions: 1536,
  });
  const embeddings = result.data.sort((a, b) => a.index - b.index).map((item) => item.embedding);
  if (embeddings.length !== texts.length || embeddings.some((embedding) => embedding.length !== 1536)) {
    throw new Error('Expected one 1536-dimensional embedding per input text');
  }
  return embeddings;
}

export function vectorLiteral(values: number[]) { return `[${values.join(',')}]`; }
