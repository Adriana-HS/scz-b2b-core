"use client";

import { useActionState } from "react";
import Image from "next/image";
import {
  signIn,
  signOut,
  enrollFactor,
  verifyFactor,
  type EnrollmentState,
} from "@/app/actions";

const initial = { error: "" };
function ErrorMessage({ error }: { error: string }) {
  return error ? (
    <p className="form-error" role="alert">
      {error}
    </p>
  ) : null;
}

export function LoginForm() {
  const [state, action, pending] = useActionState(signIn, initial);
  return (
    <form action={action} className="form-stack">
      <div>
        <label htmlFor="email">Correo electrónico</label>
        <input
          id="email"
          name="email"
          type="email"
          required
          maxLength={254}
          autoComplete="username"
          placeholder="tu@negocio.com"
        />
      </div>
      <div>
        <label htmlFor="password">Contraseña</label>
        <input
          id="password"
          name="password"
          type="password"
          required
          maxLength={512}
          autoComplete="current-password"
        />
      </div>
      <ErrorMessage error={state.error} />
      <button className="button primary" type="submit" disabled={pending}>
        {pending ? "Ingresando…" : "Entrar al panel"}
        <span aria-hidden="true">↗</span>
      </button>
      <p className="form-help">
        Usa la cuenta que te asignó la administración de tu negocio.
      </p>
    </form>
  );
}

export function LogoutForm() {
  const [state, action, pending] = useActionState(signOut, initial);
  return (
    <form action={action}>
      <button className="button quiet" disabled={pending}>
        {pending ? "Cerrando sesión…" : "Cerrar sesión"}
      </button>
      <ErrorMessage error={state.error} />
    </form>
  );
}

function VerifyForm({ factors }: { factors: { id: string; label: string }[] }) {
  const [state, action, pending] = useActionState(verifyFactor, initial);
  return (
    <form action={action} className="form-stack">
      {factors.length > 1 ? (
        <div>
          <label htmlFor="factor">Aplicación</label>
          <select id="factor" name="factorId">
            {factors.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <input name="factorId" type="hidden" value={factors[0].id} />
      )}
      <div>
        <label htmlFor="code">Código de verificación</label>
        <input
          id="code"
          name="code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]{6,16}"
          maxLength={16}
          required
          placeholder="000 000"
          className="otp-input"
        />
      </div>
      <ErrorMessage error={state.error} />
      <button className="button primary" disabled={pending}>
        {pending ? "Verificando…" : "Verificar y continuar"}
        <span aria-hidden="true">↗</span>
      </button>
    </form>
  );
}

export function MfaForm({
  factors,
}: {
  factors: { id: string; label: string }[];
}) {
  const [state, action, pending] = useActionState<EnrollmentState, FormData>(
    enrollFactor,
    initial,
  );
  if (factors.length) return <VerifyForm factors={factors} />;
  return (
    <div className="form-stack">
      {!state.enrollment ? (
        <form action={action} className="form-stack">
          <p className="form-help">
            Vincula una aplicación autenticadora de tu celular para proteger tu
            cuenta con un segundo paso.
          </p>
          <ErrorMessage error={state.error} />
          <button className="button primary" disabled={pending}>
            {pending ? "Preparando…" : "Configurar verificación"}
            <span aria-hidden="true">+</span>
          </button>
        </form>
      ) : (
        <>
          <div className="qr-box">
            <Image
              src={state.enrollment.qr}
              alt="Código QR para vincular tu aplicación autenticadora"
              width={224}
              height={224}
              unoptimized
            />
          </div>
          <p className="form-help">
            Escanea el QR con tu aplicación. Si necesitas ingresarlo
            manualmente, usa esta clave:
          </p>
          <code className="setup-secret">{state.enrollment.secret}</code>
          <p className="form-help">
            Guarda la clave únicamente en tu aplicación autenticadora.
          </p>
          <VerifyForm
            factors={[
              {
                id: state.enrollment.factorId,
                label: "Aplicación autenticadora",
              },
            ]}
          />
        </>
      )}
    </div>
  );
}
