/**
 * Parameter registry: every threshold and constant used by the algorithms is declared here or in a
 * module's `params.ts` via `defineParams`, with its unit, valid range and provenance. Nothing in the
 * algorithms is a magic number, and the UI can show "why" for every alert.
 */

export type ParamGroup = 'geo' | 'detect' | 'alert' | 'fusion' | 'flow' | 'fog' | 'sim' | 'net';

/**
 * Where a value comes from:
 * - LITERATURE: a published paper or report (cite it)
 * - REGULATION: a law, notification or official convention (e.g. IMD fog categories)
 * - PHYSICS: derived from physical law or another parameter
 * - ENGINEERING: a tuning choice we made; `note` must say why
 * - MEASURED: calibrated from our own recorded tests (replaces ENGINEERING values over time)
 */
export type ProvenanceKind = 'LITERATURE' | 'REGULATION' | 'PHYSICS' | 'ENGINEERING' | 'MEASURED';

export interface Provenance {
  readonly kind: ProvenanceKind;
  /** Human-readable reference, e.g. "Green (2000), Transportation Human Factors 2(3)". */
  readonly ref: string;
  readonly url?: string;
  readonly note?: string;
}

export type ParamValue = number | boolean;

export interface ParamSpec<V extends ParamValue = ParamValue> {
  readonly value: V;
  /** SI unit or "1" for dimensionless, "bool" for flags. */
  readonly unit: string;
  readonly description: string;
  readonly range?: readonly [min: number, max: number];
  readonly provenance: Provenance;
}

export interface ParamDef<V extends ParamValue = ParamValue> extends ParamSpec<V> {
  readonly key: string;
  readonly group: ParamGroup;
}

export type ParamSpecs = Readonly<Record<string, ParamSpec>>;

/** Widen literal value types: a spec with value 1.5 yields a `number` parameter. */
type Widen<V> = V extends number ? number : V extends boolean ? boolean : never;

export type ParamDefsOf<S extends ParamSpecs> = {
  readonly [K in keyof S & string]: ParamDef<Widen<S[K]['value']>>;
};

export type ParamValuesOf<D extends Readonly<Record<string, ParamDef>>> = {
  readonly [K in keyof D]: Widen<D[K]['value']>;
};

function checkValue(fullKey: string, spec: ParamSpec, value: ParamValue): void {
  if (typeof value !== typeof spec.value) {
    throw new Error(`parameter ${fullKey}: expected ${typeof spec.value}, got ${typeof value}`);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`parameter ${fullKey}: value must be finite`);
    if (spec.range) {
      const [min, max] = spec.range;
      if (min > max) throw new Error(`parameter ${fullKey}: invalid range [${min}, ${max}]`);
      if (value < min || value > max) {
        throw new Error(`parameter ${fullKey}: ${value} outside [${min}, ${max}] ${spec.unit}`);
      }
    }
  }
}

/** Declare a group of parameters. Validates values against their ranges at module load. */
export function defineParams<const S extends ParamSpecs>(group: ParamGroup, specs: S): ParamDefsOf<S> {
  const out: Record<string, ParamDef> = {};
  for (const [key, spec] of Object.entries(specs)) {
    if (!/^[a-z][A-Za-z0-9]*$/.test(key)) throw new Error(`parameter key must be camelCase: ${key}`);
    checkValue(`${group}.${key}`, spec, spec.value);
    if (spec.provenance.kind === 'ENGINEERING' && !spec.provenance.note) {
      throw new Error(`parameter ${group}.${key}: ENGINEERING values need a note explaining the choice`);
    }
    out[key] = { ...spec, key, group };
  }
  return Object.freeze(out) as ParamDefsOf<S>;
}

/**
 * Resolve the effective values of a parameter group, applying overrides (e.g. demo mode).
 * Unknown keys, wrong types and out-of-range overrides throw, so a typo can never pass silently.
 */
export function valuesOf<D extends Readonly<Record<string, ParamDef>>>(
  defs: D,
  overrides: Partial<ParamValuesOf<D>> = {},
): ParamValuesOf<D> {
  const out: Record<string, ParamValue> = {};
  const ov = overrides as Readonly<Record<string, ParamValue | undefined>>;
  for (const key of Object.keys(ov)) {
    if (!(key in defs)) throw new Error(`unknown parameter override: ${key}`);
  }
  for (const [key, def] of Object.entries(defs)) {
    const value = ov[key] ?? def.value;
    checkValue(`${def.group}.${key}`, def, value);
    out[key] = value;
  }
  return Object.freeze(out) as ParamValuesOf<D>;
}

/** Flatten parameter groups into one list, e.g. for the "Parameters & Sources" page. */
export function listParams(...groups: ReadonlyArray<Readonly<Record<string, ParamDef>>>): ParamDef[] {
  const seen = new Set<string>();
  const out: ParamDef[] = [];
  for (const g of groups) {
    for (const def of Object.values(g)) {
      const full = `${def.group}.${def.key}`;
      if (seen.has(full)) throw new Error(`duplicate parameter ${full}`);
      seen.add(full);
      out.push(def);
    }
  }
  return out;
}
