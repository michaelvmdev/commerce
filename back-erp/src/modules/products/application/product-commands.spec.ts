import { parseIntegrationEvent } from '@commerce/contracts';
import { unwrap } from '@commerce/kernel';
import { createProductsTestbed } from '../../../../test/support/products-fakes';
import { priceOutbox } from './integration-events';
import {
  AddVariantCommand,
  ChangeStatusCommand,
  CreateBrandCommand,
  CreateCategoryCommand,
  CreateProductCommand,
  SetVariantPriceCommand,
  UpdateProductCommand,
  UpdateVariantCommand,
} from './product-commands';

const ACTOR = '0193a1b2-c3d4-7e5f-8a6b-0000000000aa';
const DAY_MS = 86_400_000;

const POLO = {
  name: 'Polo básico',
  kind: 'variant',
  variants: [
    { sku: 'POLO-ROJ-S', optionValues: { Color: 'Rojo', Talla: 'S' } },
    { sku: 'POLO-ROJ-M', optionValues: { Color: 'Rojo', Talla: 'M' }, weightGrams: 180 },
  ],
};

/** El outbox guarda el payload; el relay arma el sobre. Aquí se rearma y valida contra el contrato. */
function asEnvelope(message: {
  eventId: string;
  eventType: string;
  eventVersion: number;
  payload: unknown;
  occurredAt: Date;
}) {
  return parseIntegrationEvent({
    eventId: message.eventId,
    eventType: message.eventType,
    eventVersion: message.eventVersion,
    producer: 'erp',
    occurredAt: message.occurredAt.toISOString(),
    payload: message.payload,
  });
}

describe('casos de uso de products', () => {
  describe('CreateProduct', () => {
    it('crea el producto con sus variantes y escribe ProductCreated (versión 0) en el outbox', async () => {
      const tb = createProductsTestbed();
      const ref = unwrap(await tb.createProduct.execute(new CreateProductCommand(POLO)));
      expect(ref).toMatchObject({ version: 0 });
      expect(ref.variantIds).toHaveLength(2);
      expect(tb.products.rows.get(ref.id)).toMatchObject({ name: 'Polo básico', version: 0 });

      const [message] = tb.outbox.ofType('ProductCreated');
      expect(message).toMatchObject({ aggregateType: 'Product', aggregateId: ref.id, eventVersion: 1 });
      const envelope = asEnvelope(message!);
      expect(envelope.ok).toBe(true);
      expect(message!.payload).toMatchObject({
        productId: ref.id,
        kind: 'variant',
        status: 'active',
        version: 0,
        variants: [
          {
            sku: 'POLO-ROJ-S',
            optionValues: { Color: 'Rojo', Talla: 'S' },
            taxCategory: 'gravado',
            isSellable: true,
          },
          { sku: 'POLO-ROJ-M', weightGrams: 180 },
        ],
      });
    });

    it('valida que la categoría y la marca existan', async () => {
      const tb = createProductsTestbed();
      expect(
        await tb.createProduct.execute(
          new CreateProductCommand({ ...POLO, categoryId: '0193a1b2-c3d4-7e5f-8a6b-000000000001' }),
        ),
      ).toMatchObject({ ok: false, error: { code: 'products.unknown_category' } });
      expect(
        await tb.createProduct.execute(
          new CreateProductCommand({ ...POLO, brandId: '0193a1b2-c3d4-7e5f-8a6b-000000000002' }),
        ),
      ).toMatchObject({ ok: false, error: { code: 'products.unknown_brand' } });

      const category = unwrap(
        await tb.createCategory.execute(new CreateCategoryCommand({ code: 'ropa', name: 'Ropa' })),
      );
      const brand = unwrap(await tb.createBrand.execute(new CreateBrandCommand('Marca Perú')));
      expect(
        await tb.createProduct.execute(
          new CreateProductCommand({ ...POLO, categoryId: category.id, brandId: brand.id }),
        ),
      ).toMatchObject({ ok: true });
    });

    it('rechaza SKUs que ya existen en otro producto', async () => {
      const tb = createProductsTestbed();
      unwrap(await tb.createProduct.execute(new CreateProductCommand(POLO)));
      const again = await tb.createProduct.execute(
        new CreateProductCommand({ name: 'Otro', kind: 'simple', variants: [{ sku: 'polo-roj-m' }] }),
      );
      expect(again).toMatchObject({
        ok: false,
        error: { code: 'products.sku_taken', details: { skus: ['POLO-ROJ-M'] } },
      });
      expect(tb.outbox.messages).toHaveLength(1);
    });

    it('propaga los errores del dominio sin escribir nada', async () => {
      const tb = createProductsTestbed();
      expect(
        await tb.createProduct.execute(new CreateProductCommand({ ...POLO, kind: 'gift_card' })),
      ).toMatchObject({
        error: { code: 'products.unsupported_kind' },
      });
      expect(tb.outbox.messages).toEqual([]);
    });
  });

  describe('edición', () => {
    it('actualiza datos, agrega y edita variantes con ProductUpdated y versión creciente', async () => {
      const tb = createProductsTestbed();
      const { id, variantIds } = unwrap(await tb.createProduct.execute(new CreateProductCommand(POLO)));

      expect(
        unwrap(await tb.updateProduct.execute(new UpdateProductCommand(id, { name: 'Polo pima' }, 0))),
      ).toMatchObject({
        version: 1,
      });
      const added = unwrap(
        await tb.addVariant.execute(
          new AddVariantCommand(id, { sku: 'POLO-AZU-M', optionValues: { Color: 'Azul', Talla: 'M' } }),
        ),
      );
      expect(added).toMatchObject({ version: 2 });
      expect(added.variantIds).toHaveLength(3);
      expect(
        unwrap(
          await tb.updateVariant.execute(new UpdateVariantCommand(id, variantIds[0]!, { isSellable: false })),
        ),
      ).toMatchObject({ version: 3 });

      const updates = tb.outbox.ofType('ProductUpdated');
      expect(updates.map((message) => (message.payload as { version: number }).version)).toEqual([1, 2, 3]);
      expect(updates.every((message) => asEnvelope(message).ok)).toBe(true);
      expect(updates[2]!.payload).toMatchObject({
        name: 'Polo pima',
        variants: [{ isSellable: false }, {}, { sku: 'POLO-AZU-M' }],
      });
    });

    it('no escribe eventos si nada cambió', async () => {
      const tb = createProductsTestbed();
      const { id } = unwrap(await tb.createProduct.execute(new CreateProductCommand(POLO)));
      expect(
        unwrap(await tb.updateProduct.execute(new UpdateProductCommand(id, { name: 'Polo básico' }))),
      ).toMatchObject({
        version: 0,
      });
      expect(tb.outbox.ofType('ProductUpdated')).toEqual([]);
    });

    it('detecta ediciones sobre una versión vieja y productos inexistentes', async () => {
      const tb = createProductsTestbed();
      const { id } = unwrap(await tb.createProduct.execute(new CreateProductCommand(POLO)));
      unwrap(await tb.updateProduct.execute(new UpdateProductCommand(id, { name: 'Polo v1' })));
      expect(
        await tb.updateProduct.execute(new UpdateProductCommand(id, { name: 'Polo v2' }, 0)),
      ).toMatchObject({
        error: { code: 'products.version_mismatch', details: { expectedVersion: 0, currentVersion: 1 } },
      });
      expect(
        await tb.updateProduct.execute(
          new UpdateProductCommand('0193a1b2-c3d4-7e5f-8a6b-00000000dead', { name: 'X' }),
        ),
      ).toMatchObject({ error: { code: 'products.not_found' } });
    });

    it('valida referencias, SKUs y reglas del dominio al editar', async () => {
      const tb = createProductsTestbed();
      const { id, variantIds } = unwrap(await tb.createProduct.execute(new CreateProductCommand(POLO)));
      unwrap(
        await tb.createProduct.execute(
          new CreateProductCommand({ name: 'Taza', kind: 'simple', variants: [{ sku: 'TAZA-1' }] }),
        ),
      );
      expect(
        await tb.updateProduct.execute(
          new UpdateProductCommand(id, { brandId: '0193a1b2-c3d4-7e5f-8a6b-000000000002' }),
        ),
      ).toMatchObject({ error: { code: 'products.unknown_brand' } });
      expect(await tb.updateProduct.execute(new UpdateProductCommand(id, { name: '' }))).toMatchObject({
        error: { code: 'products.invalid_name' },
      });
      expect(
        await tb.addVariant.execute(
          new AddVariantCommand(id, { sku: 'TAZA-1', optionValues: { Color: 'Verde', Talla: 'L' } }),
        ),
      ).toMatchObject({ error: { code: 'products.sku_taken' } });
      expect(
        await tb.addVariant.execute(
          new AddVariantCommand(id, { sku: 'X1', optionValues: { Color: 'Rojo', Talla: 'S' } }),
        ),
      ).toMatchObject({
        error: { code: 'products.duplicate_combination' },
      });
      expect(
        await tb.updateVariant.execute(new UpdateVariantCommand(id, variantIds[0]!, { weightGrams: -1 })),
      ).toMatchObject({
        error: { code: 'products.invalid_weight' },
      });
      for (const result of [
        await tb.addVariant.execute(new AddVariantCommand(id, { sku: 'Z' }, 99)),
        await tb.updateVariant.execute(new UpdateVariantCommand(id, variantIds[0]!, {}, 99)),
        await tb.changeStatus.execute(new ChangeStatusCommand(id, null, 'inactive', 99)),
      ]) {
        expect(result).toMatchObject({ error: { code: 'products.version_mismatch' } });
      }
    });

    it('cambia estados del producto y de las variantes', async () => {
      const tb = createProductsTestbed();
      const { id, variantIds } = unwrap(await tb.createProduct.execute(new CreateProductCommand(POLO)));
      unwrap(await tb.changeStatus.execute(new ChangeStatusCommand(id, variantIds[0]!, 'archived')));
      expect(
        await tb.changeStatus.execute(new ChangeStatusCommand(id, variantIds[1]!, 'archived')),
      ).toMatchObject({
        error: { code: 'products.last_variant' },
      });
      unwrap(await tb.changeStatus.execute(new ChangeStatusCommand(id, null, 'archived')));
      expect(tb.products.rows.get(id)).toMatchObject({ status: 'archived', version: 2 });
      expect(tb.outbox.ofType('ProductUpdated').at(-1)!.payload).toMatchObject({
        status: 'archived',
        variants: [{ status: 'archived' }, { status: 'archived' }],
      });
    });
  });

  describe('SetVariantPrice', () => {
    async function withProduct() {
      const tb = createProductsTestbed();
      const { variantIds } = unwrap(await tb.createProduct.execute(new CreateProductCommand(POLO)));
      return { tb, variantId: variantIds[0]! };
    }
    const price = (priceCents: number, compareAtPriceCents: number | null = null) => ({
      priceCents,
      compareAtPriceCents,
      minimumPriceCents: null,
    });

    it('fija el precio, guarda el historial con el autor y publica PriceChanged', async () => {
      const { tb, variantId } = await withProduct();
      expect(
        unwrap(
          await tb.setPrice.execute(
            new SetVariantPriceCommand(ACTOR, variantId, { ...price(5990), reason: 'Alta' }),
          ),
        ),
      ).toEqual({
        variantId,
        changed: true,
      });
      expect(tb.prices.history).toEqual([
        expect.objectContaining({
          variantId,
          priceCents: 5990,
          validTo: null,
          reason: 'Alta',
          changedByUserId: ACTOR,
        }),
      ]);
      const [message] = tb.outbox.ofType('PriceChanged');
      expect(asEnvelope(message!).ok).toBe(true);
      expect(message!.payload).toMatchObject({
        variantId,
        priceListCode: 'DEFAULT',
        currency: 'PEN',
        priceCents: 5990,
        taxCategory: 'gravado',
        version: 1,
      });
    });

    it('acepta como tachado un precio cobrado hace poco y cierra el tramo anterior', async () => {
      const { tb, variantId } = await withProduct();
      unwrap(await tb.setPrice.execute(new SetVariantPriceCommand(ACTOR, variantId, price(5990))));
      tb.clock.advanceMs(5 * DAY_MS);
      unwrap(await tb.setPrice.execute(new SetVariantPriceCommand(ACTOR, variantId, price(4990, 5990))));
      expect(tb.prices.history.map((period) => [period.priceCents, period.validTo])).toEqual([
        [5990, tb.clock.now()],
        [4990, null],
      ]);
      expect(
        tb.outbox.ofType('PriceChanged').map((message) => (message.payload as { version: number }).version),
      ).toEqual([1, 2]);
    });

    it('rechaza un tachado que no se cobró en la ventana', async () => {
      const { tb, variantId } = await withProduct();
      unwrap(await tb.setPrice.execute(new SetVariantPriceCommand(ACTOR, variantId, price(9990))));
      tb.clock.advanceMs(DAY_MS);
      unwrap(await tb.setPrice.execute(new SetVariantPriceCommand(ACTOR, variantId, price(5990))));
      tb.clock.advanceMs(40 * DAY_MS);
      expect(
        await tb.setPrice.execute(new SetVariantPriceCommand(ACTOR, variantId, price(4990, 9990))),
      ).toMatchObject({
        error: { code: 'products.compare_at_not_charged', details: { highestRecentPriceCents: 5990 } },
      });
    });

    it('no registra nada si el precio es el mismo', async () => {
      const { tb, variantId } = await withProduct();
      unwrap(await tb.setPrice.execute(new SetVariantPriceCommand(ACTOR, variantId, price(5990))));
      const unchanged = (await tb.prices.findForVariant(variantId, new Date(0)))!;
      expect(priceOutbox(unchanged, tb.ids)).toEqual([]);
      expect(
        unwrap(await tb.setPrice.execute(new SetVariantPriceCommand(ACTOR, variantId, price(5990)))),
      ).toEqual({
        variantId,
        changed: false,
      });
      expect(tb.prices.history).toHaveLength(1);
    });

    it('responde 404 para variantes inexistentes', async () => {
      const { tb } = await withProduct();
      expect(
        await tb.setPrice.execute(
          new SetVariantPriceCommand(ACTOR, '0193a1b2-c3d4-7e5f-8a6b-00000000dead', price(100)),
        ),
      ).toMatchObject({ error: { code: 'products.variant_not_found' } });
    });
  });

  describe('categorías y marcas', () => {
    it('crea categorías con padre y evita códigos repetidos', async () => {
      const tb = createProductsTestbed();
      const parent = unwrap(
        await tb.createCategory.execute(new CreateCategoryCommand({ code: 'ropa', name: 'Ropa' })),
      );
      const child = unwrap(
        await tb.createCategory.execute(
          new CreateCategoryCommand({ code: 'polos', name: 'Polos', parentId: parent.id }),
        ),
      );
      expect(tb.references.categories.get(child.id)).toMatchObject({ code: 'POLOS', parentId: parent.id });
      expect(
        await tb.createCategory.execute(new CreateCategoryCommand({ code: 'ROPA', name: 'Otra' })),
      ).toMatchObject({
        error: { code: 'products.category_code_taken' },
      });
      expect(
        await tb.createCategory.execute(
          new CreateCategoryCommand({
            code: 'x',
            name: 'X',
            parentId: '0193a1b2-c3d4-7e5f-8a6b-000000000001',
          }),
        ),
      ).toMatchObject({ error: { code: 'products.unknown_category' } });
      expect(
        await tb.createCategory.execute(new CreateCategoryCommand({ code: 'mal código', name: 'X' })),
      ).toMatchObject({
        error: { code: 'products.invalid_category_code' },
      });
    });

    it('evita marcas repetidas sin distinguir mayúsculas', async () => {
      const tb = createProductsTestbed();
      unwrap(await tb.createBrand.execute(new CreateBrandCommand('Marca Perú')));
      expect(await tb.createBrand.execute(new CreateBrandCommand('marca perú'))).toMatchObject({
        error: { code: 'products.brand_name_taken' },
      });
      expect(await tb.createBrand.execute(new CreateBrandCommand(' '))).toMatchObject({
        error: { code: 'products.invalid_brand_name' },
      });
    });
  });
});
