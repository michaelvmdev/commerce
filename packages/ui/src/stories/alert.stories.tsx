import { type Meta, type StoryObj } from '@storybook/react-vite';
import { Alert, AlertDescription, AlertTitle } from '../components/alert';

const meta = {
  title: 'Base/Alert',
  component: Alert,
  render: (args) => (
    <Alert {...args}>
      <AlertTitle>Plazo del Libro de Reclamaciones</AlertTitle>
      <AlertDescription>Quedan 2 días hábiles para responder la hoja 2026-000041.</AlertDescription>
    </Alert>
  ),
} satisfies Meta<typeof Alert>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Base: Story = {};
export const Destructivo: Story = { args: { variant: 'destructive' } };
export const Atencion: Story = { args: { variant: 'warning' } };
export const Correcto: Story = { args: { variant: 'success' } };
