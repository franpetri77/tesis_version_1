// =============================================
// DOMINIO DEL CORREO
// Al registrarse se comprueba que el dominio del correo exista y pueda
// recibir mensajes (registro MX o, en su defecto, una dirección A/AAAA,
// como indica el RFC 5321). Detecta errores de tipeo como "gmial.con".
// Que la casilla exista sólo lo confirma el enlace de verificación.
// Si el DNS no responde, no se bloquea el registro.
// Se desactiva con EMAIL_DOMAIN_CHECK=off (pruebas locales sin red).
// =============================================

import { promises as dns } from "node:dns";

export interface DomainResolver {
  resolveMx(domain: string): Promise<{ exchange: string }[]>;
  resolve4(domain: string): Promise<string[]>;
  resolve6(domain: string): Promise<string[]>;
}

const TIMEOUT_MS = 3000;
const MISSING = new Set(["ENOTFOUND", "ENODATA"]);

/** ¿El dominio puede recibir correo? Ante una falla del DNS, responde que sí. */
export async function domainAcceptsMail(domain: string, resolver: DomainResolver = dns): Promise<boolean> {
  const check = async (): Promise<boolean> => {
    try {
      const mx = await resolver.resolveMx(domain);
      if (mx.length > 0) {
        // MX nulo (RFC 7505): el dominio declara que no recibe correo
        return mx.some((r) => r.exchange !== "" && r.exchange !== ".");
      }
    } catch (error) {
      if (!MISSING.has((error as NodeJS.ErrnoException).code ?? "")) return true;
    }
    const found = await Promise.allSettled([resolver.resolve4(domain), resolver.resolve6(domain)]);
    if (found.some((r) => r.status === "fulfilled" && r.value.length > 0)) return true;
    return !found.every((r) => r.status === "rejected" && MISSING.has((r.reason as NodeJS.ErrnoException).code ?? ""));
  };
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), TIMEOUT_MS); });
  try {
    return await Promise.race([check(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Mensaje de error si el dominio del correo no recibe mensajes; null si está bien. */
export async function emailDomainError(email: string, resolver?: DomainResolver): Promise<string | null> {
  if (process.env.EMAIL_DOMAIN_CHECK === "off") return null;
  const domain = email.slice(email.lastIndexOf("@") + 1);
  return (await domainAcceptsMail(domain, resolver))
    ? null
    : `El dominio "${domain}" no recibe correos. Revisá que el email esté bien escrito.`;
}
