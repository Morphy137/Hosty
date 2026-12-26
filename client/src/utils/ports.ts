import type { GameDriverSummary, InstanceInfo } from '../types/daemon';

const DEFAULT_PORT_STRIDE = 1;
const MAX_PORT = 65535;

/** Checks whether `[portA, portA + strideA)` and `[portB, portB + strideB)` share any port. */
export function portRangesOverlap(
  portA: number,
  strideA: number | undefined,
  portB: number,
  strideB: number | undefined
): boolean {
  const stepA = Math.max(DEFAULT_PORT_STRIDE, Math.floor(strideA ?? DEFAULT_PORT_STRIDE));
  const stepB = Math.max(DEFAULT_PORT_STRIDE, Math.floor(strideB ?? DEFAULT_PORT_STRIDE));
  return portA < portB + stepB && portB < portA + stepA;
}

/**
 * First port from `base` (in steps of `stride`) whose range `[port, port + stride)` does not overlap another
 * server's range. Games that listen on consecutive ports declare `portStride` (mirrors the daemon's allocation).
 */
export function nextFreePort(
  base: number,
  stride: number | undefined,
  instances: InstanceInfo[],
  games: GameDriverSummary[]
): number {
  const step = Math.max(DEFAULT_PORT_STRIDE, Math.floor(stride ?? DEFAULT_PORT_STRIDE));
  const maxCandidate = MAX_PORT - step + 1;
  let candidate = Math.max(1, Math.min(Math.floor(base), maxCandidate));
  const overlapsExisting = (port: number) =>
    instances.some((instance) => {
      const instanceStride = games.find((game) => game.id === instance.gameId)?.portStride ?? DEFAULT_PORT_STRIDE;
      return portRangesOverlap(port, step, instance.port, instanceStride);
    });
  while (candidate <= maxCandidate && overlapsExisting(candidate)) {
    candidate += step;
  }
  return candidate <= maxCandidate ? candidate : Math.max(1, Math.min(Math.floor(base), MAX_PORT));
}
