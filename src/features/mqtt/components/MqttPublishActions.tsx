import { ArrowLeftRight, Send, X } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface MqttPublishActionsProps {
  isV5: boolean;
  canPublish: boolean;
  /** An MQTT 5 request is waiting for its reply. */
  requestPending: boolean;
  error: string | null;
  onPublish: () => void;
  onRequest: () => void;
  onCancelRequest: () => void;
}

/** Publish / Request row of the composer, with the reason the last one failed. */
export function MqttPublishActions({
  isV5,
  canPublish,
  requestPending,
  error,
  onPublish,
  onRequest,
  onCancelRequest,
}: MqttPublishActionsProps) {
  return (
    <div className="space-y-2">
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2">
        <span id="mqtt-pub-hint" className="sr-only">
          Press Control or Command plus Enter to publish.
        </span>
        <Button onClick={onPublish} disabled={!canPublish}>
          <Send className="h-3.5 w-3.5" /> Publish
        </Button>
        {isV5 &&
          (requestPending ? (
            <Button variant="outline" onClick={onCancelRequest}>
              <X className="h-3.5 w-3.5" /> Cancel request
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={onRequest}
              disabled={!canPublish}
              title="Publish with a response topic + correlation data and wait for the reply"
            >
              <ArrowLeftRight className="h-3.5 w-3.5" /> Request
            </Button>
          ))}
      </div>
    </div>
  );
}
