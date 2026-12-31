import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountDisplay } from './public/display.js';

class FakeSocket {
    static OPEN = 1;
    static connections: FakeSocket[] = [];
    readyState = FakeSocket.OPEN;
    onmessage?: (event: { data: string | Blob }) => void;
    onclose?: () => void;
    send = vi.fn();
    constructor(
        readonly address: string,
        readonly protocol: string,
    ) {
        FakeSocket.connections.push(this);
    }
}

describe('visible emulator window', () => {
    let dom: JSDOM;
    let image: HTMLImageElement;
    let toggle: HTMLButtonElement;
    let panel: HTMLElement;
    let socket: FakeSocket;
    const revoke = vi.fn();

    beforeEach(async () => {
        const html = await readFile(new URL('./public/index.html', import.meta.url), 'utf8');
        dom = new JSDOM(html, { url: 'http://127.0.0.1:4299/remote/' });
        vi.stubGlobal('document', dom.window.document);
        vi.stubGlobal('window', dom.window);
        vi.stubGlobal('location', dom.window.location);
        vi.stubGlobal('WebSocket', FakeSocket);
        vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:one').mockReturnValue('blob:two');
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoke);
        image = document.querySelector('#tv-screen')!;
        toggle = document.querySelector('#toggle-remote')!;
        panel = document.querySelector('#remote-root')!;
        mountDisplay('test-session');
        socket = FakeSocket.connections[0]!;
    });

    afterEach(() => {
        dom.window.close();
        FakeSocket.connections.length = 0;
        revoke.mockClear();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('opens expanded and retains the same stream when hidden and shown again', () => {
        expect(socket.address).toBe('ws://127.0.0.1:4299/remote/display');
        expect(socket.protocol).toBe('test-session');
        expect(panel.hidden).toBe(false);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(toggle.getAttribute('aria-controls')).toBe(panel.id);
        toggle.click();
        expect(panel.hidden).toBe(true);
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(document.body.classList.contains('remote-hidden')).toBe(true);
        toggle.click();
        expect(panel.hidden).toBe(false);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(FakeSocket.connections).toHaveLength(1);
    });

    it('confirms decoded frames only after load, revokes old images and clears terminated apps', () => {
        socket.onmessage!({ data: new Blob() });
        expect(socket.send).not.toHaveBeenCalled();
        image.dispatchEvent(new dom.window.Event('load'));
        expect(image.hidden).toBe(false);
        expect(socket.send).toHaveBeenCalledWith('ready');
        socket.onmessage!({ data: new Blob() });
        expect(revoke).toHaveBeenCalledWith('blob:one');
        socket.onmessage!({ data: 'clear' });
        expect(revoke).toHaveBeenCalledWith('blob:two');
        expect(image.hidden).toBe(true);
        expect(image.hasAttribute('src')).toBe(false);
        image.dispatchEvent(new dom.window.Event('load'));
        expect(socket.send).toHaveBeenCalledOnce();
    });

    it('maps clicks inside the picture and ignores the padding around a letterboxed frame', () => {
        socket.onmessage!({ data: new Blob() });
        image.dispatchEvent(new dom.window.Event('load'));
        socket.send.mockClear();
        Object.defineProperties(image, { naturalWidth: { value: 1920 }, naturalHeight: { value: 1080 } });
        vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(new dom.window.DOMRect(20, 0, 960, 800));
        image.dispatchEvent(new dom.window.MouseEvent('click', { clientX: 500, clientY: 100 }));
        image.dispatchEvent(new dom.window.MouseEvent('click', { clientX: 500, clientY: 400 }));
        expect(socket.send.mock.calls).toEqual([[JSON.stringify({ type: 'click', x: 0.5, y: 0.5 })]]);
    });

    it('routes text only during editing and reserves keyboard shortcuts for the system', () => {
        socket.onmessage!({ data: new Blob() });
        image.dispatchEvent(new dom.window.Event('load'));
        socket.send.mockClear();
        const press = (key: string, metaKey = false) =>
            dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, metaKey, cancelable: true }));
        expect(press('r')).toBe(true);
        socket.onmessage!({ data: 'editing' });
        expect(press('r')).toBe(false);
        expect(press('v', true)).toBe(true);
        expect(press('ArrowLeft')).toBe(true);
        socket.onmessage!({ data: 'navigation' });
        expect(press('g')).toBe(true);
        expect(socket.send.mock.calls).toEqual([[JSON.stringify({ type: 'edit', key: 'r' })]]);
    });

    it('leaves local fields and button activation alone while TV editing is active', () => {
        socket.onmessage!({ data: new Blob() });
        image.dispatchEvent(new dom.window.Event('load'));
        socket.onmessage!({ data: 'editing' });
        socket.send.mockClear();
        const press = (element: HTMLElement, key: string) =>
            element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        for (const tag of ['input', 'textarea', 'select', 'div']) {
            const element = document.createElement(tag);
            if (tag === 'div') Object.defineProperty(element, 'isContentEditable', { value: true });
            panel.appendChild(element);
            expect(press(element, 'g')).toBe(true);
        }
        expect(press(toggle, ' ')).toBe(true);
        expect(press(toggle, 'Enter')).toBe(true);
        expect(press(toggle, 'g')).toBe(false);
        expect(socket.send.mock.calls).toEqual([[JSON.stringify({ type: 'edit', key: 'g' })]]);
    });

    it('unblocks the stream after a decoding failure and clears the frame on disconnect', () => {
        socket.onmessage!({ data: new Blob() });
        image.dispatchEvent(new dom.window.Event('error'));
        expect(socket.send).toHaveBeenCalledWith('ready');
        expect(image.hidden).toBe(true);
        socket.onmessage!({ data: new Blob() });
        image.dispatchEvent(new dom.window.Event('load'));
        expect(image.hidden).toBe(false);
        socket.onclose!();
        expect(image.hidden).toBe(true);
        expect(document.querySelector('#tv-status')?.textContent).toContain('Reconnecting');
    });
});
