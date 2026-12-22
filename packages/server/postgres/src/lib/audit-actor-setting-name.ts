import { AUDIT_ACTOR_SETTING } from "@dads-framework/core/audit-actor";

/** The session setting a pool stamps when the application names none. */
export const DEFAULT_AUDIT_ACTOR_SETTING_NAME = AUDIT_ACTOR_SETTING;

const TWO_PART_SETTING_NAME = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;

/**
 * Returns `name` when it is a lowercase two-part custom setting such as
 * `acme.audit_actor`, and throws otherwise. Postgres accepts custom settings
 * only with a prefix; a bare name would address one of the server's own.
 */
export function checkedAuditActorSettingName(name: string): string {
  if (!TWO_PART_SETTING_NAME.test(name)) {
    throw new Error(
      `auditActorSettingName ${JSON.stringify(name)} must be a lowercase two-part Postgres setting, such as "acme.audit_actor".`,
    );
  }
  return name;
}
