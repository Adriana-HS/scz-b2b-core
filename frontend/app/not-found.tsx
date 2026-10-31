import Link from "next/link";

export default function NotFoundPage() {
  return (
    <main className="error-page">
      <span className="pill">SCZ B2B Core</span>
      <h1>
        No encontramos
        <br />
        esta página.
      </h1>
      <Link className="button primary" href="/">
        Ir al panel
      </Link>
    </main>
  );
}
