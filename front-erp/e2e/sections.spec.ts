import { expect, test } from '@playwright/test';

/**
 * Recorre cada entrada del menú con una cuenta que tiene todos los permisos y los backends falsos
 * respondiendo listas vacías: cada página debe abrir con su título, sin la página de error.
 */
test('cada sección del menú abre con listas vacías', async ({ page }) => {
  test.setTimeout(600_000);
  await page.goto('/login');
  await page.getByLabel('Correo').fill('todo@empresa.pe');
  await page.getByLabel('Contraseña').fill('clave-de-prueba-1');
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByRole('heading', { name: 'Hola, Rosa' })).toBeVisible();

  const hrefs = await page
    .getByRole('navigation', { name: 'Secciones' })
    .locator('a[href^="/"]')
    .evaluateAll((links) => [...new Set(links.map((link) => link.getAttribute('href') ?? '/'))]);
  expect(hrefs.length).toBeGreaterThan(50);

  for (const href of hrefs) {
    await test.step(href, async () => {
      const response = await page.goto(href);
      expect.soft(response?.status(), `estado de ${href}`).toBe(200);
      await expect.soft(page.getByRole('heading', { level: 1 }).first(), `título de ${href}`).toBeVisible();
    });
  }
});
