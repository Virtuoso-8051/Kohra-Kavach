import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { ErrorPage, NotFoundPage } from './routes/ErrorPages';
import { RootLayout } from './routes/RootLayout';

/** Route modules are loaded on demand; the landing page is in the main bundle for a fast first paint. */
const router = createBrowserRouter([
  {
    path: '/',
    Component: RootLayout,
    ErrorBoundary: ErrorPage,
    children: [
      {
        index: true,
        lazy: async () => ({
          Component: (await import('./features/landing/LandingPage')).LandingPage,
        }),
      },
      {
        path: 'drive',
        lazy: async () => ({ Component: (await import('./features/drive/DrivePage')).DrivePage }),
      },
      {
        path: 'diag',
        lazy: async () => ({ Component: (await import('./features/diag/DiagPage')).DiagPage }),
      },
      {
        path: 'control',
        lazy: async () => ({ Component: (await import('./features/control/ControlRoomPage')).default }),
      },
      {
        path: 'lab',
        lazy: async () => ({ Component: (await import('./features/lab/LabPage')).LabPage }),
      },
      {
        path: 'replay',
        lazy: async () => ({ Component: (await import('./routes/Placeholders')).ReplayPage }),
      },
      { path: '*', Component: NotFoundPage },
    ],
  },
]);

export function App() {
  return <RouterProvider router={router} />;
}
