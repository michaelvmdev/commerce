-- shipping: concurrencia optimista (version) en zonas y métodos del backoffice, y destino +
-- método de envío elegidos en el carrito para cotizar (doc 02 §4 paso 6, doc 05 §6).
-- AlterTable
ALTER TABLE "carts" ADD COLUMN     "shipping_method_id" UUID,
ADD COLUMN     "shipping_ubigeo_code" CHAR(6);

-- AlterTable
ALTER TABLE "shipping_methods" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "shipping_zones" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- AddForeignKey
ALTER TABLE "carts" ADD CONSTRAINT "carts_shipping_ubigeo_code_fkey" FOREIGN KEY ("shipping_ubigeo_code") REFERENCES "ubigeos"("code") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carts" ADD CONSTRAINT "carts_shipping_method_id_fkey" FOREIGN KEY ("shipping_method_id") REFERENCES "shipping_methods"("id") ON DELETE SET NULL ON UPDATE CASCADE;

