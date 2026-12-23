/** A run cut off by a restart keeps what makes a personal article private. Needs DATABASE_URL. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { sql } from 'drizzle-orm';

const skip = !process.env.DATABASE_URL && 'needs DATABASE_URL';

test('claiming an interrupted personal run gives back its answers and that it is personal', { skip }, async () => {
  const { getDb, schema } = await import('../db/index.js');
  const { createPipelineRun, claimPipelineRunRetry, countRunsToday } = await import('../data/pipeline-runs.js');
  const db = getDb();
  after(() => db.$client?.end());
  const [owner] = await db.insert(schema.users).values({}).returning();
  const testimony = [{ question: 'What did Derek do?', answer: 'Drove 4 hours' }];
  const id = crypto.randomUUID();
  try {
    await createPipelineRun({ id, ownerUserId: owner.id, claimText: 'Derek is a simp', personal: true, testimony });
    const claimed = await claimPipelineRunRetry(id);
    assert.equal(claimed.personal, true);
    assert.deepEqual(claimed.testimony, testimony);
    assert.ok((await countRunsToday()) >= 1);
  } finally {
    await db.execute(sql`DELETE FROM users WHERE id = ${owner.id}`);
  }
});
