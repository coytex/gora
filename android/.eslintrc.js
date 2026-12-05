module.exports = {
  root: true,
  extends: '@react-native',
  rules: {
    // Style-level findings stay visible as warnings; they do not fail the build.
    '@typescript-eslint/no-unused-vars': 'warn',
    'react-hooks/exhaustive-deps': 'warn',
  },
};
