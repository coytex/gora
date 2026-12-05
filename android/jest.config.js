module.exports = {
  preset: '@react-native/jest-preset',
  testPathIgnorePatterns: [
    '/node_modules/',
    '<rootDir>/reference/',
    '<rootDir>/android/',
    '<rootDir>/.toolchain/',
    '<rootDir>/docs/',
  ],
  modulePathIgnorePatterns: [
    '<rootDir>/reference/',
    '<rootDir>/.toolchain/',
    '<rootDir>/docs/',
  ],
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native|react-native-svg|react-native-webview)/)',
  ],
};
