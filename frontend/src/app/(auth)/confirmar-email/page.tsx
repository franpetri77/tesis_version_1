// =============================================
// PÁGINA: CONFIRMAR CAMBIO DE EMAIL
// Se accede desde el enlace enviado al correo nuevo: /confirmar-email?token=...
// Componente server que extrae el token y delega en el componente client.
// =============================================

import Link from "next/link";
import { ConfirmEmailChange } from "@/components/account/ConfirmEmailChange";

interface PageProps {
  searchParams: { token?: string };
}

export default function ConfirmEmailChangePage({ searchParams }: PageProps) {
  const token = /^[a-f0-9]{64}$/.test(searchParams.token ?? "") ? searchParams.token! : "";

  return (
    <div className="w-full max-w-sm animate-fade-in">
      <div className="bg-white rounded-2xl shadow-card border border-slate-200 p-8">
        {token ? (
          <ConfirmEmailChange token={token} />
        ) : (
          <div className="text-center">
            <h1 className="text-xl font-bold text-slate-900 mb-1.5">Enlace inválido</h1>
            <p className="text-sm text-slate-500 leading-relaxed">
              El enlace de confirmación no es válido. Pedí el cambio nuevamente desde tu perfil.
            </p>
            <Link href="/" className="mt-6 inline-block text-sm font-semibold text-brand-600 hover:text-brand-700">
              ← Volver al inicio
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
