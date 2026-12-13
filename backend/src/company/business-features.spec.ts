import { BUSINESS_TYPES, dependencyProblem, featuresForPath, featuresToSettings, readFeatures } from './business-features';

describe('D82 · funciones por empresa', () => {
  it('empresas anteriores sin lista: todo encendido salvo venta a crédito', () => {
    expect(readFeatures({})).toEqual({ suppliers: true, finance: true, logistics: true, imports: true, creditSales: false, integrations: true, repairs: false });
    expect(readFeatures({ enabledModules: ['dashboard', 'logistics'], creditSales: true, integrations: false })).toEqual({
      suppliers: false, finance: false, logistics: true, imports: false, creditSales: true, integrations: false, repairs: false,
    });
  });

  it('los tipos de negocio cumplen sus dependencias', () => {
    for (const t of BUSINESS_TYPES) if (t.features) expect(dependencyProblem(t.features)).toBeNull();
    const small = BUSINESS_TYPES.find((t) => t.key === 'pequeno')!.features!;
    expect(small).toMatchObject({ logistics: false, imports: false, creditSales: false });
  });

  it('detecta dependencias rotas', () => {
    const base = { suppliers: true, finance: true, logistics: true, imports: true, creditSales: true, integrations: true, repairs: false };
    expect(dependencyProblem({ ...base, logistics: false })).toMatch(/Importaciones.*Bodega/);
    expect(dependencyProblem({ ...base, finance: false })).toMatch(/Venta a crédito.*Finanzas/);
  });

  it('guarda módulos sin perder los fijos y conserva otros valores', () => {
    const s = featuresToSettings({ suppliers: true, finance: true, logistics: false, imports: false, creditSales: false, integrations: false, repairs: true }, ['dashboard', 'imports', 'sales']);
    expect(s.enabledModules).toContain('repairs');
    expect(s.enabledModules).toEqual(expect.arrayContaining(['dashboard', 'customers', 'products', 'inventory', 'sales', 'suppliers', 'finance']));
    expect(s.enabledModules).not.toContain('imports');
    expect(s).toMatchObject({ creditSales: false, integrations: false });
  });

  it('asocia rutas del API a funciones', () => {
    expect(featuresForPath('GET', '/api/bodega/transfers?x=1')).toEqual(['logistics']);
    expect(featuresForPath('GET', '/api/bodega/warehouses')).toEqual([]);
    expect(featuresForPath('POST', '/api/bodega/warehouses')).toEqual(['logistics']);
    expect(featuresForPath('POST', '/api/bodega/receiving/import')).toEqual(['logistics', 'imports']);
    expect(featuresForPath('GET', '/api/imports/abc')).toEqual(['imports']);
    expect(featuresForPath('GET', '/api/importsx')).toEqual([]);
    expect(featuresForPath('GET', '/api/products')).toEqual([]);
  });
});
