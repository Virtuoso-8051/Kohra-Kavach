/**
 * MQTT topic-filter matching ('+' one level, '#' the rest, including the parent level).
 * Wildcards at the first level never match topics starting with '$' (MQTT spec 4.7.2).
 */
export function topicMatchesFilter(filter: string, topic: string): boolean {
  if (filter === topic) return true;
  const f = filter.split('/');
  const t = topic.split('/');
  if (topic.startsWith('$') && (f[0] === '+' || f[0] === '#')) return false;
  for (let i = 0; i < f.length; i++) {
    const seg = f[i];
    if (seg === '#') return i === f.length - 1;
    if (i >= t.length) return false;
    if (seg !== '+' && seg !== t[i]) return false;
  }
  return f.length === t.length;
}
