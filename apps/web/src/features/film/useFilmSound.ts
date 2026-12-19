/**
 * The film's sound: one mixed track per language (narration, the phone's own voice, effects, a
 * quiet bed), built by scripts/build-film-audio.ts. While the track is audible it is the film's
 * master clock, so picture and sound cannot drift, whatever the frame rate.
 *
 * Browsers refuse to start sound without a user gesture. When that happens the film still plays,
 * silently, and `blocked` is true so the player can offer a "Tap for sound" button.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Lang } from '../../lib/i18n';
import type { FilmClock } from './frame';
import { FILM_END_S } from './timeline';

const PREF_KEY = 'kk.film.sound';

function readPref(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) !== 'off';
  } catch {
    return true;
  }
}

export const filmTrackUrl = (lang: Lang): string => `/film/audio/film-${lang}.mp3`;

export interface FilmSound {
  /** The viewer wants sound (remembered). */
  on: boolean;
  /** Sound is wanted but the browser has not allowed it yet. */
  blocked: boolean;
  /** Start or resume the track at the film's current time. */
  play: () => void;
  pause: () => void;
  /** Move the track to a film time (after a seek or a replay). */
  seek: (t: number) => void;
  toggle: () => void;
  /** Called from a click: lifts the browser's block and joins the film where it is. */
  unblock: () => void;
}

export function useFilmSound(clock: FilmClock, lang: Lang, enabled: boolean): FilmSound {
  const [on, setOn] = useState(readPref);
  const [blocked, setBlocked] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);
  const wanted = useRef(on);
  wanted.current = on;

  // One audio element, created when the film is near the viewport, re-pointed when the language changes.
  useEffect(() => {
    if (!enabled || typeof Audio === 'undefined') return;
    const a = audio.current ?? new Audio();
    audio.current = a;
    const wasRunning = !a.paused;
    a.preload = 'auto';
    a.src = filmTrackUrl(lang);
    if (wasRunning) {
      const resume = () => {
        a.currentTime = Math.min(clock.t, FILM_END_S - 0.05);
        void a.play().catch(() => setBlocked(true));
      };
      a.addEventListener('loadedmetadata', resume, { once: true });
    }
  }, [enabled, lang, clock]);

  useEffect(() => {
    // The scene reads the track's time through the clock while it is really playing.
    clock.audioTime = () => {
      const a = audio.current;
      if (!a || a.paused || a.ended || a.seeking || a.readyState < 2) return null;
      return a.currentTime;
    };
    return () => {
      clock.audioTime = null;
      audio.current?.pause();
    };
  }, [clock]);

  const start = useCallback(() => {
    const a = audio.current;
    if (!a || !wanted.current || clock.t >= FILM_END_S - 0.05) return;
    try {
      a.currentTime = clock.t;
    } catch {
      /* not seekable yet: it starts from wherever it is and the scene follows */
    }
    void a
      .play()
      .then(() => setBlocked(false))
      .catch((e: unknown) => {
        if ((e as { name?: string })?.name === 'NotAllowedError') setBlocked(true);
      });
  }, [clock]);

  const pause = useCallback(() => audio.current?.pause(), []);

  const seek = useCallback((t: number) => {
    const a = audio.current;
    if (!a) return;
    try {
      a.currentTime = Math.min(Math.max(0, t), FILM_END_S - 0.02);
    } catch {
      /* metadata not loaded yet */
    }
  }, []);

  const toggle = useCallback(() => {
    const next = !wanted.current;
    wanted.current = next;
    setOn(next);
    try {
      localStorage.setItem(PREF_KEY, next ? 'on' : 'off');
    } catch {
      /* storage unavailable: the choice lasts for this visit */
    }
    if (!next) {
      audio.current?.pause();
      setBlocked(false);
    } else if (clock.playing) start();
  }, [clock, start]);

  const unblock = useCallback(() => {
    if (clock.playing) start();
    else setBlocked(false);
  }, [clock, start]);

  return { on, blocked, play: start, pause, seek, toggle, unblock };
}
