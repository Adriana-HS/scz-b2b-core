import { redirect } from "next/navigation";
import { AuthFrame } from "@/components/auth-frame";
import { LogoutForm } from "@/components/auth-forms";
import { loadSession, signed } from "@/lib/session";

export default async function NoAccessPage() {
  const session = signed(await loadSession());
  if (session.context.memberships.length) redirect("/");
  return (
    <AuthFrame>
      <span className="pill">Cuenta verificada</span>
      <h2>
        Aún no tienes
        <br />
        un negocio asignado.
      </h2>
      <p className="intro">
        Pide a la administración de tu negocio que habilite tu acceso. Si
        ingresaste con otra cuenta, puedes cambiarla.
      </p>
      <LogoutForm />
    </AuthFrame>
  );
}
