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

let cloud: THREE.CanvasTexture | null = null;

/** A crisp, soft-edged cloud silhouette (white on top, pale blue underneath) for the IoT Core node. */
export function cloudTexture(): THREE.CanvasTexture {
  if (!cloud) {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 320;
    const g = c.getContext('2d');
    if (g) {
      const blobs: ReadonlyArray<readonly [number, number, number]> = [
        [150, 190, 80],
        [250, 150, 105],
        [360, 185, 85],
        [215, 215, 80],
        [310, 220, 75],
        [100, 220, 52],
        [415, 220, 52],
      ];
      g.shadowColor = 'rgba(40,110,230,0.55)';
      g.shadowBlur = 26;
      const gr = g.createLinearGradient(0, 60, 0, 280);
      gr.addColorStop(0, '#ffffff');
      gr.addColorStop(1, '#bcd9ff');
      g.fillStyle = gr;
      for (const [x, y, r] of blobs) {
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fill();
      }
    }
    cloud = new THREE.CanvasTexture(c);
    cloud.colorSpace = THREE.SRGBColorSpace;
  }
  return cloud;
}
