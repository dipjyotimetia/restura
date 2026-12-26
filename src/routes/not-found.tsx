import { Link, useLocation } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Floater } from '@/components/ui/spatial';

export default function NotFound() {
  const { pathname } = useLocation();
  const canGoBack = window.history.length > 1;
  return (
    <div className="flex min-h-full flex-1 items-center justify-center p-4">
      <Floater radius="window" className="w-full max-w-md space-y-6 p-8 text-center">
        <div className="space-y-2">
          <h1 className="text-sp-16 font-semibold text-sp-text">Page not found</h1>
          <p className="text-sp-12-5 text-sp-muted break-words">
            Restura has no page at <code className="font-mono break-all">{pathname}</code>.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-2 justify-center">
          <Button asChild size="sm">
            <Link to="/">Open workspace</Link>
          </Button>
          {canGoBack && (
            <Button variant="outline" size="sm" onClick={() => window.history.back()}>
              Go back
            </Button>
          )}
        </div>
      </Floater>
    </div>
  );
}
