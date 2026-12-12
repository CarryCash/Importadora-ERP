'use client';

import { useEffect, useRef } from 'react';
import { Button, Dialog, Skeleton, useFeedback } from '@/components/ui';
import { useApiQuery } from '@/lib/api/query';
import type { SessionReport, Ticket } from '../pos-api';
import { drawerOnCash, openDrawer, smartPrint } from '../hardware';
import { PrintArea, PrintButton, ReportView, TicketView } from './Printable';
import styles from '../register.module.css';

/** Ticket de la venta recién cobrada (o reimpresión desde el historial), listo para imprimir. */
export function TicketDialog({ saleId, reprint = false, onClose }: { saleId: string; reprint?: boolean; onClose: () => void }) {
  const ticket = useApiQuery<Ticket>(`/api/pos/sales/${saleId}`);
  // Impresión automática al cobrar (D56), si la caja la tiene activada: una sola vez, no en reimpresiones.
  // D62: con agente, imprime directo en la ticketera y abre el cajón si se cobró en efectivo.
  const { toast } = useFeedback();
  const printed = useRef(false);
  useEffect(() => {
    const data = ticket.data;
    if (reprint || printed.current || !data) return;
    const timer = window.setTimeout(() => {
      printed.current = true;
      void (async () => {
        const cash = data.payments.some((p) => p.method === 'cash') || data.change_given > 0;
        const drawer = cash && (await drawerOnCash());
        if (data.auto_print) {
          const result = await smartPrint({ openDrawer: drawer, saleId });
          if (result.error) toast(`${result.error} Se imprimió por el navegador.`, 'error');
        } else if (drawer) {
          await openDrawer({ kind: 'sale', saleId }).catch((error: Error) => toast(`No se abrió el cajón: ${error.message}`, 'error'));
        }
      })();
    }, 300);
    return () => window.clearTimeout(timer);
  }, [reprint, ticket.data, saleId, toast]);
  return (
    <Dialog
      open
      onClose={onClose}
      title={reprint ? 'Reimpresión de ticket' : 'Venta registrada'}
      footer={
        <>
          {ticket.data && <PrintButton />}
          <Button onClick={onClose} data-autofocus>
            {reprint ? 'Cerrar' : 'Nueva venta'}
          </Button>
        </>
      }
    >
      {ticket.loading && <Skeleton height={240} />}
      {ticket.error && <p className={styles.error}>{ticket.error.message}</p>}
      {ticket.data && (
        <>
          <TicketView ticket={ticket.data} />
          <PrintArea paperWidth={ticket.data.paper_width} copies={reprint ? 1 : ticket.data.print_copies}>
            <TicketView ticket={ticket.data} />
          </PrintArea>
        </>
      )}
    </Dialog>
  );
}

/** Reporte X: estado de la caja en este momento, sin cerrarla. */
export function ReportDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const report = useApiQuery<SessionReport>(`/api/pos/sessions/${sessionId}/report`, { staleTime: 0 });
  return (
    <Dialog open onClose={onClose} title="Reporte X" description="Parcial: no cierra la caja." footer={<>{report.data && <PrintButton />}<Button onClick={onClose}>Cerrar</Button></>}>
      {report.loading && <Skeleton height={240} />}
      {report.error && <p className={styles.error}>{report.error.message}</p>}
      {report.data && (
        <>
          <ReportView report={report.data} />
          <PrintArea>
            <ReportView report={report.data} />
          </PrintArea>
        </>
      )}
    </Dialog>
  );
}
