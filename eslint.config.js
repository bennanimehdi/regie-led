// Lint de Régie LED (gate « Lint ») : on attrape les vraies erreurs (variable inconnue, code mort, doublons…).
// Les variables inutilisées sont des avertissements plafonnés (--max-warnings dans package.json) : le chiffre ne peut que baisser.
import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/**', 'dist/**', 'js/pdf.min.js', 'js/pdf.worker.min.js', 'tools/pdf2img.js' /* JXA (osascript), pas du Node */] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    rules: {
      'no-control-regex': 'off',                       // voulu : nettoyage des noms de fichiers
      'no-sparse-arrays': 'off',                       // voulu : [, valeur] comme repli (app.js)
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }],
    },
  },
  { files: ['js/**/*.js'], languageOptions: { globals: { ...globals.browser } } },
  { files: ['serve.js', 'optimise.js', 'fichiers.js', 'morceaux.js', 'diagnostic.js', 'remote.js', 'electron/**/*.js', 'tests/**/*.js', 'scripts/**/*.js', 'e2e/**/*.js', '*.config.js'], languageOptions: { globals: { ...globals.node } } },
  { files: ['**/*.cjs'], languageOptions: { sourceType: 'commonjs', globals: { ...globals.node, ...globals.browser } } },
];
