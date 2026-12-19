import { beforeEach, describe, expect, it, vi } from 'vitest';

/** invoke is mocked: no test reaches the Rust side. The poll answers with one avatar. */
const invoke = vi.hoisted(() => vi.fn(async (command: string): Promise<unknown> => (command === 'vrchat_osc_avatar_parameters' ? { id: 'avtr_a', name: 'A', parameters: [{ name: 'Smile', kind: 'bool' }] } : null)));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const { VrchatOscLink } = await import('../src/app/vrchat-osc');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const polls = () => invoke.mock.calls.filter(([command]) => command === 'vrchat_osc_avatar_parameters').length;

async function readyLink() {
  const link = new VrchatOscLink(() => undefined);
  link.configure(true, '127.0.0.1', 9000);
  await flush();
  await flush();
  return link;
}

describe('VRChat OSC: asking for the worn avatar (idle cost)', () => {
  beforeEach(() => invoke.mockClear());

  it('OSC on without mappings and with the panel closed never asks for the worn avatar', async () => {
    const link = await readyLink();
    for (let now = 0; now < 20_000; now += 1000) link.sendExpressions([], () => 0, now, false);
    await flush();
    expect(polls()).toBe(0);
  });

  it('with mappings (or the panel open) it asks every few seconds, and lets go once not needed', async () => {
    const link = await readyLink();
    link.sendExpressions([], () => 0, 0, true);
    await flush();
    expect(polls()).toBe(1);
    expect(link.avatarParameters?.id).toBe('avtr_a');
    link.sendExpressions([], () => 0, 1000, true);
    await flush();
    expect(polls()).toBe(1);
    link.sendExpressions([], () => 0, 3500, true);
    await flush();
    expect(polls()).toBe(2);
    // Mappings gone and the panel closed: the avatar is forgotten, no more polls.
    link.sendExpressions([], () => 0, 4000, false);
    expect(link.avatarParameters).toBeNull();
    link.sendExpressions([], () => 0, 9000, false);
    await flush();
    expect(polls()).toBe(2);
    // Watching again asks at once.
    link.sendExpressions([], () => 0, 9100, true);
    await flush();
    expect(polls()).toBe(3);
  });
});
