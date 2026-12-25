import { BadRequestException, Body, Controller, Get, Logger, NotFoundException, OnModuleInit, Param, Post, Put } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { recordDocumentIndexing } from '../../../libs/common/src/metrics';
import { database, embedMany, vectorLiteral } from '../../../libs/common/src/search';
import { withSpan } from '../../../libs/common/src/tracing';

type DocumentInput = { content?: string; metadata?: Record<string, unknown> };
const CHUNK_SIZE = 1200;
const CHUNK_OVERLAP = 160;

@Controller()
export class IngestController implements OnModuleInit {
  private readonly logger = new Logger(IngestController.name);

  async onModuleInit(): Promise<void> {
    await database().query(`
      CREATE TABLE IF NOT EXISTS document_chunks (
        id uuid PRIMARY KEY,
        document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        chunk_index integer NOT NULL,
        content text NOT NULL,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        embedding vector(1536) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (document_id, chunk_index)
      )
    `);
    await database().query('CREATE INDEX IF NOT EXISTS document_chunks_metadata_idx ON document_chunks USING gin (metadata)');
    await database().query('CREATE INDEX IF NOT EXISTS document_chunks_embedding_idx ON document_chunks USING hnsw (embedding vector_cosine_ops)');
    // Preserve documents created before chunk indexing by treating each as one initial chunk.
    await database().query(`
      INSERT INTO document_chunks (id, document_id, chunk_index, content, metadata, embedding)
      SELECT gen_random_uuid(), d.id, 0, d.content, d.metadata, d.embedding
      FROM documents d
      WHERE d.embedding IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM document_chunks c WHERE c.document_id = d.id)
    `);
  }

  @Get('documents')
  async list() {
    return withSpan('documents.list', {}, async (span) => {
      const result = await database().query(
        `SELECT d.id, d.metadata, d.created_at AS "createdAt", count(c.id)::integer AS "chunkCount"
       FROM documents d LEFT JOIN document_chunks c ON c.document_id = d.id
       GROUP BY d.id ORDER BY d.created_at DESC`,
      );
      span.setAttribute('documents.count', result.rowCount ?? result.rows.length);
      return { documents: result.rows };
    });
  }

  @Get('documents/:id')
  async get(@Param('id') id: string) {
    return withSpan('documents.get', {}, async (span) => {
      const result = await database().query(
        'SELECT id, content, metadata FROM documents WHERE id = $1',
        [id],
      );
      if (!result.rowCount) throw new NotFoundException('Document not found');
      span.setAttribute('document.id', id);
      span.setAttribute('document.content_characters', result.rows[0].content.length);
      return result.rows[0];
    });
  }

  @Post('documents')
  async create(@Body() input: DocumentInput) {
    return withSpan('document.create', {
      'document.content_characters': input.content?.length ?? 0,
      'document.metadata_key_count': Object.keys(input.metadata ?? {}).length,
    }, async (span) => {
      const content = this.requiredContent(input.content);
      const metadata = input.metadata ?? {};
      const chunks = this.chunk(content);
      span.setAttribute('document.chunk_count', chunks.length);
      const embeddings = await embedMany(chunks);
      const id = randomUUID();
      const client = await database().connect();
      try {
        await withSpan('document.database.transaction', { 'document.operation': 'create' }, async () => {
          await client.query('BEGIN');
          await client.query(
            'INSERT INTO documents (id, content, metadata, embedding) VALUES ($1, $2, $3::jsonb, NULL)',
            [id, content, JSON.stringify(metadata)],
          );
          await this.insertChunks(client, id, chunks, metadata, embeddings);
          await client.query('COMMIT');
        });
        span.setAttribute('document.id', id);
        recordDocumentIndexing('create', chunks.length);
        this.logger.log(JSON.stringify({
          event: 'document.indexed',
          operation: 'create',
          documentId: id,
          contentCharacters: content.length,
          metadataKeyCount: Object.keys(metadata).length,
          chunkCount: chunks.length,
        }));
        return { id, status: 'indexed', chunks: chunks.length };
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    });
  }

  @Put('documents/:id')
  async update(@Param('id') id: string, @Body() input: DocumentInput) {
    return withSpan('document.update', {
      'document.id': id,
      'document.content_characters': input.content?.length ?? 0,
      'document.metadata_key_count': Object.keys(input.metadata ?? {}).length,
    }, async (span) => {
      const content = this.requiredContent(input.content);
      const chunks = this.chunk(content);
      span.setAttribute('document.chunk_count', chunks.length);
      const embeddings = await embedMany(chunks);
      const client = await database().connect();
      try {
        await withSpan('document.database.transaction', { 'document.operation': 'update' }, async () => {
          await client.query('BEGIN');
          const existing = await client.query('SELECT metadata FROM documents WHERE id = $1 FOR UPDATE', [id]);
          if (!existing.rowCount) throw new NotFoundException('Document not found');
          const metadata = input.metadata ?? existing.rows[0].metadata ?? {};
          await client.query(
            'UPDATE documents SET content = $2, metadata = $3::jsonb WHERE id = $1',
            [id, content, JSON.stringify(metadata)],
          );
          await client.query('DELETE FROM document_chunks WHERE document_id = $1', [id]);
          await this.insertChunks(client, id, chunks, metadata, embeddings);
          await client.query('COMMIT');
        });
        recordDocumentIndexing('update', chunks.length);
        this.logger.log(JSON.stringify({
          event: 'document.indexed',
          operation: 'update',
          documentId: id,
          contentCharacters: content.length,
          metadataKeyCount: Object.keys(input.metadata ?? {}).length,
          chunkCount: chunks.length,
        }));
        return { id, status: 'updated', chunks: chunks.length };
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    });
  }

  private requiredContent(content?: string): string {
    const value = content?.trim();
    if (!value) throw new BadRequestException('content is required');
    return value;
  }

  private chunk(content: string): string[] {
    const chunks: string[] = [];
    let start = 0;
    while (start < content.length) {
      let end = Math.min(start + CHUNK_SIZE, content.length);
      if (end < content.length) {
        const boundary = content.lastIndexOf(' ', end);
        if (boundary > start + CHUNK_SIZE * 0.6) end = boundary;
      }
      const value = content.slice(start, end).trim();
      if (value) chunks.push(value);
      if (end >= content.length) break;
      start = Math.max(start + 1, end - CHUNK_OVERLAP);
    }
    return chunks;
  }

  private async insertChunks(
    client: PoolClient,
    documentId: string,
    chunks: string[],
    metadata: Record<string, unknown>,
    embeddings: number[][],
  ): Promise<void> {
    await withSpan('document.chunks.persist', {
      'document.id': documentId,
      'document.chunk_count': chunks.length,
    }, async () => {
      for (let index = 0; index < chunks.length; index += 1) {
        await client.query(
          'INSERT INTO document_chunks (id, document_id, chunk_index, content, metadata, embedding) VALUES ($1, $2, $3, $4, $5::jsonb, $6::vector)',
          [randomUUID(), documentId, index, chunks[index], JSON.stringify(metadata), vectorLiteral(embeddings[index])],
        );
      }
    });
  }
}
