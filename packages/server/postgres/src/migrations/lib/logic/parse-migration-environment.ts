import { z } from "zod";
import { resolveNodePgJournalConfig, type NodePgJournalConfig } from "../node-pg/node-pg-journal.js";

const optionalNonEmptyString = z.string().min(1).optional();

const migrationEnvironmentSchema = z
  .object({
    DATABASE_URL: z.string().min(1),
    WORKSPACE_ROOT: z.string().min(1).default("."),
    DADS_MIGRATION_JOURNAL_SCHEMA: optionalNonEmptyString,
    DADS_MIGRATION_APPLIED_TABLE: optionalNonEmptyString,
    DADS_MIGRATION_CHECKSUM_TABLE: optionalNonEmptyString,
    DADS_MIGRATION_STAGING_TABLE: optionalNonEmptyString,
    DADS_MIGRATION_PROTOCOL_MARKER: optionalNonEmptyString,
    DADS_MIGRATION_CHECKSUM_TRIGGER: optionalNonEmptyString,
  })
  .transform((environment) => {
    const journal: NodePgJournalConfig = {
      ...(environment.DADS_MIGRATION_JOURNAL_SCHEMA === undefined
        ? {}
        : { journalSchema: environment.DADS_MIGRATION_JOURNAL_SCHEMA }),
      ...(environment.DADS_MIGRATION_APPLIED_TABLE === undefined
        ? {}
        : { appliedTable: environment.DADS_MIGRATION_APPLIED_TABLE }),
      ...(environment.DADS_MIGRATION_CHECKSUM_TABLE === undefined
        ? {}
        : { checksumTable: environment.DADS_MIGRATION_CHECKSUM_TABLE }),
      ...(environment.DADS_MIGRATION_STAGING_TABLE === undefined
        ? {}
        : { stagingTable: environment.DADS_MIGRATION_STAGING_TABLE }),
      ...(environment.DADS_MIGRATION_PROTOCOL_MARKER === undefined
        ? {}
        : { protocolMarker: environment.DADS_MIGRATION_PROTOCOL_MARKER }),
      ...(environment.DADS_MIGRATION_CHECKSUM_TRIGGER === undefined
        ? {}
        : { checksumTriggerName: environment.DADS_MIGRATION_CHECKSUM_TRIGGER }),
    };
    const hasJournalOverride = Object.keys(journal).length > 0;
    if (hasJournalOverride) {
      resolveNodePgJournalConfig(journal);
    }
    return {
      databaseUrl: environment.DATABASE_URL,
      workspaceRoot: environment.WORKSPACE_ROOT,
      ...(hasJournalOverride ? { journal } : {}),
    };
  });

export type MigrationEnvironment = {
  readonly databaseUrl: string;
  readonly workspaceRoot: string;
  readonly journal?: NodePgJournalConfig;
};

/** Parses the complete environment contract needed by the migration process. */
export function parseMigrationEnvironment(input: unknown): MigrationEnvironment {
  return migrationEnvironmentSchema.parse(input);
}
