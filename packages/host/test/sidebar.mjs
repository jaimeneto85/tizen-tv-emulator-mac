import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { strToU8, zipSync } from 'fflate';
import { CdpClient, fetchPageTargetWsUrl, waitForDevToolsActivePort } from '../../engine/dist/cdp.js';

const output = resolve(process.argv[2] ?? 'coverage/sidebar');
const profile = process.env.TVEMU_TEST_PROFILE ?? 'tizen-10.0';
const home = await mkdtemp(join(tmpdir(), 'tvemu-sidebar-'));
const cli = join(import.meta.dirname, '../dist/cli.js');
const env = { ...process.env, TVEMU_HOME: home, TVEMU_DEBUG_WINDOW: '1' };
const run = (...args) => execFileSync(process.execPath, [cli, ...args], { env, timeout: 15000 });
const mcp = (name, args = {}) => {
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    const { result } = JSON.parse(
        execFileSync(process.execPath, [cli, 'mcp'], { env, input: input + '\n', timeout: 15000, maxBuffer: 8e6 }),
    );
    assert.ok(!result.isError, result.content[0].text);
    return result.content[0];
};

async function fixture(id, blue) {
    const config = `<widget xmlns="http://www.w3.org/ns/widgets" xmlns:tizen="http://tizen.org/ns/widgets" id="http://example.com/${id}.App" version="1.0.0">
        <tizen:application id="${id}.App" package="${id}" required_version="5.5"/><content src="index.html"/><name>${id}</name>
    </widget>`;
    const html = `<!doctype html><meta charset="utf-8"><style>
        body { margin:0; color:white; background:#0e1730; font:42px system-ui }
        main { padding:145px }
        div { display:flex; gap:48px }
        b { padding:80px; border-radius:40px; background:#243152 }
        .active { background:#7bedcc; color:#142034 }
        output { display:block; margin-top:60px }
        input { font:inherit; width:620px; margin-top:45px; border-radius:12px; padding:20px; }
        </style><main>TVEMU &nbsp; / &nbsp; ${id}<h1>Escolha uma atividade</h1>
        <div><b>Caminhada</b><b>Corrida</b><b>Yoga</b></div><output></output><input placeholder="Buscar atividade"></main><script>
        var historyKeys = [], selected = 0;
        function render() {
            document.body.style.backgroundColor = 'rgb(' + (20 + historyKeys.length * 8) + ',35,${blue})';
            document.querySelectorAll('b').forEach(function(b,i){b.className=i===selected?'active':''});
            document.querySelector('output').textContent = historyKeys.length ? 'Comandos recebidos · ' + historyKeys.length + ' · ' + historyKeys[historyKeys.length-1] : 'Use o controle lateral';
        }
        window.onkeydown = function(e) {
            if (e.target.tagName === 'INPUT') return;
            historyKeys.push(e.keyCode);
            selected = (selected + (e.keyCode === 37 ? 2 : 1)) % 3;
            render();
        };
        render();
    </script>`;
    const file = join(home, id + '.wgt');
    await writeFile(file, zipSync({ 'config.xml': strToU8(config), 'index.html': strToU8(html) }));
    return file;
}

async function until(probe, description, timeout = 6000) {
    const start = performance.now();
    while (performance.now() - start < timeout) {
        if (await probe()) return;
        await pause(20);
    }
    throw new Error('Timed out waiting for ' + description);
}

let launcher, panel, engine, recorder;
const exitReason = () => (launcher.exitCode === null ? null : String(launcher.exitCode));
async function connect(dir) {
    const { port } = await waitForDevToolsActivePort(join(home, 'profiles', dir), exitReason, 20000);
    return CdpClient.connect(await fetchPageTargetWsUrl(port));
}
async function evaluate(client, expression) {
    const { result, exceptionDetails } = await client.send('Runtime.evaluate', { expression, returnByValue: true });
    assert.ok(!exceptionDetails, result.description);
    return result.value;
}
const ui = (expression) => evaluate(panel, expression);
const keys = () => evaluate(engine, 'historyKeys');
const expanded = () => ui('document.querySelector("#toggle-remote")?.getAttribute("aria-expanded")');
const shot = async (name) => {
    const { data } = await panel.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(output, name + '.png'), Buffer.from(data, 'base64'));
};
async function screenMatches(count, blue = 64) {
    return ui(`(() => {
        const image = document.querySelector('#tv-screen');
        if (!image?.naturalWidth) return false;
        const context = document.createElement('canvas').getContext('2d');
        context.drawImage(image,0,0);
        const [r,g,b] = context.getImageData(24,24,1,1).data;
        return Math.abs(r - ${20 + count * 8}) < 4 && Math.abs(g - 35) < 4 && Math.abs(b - ${blue}) < 4;
    })()`);
}
async function click(selector) {
    const point = await ui(`(() => {
        const element=document.querySelector('${selector}');
        element.scrollIntoView({block:'nearest'});
        const rect=element.getBoundingClientRect();
        return {x:rect.left+rect.width/2,y:rect.top+rect.height/2};
    })()`);
    await clickPoint(point);
}
async function clickPoint(point) {
    for (const type of ['mousePressed', 'mouseReleased']) {
        await panel.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    }
}
async function typeInApp() {
    const input = await evaluate(
        engine,
        `(() => {
        const rect=document.querySelector('input').getBoundingClientRect();
        return {x:rect.left+rect.width/2, y:rect.top+rect.height/2};
    })()`,
    );
    const position = await ui(`(() => {
        const rect=document.querySelector('#tv-screen').getBoundingClientRect();
        const scale=Math.min(rect.width/1920,rect.height/1080);
        return {x:rect.left+rect.width/2+(${input.x}-960)*scale,y:rect.top+rect.height/2+(${input.y}-540)*scale};
    })()`);
    await clickPoint(position);
    await until(() => ui('document.querySelector("#tv-stage").dataset.editing==="true"'), 'input focus');
    for (const key of ['r', 'g', 'b', 'Backspace']) {
        const fields =
            key === 'Backspace'
                ? { key, code: key, windowsVirtualKeyCode: 8 }
                : { key, code: 'Key' + key.toUpperCase(), windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) };
        await panel.send('Input.dispatchKeyEvent', { type: 'keyDown', ...fields });
        await panel.send('Input.dispatchKeyEvent', { type: 'keyUp', ...fields });
    }
    await until(() => evaluate(engine, 'document.querySelector("input").value==="rg"'), 'typed characters');
    await pause(300);
    assert.equal(await evaluate(engine, 'document.querySelector("input").value'), 'rg');
    assert.deepEqual(await keys(), []);
    await shot('typing');
    await click('#tv-screen');
    await until(() => ui('document.querySelector("#tv-stage").dataset.editing==="false"'), 'focus release');
}
async function layout(open) {
    await until(async () => (await expanded()) === String(open), 'sidebar state');
    await pause(400);
    const dims = await ui(`(() => {
        const screen=document.querySelector('#tv-screen').getBoundingClientRect();
        const root=document.querySelector('#remote-root').getBoundingClientRect();
        const toggle=document.querySelector('#toggle-remote').getBoundingClientRect();
        return { natural: [document.querySelector("#tv-screen").naturalWidth,document.querySelector("#tv-screen").naturalHeight], width:screen.width, height:screen.height, right:screen.right, left:root.left, remoteWidth:root.width,
            visible:toggle.width>0 && toggle.right<=innerWidth && screen.left>=0 && screen.bottom<=innerHeight && root.right<=innerWidth+1 };
    })()`);
    assert.deepEqual(dims.natural, [1920, 1080]);
    assert.ok(dims.visible, JSON.stringify(dims));
    assert.equal(dims.remoteWidth > 0, open);
    if (open) assert.ok(dims.right <= dims.left + 1, JSON.stringify(dims));
    return dims;
}
async function record() {
    if (!process.env.FFMPEG_PATH) return;
    const video = spawn(
        process.env.FFMPEG_PATH,
        [
            '-loglevel',
            'error',
            '-y',
            '-f',
            'image2pipe',
            '-framerate',
            '15',
            '-i',
            'pipe:0',
            '-vf',
            'scale=trunc(iw/2)*2:trunc(ih/2)*2',
            '-pix_fmt',
            'yuv420p',
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            join(output, 'sidebar.mp4'),
        ],
        { stdio: ['pipe', 'ignore', 'inherit'] },
    );
    const done = once(video, 'exit');
    let frame;
    panel.on('Page.screencastFrame', ({ data, sessionId }) => {
        frame = Buffer.from(data, 'base64');
        void panel.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
    const timer = setInterval(() => {
        if (frame && !video.stdin.writableNeedDrain) video.stdin.write(frame);
    }, 1000 / 15);
    recorder = async () => {
        clearInterval(timer);
        video.stdin.end();
        recorder = null;
        assert.equal((await done)[0], 0);
    };
    await panel.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 1440, maxHeight: 960 });
    await until(() => frame, 'first recorded frame');
}
async function start(file, ...flags) {
    for (const name of [profile, '_remote'])
        await rm(join(home, 'profiles', name, 'DevToolsActivePort'), { force: true });
    launcher = spawn(process.execPath, [cli, 'run', file, '--no-sdb', '--profile', profile, ...flags], {
        env,
        stdio: ['ignore', 'ignore', 'inherit'],
    });
    engine = await connect(profile);
    await until(() => evaluate(engine, 'typeof historyKeys==="object"'), 'WGT startup');
    if (!flags.length) {
        panel = await connect('_remote');
        await until(() => screenMatches(0), 'initial frame').catch(async (error) => {
            await shot('failed');
            console.log(
                await ui(
                    `(() => { const img = document.querySelector('#tv-screen'); if(!img?.naturalWidth) return document.querySelector('#tv-status')?.textContent; const c = document.createElement('canvas').getContext('2d'); c.drawImage(img,0,0); return [img.naturalWidth,img.naturalHeight,...c.getImageData(24,24,1,1).data] })()`,
                ),
            );
            throw error;
        });
        await layout(true);
    }
}
async function stopped() {
    await until(() => launcher.exitCode !== null && !existsSync(join(home, 'run.json')), 'host exit');
    const remaining = execFileSync('ps', ['-axo', 'command'], { encoding: 'utf8' })
        .split('\n')
        .filter((line) => line.includes(home));
    assert.equal(remaining.length, 0, 'orphaned processes');
    panel = engine = launcher = null;
}

try {
    await mkdir(output, { recursive: true });
    await symlink(join(process.env.TVEMU_HOME ?? join(homedir(), '.tvemu'), 'engines'), join(home, 'engines'));
    const fitness = await fixture('Fitness', 64);
    const mobility = await fixture('Mobility', 99);
    await start(fitness);
    const initial = await layout(true);
    console.log(initial);
    await shot('open');
    await record();
    await pause(650);
    const startClick = performance.now();
    await click('[data-key="ArrowRight"]');
    await until(() => screenMatches(1), 'first key frame');
    console.log('Click to displayed image (ms)', Math.round(performance.now() - startClick));
    assert.deepEqual(await keys(), [39]);
    await pause(650);
    const key = { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 };
    await panel.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key });
    await until(async () => (await keys()).length >= 3, 'held direction repeat');
    await panel.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
    await pause(120);
    const held = await keys();
    assert.ok(held.slice(1).every((code) => code === 37));
    await until(() => screenMatches(held.length), 'final frame of held direction');
    await pause(400);
    assert.deepEqual(await keys(), held);
    await click('#toggle-remote');
    const collapsed = await layout(false);
    assert.ok(
        collapsed.width > initial.width || collapsed.height > initial.height,
        JSON.stringify({ initial, collapsed }),
    );
    await shot('collapsed');
    await pause(500);
    await click('#toggle-remote');
    await layout(true);
    assert.deepEqual(await keys(), held);
    mcp('tv_key', { keys: ['Enter'] });
    assert.deepEqual(await keys(), [...held, 13]);
    await until(() => screenMatches(held.length + 1), 'MCP key frame');
    run('run', mobility);
    await until(() => screenMatches(0, 99), 'second app screen');
    engine = await connect(profile);
    await typeInApp();
    await pause(750);
    await recorder?.();
    const { windowId } = await panel.send('Browser.getWindowForTarget');
    await panel.send('Browser.setWindowBounds', { windowId, bounds: { width: 850, height: 600 } });
    await layout(true);
    await shot('resized');
    await panel.send('Page.enable');
    const loaded = new Promise((resolve) => {
        const remove = panel.on('Page.loadEventFired', () => {
            remove();
            resolve();
        });
    });
    await panel.send('Page.reload', { ignoreCache: true });
    await Promise.race([
        loaded,
        pause(5000, null, { ref: false }).then(() => {
            throw Error('Page reload timed out');
        }),
    ]);
    await until(() => screenMatches(0, 99), 'image after reload');
    assert.equal(await evaluate(engine, 'document.querySelector("input").value'), 'rg');
    await layout(true);
    await shot('reloaded');
    const cliFile = join(output, 'cli.png');
    run('screenshot', cliFile);
    const png = await readFile(cliFile);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1920, 1080]);
    const capture = mcp('tv_screenshot', { path: join(output, 'mcp.png') });
    assert.equal(capture.mimeType, 'image/png');
    assert.ok(png.equals(Buffer.from(capture.data, 'base64')));
    await click('#toggle-remote');
    await layout(false);
    await panel.send('Page.close').catch(() => {});
    await stopped();
    await start(fitness);
    await shot('restart');
    run('stop');
    await stopped();
    for (const flag of ['--headless', '--no-remote']) {
        console.log('Starting', flag);
        await start(fitness, flag);
        assert.ok(
            !execFileSync('ps', ['-axo', 'command'], { encoding: 'utf8' }).includes(join(home, 'profiles', '_remote')),
        );
        run('stop');
        await stopped();
    }
    console.log('PASS WGT, controls, layout, MCP, CLI, app switch, shutdown, restart, headless, no-remote', profile);
} finally {
    await recorder?.();
    if (launcher && launcher.exitCode === null) {
        launcher.kill('SIGTERM');
        await until(() => launcher.exitCode !== null, 'cleanup');
    }
    await rm(home, { recursive: true, force: true });
}
