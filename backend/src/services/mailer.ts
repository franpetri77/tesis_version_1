// =============================================
// SERVICIO DE ENVÍO DE EMAILS
// Envía correos transaccionales: verificación de cuenta, recuperación de
// contraseña, pedido nuevo al encargado y avisos de la mensajería.
//
// Proveedor (T11), por orden de prioridad:
//   1. Brevo por API HTTPS, si está BREVO_API_KEY. Railway bloquea el
//      SMTP saliente (puertos 25, 465 y 587) en los planes Free, Trial y
//      Hobby: la API va por HTTPS (443) y no tiene ese bloqueo.
//   2. SMTP (nodemailer), si están SMTP_HOST, SMTP_USER y SMTP_PASS.
//   3. Ninguno: el correo se registra en el log y el flujo sigue.
//
// Variables de entorno:
//   BREVO_API_KEY  - clave de la API de Brevo (Transactional)
//   MAIL_FROM      - remitente visible, "Nombre <correo>"; el correo debe
//                    estar verificado en el proveedor. Si falta, SMTP_FROM.
//   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM - transporte SMTP
//   FRONTEND_URL   - base para construir los links de los correos
//
// Cada envío tiene un tiempo máximo (10 s en la API, 10 s de conexión SMTP):
// un proveedor caído no deja colgada la respuesta al usuario.
// =============================================

import nodemailer, { type Transporter } from "nodemailer";

const FRONTEND_URL = process.env.FRONTEND_URL ?? "http://localhost:3000";
const DEFAULT_FROM = "Tele Import <no-reply@teleimport.com>";
const BREVO_URL = "https://api.brevo.com/v3/smtp/email";
export const MAIL_TIMEOUT_MS = 10_000;

let cachedTransporter: Transporter | null = null;

type Provider = "brevo" | "smtp" | null;

/** Proveedor vigente según el entorno (se lee en cada envío). */
export function mailProvider(): Provider {
  if (process.env.BREVO_API_KEY) return "brevo";
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) return "smtp";
  return null;
}

/** Indica si hay un proveedor configurado para enviar correos reales. */
export function isMailerConfigured(): boolean {
  return mailProvider() !== null;
}

/** "Nombre <correo>" → { name, email }. Sin ángulos, todo es el correo. */
export function parseSender(from: string): { name?: string; email: string } {
  const m = from.match(/^\s*"?([^"<]*?)"?\s*<\s*([^>]+?)\s*>\s*$/);
  if (m) return m[1] ? { name: m[1].trim(), email: m[2] } : { email: m[2] };
  return { email: from.trim() };
}

const fromAddress = () => process.env.MAIL_FROM ?? process.env.SMTP_FROM ?? DEFAULT_FROM;

/** Crea (y cachea) el transporter SMTP a partir del entorno. */
function getTransporter(): Transporter {
  if (cachedTransporter) return cachedTransporter;
  const port = Number(process.env.SMTP_PORT ?? 587);
  cachedTransporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465, // 465 = SSL; 587 = STARTTLS
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    connectionTimeout: MAIL_TIMEOUT_MS,
    greetingTimeout: MAIL_TIMEOUT_MS,
    socketTimeout: MAIL_TIMEOUT_MS,
  });
  return cachedTransporter;
}

type Mail = { to: string; subject: string; html: string; text: string };

async function sendWithBrevo(opts: Mail): Promise<void> {
  const res = await fetch(BREVO_URL, {
    method: "POST",
    headers: { "api-key": String(process.env.BREVO_API_KEY), "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: parseSender(fromAddress()),
      to: [{ email: opts.to }],
      subject: opts.subject,
      htmlContent: opts.html,
      textContent: opts.text,
    }),
    signal: AbortSignal.timeout(MAIL_TIMEOUT_MS),
  });
  if (!res.ok) {
    // El cuerpo de error de Brevo no incluye la clave; se recorta por las dudas
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`Brevo respondió ${res.status}: ${detail}`);
  }
}

/**
 * Envía un correo con el proveedor configurado. Sin proveedor, registra el
 * contenido en el log y devuelve false. Si el proveedor falla, lanza el
 * error: cada llamador decide (ninguno debe cortar el flujo del usuario).
 */
async function sendMail(opts: Mail): Promise<boolean> {
  const provider = mailProvider();
  if (!provider) {
    console.warn(
      `[Mailer] Sin proveedor de correo — no se envió el correo a ${opts.to}.\n` +
      `[Mailer] Asunto: ${opts.subject}\n` +
      `[Mailer] Contenido (texto):\n${opts.text}`
    );
    return false;
  }
  if (provider === "brevo") {
    await sendWithBrevo(opts);
  } else {
    await getTransporter().sendMail({ from: fromAddress(), to: opts.to, subject: opts.subject, text: opts.text, html: opts.html });
  }
  return true;
}

// -----------------------------------------------
// Plantilla base HTML (simple, sin dependencias externas)
// -----------------------------------------------
function baseTemplate(title: string, body: string, ctaLabel: string, ctaUrl: string): string {
  return `
  <div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#0f172a;">
    <h1 style="font-size:20px;font-weight:700;margin:0 0 12px;">${title}</h1>
    <div style="font-size:14px;line-height:1.6;color:#475569;">${body}</div>
    <a href="${ctaUrl}" style="display:inline-block;margin:24px 0;padding:12px 24px;background:#ea580c;color:#fff;text-decoration:none;border-radius:12px;font-weight:600;font-size:14px;">${ctaLabel}</a>
    <p style="font-size:12px;color:#94a3b8;line-height:1.6;margin-top:8px;">
      Si el botón no funciona, copiá y pegá este enlace en tu navegador:<br>
      <span style="word-break:break-all;color:#64748b;">${ctaUrl}</span>
    </p>
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0;">
    <p style="font-size:12px;color:#94a3b8;">Tele Import S.A. — Este es un correo automático, no respondas a esta dirección.</p>
  </div>`;
}

// -----------------------------------------------
// Correo: verificación de cuenta (registro)
// -----------------------------------------------
export async function sendVerificationEmail(to: string, token: string, firstName?: string): Promise<boolean> {
  const url = `${FRONTEND_URL.replace(/\/$/, "")}/verificar-email?token=${encodeURIComponent(token)}`;
  const hola = firstName ? `Hola ${firstName}, ` : "";
  const body = `${hola}gracias por registrarte en Tele Import. Para activar todas las funciones de tu cuenta, confirmá tu dirección de correo haciendo clic en el botón. El enlace vence en 24 horas.`;
  return sendMail({
    to,
    subject: "Verificá tu cuenta — Tele Import",
    html: baseTemplate("Verificá tu correo", body, "Verificar mi cuenta", url),
    text: `${hola}confirmá tu correo entrando a: ${url} (vence en 24 horas).`,
  });
}

// -----------------------------------------------
// Correo: recuperación de contraseña
// -----------------------------------------------
export async function sendPasswordResetEmail(to: string, token: string, firstName?: string): Promise<boolean> {
  const url = `${FRONTEND_URL.replace(/\/$/, "")}/restablecer?token=${encodeURIComponent(token)}`;
  const hola = firstName ? `Hola ${firstName}, ` : "";
  const body = `${hola}recibimos una solicitud para restablecer la contraseña de tu cuenta. Hacé clic en el botón para crear una nueva. El enlace vence en 1 hora. Si no fuiste vos, ignorá este correo.`;
  return sendMail({
    to,
    subject: "Restablecé tu contraseña — Tele Import",
    html: baseTemplate("Restablecer contraseña", body, "Crear nueva contraseña", url),
    text: `${hola}restablecé tu contraseña entrando a: ${url} (vence en 1 hora). Si no fuiste vos, ignorá este correo.`,
  });
}


// -----------------------------------------------
// Correo: confirmación del cambio de email (se envía al correo NUEVO).
// El cambio no se aplica hasta que se abre el enlace y se confirma.
// -----------------------------------------------
export async function sendEmailChangeConfirmation(to: string, token: string, firstName?: string): Promise<boolean> {
  const url = `${FRONTEND_URL.replace(/\/$/, "")}/confirmar-email?token=${encodeURIComponent(token)}`;
  const hola = firstName ? `Hola ${esc(firstName)}, ` : "";
  const body = `${hola}pediste usar esta dirección como email de tu cuenta de Tele Import. Para confirmarlo, hacé clic en el botón. El enlace vence en 1 hora. Si no fuiste vos, ignorá este correo: tu cuenta no cambia.`;
  return sendMail({
    to,
    subject: "Confirmá tu nuevo email — Tele Import",
    html: baseTemplate("Confirmá tu nuevo email", body, "Confirmar nuevo email", url),
    text: `${firstName ? `Hola ${firstName}, ` : ""}confirmá tu nuevo email entrando a: ${url} (vence en 1 hora). Si no fuiste vos, ignorá este correo.`,
  });
}

// -----------------------------------------------
// Correo: aviso al email ACTUAL de que se pidió cambiarlo.
// Permite al titular reaccionar si no fue él (cambiar la contraseña).
// -----------------------------------------------
export async function sendEmailChangeNotice(to: string, newEmail: string, firstName?: string): Promise<boolean> {
  const url = `${FRONTEND_URL.replace(/\/$/, "")}/perfil`;
  const hola = firstName ? `Hola ${esc(firstName)}, ` : "";
  const body = `${hola}se pidió cambiar el email de tu cuenta de Tele Import a <strong>${esc(newEmail)}</strong>. El cambio sólo se aplica si se confirma desde ese correo. Si no fuiste vos, ingresá a tu cuenta y cambiá tu contraseña.`;
  return sendMail({
    to,
    subject: "Se pidió cambiar el email de tu cuenta — Tele Import",
    html: baseTemplate("Pedido de cambio de email", body, "Revisar mi cuenta", url),
    text: `${firstName ? `Hola ${firstName}, ` : ""}se pidió cambiar el email de tu cuenta a ${newEmail}. El cambio sólo se aplica si se confirma desde ese correo. Si no fuiste vos, cambiá tu contraseña: ${url}`,
  });
}

// -----------------------------------------------
// T5: email al encargado por pedido nuevo (pagado)
// Destinatario: MANAGER_EMAIL. Sin SMTP o sin destinatario se registra en
// el log y no se interrumpe el flujo del pedido.
// -----------------------------------------------
const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const money = (n: number) => `$${n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export async function sendNewOrderEmail(order: {
  orderId: string;
  orderNumber: string;
  total: number;
  deliveryMethod: string;
  customer: string;
  email: string;
  phone: string | null;
  address: Record<string, string> | null;
  items: Array<{ name: string; sku: string | null; quantity: number; total: number }>;
}): Promise<boolean> {
  const to = process.env.MANAGER_EMAIL;
  if (!to) {
    console.warn(`[Mailer] MANAGER_EMAIL no configurado: no se avisó al encargado del pedido ${order.orderNumber}.`);
    return false;
  }
  const pickup = order.deliveryMethod === "pickup";
  const addr = order.address
    ? `${order.address.street ?? ""} ${order.address.number ?? ""}, ${order.address.city ?? ""} (${order.address.postal_code ?? ""})`.trim()
    : "";
  const lines = order.items.map((i) => `- ${i.quantity} × ${i.name}${i.sku ? ` (${i.sku})` : ""}: ${money(i.total)}`);
  const text = [
    `Nuevo pedido ${order.orderNumber} pagado.`,
    `Cliente: ${order.customer} · ${order.email}${order.phone ? ` · ${order.phone}` : ""}`,
    `Entrega: ${pickup ? "retiro en el local" : `envío a ${addr}`}`,
    "", ...lines, "", `Total: ${money(order.total)}`,
    `Ver en el panel: ${FRONTEND_URL}/admin/pedidos/${order.orderId}`,
  ].join("\n");
  const rows = order.items.map((i) => `<tr><td style="padding:4px 0;">${i.quantity} × ${esc(i.name)}${i.sku ? ` <span style="color:#64748b;">${esc(i.sku)}</span>` : ""}</td><td style="padding:4px 0;text-align:right;">${money(i.total)}</td></tr>`).join("");
  const html = `
  <div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0f172a;">
    <p style="font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#64748b;margin:0;">Pedido pagado</p>
    <h1 style="font-size:20px;margin:4px 0 16px;">${esc(order.orderNumber)}</h1>
    <p style="margin:0 0 4px;">${esc(order.customer)} · ${esc(order.email)}${order.phone ? ` · ${esc(order.phone)}` : ""}</p>
    <p style="margin:0 0 16px;color:#334155;">${pickup ? "Retiro en el local" : `Envío a ${esc(addr)}`}</p>
    <table style="width:100%;border-top:1px solid #e6e3dc;border-bottom:1px solid #e6e3dc;font-size:14px;">${rows}</table>
    <p style="text-align:right;font-weight:600;margin:8px 0 20px;">Total ${money(order.total)}</p>
    <a href="${FRONTEND_URL}/admin/pedidos/${encodeURIComponent(order.orderId)}" style="display:inline-block;background:#2563eb;color:#fff;text-decoration:none;padding:10px 16px;border-radius:8px;font-weight:600;">Ver el pedido</a>
  </div>`;
  try {
    return await sendMail({ to, subject: `Nuevo pedido ${order.orderNumber}`, html, text });
  } catch (error) {
    console.error(`[Mailer] No se pudo enviar el aviso del pedido ${order.orderNumber}:`, error);
    return false;
  }
}

// -----------------------------------------------
// T9: aviso de mensaje nuevo en la mensajería de la tienda.
//   staff:    al encargado (MANAGER_EMAIL), con el nombre del cliente.
//   customer: al cliente, cuando el personal le responde.
// El texto se escapa: lo escribió un usuario.
// -----------------------------------------------
export async function sendChatEmail(opts: {
  to: string; kind: "staff" | "customer"; name: string; staffName?: string | null; body: string; path: string;
}): Promise<boolean> {
  const url = `${FRONTEND_URL.replace(/\/$/, "")}${opts.path}`;
  const excerpt = opts.body.length > 600 ? `${opts.body.slice(0, 597)}...` : opts.body;
  const staff = opts.kind === "staff";
  const subject = staff ? `Mensaje nuevo de ${opts.name}` : "Te respondimos — Tele Import";
  const intro = staff
    ? `${esc(opts.name)} escribió por la mensajería de la tienda:`
    : `${opts.name ? `Hola ${esc(opts.name)}, ` : ""}${opts.staffName ? esc(opts.staffName) : "el equipo"} de Tele Import respondió tu consulta:`;
  const quote = `<blockquote style="margin:12px 0 0;padding:10px 14px;border-left:3px solid #e2e8f0;color:#0f172a;white-space:pre-wrap;">${esc(excerpt)}</blockquote>`;
  try {
    return await sendMail({
      to: opts.to,
      subject,
      html: baseTemplate(staff ? "Mensaje nuevo" : "Tenés una respuesta", `${intro}${quote}`, staff ? "Responder en el panel" : "Ver la conversación", url),
      text: `${staff ? `${opts.name} escribió` : "Te respondimos"}:\n\n${excerpt}\n\n${staff ? "Responder" : "Ver la conversación"}: ${url}`,
    });
  } catch (error) {
    console.error("[Mailer] No se pudo enviar el aviso de mensaje nuevo:", error);
    return false;
  }
}
