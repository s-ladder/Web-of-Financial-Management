import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.dirname(desktopRoot);
const stagedDir = path.join(desktopRoot, 'staged');

if (existsSync(stagedDir)) {
  rmSync(stagedDir, { recursive: true, force: true });
}
mkdirSync(stagedDir, { recursive: true });

cpSync(path.join(repoRoot, 'server'), path.join(stagedDir, 'server'), { recursive: true });
cpSync(path.join(repoRoot, 'public'), path.join(stagedDir, 'public'), { recursive: true });

console.log(`Prepared desktop runtime files in ${stagedDir}`);
