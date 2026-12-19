/** Map legend: vehicle states, real vs virtual, hazard and warning wave. */
export function MapLegend() {
  const states: Array<[string, string]> = [
    ['#16a34a', 'Moving'],
    ['#f59e0b', 'Warned'],
    ['#ea580c', 'Braking'],
    ['#dc2626', 'Stopped'],
  ];
  return (
    <div className="kk-legend" aria-label="Map legend" data-testid="legend">
      <ul className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
        <li className="flex items-center gap-1.5 font-semibold">
          <span aria-hidden className="kk-swatch-real" /> real phones
        </li>
        <li className="flex items-center gap-1.5 font-semibold">
          <span aria-hidden className="kk-swatch-virtual" /> Ghost Fleet virtual vehicles
        </li>
      </ul>
      <ul className="mt-1 flex flex-wrap items-center gap-x-3.5 gap-y-1">
        {states.map(([c, l]) => (
          <li key={l} className="flex items-center gap-1.5">
            <span
              aria-hidden
              className="size-2.5 rounded-full"
              style={{ background: c, boxShadow: `0 0 8px ${c}` }}
            />
            {l}
          </li>
        ))}
        <li className="flex items-center gap-1.5">
          <span
            aria-hidden
            className="h-1.5 w-5 rounded-full"
            style={{ background: 'linear-gradient(90deg, #ffd678, #ff8c00)' }}
          />
          Warning wave
        </li>
      </ul>
    </div>
  );
}
