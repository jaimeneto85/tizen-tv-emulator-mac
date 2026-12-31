import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const betaPattern = /^v0\.5\.(0|[1-9]\d*)$/;
const exec = (program, ...args) => execFileSync(program, args, { encoding: 'utf8', maxBuffer: 32 << 20 }).trim();
const git = (...args) => exec('git', ...args);

export function chooseBeta(tags, source) {
    const betas = tags.filter(({ tag }) => betaPattern.test(tag));
    const matches = betas.filter((entry) => entry.source === source);
    if (matches.length > 1) throw Error('Conflicting beta tags for the same source');
    if (matches.length) return matches[0].tag;
    const patch = betas.reduce((next, { tag }) => Math.max(next, Number(tag.slice(5)) + 1), 0);
    if (!Number.isSafeInteger(patch)) throw Error('Invalid beta patch');
    return 'v0.5.' + patch;
}

export function stampVersion(root, version) {
    if (!betaPattern.test('v' + version)) throw Error('Invalid beta version');
    const manifests = ['package.json', ...readdirSync(join(root, 'packages'), { withFileTypes: true })
        .filter((entry) => entry.isDirectory()).map(({ name }) => join('packages', name, 'package.json'))];
    const updates = manifests.map((file) => {
        const manifest = JSON.parse(readFileSync(join(root, file), 'utf8'));
        manifest.version = version;
        return JSON.stringify(manifest, null, 4) + '\n';
    });
    manifests.forEach((file, index) => writeFileSync(join(root, file), updates[index]));
    return manifests;
}

function tagHistory() {
    return git('tag', '--list', 'v0.5.*').split('\n').filter((tag) => betaPattern.test(tag)).map((tag) => {
        const [parent, subject] = git('show', '-s', '--format=%P%n%s', 'refs/tags/' + tag + '^{commit}').split('\n');
        return { tag, source: subject === 'Release ' + tag + ' beta' ? parent : null };
    });
}

async function validatedFiles(tag) {
    const archive = 'tvemu-' + tag.slice(1) + '-macos-arm64.zip';
    const hash = createHash('sha256');
    for await (const chunk of createReadStream('release/' + archive)) hash.update(chunk);
    const expected = hash.digest('hex') + '  ' + archive;
    if (readFileSync('release/SHA256SUMS', 'utf8').trim() !== expected) throw Error('Invalid release checksum');
    return ['release/' + archive, 'release/SHA256SUMS'];
}

async function publish(tag, source, tags) {
    if (tag !== chooseBeta(tags, source)) throw Error('Unexpected beta tag. Retry with current tags.');
    const releases = JSON.parse(exec('gh', 'api', 'repos/{owner}/{repo}/releases?per_page=100', '--paginate', '--slurp')).flat();
    const release = releases.find((item) => item.tag_name === tag);
    const existing = tags.some((item) => item.tag === tag);
    if (release && (!existing || !release.prerelease)) throw Error('Conflicting release for ' + tag);
    if (release && !release.draft) return;

    const files = await validatedFiles(tag);
    const manifests = stampVersion('.', tag.slice(1));
    git('add', '--', ...manifests);
    const tree = git('write-tree');
    const ref = 'refs/tags/' + tag;
    if (existing) {
        if (tree !== git('rev-parse', ref + '^{tree}')) throw Error('Unexpected tag contents');
    } else {
        const commit = git('-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
            'commit-tree', tree, '-p', source, '-m', 'Release ' + tag + ' beta');
        git('tag', tag, commit);
        git('push', 'origin', ref);
    }
    if (!release) {
        const notes = [
            'Apple Silicon · macOS 14 or later. Extract the ZIP and move tvemu.app to Applications.',
            'Open tvemu.app and choose Try demo or select a trusted .wgt or .tpk file. The first launch downloads Chromium M130 and verifies its checksum. Node.js and .NET are included. This ad hoc signed beta is not notarized.',
            'Source commit ' + source + '. Verify the download with shasum -a 256 -c SHA256SUMS.',
        ].join('\n\n');
        exec('gh', 'release', 'create', tag, '--draft', '--prerelease', '--verify-tag', '--latest=false',
            '--generate-notes', '--title', 'tvemu ' + tag + ' Beta', '--notes', notes);
    }
    exec('gh', 'release', 'upload', tag, ...files, '--clobber');
    exec('gh', 'release', 'edit', tag, '--draft=false', '--prerelease', '--latest=false', '--verify-tag');
}

async function main([command, tag]) {
    const source = git('rev-parse', 'HEAD');
    if (process.env.GITHUB_SHA && source !== process.env.GITHUB_SHA) throw Error('Wrong source revision');
    if (command === 'prepare') return console.log(chooseBeta(tagHistory(), source));
    if (!betaPattern.test(tag)) throw Error('Invalid release tag');
    if (command === 'stamp') return stampVersion('.', tag.slice(1));
    if (command === 'publish') return publish(tag, source, tagHistory());
    throw Error('Unknown release action');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    await main(process.argv.slice(2));
}
