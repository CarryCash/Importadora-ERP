'use client';

import React, { Fragment, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAuth } from './AuthProvider';
import { useTheme } from './ThemeProvider';
import GlobalSearch from './GlobalSearch';
import NotificationBell from './NotificationBell';
import { openWelcomeTour } from './WelcomeTour';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  LogOut,
  Menu,
  Moon,
  Settings,
  Sun,
  User,
  X,
} from 'lucide-react';
import {
  FAMILY_LABELS,
  FAMILY_ORDER,
  isModuleActive,
  navigationModules,
  type ErpModule,
  type ModuleLink,
} from '../modules/registry';

/** Sección activa dentro de un módulo: la ruta más específica que coincide. */
function activeChildPath(children: ModuleLink[], pathname: string) {
  const matches = (path: string) => pathname === path || pathname.startsWith(`${path}/`);
  return children
    .filter((child) => matches(child.path))
    .sort((a, b) => b.path.length - a.path.length)[0]?.path;
}

const roleLabels: Record<string, string> = {
  admin: 'Administrador',
  erp_admin: 'Administrador ERP',
  warehouse: 'Bodeguero',
  sales: 'Vendedor',
  user: 'Usuario',
};

export default function SidebarNav() {
  const pathname = usePathname();
  const { user, logout } = useAuth();
  const { theme, toggleTheme, preferences } = useTheme();
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  // Submenús abiertos, por id de módulo (logistics, imports, suppliers…).
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const setGroupOpen = (id: string, open: boolean) =>
    setOpenGroups((current) => ({ ...current, [id]: open }));

  useEffect(() => {
    try {
      setIsCollapsed(window.localStorage.getItem('erp-sidebar-collapsed') === 'true');
    } catch {
      // Keep the default expanded state if browser storage is unavailable.
    }
  }, []);

  const toggleSidebar = () => {
    setIsCollapsed((collapsed) => {
      const next = !collapsed;
      try {
        window.localStorage.setItem('erp-sidebar-collapsed', String(next));
      } catch {
        // The in-memory state still works if browser storage is unavailable.
      }
      return next;
    });
  };

  const positionNavFlyout = (group: HTMLDivElement) => {
    const maxTop = Math.max(12, window.innerHeight - 580);
    group.style.setProperty(
      '--nav-flyout-top',
      `${Math.max(12, Math.min(group.getBoundingClientRect().top, maxTop))}px`,
    );
  };

  // Al navegar se cierran los menús. El menú ahora vive en el layout y no se
  // vuelve a montar en cada página, así que hay que hacerlo explícitamente.
  // Se ajusta el estado durante el render cuando cambia la ruta (patrón
  // recomendado por React) en lugar de un efecto: evita un render extra en
  // el que se vería un instante el menú abierto en la página nueva.
  const [lastPathname, setLastPathname] = useState(pathname);
  if (pathname !== lastPathname) {
    setLastPathname(pathname);
    setIsMobileOpen(false);
    setIsUserMenuOpen(false);
    setOpenGroups({});
  }

  // El menú se genera desde el registro de módulos (modules/registry.ts):
  // permisos del usuario + módulos activados para la empresa.
  const modules = navigationModules(user, preferences.enabledModules);
  const families = FAMILY_ORDER.map((family) => ({
    family,
    modules: modules.filter((module) => module.family === family),
  })).filter((group) => group.modules.length > 0);

  const closeMobileMenu = () => setIsMobileOpen(false);

  return (
    <>
      <aside
        className={
          'main-navbar' +
          (isCollapsed ? ' is-collapsed' : '') +
          (isMobileOpen ? ' is-mobile-open' : '')
        }
        aria-label="Navegación principal"
        style={{ '--brand-bg': preferences.brandColor } as React.CSSProperties}
      >
        <div className="sidebar-header">
          <Link
            href="/dashboard"
            className="brand-lockup"
            onClick={closeMobileMenu}
            aria-label="Importadora ERP"
          >
            <span className="brand-mark">
              {preferences.logoDataUrl ? <img src={preferences.logoDataUrl} alt="" /> : 'I'}
            </span>
            <span className="brand-name">{preferences.companyName}</span>
          </Link>

          <button
            type="button"
            className="collapse-toggle"
            onClick={toggleSidebar}
            aria-label={isCollapsed ? 'Expandir menú' : 'Contraer menú'}
            aria-expanded={!isCollapsed}
            title={isCollapsed ? 'Expandir menú' : 'Contraer menú'}
          >
            {isCollapsed ? <ChevronRight size={18} /> : <ChevronLeft size={18} />}
          </button>

          <button
            type="button"
            className="mobile-menu-toggle"
            onClick={() => setIsMobileOpen((open) => !open)}
            aria-label={isMobileOpen ? 'Cerrar menú' : 'Abrir menú'}
            aria-expanded={isMobileOpen}
          >
            {isMobileOpen ? <X size={21} /> : <Menu size={21} />}
          </button>
        </div>

        <button
          type="button"
          className="sidebar-scrim"
          aria-label="Cerrar menú"
          tabIndex={isMobileOpen ? 0 : -1}
          onClick={closeMobileMenu}
        />

        <div className="sidebar-content">
          <nav className="nav-links" aria-label="Secciones">
            {families.map(({ family, modules: familyModules }) => (
              <Fragment key={family}>
                {family !== 'home' && (
                  <p className="nav-section-label" aria-hidden="true">
                    {FAMILY_LABELS[family]}
                  </p>
                )}
                {familyModules.map((module) =>
                  module.children ? (
                    <NavGroup
                      key={module.id}
                      module={module}
                      pathname={pathname}
                      isOpen={Boolean(openGroups[module.id])}
                      isCollapsed={isCollapsed}
                      onOpenChange={(open) => setGroupOpen(module.id, open)}
                      onPositionFlyout={positionNavFlyout}
                      onNavigate={closeMobileMenu}
                    />
                  ) : (
                    <NavLink
                      key={module.id}
                      module={module}
                      pathname={pathname}
                      isCollapsed={isCollapsed}
                      onNavigate={closeMobileMenu}
                    />
                  ),
                )}
              </Fragment>
            ))}
          </nav>
        </div>
      </aside>
      <header
        className="erp-topbar"
        style={{ '--brand-bg': preferences.brandColor } as React.CSSProperties}
      >
        <GlobalSearch />
        <NotificationBell />
        <button
          type="button"
          className="topbar-theme-button"
          onClick={toggleTheme}
          aria-label={theme === 'light' ? 'Activar tema oscuro' : 'Activar tema claro'}
          title={theme === 'light' ? 'Activar tema oscuro' : 'Activar tema claro'}
        >
          {theme === 'light' ? <Moon size={19} /> : <Sun size={19} />}
        </button>
        <div className="profile-area topbar-profile-area">
          <button
            type="button"
            className="topbar-profile-button"
            onClick={() => setIsUserMenuOpen((open) => !open)}
            aria-expanded={isUserMenuOpen}
            aria-label="Abrir perfil y opciones de usuario"
          >
            {user?.avatar_url ? (
              <img className="topbar-avatar-image" src={user.avatar_url} alt="" />
            ) : (
              <span className="p-avatar" aria-hidden="true">
                {(user?.full_name || user?.username || 'U').slice(0, 1).toUpperCase()}
              </span>
            )}
            <span className="topbar-profile-details">
              <strong>{user?.full_name || user?.username || 'Usuario'}</strong>
              <small>
                {roleLabels[user?.role || ''] || (user?.role || 'Usuario').replaceAll('_', ' ')}
              </small>
            </span>
            <ChevronDown size={15} className={isUserMenuOpen ? 'rotate-180' : ''} />
          </button>

          {/* Animación de entrada con CSS (.profile-dropdown en globals.css) en lugar de framer-motion,
            que obligaba a descargar la librería en todas las pantallas. */}
          {isUserMenuOpen && (
            <>
              <button
                type="button"
                className="profile-backdrop"
                aria-label="Cerrar opciones de usuario"
                onClick={() => setIsUserMenuOpen(false)}
              />
              <div className="profile-dropdown">
                <Link
                  href="/profile"
                  className="dropdown-item"
                  onClick={() => setIsUserMenuOpen(false)}
                >
                  <User size={16} />
                  <span>Mi perfil</span>
                </Link>
                {user?.role === 'admin' && (
                  <Link
                    href="/settings"
                    className="dropdown-item"
                    onClick={() => setIsUserMenuOpen(false)}
                  >
                    <Settings size={16} />
                    <span>Configuración</span>
                  </Link>
                )}
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setIsUserMenuOpen(false);
                    openWelcomeTour();
                  }}
                >
                  <Compass size={16} />
                  <span>Recorrido del sistema</span>
                </button>
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    setIsUserMenuOpen(false);
                    logout();
                  }}
                >
                  <LogOut size={16} />
                  <span>Cerrar sesión</span>
                </button>
              </div>
            </>
          )}
        </div>
      </header>
    </>
  );
}

interface NavLinkProps {
  module: ErpModule;
  pathname: string;
  isCollapsed: boolean;
  onNavigate: () => void;
}

function NavLink({ module, pathname, isCollapsed, onNavigate }: NavLinkProps) {
  const Icon = module.icon;
  const isActive = isModuleActive(module, pathname);
  return (
    <Link
      href={module.path}
      className={'nav-item' + (isActive ? ' active' : '')}
      aria-current={isActive ? 'page' : undefined}
      title={isCollapsed ? module.name : undefined}
      onClick={onNavigate}
    >
      <Icon size={19} aria-hidden="true" />
      <span className="nav-label">{module.name}</span>
    </Link>
  );
}

interface NavGroupProps extends NavLinkProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onPositionFlyout: (group: HTMLDivElement) => void;
}

/**
 * Módulo con secciones (Logística, Importaciones, Proveedores…). En escritorio
 * se abre al pasar el ratón; en pantallas táctiles, con el botón de la flecha.
 * Conserva las clases `<id>-nav-group` / `<id>-parent` que ya usa globals.css.
 */
function NavGroup({
  module,
  pathname,
  isOpen,
  isCollapsed,
  onOpenChange,
  onPositionFlyout,
  onNavigate,
}: NavGroupProps) {
  const Icon = module.icon;
  const children = module.children ?? [];
  const groupActive = isModuleActive(module, pathname);
  const activeChild = activeChildPath(children, pathname);
  const hoverCapable = () => window.matchMedia('(hover: hover)').matches;

  return (
    <div
      className={
        `nav-group ${module.id}-nav-group` +
        (isOpen ? ' is-open' : '') +
        (groupActive ? ' has-active-child' : '')
      }
      onMouseEnter={(event) => {
        onPositionFlyout(event.currentTarget);
        if (hoverCapable()) onOpenChange(true);
      }}
      onMouseLeave={() => {
        if (hoverCapable()) onOpenChange(false);
      }}
    >
      <div className="nav-group-heading">
        <div
          className={`nav-item ${module.id}-parent`}
          title={isCollapsed ? module.name : undefined}
        >
          <Icon size={19} aria-hidden="true" />
          <span className="nav-label">{module.name}</span>
        </div>
        <button
          type="button"
          className="nav-group-toggle"
          onClick={() => onOpenChange(!isOpen)}
          aria-label={`${isOpen ? 'Ocultar' : 'Mostrar'} secciones de ${module.name}`}
          aria-expanded={isOpen}
        >
          <ChevronDown size={15} />
        </button>
      </div>
      <div className="nav-submenu" aria-label={`Secciones de ${module.name}`}>
        {children.map((child) => {
          const active = child.path === activeChild;
          return (
            <Link
              key={child.path}
              href={child.path}
              className={'nav-subitem' + (active ? ' active' : '')}
              aria-current={active ? 'page' : undefined}
              onClick={onNavigate}
            >
              {child.label}
            </Link>
          );
        })}
      </div>
    </div>
  );
}
