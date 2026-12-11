import { pendingNewVmRestores, restoreErrorMessage } from '../backup';

function restore(name, spec = {}, status) {
  return {
    metadata: { namespace: 'default', name: `restore-${ name }` },
    spec:     {
      newVM: true, target: { name }, ...spec
    },
    status
  };
}

describe('restoreErrorMessage', () => {
  it('should be empty without an error condition', () => {
    expect(restoreErrorMessage(restore('vm1'))).toBe('');
    expect(restoreErrorMessage(restore('vm1', {}, {
      conditions: [{
        type: 'Progressing', status: 'True', message: 'Restoring volumes'
      }]
    }))).toBe('');
  });

  it('should return the message of the Progressing error', () => {
    const failed = restore('vm1', {}, {
      conditions: [{
        type: 'Progressing', status: 'False', reason: 'Error', message: 'boom'
      }]
    });

    expect(restoreErrorMessage(failed)).toBe('boom');
  });
});

describe('pendingNewVmRestores', () => {
  it('should be empty without restores', () => {
    expect(pendingNewVmRestores()).toStrictEqual([]);
  });

  it('should only keep the restores that create a new VM and are not complete', () => {
    const items = pendingNewVmRestores([
      restore('new-running', {}, { progress: 40 }),
      restore('new-done', {}, { progress: 100, complete: true }),
      restore('existing', { newVM: false }, { progress: 10 }),
    ]);

    expect(items.map((i) => i.name)).toStrictEqual(['new-running']);
  });

  it('should keep a restore that already has a target until it is complete', () => {
    const items = pendingNewVmRestores([restore('vm1', {}, { progress: 60, targetUID: 'uid-1' })]);

    expect(items.map((i) => i.name)).toStrictEqual(['vm1']);
  });

  it('should keep a restore at 100% until it is complete', () => {
    const [item] = pendingNewVmRestores([restore('vm1', {}, { progress: 100 })]);

    expect(item.progress.percentage).toBe(100);
    expect(item.progress.complete).toBe(false);
  });

  it('should start at 0% when the restore has no status yet', () => {
    const [item] = pendingNewVmRestores([restore('vm1')]);

    expect(item.progress.percentage).toBe(0);
    expect(item.error).toBe('');
  });

  it('should carry the volumes and the error', () => {
    const volumes = [{ volumeName: 'v1', progress: 20 }];
    const [item] = pendingNewVmRestores([restore('vm1', {}, {
      progress:   20,
      restores:   volumes,
      conditions: [{
        type: 'Progressing', status: 'False', reason: 'Error', message: 'boom'
      }]
    })]);

    expect(item.progress.details.volumes).toStrictEqual(volumes);
    expect(item.error).toBe('boom');
    expect(item.id).toBe('default/restore-vm1');
  });
});
