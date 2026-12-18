/** Every parameter of the registry for the "Parameters & Sources" tab. */
import { listParams, type ParamDef, type ProvenanceKind } from '@kk/core/params';
import { ALERT_PARAMS } from '@kk/core/alert';
import { DETECT_PARAMS } from '@kk/core/detect';
import { FLOW_PARAMS } from '@kk/core/flow';
import { FOG_PARAMS } from '@kk/core/fog';
import { FUSION_PARAMS } from '@kk/core/fusion';
import { GEO_PARAMS } from '@kk/core/geo';
import { SIM_PARAMS, SIM_SCENARIO_PARAMS } from '@kk/core/sim';

export const ALL_PARAMS: readonly ParamDef[] = listParams(
  SIM_PARAMS,
  SIM_SCENARIO_PARAMS,
  ALERT_PARAMS,
  DETECT_PARAMS,
  FUSION_PARAMS,
  FLOW_PARAMS,
  FOG_PARAMS,
  GEO_PARAMS,
);

export const PROVENANCE_KINDS: readonly ProvenanceKind[] = [
  'LITERATURE',
  'REGULATION',
  'PHYSICS',
  'ENGINEERING',
  'MEASURED',
];

export interface ParamFilter {
  readonly query: string;
  readonly group: string;
  readonly kind: ProvenanceKind | 'ALL';
}

/** Case-insensitive match on key, description, reference and note; exact match on group and kind. */
export function filterParams(list: readonly ParamDef[], f: ParamFilter): ParamDef[] {
  const q = f.query.trim().toLowerCase();
  return list.filter((p) => {
    if (f.group !== 'all' && p.group !== f.group) return false;
    if (f.kind !== 'ALL' && p.provenance.kind !== f.kind) return false;
    if (q === '') return true;
    const hay =
      `${p.group}.${p.key} ${p.description} ${p.provenance.ref} ${p.provenance.note ?? ''} ${p.unit}`.toLowerCase();
    return q.split(/\s+/).every((word) => hay.includes(word));
  });
}

export function formatParamValue(p: ParamDef): string {
  if (typeof p.value === 'boolean') return p.value ? 'true' : 'false';
  const v = p.value;
  if (Number.isInteger(v)) return String(v);
  return Number(v.toPrecision(5)).toString();
}
