import { describe, expect, it } from 'vitest';
import type { GameDriverSummary, InstanceInfo } from '../src/types/daemon';
import { nextFreePort, portRangesOverlap } from '../src/utils/ports';

const games = [
  { id: 'minecraft', portStride: undefined },
  { id: 'project-zomboid', portStride: 2 }
] as unknown as GameDriverSummary[];
const server = (gameId: string, port: number) => ({ id: `${gameId}-${port}`, gameId, port }) as InstanceInfo;

describe('portRangesOverlap', () => {
  it('detects overlapping port ranges including strides', () => {
    expect(portRangesOverlap(16261, 2, 16262, 1)).toBe(true);
    expect(portRangesOverlap(16261, 2, 16263, 2)).toBe(false);
    expect(portRangesOverlap(25565, 1, 25565, 1)).toBe(true);
  });
});

describe('nextFreePort', () => {
  it('steps by one for single-port games', () => {
    expect(nextFreePort(25565, undefined, [server('minecraft', 25565)], games)).toBe(25566);
  });

  it('keeps multi-port games from overlapping each other', () => {
    // Project Zomboid also listens on port + 1, so the next server cannot use 16262.
    expect(nextFreePort(16261, 2, [server('project-zomboid', 16261)], games)).toBe(16263);
    expect(nextFreePort(16261, 2, [server('minecraft', 16262)], games)).toBe(16263);
  });

  it('guards against zero/negative stride and stays within 65535', () => {
    expect(nextFreePort(25565, 0, [server('minecraft', 25565)], games)).toBe(25566);
    expect(nextFreePort(65534, 2, [server('project-zomboid', 65534)], games)).toBeLessThanOrEqual(65535);
  });
});
