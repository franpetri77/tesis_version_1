// =============================================
// ESQUEMA DE LA BASE DE DATOS - MYSQL
// Crea todas las tablas e índices si no existen.
// Se ejecuta al iniciar el servidor antes de aceptar requests.
//
// Diferencias clave respecto a SQLite:
//   - IDs como VARCHAR(50): soporta tanto los IDs cortos del seed
//     ("cat-tv") como UUIDs generados en la app (crypto.randomUUID)
//   - TINYINT(1) reemplaza INTEGER para booleanos
//   - DECIMAL(15,2) reemplaza REAL para precios (evita imprecisión flotante)
//   - DATETIME con DEFAULT CURRENT_TIMESTAMP reemplaza TEXT con datetime('now')
//   - ENUM reemplaza CHECK constraints para columnas de valores acotados
//   - Claves foráneas declaradas explícitamente con CONSTRAINT ... FOREIGN KEY
// =============================================

import type { Pool } from "mysql2/promise";

export async function initSchema(pool: Pool): Promise<void> {
  const conn = await pool.getConnection();
  try {
    // Desactivar FK checks durante la creación para evitar problemas de orden
    await conn.query("SET FOREIGN_KEY_CHECKS = 0");

    // -----------------------------------------------
    // TABLA: users (clientes y administradores)
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS users (
        id          VARCHAR(50)   NOT NULL,
        email       VARCHAR(255)  NOT NULL,
        password    VARCHAR(255)  NOT NULL,
        first_name  VARCHAR(100)  NOT NULL,
        last_name   VARCHAR(100)  NOT NULL,
        phone       VARCHAR(50)   NULL,
        role        ENUM('admin','customer','readonly') NOT NULL DEFAULT 'customer',
        created_at  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_users_email (email)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // TABLA: categories (árbol de categorías de productos)
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS categories (
        id          VARCHAR(50)   NOT NULL,
        name        VARCHAR(255)  NOT NULL,
        slug        VARCHAR(255)  NOT NULL,
        description TEXT          NULL,
        image_url   TEXT          NULL,
        parent_id   VARCHAR(50)   NULL,
        sort_order  INT           NOT NULL DEFAULT 0,
        is_active   TINYINT(1)    NOT NULL DEFAULT 1,
        PRIMARY KEY (id),
        UNIQUE KEY uq_categories_slug (slug),
        CONSTRAINT fk_categories_parent
          FOREIGN KEY (parent_id) REFERENCES categories(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // TABLA: products (catálogo de productos)
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS products (
        id                VARCHAR(50)    NOT NULL,
        name              VARCHAR(255)   NOT NULL,
        slug              VARCHAR(255)   NOT NULL,
        description       TEXT           NULL,
        short_description TEXT           NULL,
        sku               VARCHAR(100)   NOT NULL,
        price             DECIMAL(15,2)  NOT NULL,
        compare_price     DECIMAL(15,2)  NULL,
        category_id       VARCHAR(50)    NOT NULL,
        stock_quantity    INT            NOT NULL DEFAULT 0,
        is_active         TINYINT(1)     NOT NULL DEFAULT 1,
        is_featured       TINYINT(1)     NOT NULL DEFAULT 0,
        brand             VARCHAR(100)   NULL,
        model             VARCHAR(100)   NULL,
        weight            DOUBLE         NULL,
        metadata          TEXT           NULL,
        created_at        DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at        DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_products_slug (slug),
        UNIQUE KEY uq_products_sku (sku),
        KEY idx_products_category (category_id),
        KEY idx_products_featured (is_featured),
        CONSTRAINT fk_products_category
          FOREIGN KEY (category_id) REFERENCES categories(id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // TABLA: product_images (imágenes de cada producto)
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS product_images (
        id          VARCHAR(50)   NOT NULL,
        product_id  VARCHAR(50)   NOT NULL,
        image_url   TEXT          NOT NULL,
        alt_text    VARCHAR(255)  NULL,
        sort_order  INT           NOT NULL DEFAULT 0,
        PRIMARY KEY (id),
        CONSTRAINT fk_product_images_product
          FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // TABLA: product_tags (etiquetas para búsqueda y filtros)
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS product_tags (
        id    VARCHAR(50)   NOT NULL,
        name  VARCHAR(100)  NOT NULL,
        slug  VARCHAR(100)  NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_product_tags_slug (slug)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS product_tag_map (
        product_id  VARCHAR(50)  NOT NULL,
        tag_id      VARCHAR(50)  NOT NULL,
        PRIMARY KEY (product_id, tag_id),
        CONSTRAINT fk_ptm_product
          FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
        CONSTRAINT fk_ptm_tag
          FOREIGN KEY (tag_id) REFERENCES product_tags(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // TABLA: addresses (domicilios de entrega)
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS addresses (
        id          VARCHAR(50)   NOT NULL,
        user_id     VARCHAR(50)   NOT NULL,
        street      VARCHAR(255)  NOT NULL,
        number      VARCHAR(20)   NOT NULL,
        floor       VARCHAR(20)   NULL,
        apartment   VARCHAR(20)   NULL,
        city        VARCHAR(100)  NOT NULL,
        province    VARCHAR(100)  NOT NULL,
        postal_code VARCHAR(20)   NOT NULL,
        country     VARCHAR(100)  NOT NULL DEFAULT 'Argentina',
        is_default  TINYINT(1)    NOT NULL DEFAULT 0,
        -- created_at permite ordenar por orden de inserción (reemplaza el rowid de SQLite)
        created_at  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        CONSTRAINT fk_addresses_user
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // TABLA: orders (pedidos)
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS orders (
        id               VARCHAR(50)    NOT NULL,
        order_number     VARCHAR(50)    NOT NULL,
        user_id          VARCHAR(50)    NOT NULL,
        status           ENUM('pending','paid','processing','ready_to_ship','shipped','delivered','cancelled','refunded')
                         NOT NULL DEFAULT 'pending',
        subtotal         DECIMAL(15,2)  NOT NULL,
        discount_amount  DECIMAL(15,2)  NOT NULL DEFAULT 0,
        shipping_cost    DECIMAL(15,2)  NOT NULL DEFAULT 0,
        total            DECIMAL(15,2)  NOT NULL,
        delivery_method  ENUM('pickup','shipping') NOT NULL DEFAULT 'shipping',
        shipping_address TEXT           NULL,
        notes            TEXT           NULL,
        created_at       DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at       DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_orders_number (order_number),
        KEY idx_orders_user   (user_id),
        KEY idx_orders_status (status),
        CONSTRAINT fk_orders_user
          FOREIGN KEY (user_id) REFERENCES users(id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // TABLA: order_items (ítems de cada pedido)
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS order_items (
        id          VARCHAR(50)    NOT NULL,
        order_id    VARCHAR(50)    NOT NULL,
        product_id  VARCHAR(50)    NOT NULL,
        quantity    INT            NOT NULL,
        unit_price  DECIMAL(15,2)  NOT NULL,
        total_price DECIMAL(15,2)  NOT NULL,
        PRIMARY KEY (id),
        CONSTRAINT fk_order_items_order
          FOREIGN KEY (order_id)   REFERENCES orders(id)   ON DELETE CASCADE,
        CONSTRAINT fk_order_items_product
          FOREIGN KEY (product_id) REFERENCES products(id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // TABLA: payments (registros de pagos con Mercado Pago)
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS payments (
        id                VARCHAR(50)    NOT NULL,
        order_id          VARCHAR(50)    NOT NULL,
        mp_payment_id     VARCHAR(100)   NULL,
        mp_preference_id  VARCHAR(100)   NULL,
        status            ENUM('pending','approved','rejected','cancelled','refunded')
                          NOT NULL DEFAULT 'pending',
        amount            DECIMAL(15,2)  NULL,
        currency          VARCHAR(10)    NOT NULL DEFAULT 'ARS',
        payment_method    VARCHAR(100)   NULL,
        raw_response      TEXT           NULL,
        created_at        DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at        DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        CONSTRAINT fk_payments_order
          FOREIGN KEY (order_id) REFERENCES orders(id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // TABLA: promotions (cupones y descuentos)
    // Nota: valid_from/valid_until se guardan como VARCHAR('YYYY-MM-DD')
    // para mantener compatibilidad con comparaciones de string del código existente.
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS promotions (
        id                VARCHAR(50)    NOT NULL,
        code              VARCHAR(50)    NOT NULL,
        name              VARCHAR(255)   NOT NULL,
        description       TEXT           NULL,
        type              ENUM('percentage','fixed_amount','free_shipping') NOT NULL,
        value             DECIMAL(15,2)  NOT NULL,
        min_order_amount  DECIMAL(15,2)  NULL,
        max_uses          INT            NULL,
        current_uses      INT            NOT NULL DEFAULT 0,
        is_active         TINYINT(1)     NOT NULL DEFAULT 1,
        valid_from        VARCHAR(20)    NOT NULL,
        valid_until       VARCHAR(20)    NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_promotions_code (code)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // TABLA: stock_movements (historial de movimientos de stock)
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS stock_movements (
        id                VARCHAR(50)   NOT NULL,
        product_id        VARCHAR(50)   NOT NULL,
        type              ENUM('ingreso','egreso','ajuste','venta','devolucion') NOT NULL,
        quantity          INT           NOT NULL,
        previous_quantity INT           NOT NULL,
        new_quantity      INT           NOT NULL,
        reason            TEXT          NULL,
        reference_id      VARCHAR(50)   NULL,
        user_id           VARCHAR(50)   NULL,
        created_at        DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_stock_movements_product (product_id),
        CONSTRAINT fk_stock_movements_product
          FOREIGN KEY (product_id) REFERENCES products(id),
        CONSTRAINT fk_stock_movements_user
          FOREIGN KEY (user_id) REFERENCES users(id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // TABLA: audit_logs (auditoría de acciones del sistema)
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id             VARCHAR(50)   NOT NULL,
        action         VARCHAR(100)  NOT NULL,
        entity_type    VARCHAR(100)  NOT NULL,
        entity_id      VARCHAR(50)   NOT NULL,
        user_id        VARCHAR(50)   NULL,
        previous_value TEXT          NULL,
        new_value      TEXT          NULL,
        ip_address     VARCHAR(45)   NULL,
        created_at     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        CONSTRAINT fk_audit_logs_user
          FOREIGN KEY (user_id) REFERENCES users(id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // TABLA: notifications (notificaciones del sistema)
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS notifications (
        id         VARCHAR(50)   NOT NULL,
        user_id    VARCHAR(50)   NOT NULL,
        type       ENUM('order_new','order_status','stock_low','review_new','product_new','price_drop','offer','chat_message') NOT NULL,
        title      VARCHAR(255)  NOT NULL,
        message    TEXT          NOT NULL,
        is_read    TINYINT(1)    NOT NULL DEFAULT 0,
        link       VARCHAR(500)  NULL,
        created_at DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_notifications_user (user_id),
        CONSTRAINT fk_notifications_user
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // TABLA: product_reviews (reseñas de productos)
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS product_reviews (
        id          VARCHAR(50)   NOT NULL,
        product_id  VARCHAR(50)   NOT NULL,
        user_id     VARCHAR(50)   NOT NULL,
        rating      TINYINT       NOT NULL CHECK (rating BETWEEN 1 AND 5),
        title       VARCHAR(255)  NULL,
        body        TEXT          NOT NULL,
        is_approved TINYINT(1)    NOT NULL DEFAULT 0,
        created_at  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        CONSTRAINT fk_reviews_product
          FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
        CONSTRAINT fk_reviews_user
          FOREIGN KEY (user_id) REFERENCES users(id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // TABLA: product_views (visitas a fichas de producto)
    // Registrada desde el cliente al renderizar la página
    // de detalle; user_id nullable para visitantes anónimos.
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS product_views (
        id          VARCHAR(50)  NOT NULL,
        product_id  VARCHAR(50)  NOT NULL,
        user_id     VARCHAR(50)  NULL,
        ip_address  VARCHAR(45)  NULL,
        created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_product_views_product (product_id),
        KEY idx_product_views_created (created_at),
        CONSTRAINT fk_product_views_product
          FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // TABLA: auth_tokens (verificación de email y reseteo de contraseña)
    // Guarda solo el HASH del token (sha256), nunca el token en claro.
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS auth_tokens (
        id          VARCHAR(50)   NOT NULL,
        user_id     VARCHAR(50)   NOT NULL,
        token_hash  CHAR(64)      NOT NULL,
        type        ENUM('verify_email','reset_password','change_email') NOT NULL,
        new_email   VARCHAR(255)  NULL,
        expires_at  DATETIME      NOT NULL,
        used_at     DATETIME      NULL,
        created_at  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_auth_tokens_hash (token_hash),
        KEY idx_auth_tokens_user (user_id, type),
        CONSTRAINT fk_auth_tokens_user
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // Columna email_verified en users (idempotente).
    // MySQL no soporta "ADD COLUMN IF NOT EXISTS", así que
    // -----------------------------------------------
    // TABLA: quote_requests (solicitudes de presupuesto)
    // Consultas de empresas y revendedores por compras al por mayor.
    // user_id es opcional: el formulario es público y no exige cuenta.
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS quote_requests (
        id             VARCHAR(50)   NOT NULL,
        company        VARCHAR(255)  NULL,
        contact_name   VARCHAR(150)  NOT NULL,
        email          VARCHAR(255)  NOT NULL,
        phone          VARCHAR(50)   NULL,
        tax_id         VARCHAR(50)   NULL,
        products       TEXT          NOT NULL,
        estimated_qty  INT           NULL,
        message        TEXT          NULL,
        status         ENUM('pending','in_review','quoted','closed') NOT NULL DEFAULT 'pending',
        user_id        VARCHAR(50)   NULL,
        created_at     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_quote_requests_status  (status),
        KEY idx_quote_requests_created (created_at),
        CONSTRAINT fk_quote_requests_user
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // -----------------------------------------------
    // T9: MENSAJERÍA CLIENTE ↔ TIENDA
    // Una conversación por cliente (user_id único). Los punteros de lectura
    // guardan el id del último mensaje leído por cada lado: lo no leído es
    // lo del otro lado con id mayor. staff_last_read_id es compartido por
    // todo el personal (bandeja de equipo).
    // -----------------------------------------------
    await conn.query(`
      CREATE TABLE IF NOT EXISTS chat_conversations (
        id                    VARCHAR(50)     NOT NULL,
        user_id               VARCHAR(50)     NOT NULL,
        status                ENUM('open','closed') NOT NULL DEFAULT 'open',
        last_message_at       DATETIME        NULL,
        customer_last_read_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
        staff_last_read_id    BIGINT UNSIGNED NOT NULL DEFAULT 0,
        closed_at             DATETIME        NULL,
        created_at            DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at            DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_chat_conversations_user (user_id),
        KEY idx_chat_conversations_last (status, last_message_at),
        CONSTRAINT fk_chat_conversations_user
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await conn.query(`
      CREATE TABLE IF NOT EXISTS chat_messages (
        id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        conversation_id VARCHAR(50)     NOT NULL,
        sender_role     ENUM('customer','staff') NOT NULL,
        sender_id       VARCHAR(50)     NULL,
        body            TEXT            NOT NULL,
        product_id      VARCHAR(50)     NULL,
        created_at      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_chat_messages_conversation (conversation_id, id),
        CONSTRAINT fk_chat_messages_conversation
          FOREIGN KEY (conversation_id) REFERENCES chat_conversations(id) ON DELETE CASCADE,
        CONSTRAINT fk_chat_messages_sender
          FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE SET NULL,
        CONSTRAINT fk_chat_messages_product
          FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);


    // consultamos information_schema antes de alterar.
    // -----------------------------------------------
    const [cols] = await conn.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'email_verified'`
    );
    if ((cols as unknown[]).length === 0) {
      await conn.query(
        "ALTER TABLE users ADD COLUMN email_verified TINYINT(1) NOT NULL DEFAULT 0 AFTER role"
      );
    }

    // Baja de usuarios con historial: la cuenta se anonimiza y queda marcada.
    const [deletedCol] = await conn.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'deleted_at'`
    );
    if ((deletedCol as unknown[]).length === 0) {
      await conn.query("ALTER TABLE users ADD COLUMN deleted_at DATETIME NULL DEFAULT NULL");
    }

    // P2: NULL identifica pedidos históricos que nunca reservaron stock.
    for (const column of ["stock_reserved_at", "stock_released_at", "payment_expires_at"]) {
      const [existing] = await conn.query(
        `SELECT COLUMN_NAME FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = ?`, [column]
      );
      if ((existing as unknown[]).length === 0) {
        await conn.query(`ALTER TABLE orders ADD COLUMN ${column} DATETIME NULL DEFAULT NULL`);
      }
    }
    // P3b: qué cupón usó el pedido y si su uso ya se devolvió (cancelación).
    for (const [column, definition] of [
      ["promotion_id", "VARCHAR(50) NULL DEFAULT NULL"],
      ["promotion_released_at", "DATETIME NULL DEFAULT NULL"],
    ] as const) {
      const [existing] = await conn.query(
        `SELECT COLUMN_NAME FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = ?`, [column]
      );
      if ((existing as unknown[]).length === 0) {
        await conn.query(`ALTER TABLE orders ADD COLUMN ${column} ${definition}`);
      }
    }
    // T5: tipos de notificación personalizados (producto nuevo, baja de precio, ofertas).
    const [notifType] = await conn.query(
      `SELECT COLUMN_TYPE FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications' AND COLUMN_NAME = 'type'`
    );
    const notifTypeDef = String((notifType as Array<{ COLUMN_TYPE: string }>)[0]?.COLUMN_TYPE ?? "");
    if (notifTypeDef && !notifTypeDef.includes("'price_drop'")) {
      await conn.query(
        "ALTER TABLE notifications MODIFY COLUMN type ENUM('order_new','order_status','stock_low','review_new','product_new','price_drop','offer') NOT NULL"
      );
    }
    // T9: aviso de mensaje nuevo en la mensajería. Relee el tipo porque el
    // bloque anterior pudo haberlo cambiado.
    const [notifType9] = await conn.query(
      `SELECT COLUMN_TYPE FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications' AND COLUMN_NAME = 'type'`
    );
    const notifTypeDef9 = String((notifType9 as Array<{ COLUMN_TYPE: string }>)[0]?.COLUMN_TYPE ?? "");
    if (notifTypeDef9 && !notifTypeDef9.includes("'chat_message'")) {
      await conn.query(
        "ALTER TABLE notifications MODIFY COLUMN type ENUM('order_new','order_status','stock_low','review_new','product_new','price_drop','offer','chat_message') NOT NULL"
      );
    }

    // Cambio de email: token de tipo change_email con el correo nuevo
    // pendiente de confirmación. El cambio se aplica recién al confirmar.
    const [tokenType] = await conn.query(
      `SELECT COLUMN_TYPE FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'auth_tokens' AND COLUMN_NAME = 'type'`
    );
    const tokenTypeDef = String((tokenType as Array<{ COLUMN_TYPE: string }>)[0]?.COLUMN_TYPE ?? "");
    if (tokenTypeDef && !tokenTypeDef.includes("'change_email'")) {
      await conn.query(
        "ALTER TABLE auth_tokens MODIFY COLUMN type ENUM('verify_email','reset_password','change_email') NOT NULL"
      );
    }
    const [newEmailColumn] = await conn.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'auth_tokens' AND COLUMN_NAME = 'new_email'`
    );
    if ((newEmailColumn as unknown[]).length === 0) {
      await conn.query("ALTER TABLE auth_tokens ADD COLUMN new_email VARCHAR(255) NULL AFTER type");
    }

    // P3b: payments.amount guarda el importe informado por MP; NULL si no vino.
    const [amountColumn] = await conn.query(
      `SELECT IS_NULLABLE FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND COLUMN_NAME = 'amount'`
    );
    if ((amountColumn as Array<{ IS_NULLABLE: string }>)[0]?.IS_NULLABLE === "NO") {
      await conn.query("ALTER TABLE payments MODIFY COLUMN amount DECIMAL(15,2) NULL");
    }
    const [expiryIndex] = await conn.query(
      `SELECT INDEX_NAME FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND INDEX_NAME = 'idx_orders_expiry'`
    );
    if ((expiryIndex as unknown[]).length === 0) {
      await conn.query("ALTER TABLE orders ADD INDEX idx_orders_expiry (status, payment_expires_at)");
    }

    // Restaurar verificación de claves foráneas
    await conn.query("SET FOREIGN_KEY_CHECKS = 1");

    console.log("[DB] Esquema MySQL inicializado correctamente.");
  } finally {
    conn.release();
  }
}
