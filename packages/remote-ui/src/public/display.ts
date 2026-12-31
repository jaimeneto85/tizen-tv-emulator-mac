export function usesLocalKeyboard(event: KeyboardEvent): boolean {
    const target = event.target as HTMLElement | null;
    if (!target) return false;
    if (target.tagName === 'BUTTON') return event.key === 'Enter' || event.key === ' ';
    return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

export function mountDisplay(token: string): void {
    const stage = document.getElementById('tv-stage')!;
    const image = document.getElementById('tv-screen') as HTMLImageElement;
    const status = document.getElementById('tv-status')!;
    const panel = document.getElementById('remote-root')!;
    const toggle = document.getElementById('toggle-remote')!;
    document.title = 'tvemu · TV Emulator';
    document.body.classList.add('with-display');
    stage.hidden = false;
    toggle.hidden = false;
    toggle.addEventListener('mousedown', (event) => event.preventDefault());
    toggle.addEventListener('click', () => {
        panel.hidden = !panel.hidden;
        const label = panel.hidden ? 'Show remote' : 'Hide remote';
        toggle.title = label;
        toggle.setAttribute('aria-label', label);
        toggle.setAttribute('aria-expanded', String(!panel.hidden));
        document.body.classList.toggle('remote-hidden', panel.hidden);
    });

    let channel: WebSocket | null = null;
    image.draggable = false;
    image.tabIndex = -1;
    image.addEventListener('click', (event) => {
        if (channel?.readyState !== WebSocket.OPEN || image.hidden || !image.naturalWidth) return;
        image.focus({ preventScroll: true });
        const box = image.getBoundingClientRect();
        const scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight);
        const x = (event.clientX - box.left - box.width / 2) / (image.naturalWidth * scale) + 0.5;
        const y = (event.clientY - box.top - box.height / 2) / (image.naturalHeight * scale) + 0.5;
        if (x >= 0 && x < 1 && y >= 0 && y < 1) channel.send(JSON.stringify({ type: 'click', x, y }));
    });
    window.addEventListener('keydown', (event) => {
        if (stage.dataset.editing !== 'true' || channel?.readyState !== WebSocket.OPEN || image.hidden) return;
        if (event.metaKey || event.ctrlKey || event.isComposing || usesLocalKeyboard(event)) return;
        if (event.key !== 'Backspace' && event.key !== 'Delete' && [...event.key].length !== 1) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        channel.send(JSON.stringify({ type: 'edit', key: event.key }));
    }, true);

    let frameUrl: string | null = null;
    function clearFrame(message: string): void {
        image.onload = image.onerror = null;
        image.hidden = true;
        stage.dataset.editing = 'false';
        image.removeAttribute('src');
        if (frameUrl) URL.revokeObjectURL(frameUrl);
        frameUrl = null;
        status.textContent = message;
        status.hidden = false;
    }

    function connect(): void {
        const socket = new WebSocket('ws://' + location.host + '/remote/display', token);
        channel = socket;
        socket.onmessage = ({ data }) => {
            if (data === 'editing' || data === 'navigation') {
                stage.dataset.editing = String(data === 'editing');
                return;
            }
            if (typeof data === 'string') {
                clearFrame(data === 'clear' ? 'Select an installed app to start' : 'Display unavailable');
                return;
            }
            if (frameUrl) URL.revokeObjectURL(frameUrl);
            frameUrl = URL.createObjectURL(data);
            const ready = () => {
                if (socket.readyState === WebSocket.OPEN) socket.send('ready');
            };
            image.onload = () => {
                status.hidden = true;
                image.hidden = false;
                ready();
            };
            image.onerror = () => {
                clearFrame('Waiting for the next frame');
                ready();
            };
            image.src = frameUrl;
        };
        socket.onclose = () => {
            clearFrame('Reconnecting to TV…');
            window.setTimeout(connect, 1000);
        };
    }
    connect();
}
