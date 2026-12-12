"use client";

// =============================================
// CONFIRMAR CAMBIO DE EMAIL
// Se llega desde el enlace enviado al correo nuevo. La confirmación pide un
// clic explícito (POST): así un lector de correo que abre enlaces para
// revisarlos no aplica el cambio por su cuenta.
// =============================================

import { useState } from "react";
import Link from "next/link";
import { CheckCircle2, XCircle, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { confirmEmailChange } from "@/lib/api/account";
import { useAuthStore } from "@/stores/authStore";

export function ConfirmEmailChange({ token }: { token: string }) {
  const { user, isAuthenticated, setUser } = useAuthStore();
  const [state, setState] = useState<"idle" | "loading" | "ok" | "error">("idle");
  const [message, setMessage] = useState("");
  const [email, setEmail] = useState("");

  async function handleConfirm() {
    setState("loading");
    try {
      const res = await confirmEmailChange(token);
      setEmail(res.email);
      // Si esta sesión es la del titular, refrescar el perfil guardado.
      if (isAuthenticated && user) {
        const jwtToken = localStorage.getItem("tele_import_token");
        const me = await fetch(`${process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000"}/auth/me`, {
          headers: jwtToken ? { Authorization: `Bearer ${jwtToken}` } : {},
        }).catch(() => null);
        if (me?.ok) setUser(((await me.json()) as { data: typeof user }).data);
      }
      setState("ok");
    } catch (err) {
      setMessage(err instanceof TypeError || !(err instanceof Error) || !err.message
        ? "No pudimos conectar con el servidor. Intentá de nuevo en unos minutos."
        : err.message);
      setState("error");
    }
  }

  if (state === "ok" || state === "error") {
    const ok = state === "ok";
    return (
      <div className="text-center">
        <div className={`mx-auto mb-5 w-16 h-16 rounded-full flex items-center justify-center ${ok ? "bg-emerald-100" : "bg-red-100"}`}>
          {ok ? <CheckCircle2 className="w-8 h-8 text-emerald-600" /> : <XCircle className="w-8 h-8 text-red-600" />}
        </div>
        <h1 className="text-xl font-bold text-slate-900 mb-1.5">{ok ? "Email actualizado" : "No se pudo confirmar"}</h1>
        <p className="text-sm text-slate-500 leading-relaxed">
          {ok ? <>Desde ahora ingresás con <strong className="text-slate-700">{email}</strong>.</> : message}
        </p>
        <Link
          href={ok ? "/perfil" : "/"}
          className="mt-6 inline-flex items-center justify-center gap-2 w-full py-2.5 px-5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold transicion-ui"
        >
          {ok ? "Ir a mi perfil" : "Ir al inicio"}
          <ArrowRight className="w-4 h-4" />
        </Link>
      </div>
    );
  }

  return (
    <div className="text-center">
      <h1 className="text-xl font-bold text-slate-900 mb-1.5">Confirmá tu nuevo email</h1>
      <p className="text-sm text-slate-500 leading-relaxed">
        Al confirmar, este correo pasa a ser el email de tu cuenta de Tele Import y lo usás para iniciar sesión.
      </p>
      <Button type="button" variant="primary" fullWidth size="lg" className="mt-6" isLoading={state === "loading"} onClick={handleConfirm}>
        Confirmar nuevo email
      </Button>
    </div>
  );
}
