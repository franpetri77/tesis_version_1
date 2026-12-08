// =============================================
// RUTAS DEL CATÁLOGO PÚBLICO
// GET /catalog/products        - listado con filtros y paginación
// GET /catalog/products/:slug  - detalle de producto
// GET /catalog/products/featured - productos destacados
// GET /catalog/categories      - todas las categorías activas
// =============================================

import { Router } from "express";
import type { Request, Response, NextFunction } from "express";
import { randomUUID } from "crypto";
import jwt from "jsonwebtoken";
import type { RowDataPacket } from "mysql2";
import db from "../db/database";
import { attachClassification } from "../services/productClassification";
import { requireAuth } from "./auth";
import { dispatch, notifyNewReview } from "../services/notifications";
import { getRecommendedProducts, type RecommendationContext } from "../services/recommendations";

// Mismo secreto que en auth.ts; se extrae para el endpoint de visitas (token opcional)
import { JWT_SECRET } from "../config/jwt";

interface AuthRequest extends Request {
  user: { userId: string; role: string };
}
const castAuth = requireAuth as unknown as (req: Request, res: Response, next: NextFunction) => void;

interface ReviewRow extends RowDataPacket {
  id: string;
  product_id: string;
  user_id: string;
  user_first_name: string;
  user_last_name: string;
  rating: number;
  title: string | null;
  body: string;
  created_at: string;
}

export const catalogRouter = Router();

// -----------------------------------------------
// Tipos internos de la capa de datos
// -----------------------------------------------
interface DbProduct extends RowDataPacket {
  id: string;
  name: string;
  slug: string;
  short_description: string | null;
  description: string | null;
  sku: string;
  price: number;
  compare_price: number | null;
  category_id: string;
  category_name: string;
  category_slug: string;
  stock_quantity: number;
  is_active: number;
  is_featured: number;
  brand: string | null;
  model: string | null;
  created_at: string;
  updated_at: string;
}

interface DbImage extends RowDataPacket {
  id: string;
  image_url: string;
  alt_text: string | null;
  sort_order: number;
}

// -----------------------------------------------
// Helper: obtiene imágenes de un producto
// -----------------------------------------------
async function attachImages(productId: string): Promise<DbImage[]> {
  const [rows] = await db.query<DbImage[]>(
    "SELECT id, image_url, alt_text, sort_order FROM product_images WHERE product_id = ? ORDER BY sort_order ASC",
    [productId]
  );
  return rows;
}

async function sendRecommendations(req: Request, res: Response, context: RecommendationContext) {
  const rawLimit = req.query.limit ?? "4";
  const limit = typeof rawLimit === "string" && /^\d{1,2}$/.test(rawLimit) ? Number(rawLimit) : 0;
  if (limit < 1 || limit > 12) {
    res.status(400).json({ error: "El límite debe ser un entero entre 1 y 12" });
    return;
  }

  try {
    const rows = await getRecommendedProducts(context, limit);
    const matched = rows.some((row) => Boolean(row.matched_category));
    const data = await Promise.all(rows.map(async ({ matched_category, ...product }) => ({
      ...product,
      images: await attachImages(product.id),
    })));
    res.json({ data, matched });
  } catch (error) {
    console.error("[Catalog] Error obteniendo recomendaciones:", error);
    res.status(500).json({ error: "Error al obtener las recomendaciones" });
  }
}

catalogRouter.get("/recommendations", async (req, res) => {
  const productId = req.query.product_id;
  if (productId !== undefined && (typeof productId !== "string" || !productId.trim() || productId.length > 50)) {
    res.status(400).json({ error: "Producto inválido" });
    return;
  }
  await sendRecommendations(req, res, productId
    ? { kind: "product", productId }
    : { kind: "catalog" });
});

catalogRouter.get("/recommendations/personal", (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
}, castAuth, async (req, res) => {
  const orderId = req.query.order_id;
  if (orderId !== undefined && (typeof orderId !== "string" || !orderId.trim() || orderId.length > 50)) {
    res.status(400).json({ error: "Pedido inválido" });
    return;
  }
  const { userId } = (req as AuthRequest).user;
  await sendRecommendations(req, res, orderId
    ? { kind: "order", userId, orderId }
    : { kind: "history", userId });
});

// Public vocabulary: only tags attached to products visible in the catalog.
catalogRouter.get("/tags", async (_req, res) => {
  try {
    const [rows] = await db.query<RowDataPacket[]>(`SELECT t.id,t.name,t.slug,COUNT(DISTINCT p.id) AS product_count
      FROM product_tags t JOIN product_tag_map m ON m.tag_id=t.id JOIN products p ON p.id=m.product_id
      WHERE p.is_active=1 GROUP BY t.id,t.name,t.slug ORDER BY t.name`);
    res.json({data:rows});
  } catch { res.status(500).json({error:"Error al obtener etiquetas"}); }
});

// -----------------------------------------------
// GET /catalog/categories
// Devuelve todas las categorías activas ordenadas por sort_order
// -----------------------------------------------
catalogRouter.get("/categories", async (_req, res) => {
  try {
    const [categories] = await db.query<RowDataPacket[]>(
      "SELECT id, name, slug, description, image_url, parent_id, sort_order FROM categories WHERE is_active = 1 ORDER BY sort_order ASC"
    );
    res.json({ data: categories });
  } catch (error) {
    console.error("[Catalog] Error en GET /categories:", error);
    res.status(500).json({ error: "Error al obtener las categorías" });
  }
});

// -----------------------------------------------
// GET /catalog/products/featured
// Devuelve los N productos marcados como is_featured
// Query param: limit (default 8)
// -----------------------------------------------
catalogRouter.get("/products/featured", async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit as string) || 8, 20);

  try {
    const [rows] = await db.query<DbProduct[]>(
      `SELECT p.*, c.name as category_name, c.slug as category_slug
       FROM products p
       JOIN categories c ON c.id = p.category_id
       WHERE p.is_active = 1 AND p.is_featured = 1 AND p.stock_quantity > 0
       ORDER BY CASE WHEN p.compare_price > p.price THEN (p.compare_price - p.price) / p.compare_price ELSE 0 END DESC,
                p.created_at DESC
       LIMIT ?`,
      [limit]
    );

    const data = await Promise.all(rows.map(async (p) => ({ ...await attachClassification(db,p), images: await attachImages(p.id) })));
    res.json({ data });
  } catch (error) {
    console.error("[Catalog] Error en GET /products/featured:", error);
    res.status(500).json({ error: "Error al obtener los productos destacados" });
  }
});

// -----------------------------------------------
// GET /catalog/products
// Listado con filtros: category, search, min_price, max_price, sort, page, limit
// -----------------------------------------------
catalogRouter.get("/products", async (req, res) => {
  const {
    category,
    search,
    min_price,
    max_price,
    sort = "newest",
    page = "1",
    limit = "24",
    featured,
    tag,
  } = req.query as Record<string, string>;

  const pageNum = Math.max(1, parseInt(page) || 1);
  const limitNum = Math.min(parseInt(limit) || 24, 100);
  const offset = (pageNum - 1) * limitNum;

  // Construir condiciones WHERE dinámicamente
  const conditions: string[] = ["p.is_active = 1"];
  const params: (string | number)[] = [];

  if (featured === "1" || featured === "true") {
    conditions.push("p.is_featured = 1");
  }

  if (category) {
    conditions.push("c.slug = ?");
    params.push(category);
  }

  if (tag !== undefined) {
    if (typeof tag !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(tag) || tag.length > 100) { res.status(400).json({error:"Etiqueta inválida"}); return; }
    conditions.push("EXISTS (SELECT 1 FROM product_tag_map tm JOIN product_tags t ON t.id=tm.tag_id WHERE tm.product_id=p.id AND t.slug=?)");
    params.push(tag);
  }
  if (search) {
    conditions.push("(p.name LIKE ? OR p.description LIKE ? OR p.sku LIKE ? OR p.brand LIKE ? OR EXISTS (SELECT 1 FROM product_tag_map sm JOIN product_tags st ON st.id=sm.tag_id WHERE sm.product_id=p.id AND st.name LIKE ?))");
    const like = `%${search}%`;
    params.push(like, like, like, like, like);
  }

  if (min_price) {
    conditions.push("p.price >= ?");
    params.push(parseFloat(min_price));
  }

  if (max_price) {
    conditions.push("p.price <= ?");
    params.push(parseFloat(max_price));
  }

  const where = conditions.join(" AND ");

  // ─── Ordenamiento ────────────────────────────────────────────────────────
  // Regla fija: primero productos CON stock, luego sin stock.
  // Dentro de los con stock, el criterio secundario varía según `sort`.
  // ─────────────────────────────────────────────────────────────────────────
  const stockFirst = "CASE WHEN p.stock_quantity > 0 THEN 0 ELSE 1 END ASC";
  const discountDesc = "CASE WHEN p.compare_price > p.price THEN (p.compare_price - p.price) / p.compare_price ELSE 0 END DESC";

  const secondarySortMap: Record<string, string> = {
    newest:     `${discountDesc}, p.created_at DESC`,
    price_asc:  "p.price ASC",
    price_desc: "p.price DESC",
    name_asc:   "p.name ASC",
  };
  const secondaryOrder = secondarySortMap[sort] ?? `${discountDesc}, p.created_at DESC`;
  const orderBy = `${stockFirst}, ${secondaryOrder}`;

  try {
    // Contar total para paginación (params sin limit/offset)
    const [countRows] = await db.query<RowDataPacket[]>(
      `SELECT COUNT(*) as count
       FROM products p
       JOIN categories c ON c.id = p.category_id
       WHERE ${where}`,
      params
    );
    const total = (countRows[0] as { count: number }).count;

    // Obtener la página solicitada
    const [rows] = await db.query<DbProduct[]>(
      `SELECT p.*, c.name as category_name, c.slug as category_slug
       FROM products p
       JOIN categories c ON c.id = p.category_id
       WHERE ${where}
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`,
      [...params, limitNum, offset]
    );

    const data = await Promise.all(rows.map(async (p) => ({ ...await attachClassification(db,p), images: await attachImages(p.id) })));

    res.json({
      data,
      meta: {
        total_count: total,
        page: pageNum,
        limit: limitNum,
        total_pages: Math.ceil(total / limitNum),
      },
    });
  } catch (error) {
    console.error("[Catalog] Error en GET /products:", error);
    res.status(500).json({ error: "Error al obtener los productos" });
  }
});

// -----------------------------------------------
// GET /catalog/products/:slug
// Detalle completo de un producto por su slug
// -----------------------------------------------
catalogRouter.get("/products/:slug", async (req, res) => {
  const { slug } = req.params;

  try {
    const [rows] = await db.query<DbProduct[]>(
      `SELECT p.*, c.name as category_name, c.slug as category_slug
       FROM products p
       JOIN categories c ON c.id = p.category_id
       WHERE p.slug = ? AND p.is_active = 1
       LIMIT 1`,
      [slug]
    );
    const product = rows[0];

    if (!product) {
      res.status(404).json({ error: "Producto no encontrado" });
      return;
    }

    const images = await attachImages(product.id);
    res.json({ data: { ...await attachClassification(db,product), images } });
  } catch (error) {
    console.error("[Catalog] Error en GET /products/:slug:", error);
    res.status(500).json({ error: "Error al obtener el producto" });
  }
});

// -----------------------------------------------
// GET /catalog/products/:productId/reviews
// Reseñas aprobadas de un producto con promedio
// -----------------------------------------------
catalogRouter.get("/products/:productId/reviews", async (req, res) => {
  const { productId } = req.params;
  try {
    const [pRows] = await db.query<RowDataPacket[]>(
      "SELECT id FROM products WHERE id = ? AND is_active = 1 LIMIT 1",
      [productId]
    );
    if (!pRows[0]) {
      res.status(404).json({ error: "Producto no encontrado" });
      return;
    }

    const [reviews] = await db.query<ReviewRow[]>(
      `SELECT r.id, r.product_id, r.user_id,
              u.first_name AS user_first_name,
              u.last_name  AS user_last_name,
              r.rating, r.title, r.body, r.created_at
       FROM product_reviews r
       JOIN users u ON u.id = r.user_id
       WHERE r.product_id = ? AND r.is_approved = 1
       ORDER BY r.created_at DESC`,
      [productId]
    );

    const total = reviews.length;
    const average_rating =
      total > 0
        ? Math.round((reviews.reduce((s, r) => s + r.rating, 0) / total) * 10) / 10
        : 0;

    res.json({ data: reviews, meta: { total, average_rating } });
  } catch (error) {
    console.error("[Catalog] Error obteniendo reseñas:", error);
    res.status(500).json({ error: "Error al obtener las reseñas" });
  }
});

// -----------------------------------------------
// Precondición de la reseña: haber comprado el producto, es decir, tener
// un pedido pagado (o en una etapa posterior) que lo incluya. Una sola
// reseña por producto y usuario.
// -----------------------------------------------
export const PURCHASED_ORDER_STATUSES = ["paid", "processing", "ready_to_ship", "shipped", "delivered"];

type ReviewBlock = "purchase_required" | "already_reviewed";

async function reviewBlock(productId: string, userId: string): Promise<ReviewBlock | null> {
  const [existing] = await db.query<RowDataPacket[]>(
    "SELECT id FROM product_reviews WHERE product_id = ? AND user_id = ? LIMIT 1",
    [productId, userId]
  );
  if (existing.length > 0) return "already_reviewed";
  const [bought] = await db.query<RowDataPacket[]>(
    `SELECT 1 FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE oi.product_id = ? AND o.user_id = ? AND o.status IN (?) LIMIT 1`,
    [productId, userId, PURCHASED_ORDER_STATUSES]
  );
  return bought.length > 0 ? null : "purchase_required";
}

const REVIEW_BLOCK_MESSAGE: Record<ReviewBlock, { status: number; error: string }> = {
  purchase_required: { status: 403, error: "Sólo podés reseñar productos que compraste" },
  already_reviewed:  { status: 409, error: "Ya dejaste una reseña para este producto" },
};

// -----------------------------------------------
// GET /catalog/products/:productId/reviews/eligibility
// ¿El usuario con sesión puede reseñar este producto? (requiere auth)
// -----------------------------------------------
catalogRouter.get("/products/:productId/reviews/eligibility", castAuth, async (req, res) => {
  try {
    const block = await reviewBlock(req.params.productId, (req as AuthRequest).user.userId);
    res.json({ can_review: block === null, reason: block });
  } catch (error) {
    console.error("[Catalog] Error comprobando la reseña:", error);
    res.status(500).json({ error: "Error al comprobar la reseña" });
  }
});

// -----------------------------------------------
// POST /catalog/products/:productId/reviews
// Crea una reseña (requiere auth y haber comprado el producto)
// -----------------------------------------------
catalogRouter.post("/products/:productId/reviews", castAuth, async (req, res) => {
  const { productId } = req.params;
  const authReq = req as AuthRequest;
  const { rating, title, body } = req.body as {
    rating?: unknown;
    title?: string;
    body?: string;
  };

  const ratingNum = Number(rating);
  if (!Number.isInteger(ratingNum) || ratingNum < 1 || ratingNum > 5) {
    res.status(400).json({ error: "El rating debe ser un número entero entre 1 y 5" });
    return;
  }
  if (!body?.trim()) {
    res.status(400).json({ error: "El comentario no puede estar vacío" });
    return;
  }

  try {
    const [pRows] = await db.query<RowDataPacket[]>(
      "SELECT id FROM products WHERE id = ? AND is_active = 1 LIMIT 1",
      [productId]
    );
    if (!pRows[0]) {
      res.status(404).json({ error: "Producto no encontrado" });
      return;
    }

    // Una reseña por producto, y sólo de quien lo compró
    const block = await reviewBlock(productId, authReq.user.userId);
    if (block) {
      const { status, error } = REVIEW_BLOCK_MESSAGE[block];
      res.status(status).json({ error });
      return;
    }

    const reviewId = randomUUID();
    await db.query(
      `INSERT INTO product_reviews
         (id, product_id, user_id, rating, title, body, is_approved, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, NOW())`,
      [reviewId, productId, authReq.user.userId, ratingNum, title?.trim() ?? null, body.trim()]
    );

    dispatch(`reseña ${reviewId}`, async () => {
      const [p] = await db.query<RowDataPacket[]>("SELECT name FROM products WHERE id = ?", [productId]);
      await notifyNewReview(String(p[0]?.name ?? "un producto"));
    });

    res.status(201).json({
      message: "Reseña enviada. Será publicada luego de ser aprobada.",
      review: { id: reviewId, rating: ratingNum, title: title?.trim() ?? null, body: body.trim() },
    });
  } catch (error) {
    console.error("[Catalog] Error creando reseña:", error);
    res.status(500).json({ error: "Error al guardar la reseña" });
  }
});

// -----------------------------------------------
// POST /catalog/products/:productId/view
// Registra una visita al detalle de un producto.
// Endpoint público: no requiere autenticación.
// Si el request incluye un Bearer token válido,
// se asocia la visita al usuario correspondiente.
// -----------------------------------------------
catalogRouter.post("/products/:productId/view", async (req, res) => {
  const { productId } = req.params;

  // Intentar extraer user_id del token si viene en el header (sin bloquear si no)
  let userId: string | null = null;
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith("Bearer ")) {
    try {
      const payload = jwt.verify(authHeader.slice(7), JWT_SECRET) as { userId: string };
      userId = payload.userId;
    } catch { /* token inválido o expirado — se registra como anónimo */ }
  }

  try {
    // Solo registrar si el producto existe y está activo (evita ruido de slugs inválidos)
    const [rows] = await db.query<RowDataPacket[]>(
      "SELECT id FROM products WHERE id = ? AND is_active = 1 LIMIT 1",
      [productId]
    );
    if (!rows[0]) {
      res.status(404).json({ error: "Producto no encontrado" });
      return;
    }

    await db.query(
      `INSERT INTO product_views (id, product_id, user_id, ip_address, created_at)
       VALUES (?, ?, ?, ?, NOW())`,
      [randomUUID(), productId, userId, req.ip ?? null]
    );

    res.status(201).json({ ok: true });
  } catch (error) {
    console.error("[Catalog] Error registrando visita:", error);
    res.status(500).json({ error: "Error al registrar la visita" });
  }
});
