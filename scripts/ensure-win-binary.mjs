// When the Windows installer is built on a non-Windows machine, npm has only
// installed the Claude Code binary for the build machine. Fetch the win32-x64
// one (same version as the SDK) so it can be packaged.
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const sdk = JSON.parse(readFileSync('node_modules/@anthropic-ai/claude-agent-sdk/package.json', 'utf8'));
const pkg = '@anthropic-ai/claude-agent-sdk-win32-x64';
const dir = `node_modules/${pkg}`;
const have = existsSync(`${dir}/package.json`) && JSON.parse(readFileSync(`${dir}/package.json`, 'utf8')).version;
if (have === sdk.version && existsSync(`${dir}/claude.exe`)) {
  console.log(`${pkg}@${have} present`);
} else {
  console.log(`installing ${pkg}@${sdk.version}`);
  execSync(`npm install --no-save --force --ignore-scripts ${pkg}@${sdk.version}`, { stdio: 'inherit' });
}
