import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
let cachedVersion = null;
export function getPackageVersion() {
    if (cachedVersion) {
        return cachedVersion;
    }
    const moduleDir = dirname(fileURLToPath(import.meta.url));
    const candidate = join(moduleDir, '..', 'package.json');
    const packageJsonPath = existsSync(candidate) ? candidate : join(moduleDir, '..', '..', 'package.json');
    const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf-8'));
    cachedVersion = packageJson.version || '0.0.0';
    return cachedVersion;
}
