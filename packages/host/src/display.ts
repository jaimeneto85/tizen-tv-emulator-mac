import type { Engine } from '@tvemu/protocol';
import { WebSocket } from 'ws';

export class TvDisplay {
    private engine: Engine | null = null;
    private socket: WebSocket | null = null;
    private pending: Buffer | null = null;
    private waiting = false;
    private generation = 0;

    private closeTimer?: NodeJS.Timeout;

    constructor(
        readonly token: string,
        private readonly log: (line: string) => void,
        private readonly onClosed?: () => void,
        private readonly onConnected?: () => void,
    ) {}

    connect(socket: WebSocket): void {
        clearTimeout(this.closeTimer);
        this.onConnected?.();
        this.socket?.terminate();
        this.socket = socket;
        socket.on('error', () => socket.terminate());
        socket.on('close', () => {
            if (socket === this.socket) {
                this.socket = null;
                this.attach(this.engine);
                if (this.onClosed) this.closeTimer = setTimeout(this.onClosed, 3000).unref();
            }
        });
        socket.on('message', (message) => {
            if (socket !== this.socket) return;
            const text = message.toString();
            if (text.length > 256) return;
            if (text !== 'ready') {
                this.handleInput(text);
                return;
            }
            this.waiting = false;
            if (this.pending) this.send(this.pending);
        });
        this.attach(this.engine);
    }

    attach(engine: Engine | null): void {
        const previous = this.engine;
        this.engine = engine;
        const generation = ++this.generation;
        this.pending = null;
        this.waiting = false;
        const socket = this.socket;
        if (socket?.readyState === WebSocket.OPEN) socket.send('clear');
        if (previous && (previous !== engine || !socket)) {
            void previous.setFrameListener?.(null).catch(() => {});
        }
        if (!engine || !socket) return;
        void engine.setFrameListener?.((frame) => {
            if (this.generation === generation) this.send(frame);
        }, (editing) => {
            if (generation === this.generation && socket.readyState === WebSocket.OPEN) {
                socket.send(editing ? 'editing' : 'navigation');
            }
        }).catch((error) => {
            if (this.generation !== generation) return;
            this.log(`[display] ${String(error)}`);
            if (socket.readyState === WebSocket.OPEN) socket.send('unavailable');
        });
    }

    private handleInput(text: string): void {
        if (!this.engine) return;
        let event: unknown;
        try {
            event = JSON.parse(text);
        } catch {
            return;
        }
        if (!event || typeof event !== 'object' || !('type' in event)) return;
        let operation: Promise<void> | undefined;
        if (event.type === 'click' && 'x' in event && 'y' in event) {
            const { x, y } = event;
            if (typeof x === 'number' && typeof y === 'number' && x >= 0 && x < 1 && y >= 0 && y < 1) {
                operation = this.engine.clickDisplay?.(x, y);
            }
        } else if (event.type === 'edit' && 'key' in event && typeof event.key === 'string') {
            const key = event.key;
            if (key === 'Backspace' || key === 'Delete' || [...key].length === 1) {
                operation = this.engine.editDisplay?.(key);
            }
        }
        void operation?.catch(() => this.log('[display] Input delivery failed'));
    }

    private send(frame: Buffer): void {
        if (this.waiting) {
            this.pending = frame;
            return;
        }
        if (this.socket?.readyState !== WebSocket.OPEN) return;
        this.waiting = true;
        this.pending = null;
        this.socket.send(frame);
    }
}
