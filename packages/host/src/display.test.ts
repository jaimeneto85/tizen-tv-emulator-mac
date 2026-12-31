import { EventEmitter, once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PROFILES } from '@tvemu/engine';
import type { Engine } from '@tvemu/protocol';
import { describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { TvDisplay } from './display.js';
import { createHost } from './host.js';

function screen() {
    return Object.assign(new EventEmitter(), {
        readyState: WebSocket.OPEN,
        send: vi.fn(),
        terminate: vi.fn(),
    });
}

function source() {
    const setFrameListener = vi.fn<NonNullable<Engine['setFrameListener']>>().mockResolvedValue(undefined);
    return { setFrameListener, engine: { setFrameListener } as unknown as Engine };
}

describe('TV frame delivery', () => {
    it('retains only the newest pending frame, including the final update while the decoder is busy', () => {
        const display = new TvDisplay(randomUUID(), vi.fn());
        const socket = screen();
        const { engine, setFrameListener } = source();
        display.attach(engine);
        expect(setFrameListener).not.toHaveBeenCalled();
        display.connect(socket as unknown as WebSocket);
        const push = setFrameListener.mock.calls[0]![0]!;
        for (let i = 0; i < 100; i++) push(Buffer.from([i]));
        socket.emit('message', 'noise');
        expect(socket.send.mock.calls).toEqual([['clear'], [Buffer.from([0])]]);
        socket.emit('message', Buffer.from('ready'));
        socket.emit('message', 'ready');
        expect(socket.send.mock.calls).toEqual([['clear'], [Buffer.from([0])], [Buffer.from([99])]]);
        push(Buffer.from([100]));
        expect(socket.send).toHaveBeenLastCalledWith(Buffer.from([100]));
    });

    it('clears pending frames and ignores stale callbacks when another app replaces the engine', () => {
        const display = new TvDisplay(randomUUID(), vi.fn());
        const socket = screen();
        const first = source();
        const second = source();
        display.connect(socket as unknown as WebSocket);
        display.attach(first.engine);
        const stale = first.setFrameListener.mock.calls[0]![0]!;
        stale(Buffer.from('old'));
        stale(Buffer.from('pending'));
        display.attach(second.engine);
        expect(first.setFrameListener).toHaveBeenLastCalledWith(null);
        socket.send.mockClear();
        stale(Buffer.from('late'));
        socket.emit('message', 'ready');
        second.setFrameListener.mock.calls[0]![0]!(Buffer.from('new'));
        expect(socket.send.mock.calls).toEqual([[Buffer.from('new')]]);
    });

    it('handles reconnection and disconnect without accepting an old acknowledgement', () => {
        const display = new TvDisplay(randomUUID(), vi.fn());
        const old = screen();
        const active = screen();
        const { engine, setFrameListener } = source();
        display.attach(engine);
        display.connect(old as unknown as WebSocket);
        display.connect(active as unknown as WebSocket);
        expect(old.terminate).toHaveBeenCalledOnce();
        old.emit('close');
        const push = setFrameListener.mock.calls[1]![0]!;
        push(Buffer.from('A'));
        push(Buffer.from('B'));
        old.emit('message', 'ready');
        expect(active.send.mock.calls).toEqual([['clear'], [Buffer.from('A')]]);
        active.emit('error', new Error('network failure'));
        expect(active.terminate).toHaveBeenCalledOnce();
        active.emit('close');
        expect(setFrameListener).toHaveBeenLastCalledWith(null);
        push(Buffer.from('C'));
        expect(active.send).toHaveBeenCalledTimes(2);
    });

    it('keeps the host alive during a quick reload and stops it after the last window closes', () => {
        vi.useFakeTimers();
        try {
            const shutdown = vi.fn();
            const connected = vi.fn();
            const display = new TvDisplay(randomUUID(), vi.fn(), shutdown, connected);
            const old = screen();
            const active = screen();
            display.connect(old as unknown as WebSocket);
            old.emit('close');
            vi.advanceTimersByTime(2200);
            display.connect(active as unknown as WebSocket);
            vi.advanceTimersByTime(3000);
            expect(shutdown).not.toHaveBeenCalled();
            expect(connected).toHaveBeenCalledTimes(2);
            active.emit('close');
            expect(shutdown).not.toHaveBeenCalled();
            vi.advanceTimersByTime(3000);
            expect(shutdown).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });

    it('forwards only on-screen normalized coordinates and supported text input', () => {
        const display = new TvDisplay(randomUUID(), vi.fn());
        const socket = screen();
        const { engine, setFrameListener } = source();
        engine.clickDisplay = vi.fn().mockResolvedValue(undefined);
        engine.editDisplay = vi.fn().mockResolvedValue(undefined);
        display.connect(socket as unknown as WebSocket);
        display.attach(engine);
        const focus = setFrameListener.mock.calls[0]![1]!;
        focus(true);
        expect(socket.send).toHaveBeenLastCalledWith('editing');
        for (const payload of [
            null,
            {},
            { type: 'click', x: -1, y: 0 },
            { type: 'click', x: 0, y: 1 },
            { type: 'click', x: '0', y: 0 },
            { type: 'click', x: 0.2, y: 0.5 },
            { type: 'edit', key: 'Enter' },
            { type: 'edit', key: 'x'.repeat(500) },
            { type: 'edit', key: 'ç' },
            { type: 'edit', key: 'Backspace' },
            { type: 'edit', key: 'Delete' },
        ])
            socket.emit('message', JSON.stringify(payload));
        expect(vi.mocked(engine.clickDisplay).mock.calls).toEqual([[0.2, 0.5]]);
        expect(vi.mocked(engine.editDisplay).mock.calls).toEqual([['ç'], ['Backspace'], ['Delete']]);
        focus(false);
        expect(socket.send).toHaveBeenLastCalledWith('navigation');
    });

    it('reports the failure of a live stream but ignores failures from a previous app', async () => {
        const log = vi.fn();
        const display = new TvDisplay(randomUUID(), log);
        const socket = screen();
        const first = source();
        const second = source();
        display.connect(socket as unknown as WebSocket);
        first.setFrameListener.mockRejectedValueOnce(new Error('stale'));
        second.setFrameListener.mockRejectedValueOnce(new Error('current'));
        display.attach(first.engine);
        display.attach(second.engine);
        await Promise.resolve();
        expect(log).toHaveBeenCalledOnce();
        expect(log).toHaveBeenCalledWith(expect.stringContaining('current'));
        expect(socket.send).toHaveBeenLastCalledWith('unavailable');
    });
});

describe('display access', () => {
    it.each([false, true])(
        'requires loopback origin, session protocol and a visible host (headless=%s)',
        async (headless) => {
            const home = await mkdtemp(join(tmpdir(), 'tv-display-'));
            const token = randomUUID();
            const host = createHost({
                home,
                profile: DEFAULT_PROFILES[0]!,
                displayToken: token,
                headless,
                sdbPort: false,
            });
            await host.start();
            try {
                const { origin } = new URL(host.urls().remote);
                const url = origin.replace('http:', 'ws:') + '/remote/display';
                const rejected = async (protocol: string, requester?: string) => {
                    const socket = new WebSocket(url, protocol, { origin: requester });
                    try {
                        await expect(once(socket, 'open')).rejects.toThrow();
                    } finally {
                        socket.terminate();
                    }
                };
                await rejected(token, 'https://external.invalid');
                await rejected(token);
                await rejected(randomUUID(), origin);
                if (headless) {
                    await rejected(token, origin);
                } else {
                    const client = new WebSocket(url, token, { origin });
                    const [message, binary] = await once(client, 'message');
                    expect(binary).toBe(false);
                    expect(message.toString()).toBe('clear');
                    client.close();
                    await once(client, 'close');
                }
            } finally {
                await host.stop();
                await rm(home, { recursive: true, force: true });
            }
        },
    );
});
