/** Dev-only page (served by `vite` at /src/features/control/dev/harness.html): mounts the Control Room without the router. */
import '@fontsource-variable/archivo/wdth.css';
import '../../../styles/index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ControlRoomPage } from '../ControlRoomPage';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ControlRoomPage />
  </StrictMode>,
);
