// =============================================
// RUTAS DE AUTENTICACIÓN Y CUENTA DE USUARIO
// POST   /auth/login                   - inicio de sesión
// POST   /auth/register                - registro de nuevo cliente
// GET    /auth/me                      - datos del usuario autenticado
// PATCH  /auth/me                      - actualizar datos del perfil
// POST   /auth/email-change            - pedir el cambio de email (cliente)
// POST   /auth/email-change/confirm    - confirmar el cambio con el enlace
// GET    /auth/orders                  - listar pedidos del usuario
// GET    /auth/orders/:id              - detalle de un pedido
// GET    /auth/addresses               - listar direcciones del usuario
// POST   /auth/addresses               - crear nueva dirección
// PUT    /auth/addresses/:id           - actualizar una dirección
// DELETE /auth/addresses/:id           - eliminar una dirección
// PATCH  /auth/addresses/:id/default   - marcar como dirección predeterminada
// GET    /auth/notifications           - listar notificaciones del usuario
// PATCH  /auth/notifications/read-all  - marcar todas como leídas
// PATCH  /auth/notifications/:id/read  - marcar una notificación como leída
// =============================================

import { Router, Request, Response, NextFunction } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { randomUUID, randomBytes, createHash } from "crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { z } from "zod";
import db from "../db/database";
import { sendVerificationEmail, sendPasswordResetEmail, sendEmailChangeConfirmation, sendEmailChangeNotice } from "../services/mailer";
import { logAudit, withTransaction } from "../services/audit";
import { addressError, normalizePostalCode } from "../services/address";
import { emailDomainError } from "../services/emailDomain";
import { loginSucceeded, releaseLoginAttempt, reserveLoginAttempt, takeEmailRequest, takeQuota } from "../services/rateLimit";

export const authRouter = Router();

/** Envía un correo sin cortar el flujo: si el proveedor falla, queda en el log (T11). */
async function mailOrLog(kind: string, send: () => Promise<unknown>): Promise<void> {
  try { await send(); } catch (error) { console.error(`[Auth] No se pudo enviar el correo de ${kind}:`, error); }
}

import { JWT_SECRET } from "../config/jwt";
const JWT_EXPIRES_IN = "7d"; // Token válido por 7 días
const FRONTEND_URL = (process.env.FRONTEND_URL ?? "http://localhost:3000").replace(/\/$/, "");

// -----------------------------------------------
// Helpers de tokens de un solo uso (verificación / reseteo)
// Se guarda solo el hash sha256; el token en claro viaja en el email.
// -----------------------------------------------
function generateToken(): { raw: string; hash: string } {
  const raw = randomBytes(32).toString("hex");
  const hash = createHash("sha256").update(raw).digest("hex");
  return { raw, hash };
}

function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/** Crea un token en la DB y devuelve el valor en claro para el email. */
async function createAuthToken(
  userId: string,
  type: "verify_email" | "reset_password",
  ttlMinutes: number
): Promise<string> {
  const { raw, hash } = generateToken();
  const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);
  // Invalidar tokens previos del mismo tipo para este usuario
  await db.query("DELETE FROM auth_tokens WHERE user_id = ? AND type = ?", [userId, type]);
  await db.query(
    `INSERT INTO auth_tokens (id, user_id, token_hash, type, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    [randomUUID(), userId, hash, type, expiresAt]
  );
  return raw;
}

// -----------------------------------------------
// Validación de los cuerpos con Zod (T7)
// Cada ruta valida tipo, longitud y formato antes de tocar la base: un
// email que no es texto ya no rompe el login con un 500. Los mensajes son
// los mismos que antes, para no cambiar lo que ve el usuario.
// -----------------------------------------------
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const emailField = z.string({ required_error: "El email es requerido", invalid_type_error: "El email es requerido" })
  .trim().toLowerCase()
  .min(1, "El email es requerido")
  .max(255, "El email es demasiado largo")
  .regex(EMAIL_REGEX, "El email no tiene un formato válido");

/**
 * Política: al menos 8 caracteres y como máximo 72 bytes, con al menos una
 * letra y un número. bcrypt usa sólo los primeros 72 BYTES en UTF-8 y
 * descarta el resto sin avisar; contar caracteres no alcanza, porque una
 * tilde, una ñ o un emoji ocupan más de un byte.
 */
export const PASSWORD_MAX_BYTES = 72;
const passwordField = z.string({ required_error: "La contraseña es requerida", invalid_type_error: "La contraseña es requerida" })
  .min(1, "La contraseña es requerida")
  .min(8, "La contraseña debe tener al menos 8 caracteres")
  .refine((v) => Buffer.byteLength(v, "utf8") <= PASSWORD_MAX_BYTES,
    "La contraseña es demasiado larga: admite hasta 72 caracteres, y cada tilde, ñ o emoji cuenta como más de uno")
  .refine((v) => /[a-zA-Z]/.test(v), "La contraseña debe incluir al menos una letra")
  .refine((v) => /[0-9]/.test(v), "La contraseña debe incluir al menos un número");

const NAME_REQUIRED = "Nombre y apellido son requeridos";
const nameField = z.string({ required_error: NAME_REQUIRED, invalid_type_error: NAME_REQUIRED })
  .trim().min(1, NAME_REQUIRED).max(100, "Nombre y apellido no pueden superar los 100 caracteres");
const phoneField = z.string().trim().max(50, "El teléfono es demasiado largo").nullish()
  .transform((v) => (v ? v : null));

// El login no aplica la política de contraseñas (las cuentas existentes
// pueden ser anteriores a ella); sólo exige texto razonable.
const loginSchema = z.object({
  email: z.string({ invalid_type_error: "Email y contraseña son requeridos" }).trim().toLowerCase()
    .min(1, "Email y contraseña son requeridos").max(255, "Credenciales incorrectas"),
  password: z.string({ invalid_type_error: "Email y contraseña son requeridos" })
    .min(1, "Email y contraseña son requeridos").max(200, "Credenciales incorrectas"),
}, { required_error: "Email y contraseña son requeridos" });
const registerSchema = z.object({
  first_name: nameField,
  last_name: nameField,
  email: emailField,
  password: passwordField,
  phone: phoneField,
});
const emailOnlySchema = z.object({ email: emailField });
const resetSchema = z.object({
  token: z.string({ invalid_type_error: "Token inválido", required_error: "Token inválido" }).regex(/^[a-f0-9]{64}$/, "Token inválido"),
  password: passwordField,
});
const profileSchema = z.object({
  first_name: nameField,
  last_name: nameField,
  phone: phoneField,
});
const TOKEN_FIELD = z.string({ invalid_type_error: "Token inválido", required_error: "Token inválido" }).regex(/^[a-f0-9]{64}$/, "Token inválido");
const emailChangeSchema = z.object({
  new_email: emailField,
  current_password: z.string({ required_error: "Ingresá tu contraseña actual", invalid_type_error: "Ingresá tu contraseña actual" })
    .min(1, "Ingresá tu contraseña actual").max(200, "La contraseña actual no es correcta"),
});
const emailChangeConfirmSchema = z.object({ token: TOKEN_FIELD });

/** Vigencia del enlace de confirmación del cambio de email. */
export const EMAIL_CHANGE_TTL_MINUTES = 60;
/** Pedidos de cambio de email por cliente y ventana: frena el abuso del correo y de la contraseña. */
const EMAIL_CHANGE_LIMIT = 5;
const EMAIL_CHANGE_WINDOW_MS = 15 * 60_000;

/** Valida el body; si no cumple responde 400 con el primer mensaje y devuelve null. */
function parseBody<T extends z.ZodTypeAny>(schema: T, req: Request, res: Response): z.infer<T> | null {
  const result = schema.safeParse(req.body ?? {});
  if (result.success) return result.data;
  res.status(400).json({ error: result.error.issues[0]?.message ?? "Datos inválidos" });
  return null;
}

// Hash de relleno: el login hace el mismo trabajo de bcrypt exista o no la
// cuenta, para que el tiempo de respuesta no revele qué emails están registrados.
const DUMMY_HASH = bcrypt.hashSync("tele-import-usuario-inexistente", 10);

const tooMany = (res: Response, seconds: number, error: string) => {
  res.setHeader("Retry-After", String(seconds));
  res.status(429).json({ error });
};

// -----------------------------------------------
// Tipos internos
// -----------------------------------------------
interface DbUser extends RowDataPacket {
  id: string;
  email: string;
  password: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  role: string;
  email_verified: number;
  created_at: string;
  updated_at: string;
}

interface DbOrder extends RowDataPacket {
  id: string;
  order_number: string;
  user_id: string;
  status: string;
  subtotal: number;
  discount_amount: number;
  shipping_cost: number;
  total: number;
  delivery_method: string;
  shipping_address: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

interface DbAddress extends RowDataPacket {
  id: string;
  user_id: string;
  street: string;
  number: string;
  floor: string | null;
  apartment: string | null;
  city: string;
  province: string;
  postal_code: string;
  country: string;
  is_default: number;
  created_at: string;
}

// -----------------------------------------------
// Middleware: verifica JWT y adjunta el usuario al request
// -----------------------------------------------
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Token de autenticación requerido" });
    return;
  }

  try {
    const token = authHeader.slice(7);
    const payload = jwt.verify(token, JWT_SECRET) as { userId: string; role: string };
    (req as Request & { user: typeof payload }).user = payload;
    next();
  } catch {
    res.status(401).json({ error: "Token inválido o expirado" });
  }
}

// -----------------------------------------------
// POST /auth/login
// Body: { email, password }
// -----------------------------------------------
authRouter.post("/login", async (req, res) => {
  const body = parseBody(loginSchema, req, res);
  if (!body) return;
  const { email, password } = body;
  const ip = req.ip ?? "desconocida";

  // Demasiados intentos: se corta antes de consultar la base. El cupo se
  // reserva de forma síncrona, antes de la primera espera, para que una
  // ráfaga de pedidos simultáneos no pase entera el control.
  const wait = reserveLoginAttempt(email, ip);
  if (wait !== null) {
    tooMany(res, wait, `Demasiados intentos fallidos. Probá de nuevo en ${Math.ceil(wait / 60)} minutos.`);
    return;
  }

  try {
    const [rows] = await db.query<DbUser[]>(
      "SELECT * FROM users WHERE email = ?",
      [email]
    );
    const user = rows[0];

    // Siempre se compara contra un hash (el real o el de relleno)
    const valid = bcrypt.compareSync(password, user?.password ?? DUMMY_HASH);
    if (!user || !valid) {
      // El cupo reservado queda contado como fallo
      res.status(401).json({ error: "Credenciales incorrectas" });
      return;
    }
    loginSucceeded(email, ip);

    const token = jwt.sign({ userId: user.id, role: user.role }, JWT_SECRET, {
      expiresIn: JWT_EXPIRES_IN,
    });

    // Devolver datos del usuario sin la contraseña
    const { password: _pw, ...userWithoutPassword } = user;
    res.json({ data: { user: userWithoutPassword, access_token: token } });
  } catch (error) {
    releaseLoginAttempt(email, ip);
    console.error("[Auth] Error en login:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// -----------------------------------------------
// POST /auth/register
// Body: { email, password, first_name, last_name, phone? }
// -----------------------------------------------
authRouter.post("/register", async (req, res) => {
  const body = parseBody(registerSchema, req, res);
  if (!body) return;
  const { password, first_name, last_name, phone } = body;
  const normalizedEmail = body.email;

  try {
    // Verificar si el email ya existe
    const [existing] = await db.query<RowDataPacket[]>(
      "SELECT id FROM users WHERE email = ?",
      [normalizedEmail]
    );

    if (existing.length > 0) {
      res.status(409).json({ error: "Ya existe una cuenta con ese email" });
      return;
    }

    const domainProblem = await emailDomainError(normalizedEmail);
    if (domainProblem) {
      res.status(400).json({ error: domainProblem });
      return;
    }

    const hashedPassword = bcrypt.hashSync(password, 10);
    // Generar UUID en la app para evitar dependencia del DEFAULT de la DB
    const newUserId = randomUUID();

    try {
      await db.query(
        `INSERT INTO users (id, email, password, first_name, last_name, phone, role)
         VALUES (?, ?, ?, ?, ?, ?, 'customer')`,
        [newUserId, normalizedEmail, hashedPassword, first_name.trim(), last_name.trim(), phone ?? null]
      );
    } catch (insertErr) {
      // Race condition: dos registros simultáneos con el mismo email.
      // El UNIQUE KEY de la DB lo bloquea → devolvemos 409 amigable.
      if ((insertErr as { code?: string }).code === "ER_DUP_ENTRY") {
        res.status(409).json({ error: "Ya existe una cuenta con ese email" });
        return;
      }
      throw insertErr;
    }

    // Recuperar el usuario creado usando el UUID conocido
    const [newRows] = await db.query<DbUser[]>(
      "SELECT id, email, first_name, last_name, phone, role, email_verified, created_at FROM users WHERE id = ?",
      [newUserId]
    );
    const newUser = newRows[0];

    const token = jwt.sign({ userId: newUser.id, role: "customer" }, JWT_SECRET, {
      expiresIn: JWT_EXPIRES_IN,
    });

    // Enviar email de verificación (no bloquea el registro si falla el envío).
    try {
      const verifyToken = await createAuthToken(newUserId, "verify_email", 24 * 60);
      await sendVerificationEmail(normalizedEmail, verifyToken, first_name.trim());
    } catch (mailErr) {
      console.error("[Auth] No se pudo enviar el email de verificación:", mailErr);
    }

    res.status(201).json({ data: { user: newUser, access_token: token } });
  } catch (error) {
    console.error("[Auth] Error en register:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// -----------------------------------------------
// GET /auth/verify-email?token=...
// Marca el email como verificado y redirige al frontend.
// (Es GET para que funcione al hacer clic directo desde el correo.)
// -----------------------------------------------
authRouter.get("/verify-email", async (req, res) => {
  const raw = typeof req.query.token === "string" ? req.query.token : "";
  const redirect = (status: string) =>
    res.redirect(`${FRONTEND_URL}/verificar-email?status=${status}`);

  if (!raw) return redirect("invalid");

  try {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, user_id, expires_at, used_at FROM auth_tokens
       WHERE token_hash = ? AND type = 'verify_email' LIMIT 1`,
      [hashToken(raw)]
    );
    const tk = rows[0];

    if (!tk || tk.used_at || new Date(tk.expires_at) < new Date()) {
      return redirect("invalid");
    }

    await db.query("UPDATE users SET email_verified = 1 WHERE id = ?", [tk.user_id]);
    await db.query("UPDATE auth_tokens SET used_at = NOW() WHERE id = ?", [tk.id]);
    return redirect("ok");
  } catch (error) {
    console.error("[Auth] Error en verify-email:", error);
    return redirect("error");
  }
});

// -----------------------------------------------
// POST /auth/resend-verification
// Body: { email }. Reenvía el email de verificación si corresponde.
// Responde 200 siempre (no revela si el email existe).
// -----------------------------------------------
authRouter.post("/resend-verification", async (req, res) => {
  const body = parseBody(emailOnlySchema, req, res);
  if (!body) return;
  const normalizedEmail = body.email;
  const wait = takeEmailRequest("verify", normalizedEmail, req.ip ?? "desconocida");
  if (wait !== null) {
    tooMany(res, wait, "Ya enviamos varios correos. Esperá unos minutos antes de pedir otro.");
    return;
  }

  try {
    const [rows] = await db.query<DbUser[]>(
      // CU-20: verificación sólo para cuentas de cliente
      "SELECT id, first_name, email_verified FROM users WHERE email = ? AND role = 'customer' LIMIT 1",
      [normalizedEmail]
    );
    const user = rows[0];
    if (user && !user.email_verified) {
      const verifyToken = await createAuthToken(user.id, "verify_email", 24 * 60);
      await mailOrLog("verificación", () => sendVerificationEmail(normalizedEmail, verifyToken, user.first_name));
    }
    res.json({ data: { sent: true } });
  } catch (error) {
    console.error("[Auth] Error en resend-verification:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// -----------------------------------------------
// POST /auth/forgot-password
// Body: { email }. Envía el email de reseteo si la cuenta existe.
// Responde 200 siempre para no revelar qué emails están registrados.
// -----------------------------------------------
authRouter.post("/forgot-password", async (req, res) => {
  const body = parseBody(emailOnlySchema, req, res);
  if (!body) return;
  const normalizedEmail = body.email;
  // El límite se aplica exista o no la cuenta, así no revela nada
  const wait = takeEmailRequest("reset", normalizedEmail, req.ip ?? "desconocida");
  if (wait !== null) {
    tooMany(res, wait, "Ya enviamos varios correos. Esperá unos minutos antes de pedir otro.");
    return;
  }

  try {
    const [rows] = await db.query<DbUser[]>(
      // CU-20: recuperación sólo para cuentas de cliente; las cuentas del
      // personal no usan este flujo. La respuesta no cambia.
      "SELECT id, first_name FROM users WHERE email = ? AND role = 'customer' LIMIT 1",
      [normalizedEmail]
    );
    const user = rows[0];
    if (user) {
      const resetToken = await createAuthToken(user.id, "reset_password", 60);
      // Un fallo del proveedor no cambia la respuesta: un 500 sólo cuando la
      // cuenta existe revelaría qué correos están registrados (T11)
      await mailOrLog("recuperación de contraseña", () => sendPasswordResetEmail(normalizedEmail, resetToken, user.first_name));
    }
    // Respuesta uniforme exista o no la cuenta
    res.json({ data: { sent: true } });
  } catch (error) {
    console.error("[Auth] Error en forgot-password:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// -----------------------------------------------
// POST /auth/reset-password
// Body: { token, password }. Valida el token y actualiza la contraseña.
// -----------------------------------------------
authRouter.post("/reset-password", async (req, res) => {
  const body = parseBody(resetSchema, req, res);
  if (!body) return;
  const { token, password } = body;

  try {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id, user_id, expires_at, used_at FROM auth_tokens
       WHERE token_hash = ? AND type = 'reset_password' LIMIT 1`,
      [hashToken(token)]
    );
    const tk = rows[0];

    if (!tk || tk.used_at || new Date(tk.expires_at) < new Date()) {
      res.status(400).json({ error: "El enlace es inválido o expiró. Solicitá uno nuevo." });
      return;
    }

    const hashedPassword = bcrypt.hashSync(password, 10);
    await db.query("UPDATE users SET password = ? WHERE id = ?", [hashedPassword, tk.user_id]);
    await db.query("UPDATE auth_tokens SET used_at = NOW() WHERE id = ?", [tk.id]);
    // Invalidar cualquier otro token de reseteo pendiente del usuario
    await db.query(
      "DELETE FROM auth_tokens WHERE user_id = ? AND type = 'reset_password' AND used_at IS NULL",
      [tk.user_id]
    );

    res.json({ data: { reset: true } });
  } catch (error) {
    console.error("[Auth] Error en reset-password:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// -----------------------------------------------
// GET /auth/me
// Header: Authorization: Bearer <token>
// -----------------------------------------------
authRouter.get("/me", requireAuth, async (req, res) => {
  const { userId } = (req as Request & { user: { userId: string } }).user;

  try {
    const [rows] = await db.query<DbUser[]>(
      "SELECT id, email, first_name, last_name, phone, role, email_verified, created_at, updated_at FROM users WHERE id = ? AND deleted_at IS NULL",
      [userId]
    );
    const user = rows[0];

    if (!user) {
      res.status(404).json({ error: "Usuario no encontrado" });
      return;
    }

    res.json({ data: { ...user, pending_email: await pendingEmailOf(userId) } });
  } catch (error) {
    console.error("[Auth] Error en /me:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// -----------------------------------------------
// PATCH /auth/me - actualizar nombre, apellido y teléfono
// Body: { first_name, last_name, phone? }
// -----------------------------------------------
authRouter.patch("/me", requireAuth, async (req, res) => {
  const { userId } = (req as Request & { user: { userId: string } }).user;
  const body = parseBody(profileSchema, req, res);
  if (!body) return;
  const { first_name, last_name, phone } = body;
  // Si el formulario no envía el teléfono, se conserva el guardado: antes se
  // borraba al editar sólo nombre y apellido.
  const keepPhone = !Object.prototype.hasOwnProperty.call(req.body ?? {}, "phone");

  try {
    // NOW() reemplaza datetime('now') de SQLite
    if (keepPhone) {
      await db.query(
        `UPDATE users SET first_name = ?, last_name = ?, updated_at = NOW() WHERE id = ?`,
        [first_name, last_name, userId]
      );
    } else {
      await db.query(
        `UPDATE users SET first_name = ?, last_name = ?, phone = ?, updated_at = NOW() WHERE id = ?`,
        [first_name, last_name, phone, userId]
      );
    }

    const [rows] = await db.query<DbUser[]>(
      "SELECT id, email, first_name, last_name, phone, role, email_verified, created_at, updated_at FROM users WHERE id = ?",
      [userId]
    );

    res.json({ data: rows[0] });
  } catch (error) {
    console.error("[Auth] Error en PATCH /me:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

/** Email nuevo pendiente de confirmación (enlace vigente y sin usar), o null. */
async function pendingEmailOf(userId: string): Promise<string | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT new_email FROM auth_tokens
     WHERE user_id = ? AND type = 'change_email' AND used_at IS NULL AND expires_at > UTC_TIMESTAMP()
     ORDER BY created_at DESC LIMIT 1`,
    [userId]
  );
  return (rows[0]?.new_email as string | undefined) ?? null;
}

// -----------------------------------------------
// POST /auth/email-change
// Body: { new_email, current_password }. Sólo cuentas de cliente (como
// CU-20: las cuentas del personal no se gestionan desde la tienda).
// No cambia nada todavía: guarda el correo nuevo en un token de un solo
// uso, envía el enlace de confirmación al correo NUEVO y avisa al ACTUAL.
// -----------------------------------------------
authRouter.post("/email-change", requireAuth, async (req, res) => {
  const { userId } = (req as Request & { user: { userId: string } }).user;
  const body = parseBody(emailChangeSchema, req, res);
  if (!body) return;
  const newEmail = body.new_email;

  // El cupo se cuenta antes de comparar la contraseña: también limita los
  // intentos de adivinarla desde una sesión abierta.
  const wait = takeQuota(`mail:email_change:${userId}`, EMAIL_CHANGE_LIMIT, EMAIL_CHANGE_WINDOW_MS);
  if (wait !== null) {
    tooMany(res, wait, "Hiciste varios pedidos de cambio de email. Esperá unos minutos antes de intentar de nuevo.");
    return;
  }

  try {
    const [rows] = await db.query<DbUser[]>(
      "SELECT id, email, password, first_name, role FROM users WHERE id = ? LIMIT 1",
      [userId]
    );
    const user = rows[0];
    if (!user) {
      res.status(404).json({ error: "Usuario no encontrado" });
      return;
    }
    if (user.role !== "customer") {
      res.status(403).json({ error: "El cambio de email está disponible para cuentas de cliente." });
      return;
    }
    if (!(await bcrypt.compare(body.current_password, user.password))) {
      res.status(400).json({ error: "La contraseña actual no es correcta" });
      return;
    }
    if (newEmail === user.email.toLowerCase()) {
      res.status(400).json({ error: "Ese ya es el email de tu cuenta" });
      return;
    }
    const [taken] = await db.query<RowDataPacket[]>(
      "SELECT id FROM users WHERE email = ? AND id <> ? LIMIT 1",
      [newEmail, userId]
    );
    if (taken.length > 0) {
      res.status(409).json({ error: "Ya existe una cuenta con ese email" });
      return;
    }
    const domainProblem = await emailDomainError(newEmail);
    if (domainProblem) {
      res.status(400).json({ error: domainProblem });
      return;
    }

    // Un solo pedido vigente por cliente: el nuevo reemplaza al anterior.
    const { raw, hash } = generateToken();
    await db.query("DELETE FROM auth_tokens WHERE user_id = ? AND type = 'change_email'", [userId]);
    await db.query(
      `INSERT INTO auth_tokens (id, user_id, token_hash, type, new_email, expires_at)
       VALUES (?, ?, ?, 'change_email', ?, TIMESTAMPADD(MINUTE, ?, UTC_TIMESTAMP()))`,
      [randomUUID(), userId, hash, newEmail, EMAIL_CHANGE_TTL_MINUTES]
    );

    // El enlace es lo único que permite completar el cambio: si no se pudo
    // enviar, se descarta el pedido y se informa, en lugar de mostrarlo como
    // enviado. En producción, la falta de proveedor también cuenta como fallo;
    // en desarrollo el correo queda en el log para poder probar el circuito.
    let failed = false;
    let delivered = false;
    try {
      delivered = await sendEmailChangeConfirmation(newEmail, raw, user.first_name);
    } catch (error) {
      failed = true;
      console.error("[Auth] No se pudo enviar el correo de confirmación de cambio de email:", error);
    }
    if (failed || (!delivered && process.env.NODE_ENV === "production")) {
      await db.query("DELETE FROM auth_tokens WHERE user_id = ? AND type = 'change_email'", [userId]);
      res.status(503).json({ error: "No pudimos enviar el correo de confirmación. Probá de nuevo en unos minutos." });
      return;
    }
    await mailOrLog("aviso de cambio de email", () => sendEmailChangeNotice(user.email, newEmail, user.first_name));

    res.json({ data: { pending_email: newEmail, expires_in_minutes: EMAIL_CHANGE_TTL_MINUTES } });
  } catch (error) {
    console.error("[Auth] Error en POST /email-change:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// -----------------------------------------------
// POST /auth/email-change/confirm
// Body: { token }. No exige sesión: el enlace puede abrirse en otro
// dispositivo. En una transacción valida el token, vuelve a comprobar que
// el correo siga libre, aplica el cambio (queda verificado, porque el
// titular demostró recibir correo ahí), consume el token, invalida los
// enlaces pendientes emitidos para el correo anterior y audita el cambio.
// -----------------------------------------------
class EmailChangeError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

authRouter.post("/email-change/confirm", async (req, res) => {
  const body = parseBody(emailChangeConfirmSchema, req, res);
  if (!body) return;

  try {
    const email = await withTransaction(async (conn) => {
      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT t.id, t.user_id, t.new_email, t.used_at, u.email AS old_email, u.role
         FROM auth_tokens t JOIN users u ON u.id = t.user_id
         WHERE t.token_hash = ? AND t.type = 'change_email' LIMIT 1 FOR UPDATE`,
        [hashToken(body.token)]
      );
      const tk = rows[0];
      const invalidLinkMessage = "El enlace es inválido o expiró. Pedí el cambio nuevamente desde tu perfil.";
      if (!tk || tk.used_at || !tk.new_email || tk.role !== "customer") {
        throw new EmailChangeError(400, invalidLinkMessage);
      }
      // La vigencia se comprueba en MySQL después de obtener el bloqueo.
      const [consumed] = await conn.query<ResultSetHeader>(
        "UPDATE auth_tokens SET used_at = UTC_TIMESTAMP() WHERE id = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP()",
        [tk.id]
      );
      if (consumed.affectedRows !== 1) {
        throw new EmailChangeError(400, invalidLinkMessage);
      }
      const [taken] = await conn.query<RowDataPacket[]>(
        "SELECT id FROM users WHERE email = ? AND id <> ? LIMIT 1 FOR UPDATE",
        [tk.new_email, tk.user_id]
      );
      if (taken.length > 0) {
        throw new EmailChangeError(409, "Ese email ya está en uso por otra cuenta.");
      }
      await conn.query(
        "UPDATE users SET email = ?, email_verified = 1, updated_at = NOW() WHERE id = ?",
        [tk.new_email, tk.user_id]
      );
      await conn.query(
        "DELETE FROM auth_tokens WHERE user_id = ? AND used_at IS NULL AND id <> ?",
        [tk.user_id, tk.id]
      );
      await logAudit({
        action: "user_email_change", entityType: "user", entityId: String(tk.user_id), userId: String(tk.user_id),
        previous: { email: tk.old_email }, next: { email: tk.new_email }, ip: req.ip ?? null,
      }, conn);
      return String(tk.new_email);
    });
    res.json({ data: { email } });
  } catch (error) {
    if (error instanceof EmailChangeError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    if ((error as { code?: string }).code === "ER_DUP_ENTRY") {
      res.status(409).json({ error: "Ese email ya está en uso por otra cuenta." });
      return;
    }
    console.error("[Auth] Error en POST /email-change/confirm:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// -----------------------------------------------
// GET /auth/orders - pedidos del usuario autenticado
// -----------------------------------------------
authRouter.get("/orders", requireAuth, async (req, res) => {
  const { userId } = (req as Request & { user: { userId: string } }).user;

  try {
    const [orders] = await db.query<DbOrder[]>(
      "SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC",
      [userId]
    );

    // Para cada pedido se obtienen los ítems con nombre del producto
    const ordersWithItems = await Promise.all(
      orders.map(async (order) => {
        const [items] = await db.query<RowDataPacket[]>(
          `SELECT oi.*, p.name AS product_name, p.slug AS product_slug
           FROM order_items oi
           JOIN products p ON p.id = oi.product_id
           WHERE oi.order_id = ?`,
          [order.id]
        );
        return { ...order, items };
      })
    );

    res.json({ data: ordersWithItems });
  } catch (error) {
    console.error("[Auth] Error en GET /orders:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// -----------------------------------------------
// GET /auth/orders/:id - detalle completo de un pedido
// -----------------------------------------------
authRouter.get("/orders/:id", requireAuth, async (req, res) => {
  const { userId } = (req as Request & { user: { userId: string } }).user;
  const { id } = req.params;

  try {
    const [orderRows] = await db.query<DbOrder[]>(
      "SELECT * FROM orders WHERE id = ? AND user_id = ?",
      [id, userId]
    );
    const order = orderRows[0];

    if (!order) {
      res.status(404).json({ error: "Pedido no encontrado" });
      return;
    }

    // Ítems enriquecidos con imagen y datos del producto
    const [items] = await db.query<RowDataPacket[]>(
      `SELECT oi.*,
              p.name  AS product_name,
              p.slug  AS product_slug,
              p.sku   AS product_sku,
              (SELECT image_url FROM product_images
               WHERE product_id = p.id ORDER BY sort_order LIMIT 1) AS product_image
       FROM order_items oi
       JOIN products p ON p.id = oi.product_id
       WHERE oi.order_id = ?`,
      [id]
    );

    res.json({ data: { ...order, items } });
  } catch (error) {
    console.error("[Auth] Error en GET /orders/:id:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// -----------------------------------------------
// GET /auth/addresses - listar direcciones del usuario
// -----------------------------------------------
authRouter.get("/addresses", requireAuth, async (req, res) => {
  const { userId } = (req as Request & { user: { userId: string } }).user;

  try {
    // Nota: MySQL no tiene rowid; se ordena por is_default DESC y created_at como proxy de orden de inserción
    const [addresses] = await db.query<DbAddress[]>(
      "SELECT * FROM addresses WHERE user_id = ? ORDER BY is_default DESC, created_at ASC",
      [userId]
    );
    res.json({ data: addresses });
  } catch (error) {
    console.error("[Auth] Error en GET /addresses:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// -----------------------------------------------
// POST /auth/addresses - crear nueva dirección
// Body: { street, number, floor?, apartment?, city, province, postal_code, country?, is_default? }
// -----------------------------------------------
authRouter.post("/addresses", requireAuth, async (req, res) => {
  const { userId } = (req as Request & { user: { userId: string } }).user;
  const { street, number, floor, apartment, city, province, postal_code, country, is_default } =
    req.body as Partial<DbAddress>;

  const problem = addressError({ street, number, city, province, postal_code });
  if (problem) {
    res.status(400).json({ error: problem });
    return;
  }

  try {
    // Si se marca como predeterminada, quitar el flag de las demás
    if (is_default) {
      await db.query("UPDATE addresses SET is_default = 0 WHERE user_id = ?", [userId]);
    }

    const newAddressId = randomUUID();

    await db.query(
      `INSERT INTO addresses (id, user_id, street, number, floor, apartment, city, province, postal_code, country, is_default)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newAddressId,
        userId,
        (street as string).trim(),
        (number as string).trim(),
        typeof floor === "string" ? floor.trim() : null,
        typeof apartment === "string" ? apartment.trim() : null,
        (city as string).trim(),
        (province as string).trim(),
        normalizePostalCode(postal_code),
        typeof country === "string" ? country.trim() : "Argentina",
        is_default ? 1 : 0,
      ]
    );

    // Recuperar la dirección creada usando el UUID conocido
    const [rows] = await db.query<DbAddress[]>(
      "SELECT * FROM addresses WHERE id = ?",
      [newAddressId]
    );
    res.status(201).json({ data: rows[0] });
  } catch (error) {
    console.error("[Auth] Error en POST /addresses:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// -----------------------------------------------
// PUT /auth/addresses/:id - actualizar una dirección existente
// -----------------------------------------------
authRouter.put("/addresses/:id", requireAuth, async (req, res) => {
  const { userId } = (req as Request & { user: { userId: string } }).user;
  const { id } = req.params;
  const { street, number, floor, apartment, city, province, postal_code, country, is_default } =
    req.body as Partial<DbAddress>;

  const problem = addressError({ street, number, city, province, postal_code });
  if (problem) {
    res.status(400).json({ error: problem });
    return;
  }

  try {
    const [existing] = await db.query<RowDataPacket[]>(
      "SELECT id FROM addresses WHERE id = ? AND user_id = ?",
      [id, userId]
    );

    if (existing.length === 0) {
      res.status(404).json({ error: "Dirección no encontrada" });
      return;
    }

    if (is_default) {
      await db.query("UPDATE addresses SET is_default = 0 WHERE user_id = ?", [userId]);
    }

    await db.query(
      `UPDATE addresses
       SET street = ?, number = ?, floor = ?, apartment = ?, city = ?, province = ?, postal_code = ?, country = ?, is_default = ?
       WHERE id = ? AND user_id = ?`,
      [
        (street as string).trim(),
        (number as string).trim(),
        typeof floor === "string" ? floor.trim() : null,
        typeof apartment === "string" ? apartment.trim() : null,
        (city as string).trim(),
        (province as string).trim(),
        normalizePostalCode(postal_code),
        typeof country === "string" ? country.trim() : "Argentina",
        is_default ? 1 : 0,
        id,
        userId,
      ]
    );

    const [rows] = await db.query<DbAddress[]>(
      "SELECT * FROM addresses WHERE id = ?",
      [id]
    );
    res.json({ data: rows[0] });
  } catch (error) {
    console.error("[Auth] Error en PUT /addresses/:id:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// -----------------------------------------------
// DELETE /auth/addresses/:id - eliminar una dirección
// -----------------------------------------------
authRouter.delete("/addresses/:id", requireAuth, async (req, res) => {
  const { userId } = (req as Request & { user: { userId: string } }).user;
  const { id } = req.params;

  try {
    const [existing] = await db.query<RowDataPacket[]>(
      "SELECT id FROM addresses WHERE id = ? AND user_id = ?",
      [id, userId]
    );

    if (existing.length === 0) {
      res.status(404).json({ error: "Dirección no encontrada" });
      return;
    }

    await db.query("DELETE FROM addresses WHERE id = ? AND user_id = ?", [id, userId]);
    res.json({ data: { deleted: true } });
  } catch (error) {
    console.error("[Auth] Error en DELETE /addresses/:id:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// -----------------------------------------------
// PATCH /auth/addresses/:id/default - marcar como predeterminada
// -----------------------------------------------
authRouter.patch("/addresses/:id/default", requireAuth, async (req, res) => {
  const { userId } = (req as Request & { user: { userId: string } }).user;
  const { id } = req.params;

  try {
    const [existing] = await db.query<RowDataPacket[]>(
      "SELECT id FROM addresses WHERE id = ? AND user_id = ?",
      [id, userId]
    );

    if (existing.length === 0) {
      res.status(404).json({ error: "Dirección no encontrada" });
      return;
    }

    // Quitar flag de todas y poner en la seleccionada
    await db.query("UPDATE addresses SET is_default = 0 WHERE user_id = ?", [userId]);
    await db.query("UPDATE addresses SET is_default = 1 WHERE id = ?", [id]);

    const [addresses] = await db.query<DbAddress[]>(
      "SELECT * FROM addresses WHERE user_id = ? ORDER BY is_default DESC, created_at ASC",
      [userId]
    );

    res.json({ data: addresses });
  } catch (error) {
    console.error("[Auth] Error en PATCH /addresses/:id/default:", error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
});

// ===============================================
// NOTIFICACIONES INTERNAS
// ===============================================

interface DbNotification extends RowDataPacket {
  id: string;
  type: string;
  title: string;
  message: string;
  is_read: number;
  link: string | null;
  created_at: string;
}

// -----------------------------------------------
// GET /auth/notifications
// Devuelve las últimas 50 notificaciones del usuario
// con el conteo de no leídas en meta.
// -----------------------------------------------
authRouter.get("/notifications", requireAuth, async (req, res) => {
  const { userId } = (req as Request & { user: { userId: string } }).user;
  try {
    const [rows] = await db.query<DbNotification[]>(
      `SELECT id, type, title, message, is_read, link, created_at
       FROM notifications
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT 50`,
      [userId]
    );

    const unread_count = rows.filter((n) => n.is_read === 0).length;
    res.json({ data: rows, meta: { unread_count } });
  } catch (error) {
    console.error("[Auth] Error en GET /notifications:", error);
    res.status(500).json({ error: "Error al obtener las notificaciones" });
  }
});

// -----------------------------------------------
// PATCH /auth/notifications/read-all
// Marca todas las notificaciones del usuario como leídas.
// DEBE estar ANTES de /:id/read para que Express no
// interprete "read-all" como un :id.
// -----------------------------------------------
authRouter.patch("/notifications/read-all", requireAuth, async (req, res) => {
  const { userId } = (req as Request & { user: { userId: string } }).user;
  try {
    await db.query(
      "UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0",
      [userId]
    );
    res.json({ success: true });
  } catch (error) {
    console.error("[Auth] Error en PATCH /notifications/read-all:", error);
    res.status(500).json({ error: "Error al actualizar las notificaciones" });
  }
});

// -----------------------------------------------
// PATCH /auth/notifications/:id/read
// Marca una notificación específica como leída.
// Valida que pertenezca al usuario autenticado.
// -----------------------------------------------
authRouter.patch("/notifications/:id/read", requireAuth, async (req, res) => {
  const { userId } = (req as Request & { user: { userId: string } }).user;
  const { id } = req.params;
  try {
    const [rows] = await db.query<RowDataPacket[]>(
      "SELECT id FROM notifications WHERE id = ? AND user_id = ? LIMIT 1",
      [id, userId]
    );
    if (!rows[0]) {
      res.status(404).json({ error: "Notificación no encontrada" });
      return;
    }
    await db.query(
      "UPDATE notifications SET is_read = 1 WHERE id = ?",
      [id]
    );
    res.json({ success: true });
  } catch (error) {
    console.error("[Auth] Error en PATCH /notifications/:id/read:", error);
    res.status(500).json({ error: "Error al marcar la notificación" });
  }
});
