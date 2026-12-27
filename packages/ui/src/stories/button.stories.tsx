import { type Meta, type StoryObj } from '@storybook/react-vite';
import { Button } from '../components/button';

const meta = {
  title: 'Base/Button',
  component: Button,
  args: { children: 'Guardar' },
  argTypes: {
    variant: {
      control: 'select',
      options: ['default', 'secondary', 'outline', 'ghost', 'destructive', 'link'],
    },
    size: { control: 'select', options: ['default', 'sm', 'lg', 'icon'] },
  },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Primario: Story = {};
export const Destructivo: Story = { args: { variant: 'destructive', children: 'Anular comprobante' } };
export const Secundario: Story = { args: { variant: 'outline', children: 'Cancelar' } };
export const Deshabilitado: Story = { args: { disabled: true } };
