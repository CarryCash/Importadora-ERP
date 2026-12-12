export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
}

const SEMVER_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(version: string): ParsedSemver | null {
  const match = SEMVER_RE.exec(String(version ?? '').trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function isValidSemver(version: string): boolean {
  return parseSemver(version) !== null;
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    throw new Error(`Versión semántica inválida al comparar "${a}" y "${b}".`);
  }
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  return 0;
}

function satisfiesClause(version: string, rawClause: string): boolean {
  const clause = rawClause.trim();
  if (!clause || clause === '*') return true;

  if (clause.startsWith('^')) {
    const base = parseSemver(clause.slice(1));
    const current = parseSemver(version);
    if (!base || !current) return false;
    if (compareSemver(version, clause.slice(1)) < 0) return false;
    if (base.major > 0) return current.major === base.major;
    if (base.minor > 0)
      return current.major === 0 && current.minor === base.minor;
    return (
      current.major === 0 && current.minor === 0 && current.patch === base.patch
    );
  }

  if (clause.startsWith('~')) {
    const base = parseSemver(clause.slice(1));
    const current = parseSemver(version);
    if (!base || !current) return false;
    return (
      compareSemver(version, clause.slice(1)) >= 0 &&
      current.major === base.major &&
      current.minor === base.minor
    );
  }

  const opMatch = /^(>=|<=|>|<|=)?\s*(.+)$/.exec(clause);
  if (!opMatch) return false;
  const op = opMatch[1] || '=';
  const target = opMatch[2].trim();
  if (!parseSemver(target)) return false;

  const cmp = compareSemver(version, target);
  switch (op) {
    case '>=':
      return cmp >= 0;
    case '<=':
      return cmp <= 0;
    case '>':
      return cmp > 0;
    case '<':
      return cmp < 0;
    default:
      return cmp === 0;
  }
}

/**
 * Evalúa rangos semver comunes (`>=1.0.0 <2.0.0`, `^1.0.0`, `~1.2.0`, `*` o alternativas con `||`).
 */
export function satisfiesSemverRange(version: string, range: string): boolean {
  if (!parseSemver(version)) return false;
  const trimmed = String(range ?? '').trim();
  if (!trimmed || trimmed === '*') return true;

  const orBranches = trimmed
    .split('||')
    .map((branch) => branch.trim())
    .filter(Boolean);
  if (!orBranches.length) return false;

  return orBranches.some((branch) => {
    const clauses = branch.split(/\s+/).filter(Boolean);
    return (
      clauses.length > 0 &&
      clauses.every((clause) => satisfiesClause(version, clause))
    );
  });
}
