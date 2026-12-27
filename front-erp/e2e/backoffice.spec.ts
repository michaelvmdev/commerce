import { type Page, expect, test } from '@playwright/test';

const PASSWORD = 'clave-de-prueba-1';

async function login(page: Page, email: string, totpCode?: string) {
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  if (totpCode !== undefined) {
    await page.getByLabel('Código de verificación').fill(totpCode);
    await page.getByRole('button', { name: 'Verificar' }).click();
  }
}

test('sin sesión lleva al login y vuelve a la página pedida tras el 2FA', async ({ page }) => {
  await page.goto('/productos?q=polo');
  await expect(page).toHaveURL(/\/login\?next=%2Fproductos%3Fq%3Dpolo$/);
  await login(page, 'ana@empresa.pe', '000000');
  await expect(page.getByText('El código no es válido o ya venció')).toBeVisible();
  await page.getByLabel('Código de verificación').fill('123456');
  await page.getByRole('button', { name: 'Verificar' }).click();
  await expect(page).toHaveURL(/\/productos\?q=polo$/);
  await expect(page.getByRole('link', { name: 'Polo básico de algodón pima' })).toBeVisible();
  await expect(page.getByText('Casaca impermeable')).toHaveCount(0);
});

test('inicio con los avisos de ambos sistemas y decisión de una aprobación', async ({ page }) => {
  await page.goto('/login');
  await login(page, 'ana@empresa.pe', '123456');
  await expect(page.getByRole('heading', { name: 'Hola, Ana' })).toBeVisible();
  const alerts = page.getByRole('list', { name: 'Avisos' });
  await expect(alerts.getByText('Reclamos por vencer')).toBeVisible();
  await expect(alerts.getByText('Solicitudes de aprobación por decidir')).toBeVisible();

  await alerts.getByRole('link', { name: 'Atender →' }).click();
  await expect(page).toHaveURL(/\/aprobaciones$/);
  await page.getByRole('link', { name: 'OC-000123 · Textiles Andinos S.A.C.' }).click();
  await expect(page.getByText('Compras mayores a S/ 10 000')).toBeVisible();

  await page.getByRole('button', { name: 'Rechazar' }).click();
  await expect(page.getByText('Para rechazar, explica el motivo')).toBeVisible();
  await page.getByLabel('Comentario').fill('Conforme con el presupuesto');
  await page.getByRole('button', { name: 'Aprobar' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Aprobar' }).click();
  await expect(page.getByText('Solicitud aprobada')).toBeVisible();
  await expect(page.getByText('«Conforme con el presupuesto»')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Aprobar' })).toHaveCount(0);

  await page.goto('/');
  await expect(page.getByText('Solicitudes de aprobación por decidir')).toHaveCount(0);
});

test('una cuenta nueva cambia la contraseña y activa el 2FA antes de entrar', async ({ page }) => {
  await page.goto('/login');
  await login(page, 'nuevo@empresa.pe');
  await expect(page).toHaveURL(/\/cuenta\/contrasena$/);
  await page.goto('/productos');
  await expect(page).toHaveURL(/\/cuenta\/contrasena$/);

  await page.getByLabel('Contraseña actual').fill(PASSWORD);
  await page.getByLabel('Nueva contraseña', { exact: true }).fill('otra-clave-segura-2');
  await page.getByLabel('Repite la nueva contraseña').fill('otra-clave-segura-2');
  await page.getByRole('button', { name: 'Cambiar contraseña' }).click();
  await expect(page).toHaveURL(/\/cuenta\/2fa$/);

  await page.getByRole('button', { name: 'Generar código QR' }).click();
  await expect(page.getByText('JBSWY3DPEHPK3PXP')).toBeVisible();
  await page.getByLabel('Código de verificación').fill('123456');
  await page.getByRole('button', { name: 'Activar 2FA' }).click();
  await expect(page.getByRole('heading', { name: 'Hola, Luis' })).toBeVisible();
  // Sin permiso de aprobar: solo «Mis solicitudes».
  await expect(page.getByRole('link', { name: 'Productos' })).toBeVisible();
  await page.getByRole('link', { name: 'Aprobaciones' }).click();
  await expect(page.getByRole('link', { name: 'Por decidir' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Mis solicitudes' })).toBeVisible();

  await page.getByRole('button', { name: 'Mi cuenta' }).click();
  await page.getByRole('menuitem', { name: 'Cerrar sesión' }).click();
  await expect(page).toHaveURL(/\/login$/);
});
