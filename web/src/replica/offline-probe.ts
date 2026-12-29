let offlineProbe = (): boolean =>
  typeof navigator !== "undefined" && navigator.onLine === false;

export function setReplicaOfflineProbe(probe: () => boolean): void {
  offlineProbe = probe;
}

/** Whether asking the network is pointless. */
export function replicaIsOffline(): boolean {
  return offlineProbe();
}
