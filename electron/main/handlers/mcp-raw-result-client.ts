import { Client, type ClientOptions } from '@modelcontextprotocol/client';

/**
 * The SDK checks a tool's result against its `outputSchema` and throws the
 * result away on a mismatch, which then reads as a protocol error. Restura
 * shows the result and flags the mismatch beside it (`validateToolOutput`), so
 * here every schema passes and a missing `structuredContent` is let through.
 */
export class RawResultClient extends Client {
  private readonly toolResults = new WeakMap<object, unknown>();

  // Loosely typed: it only passes the overloaded call on.
  override async request(request: never, ...rest: never[]): Promise<never> {
    const send = super.request as (...args: unknown[]) => Promise<unknown>;
    const result = await send.call(this, request, ...rest);
    const { method, params } = request as { method: string; params?: object };
    if (method === 'tools/call' && params) this.toolResults.set(params, result);
    return result as never;
  }

  async callToolRaw(...args: Parameters<Client['callTool']>): Promise<unknown> {
    try {
      return await this.callTool(...args);
    } catch (error) {
      // Once the server has answered, only the SDK's own check can fail.
      const answer = this.toolResults.get(args[0]);
      if (answer === undefined) throw error;
      return answer;
    }
  }
}

/** Accepts any output, without compiling the server's schema. */
export const ANY_OUTPUT_SCHEMA: NonNullable<ClientOptions['jsonSchemaValidator']> = {
  getValidator: () => (input) => ({ valid: true, data: input as never, errorMessage: undefined }),
};
