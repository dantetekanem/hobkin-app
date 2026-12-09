/** An identifier for this exact private coordinator/endpoint, or null when the pairing is not current. */
export function launchPlacementPin(root: string, target: { name: string; workerId: string; pairedAt: string; pairingId: string }): string | null;
/** The same read-only source resolution the native launch uses. */
export function launchProjectSource(root: string, home: string, cwd: string): { project: string; revision: string; relativeCwd: string };
