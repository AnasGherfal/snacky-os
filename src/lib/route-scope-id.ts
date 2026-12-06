/** PostgreSQL uuid primary keys are opaque 128-bit identifiers. Historic
 * imports/rescheduled stops may not carry an RFC-generated version nibble.
 * Validate canonical hex syntax, not a generator version. This is NOT
 * authorization: callers must still check the route, stop and assignee. */
export function isRouteScopeId(value: unknown): boolean {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) &&
    value !== "00000000-0000-0000-0000-000000000000";
}
