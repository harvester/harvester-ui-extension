import { PVC } from '@shell/config/types';
import StorageMigrationDialog, { TARGET_NEW, TARGET_EXISTING } from '../HarvesterStorageMigrationDialog.vue';

const { computed, methods } = StorageMigrationDialog;

const MI = 1024 * 1024;

describe('storage migration dialog: new target volume', () => {
  const profiles = [
    { metadata: { name: 'netapp-nfs' }, status: { claimPropertySets: [{ accessModes: ['ReadWriteMany'], volumeMode: 'Filesystem' }] } },
  ];
  const storageClasses = [
    { metadata: { name: 'netapp-nfs' }, provisioner: 'csi.trident.netapp.io' },
    { metadata: { name: 'longhorn' }, provisioner: 'driver.longhorn.io' },
    { metadata: { name: 'other' }, provisioner: 'example.com/csi' },
  ];

  it('should take the volume mode and access modes from the StorageProfile', () => {
    const ctx = {
      targetStorageClassName: 'netapp-nfs', storageProfiles: profiles, storageClasses
    };

    expect(computed.targetClaimProperties.call(ctx)).toStrictEqual({ volumeMode: 'Filesystem', accessModes: ['ReadWriteMany'] });
  });

  it('should fall back to Block for Longhorn and Filesystem for other drivers without a StorageProfile', () => {
    expect(computed.targetClaimProperties.call({
      targetStorageClassName: 'longhorn', storageProfiles: [], storageClasses
    })).toStrictEqual({ volumeMode: 'Block', accessModes: ['ReadWriteMany'] });
    expect(computed.targetClaimProperties.call({
      targetStorageClassName: 'other', storageProfiles: [], storageClasses
    })).toStrictEqual({ volumeMode: 'Filesystem', accessModes: ['ReadWriteOnce'] });
  });

  it('should size from the bound capacity when it is larger than the request', () => {
    const sourcePVC = { spec: { resources: { requests: { storage: '5Gi' } } }, status: { capacity: { storage: '10Gi' } } };

    expect(computed.sourceBytes.call({ sourcePVC })).toBe(10 * 1024 * MI);
    expect(computed.sourceBytes.call({ sourcePVC: { spec: sourcePVC.spec } })).toBe(5 * 1024 * MI);
  });

  it('should compute the minimum size from the source volume and the CDI overhead', () => {
    const ctx = {
      sourceBytes:            1024 * MI,
      targetStorageClassName: 'netapp-nfs',
      targetClaimProperties:  { volumeMode: 'Filesystem', accessModes: ['ReadWriteMany'] },
      cdiConfig:              { status: { filesystemOverhead: { global: '0.06' } } },
    };

    expect(computed.targetMinBytes.call(ctx)).toBe(1150 * MI);
  });

  it('should disable Apply when the new volume is smaller than the minimum', () => {
    const base = {
      isNewTarget: true, sourceVolume: 'src', targetStorageClassName: 'netapp-nfs', targetName: 'src-netapp-nfs'
    };

    expect(computed.disableSave.call({
      ...base, targetSizeGi: 1, targetSizeTooSmall: true
    })).toBe(true);
    expect(computed.disableSave.call({
      ...base, targetSizeGi: 2, targetSizeTooSmall: false
    })).toBe(false);
  });

  it('should prefill the name and the size when the source and storage class are set', () => {
    const ctx = {
      sourceVolume:           'vm-disk-0',
      targetStorageClassName: 'netapp-nfs',
      targetNameEdited:       false,
      targetMinGi:            2,
      namespacePVCs:          [{ metadata: { name: 'vm-disk-0' } }],
    };

    methods.prefillNewTarget.call(ctx);

    expect(ctx.targetName).toBe('vm-disk-0-netapp-nfs');
    expect(ctx.targetSizeGi).toBe(2);
  });

  it('should keep a name the user typed', () => {
    const ctx = {
      sourceVolume:           'vm-disk-0',
      targetStorageClassName: 'netapp-nfs',
      targetNameEdited:       true,
      targetName:             'my-name',
      targetMinGi:            2,
      namespacePVCs:          [],
    };

    methods.prefillNewTarget.call(ctx);

    expect(ctx.targetName).toBe('my-name');
  });

  it('should build the target PVC in the namespace of the VM', () => {
    const ctx = {
      actionResource:         { metadata: { namespace: 'demo' } },
      targetName:             'vm-disk-0-netapp-nfs',
      targetStorageClassName: 'netapp-nfs',
      targetSizeGi:           2,
      targetClaimProperties:  { volumeMode: 'Filesystem', accessModes: ['ReadWriteMany'] },
    };

    expect(methods.buildTargetPVC.call(ctx)).toStrictEqual({
      type:     PVC,
      metadata: { name: 'vm-disk-0-netapp-nfs', namespace: 'demo' },
      spec:     {
        accessModes:      ['ReadWriteMany'],
        volumeMode:       'Filesystem',
        storageClassName: 'netapp-nfs',
        resources:        { requests: { storage: '2Gi' } },
      },
    });
  });

  const VM_ID = 'default/vm';
  const rejection = (status) => Object.assign(new Error('rejected'), { _status: status, data: { message: 'targetVolume is too small' } });

  const applyContext = (doAction, freshVM = { spec: { template: { spec: { volumes: [] } } }, metadata: { annotations: {} } }) => {
    const pvc = { metadata: { name: 'vm-disk-0-netapp-nfs' }, remove: jest.fn(() => Promise.resolve()) };
    const ctx = {
      actionResource:     { id: VM_ID, doAction },
      sourceVolume:       'vm-disk-0',
      targetVolume:       '',
      targetName:         'vm-disk-0-netapp-nfs',
      isNewTarget:        true,
      errors:             [],
      t:                  (key) => key,
      buildTargetPVC:     jest.fn(() => ({ metadata: { name: 'vm-disk-0-netapp-nfs' } })),
      createTargetVolume: jest.fn(() => Promise.resolve(pvc)),
      close:              jest.fn(),
      $store:             { dispatch: jest.fn(() => Promise.resolve(freshVM)) },
    };

    ctx.cleanupTargetVolume = methods.cleanupTargetVolume;
    ctx.migrationUsesTarget = methods.migrationUsesTarget;

    return { pvc, ctx };
  };

  it('should create the volume, then start the migration to it', async() => {
    const doAction = jest.fn(() => Promise.resolve());
    const { ctx, pvc } = applyContext(doAction);
    const done = jest.fn();

    await methods.apply.call(ctx, done);

    expect(ctx.createTargetVolume).toHaveBeenCalledTimes(1);
    expect(doAction).toHaveBeenCalledWith('storageMigration', { sourceVolume: 'vm-disk-0', targetVolume: 'vm-disk-0-netapp-nfs' }, {}, false);
    expect(pvc.remove).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledWith(true);
  });

  it('should delete the new volume when the server rejects the migration', async() => {
    const { ctx, pvc } = applyContext(jest.fn(() => Promise.reject(rejection(400))));
    const done = jest.fn();

    await methods.apply.call(ctx, done);

    expect(pvc.remove).toHaveBeenCalledTimes(1);
    expect(ctx.$store.dispatch).not.toHaveBeenCalled();
    expect(ctx.errors.length).toBeGreaterThan(0);
    expect(done).toHaveBeenCalledWith(false);
  });

  it('should keep the new volume when the request failed but the VM already migrates to it', async() => {
    const freshVM = {
      spec:     { template: { spec: { volumes: [{ name: 'disk-0', persistentVolumeClaim: { claimName: 'vm-disk-0' } }] } } },
      metadata: { annotations: { 'harvesterhci.io/volumeClaimTemplates': JSON.stringify([{ metadata: { name: 'vm-disk-0' }, targetVolume: 'vm-disk-0-netapp-nfs' }]) } },
    };
    const { ctx, pvc } = applyContext(jest.fn(() => Promise.reject(new Error('Network Error'))), freshVM);

    await methods.apply.call(ctx, jest.fn());

    expect(ctx.$store.dispatch).toHaveBeenCalledWith('harvester/find', expect.objectContaining({ id: VM_ID, opt: { force: true } }));
    expect(pvc.remove).not.toHaveBeenCalled();
  });

  it('should delete the new volume when the request failed and the VM does not use it', async() => {
    const { ctx, pvc } = applyContext(jest.fn(() => Promise.reject(rejection(503))));

    await methods.apply.call(ctx, jest.fn());

    expect(ctx.$store.dispatch).toHaveBeenCalledTimes(1);
    expect(pvc.remove).toHaveBeenCalledTimes(1);
  });

  it('should keep the new volume and report it when the VM state cannot be checked', async() => {
    const { ctx, pvc } = applyContext(jest.fn(() => Promise.reject(new Error('Network Error'))));

    jest.spyOn(ctx.$store, 'dispatch').mockImplementation(() => Promise.reject(new Error('Network Error')));

    await methods.apply.call(ctx, jest.fn());

    expect(pvc.remove).not.toHaveBeenCalled();
    expect(ctx.errors).toContain('harvester.modal.storageMigration.cleanupFailed');
  });

  it('should use the form values from when Apply was selected', async() => {
    const doAction = jest.fn(() => Promise.resolve());
    const { ctx, pvc } = applyContext(doAction);

    jest.spyOn(ctx, 'createTargetVolume').mockImplementation(() => {
      // the user edits the form while the volume is being created
      ctx.sourceVolume = 'vm-disk-1';
      ctx.targetName = 'renamed';

      return Promise.resolve(pvc);
    });

    await methods.apply.call(ctx, jest.fn());

    expect(doAction).toHaveBeenCalledWith('storageMigration', { sourceVolume: 'vm-disk-0', targetVolume: 'vm-disk-0-netapp-nfs' }, {}, false);
  });

  it('should keep the existing-volume flow', async() => {
    const doAction = jest.fn(() => Promise.resolve());
    const { ctx } = applyContext(doAction);

    ctx.isNewTarget = false;
    ctx.targetVolume = 'existing-pvc';

    await methods.apply.call(ctx, jest.fn());

    expect(ctx.createTargetVolume).not.toHaveBeenCalled();
    expect(doAction).toHaveBeenCalledWith('storageMigration', { sourceVolume: 'vm-disk-0', targetVolume: 'existing-pvc' }, {}, false);
  });

  it('should only offer the new-volume target when the feature is enabled', () => {
    const getters = (enabled) => ({ $store: { getters: { 'harvester-common/getFeatureEnabled': () => enabled } } });

    expect(computed.newVolumeEnabled.call(getters(true))).toBe(true);
    expect(computed.isNewTarget.call({ newVolumeEnabled: false, targetMode: TARGET_NEW })).toBe(false);
    expect(computed.isNewTarget.call({ newVolumeEnabled: true, targetMode: TARGET_EXISTING })).toBe(false);
  });
});
