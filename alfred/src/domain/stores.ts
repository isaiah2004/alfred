// Store adapter contract. A store is any MCP server Alfred can reach; adding one
// means adding an entry to data/stores.json, not writing code.
import { z } from 'zod';

/** Capabilities Alfred uses, mapped to the store's own MCP tool names. */
export const Capability = z.enum(['search', 'get_cart', 'update_cart', 'clear_cart', 'checkout', 'order_status']);
export type Capability = z.infer<typeof Capability>;

export const ToolKindName = z.enum(['read', 'write', 'irreversible']);

export const StoreConfig = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]*$/),
  name: z.string(),
  /** Streamable HTTP MCP endpoint. `{port}` is filled in for local mock stores started by the gateway. */
  url: z.string(),
  /** Name of the environment variable holding the credential; read only by the gateway. */
  tokenEnv: z.string(),
  /** True for mock stores; real stores need --live. */
  mock: z.boolean(),
  /** For mock stores: the module the gateway starts in-process. */
  mockModule: z.string().optional(),
  /** `args` are fixed arguments the gateway adds to that call, such as a delivery address. */
  capabilities: z.partialRecord(Capability, z.object({ tool: z.string(), kind: ToolKindName, args: z.record(z.string(), z.unknown()).optional() })),
});
export type StoreConfig = z.infer<typeof StoreConfig>;

export const StoresFile = z.object({ stores: z.array(StoreConfig).min(1) });

/** Parses data/stores.json content; throws a zod error naming the bad field. */
export function parseStores(json: unknown): StoreConfig[] {
  const stores = StoresFile.parse(json).stores;
  const ids = new Set<string>();
  for (const s of stores) {
    if (ids.has(s.id)) throw new Error(`duplicate store id ${s.id}`);
    ids.add(s.id);
  }
  return stores;
}
