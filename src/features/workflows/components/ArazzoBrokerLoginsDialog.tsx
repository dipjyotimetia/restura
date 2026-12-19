'use client';

import { type ArazzoBrokerServer, listBrokerServers } from '@shared/arazzo/broker-login';
import { errorText } from '@shared/arazzo/document';
import { KeyRound } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { type ArazzoStoredDocument, useArazzoWorkflowStore } from '@/store/useArazzoWorkflowStore';
import {
  brokerServerUsesTls,
  removeArazzoBrokerLogins,
  saveArazzoBrokerLogin,
} from '../lib/arazzoBrokerLogins';
import { type BrokerLoginDraft, BrokerLoginRow, brokerLoginDraft } from './BrokerLoginRow';

/**
 * Desktop only: a login per AsyncAPI broker server of a document. Kafka logins
 * use SASL (PLAIN, SCRAM, an OAuth bearer token, AWS MSK IAM with a named AWS
 * profile) and, on TLS servers, a client certificate and custom CA; MQTT
 * logins a user name and password plus the same TLS files. Passwords, tokens
 * and key passphrases go straight to the main-process secret store and are
 * never shown again; an empty field keeps the stored one.
 */
export function ArazzoBrokerLoginsDialog({
  stored,
  onClose,
}: {
  stored: ArazzoStoredDocument;
  onClose: () => void;
}) {
  const servers = useMemo(() => listBrokerServers(stored.sources), [stored.sources]);
  const setBrokerLogin = useArazzoWorkflowStore((state) => state.setBrokerLogin);
  const [drafts, setDrafts] = useState<Record<string, BrokerLoginDraft>>(() => {
    const out: Record<string, BrokerLoginDraft> = {};
    for (const server of servers) {
      out[server.key] = brokerLoginDraft(server.protocol, stored.brokerLogins?.[server.key]);
    }
    return out;
  });
  const [busy, setBusy] = useState(false);

  const update = (key: string, patch: Partial<BrokerLoginDraft>) =>
    setDrafts((current) => ({
      ...current,
      [key]: { ...(current[key] as BrokerLoginDraft), ...patch },
    }));

  const save = async (server: ArazzoBrokerServer) => {
    setBusy(true);
    try {
      const login = await saveArazzoBrokerLogin(
        stored,
        server,
        drafts[server.key] as BrokerLoginDraft
      );
      setBrokerLogin(stored.id, server.key, login);
      update(server.key, { password: '', tlsPassphrase: '' });
      toast.success(`Saved the login for ${server.key}`);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (server: ArazzoBrokerServer) => {
    setBusy(true);
    try {
      await removeArazzoBrokerLogins(stored, server.key);
      setBrokerLogin(stored.id, server.key, undefined);
      update(server.key, brokerLoginDraft(server.protocol, undefined));
      toast.success(`Removed the login for ${server.key}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader icon={KeyRound}>
          <DialogTitle>Broker logins</DialogTitle>
          <DialogDescription>
            Kafka and MQTT logins for this document's brokers. Passwords, tokens and key passphrases
            are kept in the app's secret store and never shown again; leave a field empty to keep
            the saved one.
          </DialogDescription>
        </DialogHeader>
        {servers.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            This document's AsyncAPI sources declare no Kafka or MQTT servers.
          </p>
        ) : (
          <ul className="max-h-[28rem] space-y-3 overflow-auto text-sm">
            {servers.map((server) => (
              <BrokerLoginRow
                key={server.key}
                server={server}
                secure={brokerServerUsesTls(stored.sources, server)}
                draft={drafts[server.key] as BrokerLoginDraft}
                saved={stored.brokerLogins?.[server.key]}
                busy={busy}
                onChange={(patch) => update(server.key, patch)}
                onSave={() => void save(server)}
                onRemove={() => void remove(server)}
              />
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
