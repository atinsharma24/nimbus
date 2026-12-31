/** Explicit opt-in; no providers and no fallback to an inherited DATABASE_URL. */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
const target = process.env['NIMBUS_TEST_DATABASE_URL'];
if (process.env['NIMBUS_TEST_PGVECTOR'] !== '1' || !target) throw new Error('Disposable DB opt-in required');
const url = new URL(target);
if (url.hostname !== '127.0.0.1' || url.port !== '55439' || url.pathname !== '/nimbus_demo') throw new Error('Only the dedicated disposable DB target is permitted');
process.env['DATABASE_URL'] = target;
const { sql, db, createDocument, claimDocumentReindex, publishDocumentChunks, getDocumentWithChunkCount, getDocumentById, deleteDocument, findSimilarChunks, findChunksByFullText, documentsWithIndexedContent, getQueryStats, createCollection, addDocumentToCollection, getCollectionDocuments, deleteCollection, createQueryLog } = await import('@nimbus/db');
const ids: string[] = [];
const embedding = [1, ...Array(1535).fill(0)];
async function document() {
  const id=randomUUID(); ids.push(id);
  const result=await createDocument({ id,filename:'invented integration.txt',mimeType:'text/plain',status:'indexed' });
  expect(result.ok).toBe(true); return id;
}
const row=(documentId:string,id=randomUUID(),content='Invented blue kite')=>({id,documentId,content,chunkIndex:0,embedding,parentChunkId:null});
afterAll(async()=>{for(const id of ids) await deleteDocument(id);});
describe('real disposable pgvector atomic publication',()=>{
  it('allows exactly one concurrent reindex claim',async()=>{
    const id=await document();
    const results=await Promise.all([claimDocumentReindex(id),claimDocumentReindex(id)]);
    expect(results.filter(r=>r.ok&&r.value)).toHaveLength(1);
    expect((await publishDocumentChunks(id,[row(id)])).ok).toBe(true);
  });
  it('rolls back deleted old chunks when a replacement insert fails, then publishes successfully',async()=>{
    const id=await document(), other=await document();
    const original=row(id), collision=row(other);
    await claimDocumentReindex(id); expect((await publishDocumentChunks(id,[original])).ok).toBe(true);
    await claimDocumentReindex(other); expect((await publishDocumentChunks(other,[collision])).ok).toBe(true);
    await claimDocumentReindex(id);
    expect((await publishDocumentChunks(id,[row(id,collision.id)])).ok).toBe(false);
    const count=await getDocumentWithChunkCount(id); expect(count.ok&&count.value?.chunkCount).toBe(1);
    const state=await getDocumentById(id); expect(state.ok&&state.value?.status).toBe('processing');
    const dense=await findSimilarChunks(embedding,20); expect(dense.ok&&dense.value.some(c=>c.id===original.id)).toBe(true);
    const full=await findChunksByFullText('blue kite',20); expect(full.ok&&full.value.some(c=>c.id===original.id)).toBe(true);
    const replacement=row(id,randomUUID(),'Invented green kite');
    expect((await publishDocumentChunks(id,[replacement])).ok).toBe(true);
    const after=await findSimilarChunks(embedding,20);
    expect(after.ok&&after.value.some(c=>c.id===original.id)).toBe(false);
    expect(after.ok&&after.value.some(c=>c.id===replacement.id)).toBe(true);
  });
  it('rolls back chunks when the final indexed status update fails',async()=>{
    const id=await document(), original=row(id);
    await claimDocumentReindex(id); expect((await publishDocumentChunks(id,[original])).ok).toBe(true);
    await claimDocumentReindex(id);
    const name='nimbus_test_'+id.replaceAll('-','');
    await db.execute(sql.raw(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic status failure'; END; $$`));
    try {
      await db.execute(sql.raw(`CREATE TRIGGER ${name} BEFORE UPDATE ON documents FOR EACH ROW WHEN (NEW.id = '${id}'::uuid AND NEW.status = 'indexed') EXECUTE FUNCTION ${name}()`));
      expect((await publishDocumentChunks(id,[row(id)])).ok).toBe(false);
      const found=await findSimilarChunks(embedding,20);
      expect(found.ok&&found.value.some(c=>c.id===original.id)).toBe(true);
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${name} ON documents`));
      await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${name}()`));
    }
  });
  it('returns real Dates and accurate hasIndexedContent across raw SQL repository queries',async()=>{
    const indexedId=await document(), emptyId=await document();
    await claimDocumentReindex(indexedId); expect((await publishDocumentChunks(indexedId,[row(indexedId)])).ok).toBe(true);
    const listed=await documentsWithIndexedContent();
    expect(listed.ok).toBe(true);
    if(listed.ok){
      expect(listed.value.find(d=>d.id===indexedId)?.hasIndexedContent).toBe(true);
      expect(listed.value.find(d=>d.id===emptyId)?.hasIndexedContent).toBe(false);
    }
    const col=await createCollection({ name:'Integration test collection' });
    expect(col.ok).toBe(true);
    if(col.ok){
      try {
        await addDocumentToCollection(col.value.id, indexedId);
        const colDocs=await getCollectionDocuments(col.value.id);
        expect(colDocs.ok).toBe(true);
        if(colDocs.ok){
          expect(colDocs.value[0]?.createdAt).toBeInstanceOf(Date);
          expect(Number.isNaN(colDocs.value[0]?.createdAt.getTime())).toBe(false);
        }
      } finally { await deleteCollection(col.value.id); }
    }
    const log=await createQueryLog({ query:'integration date test', latencyMs:42, citationCount:1 });
    expect(log.ok).toBe(true);
    try {
      const stats=await getQueryStats();
      expect(stats.ok).toBe(true);
      if(stats.ok){
        expect(stats.value.recentQueries[0]?.createdAt).toBeInstanceOf(Date);
        expect(Number.isNaN(stats.value.recentQueries[0]?.createdAt.getTime())).toBe(false);
      }
    } finally {
      if(log.ok) await db.execute(sql.raw(`DELETE FROM query_logs WHERE id = '${log.value.id}'::uuid`));
    }
  });

});
