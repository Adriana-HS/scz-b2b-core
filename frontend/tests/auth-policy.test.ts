import { describe, expect, it } from "vitest";
import {
  accessState,
  parseContext,
  selectMembership,
  type DashboardContext,
} from "@/lib/auth-policy";

const orgA = "a0000000-0000-4000-8000-000000000000";
const orgB = "b0000000-0000-4000-8000-000000000000";
const context = (role: string, aal = "aal1") =>
  parseContext({
    aal,
    memberships: [
      { organization_id: orgA, organization_name: "Negocio Sintético", role },
    ],
  });

describe("acceso con roles de la BD y nivel MFA verificado", () => {
  it.each(["OWNER", "ADMIN"])("%s siempre debe completar MFA", (role) => {
    expect(accessState(context(role), false)).toBe("mfa");
    expect(accessState(context(role, "aal2"), false)).toBe("ready");
  });
  it.each(["STAFF", "AUDITOR"])(
    "%s conserva acceso sin MFA hasta optar por un factor",
    (role) => {
      expect(accessState(context(role), false)).toBe("ready");
      expect(accessState(context(role), true)).toBe("mfa");
      expect(accessState(context(role, "aal2"), true)).toBe("ready");
    },
  );
  it("un rol alto en otro negocio también exige MFA", () => {
    const value: DashboardContext = {
      aal: "aal1",
      memberships: [
        ...context("STAFF").memberships,
        {
          organization_id: orgB,
          organization_name: "Otro Sintético",
          role: "OWNER",
        },
      ],
    };
    expect(accessState(value, false)).toBe("mfa");
  });
  it("sin membresía no hay acceso al panel", () => {
    expect(accessState({ aal: "aal2", memberships: [] }, true)).toBe(
      "no-access",
    );
  });
  it("cookie/metadata no elevan el rol devuelto por la BD", () => {
    const value = parseContext({
      ...context("STAFF"),
      user_metadata: { role: "OWNER", aal: "aal2" },
    });
    expect(value).toEqual(context("STAFF"));
  });
  it.each([
    null,
    {},
    { aal: "aal3", memberships: [] },
    { aal: "aal1", memberships: [null] },
    {
      aal: "aal1",
      memberships: [
        { organization_id: "ajeno", organization_name: "A", role: "OWNER" },
      ],
    },
    {
      aal: "aal1",
      memberships: [
        { organization_id: orgA, organization_name: "A", role: "SUPERADMIN" },
      ],
    },
    {
      aal: "aal1",
      memberships: [
        { organization_id: orgA, organization_name: "", role: "OWNER" },
      ],
    },
  ])("contexto inesperado falla cerrado: %j", (value) =>
    expect(() => parseContext(value)).toThrow(),
  );
  it("una cookie de selección solo elige entre membresías actuales", () => {
    const value = context("AUDITOR");
    expect(selectMembership(value, orgA)?.role).toBe("AUDITOR");
    expect(selectMembership(value, orgB)?.organization_id).toBe(orgA);
    expect(selectMembership({ aal: "aal1", memberships: [] }, orgA)).toBeNull();
  });
});
