/** Parameters & Sources: the whole registry, filterable. Nothing in the simulation is a magic number. */
import { useId, useMemo, useState } from 'react';
import { Badge } from '../../components/Badge';
import { cn } from '../../lib/cn';
import {
  ALL_PARAMS,
  PROVENANCE_KINDS,
  filterParams,
  formatParamValue,
  type ParamFilter,
} from './paramsList';

const KIND_STYLE: Record<string, string> = {
  LITERATURE: 'bg-brand-500/10 text-brand-700 border-brand-500/30',
  REGULATION: 'bg-ink-900/5 text-ink-900 border-ink-900/20',
  PHYSICS: 'bg-safe/10 text-safe-strong border-safe/30',
  ENGINEERING: 'bg-warning/10 text-ink-900 border-warning/40',
  MEASURED: 'bg-lamp-400/20 text-ink-900 border-lamp-400/60',
};

export function ParamsTab({ initialQuery = '' }: { initialQuery?: string }) {
  const id = useId();
  const [filter, setFilter] = useState<ParamFilter>({
    query: initialQuery,
    group: 'all',
    kind: 'ALL',
  });
  const groups = useMemo(() => [...new Set(ALL_PARAMS.map((p) => p.group))], []);
  const rows = useMemo(() => filterParams(ALL_PARAMS, filter), [filter]);
  return (
    <section
      aria-label="Parameters and sources"
      data-testid="params-tab"
      className="rounded-[6px] border border-mist-200 bg-white p-4 shadow-card sm:p-5"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="label-caps text-ink-600">Parameter registry</p>
          <h2 className="mt-1 text-[22px] font-medium tracking-tight text-ink-900">
            Every number in the model, with its source
          </h2>
          <p className="mt-1 max-w-2xl text-[14px] text-ink-600">
            Literature, regulation, physics, our own engineering choices (with the reason) and,
            after the road test, measured values.
          </p>
        </div>
        <Badge kind="SIMULATED" />
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_180px_180px]">
        <div>
          <label htmlFor={`${id}-q`} className="label-caps text-ink-600">
            Filter
          </label>
          <input
            id={`${id}-q`}
            data-testid="params-filter"
            type="search"
            placeholder="reaction, braking, Green 2000, IDM"
            value={filter.query}
            onChange={(e) => setFilter({ ...filter, query: e.currentTarget.value })}
            className="mt-1 min-h-11 w-full rounded-[2px] border border-mist-300 bg-white px-3 text-[15px] text-ink-900"
          />
        </div>
        <div>
          <label htmlFor={`${id}-g`} className="label-caps text-ink-600">
            Group
          </label>
          <select
            id={`${id}-g`}
            data-testid="params-group"
            value={filter.group}
            onChange={(e) => setFilter({ ...filter, group: e.currentTarget.value })}
            className="mt-1 min-h-11 w-full rounded-[2px] border border-mist-300 bg-white px-2 text-[15px] text-ink-900"
          >
            <option value="all">All groups</option>
            {groups.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-k`} className="label-caps text-ink-600">
            Provenance
          </label>
          <select
            id={`${id}-k`}
            data-testid="params-kind"
            value={filter.kind}
            onChange={(e) =>
              setFilter({ ...filter, kind: e.currentTarget.value as ParamFilter['kind'] })
            }
            className="mt-1 min-h-11 w-full rounded-[2px] border border-mist-300 bg-white px-2 text-[15px] text-ink-900"
          >
            <option value="ALL">All kinds</option>
            {PROVENANCE_KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </div>
      </div>

      <p className="mt-3 text-[13px] text-ink-600" role="status" data-testid="params-count">
        {rows.length} of {ALL_PARAMS.length} parameters
      </p>

      <div className="mt-2 max-h-[62dvh] overflow-auto rounded-[2px] border border-mist-200">
        <table className="w-full min-w-[900px] border-collapse text-left text-[13.5px]">
          <thead className="sticky top-0 z-10 bg-mist-100 text-ink-600">
            <tr>
              {['Key', 'Value', 'Unit', 'Description', 'Provenance and reference'].map((h) => (
                <th key={h} scope="col" className="label-caps px-3 py-2.5 font-semibold">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={`${p.group}.${p.key}`} className="border-t border-mist-200 align-top">
                <th
                  scope="row"
                  className="whitespace-nowrap px-3 py-2.5 font-mono text-[12.5px] font-medium text-ink-900"
                >
                  {p.group}.{p.key}
                </th>
                <td className="tabular whitespace-nowrap px-3 py-2.5 font-medium text-ink-900">
                  {formatParamValue(p)}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-ink-600">{p.unit}</td>
                <td className="px-3 py-2.5 text-ink-800">{p.description}</td>
                <td className="px-3 py-2.5">
                  <span
                    className={cn(
                      'label-caps inline-block rounded-[2px] border px-1.5 py-1 leading-none',
                      KIND_STYLE[p.provenance.kind],
                    )}
                  >
                    {p.provenance.kind}
                  </span>{' '}
                  {p.provenance.url ? (
                    <a
                      href={p.provenance.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="text-brand-600 underline underline-offset-2"
                    >
                      {p.provenance.ref}
                    </a>
                  ) : (
                    <span className="text-ink-800">{p.provenance.ref}</span>
                  )}
                  {p.provenance.note && (
                    <p className="mt-1 text-[12.5px] text-ink-600">{p.provenance.note}</p>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-8 text-center text-ink-600">
                  No parameter matches this filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
