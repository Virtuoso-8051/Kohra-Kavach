import { isRouteErrorResponse, useRouteError } from 'react-router';
import { Button, LinkArrow } from '../components/Button';
import { FogLayer } from '../components/FogLayer';
import { useDocumentTitle } from '../lib/hooks';

function Shell({ code, title, body }: { code: string; title: string; body: string }) {
  return (
    <main
      id="main"
      className="haze relative grid min-h-[80svh] place-items-center overflow-hidden px-5 py-24"
    >
      <FogLayer lamp={false} />
      <div className="relative max-w-xl">
        <p className="label-caps mb-5 text-ink-600">{code}</p>
        <h1 className="display-tight text-[clamp(2.6rem,7vw,5rem)] text-ink-900">{title}</h1>
        <p className="mt-5 text-[18px] leading-relaxed text-ink-600">{body}</p>
        <div className="mt-9 flex flex-wrap items-center gap-6">
          <Button to="/">Back to the start</Button>
          <LinkArrow to="/drive">Try Drive mode</LinkArrow>
        </div>
      </div>
    </main>
  );
}

export function NotFoundPage() {
  useDocumentTitle('Page not found · Kohra Kavach');
  return (
    <Shell
      code="404"
      title="Lost in the fog."
      body="This page does not exist. The road ahead is clear from the start page."
    />
  );
}

export function ErrorPage() {
  const error = useRouteError();
  useDocumentTitle('Something went wrong · Kohra Kavach');
  if (isRouteErrorResponse(error) && error.status === 404) {
    return <NotFoundPage />;
  }
  const detail = error instanceof Error ? error.message : 'Unknown error';
  return (
    <Shell
      code="Error"
      title="Something went wrong."
      body={`The page could not be shown. Reload, or go back to the start. (${detail})`}
    />
  );
}
