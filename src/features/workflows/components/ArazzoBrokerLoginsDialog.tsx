'use client';

import { KAFKA_SASL_MECHANISMS, listBrokerServers } from '@shared/arazzo/broker-login';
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
import { removeArazzoBrokerLogins, saveArazzoBrokerLogin } from '../lib/arazzoBrokerLogins';

interface Draft {
  username: string;
  mechanism: string;
  password: string;
}

/**
 * Desktop only: a user name (and Kafka SASL mechanism) per AsyncAPI broker
 * server of a document. Passwords go straight to the main-process secret
 * store and are never shown again; an empty password keeps the stored one.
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
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => {
    const out: Record<string, Draft> = {};
    for (const server of servers) {
      const saved = stored.brokerLogins?.[server.key];
      out[server.key] = {
        username: saved?.username ?? '',
        mechanism: saved?.mechanism ?? 'PLAIN',
        password: '',
      };
    }
    return out;
  });
  const [busy, setBusy] = useState(false);

  const update = (key: string, patch: Partial<Draft>) =>
    setDrafts((current) => ({ ...current, [key]: { ...(current[key] as Draft), ...patch } }));

  const save = async (key: string, protocol: 'kafka' | 'mqtt') => {
    const draft = drafts[key] as Draft;
    setBusy(true);
    try {
      const login = await saveArazzoBrokerLogin(stored, key, {
        username: draft.username,
        ...(protocol === 'kafka' ? { mechanism: draft.mechanism } : {}),
        password: draft.password,
      });
      setBrokerLogin(stored.id, key, login);
      update(key, { password: '' });
      toast.success(`Saved the login for ${key}`);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (key: string) => {
    setBusy(true);
    try {
      await removeArazzoBrokerLogins(stored, key);
      setBrokerLogin(stored.id, key, undefined);
      update(key, { username: '', password: '' });
      toast.success(`Removed the login for ${key}`);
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
            Kafka SASL and MQTT logins for this document's brokers. Passwords are kept in the app's
            secret store and never shown again; leave the password empty to keep the saved one.
          </DialogDescription>
        </DialogHeader>
        {servers.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            This document's AsyncAPI sources declare no Kafka or MQTT servers.
          </p>
        ) : (
          <ul className="max-h-[28rem] space-y-3 overflow-auto text-sm">
            {servers.map((server) => {
              const draft = drafts[server.key] as Draft;
              const saved = stored.brokerLogins?.[server.key];
              const id = `arazzo-login-${server.key}`;
              return (
                <li key={server.key} className="space-y-2 rounded border p-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-medium">{server.key}</span>
                    <span className="text-xs text-muted-foreground">
                      {server.protocol.toUpperCase()} · {server.host}
                      {server.requiresAuth ? ' · requires a login' : ''}
                      {saved ? ` · saved${saved.hasPassword ? ' with password' : ''}` : ''}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <label className="block" htmlFor={`${id}-user`}>
                      <span className="mb-1 block text-xs">User name</span>
                      <input
                        id={`${id}-user`}
                        className="w-full rounded border bg-background p-1.5"
                        autoComplete="off"
                        value={draft.username}
                        onChange={(event) => update(server.key, { username: event.target.value })}
                      />
                    </label>
                    <label className="block" htmlFor={`${id}-password`}>
                      <span className="mb-1 block text-xs">Password</span>
                      <input
                        id={`${id}-password`}
                        type="password"
                        className="w-full rounded border bg-background p-1.5"
                        autoComplete="new-password"
                        placeholder={saved?.hasPassword ? 'Saved' : ''}
                        value={draft.password}
                        onChange={(event) => update(server.key, { password: event.target.value })}
                      />
                    </label>
                    {server.protocol === 'kafka' ? (
                      <label className="block" htmlFor={`${id}-mechanism`}>
                        <span className="mb-1 block text-xs">SASL mechanism</span>
                        <select
                          id={`${id}-mechanism`}
                          className="w-full rounded border bg-background p-1.5"
                          value={draft.mechanism}
                          onChange={(event) =>
                            update(server.key, { mechanism: event.target.value })
                          }
                        >
                          {KAFKA_SASL_MECHANISMS.map((mechanism) => (
                            <option key={mechanism} value={mechanism}>
                              {mechanism}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </div>
                  <div className="flex justify-end gap-2">
                    {saved ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => void remove(server.key)}
                      >
                        Remove
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      disabled={busy || !draft.username.trim()}
                      onClick={() => void save(server.key, server.protocol)}
                    >
                      Save login
                    </Button>
                  </div>
                </li>
              );
            })}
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
