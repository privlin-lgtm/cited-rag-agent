import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: { exclude: [...configDefaults.exclude, '.claude/**', '.next/**', 'e2e/**'], hookTimeout: 30_000 },
});
