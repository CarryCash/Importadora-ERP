'use client';

import { useState } from 'react';
import { Plus, Save } from 'lucide-react';
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  Field,
  Input,
  KpiCard,
  PageHeader,
  Select,
  Tabs,
  Textarea,
  useFeedback,
  type Column,
} from '../../components/ui';
import { useTheme } from '../../components/ThemeProvider';
import { formatDate, formatMoney } from '../../lib/format';
import styles from './Showcase.module.css';

interface DemoSale {
  id: string;
  customer: string;
  total: number;
  status: 'paid' | 'pending' | 'cancelled';
  date: string;
}

const sales: DemoSale[] = [
  {
    id: 'V-0003',
    customer: 'Distribuidora Andina',
    total: 1520.4,
    status: 'paid',
    date: '2026-11-20',
  },
  {
    id: 'V-0001',
    customer: 'Consumidor final',
    total: 48.9,
    status: 'pending',
    date: '2026-11-18',
  },
  {
    id: 'V-0002',
    customer: 'Ferretería El Sol',
    total: 312,
    status: 'cancelled',
    date: '2026-11-19',
  },
];

const statusTone = { paid: 'success', pending: 'warning', cancelled: 'danger' } as const;
const statusLabel = { paid: 'Pagada', pending: 'Pendiente', cancelled: 'Anulada' };

const columns: Column<DemoSale>[] = [
  { key: 'id', header: 'Venta', sortValue: (row) => row.id },
  { key: 'customer', header: 'Cliente', sortValue: (row) => row.customer },
  {
    key: 'date',
    header: 'Fecha',
    render: (row) => formatDate(row.date),
    sortValue: (row) => row.date,
  },
  {
    key: 'status',
    header: 'Estado',
    render: (row) => <Badge tone={statusTone[row.status]}>{statusLabel[row.status]}</Badge>,
  },
  {
    key: 'total',
    header: 'Total',
    align: 'right',
    render: (row) => formatMoney(row.total),
    sortValue: (row) => row.total,
  },
];

export default function Showcase() {
  const { theme, toggleTheme } = useTheme();
  const { confirm, prompt, toast } = useFeedback();
  const [tab, setTab] = useState('general');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [loading, setLoading] = useState(false);

  return (
    <main className={styles.page}>
      <div className={styles.inner}>
        <PageHeader
          eyebrow="Sistema de diseño"
          title="Componentes base"
          description="Catálogo interno para verificar cada componente en modo claro y oscuro. Solo disponible en desarrollo."
          actions={
            <Button variant="secondary" onClick={toggleTheme}>
              Tema: {theme === 'dark' ? 'oscuro' : 'claro'}
            </Button>
          }
        />

        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Botones</h2>
          <div className={styles.row}>
            <Button icon={<Plus size={16} aria-hidden="true" />}>Nuevo</Button>
            <Button variant="secondary">Secundario</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="danger">Eliminar</Button>
            <Button size="sm">Pequeño</Button>
            <Button size="lg">Grande (POS)</Button>
            <Button
              loading={loading}
              icon={<Save size={16} aria-hidden="true" />}
              onClick={() => {
                setLoading(true);
                window.setTimeout(() => setLoading(false), 1500);
              }}
            >
              Guardar
            </Button>
            <Button disabled>Deshabilitado</Button>
          </div>
        </section>

        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Estados</h2>
          <div className={styles.row}>
            <Badge>Borrador</Badge>
            <Badge tone="success">Pagada</Badge>
            <Badge tone="warning">Pendiente</Badge>
            <Badge tone="danger">Anulada</Badge>
            <Badge tone="info">En tránsito</Badge>
          </div>
        </section>

        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Indicadores</h2>
          <div className={styles.grid}>
            <KpiCard label="Ventas de hoy" value={formatMoney(1881.3)} hint="12 documentos" />
            <KpiCard label="Por cobrar" value={formatMoney(24500, { decimals: false })} />
            <KpiCard label="Importaciones en tránsito" value="4" hint="2 llegan esta semana" />
          </div>
        </section>

        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Formulario</h2>
          <div className={styles.grid}>
            <Field label="Razón social" required hint="Como figura en el RUC.">
              <Input placeholder="Distribuidora Andina S.A." />
            </Field>
            <Field label="Identificación" error="La cédula o RUC no es válido.">
              <Input defaultValue="0999999999" />
            </Field>
            <Field label="Tipo de cliente">
              <Select defaultValue="juridica">
                <option value="natural">Persona natural</option>
                <option value="juridica">Persona jurídica</option>
              </Select>
            </Field>
            <Field label="Notas">
              <Textarea />
            </Field>
          </div>
        </section>

        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Pestañas y tabla</h2>
          <Tabs
            label="Secciones de la venta"
            value={tab}
            onChange={setTab}
            items={[
              { id: 'general', label: 'Ventas' },
              { id: 'empty', label: 'Vacío' },
              { id: 'loading', label: 'Cargando' },
            ]}
          >
            {tab === 'general' && (
              <DataTable
                caption="Ventas recientes"
                columns={columns}
                rows={sales}
                getRowKey={(row) => row.id}
                onRowClick={(row) => toast(`Abrir ${row.id}`)}
              />
            )}
            {tab === 'empty' && (
              <DataTable
                caption="Ventas"
                columns={columns}
                rows={[]}
                getRowKey={(row) => row.id}
                emptyTitle="Aún no hay ventas"
                emptyDescription="Las ventas registradas en el POS aparecerán aquí."
              />
            )}
            {tab === 'loading' && (
              <DataTable
                caption="Ventas"
                columns={columns}
                rows={[]}
                getRowKey={(row) => row.id}
                loading
              />
            )}
          </Tabs>
        </section>

        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Diálogos y avisos</h2>
          <div className={styles.row}>
            <Button variant="secondary" onClick={() => setDialogOpen(true)}>
              Abrir diálogo
            </Button>
            <Button
              variant="secondary"
              onClick={async () => {
                const ok = await confirm({
                  title: 'Anular venta V-0003',
                  message: 'La venta quedará anulada y se devolverá el stock.',
                  confirmLabel: 'Anular',
                  danger: true,
                });
                toast(ok ? 'Venta anulada' : 'Operación cancelada', ok ? 'success' : 'info');
              }}
            >
              Confirmar (reemplaza confirm)
            </Button>
            <Button
              variant="secondary"
              onClick={async () => {
                const reason = await prompt({ title: 'Motivo del ajuste', minLength: 5 });
                toast(reason ? `Motivo: ${reason}` : 'Sin motivo', reason ? 'success' : 'info');
              }}
            >
              Pedir motivo (reemplaza prompt)
            </Button>
            <Button variant="secondary" onClick={() => toast('No se pudo guardar.', 'error')}>
              Aviso de error
            </Button>
          </div>
          <Dialog
            open={dialogOpen}
            onClose={() => setDialogOpen(false)}
            title="Nuevo cliente"
            description="Los campos marcados con * son obligatorios."
            footer={
              <>
                <Button variant="secondary" onClick={() => setDialogOpen(false)}>
                  Cancelar
                </Button>
                <Button onClick={() => setDialogOpen(false)}>Guardar</Button>
              </>
            }
          >
            <Field label="Razón social" required>
              <Input autoFocus />
            </Field>
          </Dialog>
        </section>
      </div>
    </main>
  );
}
