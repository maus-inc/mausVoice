import { ESLint } from 'eslint';
import sonarjs from 'eslint-plugin-sonarjs';
import tsParser from '@typescript-eslint/parser';

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('usage: node run.mjs <file> [file...]');
  process.exit(2);
}

const eslint = new ESLint({
  cwd: process.cwd(),
  overrideConfigFile: true,
  overrideConfig: [
    sonarjs.configs.recommended,
    { files: ['**/*.ts', '**/*.tsx'], languageOptions: { parser: tsParser } },
    { ignores: ['**/dist/**', '**/build/**', '**/target/**', '**/node_modules/**'] },
  ],
});

const results = await eslint.lintFiles(files);
let findings = 0;
let notes = 0;
for (const r of results) {
  for (const m of r.messages) {
    const isFinding = m.ruleId !== null || m.fatal === true;
    if (isFinding) findings += 1;
    else notes += 1;
    const where = `${r.filePath}:${m.line ?? '?'}:${m.column ?? '?'}`;
    console.log(`${isFinding ? '' : 'note: '}${where} ${m.ruleId ?? 'parse'} ${m.message}`);
  }
}
console.log(`${findings} finding(s), ${notes} note(s)`);
process.exitCode = findings > 0 ? 1 : 0;
