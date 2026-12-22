export interface PluginCliContext {
  pluginId: string;
  args: string[];
  api: {
    settingsPath: string;
    resolve(path: string): string;
    config: {
      get(key: string): unknown;
      set(key: string, value: unknown): void;
    };
  };
}
