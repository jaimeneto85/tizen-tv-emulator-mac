import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { chooseBeta, stampVersion } from './beta.mjs';

const root = join(import.meta.dirname, '..');
const manifests = [
    'package.json',
    ...readdirSync(join(root, 'packages')).map(name => `packages/${name}/package.json`),
];
const temporary = [];

afterEach(() => {
    for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

function workspace() {
    const dir = mkdtempSync(join(tmpdir(), 'tvemu beta '));
    temporary.push(dir);
    for (const name of manifests) {
        mkdirSync(join(dir, name, '..'), { recursive: true });
        copyFileSync(join(root, name), join(dir, name));
    }
    return dir;
}

const json = file => JSON.parse(readFileSync(file, 'utf8'));

describe('beta versioning', () => {
    const source = 'a'.repeat(40);
    const releases = [
        { tag: 'v0.5.10', source: 'b'.repeat(40) },
        { tag: 'v0.5.9', source },
    ];

    it('starts with the first beta when no tag exists', () => {
        expect(chooseBeta([], source)).toBe('v0.5.0');
    });

    it('increments the largest numeric patch regardless of tag order', () => {
        expect(chooseBeta(releases, 'c'.repeat(40))).toBe('v0.5.11');
    });

    it('reuses the version assigned to an older source when it is retried', () => {
        expect(chooseBeta(releases, source)).toBe('v0.5.9');
    });

    it('ignores stable releases, unrelated tags and malformed patches', () => {
        const tags = ['stable', 'v1.0.0', 'v0.5.1-preview', 'v0.5.02'].map(tag => ({ tag, source }));
        expect(chooseBeta(tags, source)).toBe('v0.5.0');
    });

    it('fails if the same source was already published twice', () => {
        expect(() => chooseBeta(releases.map(entry => ({ ...entry, source })), source)).toThrow(/Conflicting/);
    });

    it('does not overflow the patch counter', () => {
        expect(() => chooseBeta([{ tag: 'v0.5.9007199254740991', source }], 'c'.repeat(40))).toThrow(/patch/);
    });

    it('rejects invalid version stamps without rewriting the workspace', () => {
        const dir = workspace();
        const before = json(join(dir, 'package.json'));
        expect(() => stampVersion(dir, '0.5.1-beta')).toThrow(/Invalid/);
        expect(json(join(dir, 'package.json'))).toEqual(before);
    });

    it('stamps all manifests without changing dependencies or other metadata', () => {
        const dir = workspace();
        stampVersion(dir, '0.5.11');
        expect(manifests).toHaveLength(10);
        for (const name of manifests) {
            expect(json(join(dir, name))).toEqual({ ...json(join(root, name)), version: '0.5.11' });
        }
    });
});

function repository() {
    const dir = workspace();
    const origin = join(dir, 'remote.git');
    const env = {
        PATH: join(dir, 'bin') + ':' + process.env.PATH,
        HOME: dir,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_ALLOW_PROTOCOL: 'file',
        GIT_TERMINAL_PROMPT: '0',
        GITHUB_REPOSITORY: 'test/tvemu',
        GH_TOKEN: 'local-test-only',
        NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE,
    };
    const exec = (program, ...args) =>
        execFileSync(program, args, { cwd: dir, env, encoding: 'utf8', stdio: 'pipe' }).trim();
    const git = (...args) => exec('git', ...args);
    const beta = (...args) => exec(process.execPath, 'scripts/beta.mjs', ...args);
    mkdirSync(join(dir, 'scripts'));
    copyFileSync(join(root, 'scripts/beta.mjs'), join(dir, 'scripts/beta.mjs'));
    git('init', '--quiet', '--initial-branch=main');
    git('config', 'user.name', 'Release Test');
    git('config', 'user.email', 'test@example.invalid');
    git('add', ...manifests, 'scripts/beta.mjs');
    git('commit', '--quiet', '-m', 'First build');
    git('init', '--bare', '--quiet', origin);
    git('remote', 'add', 'origin', origin);
    git('push', '--quiet', 'origin', 'main');
    const source = git('rev-parse', 'HEAD');
    env.GITHUB_SHA = source;
    const log = join(dir, 'calls');
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'bin/package.json'), '{"type":"commonjs"}');
    writeFileSync(join(dir, 'bin/gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync('calls', JSON.stringify(args) + '\\n');
if (args[0] === 'api') {
    console.log(JSON.stringify([fs.existsSync('draft.json') ? [JSON.parse(fs.readFileSync('draft.json', 'utf8'))] : []]));
} else if (args[0] === 'release' && ['create', 'edit'].includes(args[1])) {
    fs.writeFileSync('draft.json', JSON.stringify({tag_name: args[2], draft: args[1] === 'create', prerelease: true}));
} else if (args[0] !== 'release' || args[1] !== 'upload' || process.env.FAIL_UPLOAD) {
    process.exit(1);
}
`, { mode: 0o755 });
    const calls = () => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const assets = version => {
        const folder = join(dir, 'release');
        mkdirSync(folder, { recursive: true });
        const file = `tvemu-${version}-macos-arm64.zip`;
        const contents = Buffer.from('test archive');
        writeFileSync(join(folder, file), contents);
        writeFileSync(join(folder, 'SHA256SUMS'), createHash('sha256').update(contents).digest('hex') + '  ' + file + '\n');
    };
    return { dir, source, env, beta, git, calls, assets };
}

describe('release workflow in an isolated local repository', () => {
    it('rejects stale commits, invalid tags and damaged archives before pushing a tag', () => {
        const { dir, source, env, beta, git, assets } = repository();
        env.GITHUB_SHA = 'd'.repeat(40);
        expect(() => beta('prepare')).toThrow(/Wrong source/);
        env.GITHUB_SHA = source;
        expect(() => beta('stamp', 'v1.0.0')).toThrow(/Invalid release tag/);
        expect(() => beta('publish', 'v0.5.1')).toThrow(/Unexpected beta/);
        assets('0.5.0');
        writeFileSync(join(dir, 'release/SHA256SUMS'), 'invalid');
        expect(() => beta('publish', 'v0.5.0')).toThrow(/checksum/);
        expect(git('ls-remote', '--tags', 'origin')).toBe('');
    }, 15000);

    it('updates the package versions on the release commit for the next patch only', () => {
        const { dir, beta, git, assets, source } = repository();
        git('tag', 'v0.5.0');
        const tag = beta('prepare');
        expect(tag).toBe('v0.5.1');
        beta('stamp', tag);
        expect(json(join(dir, 'package.json')).version).toBe('0.5.1');
        assets('0.5.1');
        beta('publish', tag);
        git('fetch', '--tags', 'origin');
        for (const name of manifests) {
            expect(JSON.parse(git('show', tag + ':' + name)).version).toBe('0.5.1');
        }
        expect(git('rev-parse', tag + '^')).toBe(source);
        expect(git('rev-parse', 'main')).toBe(source);
    }, 15000);

    it('refuses to overwrite an unrelated stable release or a mismatched draft tree', () => {
        const { dir, git, beta, assets } = repository();
        const tag = beta('prepare');
        assets('0.5.0');
        const draft = join(dir, 'draft.json');
        writeFileSync(draft, JSON.stringify({ tag_name: tag, prerelease: false, draft: false }));
        expect(() => beta('publish', tag)).toThrow(/Conflicting release/);
        writeFileSync(draft, JSON.stringify({ tag_name: tag, prerelease: true, draft: true }));
        const tree = git('rev-parse', 'HEAD^{tree}');
        const commit = git('commit-tree', tree, '-p', 'HEAD', '-m', 'Release ' + tag + ' beta');
        git('tag', tag, commit);
        writeFileSync(join(dir, 'unexpected'), 'unrelated staged file');
        git('add', 'unexpected');
        expect(() => beta('publish', tag)).toThrow(/Unexpected tag contents/);
        expect(git('ls-remote', '--tags', 'origin')).toBe('');
    }, 20000);

    it('resumes an interrupted draft, keeps main unchanged and never duplicates a published beta', () => {
        const { source, env, beta, git, calls, assets } = repository();
        const tag = beta('prepare');
        expect(tag).toBe('v0.5.0');
        assets('0.5.0');
        env.FAIL_UPLOAD = '1';
        expect(() => beta('publish', tag)).toThrow();
        expect(calls().some(args => args.includes('edit'))).toBe(false);
        expect(calls().find(args => args[1] === 'create')).toEqual(
            expect.arrayContaining(['--draft', '--prerelease', '--verify-tag', '--latest=false']),
        );
        expect(git('rev-parse', tag + '^')).toBe(source);
        git('fetch', '--tags', 'origin');
        const original = git('rev-parse', tag + '^{commit}');
        expect(git('ls-remote', '--tags', 'origin')).toBe(original + '\trefs/tags/' + tag);
        delete env.FAIL_UPLOAD;
        expect(beta('prepare')).toBe(tag);
        beta('publish', tag);
        expect(calls().filter(args => args[1] === 'create')).toHaveLength(1);
        expect(calls().filter(args => args[1] === 'upload')).toHaveLength(2);
        expect(calls().find(args => args[1] === 'edit')).toEqual(
            expect.arrayContaining(['--draft=false', '--prerelease', '--latest=false']),
        );
        const count = calls().length;
        beta('publish', tag);
        expect(calls().slice(count).every(args => args[0] === 'api')).toBe(true);
        expect(git('rev-parse', tag + '^{commit}')).toBe(original);
        expect(git('ls-remote', 'origin', 'refs/heads/main')).toBe(source + '\trefs/heads/main');
    }, 20000);
});

describe('beta automation', () => {
    it('triggers on main pushes only and reserves write access for the job after validation', () => {
        const workflow = readFileSync(join(root, '.github/workflows/beta.yml'), 'utf8');
        const [validation, publication] = workflow.split(/^  publish:\s*$/m);
        expect(validation).toMatch(/^on:\s+push:\s+branches: \[main\]\s+concurrency:/m);
        expect(validation).toContain('queue: max');
        expect(validation).toContain('contents: read');
        expect(validation).not.toContain('contents: write');
        expect(validation).toContain('pnpm test');
        expect(validation).toContain('bash scripts/package-macos.sh');
        expect(validation).toContain('shasum -a 256 -c SHA256SUMS');
        expect(publication).toContain('needs: build');
        expect(publication).toContain('contents: write');
        expect(publication).toContain('node scripts/beta.mjs publish');
    });
});
