/**
 * Verificación de la base de datos SIN Docker: aplica todas las migraciones y las
 * semillas (dos veces, para probar idempotencia) en PostgreSQL real compilado a WASM
 * (PGlite) y ejecuta casos que DEBEN pasar o DEBEN fallar por una regla de integridad.
 * Cada caso corre en una transacción que se revierte.
 * Uso: pnpm db:verify
 */
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type Db = PGlite;
type Case = { name: string; expect: 'ok' | RegExp; run: (db: Db) => Promise<void> };

const prismaDir = join(__dirname, '..');

async function setup(): Promise<Db> {
  // Las extensiones de la búsqueda del catálogo (Neon y postgres:17 las traen; PGlite, registradas).
  const db = new PGlite({ extensions: { pg_trgm, unaccent } });
  const migrationsDir = join(prismaDir, 'migrations');
  const migrations = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  for (const name of migrations) {
    await db.exec(readFileSync(join(migrationsDir, name, 'migration.sql'), 'utf8'));
  }
  const seedDir = join(prismaDir, 'seed');
  const seeds = readdirSync(seedDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (let round = 0; round < 2; round++) {
    for (const file of seeds) await db.exec(readFileSync(join(seedDir, file), 'utf8'));
  }
  console.log(`Migraciones aplicadas: ${migrations.join(', ')}`);
  console.log(`Semillas aplicadas dos veces: ${seeds.join(', ')}\n`);
  return db;
}

async function one<T = Record<string, unknown>>(db: Db, sql: string): Promise<T> {
  const result = await db.query<T>(sql);
  return result.rows[0] as T;
}

function assertEqual(actual: unknown, expected: unknown, what: string): void {
  if (String(actual) !== String(expected))
    throw new Error(`${what}: esperado ${expected}, obtenido ${actual}`);
}

// Fixtures reutilizables (dentro de la transacción de cada caso)
const CUSTOMER = `INSERT INTO customers (id, email, email_normalized, first_name, last_name)
  VALUES ('00000000-0000-7000-8000-000000000001', 'ana@example.com', 'ana@example.com', 'Ana', 'Pérez');`;
const PRODUCT = `INSERT INTO products (id, title, slug) VALUES ('00000000-0000-7000-8000-000000000010', 'Polo básico', 'polo-basico');
  INSERT INTO variants (id, product_id, sku) VALUES ('00000000-0000-7000-8000-000000000011', '00000000-0000-7000-8000-000000000010', 'POLO-ROJ-M');`;
const ORDER = `INSERT INTO orders (id, email, customer_name, items_subtotal_cents, total_cents)
  VALUES ('00000000-0000-7000-8000-000000000020', 'ana@example.com', 'Ana Pérez', 10000, 10000);`;
const POINTS_ACCOUNT = `INSERT INTO value_accounts (id, type, customer_id, unit)
  VALUES ('00000000-0000-7000-8000-0000000000e1', 'loyalty_points', '00000000-0000-7000-8000-000000000001', 'PTS');`;
const COMPLAINT = `INSERT INTO complaints (id, year, sequence, code, kind, consumer_name, consumer_document_type,
    consumer_document_number, consumer_address, consumer_email, good_type, good_description, detail,
    consumer_request, due_at)
  VALUES ('00000000-0000-7000-8000-000000000080', 2026, 1, '2026-000001', 'claim', 'Ana Pérez', 'dni',
    '12345678', 'Av. Arequipa 123, Lima', 'ana@example.com', 'product', 'Polo básico', 'Llegó roto',
    'Cambio del producto', '2027-01-06');`;

/** Un envío en curso (con plazo para retomarlo) de la plantilla `order_cancelled`. */
const NOTIFICATION = `INSERT INTO notification_log
    (id, idempotency_key, template_id, channel, category, recipient, status, attempts, next_attempt_at)
  SELECT '00000000-0000-7000-8000-000000000080', 'order_cancelled:1', id, 'email', 'transactional',
    'ana@example.com', 'queued', 0, now() + interval '10 minutes'
  FROM notification_templates WHERE code = 'order_cancelled';`;

/** Pedido con una línea de 2 polos y una devolución aprobada de 1 (motivo de la semilla). */
const RETURN_REQUEST = `${ORDER}
  INSERT INTO order_lines (id, order_id, sku, product_title, quantity, unit_price_cents, line_subtotal_cents, total_cents, tax_cents)
  VALUES ('00000000-0000-7000-8000-000000000021', '00000000-0000-7000-8000-000000000020', 'POLO-ROJ-M', 'Polo básico', 2, 5000, 10000, 10000, 1525);
  INSERT INTO return_requests (id, order_id, status, reason_code, estimated_refund_cents, approved_at)
  VALUES ('00000000-0000-7000-8000-000000000090', '00000000-0000-7000-8000-000000000020', 'approved', 'size_fit', 5000, now());
  INSERT INTO return_request_items (id, return_request_id, order_line_id, quantity, refund_cents, tax_cents)
  VALUES ('00000000-0000-7000-8000-000000000091', '00000000-0000-7000-8000-000000000090', '00000000-0000-7000-8000-000000000021', 1, 5000, 763);`;

/** Ana compró el polo (pedido suyo con una línea del producto) y escribió su reseña, pendiente. */
const REVIEW = `${CUSTOMER} ${PRODUCT}
  INSERT INTO orders (id, customer_id, email, customer_name, items_subtotal_cents, total_cents)
  VALUES ('00000000-0000-7000-8000-000000000020', '00000000-0000-7000-8000-000000000001', 'ana@example.com', 'Ana Pérez', 5000, 5000);
  INSERT INTO order_lines (id, order_id, product_id, sku, product_title, quantity, unit_price_cents, line_subtotal_cents, total_cents)
  VALUES ('00000000-0000-7000-8000-000000000021', '00000000-0000-7000-8000-000000000020', '00000000-0000-7000-8000-000000000010', 'POLO-ROJ-M', 'Polo básico', 1, 5000, 5000, 5000);
  INSERT INTO reviews (id, product_id, customer_id, order_line_id, rating, body, display_name)
  VALUES ('00000000-0000-7000-8000-0000000000a0', '00000000-0000-7000-8000-000000000010', '00000000-0000-7000-8000-000000000001',
    '00000000-0000-7000-8000-000000000021', 5, 'La tela es suave y no se encogió al lavarla.', 'Ana P.');`;

/** Ana preguntó por el polo; la pregunta espera moderación. */
const QUESTION = `${CUSTOMER} ${PRODUCT}
  INSERT INTO product_questions (id, product_id, customer_id, display_name, body)
  VALUES ('00000000-0000-7000-8000-0000000000b0', '00000000-0000-7000-8000-000000000010',
    '00000000-0000-7000-8000-000000000001', 'Ana P.', '¿La talla M le queda a alguien de 1,70 m?');`;
const STAFF_ID = '00000000-0000-7000-8000-0000000000c0';

/** Ana recibió la encuesta NPS de la semilla por su pedido y la respondió. */
const SURVEY_INVITATION = `${CUSTOMER} ${ORDER}
  INSERT INTO survey_invitations (id, survey_id, customer_id, email, context_type, context_id, token_hash,
    expires_at, responded_at, send_status)
  SELECT '00000000-0000-7000-8000-0000000000d0', id, '00000000-0000-7000-8000-000000000001', 'ana@example.com',
    'order', '00000000-0000-7000-8000-000000000020', repeat('a', 64), now() + interval '30 days', now(), 'sent'
  FROM surveys WHERE code = 'nps_post_delivery';`;
const SURVEY_RESPONSE = (score: number, category: string, extra = '') => `${SURVEY_INVITATION}
  INSERT INTO survey_responses (id, invitation_id, survey_id, customer_id, score, nps_category, comment ${extra === '' ? '' : ', themes'})
  SELECT '00000000-0000-7000-8000-0000000000d1', '00000000-0000-7000-8000-0000000000d0', id,
    '00000000-0000-7000-8000-000000000001', ${score}, '${category}', 'Llegó tarde' ${extra === '' ? '' : `, ${extra}`}
  FROM surveys WHERE code = 'nps_post_delivery';`;

const TICKET = `INSERT INTO support_tickets (id, channel, category, subject, requester_name, requester_email,
    sla_policy, first_response_due_at, resolution_due_at, created_at)
  VALUES ('00000000-0000-7000-8000-0000000000f1', 'web', 'shipping', '¿Llegan a Piura?', 'Luis', 'luis@example.com',
    '{}', '2027-01-04T23:00:00Z', '2027-01-07T15:00:00Z', '2027-01-04T15:00:00Z');
  INSERT INTO support_messages (id, ticket_id, kind, author_kind, author_name, channel, body)
  VALUES ('00000000-0000-7000-8000-0000000000f2', '00000000-0000-7000-8000-0000000000f1', 'message', 'customer',
    'Luis', 'web', 'Hola');`;
const CLOSE_TICKET = `UPDATE support_tickets SET status = 'closed', solved_at = '2027-01-05T15:00:00Z',
    closed_at = '2027-01-12T15:00:00Z' WHERE id = '00000000-0000-7000-8000-0000000000f1';`;

/** Ana guarda su lista predeterminada. */
const WISHLIST = `${CUSTOMER}
  INSERT INTO wishlists (id, customer_id, name, is_default)
  VALUES ('00000000-0000-7000-8000-0000000000e1', '00000000-0000-7000-8000-000000000001', 'Mi lista', true);`;

const cases: Case[] = [
  {
    name: 'Semillas cargadas e idempotentes',
    expect: 'ok',
    run: async (db) => {
      assertEqual(
        (await one<{ n: number }>(db, 'SELECT count(*)::int AS n FROM return_reasons')).n,
        6,
        'motivos de devolución',
      );
      assertEqual(
        (await one<{ n: number }>(db, 'SELECT count(*)::int AS n FROM notification_templates')).n,
        32,
        'plantillas',
      );
      assertEqual(
        (await one<{ n: number }>(db, 'SELECT count(*)::int AS n FROM holidays')).n,
        32,
        'feriados',
      );
      assertEqual(
        (await one<{ n: number }>(db, 'SELECT count(*)::int AS n FROM survey_questions')).n,
        2,
        'preguntas NPS',
      );
    },
  },
  {
    name: 'El número de pedido empieza en 10001',
    expect: 'ok',
    run: async (db) => {
      await db.exec(ORDER);
      assertEqual(
        (await one<{ number: string }>(db, 'SELECT number::text FROM orders')).number,
        '10001',
        'número',
      );
    },
  },
  {
    name: 'Línea de carrito con cantidad 0 → rechazada',
    expect: /ck_cart_lines_quantity/,
    run: async (db) => {
      await db.exec(PRODUCT);
      await db.exec(`INSERT INTO carts (id) VALUES ('00000000-0000-7000-8000-000000000030');
        INSERT INTO cart_lines (id, cart_id, variant_id, quantity, unit_price_snapshot_cents)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000030', '00000000-0000-7000-8000-000000000011', 0, 4990);`);
    },
  },
  {
    name: 'Dos carritos ACTIVOS para el mismo cliente → rechazado',
    expect: /carts_one_active_per_customer_key/,
    run: async (db) => {
      await db.exec(CUSTOMER);
      await db.exec(`INSERT INTO carts (id, customer_id) VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000001');
        INSERT INTO carts (id, customer_id) VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000001');`);
    },
  },
  {
    name: 'Carrito activo + carrito fusionado del mismo cliente → permitido',
    expect: 'ok',
    run: async (db) => {
      await db.exec(CUSTOMER);
      await db.exec(`INSERT INTO carts (id, customer_id) VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000001');
        INSERT INTO carts (id, customer_id, status) VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000001', 'merged');`);
    },
  },
  {
    name: 'Superar el límite de usos de una promoción → rechazado',
    expect: /ck_promotions_usage_limit/,
    run: async (db) => {
      await db.exec(`INSERT INTO promotions (id, code, name, public_name, class, trigger, starts_at, usage_limit_total)
        VALUES ('00000000-0000-7000-8000-000000000040', 'VERANO', 'Verano', 'Verano', 'order', 'coupon', now(), 1);
        UPDATE promotions SET used_count = 1 WHERE code = 'VERANO';
        UPDATE promotions SET reserved_count = 1 WHERE code = 'VERANO';`);
    },
  },
  {
    name: 'Promoción esperando aprobación con su solicitud → permitida; sin solicitud → rechazada',
    expect: /ck_promotions_approval/,
    run: async (db) => {
      await db.exec(`INSERT INTO promotions (id, code, name, public_name, class, trigger, starts_at, status,
          approval_request_id, approval_status)
        VALUES ('00000000-0000-7000-8000-000000000050', 'APROBAR', 'A', 'A', 'order', 'coupon', now(), 'pending_approval',
          '00000000-0000-7000-8000-000000000051', 'pending');
        INSERT INTO promotions (id, code, name, public_name, class, trigger, starts_at, status)
        VALUES ('00000000-0000-7000-8000-000000000052', 'SINSOLICITUD', 'B', 'B', 'order', 'coupon', now(), 'pending_approval');`);
    },
  },
  {
    name: 'Promoción activa con la aprobación aún pendiente → rechazada',
    expect: /ck_promotions_approval/,
    run: async (db) => {
      await db.exec(`INSERT INTO promotions (id, code, name, public_name, class, trigger, starts_at, status,
          approval_request_id, approval_status)
        VALUES ('00000000-0000-7000-8000-000000000053', 'ACTIVA', 'A', 'A', 'order', 'coupon', now(), 'active',
          '00000000-0000-7000-8000-000000000054', 'pending');`);
    },
  },
  {
    name: 'Código de cupón en minúsculas → rechazado',
    expect: /ck_coupon_codes_normalized/,
    run: async (db) => {
      await db.exec(`INSERT INTO promotions (id, code, name, public_name, class, trigger, starts_at)
        VALUES ('00000000-0000-7000-8000-000000000040', 'VERANO', 'Verano', 'Verano', 'order', 'coupon', now());
        INSERT INTO coupons (id, promotion_id, kind) VALUES ('00000000-0000-7000-8000-000000000041', '00000000-0000-7000-8000-000000000040', 'generic');
        INSERT INTO coupon_codes (id, coupon_id, code) VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000041', 'verano20');`);
    },
  },
  {
    name: 'Regalo sin valor referencial (SUNAT) → rechazado',
    expect: /ck_order_lines_gift/,
    run: async (db) => {
      await db.exec(ORDER);
      await db.exec(`INSERT INTO order_lines (id, order_id, sku, product_title, quantity, unit_price_cents, line_subtotal_cents, total_cents, is_gift)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000020', 'TOMATODO', 'Tomatodo', 1, 0, 0, 0, true);`);
    },
  },
  {
    name: 'Reembolsar más de lo cobrado → rechazado',
    expect: /ck_payments_amounts/,
    run: async (db) => {
      await db.exec(ORDER);
      await db.exec(`INSERT INTO payments (id, order_id, method, provider, amount_cents, refunded_cents)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000020', 'card', 'culqi', 10000, 10001);`);
    },
  },
  {
    name: 'Despacho entregado sin fecha de entrega → rechazado',
    expect: /ck_order_shipments_delivered/,
    run: async (db) => {
      await db.exec(ORDER);
      await db.exec(`INSERT INTO order_shipments (id, order_id, number, status, dispatched_at, delivered_at, items)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000020', 'WEB-10001-1', 'delivered',
          '2026-12-18T15:00:00Z', NULL, '[]');`);
    },
  },
  {
    name: 'Reseña con 6 estrellas → rechazada',
    expect: /ck_reviews_rating/,
    run: async (db) => {
      await db.exec(CUSTOMER);
      await db.exec(PRODUCT);
      await db.exec(`INSERT INTO reviews (id, product_id, customer_id, rating, display_name, is_verified_purchase)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000010', '00000000-0000-7000-8000-000000000001', 6, 'Ana P.', false);`);
    },
  },
  {
    name: 'Reseñas: compra verificada → publicada → respondida → reportada y resuelta',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`${REVIEW}
        UPDATE reviews SET status = 'approved', published_at = now(), moderated_at = now(),
          moderated_by_staff_id = gen_random_uuid(), moderation_flags = '{link}'
          WHERE id = '00000000-0000-7000-8000-0000000000a0';
        UPDATE reviews SET response_body = '¡Gracias, Ana!', responded_at = now(), responded_by_staff_id = gen_random_uuid()
          WHERE id = '00000000-0000-7000-8000-0000000000a0';
        INSERT INTO customers (id, email, email_normalized, first_name, last_name) VALUES ('00000000-0000-7000-8000-000000000002', 'luis@example.com', 'luis@example.com', 'Luis', 'Rojas');
        INSERT INTO review_reports (id, review_id, reporter_customer_id, reason)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000a0', '00000000-0000-7000-8000-000000000002', 'spam');
        UPDATE reviews SET status = 'flagged' WHERE id = '00000000-0000-7000-8000-0000000000a0';
        UPDATE review_reports SET status = 'dismissed', resolved_at = now(), resolved_by_staff_id = gen_random_uuid();
        INSERT INTO review_requests (order_id, customer_id, status, product_count)
        VALUES ('00000000-0000-7000-8000-000000000020', '00000000-0000-7000-8000-000000000001', 'sent', 1);`);
    },
  },
  {
    name: 'Reseñas: compra verificada de un producto que no compró → rechazado',
    expect: /la línea no es una compra/,
    run: async (db) => {
      await db.exec(`${REVIEW}
        INSERT INTO products (id, title, slug) VALUES ('00000000-0000-7000-8000-000000000012', 'Short', 'short');
        INSERT INTO reviews (id, product_id, customer_id, order_line_id, rating, display_name)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000012', '00000000-0000-7000-8000-000000000001',
          '00000000-0000-7000-8000-000000000021', 4, 'Ana P.');`);
    },
  },
  {
    name: 'Reseñas: compra verificada sin línea del pedido → rechazado',
    expect: /necesita la línea/,
    run: async (db) => {
      await db.exec(`${CUSTOMER} ${PRODUCT}
        INSERT INTO reviews (id, product_id, customer_id, rating, display_name)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000010', '00000000-0000-7000-8000-000000000001', 4, 'Ana P.');`);
    },
  },
  {
    name: 'Reseñas: cambiar el producto de una reseña → rechazado',
    expect: /no cambian/,
    run: async (db) => {
      await db.exec(`${REVIEW}
        INSERT INTO products (id, title, slug) VALUES ('00000000-0000-7000-8000-000000000012', 'Short', 'short');
        UPDATE reviews SET product_id = '00000000-0000-7000-8000-000000000012';`);
    },
  },
  {
    name: 'Reseñas: publicada sin fecha ni moderador → rechazado',
    expect: /ck_reviews_published/,
    run: async (db) => {
      await db.exec(`${REVIEW} UPDATE reviews SET status = 'approved';`);
    },
  },
  {
    name: 'Reseñas: rechazada sin código de la guía → rechazado',
    expect: /ck_reviews_rejected/,
    run: async (db) => {
      await db.exec(`${REVIEW} UPDATE reviews SET status = 'rejected', rejection_reason = 'Spam',
        moderated_at = now(), moderated_by_staff_id = gen_random_uuid();`);
    },
  },
  {
    name: 'Reseñas: cuerpo de menos de 20 caracteres o marca desconocida → rechazado',
    expect: /ck_reviews_texts/,
    run: async (db) => {
      await db.exec(`${REVIEW} UPDATE reviews SET moderation_flags = '{other}';`);
    },
  },
  {
    name: 'Reseñas: respuesta sin quién la dio → rechazado',
    expect: /ck_reviews_response/,
    run: async (db) => {
      await db.exec(`${REVIEW} UPDATE reviews SET response_body = 'Gracias', responded_at = now();`);
    },
  },
  {
    name: 'Reseñas: el mismo cliente reporta dos veces → rechazado',
    expect: /review_reports_reporter_key/,
    run: async (db) => {
      await db.exec(`${REVIEW}
        INSERT INTO customers (id, email, email_normalized, first_name, last_name) VALUES ('00000000-0000-7000-8000-000000000002', 'luis@example.com', 'luis@example.com', 'Luis', 'Rojas');
        INSERT INTO review_reports (id, review_id, reporter_customer_id, reason)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000a0', '00000000-0000-7000-8000-000000000002', 'spam'),
               (gen_random_uuid(), '00000000-0000-7000-8000-0000000000a0', '00000000-0000-7000-8000-000000000002', 'fake');`);
    },
  },
  {
    name: 'Reseñas: reporte resuelto sin fecha → rechazado',
    expect: /ck_review_reports_values/,
    run: async (db) => {
      await db.exec(`${REVIEW}
        INSERT INTO review_reports (id, review_id, reporter_customer_id, reason, status)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000a0', '00000000-0000-7000-8000-000000000001', 'spam', 'upheld');`);
    },
  },
  {
    name: 'Preguntas: publicada, respondida por la tienda y por un comprador',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`${QUESTION}
        UPDATE product_questions SET status = 'approved', published_at = now(), moderated_at = now(),
          moderated_by_staff_id = '${STAFF_ID}', answers_count = 1;
        INSERT INTO product_answers (id, question_id, author_type, author_id, display_name, body, status,
          published_at, moderated_at, moderated_by_staff_id)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000b0', 'staff', '${STAFF_ID}', 'Tienda',
          'Sí, la M es para 1,68 a 1,74 m.', 'approved', now(), now(), '${STAFF_ID}');
        INSERT INTO product_answers (id, question_id, author_type, author_id, display_name, body, is_verified_buyer)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000b0', 'customer',
          '00000000-0000-7000-8000-000000000001', 'Ana P.', 'A mí me quedó bien.', true);`);
    },
  },
  {
    name: 'Pregunta demasiado corta → rechazada',
    expect: /ck_product_questions_texts/,
    run: async (db) => {
      await db.exec(`${QUESTION} UPDATE product_questions SET body = '¿Talla?';`);
    },
  },
  {
    name: 'Pregunta publicada sin moderador → rechazada',
    expect: /ck_product_questions_moderation/,
    run: async (db) => {
      await db.exec(`${QUESTION} UPDATE product_questions SET status = 'approved', published_at = now();`);
    },
  },
  {
    name: 'Pregunta rechazada sin código de la guía → rechazada',
    expect: /ck_product_questions_moderation/,
    run: async (db) => {
      await db.exec(`${QUESTION} UPDATE product_questions SET status = 'rejected', moderated_at = now(),
        moderated_by_staff_id = '${STAFF_ID}';`);
    },
  },
  {
    name: 'Respuesta de la tienda sin publicar → rechazada',
    expect: /ck_product_answers_author/,
    run: async (db) => {
      await db.exec(`${QUESTION}
        INSERT INTO product_answers (id, question_id, author_type, author_id, display_name, body)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000b0', 'staff', '${STAFF_ID}', 'Tienda', 'Hola');`);
    },
  },
  {
    name: 'Respuesta de un cliente que no compró → rechazada',
    expect: /ck_product_answers_author/,
    run: async (db) => {
      await db.exec(`${QUESTION}
        INSERT INTO product_answers (id, question_id, author_type, author_id, display_name, body)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000b0', 'customer',
          '00000000-0000-7000-8000-000000000001', 'Ana P.', 'Creo que sí');`);
    },
  },
  {
    name: 'Encuestas: detractor con seguimiento cerrado con nota',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`${SURVEY_RESPONSE(4, 'detractor', "ARRAY['delivery']")}
        INSERT INTO survey_follow_ups (id, response_id, due_at)
        VALUES ('00000000-0000-7000-8000-0000000000d2', '00000000-0000-7000-8000-0000000000d1', now() + interval '48 hours');
        UPDATE survey_follow_ups SET status = 'resolved', resolved_at = now(), resolved_by_staff_id = '${STAFF_ID}',
          note = 'Llamamos y le reenviamos el pedido', version = 1;`);
    },
  },
  {
    name: 'Encuesta con código inválido → rechazada',
    expect: /ck_surveys_values/,
    run: async (db) => {
      await db.exec(
        `INSERT INTO surveys (id, code, type, name, trigger) VALUES (gen_random_uuid(), 'NPS Mal', 'nps', 'NPS', 'order.delivered+7d');`,
      );
    },
  },
  {
    name: 'Invitación con correo en mayúsculas → rechazada',
    expect: /ck_survey_invitations_values/,
    run: async (db) => {
      await db.exec(`${SURVEY_INVITATION} UPDATE survey_invitations SET email = 'Ana@example.com';`);
    },
  },
  {
    name: 'Dos invitaciones de la misma encuesta para un pedido → rechazado',
    expect: /survey_invitations_survey_id_context_type_context_id_key/,
    run: async (db) => {
      await db.exec(`${SURVEY_INVITATION}
        INSERT INTO survey_invitations (id, survey_id, email, context_type, context_id, token_hash, expires_at)
        SELECT gen_random_uuid(), id, 'ana@example.com', 'order', '00000000-0000-7000-8000-000000000020',
          repeat('b', 64), now() + interval '30 days'
        FROM surveys WHERE code = 'nps_post_delivery';`);
    },
  },
  {
    name: 'Categoría NPS que no corresponde al puntaje → rechazada',
    expect: /ck_survey_responses_values/,
    run: async (db) => {
      await db.exec(SURVEY_RESPONSE(9, 'detractor'));
    },
  },
  {
    name: 'Respuesta con un tema fuera de la guía → rechazada',
    expect: /ck_survey_responses_values/,
    run: async (db) => {
      await db.exec(SURVEY_RESPONSE(4, 'detractor', "ARRAY['clima']"));
    },
  },
  {
    name: 'Respuesta a una invitación sin responder → rechazada',
    expect: /la invitación no está respondida/,
    run: async (db) => {
      await db.exec(`${SURVEY_INVITATION} UPDATE survey_invitations SET responded_at = NULL;
        INSERT INTO survey_responses (id, invitation_id, survey_id, customer_id, score, nps_category)
        SELECT gen_random_uuid(), '00000000-0000-7000-8000-0000000000d0', id, '00000000-0000-7000-8000-000000000001', 9, 'promoter'
        FROM surveys WHERE code = 'nps_post_delivery';`);
    },
  },
  {
    name: 'Seguimiento cerrado sin nota → rechazado',
    expect: /ck_survey_follow_ups_values/,
    run: async (db) => {
      await db.exec(`${SURVEY_RESPONSE(4, 'detractor')}
        INSERT INTO survey_follow_ups (id, response_id, status, resolved_at, resolved_by_staff_id)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000d1', 'resolved', now(), '${STAFF_ID}');`);
    },
  },
  {
    name: 'Saldo a favor negativo → rechazado',
    expect: /ck_value_accounts_balance/,
    run: async (db) => {
      await db.exec(CUSTOMER);
      await db.exec(`INSERT INTO value_accounts (id, type, customer_id, unit, balance)
        VALUES (gen_random_uuid(), 'store_credit', '00000000-0000-7000-8000-000000000001', 'PEN', -100);`);
    },
  },
  {
    name: 'Dos cuentas de saldo a favor para el mismo cliente → rechazado',
    expect: /value_accounts_customer_type_key/,
    run: async (db) => {
      await db.exec(CUSTOMER);
      await db.exec(`INSERT INTO value_accounts (id, type, customer_id, unit) VALUES (gen_random_uuid(), 'store_credit', '00000000-0000-7000-8000-000000000001', 'PEN');
        INSERT INTO value_accounts (id, type, customer_id, unit) VALUES (gen_random_uuid(), 'store_credit', '00000000-0000-7000-8000-000000000001', 'PEN');`);
    },
  },
  {
    name: 'puntos: programa activo sin fecha de inicio → rechazado',
    expect: /ck_loyalty_programs_active/,
    run: async (db) => {
      await db.exec(`UPDATE loyalty_programs SET is_active = true WHERE code = 'PUNTOS';`);
    },
  },
  {
    name: 'puntos: programa sin montos de canje o con cupón de 0 días → rechazado',
    expect: /ck_loyalty_programs_redemption/,
    run: async (db) => {
      await db.exec(
        `UPDATE loyalty_programs SET redemption_points = '{}', coupon_valid_days = 0 WHERE code = 'PUNTOS';`,
      );
    },
  },
  {
    name: 'puntos: un canje positivo o un vencimiento sin signo → rechazado',
    expect: /ck_value_transactions_sign/,
    run: async (db) => {
      await db.exec(CUSTOMER + POINTS_ACCOUNT);
      await db.exec(`INSERT INTO value_transactions (id, account_id, type, amount, balance_after, created_by_type)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000e1', 'redeem', 100, 100, 'system');`);
    },
  },
  {
    name: 'puntos: un crédito con lote de origen → rechazado',
    expect: /ck_value_transactions_lot/,
    run: async (db) => {
      await db.exec(CUSTOMER + POINTS_ACCOUNT);
      await db.exec(`INSERT INTO value_transactions (id, account_id, type, amount, balance_after, created_by_type)
          VALUES ('00000000-0000-7000-8000-0000000000e2', '00000000-0000-7000-8000-0000000000e1', 'earn', 100, 100, 'system');
        INSERT INTO value_transactions (id, account_id, type, amount, balance_after, source_transaction_id, created_by_type)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000e1', 'adjust', 50, 150, '00000000-0000-7000-8000-0000000000e2', 'staff');`);
    },
  },
  {
    name: 'puntos: dos veces los puntos del mismo pedido → rechazado',
    expect: /value_transactions_order_earn_key/,
    run: async (db) => {
      await db.exec(CUSTOMER + ORDER + POINTS_ACCOUNT);
      await db.exec(`INSERT INTO value_transactions (id, account_id, type, amount, balance_after, order_id, created_by_type)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000e1', 'earn', 100, 100, '00000000-0000-7000-8000-000000000020', 'system');
        INSERT INTO value_transactions (id, account_id, type, amount, balance_after, order_id, created_by_type)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000e1', 'earn', 100, 200, '00000000-0000-7000-8000-000000000020', 'system');`);
    },
  },
  {
    name: 'puntos: canje en varios lotes con su cupón y una sola devolución → ok / dos devoluciones → rechazado',
    expect: /value_transactions_coupon_refund_key/,
    run: async (db) => {
      await db.exec(CUSTOMER + POINTS_ACCOUNT);
      await db.exec(`INSERT INTO promotions (id, code, name, public_name, class, trigger, status, starts_at, ends_at, managed_by, updated_at)
          VALUES ('00000000-0000-7000-8000-0000000000e3', 'PUNTOS_1000_2000', 'Canje', 'Canje', 'order', 'coupon', 'active', now(), now() + interval '50 years', 'loyalty', now());
        INSERT INTO coupons (id, promotion_id, kind, name, usage_limit_per_code)
          VALUES ('00000000-0000-7000-8000-0000000000e4', '00000000-0000-7000-8000-0000000000e3', 'customer_bound', 'Canje de puntos', 1);
        INSERT INTO coupon_codes (id, coupon_id, code, customer_id, expires_at)
          VALUES ('00000000-0000-7000-8000-0000000000e5', '00000000-0000-7000-8000-0000000000e4', 'PTSAAAAAAAAA', '00000000-0000-7000-8000-000000000001', now() + interval '90 days');
        INSERT INTO value_transactions (id, account_id, type, amount, balance_after, created_by_type) VALUES
          ('00000000-0000-7000-8000-0000000000e6', '00000000-0000-7000-8000-0000000000e1', 'earn', 600, 600, 'system'),
          ('00000000-0000-7000-8000-0000000000e7', '00000000-0000-7000-8000-0000000000e1', 'earn', 600, 1200, 'system');
        INSERT INTO value_transactions (id, account_id, type, amount, balance_after, source_transaction_id, coupon_code_id, created_by_type) VALUES
          (gen_random_uuid(), '00000000-0000-7000-8000-0000000000e1', 'redeem', -600, 600, '00000000-0000-7000-8000-0000000000e6', '00000000-0000-7000-8000-0000000000e5', 'customer'),
          (gen_random_uuid(), '00000000-0000-7000-8000-0000000000e1', 'redeem', -400, 200, '00000000-0000-7000-8000-0000000000e7', '00000000-0000-7000-8000-0000000000e5', 'customer');
        INSERT INTO value_transactions (id, account_id, type, amount, balance_after, coupon_code_id, created_by_type)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000e1', 'refund', 1000, 1200, '00000000-0000-7000-8000-0000000000e5', 'system');`);
      await db.exec(`INSERT INTO value_transactions (id, account_id, type, amount, balance_after, coupon_code_id, created_by_type)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000e1', 'refund', 1000, 2200, '00000000-0000-7000-8000-0000000000e5', 'system');`);
    },
  },
  {
    name: 'puntos: un ajuste con cupón → rechazado',
    expect: /ck_value_transactions_coupon/,
    run: async (db) => {
      await db.exec(CUSTOMER + POINTS_ACCOUNT);
      await db.exec(`INSERT INTO promotions (id, code, name, public_name, class, trigger, status, starts_at, updated_at)
          VALUES ('00000000-0000-7000-8000-0000000000e3', 'X1', 'X', 'X', 'order', 'coupon', 'draft', now(), now());
        INSERT INTO coupons (id, promotion_id, kind) VALUES ('00000000-0000-7000-8000-0000000000e4', '00000000-0000-7000-8000-0000000000e3', 'generic');
        INSERT INTO coupon_codes (id, coupon_id, code) VALUES ('00000000-0000-7000-8000-0000000000e5', '00000000-0000-7000-8000-0000000000e4', 'X1');
        INSERT INTO value_transactions (id, account_id, type, amount, balance_after, coupon_code_id, created_by_type)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000e1', 'adjust', 10, 10, '00000000-0000-7000-8000-0000000000e5', 'staff');`);
    },
  },
  {
    name: 'puntos: promoción administrada por un sistema desconocido → rechazado',
    expect: /ck_promotions_managed_by/,
    run: async (db) => {
      await db.exec(`INSERT INTO promotions (id, code, name, public_name, class, trigger, status, starts_at, managed_by, updated_at)
        VALUES (gen_random_uuid(), 'X2', 'X', 'X', 'order', 'coupon', 'draft', now(), 'otro', now());`);
    },
  },
  {
    name: 'segmentos: código con mayúsculas o espacios → rechazado',
    expect: /ck_segments_code/,
    run: async (db) => {
      await db.exec(
        `INSERT INTO segments (id, code, name, type) VALUES (gen_random_uuid(), 'VIP 2027', 'VIP', 'static');`,
      );
    },
  },
  {
    name: 'segmentos: dinámico sin reglas o estático con reglas → rechazado',
    expect: /ck_segments_rules/,
    run: async (db) => {
      await db.exec(
        `INSERT INTO segments (id, code, name, type) VALUES (gen_random_uuid(), 'vip', 'VIP', 'dynamic');`,
      );
    },
  },
  {
    name: 'segmentos: dinámico con reglas y miembro estático con autor → ok',
    expect: 'ok',
    run: async (db) => {
      await db.exec(CUSTOMER);
      await db.exec(`INSERT INTO segments (id, code, name, type, rules)
          VALUES ('00000000-0000-7000-8000-0000000000f1', 'vip', 'VIP', 'dynamic',
                  '{"match":"all","conditions":[{"field":"orders_count","op":"gte","value":2}]}');
        INSERT INTO segments (id, code, name, type) VALUES ('00000000-0000-7000-8000-0000000000f2', 'feria', 'Feria', 'static');
        INSERT INTO segment_memberships (segment_id, customer_id, added_by)
          VALUES ('00000000-0000-7000-8000-0000000000f2', '00000000-0000-7000-8000-000000000001', gen_random_uuid());`);
    },
  },
  {
    name: 'segmentos: RFM incompleto o fuera de 1–5 → rechazado',
    expect: /ck_customer_metrics_rfm/,
    run: async (db) => {
      await db.exec(CUSTOMER);
      await db.exec(`INSERT INTO customer_metrics (customer_id, orders_count, rfm_recency, rfm_frequency, rfm_monetary)
        VALUES ('00000000-0000-7000-8000-000000000001', 1, 6, 1, 1);`);
    },
  },
  {
    name: 'segmentos: más pedidos en el año que en total → rechazado',
    expect: /ck_customer_metrics_values/,
    run: async (db) => {
      await db.exec(CUSTOMER);
      await db.exec(`INSERT INTO customer_metrics (customer_id, orders_count, orders_last_365_days)
        VALUES ('00000000-0000-7000-8000-000000000001', 1, 2);`);
    },
  },
  {
    name: 'segmentos: promoción por un segmento que no es un id → rechazado',
    expect: /ck_promotion_eligibility_segment/,
    run: async (db) => {
      await db.exec(`INSERT INTO promotions (id, code, name, public_name, class, trigger, starts_at)
          VALUES ('00000000-0000-7000-8000-0000000000f3', 'VIP10', 'VIP 10', 'VIP 10', 'order', 'automatic', now());
        INSERT INTO promotion_eligibility (id, promotion_id, kind, value)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000f3', 'segment', 'vip');`);
    },
  },
  {
    name: 'marketing: tope semanal fuera de 0–20 → rechazado',
    expect: /ck_marketing_settings_values/,
    run: async (db) => {
      await db.exec(`UPDATE marketing_settings SET weekly_cap = 21 WHERE id = 1;`);
    },
  },
  {
    name: 'marketing: recuperación sin días sin comprar o flujo activo sin fecha → rechazado',
    expect: /ck_marketing_flows_inactivity/,
    run: async (db) => {
      await db.exec(`INSERT INTO marketing_flows (id, code, name, trigger, updated_at)
        VALUES (gen_random_uuid(), 'recuperar', 'Recuperar', 'win_back', now());`);
    },
  },
  {
    name: 'marketing: flujo activo sin fecha de activación → rechazado',
    expect: /ck_marketing_flows_active/,
    run: async (db) => {
      await db.exec(`INSERT INTO marketing_flows (id, code, name, trigger, is_active, updated_at)
        VALUES (gen_random_uuid(), 'bienvenida', 'Bienvenida', 'welcome', true, now());`);
    },
  },
  {
    name: 'marketing: paso con cupón sin días de validez → rechazado',
    expect: /ck_marketing_flow_steps_coupon/,
    run: async (db) => {
      await db.exec(`INSERT INTO marketing_flows (id, code, name, trigger, updated_at)
          VALUES ('00000000-0000-7000-8000-0000000000e1', 'bienvenida', 'Bienvenida', 'welcome', now());
        INSERT INTO promotions (id, code, name, public_name, class, trigger, starts_at)
          VALUES ('00000000-0000-7000-8000-0000000000e2', 'BIENV10', 'Bienvenida', 'Bienvenida', 'order', 'coupon', now());
        INSERT INTO marketing_flow_steps (id, flow_id, position, delay_minutes, template_id, coupon_promotion_id)
          SELECT gen_random_uuid(), '00000000-0000-7000-8000-0000000000e1', 1, 0, id, '00000000-0000-7000-8000-0000000000e2'
          FROM notification_templates WHERE code = 'welcome';`);
    },
  },
  {
    name: 'marketing: inscripción activa sin próxima ejecución → rechazado',
    expect: /ck_marketing_flow_enrollments_state/,
    run: async (db) => {
      await db.exec(`INSERT INTO marketing_flows (id, code, name, trigger, updated_at)
          VALUES ('00000000-0000-7000-8000-0000000000e1', 'bienvenida', 'Bienvenida', 'welcome', now());
        INSERT INTO marketing_flow_enrollments (id, flow_id, email, status)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000e1', 'ana@example.com', 'active');`);
    },
  },
  {
    name: 'marketing: una inscripción por flujo y contexto → la segunda rechazada',
    expect: /flow_enrollments_context_key/,
    run: async (db) => {
      await db.exec(`INSERT INTO marketing_flows (id, code, name, trigger, updated_at)
          VALUES ('00000000-0000-7000-8000-0000000000e1', 'carrito', 'Carrito', 'cart_abandoned', now());
        INSERT INTO marketing_flow_enrollments (id, flow_id, email, context_type, context_id, next_run_at)
          VALUES (gen_random_uuid(), '00000000-0000-7000-8000-0000000000e1', 'ana@example.com', 'cart',
                  '00000000-0000-7000-8000-0000000000e9', now()),
                 (gen_random_uuid(), '00000000-0000-7000-8000-0000000000e1', 'ana@example.com', 'cart',
                  '00000000-0000-7000-8000-0000000000e9', now());`);
    },
  },
  {
    name: 'marketing: campaña programada sin versión de contenido → rechazado',
    expect: /ck_marketing_campaigns_state/,
    run: async (db) => {
      await db.exec(`INSERT INTO marketing_campaigns (id, code, name, channel, status, scheduled_at, updated_at)
        VALUES (gen_random_uuid(), 'verano', 'Verano', 'email', 'scheduled', now(), now());`);
    },
  },
  {
    name: 'marketing: destinatario omitido sin motivo → rechazado',
    expect: /ck_campaign_recipients_state/,
    run: async (db) => {
      await db.exec(CUSTOMER);
      await db.exec(`INSERT INTO marketing_campaigns (id, code, name, channel, updated_at)
          VALUES ('00000000-0000-7000-8000-0000000000e3', 'verano', 'Verano', 'email', now());
        INSERT INTO marketing_campaign_recipients (campaign_id, customer_id, email, status, processed_at)
          VALUES ('00000000-0000-7000-8000-0000000000e3', '00000000-0000-7000-8000-000000000001',
                  'ana@example.com', 'skipped', now());`);
    },
  },
  {
    name: 'marketing: tema de preferencia desconocido → rechazado',
    expect: /ck_notification_preferences_topic/,
    run: async (db) => {
      await db.exec(CUSTOMER);
      await db.exec(`INSERT INTO notification_preferences (customer_id, channel, topic, enabled)
        VALUES ('00000000-0000-7000-8000-000000000001', 'email', 'spam', true);`);
    },
  },
  {
    name: 'marketing: aviso de precio con umbral mayor al precio → rechazado',
    expect: /ck_price_drop_values/,
    run: async (db) => {
      await db.exec(PRODUCT);
      await db.exec(`INSERT INTO price_drop_subscriptions (id, variant_id, email, threshold_cents, price_at_subscription_cents)
        VALUES (gen_random_uuid(), '00000000-0000-7000-8000-000000000011', 'ana@example.com', 5000, 4990);`);
    },
  },
  {
    name: 'Editar la auditoría → rechazado (solo inserción)',
    expect: /solo inserción/,
    run: async (db) => {
      await db.exec(`INSERT INTO audit_logs (id, actor_type, action, entity_type, entity_id)
        VALUES ('00000000-0000-7000-8000-000000000050', 'system', 'test', 'order', '1');
        UPDATE audit_logs SET action = 'x' WHERE id = '00000000-0000-7000-8000-000000000050';`);
    },
  },
  {
    name: 'Editar un consentimiento registrado → rechazado (solo inserción)',
    expect: /solo inserción/,
    run: async (db) => {
      await db.exec(`INSERT INTO consents (id, email, purpose, action, channel)
        VALUES ('00000000-0000-7000-8000-000000000060', 'ana@example.com', 'marketing_email', 'granted', 'checkout');
        DELETE FROM consents WHERE id = '00000000-0000-7000-8000-000000000060';`);
    },
  },
  {
    name: 'Texto legal: editable en borrador, inmutable una vez publicado',
    expect: /ya fue publicada/,
    run: async (db) => {
      await db.exec(`INSERT INTO legal_document_versions (id, legal_document_id, version_number, body, effective_from)
        SELECT '00000000-0000-7000-8000-000000000070', id, 1, 'borrador', now() FROM legal_documents WHERE code = 'terms';
        UPDATE legal_document_versions SET body = 'borrador corregido' WHERE id = '00000000-0000-7000-8000-000000000070';
        UPDATE legal_document_versions SET published_at = now() WHERE id = '00000000-0000-7000-8000-000000000070';
        UPDATE legal_document_versions SET body = 'cambio después de publicar' WHERE id = '00000000-0000-7000-8000-000000000070';`);
    },
  },
  {
    name: 'Libro de Reclamaciones: se responde una vez y se cierra',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`${COMPLAINT}
        UPDATE complaints SET status = 'in_review', version = 1 WHERE code = '2026-000001';
        UPDATE complaints SET status = 'answered', response = 'Le cambiamos el producto', responded_at = now(), version = 2
          WHERE code = '2026-000001';
        UPDATE complaints SET status = 'closed', closed_at = now(), response_sent_at = now(), version = 3
          WHERE code = '2026-000001';`);
    },
  },
  {
    name: 'Libro de Reclamaciones: código que no corresponde al correlativo → rechazado',
    expect: /ck_complaints_code/,
    run: async (db) => {
      await db.exec(COMPLAINT.replace("'2026-000001'", "'2026-000002'"));
    },
  },
  {
    name: 'Libro de Reclamaciones: respondida sin texto de respuesta → rechazado',
    expect: /ck_complaints_answered/,
    run: async (db) => {
      await db.exec(`${COMPLAINT} UPDATE complaints SET status = 'answered' WHERE code = '2026-000001';`);
    },
  },
  {
    name: 'Libro de Reclamaciones: cambiar lo declarado por el consumidor → rechazado',
    expect: /no puede modificarse/,
    run: async (db) => {
      await db.exec(`${COMPLAINT} UPDATE complaints SET detail = 'otro texto' WHERE code = '2026-000001';`);
    },
  },
  {
    name: 'Libro de Reclamaciones: cambiar una respuesta ya registrada → rechazado',
    expect: /ya fue registrada/,
    run: async (db) => {
      await db.exec(`${COMPLAINT}
        UPDATE complaints SET status = 'answered', response = 'Primera', responded_at = now() WHERE code = '2026-000001';
        UPDATE complaints SET response = 'Corregida' WHERE code = '2026-000001';`);
    },
  },
  {
    name: 'Libro de Reclamaciones: borrar una hoja → rechazado',
    expect: /no puede borrarse/,
    run: async (db) => {
      await db.exec(`${COMPLAINT} DELETE FROM complaints WHERE code = '2026-000001';`);
    },
  },
  {
    name: 'Notificaciones: envío en curso, fallido con reintento y enviado',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`${NOTIFICATION}
        UPDATE notification_log SET status = 'failed', attempts = 1, error = 'caído', next_attempt_at = now()
          WHERE id = '00000000-0000-7000-8000-000000000080';
        UPDATE notification_log SET status = 'sent', attempts = 2, sent_at = now(), next_attempt_at = NULL
          WHERE id = '00000000-0000-7000-8000-000000000080';
        UPDATE notification_log SET status = 'delivered', delivered_at = now()
          WHERE id = '00000000-0000-7000-8000-000000000080';`);
    },
  },
  {
    name: 'Notificaciones: enviado sin fecha de envío → rechazado',
    expect: /ck_notification_log_sent/,
    run: async (db) => {
      await db.exec(`${NOTIFICATION} UPDATE notification_log SET status = 'sent', next_attempt_at = NULL
        WHERE id = '00000000-0000-7000-8000-000000000080';`);
    },
  },
  {
    name: 'Notificaciones: suprimido sin motivo → rechazado',
    expect: /ck_notification_log_suppressed/,
    run: async (db) => {
      await db.exec(`${NOTIFICATION} UPDATE notification_log SET status = 'suppressed', next_attempt_at = NULL
        WHERE id = '00000000-0000-7000-8000-000000000080';`);
    },
  },
  {
    name: 'Notificaciones: reintento programado en un envío ya enviado → rechazado',
    expect: /ck_notification_log_retry/,
    run: async (db) => {
      await db.exec(`${NOTIFICATION} UPDATE notification_log SET status = 'sent', sent_at = now()
        WHERE id = '00000000-0000-7000-8000-000000000080';`);
    },
  },
  {
    name: 'Supresión: dirección con mayúsculas o motivo desconocido → rechazado',
    expect: /ck_suppression_list_address/,
    run: async (db) => {
      await db.exec(`INSERT INTO suppression_list (id, channel, address, reason)
        VALUES ('00000000-0000-7000-8000-000000000081', 'email', 'ana@example.com', 'hard_bounce');
        INSERT INTO suppression_list (id, channel, address, reason)
        VALUES ('00000000-0000-7000-8000-000000000082', 'email', 'Luis@Example.com', 'manual');`);
    },
  },
  {
    name: 'Plantillas: una versión no se edita (se crea otra)',
    expect: /no puede modificarse/,
    run: async (db) => {
      await db.exec(`INSERT INTO notification_template_versions (id, template_id, version_number, subject, body_html, body_text)
        SELECT '00000000-0000-7000-8000-000000000083', id, 1, 'Asunto', '<p>x</p>', 'x'
        FROM notification_templates WHERE code = 'order_cancelled';
        UPDATE notification_template_versions SET subject = 'Otro' WHERE id = '00000000-0000-7000-8000-000000000083';`);
    },
  },
  {
    name: 'Devoluciones: aprobada → inspeccionada → resuelta',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`${RETURN_REQUEST}
        UPDATE return_request_items SET inspection_result = 'resellable', accepted = true
          WHERE id = '00000000-0000-7000-8000-000000000091';
        UPDATE return_requests SET status = 'inspected', received_at = now(), inspected_at = now(),
          approved_refund_cents = 5000, erp_receipt_number = 'DEV-1'
          WHERE id = '00000000-0000-7000-8000-000000000090';
        UPDATE return_requests SET status = 'resolved', resolved_at = now(), resolution = 'refund'
          WHERE id = '00000000-0000-7000-8000-000000000090';`);
    },
  },
  {
    name: 'Devoluciones: rechazada sin motivo → rechazado',
    expect: /ck_return_requests_rejected/,
    run: async (db) => {
      await db.exec(`${RETURN_REQUEST} UPDATE return_requests SET status = 'rejected', rejected_at = now()
        WHERE id = '00000000-0000-7000-8000-000000000090';`);
    },
  },
  {
    name: 'Devoluciones: inspeccionada sin recepción ni monto aprobado → rechazado',
    expect: /ck_return_requests_inspected/,
    run: async (db) => {
      await db.exec(`${RETURN_REQUEST} UPDATE return_requests SET status = 'inspected', inspected_at = now()
        WHERE id = '00000000-0000-7000-8000-000000000090';`);
    },
  },
  {
    name: 'Devoluciones: reembolso aprobado mayor que el estimado → rechazado',
    expect: /ck_return_requests_amounts/,
    run: async (db) => {
      await db.exec(`${RETURN_REQUEST} UPDATE return_requests SET approved_refund_cents = 6000
        WHERE id = '00000000-0000-7000-8000-000000000090';`);
    },
  },
  {
    name: 'Devoluciones: la misma línea dos veces en una solicitud → rechazado',
    expect: /return_request_items_line_key/,
    run: async (db) => {
      await db.exec(`${RETURN_REQUEST}
        INSERT INTO return_request_items (id, return_request_id, order_line_id, quantity, refund_cents)
        VALUES ('00000000-0000-7000-8000-000000000092', '00000000-0000-7000-8000-000000000090',
          '00000000-0000-7000-8000-000000000021', 1, 5000);`);
    },
  },
  {
    name: 'ARCO: solicitud atendida con respuesta y fecha → ok',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`${CUSTOMER}
        INSERT INTO data_subject_requests (id, customer_id, email, type, channel, status, due_at, response, completed_at)
        VALUES ('00000000-0000-7000-8000-0000000000a0', '00000000-0000-7000-8000-000000000001', 'ana@example.com',
          'access', 'self_service', 'completed', '2027-01-14', 'Descarga de sus datos', now());`);
    },
  },
  {
    name: 'ARCO: solicitud atendida sin respuesta → rechazado',
    expect: /ck_data_subject_requests_closed/,
    run: async (db) => {
      await db.exec(`INSERT INTO data_subject_requests (id, email, type, status, due_at, completed_at)
        VALUES ('00000000-0000-7000-8000-0000000000a0', 'ana@example.com', 'cancellation', 'completed', '2027-01-14', now());`);
    },
  },
  {
    name: 'ARCO: solicitud abierta con respuesta → rechazado',
    expect: /ck_data_subject_requests_closed/,
    run: async (db) => {
      await db.exec(`INSERT INTO data_subject_requests (id, email, type, status, due_at, response)
        VALUES ('00000000-0000-7000-8000-0000000000a0', 'ana@example.com', 'access', 'in_progress', '2027-01-14', 'Ya va');`);
    },
  },
  {
    name: 'ARCO: correo con mayúsculas o canal desconocido → rechazado',
    expect: /ck_data_subject_requests_values/,
    run: async (db) => {
      await db.exec(`INSERT INTO data_subject_requests (id, email, type, channel, due_at)
        VALUES ('00000000-0000-7000-8000-0000000000a0', 'Ana@Example.com', 'access', 'web', '2027-01-14');`);
    },
  },
  {
    name: 'ARCO: solicitud desde la cuenta sin cliente → rechazado',
    expect: /ck_data_subject_requests_self_service/,
    run: async (db) => {
      await db.exec(`INSERT INTO data_subject_requests (id, email, type, channel, due_at)
        VALUES ('00000000-0000-7000-8000-0000000000a0', 'ana@example.com', 'access', 'self_service', '2027-01-14');`);
    },
  },
  {
    name: 'ARCO: cliente anonimizado sin fecha → rechazado',
    expect: /ck_customers_anonymized/,
    run: async (db) => {
      await db.exec(`${CUSTOMER} UPDATE customers SET status = 'anonymized'
        WHERE id = '00000000-0000-7000-8000-000000000001';`);
    },
  },
  {
    name: 'conciliación de pagos: revisada con quién y cuándo → ok',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`INSERT INTO payment_reconciliations (date, status, exceptions, last_run_at)
          VALUES ('2026-12-17', 'exceptions', '[{"check":"charge_not_recorded"}]', '2026-12-18T11:00:00Z');
        UPDATE payment_reconciliations SET status = 'reviewed', reviewed_at = '2026-12-18T12:00:00Z',
          reviewed_by_staff_id = '00000000-0000-7000-8000-0000000000b1', review_notes = 'Pago sincronizado'
          WHERE date = '2026-12-17';`);
    },
  },
  {
    name: 'conciliación de pagos: limpia con diferencias → rechazado',
    expect: /ck_payment_reconciliations_review/,
    run: async (db) => {
      await db.exec(`INSERT INTO payment_reconciliations (date, status, exceptions, last_run_at)
        VALUES ('2026-12-17', 'clean', '[{"check":"refund_failed"}]', '2026-12-18T11:00:00Z');`);
    },
  },
  {
    name: 'conciliación de pagos: revisada sin quién → rechazado',
    expect: /ck_payment_reconciliations_review/,
    run: async (db) => {
      await db.exec(`INSERT INTO payment_reconciliations (date, status, last_run_at, reviewed_at)
        VALUES ('2026-12-17', 'reviewed', '2026-12-18T11:00:00Z', '2026-12-18T12:00:00Z');`);
    },
  },
  {
    name: 'conciliación de pagos: revisada no se modifica ni se borra → rechazado',
    expect: /ya se revisó/,
    run: async (db) => {
      await db.exec(`INSERT INTO payment_reconciliations (date, status, last_run_at, reviewed_at, reviewed_by_staff_id)
          VALUES ('2026-12-17', 'reviewed', '2026-12-18T11:00:00Z', '2026-12-18T12:00:00Z',
            '00000000-0000-7000-8000-0000000000b1');
        DELETE FROM payment_reconciliations WHERE date = '2026-12-17';`);
    },
  },
  {
    name: 'conciliación de pagos: sin revisar se recalcula y se borra → ok',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`INSERT INTO payment_reconciliations (date, status, last_run_at)
          VALUES ('2026-12-17', 'clean', '2026-12-18T11:00:00Z');
        UPDATE payment_reconciliations SET runs = 2, version = 1 WHERE date = '2026-12-17';
        DELETE FROM payment_reconciliations WHERE date = '2026-12-17';
        DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM payment_reconciliations) THEN RAISE EXCEPTION 'no se borró'; END IF;
        END $$;`);
    },
  },
  {
    name: 'soporte: ticket de WhatsApp sin quién lo registró → rechazado',
    expect: /ck_support_tickets_origin/,
    run: async (db) => {
      await db.exec(TICKET.replace("'web', 'shipping'", "'whatsapp', 'shipping'"));
    },
  },
  {
    name: 'soporte: resuelto sin fecha ni pausa → rechazado',
    expect: /ck_support_tickets_status/,
    run: async (db) => {
      await db.exec(
        `${TICKET} UPDATE support_tickets SET status = 'solved' WHERE id = '00000000-0000-7000-8000-0000000000f1';`,
      );
    },
  },
  {
    name: 'soporte: el ticket no se borra → rechazado',
    expect: /no se borra/,
    run: async (db) => {
      await db.exec(`${TICKET} DELETE FROM support_messages; DELETE FROM support_tickets;`);
    },
  },
  {
    name: 'soporte: un ticket cerrado no cambia de estado ni recibe mensajes del cliente → rechazado',
    expect: /cerrado/,
    run: async (db) => {
      await db.exec(`${TICKET} ${CLOSE_TICKET}
        INSERT INTO support_messages (id, ticket_id, kind, author_kind, author_name, channel, body)
        VALUES ('00000000-0000-7000-8000-0000000000f3', '00000000-0000-7000-8000-0000000000f1', 'message',
          'customer', 'Luis', 'web', 'Otra');`);
    },
  },
  {
    name: 'soporte: cerrado admite notas internas y la anonimización ARCO → ok',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`${TICKET} ${CLOSE_TICKET}
        INSERT INTO support_messages (id, ticket_id, kind, author_kind, author_name, staff_id, channel, body)
        VALUES ('00000000-0000-7000-8000-0000000000f3', '00000000-0000-7000-8000-0000000000f1', 'note',
          'staff', 'Carla', '${STAFF_ID}', 'backoffice', 'Cliente llamó');
        UPDATE support_tickets SET requester_name = 'Anonimizado', requester_email = 'anonimizado+1@anonimizado.invalid',
          anonymized_at = now() WHERE id = '00000000-0000-7000-8000-0000000000f1';
        UPDATE support_messages SET body = '', author_name = 'Anonimizado', redacted_at = now()
          WHERE id = '00000000-0000-7000-8000-0000000000f2';`);
    },
  },
  {
    name: 'soporte: el texto de un mensaje no se edita → rechazado',
    expect: /solo cambian al anonimizarse/,
    run: async (db) => {
      await db.exec(
        `${TICKET} UPDATE support_messages SET body = 'Otro texto' WHERE id = '00000000-0000-7000-8000-0000000000f2';`,
      );
    },
  },
  {
    name: 'soporte: nota interna escrita por el cliente → rechazado',
    expect: /ck_support_messages_author/,
    run: async (db) => {
      await db.exec(`${TICKET}
        INSERT INTO support_messages (id, ticket_id, kind, author_kind, author_name, channel, body)
        VALUES ('00000000-0000-7000-8000-0000000000f3', '00000000-0000-7000-8000-0000000000f1', 'note',
          'customer', 'Luis', 'web', 'x');`);
    },
  },
  {
    name: 'soporte: correo entrante adjuntado sin ticket → rechazado',
    expect: /ck_support_inbound_emails_values/,
    run: async (db) => {
      await db.exec(`INSERT INTO support_inbound_emails (id, provider, provider_email_id, from_address, status, received_at)
        VALUES ('00000000-0000-7000-8000-0000000000f4', 'resend', 'em_1', 'luis@example.com', 'attached', now());`);
    },
  },
  {
    name: 'semilla: Ubigeo INEI completo (1892 distritos, 196 provincias, 25 departamentos) → ok',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`DO $$ BEGIN
        IF (SELECT count(*) FROM ubigeos) <> 1892
          OR (SELECT count(DISTINCT province_code) FROM ubigeos) <> 196
          OR (SELECT count(DISTINCT department_code) FROM ubigeos) <> 25
          OR EXISTS (SELECT 1 FROM ubigeos WHERE left(code, 2) <> department_code OR left(code, 4) <> province_code)
          OR NOT EXISTS (SELECT 1 FROM ubigeos WHERE code = '150122' AND district = 'MIRAFLORES')
        THEN RAISE EXCEPTION 'Ubigeo incompleto'; END IF;
      END $$;`);
    },
  },
  {
    name: 'búsqueda del catálogo: español sin tildes, por prefijo y con errores de tipeo → ok',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`DO $$ BEGIN
        IF NOT public.catalog_search_document('Camisetas de algodón', NULL, ARRAY['verano'], NULL)
               @@ to_tsquery('pg_catalog.spanish', 'camiseta:* & algodon:*')
          OR NOT public.catalog_search_document('Polo', 'Cuello redondo', ARRAY['verano'], NULL)
               @@ to_tsquery('pg_catalog.spanish', 'veran:*')
          OR public.catalog_search_document('Polo', NULL, NULL, NULL) @@ to_tsquery('pg_catalog.spanish', 'taza:*')
          OR word_similarity(public.catalog_unaccent(lower('mochla')), public.catalog_unaccent(lower('Mochila de viaje'))) < 0.5
          OR NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'products_search_document_idx')
        THEN RAISE EXCEPTION 'búsqueda del catálogo'; END IF;
      END $$;`);
    },
  },
  {
    name: 'listas de deseos: dos predeterminadas del mismo cliente → rechazado',
    expect: /wishlists_customer_default_key/,
    run: async (db) => {
      await db.exec(`${WISHLIST}
        INSERT INTO wishlists (id, customer_id, name, is_default)
        VALUES ('00000000-0000-7000-8000-0000000000e2', '00000000-0000-7000-8000-000000000001', 'Otra', true);`);
    },
  },
  {
    name: 'listas de deseos: nombre repetido sin importar mayúsculas → rechazado',
    expect: /wishlists_customer_name_key/,
    run: async (db) => {
      await db.exec(`${WISHLIST}
        INSERT INTO wishlists (id, customer_id, name)
        VALUES ('00000000-0000-7000-8000-0000000000e2', '00000000-0000-7000-8000-000000000001', 'MI LISTA');`);
    },
  },
  {
    name: 'listas de deseos: pública sin enlace → rechazado',
    expect: /ck_wishlists_share/,
    run: async (db) => {
      await db.exec(`${WISHLIST} UPDATE wishlists SET is_public = true;`);
    },
  },
  {
    name: 'listas de deseos: compartida con enlace y borrada con sus productos → ok',
    expect: 'ok',
    run: async (db) => {
      await db.exec(`${WISHLIST}
        UPDATE wishlists SET is_public = true, share_token = repeat('s', 32);
        DELETE FROM wishlists;`);
    },
  },
];

async function main(): Promise<void> {
  const db = await setup();
  const tables = await one<{ n: number }>(
    db,
    "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name <> '_prisma_migrations'",
  );
  console.log(`ecommerce_db: ${tables.n} tablas creadas\n`);

  let failed = 0;
  for (const c of cases) {
    await db.exec('BEGIN');
    let outcome: string;
    try {
      await c.run(db);
      outcome = c.expect === 'ok' ? 'ok' : 'FALLÓ: debía rechazarse y se aceptó';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      outcome = c.expect instanceof RegExp && c.expect.test(message) ? 'ok' : `FALLÓ: ${message}`;
    } finally {
      await db.exec('ROLLBACK');
    }
    if (outcome !== 'ok') failed++;
    console.log(`${outcome === 'ok' ? '✔' : '✘'} ${c.name}${outcome === 'ok' ? '' : `\n    ${outcome}`}`);
  }
  console.log(`\n${cases.length - failed}/${cases.length} casos correctos`);
  await db.close();
  if (failed > 0) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
