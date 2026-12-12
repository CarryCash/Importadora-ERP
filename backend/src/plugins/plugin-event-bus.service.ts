import { Injectable, Logger } from '@nestjs/common';

export interface SriAuthorizedEventPayload {
  companyId: string;
  documentId: string;
  docType: '01' | '04';
  documentNumber: string;
  accessKey: string;
}

export type PluginDomainEvents = {
  'sri.document.authorized': SriAuthorizedEventPayload;
};

type EventHandler<K extends keyof PluginDomainEvents> = (
  payload: PluginDomainEvents[K],
) => Promise<void> | void;

/**
 * Bus de eventos interno y desacoplado para que los plugins reaccionen a eventos del núcleo
 * sin acoplar el código central ni interrumpirlo si un plugin falla o está desactivado.
 */
@Injectable()
export class PluginEventBusService {
  private readonly logger = new Logger(PluginEventBusService.name);
  private readonly listeners = new Map<string, Array<EventHandler<any>>>();

  on<K extends keyof PluginDomainEvents>(
    event: K,
    handler: EventHandler<K>,
  ): void {
    const list = this.listeners.get(event) ?? [];
    list.push(handler as EventHandler<any>);
    this.listeners.set(event, list);
  }

  async emit<K extends keyof PluginDomainEvents>(
    event: K,
    payload: PluginDomainEvents[K],
  ): Promise<void> {
    const list = this.listeners.get(event) ?? [];
    for (const handler of list) {
      try {
        await handler(payload);
      } catch (error) {
        this.logger.warn(
          `Listener de evento "${event}" falló de forma aislada: ${(error as Error).message}`,
        );
      }
    }
  }
}
