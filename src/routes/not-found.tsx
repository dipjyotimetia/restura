import { ArrowLeft, Home } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Floater } from '@/components/ui/spatial';

export default function NotFound() {
  const { pathname } = useLocation();
  const canGoBack = window.history.length > 1;
  return (
    <div className="flex min-h-full flex-1 items-center justify-center p-4">
      <Floater radius="window" className="w-full max-w-md space-y-6 p-8 text-center">
        <div>
          <span className="block font-mono text-6xl font-semibold leading-none tracking-tight text-sp-text">
            <span aria-hidden="true">404</span>
            <span className="sr-only">Error 404</span>
          </span>
        </div>

        <div className="space-y-2">
          <p className="text-sp-16 font-semibold text-sp-text">This endpoint doesn&apos;t exist.</p>
          <p className="text-sp-12-5 leading-relaxed text-sp-muted break-words">
            Nothing lives at <code className="font-mono break-all">{pathname}</code>. Restura is a
            single workspace, so your requests are one click away.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-2 justify-center">
          <Button asChild variant="outline" size="sm" className="gap-2">
            <Link to="/">
              <Home className="h-3.5 w-3.5" />
              Open workspace
            </Link>
          </Button>
          {canGoBack && (
            <Button
              variant="outline"
              size="sm"
              className="gap-2"
              onClick={() => window.history.back()}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Go Back
            </Button>
          )}
        </div>
      </Floater>
    </div>
  );
}
