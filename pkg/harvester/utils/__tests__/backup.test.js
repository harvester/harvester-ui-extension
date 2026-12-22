import { isRestoreRunning, restoreErrorMessage, restorePhase } from '../backup';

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
        type: 'InProgress', status: 'True', message: 'Restoring volumes'
      }]
    }))).toBe('');
  });

  it('should return the message of the InProgress error', () => {
    const failed = restore('vm1', {}, {
      conditions: [{
        type: 'InProgress', status: 'False', reason: 'Error', message: 'boom'
      }]
    });

    expect(restoreErrorMessage(failed)).toBe('boom');
  });
});

const completedConditions = [
  {
    type: 'InProgress', status: 'False', message: 'Operation complete'
  },
  {
    type: 'Ready', status: 'True', message: 'Operation complete'
  }
];

describe('a completed restore', () => {
  it('should not have an error, its InProgress condition is False without the Error reason', () => {
    expect(restoreErrorMessage(restore('vm1', {}, { complete: true, conditions: completedConditions }))).toBe('');
  });
});

describe('isRestoreRunning', () => {
  const withStatus = (status) => ({ ...restore('vm1', {}, status), isComplete: !!status?.complete });

  it('should be running without a status and while progressing, even at 100%', () => {
    expect(isRestoreRunning(withStatus(undefined))).toBe(true);
    expect(isRestoreRunning(withStatus({ progress: 40 }))).toBe(true);
    expect(isRestoreRunning(withStatus({ progress: 100 }))).toBe(true);
  });

  it('should not be running once the backend says complete', () => {
    expect(isRestoreRunning(withStatus({
      progress: 100, complete: true, conditions: completedConditions
    }))).toBe(false);
  });

  it('should not be running after an error', () => {
    expect(isRestoreRunning(withStatus({
      progress:   30,
      conditions: [{
        type: 'InProgress', status: 'False', reason: 'Error', message: 'boom'
      }]
    }))).toBe(false);
  });
});

describe('restorePhase', () => {
  it('should be empty while nothing is progressing', () => {
    expect(restorePhase(restore('vm1'))).toBe('');
  });

  it('should return the message of the InProgress condition', () => {
    const running = restore('vm1', {}, {
      conditions: [{
        type: 'InProgress', status: 'True', message: 'Restoring volumes'
      }]
    });

    expect(restorePhase(running)).toBe('Restoring volumes');
  });
});
