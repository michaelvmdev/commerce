import { createHash } from 'node:crypto';
import { type Page, expect, test } from '@playwright/test';

async function chooseMiraflores(page: Page) {
  await page.getByLabel('Departamento').selectOption({ label: 'Lima' });
  await page.getByLabel('Provincia').selectOption({ label: 'Lima' });
  await page.getByLabel('Distrito').selectOption({ label: 'Miraflores' });
}

async function addPoloToCart(page: Page) {
  await page.goto('/');
  await page.getByRole('searchbox', { name: 'Buscar productos' }).fill('polo básico');
  await page.keyboard.press('Enter');
  await page
    .getByRole('link', { name: /Polo básico de algodón/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Polo básico de algodón' })).toBeVisible();
  await page.getByRole('button', { name: 'M', exact: true }).click();
  await page.getByRole('button', { name: 'Agregar al carrito' }).click();
  await expect(page.getByRole('link', { name: 'Carrito: 1 producto' })).toBeVisible();
}

test('invitado: busca, agrega al carrito, calcula el envío, compra y paga con 3DS', async ({ page }) => {
  await addPoloToCart(page);
  await page.goto('/carrito');
  await chooseMiraflores(page);
  await page.getByRole('button', { name: 'Calcular envío' }).click();
  await expect(page.getByText('Envío a domicilio')).toBeVisible();
  await expect(page.getByText('S/ 59.90').first()).toBeVisible();
  await page.getByRole('link', { name: 'Continuar con la compra' }).click();

  await expect(page).toHaveURL(/\/checkout$/);
  await page.getByRole('button', { name: 'Ir a pagar' }).click();
  await expect(page.getByText('Debes aceptar los términos y la política de privacidad.')).toBeVisible();

  await page.getByLabel('Correo electrónico').fill('ana.3ds@cliente.pe');
  await page.getByLabel('Nombre y apellido').fill('Ana Torres');
  await page.getByLabel('Quién recibe').fill('Ana Torres');
  await page.getByLabel('Celular de quien recibe').fill('987654321');
  await page.getByLabel('Dirección', { exact: true }).fill('Av. Larco 123');
  await page.getByLabel('Número de documento').fill('45678912');
  await page.getByLabel('Nombre completo').fill('Ana Torres');
  await page.getByRole('checkbox', { name: /Acepto los términos/ }).check();
  await page.getByRole('button', { name: 'Ir a pagar' }).click();

  await expect(page).toHaveURL(/\/pedido\/[0-9a-f-]{36}$/);
  await expect(page.getByText('Pedido N.º')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Carrito: 0 productos' })).toBeVisible();
  await page.getByRole('button', { name: 'Pagar S/ 59.90' }).click();
  await expect(page.getByRole('heading', { name: /Gracias/ })).toBeVisible();
});

test('invitado: cancela un pedido sin pagar', async ({ page }) => {
  await addPoloToCart(page);
  await page.goto('/carrito');
  await chooseMiraflores(page);
  await page.getByRole('button', { name: 'Calcular envío' }).click();
  await page.getByRole('link', { name: 'Continuar con la compra' }).click();
  await page.getByLabel('Correo electrónico').fill('luis@cliente.pe');
  await page.getByLabel('Nombre y apellido').fill('Luis Rojas');
  await page.getByLabel('Quién recibe').fill('Luis Rojas');
  await page.getByLabel('Celular de quien recibe').fill('987654322');
  await page.getByLabel('Dirección', { exact: true }).fill('Calle Las Begonias 450');
  await page.getByLabel('Número de documento').fill('45678913');
  await page.getByLabel('Nombre completo').fill('Luis Rojas');
  await page.getByRole('checkbox', { name: /Acepto los términos/ }).check();
  await page.getByRole('button', { name: 'Ir a pagar' }).click();
  await expect(page).toHaveURL(/\/pedido\//);

  await page.getByRole('button', { name: 'Cancelar pedido' }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: /Cancelar pedido|Sí/ })
    .click();
  await expect(page.getByRole('heading', { name: 'Pedido cancelado' })).toBeVisible();
});

test('cliente: ingresa con carrito de invitado, compra con su dirección guardada y lo ve en su cuenta', async ({
  page,
}) => {
  await addPoloToCart(page);
  await page.goto('/ingresar?next=%2Fcarrito');
  await page.getByLabel('Correo electrónico').fill('rosa@cliente.pe');
  await page.getByLabel('Contraseña').fill('una clave errada');
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByText('Correo o contraseña incorrectos')).toBeVisible();
  await page.getByLabel('Contraseña').fill('clave-de-prueba-1');
  await page.getByRole('button', { name: 'Ingresar' }).click();

  await expect(page).toHaveURL(/\/carrito$/);
  await expect(page.getByRole('link', { name: 'Carrito: 1 producto' })).toBeVisible();
  await chooseMiraflores(page);
  await page.getByRole('button', { name: 'Calcular envío' }).click();
  await page.getByRole('link', { name: 'Continuar con la compra' }).click();
  await expect(page.getByText('Compras como Rosa Quispe')).toBeVisible();
  await expect(page.getByLabel('Número de documento')).toHaveValue('12345678');
  await page.getByRole('checkbox', { name: /Acepto los términos/ }).check();
  await page.getByRole('button', { name: 'Ir a pagar' }).click();
  await page.getByRole('button', { name: 'Pagar S/ 59.90' }).click();
  await expect(page.getByRole('heading', { name: /Gracias/ })).toBeVisible();

  await page.goto('/cuenta/pedidos');
  await expect(page.getByText('Confirmado').or(page.getByText('Por preparar')).first()).toBeVisible();
  await page
    .getByRole('link', { name: /Pedido N\.º/ })
    .first()
    .click();
  await expect(page.getByText('Av. Larco 456')).toBeVisible();

  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/cuenta');
  await expect(page).toHaveURL(/\/ingresar\?next=%2Fcuenta$/);
});

test('invitado: sigue su pedido en otro navegador con el número y el correo, y desde el enlace del correo', async ({
  page,
  browser,
}) => {
  await addPoloToCart(page);
  await page.goto('/carrito');
  await chooseMiraflores(page);
  await page.getByRole('button', { name: 'Calcular envío' }).click();
  await page.getByRole('link', { name: 'Continuar con la compra' }).click();
  await page.getByLabel('Correo electrónico').fill('carla@cliente.pe');
  await page.getByLabel('Nombre y apellido').fill('Carla Díaz');
  await page.getByLabel('Quién recibe').fill('Carla Díaz');
  await page.getByLabel('Celular de quien recibe').fill('987654323');
  await page.getByLabel('Dirección', { exact: true }).fill('Jr. Ucayali 230');
  await page.getByLabel('Número de documento').fill('45678914');
  await page.getByLabel('Nombre completo').fill('Carla Díaz');
  await page.getByRole('checkbox', { name: /Acepto los términos/ }).check();
  await page.getByRole('button', { name: 'Ir a pagar' }).click();
  await expect(page).toHaveURL(/\/pedido\/[0-9a-f-]{36}$/);
  const orderId = page.url().split('/').pop()!;
  const number = (await page.getByText(/Pedido N\.º \d+/).textContent())!.replace(/\D/g, '');
  await page.getByRole('button', { name: /^Pagar S\// }).click();
  await expect(page.getByRole('heading', { name: /Gracias/ })).toBeVisible();

  // Otro navegador, sin las cookies del checkout: el pedido no se abre…
  const other = await browser.newContext();
  const tracker = await other.newPage();
  await tracker.goto(`/pedido/${orderId}`);
  await expect(tracker.getByRole('heading', { name: 'No pudimos abrir este pedido' })).toBeVisible();
  await tracker.getByRole('link', { name: 'Buscar mi pedido' }).click();

  // …hasta buscarlo con el número y el correo.
  await expect(tracker.getByRole('heading', { name: 'Seguimiento de pedido' })).toBeVisible();
  await tracker.getByLabel('Número de pedido').fill(number);
  await tracker.getByLabel('Correo con que hiciste el pedido').fill('otra@cliente.pe');
  await tracker.getByRole('button', { name: 'Ver mi pedido' }).click();
  await expect(tracker.getByText('No encontramos un pedido con ese número y correo')).toBeVisible();
  await tracker.getByLabel('Correo con que hiciste el pedido').fill('Carla@Cliente.pe');
  await tracker.getByRole('button', { name: 'Ver mi pedido' }).click();
  await expect(tracker).toHaveURL(new RegExp(`/pedido/${orderId}$`));
  await expect(tracker.getByText(`Pedido N.º ${number}`)).toBeVisible();
  await expect(tracker.getByText(/Olva Courier · Guía OLV/)).toBeVisible();
  await expect(tracker.getByRole('link', { name: 'Seguir el envío' })).toBeVisible();
  await other.close();

  // El enlace del correo (`?acceso=`) abre el pedido en un navegador nuevo y sale de la URL.
  const fresh = await browser.newContext();
  const fromEmail = await fresh.newPage();
  const link = createHash('sha1').update(`fake-order-link:${orderId}`).digest('hex');
  await fromEmail.goto(`/pedido/${orderId}?acceso=${link}`);
  await expect(fromEmail).toHaveURL(new RegExp(`/pedido/${orderId}$`));
  await expect(fromEmail.getByText(`Pedido N.º ${number}`)).toBeVisible();
  await fresh.close();
});
