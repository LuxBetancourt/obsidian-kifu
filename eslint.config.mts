import obsidianmd from 'eslint-plugin-obsidianmd';
import globals from 'globals';
import { globalIgnores, defineConfig } from 'eslint/config';

export default defineConfig(
	// (src/i18n-packed.d.ts stands in for src/i18n-packed.ts until a build makes that file, which then
	// hides it from TypeScript, and so from the linter's view of the project)
	globalIgnores(['node_modules', '.test-build', 'release', 'tests', 'esbuild.config.mjs', 'run-tests.mjs', 'pack.mjs', 'i18n.mjs', 'i18n', 'main.js', 'package.json', 'package-lock.json', 'tsconfig.json', 'versions.json', 'src/i18n-packed.d.ts']),
	{
		languageOptions: {
			globals: { ...globals.browser },
			parserOptions: {
				projectService: { allowDefaultProject: ['eslint.config.mts', 'manifest.json'] },
				tsconfigRootDir: import.meta.dirname,
				extraFileExtensions: ['.json'],
			},
		},
	},
	...obsidianmd.configs.recommended,
	{
		// (SGF is the name of a file format, Josekipedia and Sensei's Library of sites: not words to put in lower case)
		rules: { 'obsidianmd/ui/sentence-case': ['warn', { enforceCamelCaseLower: true, acronyms: ['SGF'], ignoreWords: ['Josekipedia'], ignoreRegex: ["Sensei's Library"] }] },
	},
);
