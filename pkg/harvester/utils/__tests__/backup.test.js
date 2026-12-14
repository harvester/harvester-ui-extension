import { restoreErrorMessage, restorePhase } from '../backup';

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

describe('restorePhase', () => {
  it('should be empty while nothing is progressing', () => {
    expect(restorePhase(restore('vm1'))).toBe('');
  });

  it('should return the message of the Progressing condition', () => {
    const running = restore('vm1', {}, {
      conditions: [{
        type: 'Progressing', status: 'True', message: 'Restoring volumes'
      }]
    });

    expect(restorePhase(running)).toBe('Restoring volumes');
  });
});
