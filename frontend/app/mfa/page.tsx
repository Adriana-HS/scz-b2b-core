import { redirect } from "next/navigation";
import { AuthFrame } from "@/components/auth-frame";
import { MfaForm, LogoutForm } from "@/components/auth-forms";
import { loadSession, signed } from "@/lib/session";

export default async function MfaPage() {
  const session = signed(await loadSession());
  if (!session.context.memberships.length) redirect("/no-access");
  if (session.context.aal === "aal2") redirect("/");
  return (
    <AuthFrame>
      <span className="pill">Protege tu cuenta</span>
      <h2>
        Un paso más
        <br />
        para entrar.
      </h2>
      <p className="intro">
        {session.factors.length
          ? "Abre tu aplicación autenticadora e ingresa el código de seis dígitos."
          : "Activa la verificación en dos pasos para acceder de forma segura."}
      </p>
      {session.hasVerifiedFactor && !session.factors.length ? (
        <p className="form-error" role="alert">
          Tu cuenta usa un método de verificación que este panel aún no admite.
          Contacta a la administración para recuperar el acceso.
        </p>
      ) : (
        <MfaForm factors={session.factors} />
      )}
      <div className="auth-back">
        <LogoutForm />
      </div>
    </AuthFrame>
  );
}
