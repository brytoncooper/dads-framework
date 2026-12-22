/** Rows one retention `DELETE` removes at most, keeping each statement's locks and WAL bounded. */
export const DEFAULT_AUDIT_PRUNE_BATCH_SIZE = 5_000;

/** Statements one sweep issues at most. Anything left over waits for the next run. */
export const DEFAULT_AUDIT_PRUNE_MAX_BATCHES = 10_000;

export type PruneBatchOptions = {
  readonly batchSize?: number;
  readonly maxBatches?: number;
};

function requirePositiveSafeInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive safe integer, got ${value}`);
  }
}

/**
 * Runs `deleteBatch` until it removes anything other than a full batch, or
 * `maxBatches` is reached, and returns the total number of rows removed.
 */
export async function deleteInBatches(
  deleteBatch: (limit: number) => Promise<number>,
  options: PruneBatchOptions = {},
): Promise<number> {
  const { batchSize = DEFAULT_AUDIT_PRUNE_BATCH_SIZE, maxBatches = DEFAULT_AUDIT_PRUNE_MAX_BATCHES } = options;
  requirePositiveSafeInteger("batchSize", batchSize);
  requirePositiveSafeInteger("maxBatches", maxBatches);

  let total = 0;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    const deleted = await deleteBatch(batchSize);
    total += deleted;
    if (deleted !== batchSize) break;
  }
  return total;
}
