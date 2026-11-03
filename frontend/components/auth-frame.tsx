import type { ReactNode } from "react";

export function Brand({ light = false }: { light?: boolean }) {
  return (
    <div className={`brand ${light ? "brand-light" : ""}`}>
      <span className="brand-mark" aria-hidden="true">
        S
      </span>
      <span>
        SCZ <strong>B2B</strong>
        <small>CORE</small>
      </span>
    </div>
  );
}

export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <main className="auth-shell">
      <section className="auth-story" aria-label="SCZ B2B Core">
        <Brand light />
        <div className="story-copy">
          <div className="eyebrow">
            <span className="status-dot" /> Tu negocio, conectado
          </div>
          <h1>
            Más cerca de
            <br />
            tus clientes.
            <br />
            <em>Más en control.</em>
          </h1>
          <p>
            Un espacio para acompañar cada consulta, organizar tu equipo y
            cuidar cada paso de tu negocio.
          </p>
        </div>
        <div className="story-footer">
          <span>Hecho para negocios de Santa Cruz</span>
          <span aria-hidden="true">SCZ · BO</span>
        </div>
      </section>
      <section className="auth-content">
        <div className="auth-card">{children}</div>
        <footer className="auth-footer">
          SCZ B2B Core · Tu espacio de trabajo
        </footer>
      </section>
    </main>
  );
}
