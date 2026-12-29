// @vitest-environment jsdom
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type ReturnReceipt, inspectionFields } from '@/features/returns/returns';
import { renderWithQuery } from '@/test/render';
import { ActionForm } from './action-form';

const refresh = vi.fn();
const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

const bodies: unknown[] = [];
const server = setupServer(
  http.post('*/api/erp/returns/r1/inspection', async ({ request }) => {
    bodies.push(await request.json());
    return HttpResponse.json({ id: 'r1' });
  }),
  http.post('*/api/erp/users', () => HttpResponse.json({ id: 'u9', temporaryPassword: 'tmp-Secret-1' })),
);
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const receipt = {
  id: 'r1',
  reason: { code: 'changed_mind', name: 'Cambio de opinión', restockable: true, isDefect: false },
  items: [
    { id: 'i1', sku: 'POLO-M', quantity: 1 },
    { id: 'i2', sku: 'POLO-L', quantity: 2 },
  ],
} as unknown as ReturnReceipt;

describe('ActionForm with fixed rows', () => {
  it('inspects every item without adding or removing rows', async () => {
    const user = userEvent.setup();
    renderWithQuery(
      <ActionForm
        request={{ api: 'erp', path: '/returns/r1/inspection', body: { version: 3 } }}
        fields={inspectionFields(receipt)}
        submitLabel="Registrar"
        success="Inspección registrada"
      />,
    );
    expect(screen.queryByRole('button', { name: 'Agregar línea' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Quitar la línea/ })).toBeNull();
    const products = screen.getAllByLabelText(/^Producto/);
    expect(products).toHaveLength(2);
    expect(products[0]).toHaveAttribute('aria-readonly', 'true');
    expect(products[1]).toHaveDisplayValue('POLO-L × 2');

    await user.click(screen.getByRole('button', { name: 'Registrar' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      version: 3,
      items: [
        { itemId: 'i1', condition: 'resellable', accepted: true, destination: 'stock' },
        { itemId: 'i2', condition: 'resellable', accepted: true, destination: 'stock' },
      ],
    });
  });
});

describe('ActionForm with a revealed value', () => {
  it('shows the one-time value and navigates only after closing the dialog', async () => {
    const user = userEvent.setup();
    renderWithQuery(
      <ActionForm
        request={{ api: 'erp', path: '/users' }}
        fields={[{ name: 'email', label: 'Correo', required: true }]}
        submitLabel="Crear"
        redirect="/configuracion/usuarios/{id}"
        success="Usuario creado"
        reveal={{ field: 'temporaryPassword', title: 'Contraseña temporal', description: 'Una sola vez.' }}
      />,
    );
    await user.type(screen.getByLabelText(/^Correo/), 'rosa@empresa.test');
    await user.click(screen.getByRole('button', { name: 'Crear' }));

    const dialog = await screen.findByRole('dialog', { name: 'Contraseña temporal' });
    expect(dialog).toHaveTextContent('tmp-Secret-1');
    expect(push).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Listo' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/configuracion/usuarios/u9'));
  });
});
