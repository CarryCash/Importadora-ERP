'use client';

import { useEffect, useRef, useState } from 'react';
import { getSessionToken } from '@/lib/api/session';

/*
 * Pantalla del cliente (Fase B, D58): solo lectura (pasiva), sin controles táctiles.
 *
 * La caja y la pantalla del cliente son dos ventanas del mismo navegador en la misma computadora
 * (la segunda en el monitor que mira el cliente). Se hablan por BroadcastChannel: no pasa nada por
 * el servidor, funciona aunque se caiga la red y la pantalla del cliente no guarda ni pide datos.
 * Solo recibe lo que la caja decide mostrar: nunca costos, márgenes, notas internas ni autorizaciones.
 */

export interface DisplayLine {
  key: string;
  name: string;
  /** «2», «2,5 m», «1 Caja x 6». */
  quantity: string;
  unit_price: number;
  total: number;
  /** «−10 %», «Promo Navidad». */
  tag?: string;
  /** Miniatura en data URL enviada desde la caja autenticada. */
  photo?: string | null;
}

export interface DisplayCombo {
  id: string;
  name: string;
  price: number;
  items: string[];
}

export interface DisplayHeader {
  company: string;
  branch: string;
  terminal: string;
  message: string;
  logo?: string;
  brandColor?: string;
  actionColor?: string;
  combos?: DisplayCombo[];
}

export type DisplayState =
  | { mode: 'idle' }
  | {
      mode: 'cart';
      lines: DisplayLine[];
      last: string | null;
      units: number;
      subtotal: number;
      discount: number;
      tax: number;
      total: number;
      savings: number;
      customer: string | null;
      seller?: string | null;
      coupon?: string | null;
      combos?: string[];
    }
  | {
      mode: 'payment';
      lines?: DisplayLine[];
      units?: number;
      customer?: string | null;
      total: number;
      paid: number;
      remaining: number;
      change: number;
    }
  | { mode: 'done'; sale_number: string; total: number; change: number; customer?: string | null };

export type DisplayMessage = { type: 'state'; header: DisplayHeader; state: DisplayState } | { type: 'hello' };

export const displayChannel = (terminalId: string) => `pos-display-${terminalId}`;
export const displayUrl = (terminalId: string) => `/pos/display?t=${encodeURIComponent(terminalId)}`;

/** Abre (o trae al frente) la ventana de la pantalla del cliente de esta caja. */
export function openCustomerDisplay(terminalId: string) {
  return window.open(displayUrl(terminalId), `pos-display-${terminalId}`, 'popup=yes,width=1100,height=720');
}

const photoDataCache = new Map<string, string | null>();
const photoPending = new Map<string, Promise<string | null>>();

function fetchPhotoDataUrl(photoId: string): Promise<string | null> {
  if (photoDataCache.has(photoId)) return Promise.resolve(photoDataCache.get(photoId) ?? null);
  let p = photoPending.get(photoId);
  if (!p) {
    p = fetch(`/api/product-hub/photos/${photoId}`, { headers: { Authorization: `Bearer ${getSessionToken() ?? ''}` } })
      .then(async (res) => {
        if (!res.ok) return null;
        const blob = await res.blob();
        return await new Promise<string | null>((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(blob);
        });
      })
      .catch(() => null)
      .then((url) => {
        photoDataCache.set(photoId, url);
        photoPending.delete(photoId);
        return url;
      });
    photoPending.set(photoId, p);
  }
  return p;
}

/** Pre-carga miniaturas en la caja para enviarlas listas a la pantalla del cliente sin exponer sesión. */
export function useDisplayPhotoCache(photoIds: Array<string | null | undefined>) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const key = [...new Set(photoIds.filter((x): x is string => Boolean(x)))].sort().join(',');

  useEffect(() => {
    if (!key) return;
    let alive = true;
    const ids = key.split(',');
    for (const id of ids) {
      void fetchPhotoDataUrl(id).then((url) => {
        if (!alive || !url) return;
        setUrls((cur) => (cur[id] === url ? cur : { ...cur, [id]: url }));
      });
    }
    return () => {
      alive = false;
    };
  }, [key]);

  return urls;
}

/**
 * Publica el estado de la caja en la pantalla del cliente cada vez que cambia, y lo repite cuando
 * una pantalla recién abierta lo pide («hello»).
 */
export function useDisplayPublisher(terminalId: string, header: DisplayHeader, state: DisplayState) {
  const channel = useRef<BroadcastChannel | null>(null);
  const latest = useRef<DisplayMessage>({ type: 'state', header, state });

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(displayChannel(terminalId));
    channel.current = ch;
    ch.onmessage = (event: MessageEvent<DisplayMessage>) => {
      if (event.data?.type === 'hello') ch.postMessage(latest.current);
    };
    return () => {
      // La caja se cierra o cambia de turno: la pantalla vuelve a la bienvenida.
      ch.postMessage({ type: 'state', header: latest.current.type === 'state' ? latest.current.header : header, state: { mode: 'idle' } } satisfies DisplayMessage);
      ch.close();
      channel.current = null;
    };
    // El canal depende solo de la caja; el estado se envía en el efecto de abajo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminalId]);

  const serialized = JSON.stringify({ header, state });
  useEffect(() => {
    const message = { type: 'state', ...JSON.parse(serialized) } as DisplayMessage;
    latest.current = message;
    channel.current?.postMessage(message);
  }, [serialized]);
}
