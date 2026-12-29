import { expect, test } from '@playwright/test';

test('Libro de Reclamaciones: registra una hoja sin cuenta y consulta su estado', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: /Libro de Reclamaciones/ }).click();
  await expect(page.getByText('RUC 20100070970')).toBeVisible();

  await page.getByLabel('Nombre completo').fill('Carmen Flores');
  await page.getByLabel('Número de documento').fill('41234567');
  await page.getByLabel('Domicilio').fill('Jr. Junín 120, Lima');
  await page.getByLabel('Correo electrónico').fill('carmen@cliente.pe');
  await page.getByLabel('Descripción').fill('Polo básico talla M');
  await page.getByLabel('Monto reclamado en S/ (opcional)').fill('49.90');
  await page.getByLabel('Detalle').fill('El polo llegó con una costura rota.');
  await page.getByLabel('Pedido', { exact: true }).fill('Que me lo cambien por uno nuevo.');
  await page.getByRole('button', { name: 'Enviar hoja de reclamación' }).click();
  await expect(page.getByText('Confirma que los datos son correctos.')).toBeVisible();
  await page.getByRole('checkbox', { name: /Declaro que los datos/ }).check();
  await page.getByRole('button', { name: 'Enviar hoja de reclamación' }).click();
  await expect(page.getByRole('heading', { name: /Reclamo N\.º 2026-\d{6} registrado/ })).toBeVisible();
  const code =
    (await page.getByRole('heading', { name: /registrado/ }).textContent())?.match(/2026-\d{6}/)?.[0] ?? '';

  await page.goto('/libro-de-reclamaciones/consulta');
  await page.getByLabel('Número de la hoja').fill(code);
  await page.getByLabel('Correo con que la registraste').fill('otro@cliente.pe');
  await page.getByRole('button', { name: 'Consultar' }).click();
  await expect(page.getByText('No encontramos una hoja con ese número y correo')).toBeVisible();
  await page.getByLabel('Correo con que la registraste').fill('carmen@cliente.pe');
  await page.getByRole('button', { name: 'Consultar' }).click();
  await expect(page.getByText('Registrada').first()).toBeVisible();
});

test('atención al cliente: el invitado abre una consulta y responde por su enlace', async ({ page }) => {
  await page.goto('/ayuda');
  await page.getByLabel('Nombre').fill('Jorge Díaz');
  await page.getByLabel('Correo electrónico').fill('jorge@cliente.pe');
  await page.getByLabel('Tema').selectOption({ label: 'Envío y entrega' });
  await page.getByLabel('Asunto').fill('¿Envían a Arequipa?');
  await page.getByLabel('Mensaje').fill('Quisiera saber si hacen envíos a Arequipa.');
  await page.getByRole('button', { name: 'Enviar consulta' }).click();

  await expect(page).toHaveURL(/\/ayuda\/consultas\/\d+\.[0-9a-f]{32}$/);
  await expect(page.getByRole('heading', { name: '¿Envían a Arequipa?' })).toBeVisible();
  await page.getByLabel('Responder').fill('Es para el distrito de Cayma.');
  await page.getByRole('button', { name: 'Enviar', exact: true }).click();
  await expect(page.getByText('Es para el distrito de Cayma.')).toBeVisible();
});

test('textos legales con versiones y páginas de contenido', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('contentinfo').getByRole('link', { name: 'Términos y condiciones' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Términos y condiciones' })).toBeVisible();
  await expect(page.getByText(/Versión 2 · vigente desde/)).toBeVisible();
  await page.getByRole('link', { name: 'Versión 1' }).click();
  await expect(page.getByText('Estás viendo una versión anterior.')).toBeVisible();

  await page.goto('/paginas/preguntas-frecuentes');
  await page.getByText('¿Cuánto demora el envío?').click();
  await expect(page.getByText('De 1 a 3 días hábiles en Lima.')).toBeVisible();
  await page.goto('/paginas/no-existe');
  await expect(page.getByRole('heading', { name: 'No encontramos esta página' })).toBeVisible();
});
