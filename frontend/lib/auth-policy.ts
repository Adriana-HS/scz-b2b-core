export const ROLES = ["OWNER", "ADMIN", "STAFF", "AUDITOR"] as const;
export type Role = (typeof ROLES)[number];
export interface Membership {
  organization_id: string;
  organization_name: string;
  role: Role;
}
export interface DashboardContext {
  aal: "aal1" | "aal2";
  memberships: readonly Membership[];
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function parseContext(value: unknown): DashboardContext {
  if (
    !record(value) ||
    !["aal1", "aal2"].includes(String(value.aal)) ||
    !Array.isArray(value.memberships)
  )
    throw new Error("Contexto no válido");
  const memberships = value.memberships.map((row: unknown): Membership => {
    if (
      !record(row) ||
      typeof row.organization_id !== "string" ||
      !UUID.test(row.organization_id) ||
      typeof row.organization_name !== "string" ||
      !row.organization_name.length ||
      Array.from(row.organization_name).length > 200 ||
      typeof row.role !== "string" ||
      !ROLES.includes(row.role as Role)
    )
      throw new Error("Contexto no válido");
    return {
      organization_id: row.organization_id,
      organization_name: row.organization_name,
      role: row.role as Role,
    };
  });
  return { aal: value.aal as DashboardContext["aal"], memberships };
}

export function accessState(
  context: DashboardContext,
  verifiedFactor: boolean,
): "ready" | "mfa" | "no-access" {
  if (!context.memberships.length) return "no-access";
  if (
    context.aal !== "aal2" &&
    (verifiedFactor ||
      context.memberships.some((m) => m.role === "OWNER" || m.role === "ADMIN"))
  )
    return "mfa";
  return "ready";
}

export function selectMembership(
  context: DashboardContext,
  selected: string | undefined,
): Membership | null {
  return (
    context.memberships.find((m) => m.organization_id === selected) ??
    context.memberships[0] ??
    null
  );
}

export const ROLE_LABELS: Record<Role, string> = {
  OWNER: "Titular",
  ADMIN: "Administración",
  STAFF: "Personal",
  AUDITOR: "Auditoría",
};
