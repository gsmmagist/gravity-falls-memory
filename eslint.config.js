import globals from 'globals';

const commonRules = {
  'no-undef': 'error',
  'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
  'no-unreachable': 'error',
  'no-dupe-keys': 'error',
  'no-constant-binary-expression': 'error',
  'eqeqeq': 'error'
};

export default [
  { ignores: ['artifacts/**'] },
  { files: ['**/*.{js,mjs}'], languageOptions: { globals: globals.node }, rules: commonRules },
  { files: ['public/**/*.js'], languageOptions: { globals: globals.browser } },
  { files: ['qa/browser.mjs'], languageOptions: { globals: { document: 'readonly' } } }
];
