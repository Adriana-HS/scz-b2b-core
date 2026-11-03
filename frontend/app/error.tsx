"use client";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="error-page">
      <span className="pill">SCZ B2B Core</span>
      <h1>
        El panel no está disponible
        <br />
        en este momento.
      </h1>
      <p>Intenta nuevamente en unos momentos.</p>
      <button className="button primary" onClick={reset}>
        Volver a intentar
      </button>
    </main>
  );
}
