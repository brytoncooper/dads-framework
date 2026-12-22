import { inArray, lt } from "drizzle-orm";
import type { DrizzleHandle } from "@dads-framework/postgres";
import { requestLog } from "../generated-tables/request-log.tables.js";
import type { RequestLogWriter } from "./request-log-writer.interface.js";
import { deleteInBatches, type PruneBatchOptions } from "./delete-in-batches.js";

/** Drizzle adapter for the `request_log` retention sweep. */
export class DrizzleRequestLogWriter implements RequestLogWriter {
  constructor(private readonly db: DrizzleHandle) {}

  async deleteRecordedBefore(cutoff: Date, options?: PruneBatchOptions): Promise<number> {
    return deleteInBatches(async (limit) => {
      const batch = this.db
        .select({ requestId: requestLog.requestId })
        .from(requestLog)
        .where(lt(requestLog.recordedAt, cutoff))
        .orderBy(requestLog.recordedAt)
        .limit(limit);
      const deleted = await this.db
        .delete(requestLog)
        .where(inArray(requestLog.requestId, batch))
        .returning({ requestId: requestLog.requestId });
      return deleted.length;
    }, options);
  }
}
