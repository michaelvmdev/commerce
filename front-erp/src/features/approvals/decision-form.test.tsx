// @vitest-environment jsdom
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithQuery } from '@/test/render';
import { DecisionForm } from './decision-form';
import { WithdrawButton } from './withdraw-button';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const toastSuccess = vi.fn();
vi.mock('sonner', () => ({ toast: { success: (message: string) => toastSuccess(message) } }));

const ID = '0193f3a8-0000-7000-8000-000000000001';
const bodies: unknown[] = [];
const server = setupServer(
  http.post(`*/api/erp/approvals/requests/${ID}/approve`, async ({ request }) => {
    bodies.push(await request.json());
    return HttpResponse.json({ id: ID, status: 'approved', version: 4 });
  }),
  http.post(`*/api/erp/approvals/requests/${ID}/reject`, async ({ request }) => {
    bodies.push(await request.json());
    return HttpResponse.json({ id: ID, status: 'rejected', version: 4 });
  }),
  http.post(`*/api/erp/approvals/requests/${ID}/cancel`, async ({ request }) => {
    bodies.push(await request.json());
    return HttpResponse.json({ id: ID, status: 'cancelled', version: 4 });
  }),
);

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  bodies.length = 0;
  refresh.mockClear();
  toastSuccess.mockClear();
});

describe('DecisionForm', () => {
  it('aprueba con la versión vista tras confirmar', async () => {
    const user = userEvent.setup();
    renderWithQuery(<DecisionForm requestId={ID} version={3} requires2fa={false} />);
    await user.type(screen.getByLabelText('Comentario'), '  Conforme ');
    await user.click(screen.getByRole('button', { name: 'Aprobar' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('¿Aprobar la solicitud?');
    await user.click(screen.getByRole('button', { name: 'Aprobar' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(bodies).toEqual([{ version: 3, comment: 'Conforme' }]);
    expect(toastSuccess).toHaveBeenCalledWith('Solicitud aprobada');
  });

  it('para rechazar exige un comentario', async () => {
    const user = userEvent.setup();
    renderWithQuery(<DecisionForm requestId={ID} version={3} requires2fa />);
    expect(screen.getByText(/exige haber ingresado con 2FA/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Rechazar' }));
    expect(screen.getByText('Para rechazar, explica el motivo en el comentario.')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Comentario'), 'Sin presupuesto');
    await user.click(screen.getByRole('button', { name: 'Rechazar' }));
    await user.click(screen.getByRole('button', { name: 'Rechazar' }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Solicitud rechazada'));
    expect(bodies).toEqual([{ version: 3, comment: 'Sin presupuesto' }]);
  });

  it('cancelar la confirmación no decide nada', async () => {
    const user = userEvent.setup();
    renderWithQuery(<DecisionForm requestId={ID} version={3} requires2fa={false} />);
    await user.click(screen.getByRole('button', { name: 'Aprobar' }));
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(bodies).toEqual([]);
  });

  it('si otro cambió la solicitud, lo explica', async () => {
    server.use(
      http.post(`*/api/erp/approvals/requests/${ID}/approve`, () =>
        HttpResponse.json(
          { status: 409, code: 'approvals.version_mismatch', title: 'Conflicto' },
          { status: 409 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderWithQuery(<DecisionForm requestId={ID} version={3} requires2fa={false} />);
    await user.click(screen.getByRole('button', { name: 'Aprobar' }));
    await user.click(screen.getByRole('button', { name: 'Aprobar' }));
    expect(await screen.findByText(/Alguien cambió la solicitud/)).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('otro error muestra el detalle del backend', async () => {
    server.use(
      http.post(`*/api/erp/approvals/requests/${ID}/approve`, () =>
        HttpResponse.json(
          { status: 403, code: 'approvals.segregation', detail: 'No puedes decidir lo que pediste' },
          { status: 403 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderWithQuery(<DecisionForm requestId={ID} version={3} requires2fa={false} />);
    await user.click(screen.getByRole('button', { name: 'Aprobar' }));
    await user.click(screen.getByRole('button', { name: 'Aprobar' }));
    expect(await screen.findByText('No puedes decidir lo que pediste')).toBeInTheDocument();
  });
});

describe('WithdrawButton', () => {
  it('retira tras confirmar', async () => {
    const user = userEvent.setup();
    renderWithQuery(<WithdrawButton requestId={ID} version={7} />);
    await user.click(screen.getByRole('button', { name: 'Retirar solicitud' }));
    await user.click(screen.getByRole('button', { name: 'Retirar' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(bodies).toEqual([{ version: 7 }]);
  });
});
