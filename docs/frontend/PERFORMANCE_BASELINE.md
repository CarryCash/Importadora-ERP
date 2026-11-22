# Línea base de rendimiento y calidad — Frontend

> Medido el 2026-11-21 sobre el commit `7db1424`, sin cambios de código.
> Entorno: Windows 11, Node 22.18.0, pnpm 10.15.1, `pnpm install --frozen-lockfile --filter frontend`.
> Next.js resuelto por el lockfile: **16.4.3** (Turbopack). React 19.2.4.

Este documento es el punto de comparación de la Fase 5: toda optimización debe medirse con **el mismo método** que se describe aquí.

---

## 1. Cómo se midió (y por qué así)

**Next.js 16 ya no muestra `Size` ni `First Load JS` en `next build`**: la guía oficial de migración (`node_modules/next/dist/docs/01-app/02-guides/upgrading/version-16.md`, apartado *Performance Improvements*) explica que esas cifras eran imprecisas con Server Components y recomienda medir lo que el navegador descarga de verdad.

Método usado (reproducible, sin dependencias nuevas):

1. `pnpm build` y `next start -p 3100` (producción).
2. Para cada ruta, descargar el HTML servido y extraer los chunks `/_next/static/chunks/*.js` que referencia (incluye los del *payload* RSC, que son los que el navegador carga al hidratar).
3. Sumar tamaño en disco (raw) y comprimido con gzip (aproximación de lo transferido).
4. Excluir `0cz1d0mv5g_q7.js` (109 KB): son *polyfills* con `noModule`, que los navegadores modernos **no** descargan.

Limitaciones:
- Es el JS **inicial** de cada ruta, no el que se carga después con `import()`.
- No incluye métricas de experiencia (LCP, INP, CLS): el navegador integrado rechazó abrir `localhost` y el backend no estaba en ejecución. Quedan pendientes para una medición con Lighthouse/DevTools con backend activo.
- El script de medición está en la §6 para repetirlo.

---

## 2. JavaScript inicial por ruta (navegador moderno)

| Ruta | Chunks | Raw (KB) | gzip (KB) | Qué lo encarece |
|---|---|---|---|---|
| `/login` | 9 | 637 | 195 | **framer-motion sin usarlo** (ver §3) |
| `/accept-invitation` | 9 | 633 | 193 | idem |
| `/profile`, `/settings`, `/suppliers`, `/imports`, `/logistics/control`… | 9 | 634–669 | 194–202 | base compartida |
| `/sales` | 10 | 681 | 204 | |
| `/customers` | 10 | 707 | 209 | |
| `/inventory` | 10 | 768 | 217 | asistente de conteo (129 KB) cargado de entrada |
| **`/dashboard`** | 10 | **1 028** | **303** | **recharts (391 KB raw / 108 KB gz)** |
| **`/products`** | 10 | **1 081** | **343** | **xlsx (424 KB raw / 142 KB gz) por import estático** |
| `/products/advanced` | 9 | 638 | 195 | mismo xlsx pero con `import()` → no entra en la carga inicial ✔ |

Lectura: la base común es ~195 KB gzip. `/products` y `/dashboard` pesan **+75 % y +55 %** sobre esa base por una sola librería cada una. La comparación entre `/products` (import estático) y `/products/advanced` (import dinámico) es la demostración, con datos de este mismo repositorio, de qué hace el *lazy loading*.

CSS: un único archivo global de **149 KB raw / 23 KB gzip**, cargado en todas las rutas (incluido el login).

---

## 3. Composición de la base compartida (todas las rutas)

| Chunk | Raw / gzip | Contenido |
|---|---|---|
| `1fvpy3i5l2dfq.js` | 224 / 70 KB | React DOM + runtime de Next |
| `3j2g2aitzgot4.js` | 159 / 44 KB | runtime de Next (router/RSC) |
| `0r9-h3klhgv_-.js` | **154 / 49 KB** | **framer-motion** |
| resto (6 chunks) | ~100 / 30 KB | lucide, providers, turbopack runtime |

**Hallazgo**: `/login` no importa framer-motion, pero lo descarga. El bundler (Turbopack) agrupa en un chunk común los módulos que usan muchas rutas; como `SidebarNav` (presente en 38 páginas) importa framer-motion, la librería acaba en la base de *todas*. Eso supone ~25 % del JS inicial del login para animar 2 `motion.div` del menú. Es la optimización de mayor alcance: afecta a las 44 rutas.

Chunks totales generados: 59 archivos, 3,2 MB en `.next/static/chunks`.

---

## 4. Calidad estática

| Comprobación | Resultado |
|---|---|
| `next build` | ✔ compila (Turbopack, ~19 s) |
| `tsc --noEmit` | ✔ 0 errores |
| `eslint src` | ✖ **341 errores, 119 avisos** |

Desglose de ESLint (configuración propia del proyecto, `eslint-config-next`):

| Regla | Nº | Qué significa aquí |
|---|---|---|
| `no-explicit-any` | 265 | Tipos desactivados; el compilador no protege los datos del backend |
| `no-unused-vars` | 88 | Código muerto (imports, variables) |
| `react-hooks/set-state-in-effect` | 47 | `setState` síncrono dentro de `useEffect`: provoca un render extra; suele indicar estado derivado que debería calcularse en el render |
| `react-hooks/exhaustive-deps` | 16 | Efectos con dependencias incompletas → datos desactualizados |
| `no-non-null-asserted-optional-chain` | 14 | `a?.b!`: puede lanzar en ejecución |
| `@next/next/no-img-element` | 14 | `<img>` sin optimización |
| `react-hooks/immutability` | 8 | Funciones usadas en `useEffect` antes de declararse (dashboard, imports, ProductEditor) y reasignación en `sales/page.tsx:235` |
| `react-hooks/purity` | 3 | `Date.now()` durante el render (`logistics/quality:17`, `products:52`, `tms:30`) → render no determinista |
| `react-hooks/static-components` | 1 | **Componente definido dentro del render** en `WeeklyFlowChartWidget.tsx:91`: se recrea y pierde su estado en cada render |

Archivos con más problemas: `Supplier360.tsx` (46), `customers/page.tsx` (26), `ProductEditor.tsx` (26), `sales/page.tsx` (25), `finance/page.tsx` (23).

---

## 5. Seguridad de dependencias (`pnpm audit --prod`)

| Paquete | Severidad | Problema | Solución |
|---|---|---|---|
| `next@16.4.3` | moderada (×5+) | Fugas de caché/información y otros avisos, versiones ≤ 16.4.4 | **16.4.5** (parche dentro del rango `^16.2.4` actual) |
| `xlsx@0.18.5` | alta (×2) | Prototype pollution y ReDoS al **leer** archivos | No hay versión corregida en npm. **Aplica**: `/products` lee Excel subidos por el usuario (corregido; antes se indicó por error que solo se escribían) |
| `multer` (backend) | alta | DoS | Fuera de alcance (backend) |

**Actualización aplicada (2026-11-21, aprobada):** `next` pasó de 16.4.3 a **16.4.6** (`package.json`: `^16.2.4` → `^16.4.6`; el lockfile solo cambia `next` y sus binarios `@next/*`). Tras la actualización:

- `pnpm audit --prod`: desaparecen todos los avisos de `next`; quedan `xlsx` (×2) y `multer` (backend).
- `next build` ✔ sin aviso de seguridad · `tsc` ✔ · ESLint sin cambios (341/119).
- JS inicial idéntico (±1 KB): `/login` 195, `/dashboard` 303, `/products` 342, `/inventory` 216, `/customers` 209 KB gzip. La línea base de la §2 sigue siendo válida.

---

## 6. Reproducir la medición

```bash
cd frontend
pnpm build
pnpm exec next start -p 3100   # en otra terminal
# por cada ruta:
curl -s http://localhost:3100/products \
  | grep -oE '/_next/static/chunks/[A-Za-z0-9_.~-]+\.js' | sort -u \
  | while read f; do p=".next/static/chunks/$(basename $f)"; echo "$(stat -c%s $p) $(gzip -c $p | wc -c) $f"; done
# restar el chunk marcado con noModule en el HTML (polyfills)
```

Los nombres de chunk cambian en cada build; identificar el contenido buscando cadenas (`book_append_sheet` → xlsx, `CartesianGrid` → recharts, `motionComponentSymbol` → framer-motion).

## 7. Pendiente

- Web Vitals (LCP, INP, CLS) con backend en marcha y Lighthouse.
- Análisis interactivo con `pnpm next analyze` (incluido en Next ≥ 16.1, sin dependencias extra).

---

## 8. Tras las correcciones rápidas (2026-11-21)

Mismo método que la §1, con Next 16.4.6.

| Ruta | Antes (KB gzip) | Después (KB gzip) | Cambio | Motivo |
|---|---|---|---|---|
| `/login` | 195 | **156** | −20 % | framer-motion fuera del menú: ya no entra en la base común |
| `/profile` | ~194 | **154** | −21 % | idem |
| `/products` | 343 | **162** | −53 % | xlsx con `import()` + base más ligera |
| `/dashboard` | 303 | **164** | −46 % | base más ligera + recharts con `next/dynamic` (264 KB antes de este último cambio) |
| `/inventory` | 217 | **177** | −18 % | base más ligera |
| `/customers` | 209 | **170** | −19 % | idem |
| `/sales` | 204 | **164** | −20 % | idem |

- Fuentes: Inter y Outfit se sirven desde `/_next/static/media` con `<link rel="preload">`; desaparece el `@import` a Google Fonts que bloqueaba el render.
- ESLint: 341 → **333 errores**. Se eliminaron los 12 errores de corrección de render (`static-components`, `purity`, `immutability`) y un `any`. Al moverse los efectos, ESLint pasó a detectar 5 casos más de `set-state-in-effect` que el error anterior ocultaba (mismo patrón de carga de datos que los 47 existentes; se resuelven con el hook de datos de la Fase 2).
- recharts se carga con `next/dynamic` (`ssr: false`) y un marcador de 380 px que reserva el espacio del gráfico para evitar saltos de diseño (CLS).
- Sigue pendiente: Web Vitals con backend.
