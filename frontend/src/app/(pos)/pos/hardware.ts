'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api/client';
import type { CardIntent } from './pos-api';
import styles from './register.module.css';

/*
 * Hardware de la caja (D62): habla con el agente local (agent/pos-agent.js) que corre en la PC de la
 * caja, en 127.0.0.1. Con él se imprime directo en la ticketera (sin el cuadro de Windows), se abre el
 * cajón y se lee la balanza. Si no hay agente o está apagado, todo sigue funcionando: se imprime por
 * el navegador y el cajón se abre con la llave.
 */

export interface DeviceConfig {
  agent_port: number;
  paper_width: 58 | 80;
  print_copies: number;
  printer: { mode: 'browser' | 'network' | 'windows' | 'device'; host: string; port: number; share: string; path: string; cut: boolean };
  drawer: { enabled: boolean; open_on_cash: boolean; pin: 0 | 1 };
  scale: { enabled: boolean; port: string; baud: number; request: 'none' | 'W' | 'ENQ' | 'P'; unit: 'kg' | 'lb' | 'g' };
  /** Datáfonos integrados (D67). */
  card_terminals: CardTerminalConfig[];
  card: { allow_manual: boolean; merchant_copy: 'signature' | 'always' | 'never' };
}

export interface CardTerminalConfig {
  key: string;
  label: string;
  provider: 'simulator' | 'datafast' | 'medianet';
  environment: 'test' | 'production';
  connection: 'usb' | 'serial' | 'lan';
  port: string;
  host: string;
  tcp_port: number;
  merchant_code: string;
  terminal_code: string;
  enabled: boolean;
}

export interface PosDevice {
  id: string;
  name: string;
  agent_url: string;
  config: DeviceConfig;
  online: boolean;
  agent_status: Record<string, unknown> | null;
  agent_version: string | null;
}

interface Mine {
  device: PosDevice | null;
  ticket?: string;
  ticket_expires_at?: string;
}

/** Bloques que entiende el agente (agent/escpos.js). */
export type PrintBlock =
  | { t: 'text'; text: string; align?: 'left' | 'center' | 'right'; bold?: boolean }
  | { t: 'row'; left: string; right: string; bold?: boolean }
  | { t: 'rule' }
  | { t: 'feed'; n?: number }
  | { t: 'barcode'; value: string };

let cache: { mine: Mine; at: number } | null = null;
let loading: Promise<Mine> | null = null;

/** Agente de esta caja y su pase (se renueva cada 30 min o si vence en menos de 1 h). */
export async function loadDevice(force = false): Promise<Mine> {
  const fresh = cache && Date.now() - cache.at < 30 * 60_000 && (!cache.mine.ticket_expires_at || new Date(cache.mine.ticket_expires_at).getTime() - Date.now() > 3600_000);
  if (cache && fresh && !force) return cache.mine;
  if (!loading) {
    loading = api
      .get<Mine>('/api/pos/devices/mine')
      .then((mine) => {
        cache = { mine, at: Date.now() };
        return mine;
      })
      .catch(() => cache?.mine ?? { device: null })
      .finally(() => {
        loading = null;
      });
  }
  return loading;
}

async function agentFetch<T>(path: string, init: RequestInit = {}, timeout = 10_000): Promise<T> {
  const mine = await loadDevice();
  if (!mine.device || !mine.ticket) throw new Error('Esta caja no tiene agente de hardware.');
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(`${mine.device.agent_url}${path}`, {
      ...init,
      signal: controller.signal,
      headers: { 'content-type': 'application/json', 'x-agent-ticket': mine.ticket, ...(init.headers ?? {}) },
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 401) cache = null; // pase vencido: el próximo intento pide otro
    if (!res.ok) throw new Error((body as { message?: string }).message || `El agente respondió ${res.status}.`);
    return body as T;
  } catch (error) {
    if ((error as Error).name === 'AbortError' || error instanceof TypeError) {
      throw new Error('El agente de la caja no responde: revisa que esté encendido en esta PC.');
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

/** ¿Responde el agente en esta PC? (sin pase: /status es público y no hace nada). */
export async function agentAlive(device: PosDevice): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`${device.agent_url}/status`, { signal: controller.signal });
    window.clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

/** Estado del hardware para el chip de la barra superior; revisa cada minuto. */
export function useHardware() {
  const [device, setDevice] = useState<PosDevice | null>(null);
  const [alive, setAlive] = useState<boolean | null>(null);
  useEffect(() => {
    let stop = false;
    const check = async () => {
      const mine = await loadDevice();
      if (stop) return;
      setDevice(mine.device);
      setAlive(mine.device ? await agentAlive(mine.device) : null);
    };
    void check();
    const timer = window.setInterval(() => void check(), 60_000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, []);
  return { device, alive };
}

// ─── Del ticket en pantalla a bloques ESC/POS ────────────────────────────
const textOf = (el: Element | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const hasOwnText = (el: Element) => Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '');

/** Recorre el ticket (Printable.tsx) y lo traduce a bloques: filas, líneas, títulos y código de barras. */
export function blocksFrom(root: Element): PrintBlock[] {
  const out: PrintBlock[] = [];
  const walk = (el: Element, center: boolean, bold: boolean) => {
    for (const child of Array.from(el.children)) {
      const c = center || child.classList.contains(styles.ticketCenter);
      const b = bold || child.classList.contains(styles.ticketStrong);
      const tag = child.tagName.toLowerCase();
      if (tag === 'style' || tag === 'script') continue;
      if (tag === 'hr') out.push({ t: 'rule' });
      else if (tag === 'svg') {
        const value = child.getAttribute('data-barcode');
        if (value) out.push({ t: 'barcode', value });
      } else if (child.classList.contains(styles.ticketRow)) {
        const parts = Array.from(child.children);
        out.push({ t: 'row', left: textOf(parts[0]), right: parts.length > 1 ? textOf(parts[parts.length - 1]) : '', bold: b });
      } else if (child.children.length === 0 || hasOwnText(child)) {
        out.push({ t: 'text', text: textOf(child), align: c ? 'center' : 'left', bold: b });
      } else walk(child, c, b);
    }
  };
  walk(root, false, false);
  return out;
}

/** El documento que se imprimiría: la última zona de impresión abierta (el diálogo de encima). */
function printTarget() {
  const areas = document.querySelectorAll(`.${styles.printArea}`);
  const area = areas[areas.length - 1];
  const doc = area?.querySelector(`.${styles.ticket}`);
  if (!area || !doc) return null;
  return { doc, copies: Number(area.getAttribute('data-copies')) || 1 };
}

/**
 * Imprime el documento abierto: por el agente si la caja tiene ticketera configurada; si no hay
 * agente o falla, con el cuadro de impresión del navegador. Con `openDrawer` abre el cajón en la
 * misma orden (venta en efectivo) y lo registra.
 */
export async function smartPrint(opts: { openDrawer?: boolean; saleId?: string } = {}): Promise<{ via: 'agent' | 'browser'; error?: string }> {
  const target = printTarget();
  const mine = await loadDevice();
  const device = mine.device;
  if (!target || !device || device.config.printer.mode === 'browser') {
    window.print();
    if (opts.openDrawer && device?.config.drawer.enabled) await openDrawer({ kind: 'sale', saleId: opts.saleId }).catch(() => undefined);
    return { via: 'browser' };
  }
  const drawer = Boolean(opts.openDrawer && device.config.drawer.enabled);
  try {
    await agentFetch('/print', { method: 'POST', body: JSON.stringify({ blocks: blocksFrom(target.doc), copies: target.copies, open_drawer: drawer }) });
    if (drawer) void logDrawer({ kind: 'sale', saleId: opts.saleId, opened: true });
    return { via: 'agent' };
  } catch (error) {
    if (drawer) void logDrawer({ kind: 'sale', saleId: opts.saleId, opened: false });
    window.print();
    return { via: 'browser', error: (error as Error).message };
  }
}

function logDrawer(event: { kind: 'sale' | 'manual'; saleId?: string; reason?: string; opened: boolean }) {
  return api.post('/api/pos/devices/drawer-events', { kind: event.kind, sale_id: event.saleId, reason: event.reason, opened: event.opened }).catch(() => undefined);
}

/** Abre el cajón por el agente y lo registra (la manual, con motivo). Lanza el error si no abrió. */
export async function openDrawer(event: { kind: 'sale' | 'manual'; saleId?: string; reason?: string }) {
  try {
    await agentFetch('/drawer', { method: 'POST', body: '{}' });
  } catch (error) {
    await logDrawer({ ...event, opened: false });
    throw error;
  }
  await logDrawer({ ...event, opened: true });
}

// ─── Datáfono integrado (D67) ────────────────────────────────────────────
/** Datáfonos activos de esta caja y sus reglas (null si la caja no tiene datáfono integrado). */
export async function cardSetup(): Promise<{ terminals: CardTerminalConfig[]; card: DeviceConfig['card'] } | null> {
  const { device } = await loadDevice();
  const terminals = (device?.config.card_terminals ?? []).filter((t) => t.enabled);
  return device && terminals.length ? { terminals, card: device.config.card } : null;
}

/**
 * Manda al agente el cobro (o la anulación) ya creado en el servidor: el agente pide el monto al
 * servidor, espera la tarjeta y devuelve la respuesta que el servidor registró.
 */
export function agentCard(action: 'sale' | 'void' | 'recover', intentId: string) {
  return agentFetch<CardIntent>(`/card/${action}`, { method: 'POST', body: JSON.stringify({ intent_id: intentId }) }, action === 'recover' ? 30_000 : 120_000);
}

export function agentCardCancel(intentId: string) {
  return agentFetch<{ cancelled: boolean }>('/card/cancel', { method: 'POST', body: JSON.stringify({ intent_id: intentId }) }, 5000);
}

/** Imprime el voucher del datáfono (copia del cliente y, si aplica, la del comercio). */
export async function printVoucher(lines: string[], copies: number) {
  if (!lines.length || copies < 1) return;
  const blocks: PrintBlock[] = [];
  for (let c = 0; c < copies; c++) {
    blocks.push({ t: 'text', text: c === 0 ? 'COPIA CLIENTE' : 'COPIA COMERCIO', align: 'center', bold: true });
    for (const line of lines) blocks.push({ t: 'text', text: line, align: 'center' });
    if (c < copies - 1) blocks.push({ t: 'feed', n: 3 }, { t: 'rule' });
  }
  await agentFetch('/print', { method: 'POST', body: JSON.stringify({ blocks, copies: 1 }) });
}

/** ¿El cajón de esta caja se abre solo al cobrar en efectivo? */
export async function drawerOnCash() {
  const { device } = await loadDevice();
  return Boolean(device?.config.drawer.enabled && device.config.drawer.open_on_cash && device.config.printer.mode !== 'browser');
}

/** Peso de la balanza en la unidad del producto (kg, lb o g; otra unidad = kilos). */
export async function readWeight(measure: string): Promise<{ quantity: number; stable: boolean }> {
  const r = await agentFetch<{ weight: number; stable: boolean }>('/scale', {}, 5000);
  const unit = measure.toLowerCase();
  const value = unit === 'lb' || unit === 'lbs' ? r.weight / 0.45359237 : unit === 'g' ? r.weight * 1000 : r.weight;
  return { quantity: Math.round(value * 1000) / 1000, stable: r.stable };
}
