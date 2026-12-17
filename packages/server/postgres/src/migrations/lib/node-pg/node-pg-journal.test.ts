import { describe, expect, it } from "vitest";
import {
  DEFAULT_NODE_PG_JOURNAL_CONFIG,
  NODE_PG_APPLIED_TABLE,
  NODE_PG_CHECKSUM_STAGING_TABLE,
  NODE_PG_CHECKSUM_TABLE,
  NODE_PG_GRAPH_PROTOCOL,
  NODE_PG_JOURNAL_SCHEMA,
  resolveNodePgJournalConfig,
} from "./node-pg-journal.js";

describe("resolveNodePgJournalConfig", () => {
  it("returns the dads_* defaults when no config is provided", () => {
    expect(resolveNodePgJournalConfig()).toEqual(DEFAULT_NODE_PG_JOURNAL_CONFIG);
    expect(resolveNodePgJournalConfig(undefined)).toEqual({
      journalSchema: NODE_PG_JOURNAL_SCHEMA,
      appliedTable: NODE_PG_APPLIED_TABLE,
      checksumTable: NODE_PG_CHECKSUM_TABLE,
      stagingTable: NODE_PG_CHECKSUM_STAGING_TABLE,
      protocolMarker: NODE_PG_GRAPH_PROTOCOL,
      checksumTriggerName: `${NODE_PG_CHECKSUM_TABLE}_on_apply`,
    });
  });

  it("supports custom journal schema, tables, protocol marker, and derives the trigger name", () => {
    expect(
      resolveNodePgJournalConfig({
        journalSchema: "command_migration",
        appliedTable: "command_node_pg_migrations",
        checksumTable: "command_node_pg_checksums",
        stagingTable: "command_node_pg_checksum_staging",
        protocolMarker: "__command_dependency_migration_graph_v1__",
      }),
    ).toEqual({
      journalSchema: "command_migration",
      appliedTable: "command_node_pg_migrations",
      checksumTable: "command_node_pg_checksums",
      stagingTable: "command_node_pg_checksum_staging",
      protocolMarker: "__command_dependency_migration_graph_v1__",
      checksumTriggerName: "command_node_pg_checksums_on_apply",
    });
  });

  it("allows overriding checksumTriggerName explicitly", () => {
    const resolved = resolveNodePgJournalConfig({
      journalSchema: "command_migration",
      checksumTable: "command_node_pg_checksums",
      checksumTriggerName: "custom_checksum_trigger",
    });
    expect(resolved.checksumTriggerName).toBe("custom_checksum_trigger");
  });

  it("rejects invalid PostgreSQL identifiers to prevent SQL injection", () => {
    expect(() => resolveNodePgJournalConfig({ journalSchema: 'bad"; DROP TABLE users; --' })).toThrow(
      /Invalid PostgreSQL identifier for journalSchema/,
    );
    expect(() => resolveNodePgJournalConfig({ appliedTable: "123_starts_with_digit" })).toThrow(
      /Invalid PostgreSQL identifier for appliedTable/,
    );
    expect(() => resolveNodePgJournalConfig({ checksumTable: "has-hyphen" })).toThrow(
      /Invalid PostgreSQL identifier for checksumTable/,
    );
    expect(() => resolveNodePgJournalConfig({ stagingTable: "a".repeat(64) })).toThrow(
      /Invalid PostgreSQL identifier for stagingTable/,
    );
    expect(() => resolveNodePgJournalConfig({ checksumTriggerName: "bad trigger" })).toThrow(
      /Invalid PostgreSQL identifier for checksumTriggerName/,
    );
  });

  it("rejects invalid protocol markers and colliding table names", () => {
    expect(() => resolveNodePgJournalConfig({ protocolMarker: "" })).toThrow(/Invalid protocolMarker/);
    expect(() => resolveNodePgJournalConfig({ protocolMarker: "a".repeat(256) })).toThrow(/Invalid protocolMarker/);
    expect(() => resolveNodePgJournalConfig({ protocolMarker: "bad\0marker" })).toThrow(/Invalid protocolMarker/);
    expect(() =>
      resolveNodePgJournalConfig({
        appliedTable: "same_table",
        checksumTable: "same_table",
      }),
    ).toThrow(/must all be distinct/);
  });
});
