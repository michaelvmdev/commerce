-- Búsqueda del catálogo de la tienda (doc 01 §7): texto completo en español sin tildes y
-- tolerancia a errores de tipeo con trigramas. Prisma no modela estos índices por expresión.
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- unaccent(text) es STABLE (depende del diccionario de búsqueda por defecto); con el diccionario
-- explícito el resultado es fijo y la función se puede usar en índices. Todo va calificado con
-- el esquema: al construir un índice, PostgreSQL evalúa la expresión con un search_path seguro.
CREATE OR REPLACE FUNCTION public.catalog_unaccent(value text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, value) $$;

-- Documento de búsqueda de una ficha: título (peso A), subtítulo y etiquetas (B), descripción (C).
CREATE OR REPLACE FUNCTION public.catalog_search_document(title text, subtitle text, tags text[], description text)
  RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$
    SELECT setweight(to_tsvector('pg_catalog.spanish'::regconfig, public.catalog_unaccent(coalesce(title, ''))), 'A')
        || setweight(to_tsvector('pg_catalog.spanish'::regconfig,
             public.catalog_unaccent(coalesce(subtitle, '') || ' ' || coalesce(array_to_string(tags, ' '), ''))), 'B')
        || setweight(to_tsvector('pg_catalog.spanish'::regconfig, public.catalog_unaccent(coalesce(description, ''))), 'C')
  $$;

CREATE INDEX "products_search_document_idx" ON "products"
  USING gin (public.catalog_search_document("title", "subtitle", "tags", "description"))
  WHERE "publication_status" = 'published';

CREATE INDEX "products_title_trgm_idx" ON "products"
  USING gin (public.catalog_unaccent(lower("title")) public.gin_trgm_ops)
  WHERE "publication_status" = 'published';
