/** The host keys its own copy by document revision and scope block id. */
export interface ControlStore {
  load(block: string): Readonly<Record<string, unknown>> | undefined;
  save(block: string, values: Readonly<Record<string, number | string | boolean>>): void;
}
