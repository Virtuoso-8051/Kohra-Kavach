/** Small procedural textures used by the film (drawn once on a canvas, shared by every user). */
import * as THREE from 'three';
import { hash01 } from './filmSim';

const made = new Map<string, THREE.CanvasTexture>();

function once(
  key: string,
  w: number,
  h: number,
  draw: (g: CanvasRenderingContext2D, w: number, h: number) => void,
  srgb = true,
): THREE.CanvasTexture {
  let t = made.get(key);
  if (!t) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    if (g) draw(g, w, h);
    t = new THREE.CanvasTexture(c);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    made.set(key, t);
  }
  return t;
}

/** Soft radial light, white with alpha. */
export function glowTexture(): THREE.CanvasTexture {
  return once('glow', 128, 128, (g) => {
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.12, 'rgba(255,255,255,0.86)');
    gr.addColorStop(0.34, 'rgba(255,255,255,0.34)');
    gr.addColorStop(0.65, 'rgba(255,255,255,0.09)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 128, 128);
  });
}

/** Contact shadow: a soft dark rounded rectangle. */
export function shadowTexture(): THREE.CanvasTexture {
  return once('shadow', 128, 256, (g, w, h) => {
    g.filter = 'blur(16px)';
    g.fillStyle = 'rgba(255,255,255,0.95)';
    g.beginPath();
    g.roundRect(30, 38, w - 60, h - 76, 26);
    g.fill();
  });
}

/** Red and white reflective tape for the back of the truck. */
export function stripeTexture(): THREE.CanvasTexture {
  return once('stripe', 256, 16, (g, w, h) => {
    for (let i = 0; i < 8; i++) {
      g.fillStyle = i % 2 === 0 ? '#c9241c' : '#f3f3ee';
      g.fillRect((i * w) / 8, 0, w / 8, h);
    }
  });
}

/** A drifting bank of mist: many soft blobs. */
export function mistTexture(): THREE.CanvasTexture {
  return once('mist', 256, 256, (g) => {
    for (let i = 0; i < 46; i++) {
      const x = 48 + hash01(i * 3 + 1) * 160;
      const y = 78 + hash01(i * 3 + 2) * 100;
      const r = 26 + hash01(i * 3 + 3) * 44;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, 'rgba(255,255,255,0.16)');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
  });
}

/** Fields and verge seen from above: muted winter patchwork. */
export function groundTexture(): THREE.CanvasTexture {
  const t = once('ground', 512, 512, (g, w, h) => {
    g.fillStyle = '#8f9a80';
    g.fillRect(0, 0, w, h);
    const tones = ['#959d86', '#8b947c', '#9e9f8a', '#87907a', '#98977f', '#8d9886'];
    for (let i = 0; i < 26; i++) {
      const x = Math.floor(hash01(i * 7 + 1) * 8) * 64;
      const y = Math.floor(hash01(i * 7 + 2) * 8) * 64;
      g.fillStyle = tones[i % tones.length]!;
      g.fillRect(x, y, 64 * (1 + Math.floor(hash01(i * 7 + 3) * 2)), 64);
      // Furrows.
      g.strokeStyle = 'rgba(60,70,50,0.10)';
      g.lineWidth = 1;
      for (let k = 0; k < 16; k++) {
        g.beginPath();
        g.moveTo(x, y + k * 4 + 2);
        g.lineTo(x + 128, y + k * 4 + 2);
        g.stroke();
      }
    }
    for (let i = 0; i < 6000; i++) {
      const v = 90 + Math.floor(hash01(i * 2 + 5) * 70);
      g.fillStyle = `rgba(${v},${v + 8},${v - 14},0.12)`;
      g.fillRect(hash01(i * 2 + 6) * w, hash01(i * 2 + 9) * h, 2, 2);
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

/** Overhead variable-message sign. */
export function gantryTexture(): THREE.CanvasTexture {
  const t = once('gantry', 1024, 256, (g, w, h) => {
    g.fillStyle = '#0b0d10';
    g.fillRect(0, 0, w, h);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#ffb21e';
    g.font = '700 92px "Archivo Variable", "Segoe UI", Arial, sans-serif';
    g.fillText('FOG · SLOW DOWN', w / 2, 86);
    g.font = '600 64px "Noto Sans Devanagari Variable", "Nirmala UI", sans-serif';
    g.fillText('कोहरा · धीरे चलें', w / 2, 186);
  });
  t.anisotropy = 8;
  return t;
}

/** Kilometre board. */
export function kmTexture(): THREE.CanvasTexture {
  return once('km', 128, 160, (g, w, h) => {
    g.fillStyle = '#1d6b3a';
    g.fillRect(0, 0, w, h);
    g.strokeStyle = '#f4f6f2';
    g.lineWidth = 6;
    g.strokeRect(6, 6, w - 12, h - 12);
    g.fillStyle = '#f4f6f2';
    g.textAlign = 'center';
    g.font = '600 34px "Archivo Variable", Arial, sans-serif';
    g.fillText('km', w / 2, 56);
    g.font = '700 58px "Archivo Variable", Arial, sans-serif';
    g.fillText('112', w / 2, 124);
  });
}

/** Chevrons that run back along the carriageway: the warning wave. */
export function chevronTexture(): THREE.CanvasTexture {
  const t = once('chevron', 256, 256, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    g.lineJoin = 'miter';
    for (let k = 0; k < 2; k++) {
      const y = k * (h / 2);
      g.strokeStyle = `rgba(255,255,255,${k === 0 ? 0.95 : 0.5})`;
      g.lineWidth = 9;
      g.beginPath();
      g.moveTo(10, y + 18);
      g.lineTo(w / 2, y + 96);
      g.lineTo(w - 10, y + 18);
      g.stroke();
    }
  });
  t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** A ring for the pulses around phones and satellites. */
export function ringTexture(): THREE.CanvasTexture {
  return once('ring', 128, 128, (g) => {
    g.strokeStyle = 'rgba(255,255,255,1)';
    g.lineWidth = 7;
    g.beginPath();
    g.arc(64, 64, 54, 0, Math.PI * 2);
    g.stroke();
  });
}

export type PhoneLook = 'idle' | 'sending' | 'alert' | 'off';

/** A phone, front on: dark body, a screen that says what the phone is doing. */
export function phoneTexture(look: PhoneLook): THREE.CanvasTexture {
  return once(`phone-${look}`, 160, 288, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    g.shadowColor = 'rgba(8,20,48,0.45)';
    g.shadowBlur = 14;
    g.shadowOffsetY = 4;
    g.fillStyle = look === 'off' ? '#5d6875' : '#0e1622';
    g.beginPath();
    g.roundRect(18, 14, w - 36, h - 36, 24);
    g.fill();
    g.shadowColor = 'transparent';
    const screen = { idle: '#eaf2ff', sending: '#0e76ff', alert: '#f08c00', off: '#aeb7c1' }[look];
    g.fillStyle = screen;
    g.beginPath();
    g.roundRect(28, 26, w - 56, h - 60, 15);
    g.fill();
    g.fillStyle = look === 'off' ? '#5d6875' : '#0e1622';
    g.beginPath();
    g.roundRect(w / 2 - 16, 31, 32, 8, 4);
    g.fill();
    const cx = w / 2;
    const cy = h / 2 + 2;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    if (look === 'alert') {
      // Warning triangle with an exclamation mark.
      g.fillStyle = '#ffffff';
      g.beginPath();
      g.moveTo(cx, cy - 46);
      g.lineTo(cx + 44, cy + 32);
      g.lineTo(cx - 44, cy + 32);
      g.closePath();
      g.fill();
      g.fillStyle = '#f08c00';
      g.fillRect(cx - 5, cy - 20, 10, 30);
      g.beginPath();
      g.arc(cx, cy + 21, 6, 0, Math.PI * 2);
      g.fill();
    } else if (look === 'sending') {
      // Upload arrow.
      g.strokeStyle = '#ffffff';
      g.lineWidth = 11;
      g.beginPath();
      g.moveTo(cx, cy + 34);
      g.lineTo(cx, cy - 34);
      g.moveTo(cx - 26, cy - 8);
      g.lineTo(cx, cy - 36);
      g.lineTo(cx + 26, cy - 8);
      g.stroke();
    } else if (look === 'idle') {
      // Location pin.
      g.fillStyle = '#0e76ff';
      g.beginPath();
      g.arc(cx, cy - 10, 26, Math.PI, 0);
      g.quadraticCurveTo(cx + 26, cy + 14, cx, cy + 42);
      g.quadraticCurveTo(cx - 26, cy + 14, cx - 26, cy - 10);
      g.fill();
      g.fillStyle = '#eaf2ff';
      g.beginPath();
      g.arc(cx, cy - 10, 10, 0, Math.PI * 2);
      g.fill();
    } else {
      g.strokeStyle = '#5d6875';
      g.lineWidth = 11;
      g.beginPath();
      g.moveTo(cx - 22, cy);
      g.lineTo(cx + 22, cy);
      g.stroke();
    }
  });
}

/** A small satellite glyph. */
export function satelliteTexture(): THREE.CanvasTexture {
  return once('sat', 192, 128, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    g.shadowColor = 'rgba(8,20,48,0.35)';
    g.shadowBlur = 8;
    g.fillStyle = '#2b5ca8';
    g.fillRect(8, 44, 58, 40);
    g.fillRect(w - 66, 44, 58, 40);
    g.strokeStyle = '#dbe7fb';
    g.lineWidth = 2;
    for (let i = 1; i < 4; i++) {
      g.beginPath();
      g.moveTo(8 + i * 14.5, 44);
      g.lineTo(8 + i * 14.5, 84);
      g.moveTo(w - 66 + i * 14.5, 44);
      g.lineTo(w - 66 + i * 14.5, 84);
      g.stroke();
    }
    g.fillStyle = '#eef2f6';
    g.beginPath();
    g.roundRect(70, 36, 52, 56, 8);
    g.fill();
    g.fillStyle = '#0e76ff';
    g.beginPath();
    g.arc(96, 64, 10, 0, Math.PI * 2);
    g.fill();
  });
}
