import { expect, test } from '@playwright/test';

test('lista de deseos: guarda desde la ficha, ordena en listas y comparte por enlace', async ({
  page,
  browser,
}) => {
  // Sin sesión, el corazón lleva al login y vuelve a la ficha.
  await page.goto('/productos/polo-basico-de-algodon');
  await page.getByRole('button', { name: 'Guardar en mi lista de deseos' }).click();
  await expect(page).toHaveURL(/\/ingresar\?next=/);
  await page.getByLabel('Correo electrónico').fill('rosa@cliente.pe');
  await page.getByLabel('Contraseña').fill('clave-de-prueba-1');
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await page.waitForURL(/\/productos\/polo-basico-de-algodon/);

  await page.getByRole('button', { name: 'Guardar en mi lista de deseos' }).click();
  await expect(page.getByText('Guardado en tu lista de deseos')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Quitar de mi lista de deseos' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Mis listas: «Mi lista» con el producto; otra lista y mover el producto.
  await page.goto('/cuenta/listas');
  await expect(page.getByRole('link', { name: /Mi lista.*1 producto/ })).toBeVisible();
  await page.getByLabel('Nueva lista').fill('Regalos');
  await page.getByRole('button', { name: 'Crear lista' }).click();
  await page.waitForURL(/\/cuenta\/listas\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: 'Regalos' })).toBeVisible();
  const giftsUrl = page.url();

  await page.goto('/cuenta/listas');
  await page.getByRole('link', { name: /Mi lista/ }).click();
  await expect(page.getByTestId('wishlist-item')).toHaveCount(1);
  await page.getByLabel('Mover a otra lista').selectOption({ label: 'Regalos' });
  await expect(page.getByText('Producto movido')).toBeVisible();
  await expect(page.getByText('Esta lista está vacía.')).toBeVisible();

  // Compartir: otro navegador sin sesión ve la lista y agrega al carrito.
  await page.goto(giftsUrl);
  await expect(page.getByRole('link', { name: 'Polo básico de algodón' })).toBeVisible();
  await page.getByRole('button', { name: 'Crear enlace para compartir' }).click();
  const link = page.getByLabel('Enlace de la lista');
  await expect(link).toHaveValue(/\/listas\/[A-Za-z0-9_-]{32,}$/);
  const shared = await link.inputValue();

  const guest = await browser.newPage();
  await guest.goto(shared);
  await expect(guest.getByRole('heading', { name: 'Regalos' })).toBeVisible();
  await expect(guest.getByText('Rosa')).toHaveCount(0);
  await guest.getByRole('button', { name: 'Agregar al carrito' }).click();
  await expect(guest.getByText('Agregado al carrito')).toBeVisible();

  await page.getByRole('button', { name: 'Dejar de compartir' }).click();
  await expect(page.getByText('La lista ya no se comparte')).toBeVisible();
  await guest.reload();
  await expect(guest.getByRole('heading', { name: 'Regalos' })).toHaveCount(0);
  await guest.close();

  // La principal no se borra; la otra sí.
  await page.goto(giftsUrl);
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Borrar lista' }).click();
  await page.waitForURL(/\/cuenta\/listas$/);
  await expect(page.getByRole('link', { name: /Regalos/ })).toHaveCount(0);
});
