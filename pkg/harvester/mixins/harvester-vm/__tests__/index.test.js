import VM_MIXIN from '../index';
import impl from '../impl';

const USER_ERROR = 'harvester.virtualMachine.cloudConfig.user.invalidYaml';
const NETWORK_ERROR = 'harvester.virtualMachine.cloudConfig.network.invalidYaml';
const CLOUD_CONFIG = '#cloud-config\npackage_update: true\npackages:\n  - qemu-guest-agent\n';
const YAML_SCRIPT = '#!/bin/bash\napt-get update\napt-get install -y nginx\n';

function validate({
  userScript, networkScript, isEdit = false, savedCloudInit = {}
}) {
  const form = {
    userScript,
    networkScript,
    isEdit,
    savedCloudInit,
    errors: [],
    t:      (key) => key,
  };

  VM_MIXIN.methods.validateCloudInit.call(form);

  return form.errors;
}

function userDataFor(userScript) {
  const form = {
    userScript,
    sshKey: [],
    $store: { getters: { 'harvester/byId': () => undefined } },
    ...impl.methods,
    ...VM_MIXIN.methods,
  };

  return form.getUserData({ osType: 'linux', installAgent: false });
}

// Calls the cloud-init methods of the mixin on a plain object, without mounting the VM form.
// userScript has no default in the pattern, so an explicit `undefined` reaches getUserData unchanged.
function createVm({ userScript, sshKey = [] } = { userScript: '' }) {
  const vm = {
    userScript,
    sshKey,
    getSSHValue: () => undefined,
    $store:      { getters: { 'harvester/byId': () => undefined } },
  };

  Object.entries({ ...impl.methods, ...VM_MIXIN.methods }).forEach(([name, fn]) => {
    vm[name] = fn.bind(vm);
  });

  return vm;
}

describe('mixin: harvester-vm', () => {
  describe('validateCloudInit', () => {
    it.each([
      ['a word after the mapping', `${ CLOUD_CONFIG }some words\n`],
      ['only words', '#cloud-config\nsome words\n'],
      ['only words and no header', 'some words\n'],
      ['a list', '#cloud-config\n- a\n- b\n'],
      ['bad indentation', '#cloud-config\nusers:\n  - name: a\n bad: b\n'],
      ['an unclosed quote', '#cloud-config\npassword: "abc\n'],
    ])('should block cloud-config user data with %s', (_, userScript) => {
      expect(validate({ userScript })).toStrictEqual([USER_ERROR]);
    });

    it.each([
      ['undefined', undefined],
      ['empty', ''],
      ['only the header', '#cloud-config\n'],
      ['a valid cloud-config', CLOUD_CONFIG],
      ['a mapping without the header', 'password: test\n'],
    ])('should allow user data that is %s', (_, userScript) => {
      expect(validate({ userScript })).toStrictEqual([]);
    });

    it.each([
      ['a script that is not valid YAML', '#!/bin/bash\napt-get update\n# start it\nsystemctl enable --now nginx\n'],
      ['a script that parses as YAML', YAML_SCRIPT],
      ['a MIME message with a cloud-config part', 'Content-Type: multipart/mixed; boundary="b"\nMIME-Version: 1.0\n\n--b\nContent-Type: text/cloud-config\n\n#cloud-config\npackages:\n  - nginx\n--b--\n'],
      ['a Jinja template', '## template: jinja\n#cloud-config\n{% if v1.region == "us" %}\npackages:\n  - a\n{% endif %}\n'],
      ['a Cloudbase-Init PowerShell script', '#ps1_sysnative\n# enable RDP\nWrite-Host "done: ok"\n'],
      ['a Cloudbase-Init batch script', 'rem cmd\nnet user admin Passw0rd /add\n'],
      ['a cloud-config archive', '#cloud-config-archive\n- type: text/x-shellscript\n  content: |\n    #!/bin/sh\n'],
    ])('should not parse user data that is %s', (_, userScript) => {
      expect(validate({ userScript })).toStrictEqual([]);
    });

    it.each([
      ['words', 'some words\n'],
      ['a list', '- a\n- b\n'],
      ['bad indentation', 'network:\n  version: 1\n bad: x\n'],
    ])('should block network data with %s', (_, networkScript) => {
      expect(validate({ networkScript })).toStrictEqual([NETWORK_ERROR]);
    });

    it.each([
      ['undefined', undefined],
      ['empty', ''],
      ['only whitespace', '  \n'],
      ['only a comment', '# nothing yet\n'],
      ['a valid config', 'network:\n  version: 1\n  config:\n    - type: physical\n      name: eth0\n'],
    ])('should allow network data that is %s', (_, networkScript) => {
      expect(validate({ networkScript })).toStrictEqual([]);
    });

    it('should report both fields when both are invalid', () => {
      const errors = validate({ userScript: '#cloud-config\nsome words\n', networkScript: 'some words\n' });

      expect(errors).toStrictEqual([USER_ERROR, NETWORK_ERROR]);
    });

    it('should save an edited VM with the cloud-init it already has', () => {
      const savedCloudInit = {
        userScript:    '#cloud-config\n#!/bin/bash\napt-get update apt-get install -y nginx\n',
        networkScript: 'some words\n',
      };

      const errors = validate({
        ...savedCloudInit, isEdit: true, savedCloudInit
      });

      expect(errors).toStrictEqual([]);
    });

    it('should check cloud-init changed while editing', () => {
      const savedCloudInit = { userScript: CLOUD_CONFIG, networkScript: '' };
      const errors = validate({
        userScript: '#cloud-config\nsome words\n', networkScript: 'some words\n', isEdit: true, savedCloudInit
      });

      expect(errors).toStrictEqual([USER_ERROR, NETWORK_ERROR]);
    });

    it('should check cloud-init a new VM takes from a template', () => {
      const savedCloudInit = { userScript: '#cloud-config\nsome words\n' };

      expect(validate({ ...savedCloudInit, savedCloudInit })).toStrictEqual([USER_ERROR]);
    });
  });

  describe('getUserData', () => {
    it.each([
      ['a script that parses as YAML', YAML_SCRIPT],
      ['a Cloudbase-Init batch script', 'rem cmd\nnet user admin Passw0rd /add\n'],
      ['a Cloudbase-Init PowerShell script', '#ps1_sysnative\nWrite-Host done\n'],
      ['a cloud-config archive', '#cloud-config-archive\n- type: text/x-shellscript\n  content: echo hi\n'],
    ])('should save %s as typed', (_, userScript) => {
      expect(userDataFor(userScript)).toStrictEqual(userScript);
    });

    it('should add the header to cloud-config typed without one', () => {
      expect(userDataFor('password: test\n')).toBe('#cloud-config\npassword: test\n');
    });

    it.each(['', undefined, null])('adds the guest agent to an empty user data (%p)', (userScript) => {
      const vm = createVm({ userScript });
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      const userData = vm.getUserData({ installAgent: true, osType: 'linux' });

      expect(errorSpy).not.toHaveBeenCalled();
      expect(userData).toStrictEqual([
        '#cloud-config',
        'package_update: true',
        'packages:',
        '  - qemu-guest-agent',
        'runcmd:',
        '  - - systemctl',
        '    - enable',
        '    - --now',
        '    - qemu-guest-agent.service',
        '',
      ].join('\n'));

      errorSpy.mockRestore();
    });

    it('returns undefined for an empty user data without the guest agent', () => {
      const vm = createVm();

      expect(vm.getUserData({ installAgent: false, osType: 'linux' })).toBeUndefined();
    });

    it('keeps the existing user data when adding the guest agent', () => {
      const vm = createVm({ userScript: '#cloud-config\nhostname: vm1\n' });

      const userData = vm.getUserData({ installAgent: true, osType: 'linux' });

      expect(userData).toContain('hostname: vm1');
      expect(userData).toContain('  - qemu-guest-agent');
    });
  });
});
