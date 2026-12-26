'use client';

import { Upload } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { loadProtoUpload, PROTO_UPLOAD_ACCEPT } from '@/features/grpc/lib/protoUpload';
import { grpcMethodType } from '@/features/grpc/lib/uploadedServices';
import { cn } from '@/lib/shared/utils';
import type { GrpcMethodType, GrpcSchemaSnapshot } from '@/types';

interface GrpcProtoUploaderProps {
  /** Label of the uploaded schema persisted on the request, if any. */
  protoFileName: string | null;
  /** Called with the schema snapshot to persist on the request. */
  onSchemaLoaded: (schema: GrpcSchemaSnapshot) => void;
  onServiceChange: (service: string) => void;
  onMethodChange: (method: string) => void;
  onMethodTypeChange: (methodType: GrpcMethodType) => void;
  /** Remove the uploaded schema (offered only while one is loaded). */
  onClear?: () => void;
}

// Non-standard but supported by Chromium (web + Electron): pick a whole folder.
const FOLDER_PICKER_PROPS = { webkitdirectory: '' } as Record<string, string>;

/**
 * Schema upload: one `.proto`, several `.proto` files (imports resolved across
 * them), a whole folder, or a FileDescriptorSet (`.binpb` / `.protoset`).
 * google/protobuf well-known types resolve automatically.
 */
export default function GrpcProtoUploader({
  protoFileName,
  onSchemaLoaded,
  onServiceChange,
  onMethodChange,
  onMethodTypeChange,
  onClear,
}: GrpcProtoUploaderProps) {
  const [confirmClear, setConfirmClear] = useState(false);
  const handleUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    // Reset so re-picking the same file(s) fires onChange again.
    event.target.value = '';
    if (files.length === 0) return;

    try {
      const { schema, services } = await loadProtoUpload(files);
      onSchemaLoaded(schema);

      const firstService = services[0];
      if (!firstService) {
        toast.warning('No services found', {
          description: 'The uploaded schema does not contain any service definitions',
        });
        return;
      }
      onServiceChange(firstService.fullName);
      const firstMethod = firstService.methods[0];
      if (firstMethod) {
        onMethodChange(firstMethod.name);
        onMethodTypeChange(grpcMethodType(firstMethod));
      }
      toast.success('Schema loaded');
    } catch (error) {
      toast.error('Could not read the schema', {
        description: error instanceof Error ? error.message : 'Failed to parse the schema',
      });
    }
  };

  return (
    <div className="relative shrink-0">
      <input
        type="file"
        aria-label="Upload .proto file"
        accept={PROTO_UPLOAD_ACCEPT}
        multiple
        onChange={handleUpload}
        className="hidden"
        id="proto-upload"
      />
      <input
        type="file"
        aria-label="Upload a folder of .proto files"
        {...FOLDER_PICKER_PROPS}
        multiple
        onChange={handleUpload}
        className="hidden"
        id="proto-upload-folder"
      />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            title={protoFileName ?? 'Upload .proto files, a folder or a descriptor set'}
            className="max-w-[180px]"
          >
            <Upload className={cn('hidden', !protoFileName && '@max-[560px]:block')} />
            <span className={cn('truncate', !protoFileName && '@max-[560px]:sr-only')}>
              {protoFileName ?? 'Upload .proto'}
            </span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => document.getElementById('proto-upload')?.click()}>
            Files (.proto, .binpb, .protoset)…
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => document.getElementById('proto-upload-folder')?.click()}
          >
            Folder of .proto files…
          </DropdownMenuItem>
          {protoFileName && onClear && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-destructive" onSelect={() => setConfirmClear(true)}>
                Remove uploaded schema
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title="Remove uploaded schema?"
        description={`${protoFileName ?? 'The uploaded schema'} and its methods are removed from this request. Services loaded from the server stay.`}
        confirmText="Remove schema"
        variant="destructive"
        onConfirm={() => {
          setConfirmClear(false);
          onClear?.();
        }}
      />
    </div>
  );
}
