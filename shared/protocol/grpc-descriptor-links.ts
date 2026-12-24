/**
 * Repair the cross-file references of a reflected FileDescriptorSet.
 *
 * Node servers built on `@grpc/proto-loader` + `@grpc/reflection` regenerate their
 * descriptors with protobufjs, which writes one file per package, leaves every
 * `dependency` list empty and names types relative to the message that uses
 * them (`Line`, `common.Money`). `createFileRegistry` needs dependencies first and
 * fully-qualified names, so every such schema with an import failed to load.
 */
import type {
  DescriptorProto,
  EnumDescriptorProto,
  FieldDescriptorProto,
  FileDescriptorProto,
} from '@bufbuild/protobuf/wkt';
import { WKT_FILES, wellKnownFileProto } from './grpc-proto-compiler';

/** Fully-qualified names (no leading dot) of every message and enum in a file. */
function declaredTypes(fd: FileDescriptorProto): string[] {
  const out: string[] = [];
  const add = (scope: string, messages: DescriptorProto[], enums: EnumDescriptorProto[]) => {
    const prefix = scope ? `${scope}.` : '';
    for (const e of enums) out.push(prefix + e.name);
    for (const m of messages) {
      out.push(prefix + m.name);
      add(prefix + m.name, m.nestedType, m.enumType);
    }
  };
  add(fd.package, fd.messageType, fd.enumType);
  return out;
}

let wellKnownTypes: Map<string, string> | undefined;

/** Well-known type name → the google/protobuf file that declares it. */
function wellKnownFileOf(typeName: string): string | undefined {
  wellKnownTypes ??= new Map(
    Object.keys(WKT_FILES).flatMap((path) => {
      const proto = wellKnownFileProto(path);
      return proto ? declaredTypes(proto).map((name) => [name, path] as const) : [];
    })
  );
  return wellKnownTypes.get(typeName);
}

/** A regenerated copy of the google/protobuf types; the canonical files replace it. */
function isWellKnownCopy(fd: FileDescriptorProto): boolean {
  return (
    fd.package === 'google.protobuf' &&
    !wellKnownFileProto(fd.name) &&
    fd.service.length === 0 &&
    fd.extension.length === 0 &&
    declaredTypes(fd).every((name) => wellKnownFileOf(topLevelOf(name)))
  );
}

/** `google.protobuf.Struct.Fields` → `google.protobuf.Struct` (map-entry names differ per tool). */
const topLevelOf = (name: string): string => name.split('.').slice(0, 3).join('.');

type TypeNameSlot = [read: () => string, write: (name: string) => void, scope: string];

/** Every place in a file that names a message or enum, with the scope it is written in. */
function typeNameSlots(fd: FileDescriptorProto): TypeNameSlot[] {
  const slots: TypeNameSlot[] = [];
  const field = (f: FieldDescriptorProto, scope: string) => {
    if (f.typeName) slots.push([() => f.typeName, (n) => (f.typeName = n), scope]);
    if (f.extendee) slots.push([() => f.extendee, (n) => (f.extendee = n), scope]);
  };
  const message = (m: DescriptorProto, parent: string) => {
    const scope = parent ? `${parent}.${m.name}` : m.name;
    for (const f of [...m.field, ...m.extension]) field(f, scope);
    for (const nested of m.nestedType) message(nested, scope);
  };
  for (const m of fd.messageType) message(m, fd.package);
  for (const f of fd.extension) field(f, fd.package);
  for (const service of fd.service) {
    for (const m of service.method) {
      if (m.inputType) slots.push([() => m.inputType, (n) => (m.inputType = n), fd.package]);
      if (m.outputType) slots.push([() => m.outputType, (n) => (m.outputType = n), fd.package]);
    }
  }
  return slots;
}

/**
 * Qualify relative type names and add the missing `dependency` entries, in
 * place. Returns `files` itself when nothing was wrong, else the files to use:
 * without regenerated google/protobuf copies, plus the canonical files the set
 * refers to. A reference nobody declares is left for the registry to report.
 */
export function linkDescriptorFiles(files: FileDescriptorProto[]): FileDescriptorProto[] {
  const copies = new Set(files.filter(isWellKnownCopy).map((fd) => fd.name));
  const own = files.filter((fd) => !copies.has(fd.name));
  let changed = copies.size > 0;

  const byName = new Map(own.map((fd) => [fd.name, fd]));
  const fileOf = new Map(own.flatMap((fd) => declaredTypes(fd).map((t) => [t, fd.name] as const)));
  const declaringFile = (type: string) => fileOf.get(type) ?? wellKnownFileOf(type);

  /** The innermost enclosing scope wins, as in protobuf name resolution. */
  const qualify = (name: string, scope: string): string | undefined => {
    if (name.startsWith('.')) return name.slice(1);
    const parts = scope ? scope.split('.') : [];
    for (let depth = parts.length; depth >= 0; depth--) {
      const candidate = [...parts.slice(0, depth), name].join('.');
      if (declaringFile(candidate)) return candidate;
    }
    return undefined;
  };

  const importsOf = (fd: FileDescriptorProto): Set<string> => {
    const seen = new Set<string>();
    const queue = [...fd.dependency];
    for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
      if (seen.has(name)) continue;
      seen.add(name);
      queue.push(...((byName.get(name) ?? wellKnownFileProto(name))?.dependency ?? []));
    }
    return seen;
  };

  for (const fd of own) {
    if (fd.dependency.some((dep) => copies.has(dep))) {
      fd.dependency = fd.dependency.filter((dep) => !copies.has(dep));
    }
    let imports = importsOf(fd);
    for (const [read, write, scope] of typeNameSlots(fd)) {
      const type = qualify(read(), scope);
      if (!type) continue;
      if (read() !== `.${type}`) {
        write(`.${type}`);
        changed = true;
      }
      const file = declaringFile(type);
      if (!file || file === fd.name || imports.has(file)) continue;
      fd.dependency.push(file);
      imports = importsOf(fd);
      changed = true;
    }
  }
  if (!changed) return files;

  const wellKnown = new Set(own.flatMap((fd) => [...importsOf(fd)]).filter((n) => !byName.has(n)));
  return [...own, ...[...wellKnown].flatMap((name) => wellKnownFileProto(name) ?? [])];
}
