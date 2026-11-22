# Importadora ERP — Auditoría del Frontend (Fase 0)

> Fecha: 2026-11-21 · Alcance: `frontend/` (solo lectura, sin cambios de código).
> Todas las cifras salen de inspección estática del código del commit `7db1424`.
> Lo marcado como **[pendiente de medir]** requiere instalar dependencias y compilar (ver §9).

---

## 1. Stack tecnológico

| Capa | Tecnología | Evidencia |
|---|---|---|
| Monorepo | pnpm workspaces (`backend`, `frontend`) | `pnpm-workspace.yaml` |
| Framework | **Next.js ^16.2.4** → **16.4.6** (actualizado desde 16.4.3 por seguridad, ver PERFORMANCE_BASELINE §5) (App Router, Turbopack) | `frontend/package.json`, `pnpm-lock.yaml` |
| UI | **React 19.2.4**, TypeScript 5 (`strict: true`) | `package.json`, `tsconfig.json` |
| Estilos | Un CSS global de 1 828 líneas + `styled-jsx` en 33 archivos + 195 `style={{}}` inline | `src/app/globals.css` |
| Iconos | lucide-react | — |
| Gráficos | recharts (solo en `WeeklyFlowChartWidget`) | — |
| Excel | xlsx 0.18.5 (exportación) | `products/page.tsx`, `products/advanced/page.tsx` |
| Animación | framer-motion (sidebar + 3 páginas de importaciones) | `SidebarNav.tsx` |
| Backend | NestJS, controladores bajo `api/*` | `backend/src/**/*.controller.ts` |
| Comunicación | `fetch` nativo → rewrite de Next `/api/*` → `BACKEND_URL` | `next.config.ts` |

**Observaciones de stack**

- `frontend/AGENTS.md` advierte que esta versión de Next.js tiene cambios incompatibles y pide leer `node_modules/next/dist/docs/`. Ya instaladas las dependencias, lo relevante de la guía de Next 16: `middleware` pasa a llamarse `proxy`; Turbopack es el bundler por defecto; `next build` ya no informa tamaños por ruta; `next lint` desaparece (se usa `eslint` directamente, como ya hace `package.json`).
- No hay librería de estado, de formularios, de fetching ni de UI: todo está hecho a mano. Eso es bueno para el tamaño del bundle, pero explica la duplicación (§6).
- Hay una **copia completa del repo** en `Importadora-ERP-main/Importadora-ERP-main/`, excluida vía `.git/info/exclude`, con `src` idéntico y un archivo `.env` propio. Es un riesgo de confusión (editar la copia equivocada) y de secretos sueltos.

---

## 2. Arquitectura actual

### 2.1 Organización

```
frontend/src/
├── app/                 ← 44 rutas (page.tsx). Cada módulo vive aquí, con lógica, UI y estilos juntos
│   ├── layout.tsx       ← RootLayout: AuthProvider > ThemeProvider > children
│   ├── globals.css      ← todo el sistema visual
│   └── <modulo>/...     ← algunos con componentes locales (inventory/components, suppliers/*.tsx, logistics/*.tsx)
├── components/          ← AuthProvider, ThemeProvider, SidebarNav, Navbar (alias), GlobalSearch, LogisticsModuleNav, dashboard/*
└── lib/                 ← ecuador-data, ecuador-id-validator, idempotency
```

No existe una capa de **servicios/API**, ni de **hooks**, ni de **componentes UI base**. El patrón dominante es *"página monolítica"*: un único archivo `'use client'` que contiene tipos, llamadas HTTP, estado, validaciones, modales, tablas y a veces su propio CSS.

### 2.2 Cómo se compone una pantalla (y el problema del Navbar)

Cada página hace algo así:

```tsx
<div className="dashboard-layout">
  <Navbar />          // ← renderizado DENTRO de la página
  <main className="dashboard-content">…</main>
</div>
```

`<Navbar>` aparece en **38 archivos**. En el App Router, lo que está en un `layout.tsx` **se conserva** al navegar entre rutas hermanas; lo que está en `page.tsx` **se desmonta y se vuelve a montar**. Como el sidebar vive en la página:

- se desmonta y remonta en cada navegación (pierde estado interno, repite efectos, re-ejecuta animaciones de framer-motion);
- cada página debe acordarse de incluirlo (si una lo olvida, queda sin navegación);
- la estructura del shell se repite 38 veces.

### 2.3 Estado

| Nivel | Mecanismo | Dónde |
|---|---|---|
| Global | `AuthContext` (user, token, login/logout) | `components/AuthProvider.tsx` |
| Global | `ThemeContext` (tema, preferencias de empresa: logo, colores, módulos habilitados) | `components/ThemeProvider.tsx` |
| Persistente | `localStorage`: `token`, `user`, `theme`, `workspace-preferences[:companyId]`, `erp-sidebar-collapsed` | varios |
| Persistente | `sessionStorage`: claves de idempotencia | `lib/idempotency.ts` |
| Local | `useState`/`useEffect` por página (decenas por archivo) | todas las páginas |

No hay caché de datos de servidor: cada visita a una página vuelve a pedir todo, y dos componentes que necesitan lo mismo hacen dos peticiones. No hace falta (todavía) un store global tipo Redux/Zustand; el problema real es el **estado del servidor** (§8, D6).

Detalle importante: aunque `token` está en el contexto, **38 lecturas directas de `localStorage.getItem('token')`** lo saltan. Hay dos fuentes de verdad para la sesión.

### 2.4 Enrutamiento

App Router basado en carpetas, 100 % client-side (`'use client'` en todas las pantallas). No hay `loading.tsx`, `error.tsx` ni `middleware`. Las rutas dinámicas (`[id]`, `[section]`, `[supplierId]`) son *wrappers* de servidor de 5–6 líneas que leen `params` (una `Promise` en Next 15+/16) y delegan en un componente cliente. Mapa completo en §3.

### 2.5 Comunicación con el backend

- `fetch('/api/...')` relativo; Next reescribe a `BACKEND_URL` (por defecto `http://localhost:3001`). El backend escucha en `PORT ?? 3000`, y `.env.example` define `PORT=3001`: funciona, pero el valor por defecto de cada lado no coincide.
- **~203 llamadas `fetch`** repartidas por los archivos. No hay cliente HTTP compartido: 13 archivos definen su propio `request`/`headers`/`apiAction` casi idénticos, por ejemplo:
  ```ts
  // tms/page.tsx
  const request = useCallback(async (path, init) => {
    const response = await fetch(path, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init?.headers } })
  ```
  `transfers/page.tsx` define el mismo helper pero añade idempotencia. Cada variante maneja errores de forma distinta.
- **Idempotencia** (`lib/idempotency.ts`): para 9 operaciones críticas (recepción, despacho, transferencias, conteos, conciliación de costos) genera una clave persistida en `sessionStorage` por *método + ruta + hash del body*. Si el usuario reintenta tras un fallo de red, el backend recibe la misma clave y no duplica el movimiento. Es una pieza valiosa que **hay que conservar exactamente**; hoy solo la usan 5 archivos, cada uno a su manera.
- **401**: solo `logistics/ExpeditionsPage.tsx` trata la expiración de sesión (limpia y redirige). En el resto, un token vencido deja la pantalla con errores o vacía.

### 2.6 Autenticación

1. `login/page.tsx` → `POST /api/auth/login` → `AuthProvider.login(token, user)` guarda en `localStorage` y navega a `/dashboard`.
2. Al cargar, `AuthProvider` rehidrata desde `localStorage` (con validación defensiva bien hecha).
3. `logout` hace `POST /api/auth/logout` y limpia.
4. **No hay protección de rutas centralizada.** El patrón en las páginas es `if (!token) return` (25 ocurrencias): sin token la página simplemente no carga datos, pero **renderiza el shell**. Solo `page.tsx` raíz y `dashboard` redirigen a `/login`.
5. Permisos: `user.permissions?.includes('dispatch.manage')` y helpers `can()` locales (4). No hay un `usePermission` común; el sidebar filtra módulos por preferencias de empresa.

> Seguridad (informativo, sin cambio de contrato): el JWT en `localStorage` es legible por cualquier script inyectado (XSS). Moverlo a cookie `httpOnly` requeriría cambiar el backend, que está fuera de alcance. Mientras tanto, evitar `dangerouslySetInnerHTML` y dependencias dudosas es la mitigación.

### 2.7 Organización de módulos

| Módulo | Archivos principales | Tamaño | Notas |
|---|---|---|---|
| Dashboard | `dashboard/page.tsx` + 5 widgets | 541 líneas + widgets | Único con componentes separados; recharts |
| Productos | `products/page.tsx`, `ProductEditor.tsx`, `advanced`, `catalogs`, `pricing`, `new`, `[id]` | **ProductEditor 67 KB en 84 líneas** | xlsx estático en el listado |
| Inventario | `inventory/page.tsx` + 6 componentes | 47 KB + wizard 47 KB + modal 37 KB | Más inline styles (90) |
| Ventas | `sales/page.tsx`, `sales/[id]` | 52 KB | — |
| Clientes | `customers/page.tsx` | **73 KB, 1 099 líneas** | Archivo más grande |
| Proveedores | `SupplierDirectory`, `Supplier360`, `SupplierSection`, formularios nacional/internacional | 49 + 26 + 31 KB | `[section]` cubre 8 sub-secciones |
| Importaciones | listado, `new`, `[id]` | 22 KB c/u | framer-motion |
| Logística | hub + 9 subrutas, `LogisticsOperationsPage`, `ExpeditionsPage`, `LogisticsFeaturePage` | 27 + 29 + 24 KB | Sub-navegación propia |
| Recepción / Almacenaje / Despacho / Transferencias / TMS | una página cada uno | 23–51 KB | Usan idempotencia |
| Finanzas | `finance/page.tsx` | 22 KB | — |
| Usuarios / Seguridad / Configuración / Perfil | una página cada uno | 41 KB seguridad | — |
| Públicas | `login`, `accept-invitation` | — | invitación con CSS y colores propios |

---

## 3. Mapa de rutas (44)

| Ruta | Tipo | En sidebar |
|---|---|---|
| `/` | redirección según sesión | — |
| `/login`, `/accept-invitation` | pública | — |
| `/dashboard` | módulo | ✔ |
| `/products`, `/products/new`, `/products/[id]`, `/products/advanced`, `/products/catalogs`, `/products/pricing` | módulo | `/products` |
| `/inventory` | módulo (vistas internas por pestañas) | ✔ |
| `/sales`, `/sales/[id]` | módulo | `/sales` |
| `/customers` | módulo | ✔ |
| `/suppliers`, `/suppliers/national(/new)`, `/suppliers/international(/new)`, `/suppliers/profile/[supplierId]`, `/suppliers/[section]` (analysis, approvals, categories, documents, evaluation, settings) | módulo | ✔ (10 entradas) |
| `/imports`, `/imports/new`, `/imports/[id]` | módulo | `/imports` |
| `/logistics` + `configuration`, `control`, `costs`, `docks`, `exports`, `imports`, `inventory-traceability`, `quality`, `returns` | módulo | ✔ (10 entradas) |
| `/receiving`, `/storage`, `/dispatch`, `/transfers`, `/tms` | operaciones | ✔ |
| `/finance` | módulo | ✔ |
| `/users`, `/security`, `/settings`, `/profile` | administración | ✔ / menú usuario |
| `not-found` | sistema | — |

Endpoints del backend agrupados por controlador: `api/auth`, `api/company`, `api/customers`, `api/dispatch`, `api/finance`, `api/imports`, `api/inventory`, `api/logistics` (+ `control`, `docks`), `api/products` (+ media, avanzadas, fases), `api/product-catalog`, `api/product-pricing`, `api/receiving`, `api/reports`, `api/sales` (+ `quotes`, `returns`), `api/security`, `api/storage`, `api/suppliers`, `api/tms`, `api/transfers`, `api/users`.

---

## 4. Componentes existentes

**Reutilizables reales (en `components/`)**: `AuthProvider`, `ThemeProvider`, `SidebarNav` (323 líneas, 18 KB), `Navbar` (alias de 7 líneas), `GlobalSearch`, `LogisticsModuleNav`, 5 widgets del dashboard.

**Patrones repetidos hechos a mano en cada página** (no existe componente común):

| Patrón | Evidencia | Problema |
|---|---|---|
| Modal | `modal-overlay` ×15, `modal-panel` ×12, `storage-modal-backdrop` ×4; 22 archivos | Sin trampa de foco ni `Escape` consistente; 3 variantes de clases |
| Tabla | 64 `<table>` | Ordenación, paginación, vacío y carga reimplementados (o ausentes) en cada una |
| Formulario | 534 `<input>`, 559 `<label>`, solo 4 `htmlFor` | Etiquetas que envuelven el input (válido), validación y mensajes ad hoc |
| Cliente HTTP | 13 helpers `request/headers` | §2.5 |
| Formateadores | `fmt` ×4, `money`, `currency`, `formatCurrency` | Formatos de moneda/fecha inconsistentes |
| Diálogos nativos | 26 `alert()/confirm()/prompt()` | Bloquean el hilo, no tienen estilo ni accesibilidad |
| Badges de estado | `statusLabels` ×2 + mapas locales | Colores y textos distintos para el mismo estado |

---

## 5. Diseño y experiencia de usuario

**Tokens**: `globals.css` define 38 variables CSS (`:root` y `[data-theme="dark"]`). Es una base razonable, pero:

- **628 colores hexadecimales en TSX (147 distintos)** y CSS embebido con colores fijos (p. ej. `accept-invitation` usa `#064035`, `#0b7661`, `Arial`). El tema oscuro y la marca configurable no llegan a esas zonas.
- El modo oscuro se "parcha" al final del CSS con selectores largos y `!important` (líneas 1795–1828): señal de que los componentes no usan tokens.
- **Tres mecanismos de estilo conviviendo**: CSS global, `styled-jsx` (33 archivos) e inline (195). Para cambiar un botón hay que buscar en tres sitios.
- **Breakpoints**: 22 valores distintos (420, 430, 560, 600, 700, 768, 800, 900, 950, 1000, 1024, 1050, 1200 px…). No hay una escala responsive.
- **Fuentes**: `@import` de Google Fonts (Inter + Outfit) al inicio del CSS, que bloquea el render; además `page.tsx` usa `var(--font-inter)`, que ninguna parte define.
- **Tema**: se aplica en un `useEffect`, por lo que un usuario con tema oscuro ve primero el claro (parpadeo/FOUC). `suppressHydrationWarning` en `<body>` oculta avisos de hidratación.
- **Accesibilidad**: 128 atributos `aria-*` y 65 `role=` (hay intención), pero 11 `div onClick` (no accesibles por teclado), solo 8 reglas `:focus` en todo el CSS, modales sin gestión de foco y diálogos nativos.
- **Jerarquía y navegación**: el sidebar tiene ~37 entradas (logística y proveedores con 10 cada uno). Logística, además, tiene una segunda navegación (`LogisticsModuleNav`). No hay *breadcrumbs* ni encabezado de página común.

---

## 6. Mantenibilidad

1. **Código comprimido a mano**: varios archivos tienen líneas de miles de caracteres (`ProductEditor.tsx`: 67 KB en 84 líneas, con 41 líneas de más de 400 caracteres; también `tms`, `products`, `dispatch`, `transfers`, `receiving`, `storage`, `Supplier*`, `LogisticsOperationsPage`). Esto hace imposible revisar *diffs*, poner *breakpoints* o leer el código. Es el mayor obstáculo para que puedas entender y mantener el proyecto.
2. **Componentes gigantes**: 10 archivos de más de 30 KB que mezclan datos, lógica de negocio y presentación.
3. **Tipado débil**: 212 usos de `any` (p. ej. `type ProductRecord = Record<string, any>`), a pesar de `strict: true`.
4. **Duplicación**: cliente HTTP, formateadores, modales, tablas, badges (§4).
5. **Acoplamiento**: cada página conoce las URLs, los headers, el formato de error del backend y el layout del shell.
6. **Sin pruebas** en el frontend (no hay ningún archivo de test ni dependencia de testing).
7. **README del frontend** es el genérico de `create-next-app`.

---

## 7. Rendimiento (estático)

| Hallazgo | Impacto | Evidencia |
|---|---|---|
| Todo es `'use client'` | Todo el JS de cada pantalla se descarga e hidrata; no se aprovechan Server Components | 44 rutas |
| framer-motion en el sidebar | Una librería de animación se carga en **todas** las pantallas autenticadas, solo para 2 `motion.div` + `AnimatePresence` | `SidebarNav.tsx` |
| `import * as XLSX` estático en `/products` | El listado de productos carga la librería de Excel aunque el usuario nunca exporte. `products/advanced` ya lo hace bien con `import('xlsx')` | `products/page.tsx:59` |
| Sin `next/dynamic` / `React.lazy` | Modales y asistentes grandes (`InventoryCountsWizard` 47 KB, `Product360Modal` 37 KB) van en el bundle inicial de su ruta | — |
| Sidebar remontado por página | Repite render, efectos y animación en cada navegación | §2.2 |
| Fuentes por `@import` CSS | Petición en cadena que retrasa el primer render | `globals.css:1` |
| 14 `<img>`, 0 `next/image` | Sin tamaños responsivos ni lazy loading automático | — |
| Sin caché de datos | Volver a una pantalla repite todas las peticiones | §2.3 |

**Medido** (ver [PERFORMANCE_BASELINE.md](PERFORMANCE_BASELINE.md)): base común ~195 KB gzip; `/products` 343 KB (xlsx), `/dashboard` 303 KB (recharts); framer-motion (49 KB gzip) se descarga en **todas** las rutas, incluido `/login`. ESLint: 341 errores. Web Vitals: pendiente (requiere backend).

Nota de seguridad de dependencias: `xlsx@0.18.5` (la última publicada en npm) tiene vulnerabilidades conocidas al **leer** archivos (prototype pollution y ReDoS). **Corrección (2026-11-21):** esta auditoría decía que el código solo escribía Excel; es falso. `/products` **importa** archivos `.xls/.xlsx` subidos por el usuario (`XLSX.read` + `sheet_to_json`), así que esas vulnerabilidades **sí aplican**. El riesgo práctico es que un archivo malicioso subido por un usuario autenticado bloquee la pestaña (ReDoS) o contamine objetos en el navegador. Mitigaciones posibles, a decidir: instalar SheetJS desde su CDN oficial (versión corregida, fuera de npm), o limitar la importación a CSV.

---

## 8. Arquitectura objetivo y decisiones propuestas

Principio: **no reescribir todo de golpe**. Construir primero la infraestructura compartida (shell, API, UI base) y migrar módulo a módulo, manteniendo cada ruta funcionando en todo momento (*strangler pattern*).

```
frontend/src/
├── app/
│   ├── (auth)/login, accept-invitation        ← rutas públicas, layout simple
│   └── (erp)/layout.tsx                        ← shell persistente + guard de sesión
│       └── <modulo>/page.tsx                   ← delgado: compone features
├── features/<modulo>/                          ← por dominio
│   ├── api.ts          (funciones tipadas que llaman al cliente)
│   ├── types.ts
│   ├── hooks/          (useProducts, useSaveProduct…)
│   └── components/     (ProductTable, ProductForm…)
├── components/ui/                              ← design system: Button, Field, DataTable, Modal, Badge, PageHeader, KpiCard, Tabs, EmptyState, Toast
├── components/layout/                          ← AppShell, Sidebar, Topbar, Breadcrumbs
├── lib/api/client.ts                           ← único punto de salida HTTP (token, 401, errores, idempotencia)
├── lib/format.ts, lib/permissions.ts
└── styles/tokens.css + *.module.css
```

Los *route groups* `(auth)` y `(erp)` no cambian las URLs: los paréntesis solo organizan carpetas.

### D1 — Shell persistente en un layout

1. **Problema**: sidebar remontado en cada navegación y repetido en 38 archivos.
2. **Hoy**: `<Navbar/>` dentro de cada `page.tsx`.
3. **Por qué**: probablemente el proyecto empezó con páginas sueltas y nunca se extrajo el layout.
4. **Alternativas**: (a) dejarlo; (b) un componente `<AppShell>` que cada página envuelva (sigue remontando); (c) `app/(erp)/layout.tsx`.
5. **Recomendación**: (c).
6. **Ventajas**: el estado del sidebar sobrevive a la navegación, un solo lugar para el shell, base para breadcrumbs. **Desventajas**: hay que quitar `<Navbar/>` de las 38 páginas (cambio mecánico pero amplio) y mover carpetas al grupo.
7. **Implementación**: crear el grupo, mover el shell, quitar `dashboard-layout`/`Navbar` página por página.
8. **Verificación**: navegar entre módulos con React DevTools ("Highlight updates") y comprobar que el sidebar no se vuelve a montar; recorrer las 44 rutas.

### D2 — Cliente API único

1. **Problema**: 203 `fetch`, 13 helpers distintos, 401 tratado en 1 sitio, idempotencia aplicada a mano.
2. **Hoy**: cada página arma headers y parsea errores.
3. **Por qué**: no hubo una capa de servicios desde el inicio.
4. **Alternativas**: (a) `lib/api/client.ts` propio sobre `fetch`; (b) axios con interceptores (nueva dependencia); (c) generar cliente desde OpenAPI (el backend no expone spec).
5. **Recomendación**: (a). `fetch` ya cubre todo lo necesario y no añade peso.
6. **Ventajas**: token leído de una sola fuente, 401 → logout global, errores normalizados, idempotencia automática para las 9 operaciones protegidas. **Desventajas**: migrar llamada por llamada; riesgo de cambiar sin querer un header o el body (por eso se migra con el contrato documentado).
7. **Implementación**: `apiRequest<T>(path, { method, body })` que usa `getIdempotencyRequest`, añade `Authorization` y lanza `ApiError { status, message }`; después `features/<modulo>/api.ts` con funciones tipadas.
8. **Verificación**: comparar en la pestaña Network las peticiones antes/después (mismo método, ruta, headers y body); probar token vencido → redirección a login.

### D3 — Protección de rutas centralizada

1. **Problema**: sin token, 30+ páginas se muestran vacías en lugar de redirigir.
2. **Hoy**: `if (!token) return` disperso.
3. **Por qué**: el guard depende de `localStorage`, que solo existe en el navegador.
4. **Alternativas**: (a) `proxy` de Next (antes `middleware`; se ejecuta en el servidor y **no puede leer `localStorage`**; necesitaría una cookie, lo que implica tocar el backend); (b) guard cliente en `(erp)/layout.tsx`.
5. **Recomendación**: (b), compatible con el contrato actual.
6. **Ventajas**: una sola regla, además de una pantalla de carga coherente. **Desventajas**: el HTML del shell llega antes de saber si hay sesión (se muestra un *skeleton* hasta que `isLoading` termina). La seguridad real la sigue garantizando el backend.
7. **Implementación**: en el layout, si `!isLoading && !token` → `router.replace('/login?next=…')`; `usePermission('x')` para ocultar acciones.
8. **Verificación**: borrar `token` en DevTools y visitar cada ruta.

### D4 — Design system con tokens + CSS Modules

1. **Problema**: tres mecanismos de estilo, 147 colores fijos, dark mode con `!important`.
2. **Hoy**: CSS global + styled-jsx + inline.
3. **Por qué**: crecimiento rápido sin componentes base.
4. **Alternativas**: (a) Tailwind (nueva dependencia y reescritura total de clases); (b) librería de componentes (MUI/Mantine/shadcn: peso, dependencias, identidad visual ajena); (c) **tokens CSS + CSS Modules + componentes propios** (soportado por Next sin instalar nada).
5. **Recomendación**: (c). Es la que mejor se puede explicar y mantener, no añade dependencias y reutiliza las 38 variables actuales.
6. **Ventajas**: estilos con alcance local (sin colisiones), un único lugar por componente, dark mode y color de marca automáticos vía variables. **Desventajas**: hay que construir y documentar los componentes (DataTable y Modal accesibles son los costosos).
7. **Implementación**: `styles/tokens.css` (color semántico, espacios, radios, sombras, tipografía, 3 breakpoints: 640/1024/1440), luego `components/ui/*` con su `.module.css`.
8. **Verificación**: página interna `/_design` (solo desarrollo) con todos los componentes en claro/oscuro; contador de hex en TSX debe tender a 0.

### D5 — Carga diferida (lazy loading) de lo pesado

1. **Problema**: librerías y componentes grandes en el bundle inicial.
2. **Hoy**: imports estáticos de `xlsx`, `recharts`, `framer-motion`, wizard y modales.
3. **Por qué**: un `import` estático hace que el bundler incluya el módulo en el *chunk* de la ruta aunque solo se use tras un clic.
4. **Alternativas**: `import()` dinámico en el manejador del clic; `next/dynamic` para componentes; eliminar la dependencia.
5. **Recomendación**: `import('xlsx')` en el botón de exportar (como ya hace `advanced`); `next/dynamic` para `WeeklyFlowChartWidget`, `InventoryCountsWizard`, `Product360Modal`; sustituir framer-motion del sidebar por transiciones CSS.
6. **Ventajas**: menos JS al entrar en cada ruta. **Desventajas**: pequeño retraso la primera vez que se abre el modal/exportación (se mitiga con un *spinner*).
7. **Implementación**: cambios localizados por archivo.
8. **Verificación**: repetir el método de `PERFORMANCE_BASELINE.md` §6 (Next 16 ya no muestra First Load JS en el build). Ya hay evidencia interna: `/products/advanced` usa `import('xlsx')` y pesa 195 KB gzip frente a 343 KB de `/products`.

### D6 — Estado del servidor

1. **Problema**: sin caché, peticiones repetidas, `useEffect` + `useState` para loading/error duplicados.
2. **Alternativas**: (a) hook propio `useApiQuery(key, fetcher)` con caché en memoria; (b) TanStack Query o SWR (nueva dependencia, requiere tu aprobación).
3. **Recomendación**: empezar con (a) para entender el patrón (*stale-while-revalidate*: mostrar lo cacheado y refrescar en segundo plano). Si aparecen necesidades de invalidación compleja, evaluar (b) con datos.
4. **Verificación**: Network muestra una sola petición al volver a una pantalla.

### D7 — Tema y fuentes sin parpadeo

- Script inline mínimo en `<head>` que fija `data-theme` antes del primer pintado; quitar `suppressHydrationWarning` donde ya no haga falta.
- `next/font/google` para Inter (autohospedado, sin petición en cadena) y definir `--font-inter` de verdad.

### D8 — Código legible primero

Antes de refactorizar un módulo, **formatearlo** (Prettier ya existe en el backend; en el frontend no hay config). Es un cambio sin efecto en el comportamiento que convierte 84 líneas ilegibles en código que se puede revisar. Requiere aprobación porque produce *diffs* grandes; se haría en commits separados de "solo formato".

---

## 9. Riesgos de la reconstrucción

| Riesgo | Mitigación |
|---|---|
| Romper contratos HTTP al centralizar el cliente | Documentar método/ruta/body por módulo; comparar Network antes/después |
| Perder la idempotencia en operaciones logísticas | Integrarla en el cliente con prueba específica de reintento |
| Regresiones sin red de seguridad (0 tests) | Lista de comprobación manual por ruta + tests de los componentes UI y del cliente API (requiere aprobar dependencias de test) |
| Next.js 16 con APIs cambiadas | Leer `node_modules/next/dist/docs/` tras instalar, antes de la Fase 1 |
| Lógica de negocio escondida en archivos comprimidos | Formatear (D8) y leer antes de mover |
| Editar la copia duplicada del repo | Eliminar o mover `Importadora-ERP-main/Importadora-ERP-main` (decisión tuya; contiene un `.env`) |
| Preferencias de empresa en `localStorage` por compañía | Mantener las claves actuales tal cual |
| Migración larga con dos estilos conviviendo | Migrar módulo completo por PR; no mezclar estilos dentro de un mismo módulo |

---

## 10. Roadmap

| Fase | Entregable | Criterio de salida |
|---|---|---|
| **0b** Medición ✔ | install, build, lint, tsc, audit, JS por ruta | `PERFORMANCE_BASELINE.md` (Web Vitals pendientes) |
| **1** Arquitectura y diseño | `ARCHITECTURE.md`, `DESIGN_SYSTEM.md`, `DECISIONS.md` (D1–D8), `tokens.css`, Prettier en frontend | Aprobación de tokens y estructura |
| **2** Componentes base | `components/ui/*`, `lib/api/client.ts`, `lib/format.ts`, `usePermission`, página `/_design` | Componentes accesibles en claro/oscuro |
| **3** Layout global | `(auth)` / `(erp)`, AppShell, guard, breadcrumbs, fuentes, anti-FOUC | 44 rutas navegables, sidebar persistente |
| **4** Módulos | Migración en orden de riesgo creciente: Perfil/Config → Dashboard → Clientes → Proveedores → Productos → Ventas → Importaciones → Inventario → Operaciones logísticas (idempotencia) → Finanzas/Seguridad | Por módulo: misma funcionalidad, mismo tráfico de red |
| **5** Optimización | Lazy loading, caché de datos, eliminar framer-motion si ya no se usa | Mejora medida contra 0b |
| **6** Validación | Pruebas, accesibilidad (teclado, contraste), responsive | Checklist completo |

Documentos: se crearán solo cuando cada fase los necesite; este archivo cubre por ahora `FRONTEND_AUDIT.md`, `ROUTE_MAP.md` (§3) y `COMPONENT_INVENTORY.md` (§4).
