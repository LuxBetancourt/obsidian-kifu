// What src/i18n-packed.ts holds. That file is made by i18n.mjs from i18n/*.json at each build and is
// not in the repository, so a tool that reads the code without building it (Obsidian's review of
// community plugins) finds no such module, and every use of it would be untyped. TypeScript reads
// this declaration only while the made file is missing. Keep it in step with what i18n.mjs writes.

/** The texts the plugin shows, in English, joined by U+001F. */
export declare const CATALOG: string;

/** Each language's, in the same order ('' where it has none: the English is shown). */
export declare const PACKED: Record<string, string>;
