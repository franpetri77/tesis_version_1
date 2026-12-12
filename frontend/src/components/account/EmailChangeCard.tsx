"use client";

// =============================================
// TARJETA: CAMBIO DE EMAIL (perfil del cliente)
// Pide el email nuevo y la contraseña actual. El cambio no se aplica acá:
// el backend envía un enlace al correo nuevo y avisa al actual; recién al
// confirmar desde ese enlace cambia el email de la cuenta.
// =============================================

import { useState } from "react";
import { Mail, CheckCircle2, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { requestEmailChange } from "@/lib/api/account";

interface Props {
  currentEmail: string;
  pendingEmail?: string | null;
}

export function EmailChangeCard({ currentEmail, pendingEmail }: Props) {
  const [open, setOpen] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(pendingEmail ?? null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const email = newEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError("Ingresá un email válido.");
      return;
    }
    if (email === currentEmail.toLowerCase()) {
      setError("Ese ya es el email de tu cuenta.");
      return;
    }
    if (!password) {
      setError("Ingresá tu contraseña actual.");
      return;
    }
    setIsLoading(true);
    try {
      const res = await requestEmailChange(email, password);
      setSentTo(res.pending_email);
      setOpen(false);
      setNewEmail("");
      setPassword("");
    } catch (err) {
      setError(err instanceof TypeError || !(err instanceof Error) || !err.message
        ? "No pudimos conectar con el servidor. Intentá de nuevo en unos minutos."
        : err.message);
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-card p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Email de la cuenta</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            Para cambiarlo te enviamos un enlace al correo nuevo. Hasta que lo confirmes, seguís ingresando con{" "}
            <span className="font-medium text-slate-700">{currentEmail}</span>.
          </p>
        </div>
        {!open && (
          <Button type="button" variant="secondary" size="sm" className="shrink-0 whitespace-nowrap" onClick={() => { setOpen(true); setError(""); }}>
            Cambiar email
          </Button>
        )}
      </div>

      {sentTo && !open && (
        <div className="mt-4 flex items-start gap-2.5 text-sm text-slate-700 bg-paper-100 border border-slate-200 rounded-lg px-3.5 py-2.5" role="status">
          <Mail className="w-4 h-4 mt-0.5 flex-shrink-0 text-brand-600" />
          <span>
            Te enviamos un enlace a <strong className="font-semibold">{sentTo}</strong>. Abrilo dentro de la próxima hora para
            confirmar el cambio. También avisamos a tu email actual.
          </span>
        </div>
      )}

      {open && (
        <form onSubmit={handleSubmit} className="mt-5 space-y-4 max-w-md" noValidate>
          <Input
            label="Nuevo email"
            type="email"
            name="new_email"
            autoComplete="email"
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            required
          />
          <Input
            label="Contraseña actual"
            type="password"
            name="current_password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            helpText="La pedimos para confirmar que sos el titular de la cuenta."
            required
          />
          {error && (
            <div className="flex items-center gap-2.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5" role="alert">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              {error}
            </div>
          )}
          <div className="flex gap-3">
            <Button type="submit" variant="primary" isLoading={isLoading}>
              Enviar enlace
            </Button>
            <Button type="button" variant="ghost" onClick={() => { setOpen(false); setError(""); setPassword(""); }}>
              Cancelar
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Mensaje breve para el personal, que no cambia su email desde la tienda. */
export function EmailChangeStaffNote() {
  return (
    <p className="flex items-center gap-2 text-xs text-slate-500">
      <CheckCircle2 className="w-3.5 h-3.5" />
      El email de las cuentas del personal no se modifica desde la tienda.
    </p>
  );
}
