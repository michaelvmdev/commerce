import { type Meta, type StoryObj } from '@storybook/react-vite';
import { Badge } from '../components/badge';

const meta = {
  title: 'Base/Badge',
  component: Badge,
  args: { children: 'Pendiente' },
} satisfies Meta<typeof Badge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Base: Story = {};
export const Secundario: Story = { args: { variant: 'secondary', children: 'Borrador' } };
export const Alerta: Story = { args: { variant: 'destructive', children: 'Vencido' } };
export const Atencion: Story = { args: { variant: 'warning', children: 'Por vencer' } };
export const Correcto: Story = { args: { variant: 'success', children: 'Aprobada' } };
