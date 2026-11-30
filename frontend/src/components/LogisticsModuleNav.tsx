'use client';

import { useRouter } from 'next/navigation';
import { retiredRoute } from '@/modules/registry';
import {
  BadgeDollarSign,
  CalendarDays,
  ClipboardList,
  MapPinned,
  PackageCheck,
  ShieldCheck,
  Truck,
  ChartNoAxesCombined,
} from 'lucide-react';

export type LogisticsSection =
  | 'operations'
  | 'configuration'
  | 'receiving'
  | 'storage'
  | 'exports'
  | 'quality'
  | 'costs'
  | 'control'
  | 'docks';

const sections: { id: LogisticsSection; label: string; icon: typeof Truck }[] = [
  { id: 'operations', label: 'Operaciones', icon: Truck },
  { id: 'configuration', label: 'Configuración', icon: ClipboardList },
  { id: 'receiving', label: 'Recepción', icon: PackageCheck },
  { id: 'storage', label: 'Almacenamiento', icon: MapPinned },
  { id: 'exports', label: 'Exportaciones', icon: Truck },
  { id: 'quality', label: 'Calidad', icon: ShieldCheck },
  { id: 'costs', label: 'Costos y gastos', icon: BadgeDollarSign },
  { id: 'control', label: 'Control', icon: ChartNoAxesCombined },
  { id: 'docks', label: 'Citas y muelles', icon: CalendarDays },
];

export default function LogisticsModuleNav({
  active,
  onSectionChange,
}: {
  active: LogisticsSection;
  onSectionChange?: (section: LogisticsSection) => void;
}) {
  const router = useRouter();
  const routes: Record<LogisticsSection, string> = {
    receiving: '/receiving',
    storage: '/storage',
    exports: '/logistics/exports',
    quality: '/logistics/quality',
    costs: '/logistics/costs',
    control: '/logistics/control',
    docks: '/logistics/docks',
    operations: '/logistics',
    configuration: '/logistics/configuration',
  };
  const select = (section: LogisticsSection) => {
    if (onSectionChange && (section === 'operations' || section === 'configuration')) {
      onSectionChange(section);
      return;
    }
    router.push(routes[section]);
  };
  // Solo las secciones que siguen en el ERP (las retiradas están en modules/registry.ts).
  const visible = sections.filter(({ id }) => id === active || !retiredRoute(routes[id]));

  return (
    <nav className="logistics-module-nav" aria-label="Secciones de bodega">
      {visible.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          className={active === id ? 'active' : ''}
          aria-current={active === id ? 'page' : undefined}
          onClick={() => select(id)}
        >
          <Icon size={16} />
          {label}
        </button>
      ))}
    </nav>
  );
}
