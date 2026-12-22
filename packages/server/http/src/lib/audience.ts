/**
 * Who a route or an MCP tool set is meant for, as a tag the application
 * defines. `"platform-staff"` is the one name the kit suggests, for surfaces
 * only the people operating the platform may see; any other string is as good.
 */
export type Audience = "platform-staff" | (string & Record<never, never>);

/** One audience, or several of which the caller needs any one. */
export type AudienceRequirement = Audience | readonly Audience[];

/**
 * Whether a caller holding `held` is in the required audience. No requirement
 * admits everyone; an empty list admits no one.
 */
export function isInAudience(
  required: AudienceRequirement | undefined,
  held: readonly Audience[] | undefined,
): boolean {
  if (required === undefined) return true;
  const accepted = typeof required === "string" ? [required] : required;
  return accepted.some((audience) => held?.includes(audience) === true);
}
