// Tests de bout en bout de l'application de bureau (Playwright + Electron). Voir e2e/app.spec.js.
export default {
  testDir: 'e2e',
  timeout: 90_000,
  workers: 1,                                   // une seule instance d'Electron à la fois : plus stable
  retries: process.env.CI ? 1 : 0,              // 1 relance au plus ; un test qui ne passe qu'à la relance est signalé « flaky »
  reporter: process.env.CI ? [['github'], ['junit', { outputFile: 'test-results/e2e-junit.xml' }], ['html', { open: 'never' }]] : [['list']],
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure', video: 'retain-on-failure' },
};
