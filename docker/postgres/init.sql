-- Una base de datos por bounded context (nunca compartir tablas entre sistemas).
-- Las bases *_shadow las usa `prisma migrate dev` para detectar cambios.
CREATE DATABASE ecommerce_db;
CREATE DATABASE ecommerce_shadow;
CREATE DATABASE erp_db;
CREATE DATABASE erp_shadow;
