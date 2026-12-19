/**
 * Plays pre-generated voice clips (/voice/{lang}/{id}.mp3, listed in /voice/{lang}/manifest.json)
 * through the Web Audio API: low latency, works offline once the service worker cached the clips.
 * Missing manifests or files are skipped silently. Higher-priority clips interrupt lower ones.
 */
import type { Lang } from '../i18n';

export interface VoiceManifest {
  v: 1;
  lang: Lang;
  voice?: string;
  clips: { id: string; text: string }[];
}

/** Minimal structural validation of a manifest (no extra dependency). */
export function parseVoiceManifest(json: unknown, lang: Lang): VoiceManifest | null {
  if (typeof json !== 'object' || json === null) return null;
  const m = json as Record<string, unknown>;
  if (m.v !== 1 || m.lang !== lang || !Array.isArray(m.clips)) return null;
  const clips: { id: string; text: string }[] = [];
  for (const c of m.clips) {
    if (typeof c !== 'object' || c === null) continue;
    const { id, text } = c as Record<string, unknown>;
    if (typeof id === 'string' && /^[a-z0-9_]{1,64}$/.test(id)) {
      clips.push({ id, text: typeof text === 'string' ? text : '' });
    }
  }
  return { v: 1, lang, ...(typeof m.voice === 'string' ? { voice: m.voice } : {}), clips };
}

export type VoiceStatus = 'locked' | 'loading' | 'ready' | 'unavailable';

export interface PlayRequest {
  ids: readonly string[];
  lang: Lang;
  /** Higher wins. A request with higher priority than the current clip interrupts it. */
  priority: number;
  /** Called once per clip with whether it actually played (for the flight recorder). */
  onResult?: (id: string, played: boolean) => void;
  /**
   * Called when a clip could not be played because it is missing or failed to load (not when it
   * was superseded by a more urgent one): Drive sounds a beep instead, so an alarm is never silent.
   */
  onUnavailable?: (id: string) => void;
}

interface QueueItem {
  id: string;
  lang: Lang;
  priority: number;
  onResult?: ((id: string, played: boolean) => void) | undefined;
  onUnavailable?: ((id: string) => void) | undefined;
}

type FetchLike = (input: string) => Promise<Response>;

export class AudioQueue {
  private ctx: AudioContext | null = null;
  private readonly base: string;
  private readonly fetchImpl: FetchLike;
  private readonly manifests = new Map<Lang, Promise<Set<string> | null>>();
  private readonly buffers = new Map<string, Promise<AudioBuffer | null>>();
  private queue: QueueItem[] = [];
  private current: { source: AudioBufferSourceNode; priority: number } | null = null;
  private pumping = false;
  private pumpToken = 0;
  private statusValue: VoiceStatus = 'locked';
  private readonly listeners = new Set<(status: VoiceStatus) => void>();

  constructor(base = '/voice', fetchImpl: FetchLike = (input) => fetch(input)) {
    this.base = base;
    this.fetchImpl = fetchImpl;
  }

  get status(): VoiceStatus {
    return this.statusValue;
  }

  onStatus(listener: (status: VoiceStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Call from a user gesture (e.g. the Start button): browsers only allow audio after one. */
  async unlock(lang: Lang): Promise<void> {
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) {
        this.setStatus('unavailable');
        return;
      }
      this.ctx = new Ctor();
      // One silent sample unlocks output on iOS.
      const silent = this.ctx.createBuffer(1, 1, 22_050);
      const src = this.ctx.createBufferSource();
      src.buffer = silent;
      src.connect(this.ctx.destination);
      src.start(0);
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => undefined);
    await this.prepare(lang);
  }

  /** Load the manifest for a language; status becomes 'ready' or 'unavailable'. */
  async prepare(lang: Lang): Promise<boolean> {
    if (this.statusValue !== 'ready') this.setStatus('loading');
    const ids = await this.manifest(lang);
    const ok = ids !== null && ids.size > 0;
    this.setStatus(ok ? 'ready' : 'unavailable');
    return ok;
  }

  play(request: PlayRequest): void {
    if (request.ids.length === 0) return;
    if (!this.ctx) {
      for (const id of request.ids) {
        request.onResult?.(id, false);
        request.onUnavailable?.(id);
      }
      return;
    }
    // A context suspended by the browser (screen off, another app took audio) resumes here; the
    // page was unlocked by a tap earlier, so no new gesture is needed.
    if (this.ctx.state !== 'running') void this.ctx.resume().catch(() => undefined);
    if (this.current && request.priority > this.current.priority) this.interrupt();
    // Drop queued clips of lower priority: they are stale once a more urgent message exists.
    const dropped = this.queue.filter((q) => q.priority < request.priority);
    this.queue = this.queue.filter((q) => q.priority >= request.priority);
    for (const d of dropped) d.onResult?.(d.id, false);
    for (const id of request.ids) {
      this.queue.push({
        id,
        lang: request.lang,
        priority: request.priority,
        onResult: request.onResult,
        onUnavailable: request.onUnavailable,
      });
    }
    void this.pump();
  }

  stop(): void {
    for (const q of this.queue) q.onResult?.(q.id, false);
    this.queue = [];
    this.interrupt();
  }

  dispose(): void {
    this.stop();
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
    this.setStatus('locked');
  }

  /** Stops the current clip and invalidates any pump still waiting for a clip to load. */
  private interrupt(): void {
    const cur = this.current;
    this.current = null;
    if (cur) {
      cur.source.onended = null;
      try {
        cur.source.stop();
      } catch {
        /* already stopped */
      }
    }
    this.pumpToken++;
    this.pumping = false;
  }

  private async pump(): Promise<void> {
    if (this.pumping || this.current) return;
    this.pumping = true;
    const token = ++this.pumpToken;
    try {
      while (this.queue.length > 0 && !this.current) {
        const item = this.queue.shift();
        if (!item) break;
        const buffer = await this.buffer(item.lang, item.id);
        if (token !== this.pumpToken) {
          // Superseded by a more urgent request while loading: this clip is stale.
          item.onResult?.(item.id, false);
          return;
        }
        const ctx = this.ctx;
        if (!buffer || !ctx) {
          item.onResult?.(item.id, false);
          item.onUnavailable?.(item.id);
          continue;
        }
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        this.current = { source, priority: item.priority };
        source.onended = () => {
          if (this.current?.source !== source) return;
          this.current = null;
          void this.pump();
        };
        source.start();
        item.onResult?.(item.id, true);
      }
    } finally {
      if (token === this.pumpToken) this.pumping = false;
    }
  }

  /**
   * Fetch and decode clips ahead of time (call after unlock): the first alarm must not wait for the
   * network, which may be gone exactly then.
   */
  async preload(lang: Lang, ids: readonly string[]): Promise<number> {
    const got = await Promise.all(ids.map((id) => this.buffer(lang, id)));
    return got.filter((b) => b !== null).length;
  }

  private manifest(lang: Lang): Promise<Set<string> | null> {
    let p = this.manifests.get(lang);
    if (!p) {
      const req = this.fetchImpl(`${this.base}/${lang}/manifest.json`)
        .then(async (res) => {
          if (!res.ok || (res.headers.get('content-type') ?? '').includes('text/html')) return null;
          const m = parseVoiceManifest(await res.json(), lang);
          return m ? new Set(m.clips.map((c) => c.id)) : null;
        })
        .catch(() => null);
      // A failed load (offline for a moment) is retried on the next call, never cached for good.
      void req.then((ids) => {
        if (ids === null && this.manifests.get(lang) === req) this.manifests.delete(lang);
      });
      p = req;
      this.manifests.set(lang, p);
    }
    return p;
  }

  private async buffer(lang: Lang, id: string): Promise<AudioBuffer | null> {
    const ids = await this.manifest(lang);
    if (!ids?.has(id) || !this.ctx) return null;
    const key = `${lang}/${id}`;
    let p = this.buffers.get(key);
    if (!p) {
      const ctx = this.ctx;
      const req = this.fetchImpl(`${this.base}/${lang}/${id}.mp3`)
        .then(async (res) => (res.ok ? ctx.decodeAudioData(await res.arrayBuffer()) : null))
        .catch(() => null);
      // As above: a clip that failed to load is fetched again next time it is needed.
      void req.then((b) => {
        if (b === null && this.buffers.get(key) === req) this.buffers.delete(key);
      });
      p = req;
      this.buffers.set(key, p);
    }
    return p;
  }

  private setStatus(status: VoiceStatus): void {
    if (status === this.statusValue) return;
    this.statusValue = status;
    for (const l of [...this.listeners]) l(status);
  }
}
