import * as THREE from 'three';

let tex: THREE.CanvasTexture | null = null;

/** Soft radial light texture shared by every glow sprite. */
export function glowTexture(): THREE.CanvasTexture {
  if (!tex) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    if (g) {
      const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      gr.addColorStop(0, 'rgba(255,255,255,1)');
      gr.addColorStop(0.28, 'rgba(255,255,255,0.5)');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, 64, 64);
    }
    tex = new THREE.CanvasTexture(c);
  }
  return tex;
}
