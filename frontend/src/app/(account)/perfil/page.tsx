"use client";

// =============================================
// PÁGINA: PERFIL DE USUARIO
// Permite al usuario ver y editar sus datos personales y, si es cliente,
// pedir el cambio de su email (se confirma desde el correo nuevo).
// =============================================

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, AlertCircle, MailWarning } from "lucide-react";
import { resendVerification } from "@/lib/api/auth";
import { useAuthStore } from "@/stores/authStore";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { EmailChangeCard, EmailChangeStaffNote } from "@/components/account/EmailChangeCard";
import type { User } from "@/types";

export default function ProfilePage() {
  const router = useRouter();
  const { user, isAuthenticated, setUser } = useAuthStore();
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [resendState, setResendState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [resendError, setResendError] = useState("");

  async function handleResend() {
    if (!user) return;
    setResendState("sending");
    try {
      await resendVerification(user.email);
      setResendState("sent");
    } catch (err) {
      setResendError(err instanceof Error && !(err instanceof TypeError) && err.message ? err.message : "No pudimos enviar el correo. Probá de nuevo en unos minutos.");
      setResendState("error");
    }
  }

  const [form, setForm] = useState({
    first_name: "",
    last_name: "",
    email: "",
    phone: "",
  });
  const [isLoading, setIsLoading]     = useState(false);
  const [successMessage, setSuccessMessage] = useState("");
  const [error, setError]             = useState("");

  // Redirigir si no está autenticado, después del montaje (ver /perfil/pedidos).
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  useEffect(() => {
    if (!mounted) return;
    if (!isAuthenticated) {
      router.push("/login");
      return;
    }
    if (user) {
      setForm({
        first_name: user.first_name ?? "",
        last_name:  user.last_name  ?? "",
        email:      user.email      ?? "",
        phone:      user.phone      ?? "",
      });
    }
  }, [mounted, isAuthenticated, user, router]);

  // Datos frescos del servidor: el email puede haber cambiado desde otro
  // dispositivo y el pedido de cambio pendiente no se guarda en el navegador.
  useEffect(() => {
    if (!mounted || !isAuthenticated) return;
    const token = localStorage.getItem("tele_import_token");
    if (!token) return;
    fetch(`${process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000"}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { data: User } | null) => {
        if (!body?.data) return;
        setPendingEmail(body.data.pending_email ?? null);
        if (body.data.email !== user?.email || body.data.email_verified !== user?.email_verified) setUser(body.data);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted, isAuthenticated]);

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSuccessMessage("");
    setIsLoading(true);

    const token = localStorage.getItem("tele_import_token");
    try {
      const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000"}/auth/me`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          first_name: form.first_name.trim(),
          last_name:  form.last_name.trim(),
        }),
      });
      if (!res.ok) throw new Error("Error al actualizar");
      const data = await res.json() as { data: User };
      setUser(data.data);
      setSuccessMessage("Datos actualizados correctamente.");
    } catch {
      setError("No se pudieron guardar los cambios. Intentá de nuevo.");
    } finally {
      setIsLoading(false);
    }
  }

  if (!mounted || !user) return null;

  return (
    <div className="space-y-6">
      {/* Encabezado de sección */}
      <div>
        <h1 className="text-xl font-bold text-slate-900 tracking-tight">Mi perfil</h1>
        <p className="text-sm text-slate-500 mt-0.5">
          Actualizá tus datos personales
        </p>
      </div>

      {/* Aviso de correo sin verificar (sólo clientes: el personal no verifica desde la tienda) */}
      {user.role === "customer" && user.email_verified === 0 && (
        <div role="status" className="flex flex-col sm:flex-row sm:items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
          <div className="flex items-start gap-2.5 flex-1">
            <MailWarning className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" aria-hidden="true" />
            <p className="text-sm text-amber-900">
              {resendState === "sent"
                ? <>Te enviamos un nuevo enlace a <strong className="font-semibold">{user.email}</strong>. Revisá también la carpeta de correo no deseado.</>
                : resendState === "error"
                  ? resendError
                  : <>Tu correo todavía no está verificado. Abrí el enlace que te enviamos a <strong className="font-semibold">{user.email}</strong>.</>}
            </p>
          </div>
          {resendState !== "sent" && (
            <Button type="button" variant="secondary" size="sm" className="shrink-0 whitespace-nowrap" isLoading={resendState === "sending"} onClick={handleResend}>
              Reenviar correo
            </Button>
          )}
        </div>
      )}

      {/* Card de formulario */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-card p-6">
        <form onSubmit={handleSubmit} className="space-y-5 max-w-md">
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Nombre"
              name="first_name"
              value={form.first_name}
              onChange={handleChange}
              required
            />
            <Input
              label="Apellido"
              name="last_name"
              value={form.last_name}
              onChange={handleChange}
              required
            />
          </div>

          <Input
            label="Email"
            type="email"
            name="email"
            value={form.email}
            onChange={handleChange}
            disabled
            helpText={user.role === "customer" ? "Para cambiarlo usá la opción «Cambiar email» de abajo." : "El email identifica tu cuenta."}
          />

          {/* Feedback de operación */}
          {successMessage && (
            <div className="flex items-center gap-2.5 text-sm text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3.5 py-2.5 animate-fade-in">
              <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
              {successMessage}
            </div>
          )}
          {error && (
            <div className="flex items-center gap-2.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5 animate-fade-in">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              {error}
            </div>
          )}

          <Button type="submit" variant="primary" isLoading={isLoading}>
            Guardar cambios
          </Button>
        </form>
      </div>

      {user.role === "customer" ? (
        <EmailChangeCard key={pendingEmail ?? "none"} currentEmail={user.email} pendingEmail={pendingEmail} />
      ) : (
        <EmailChangeStaffNote />
      )}
    </div>
  );
}
