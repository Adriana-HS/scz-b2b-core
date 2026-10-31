import { redirect } from "next/navigation";
import { LoginForm } from "@/components/auth-forms";
import { AuthFrame } from "@/components/auth-frame";
import { accessState } from "@/lib/auth-policy";
import { loadSession } from "@/lib/session";

export default async function LoginPage() {
  const session = await loadSession();
  if (session.kind === "signed") {
    const state = accessState(session.context, session.hasVerifiedFactor);
    redirect(
      state === "mfa" ? "/mfa" : state === "no-access" ? "/no-access" : "/",
    );
  }
  return (
    <AuthFrame>
      <span className="pill">Acceso al panel</span>
      <h2>
        Hola, qué bueno
        <br />
        tenerte de vuelta.
      </h2>
      <p className="intro">Ingresa a tu espacio de trabajo.</p>
      <LoginForm />
      <div className="security-note">
        <span aria-hidden="true">◇</span>
        <p>
          Las cuentas de administración se protegen con verificación en dos
          pasos.
        </p>
      </div>
    </AuthFrame>
  );
}
