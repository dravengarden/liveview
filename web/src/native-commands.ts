// The Tauri commands of the native host protocol v1 (native-host.ts). They are a
// module of their own because the shell's Frames tap the haptics through them,
// and a Frame must not reach the network behind the host's routes.

export const HOST_CMD_APP_VERSION = "plugin:app|version";
export const HOST_CMD_OPEN_URL = "plugin:opener|open_url";
export const HOST_CMD_HAPTIC_IMPACT = "plugin:haptics|impact_feedback";
export const HOST_CMD_HAPTIC_NOTIFICATION =
  "plugin:haptics|notification_feedback";
export const HOST_CMD_HAPTIC_SELECTION = "plugin:haptics|selection_feedback";
export const HOST_CMD_HAPTIC_VIBRATE = "plugin:haptics|vibrate";

export const HOST_PROTOCOL_V1_TAURI_COMMANDS = [
  HOST_CMD_APP_VERSION,
  HOST_CMD_OPEN_URL,
  HOST_CMD_HAPTIC_IMPACT,
  HOST_CMD_HAPTIC_NOTIFICATION,
  HOST_CMD_HAPTIC_SELECTION,
  HOST_CMD_HAPTIC_VIBRATE,
] as const;

interface TauriInternals {
  readonly invoke?: (cmd: string, args?: unknown) => Promise<unknown>;
}

const TAURI_INTERNALS_KEY = "__TAURI_INTERNALS__";

function tauriInvokeFn():
  | ((cmd: string, args?: unknown) => Promise<unknown>)
  | null {
  try {
    const internals = (globalThis as Record<string, unknown>)[
      TAURI_INTERNALS_KEY
    ] as TauriInternals | undefined;
    const invoke = internals?.invoke;
    return typeof invoke === "function" ? invoke : null;
  } catch {
    return null;
  }
}

/** Fire-and-forget Tauri invoke. Returns true if the IPC bridge exists so the
 *  caller can skip web fallbacks; plugin rejection is swallowed. */
export function invokeHost(command: string, args?: unknown): boolean {
  const invoke = tauriInvokeFn();
  if (!invoke) return false;
  void (async (): Promise<void> => {
    try {
      await invoke(command, args);
    } catch {
      // plugin or permission missing in the native build — silent
    }
  })();
  return true;
}

export async function hostAppVersion(): Promise<string | null> {
  const invoke = tauriInvokeFn();
  if (!invoke) return null;
  try {
    const version = await invoke(HOST_CMD_APP_VERSION);
    return typeof version === "string" ? version : null;
  } catch {
    return null;
  }
}

export async function hostOpenUrl(url: string): Promise<boolean> {
  const invoke = tauriInvokeFn();
  if (!invoke) return false;
  try {
    await invoke(HOST_CMD_OPEN_URL, { url });
    return true;
  } catch {
    return false;
  }
}
