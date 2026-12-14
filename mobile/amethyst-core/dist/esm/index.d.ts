export interface AmethystCorePlugin {
  call(options: { method: string; args: string }): Promise<{ result: string }>;
}
export declare const AmethystCore: AmethystCorePlugin;
