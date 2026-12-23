import { afterEach, describe, expect, it } from 'vitest';
import { startFakeAtem } from '../../tests/fake-atem.js';
import { readAtem, runAtemAction } from './client.js';

let fake;
afterEach(() => fake?.close());

describe('ATEM client', () => {
  it('sends each action to M/E 1', async () => {
    fake = await startFakeAtem();
    expect(await runAtemAction(fake.address, { action: 'program', input: '3' }))
      .toEqual({ atem: 'Fake ATEM', source: { id: 3, name: 'Secondary', onMe1: true } });
    await runAtemAction(fake.address, { action: 'preview', input: '2' });
    await runAtemAction(fake.address, { action: 'cut' });
    await runAtemAction(fake.address, { action: 'auto' });
    expect(fake.commands).toEqual(['CPgI 00000003', 'CPvI 00000002', 'DCut 00000000', 'DAut 00000000']);
    await expect.poll(() => fake.disconnects()).toBe(4);
  });

  it('reads the switcher without sending it anything', async () => {
    fake = await startFakeAtem();
    const atem = await readAtem(fake.address);
    expect(atem).toMatchObject({ name: 'Fake ATEM', program: 1, preview: 2 });
    expect(atem.inputs).toContainEqual({ id: 1, name: 'Primary', onMe1: true });
    expect(fake.commands).toEqual([]);
  });

  it('refuses inputs that M/E 1 can\'t show', async () => {
    fake = await startFakeAtem();
    await expect(runAtemAction(fake.address, { action: 'program', input: '45' })).rejects.toThrow('The Fake ATEM has no input 45 for M/E 1.');
    await expect(runAtemAction(fake.address, { action: 'program', input: '10010' })).rejects.toThrow('no input 10010');
    await expect(runAtemAction(fake.address, { action: 'program', input: '' })).rejects.toThrow('isn\'t an input number');
    expect(fake.commands).toEqual([]);
  });

  it('resends a lost command without running it twice', async () => {
    fake = await startFakeAtem({ ignoreFirst: 2 });
    await runAtemAction(fake.address, { action: 'cut' });
    expect(fake.commands).toEqual(['DCut 00000000']);
  });

  it('explains when it can\'t connect or the command isn\'t confirmed', async () => {
    fake = await startFakeAtem({ full: true });
    await expect(readAtem(fake.address)).rejects.toThrow('no room for another connection');
    await fake.close();

    fake = await startFakeAtem({ silent: true });
    await expect(readAtem(fake.address, { timeoutMs: 100 })).rejects.toThrow('No answer from an ATEM at 127.0.0.1');
    await fake.close();

    fake = await startFakeAtem({ ignoreFirst: Infinity });
    await expect(runAtemAction(fake.address, { action: 'cut' }, { timeoutMs: 200 })).rejects.toThrow('stopped answering');
  });
});
