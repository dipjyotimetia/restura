// The one Buffer of the sandbox: the global that the require() shim loads on
// first use (shared/scripts/sandbox-libraries/index.ts), so a value made by a
// script is a Buffer to every library too.
module.exports = {
  get Buffer() {
    return globalThis.Buffer;
  },
};
