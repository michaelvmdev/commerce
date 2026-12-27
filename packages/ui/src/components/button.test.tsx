import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Button } from './button';

describe('Button', () => {
  it('responde al clic y no lo hace deshabilitado', async () => {
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick}>Guardar</Button>);
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <Button onClick={onClick} disabled variant="destructive">
        Guardar
      </Button>,
    );
    expect(screen.getByRole('button')).toBeDisabled();
  });

  it('con asChild presta sus estilos al hijo', () => {
    render(
      <Button asChild>
        <a href="/productos">Productos</a>
      </Button>,
    );
    expect(screen.getByRole('link', { name: 'Productos' })).toHaveAttribute('data-slot', 'button');
  });
});
