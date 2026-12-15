// ESLint flat config: Vue 3 single-file components written in TypeScript.
// `npm run lint` runs it; the CI runs it on every pull request.
import pluginVue from 'eslint-plugin-vue'
import { defineConfigWithVueTs, vueTsConfigs } from '@vue/eslint-config-typescript'

export default defineConfigWithVueTs(
  {
    name: 'app/files-to-ignore',
    // harness/: local test benches, kept out of git (.git/info/exclude), never built nor shipped.
    ignores: ['dist/**', 'coverage/**', 'node_modules/**', 'harness/**'],
  },
  // `essential`, not `recommended`: the recommended sets add template layout rules (attributes per line,
  // self-closing tags…) that would reformat 4 000 lines of templates. They catch no bug; essential does.
  pluginVue.configs['flat/essential'],
  vueTsConfigs.recommended,
  {
    name: 'app/rules',
    rules: {
      // A leading `_` marks a parameter kept for its signature, or a property dropped by destructuring.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
    },
  },
)
