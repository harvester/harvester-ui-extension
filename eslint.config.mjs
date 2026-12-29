import globals from 'globals';
import pluginJest from 'eslint-plugin-jest';
import shellConfig from '@rancher/shell/eslint.config.base.mjs';

export default [
  {
    ignores: [
      'pkg/harvester/index.ts',
      'pkg/harvester/store/*',
      'scripts/pkgfile.js',
      '**/tmp/',
    ],
  },

  ...shellConfig,

  // Where this repo differs from the shell's rules
  {
    rules: {
      'key-spacing': ['warn', {
        align: {
          beforeColon: false, afterColon: true, on: 'value', mode: 'minimum'
        },
        multiLine: { beforeColon: false, afterColon: true },
      }],
      'no-multiple-empty-lines':                  ['error', { max: 1, maxEOF: 0 }],
      'object-shorthand':                         ['warn', 'always'],
      'vue/multi-word-component-names':           'off',
      'vue/no-deprecated-v-on-native-modifier':   'off',
      'vue/no-reserved-component-names':          'off',
      'vue/no-useless-template-attributes':       'off',
      'vue/require-default-prop':                 'warn',
      '@typescript-eslint/no-this-alias':         'off',
      '@typescript-eslint/no-unused-expressions': ['error', {
        allowShortCircuit: true, allowTernary: true, allowTaggedTemplates: true
      }],

      // New in ESLint 10's recommended rules. Both report real mistakes, to fix before turning them on
      'no-constant-binary-expression': 'off',
      'no-unsafe-optional-chaining':   'off',
    },
  },

  {
    files:           ['cypress/**/*.ts', 'cypress.config.ts'],
    languageOptions: { globals: globals.mocha },
  },

  {
    files:           ['jest.setup.js'],
    languageOptions: { globals: globals.jest },
  },

  {
    files: ['**/*.test.{js,ts}', '**/__tests__/**/*.{js,ts}', '**/__mocks__/**/*.{js,ts}'],
    ...pluginJest.configs['flat/all'],
    rules: {
      ...pluginJest.configs['flat/all'].rules,
      'jest/prefer-expect-assertions': 'off',

      // These need type information, which linting doesn't have here
      'jest/no-error-equal':            'off',
      'jest/no-unnecessary-assertion':  'off',
      'jest/unbound-method':            'off',
      'jest/valid-expect-with-promise': 'off',

      // It can't resolve the @shell alias
      'jest/valid-mock-module-path': 'off',

      // Not in the version of the plugin this repo used before
      'jest/max-expects':                   'off',
      'jest/no-conditional-in-test':        'off',
      'jest/no-untyped-mock-factory':       'off',
      'jest/padding-around-all':            'off',
      'jest/padding-around-expect-groups':  'off',
      'jest/padding-around-test-blocks':    'off',
      'jest/prefer-ending-with-an-expect':  'off',
      'jest/prefer-importing-jest-globals': 'off',
    },
  },
];
