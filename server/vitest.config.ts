import { configDefaults, defineConfig } from 'vitest/config';

// dist/ is gitignored build output; its compiled copies of the tests would run a second time, against stale code.
export default defineConfig({
  test: { exclude: [...configDefaults.exclude, 'dist/**'] },
});
