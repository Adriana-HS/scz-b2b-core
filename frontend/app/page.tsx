import Link from "next/link";
import { cookies } from "next/headers";
import { Brand } from "@/components/auth-frame";
import { LogoutForm } from "@/components/auth-forms";
import { selectOrganization } from "./actions";
import { ROLE_LABELS, selectMembership } from "@/lib/auth-policy";
import { readConfig } from "@/lib/config";
import { organizationCookieName } from "@/lib/security";
import { dashboardSession, loadSession } from "@/lib/session";

export default async function HomePage() {
  const session = dashboardSession(await loadSession());
  const cookieName = organizationCookieName(readConfig(process.env).origin);
  const membership = selectMembership(
    session.context,
    (await cookies()).get(cookieName)?.value,
  )!;
  const verified = session.context.aal === "aal2";
  return (
    <div className="workspace">
      <aside className="sidebar">
        <Brand />
        <div className="sidebar-caption">ESPACIO DE TRABAJO</div>
        <nav aria-label="Navegación principal">
          <Link className="nav-item active" href="/" aria-current="page">
            <span aria-hidden="true">▦</span> Inicio
          </Link>
          <a className="nav-item" href="#my-access">
            <span aria-hidden="true">◇</span> Mi acceso
          </a>
        </nav>
        <div className="sidebar-bottom">
          <span className="status-dot" /> Sesión verificada
        </div>
      </aside>
      <div className="workspace-main">
        <header className="workspace-header">
          <div>
            <span className="eyebrow dark">PANEL DEL NEGOCIO</span>
            <strong>{membership.organization_name}</strong>
          </div>
          <LogoutForm />
        </header>
        <main className="dashboard-main">
          <div className="page-heading">
            <div>
              <span className="eyebrow dark">TU ESPACIO DE TRABAJO</span>
              <h1>
                Todo empieza
                <br />
                con un buen acceso.
              </h1>
              <p>
                Hola. Este es el espacio que tu negocio tiene preparado para ti.
              </p>
            </div>
            <div className="access-stamp">
              <span className="status-dot" /> Conectado de forma segura
            </div>
          </div>
          <section className="summary-grid" aria-label="Resumen de acceso">
            <article className="summary-card">
              <span>Tu rol en este negocio</span>
              <strong>{ROLE_LABELS[membership.role]}</strong>
              <small className="role-code">{membership.role}</small>
            </article>
            <article className="summary-card">
              <span>Negocios vinculados</span>
              <strong>
                {session.context.memberships.length.toString().padStart(2, "0")}
              </strong>
              <small>Asignados a tu cuenta</small>
            </article>
            <article className="summary-card">
              <span>Verificación de acceso</span>
              <strong>{verified ? "Dos pasos" : "Contraseña"}</strong>
              <small>
                {verified
                  ? "Identidad y segundo factor verificados"
                  : "Identidad verificada"}
              </small>
            </article>
          </section>
          <section className="access-panel" id="my-access">
            <div className="panel-title">
              <span className="panel-icon" aria-hidden="true">
                ◇
              </span>
              <div>
                <h2>Tu cuenta y tu negocio</h2>
                <p>Los permisos acompañan tu rol en cada espacio.</p>
              </div>
            </div>
            <div className="access-panel-grid">
              <div>
                <span className="field-caption">CUENTA</span>
                <p className="account-email">{session.email}</p>
                <span className="role-badge">
                  {ROLE_LABELS[membership.role]} · {membership.role}
                </span>
                <p className="muted">
                  {membership.role === "AUDITOR"
                    ? "Tu acceso es de solo lectura."
                    : "Tu acceso se aplica únicamente a los negocios que tienes asignados."}
                </p>
              </div>
              <div>
                <span className="field-caption">NEGOCIO ACTIVO</span>
                {session.context.memberships.length > 1 ? (
                  <form
                    action={selectOrganization}
                    className="organization-form"
                  >
                    <label className="sr-only" htmlFor="organization">
                      Cambiar negocio
                    </label>
                    <select
                      id="organization"
                      name="organizationId"
                      defaultValue={membership.organization_id}
                    >
                      {session.context.memberships.map((m) => (
                        <option
                          key={m.organization_id}
                          value={m.organization_id}
                        >
                          {m.organization_name}
                        </option>
                      ))}
                    </select>
                    <button className="button secondary">
                      Cambiar negocio
                    </button>
                  </form>
                ) : (
                  <p className="organization-name">
                    {membership.organization_name}
                  </p>
                )}
                <p className="muted">
                  Cada negocio conserva su propio equipo y sus permisos.
                </p>
              </div>
            </div>
          </section>
          <section className="security-banner">
            <span aria-hidden="true">↗</span>
            <div>
              <h2>
                {verified
                  ? "Tu cuenta tiene una protección adicional."
                  : "Dale un paso más de seguridad a tu cuenta."}
              </h2>
              <p>
                {verified
                  ? "La verificación en dos pasos está activa en esta sesión."
                  : "Puedes vincular una aplicación autenticadora desde tu celular."}
              </p>
            </div>
            {!verified && (
              <Link className="button secondary" href="/mfa">
                Activar verificación
              </Link>
            )}
          </section>
          <footer className="workspace-footer">
            SCZ B2B Core<span>Atención más cercana. Operación más clara.</span>
          </footer>
        </main>
      </div>
    </div>
  );
}
