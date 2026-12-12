'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { KeyRound, Pencil, Plus, Power, Save, ShieldCheck, UserPlus } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, PageHeader, Select, Tabs, useFeedback } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDateTime } from '@/lib/format';
import styles from '../_bodega/bodega.module.css';
import { useOnChange } from '@/lib/use-on-change';

/*
 * Equipo (D42): usuarios de la empresa con sus roles, sucursales y estado, y los roles con lo que
 * puede hacer cada uno, pantalla por pantalla. Los permisos de cada rol los edita el administrador
 * (los del Superadministrador no se tocan: lo puede todo).
 */

interface TeamUser {
  id: string;
  username: string;
  email: string | null;
  full_name: string;
  role: string;
  role_keys: string[];
  is_active: boolean;
  last_login: string | null;
  created_at: string;
  phone: string | null;
  department_id: string | null;
  department_name: string | null;
  position_id: string | null;
  position_name: string | null;
  branch_ids: string[];
  assigned_warehouse_id: string | null;
  warehouse_name: string | null;
}
interface Role { role_key: string; display_name: string; description: string | null; is_system: boolean; member_count: number }
interface PermissionRow { permission_key: string; module: string; description: string; role: string; allowed: boolean }
interface Branch { id: string; code: string | null; name: string; is_active: boolean }
interface Department { id: string; name: string; positions: Array<{ id: string; name: string }> }
interface Warehouse { id: string; name: string; is_active: boolean }

const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
type TabId = 'team' | 'roles';

export default function TeamPage() {
  return (
    <Suspense fallback={null}>
      <TeamView />
    </Suspense>
  );
}

function TeamView() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r)));
  const canManage = isAdmin || Boolean(user?.permissions?.includes('users.manage'));
  // Enlaces del buscador (D66): /users?open=<id> abre ese usuario; /users?tab=roles, los roles.
  const params = useSearchParams();
  const openUser = params.get('open');
  const askedTab = params.get('tab');
  const [tab, setTab] = useState<TabId>(askedTab === 'roles' && isAdmin ? 'roles' : 'team');
  useOnChange(`${askedTab}|${openUser}`, () => {
    if (askedTab === 'roles' && isAdmin) setTab('roles');
    else if (askedTab === 'team' || openUser) setTab('team');
  });
  const users = useApiQuery<TeamUser[]>('/api/users', { staleTime: 0 });
  const roles = useApiQuery<Role[]>(isAdmin ? '/api/company/roles/catalog' : null, { staleTime: 0 });
  const roleName = (key: string) => roles.data?.find((r) => r.role_key === key)?.display_name ?? key;

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader eyebrow="Usuarios y permisos" title="Equipo" description="Quién entra al sistema, con qué roles y en qué sucursales; y qué puede hacer cada rol." />
      <Tabs
        value={tab}
        onChange={(t) => setTab(t as TabId)}
        label="Equipo"
        items={[{ id: 'team', label: 'Usuarios' }, ...(isAdmin ? [{ id: 'roles', label: 'Roles y permisos' }] : [])]}
      >
        {tab === 'team' && <TeamTab openUser={openUser} users={users.data ?? []} loading={users.loading} error={users.error?.message} roles={roles.data ?? []} roleName={roleName} canManage={canManage} onChanged={() => { void users.refresh(); void roles.refresh(); }} currentUserId={user?.id} />}
        {tab === 'roles' && isAdmin && <RolesTab roles={roles.data ?? []} onChanged={() => void roles.refresh()} />}
      </Tabs>
    </main>
  );
}

// ─── Usuarios ───────────────────────────────────────────────────────────────

function TeamTab({ openUser, users, loading, error, roles, roleName, canManage, onChanged, currentUserId }: { openUser: string | null;
  users: TeamUser[]; loading: boolean; error?: string; roles: Role[]; roleName: (k: string) => string; canManage: boolean; onChanged: () => void; currentUserId?: string;
}) {
  const { toast, confirm } = useFeedback();
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('active');
  const [editing, setEditing] = useState<TeamUser | 'new' | null>(null);
  const opened = useRef<string | null>(null);
  useEffect(() => {
    const found = openUser && opened.current !== openUser ? users.find((u) => u.id === openUser) : null;
    if (found) {
      opened.current = openUser;
      setEditing(found);
    }
  }, [openUser, users]);
  const rows = users.filter((u) => {
    if (status === 'active' && !u.is_active) return false;
    if (status === 'inactive' && u.is_active) return false;
    if (role && !(u.role_keys?.length ? u.role_keys : [u.role]).includes(role)) return false;
    const q = search.trim().toLowerCase();
    return !q || `${u.full_name} ${u.username} ${u.email ?? ''}`.toLowerCase().includes(q);
  });
  const inactive = users.filter((u) => !u.is_active).length;

  async function toggle(u: TeamUser) {
    if (u.is_active) {
      const ok = await confirm({
        title: `Desactivar a ${u.full_name}`,
        message: 'No podrá entrar al sistema ni al POS y sus sesiones abiertas se cierran. Su historial se conserva y se puede reactivar.',
        confirmLabel: 'Desactivar',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      await api.put(`/api/users/${u.id}`, { is_active: !u.is_active });
      toast(u.is_active ? 'Usuario desactivado.' : 'Usuario activo otra vez.', 'success');
      onChanged();
    } catch (err) {
      toast(message(err, 'No se pudo cambiar el estado.'), 'error');
    }
  }

  return (
    <div className={styles.tab}>
      <div className={styles.filters}>
        <Field label="Buscar"><Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Nombre, usuario o correo" /></Field>
        <Field label="Rol">
          <Select value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="">Todos</option>
            {roles.map((r) => <option key={r.role_key} value={r.role_key}>{r.display_name}</option>)}
          </Select>
        </Field>
        <Field label="Estado">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="active">Activos</option>
            <option value="inactive">Desactivados{inactive ? ` (${inactive})` : ''}</option>
            <option value="all">Todos</option>
          </Select>
        </Field>
        {canManage && <Button icon={<UserPlus size={16} />} onClick={() => setEditing('new')}>Nuevo usuario</Button>}
      </div>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead><tr><th>Persona</th><th>Roles</th><th>Área</th><th>Último acceso</th><th>Estado</th><th /></tr></thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id}>
                <td><strong>{u.full_name}</strong><span className={styles.muted}>{u.username}{u.email ? ` · ${u.email}` : ''}</span></td>
                <td>{(u.role_keys?.length ? u.role_keys : [u.role]).map((k, i) => <Badge key={k} tone={i === 0 ? 'info' : 'neutral'}>{roleName(k)}</Badge>)}</td>
                <td>{[u.department_name, u.position_name].filter(Boolean).join(' · ') || '—'}<span className={styles.muted}>{u.warehouse_name ? `Bodega: ${u.warehouse_name}` : ''}</span></td>
                <td>{u.last_login ? formatDateTime(u.last_login) : <span className={styles.muted}>Nunca</span>}</td>
                <td>{u.is_active ? <Badge tone="success">Activo</Badge> : <Badge tone="neutral">Desactivado</Badge>}</td>
                <td className={styles.num}>
                  {canManage && (
                    <span className={styles.rowActions}>
                      <Button size="sm" variant="ghost" icon={<Pencil size={14} />} onClick={() => setEditing(u)}>Editar</Button>
                      {u.id !== currentUserId && <Button size="sm" variant="ghost" icon={<Power size={14} />} onClick={() => void toggle(u)}>{u.is_active ? 'Desactivar' : 'Activar'}</Button>}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && !rows.length && <p className={styles.emptyRow}>{error ?? 'Nadie con estos filtros.'}</p>}
      </div>
      {editing && <UserDialog user={editing === 'new' ? null : editing} roles={roles} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onChanged(); }} />}
    </div>
  );
}

function UserDialog({ user, roles, onClose, onSaved }: { user: TeamUser | null; roles: Role[]; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const branches = useApiQuery<Branch[]>('/api/security/branches');
  const departments = useApiQuery<Department[]>('/api/security/departments');
  const warehouses = useApiQuery<Warehouse[]>('/api/bodega/warehouses');
  const [form, setForm] = useState({
    full_name: user?.full_name ?? '',
    username: user?.username ?? '',
    email: user?.email ?? '',
    phone: user?.phone ?? '',
    password: '',
    department_id: user?.department_id ?? '',
    position_id: user?.position_id ?? '',
    assigned_warehouse_id: user?.assigned_warehouse_id ?? '',
  });
  const [roleKeys, setRoleKeys] = useState<string[]>(user ? (user.role_keys?.length ? user.role_keys : [user.role]) : []);
  const [branchIds, setBranchIds] = useState<string[] | null>(user ? user.branch_ids ?? [] : null);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));
  const activeBranches = (branches.data ?? []).filter((b) => b.is_active);
  // Usuario nuevo: todas las sucursales activas marcadas hasta que se elija otra cosa.
  const chosenBranches = branchIds ?? activeBranches.map((b) => b.id);
  const positions = departments.data?.find((d) => d.id === form.department_id)?.positions ?? [];
  const toggleRole = (key: string) => setRoleKeys((c) => (c.includes(key) ? c.filter((k) => k !== key) : [...c, key]));
  const toggleBranch = (id: string) => setBranchIds(chosenBranches.includes(id) ? chosenBranches.filter((b) => b !== id) : [...chosenBranches, id]);
  const valid = form.full_name.trim().length >= 3 && roleKeys.length > 0 && chosenBranches.length > 0 && (user || (form.username.trim().length >= 3 && form.password.length >= 8));

  async function save() {
    setSaving(true);
    try {
      const body = {
        full_name: form.full_name.trim(),
        email: form.email.trim() || null,
        phone: form.phone.trim() || null,
        department_id: form.department_id || null,
        position_id: form.position_id || null,
        assigned_warehouse_id: form.assigned_warehouse_id || null,
        role: roleKeys[0],
        role_keys: roleKeys,
        ...(form.password ? { password: form.password } : {}),
      };
      const saved = user
        ? await api.put<{ id: string }>(`/api/users/${user.id}`, body)
        : await api.post<{ id: string }>('/api/users', { ...body, username: form.username.trim().toLowerCase() });
      const id = user?.id ?? saved.id;
      await api.patch(`/api/security/users/${id}/branches`, { branch_ids: chosenBranches });
      toast(user ? 'Usuario actualizado.' : 'Usuario creado.', 'success');
      onSaved();
    } catch (err) {
      toast(message(err, 'No se pudo guardar.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title={user ? `Editar a ${user.full_name}` : 'Nuevo usuario'}
      description="El primer rol marcado es el principal. Los permisos son la suma de todos sus roles."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button icon={<Save size={16} />} loading={saving} disabled={!valid} onClick={() => void save()}>{user ? 'Guardar' : 'Crear usuario'}</Button>
        </>
      }
    >
      <div className={styles.grid3}>
        <Field label="Nombre completo" required><Input value={form.full_name} onChange={(e) => set({ full_name: e.target.value })} /></Field>
        <Field label="Usuario" required={!user} hint={user ? 'No se cambia.' : 'Con este nombre entra al sistema.'}>
          <Input value={form.username} disabled={Boolean(user)} onChange={(e) => set({ username: e.target.value.replace(/\s/g, '').toLowerCase() })} />
        </Field>
        <Field label="Correo"><Input type="email" value={form.email} onChange={(e) => set({ email: e.target.value })} /></Field>
        <Field label="Teléfono"><Input value={form.phone} onChange={(e) => set({ phone: e.target.value })} /></Field>
        <Field label={user ? 'Nueva clave' : 'Clave'} required={!user} hint={user ? 'Déjala vacía para no cambiarla. Al cambiarla se cierran sus sesiones.' : 'Mínimo según la política de seguridad (10 por defecto).'}>
          <Input type="password" autoComplete="new-password" value={form.password} onChange={(e) => set({ password: e.target.value })} />
        </Field>
        <Field label="Bodega asignada" hint="Opcional: la bodega donde trabaja.">
          <Select value={form.assigned_warehouse_id} onChange={(e) => set({ assigned_warehouse_id: e.target.value })}>
            <option value="">—</option>
            {(warehouses.data ?? []).filter((w) => w.is_active).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
        </Field>
        <Field label="Departamento">
          <Select value={form.department_id} onChange={(e) => set({ department_id: e.target.value, position_id: '' })}>
            <option value="">—</option>
            {(departments.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </Field>
        <Field label="Cargo">
          <Select value={form.position_id} disabled={!positions.length} onChange={(e) => set({ position_id: e.target.value })}>
            <option value="">—</option>
            {positions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
      </div>
      <h3>Roles</h3>
      <div className={styles.checkGrid}>
        {roles.map((r) => (
          <label key={r.role_key} className={styles.checkItem}>
            <input type="checkbox" checked={roleKeys.includes(r.role_key)} onChange={() => toggleRole(r.role_key)} />
            <span><strong>{r.display_name}</strong>{roleKeys[0] === r.role_key && <> <Badge tone="info">Principal</Badge></>}<small>{r.description ?? ''}</small></span>
          </label>
        ))}
      </div>
      <h3>Sucursales donde trabaja</h3>
      <div className={styles.checkGrid}>
        {activeBranches.map((b) => (
          <label key={b.id} className={styles.checkItem}>
            <input type="checkbox" checked={chosenBranches.includes(b.id)} onChange={() => toggleBranch(b.id)} />
            <span><strong>{b.name}</strong><small>{b.code ? `Establecimiento ${b.code}` : ''}</small></span>
          </label>
        ))}
      </div>
      {!roleKeys.length && <p className={styles.warnBox}>Marca al menos un rol.</p>}
    </Dialog>
  );
}

// ─── Roles y permisos ───────────────────────────────────────────────────────

function RolesTab({ roles, onChanged }: { roles: Role[]; onChanged: () => void }) {
  const { toast, confirm } = useFeedback();
  const matrix = useApiQuery<PermissionRow[]>('/api/company/roles', { staleTime: 0 });
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState<Record<string, Set<string>>>({});
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const role = selected || roles.find((r) => r.role_key !== 'admin')?.role_key || roles[0]?.role_key || '';
  const current = roles.find((r) => r.role_key === role);
  const locked = role === 'admin';

  // Catálogo agrupado por pantalla, con lo que tiene el rol elegido.
  const groups = useMemo(() => {
    const map = new Map<string, Array<{ key: string; description: string }>>();
    for (const row of matrix.data ?? []) {
      if (row.role !== role) continue;
      if (!map.has(row.module)) map.set(row.module, []);
      map.get(row.module)!.push({ key: row.permission_key, description: row.description });
    }
    return [...map.entries()];
  }, [matrix.data, role]);
  const saved = useMemo(() => new Set((matrix.data ?? []).filter((r) => r.role === role && r.allowed).map((r) => r.permission_key)), [matrix.data, role]);
  const chosen = draft[role] ?? saved;
  const dirty = Boolean(draft[role]);
  const toggle = (key: string) => {
    const next = new Set(chosen);
    if (next.has(key)) next.delete(key); else next.add(key);
    setDraft((d) => ({ ...d, [role]: next }));
  };

  async function save() {
    setSaving(true);
    try {
      await api.patch(`/api/company/roles/${role}`, { permissionKeys: [...chosen] });
      toast(`Permisos de «${current?.display_name}» guardados. Rigen desde su próximo inicio de sesión.`, 'success');
      setDraft((d) => { const n = { ...d }; delete n[role]; return n; });
      void matrix.refresh();
    } catch (err) {
      toast(message(err, 'No se pudieron guardar los permisos.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!current) return;
    const ok = await confirm({ title: `Eliminar el rol «${current.display_name}»`, message: 'Solo se elimina si nadie lo tiene asignado.', confirmLabel: 'Eliminar', danger: true });
    if (!ok) return;
    try {
      await api.delete(`/api/company/roles/${role}`);
      toast('Rol eliminado.', 'success');
      setSelected('');
      onChanged();
      void matrix.refresh();
    } catch (err) {
      toast(message(err, 'No se pudo eliminar.'), 'error');
    }
  }

  return (
    <div className={styles.twoCols}>
      <section className={styles.card}>
        <h3><ShieldCheck size={16} aria-hidden="true" /> Roles</h3>
        <ul className={styles.panelList}>
          {roles.map((r) => (
            <li key={r.role_key}>
              <button type="button" className={styles.linkButton} onClick={() => setSelected(r.role_key)} aria-pressed={r.role_key === role}>
                <strong>{r.display_name}</strong>{r.role_key === role && <> <Badge tone="info">Viendo</Badge></>}
              </button>
              <span className={styles.muted}>{r.member_count} {r.member_count === 1 ? 'persona' : 'personas'}</span>
            </li>
          ))}
        </ul>
        <Button variant="secondary" icon={<Plus size={16} />} onClick={() => setCreating(true)}>Nuevo rol</Button>
      </section>

      <section className={styles.card}>
        <h3><KeyRound size={16} aria-hidden="true" /> Qué puede hacer: {current?.display_name ?? role}</h3>
        {current?.description && <p className={styles.muted}>{current.description}</p>}
        {locked ? (
          <p className={styles.note}><span>El Superadministrador puede hacer todo; sus permisos no se editan.</span></p>
        ) : (
          <>
            {groups.map(([module, perms]) => (
              <div key={module} className={styles.permGroup}>
                <strong>{module}</strong>
                {perms.map((p) => (
                  <label key={p.key} className={styles.checkItem}>
                    <input type="checkbox" checked={chosen.has(p.key)} onChange={() => toggle(p.key)} />
                    <span>{p.description}<small>{p.key}</small></span>
                  </label>
                ))}
              </div>
            ))}
            <div className={styles.rowActions}>
              {current && !current.is_system && current.member_count === 0 && <Button variant="ghost" onClick={() => void remove()}>Eliminar rol</Button>}
              {dirty && <Button variant="secondary" onClick={() => setDraft((d) => { const n = { ...d }; delete n[role]; return n; })} disabled={saving}>Descartar</Button>}
              <Button icon={<Save size={16} />} loading={saving} disabled={!dirty} onClick={() => void save()}>Guardar permisos</Button>
            </div>
          </>
        )}
      </section>
      {creating && <NewRoleDialog onClose={() => setCreating(false)} onSaved={(key) => { setCreating(false); setSelected(key); onChanged(); void matrix.refresh(); }} />}
    </div>
  );
}

function NewRoleDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (key: string) => void }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({ display_name: '', role_key: '', description: '' });
  const [saving, setSaving] = useState(false);
  const slug = (v: string) => v.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30);
  const key = form.role_key || slug(form.display_name);
  async function save() {
    setSaving(true);
    try {
      await api.post('/api/company/roles', { role_key: key, display_name: form.display_name.trim(), description: form.description.trim() });
      toast('Rol creado sin permisos: márcalos y guarda.', 'success');
      onSaved(key);
    } catch (err) {
      toast(message(err, 'No se pudo crear el rol.'), 'error');
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title="Nuevo rol"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={form.display_name.trim().length < 3 || !/^[a-z][a-z0-9_]{1,29}$/.test(key)} onClick={() => void save()}>Crear rol</Button>
        </>
      }
    >
      <Field label="Nombre" required><Input value={form.display_name} onChange={(e) => setForm({ ...form, display_name: e.target.value })} placeholder="Vendedor de mostrador" /></Field>
      <Field label="Código" hint="Se arma solo con el nombre."><Input value={key} onChange={(e) => setForm({ ...form, role_key: slug(e.target.value) })} /></Field>
      <Field label="Descripción"><Input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
    </Dialog>
  );
}
