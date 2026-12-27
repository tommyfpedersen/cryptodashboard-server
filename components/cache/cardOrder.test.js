import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../../public/card-order.js', import.meta.url), 'utf8');

function fixture(storage = new Map(), { hidden = [], failWrites = false, premium = true } = {}) {
    const documentEvents = new Map();
    const frames = new Map();
    const scrolls = [];
    let frameId = 0;
    let hit;
    let focused;
    let premiumListener;
    class Element {
        constructor(tag = 'div') {
            this.tag = tag;
            this.children = [];
            this.events = new Map();
            this.classes = new Set();
            this.classList = {
                contains: value => this.classes.has(value),
                add: (...values) => values.forEach(value => this.classes.add(value)),
                remove: (...values) => values.forEach(value => this.classes.delete(value))
            };
            this.hidden = false;
            this.textContent = '';
            this.captures = new Set();
        }
        set className(value) { this.classes = new Set(value.split(' ')); }
        get nextSibling() {
            const siblings = this.parentElement?.children ?? [];
            return siblings[siblings.indexOf(this) + 1] ?? null;
        }
        append(...nodes) { nodes.forEach(node => this.insertBefore(node, null)); }
        insertBefore(node, reference) {
            if (node === reference) return;
            if (node.parentElement) {
                const siblings = node.parentElement.children;
                siblings.splice(siblings.indexOf(node), 1);
            }
            const index = reference ? this.children.indexOf(reference) : this.children.length;
            assert.ok(index >= 0);
            this.children.splice(index, 0, node);
            node.parentElement = this;
        }
        querySelector(selector) { return this.children.find(child => child.classList.contains(selector.slice(1))) ?? null; }
        closest(selector) { return this.classList.contains(selector.slice(1)) ? this : this.parentElement?.closest(selector); }
        setAttribute(name, value) { this[name] = value; }
        addEventListener(name, listener) { this.events.set(name, listener); }
        fire(name, data = {}) {
            return this.events.get(name)?.({ button: 0, isPrimary: true, pointerId: 1, clientX: 10, clientY: 110,
                preventDefault() {}, ...data });
        }
        setPointerCapture(id) { this.captures.add(id); }
        hasPointerCapture(id) { return this.captures.has(id); }
        releasePointerCapture(id) { this.captures.delete(id); }
        focus() { focused = this; }
        scrollIntoView() {}
        getBoundingClientRect() { return this.rect; }
    }
    const section = new Element();
    const body = new Element('body');
    const cards = new Map();
    const markers = [];
    for (const [index, id] of ['a', 'b', 'c'].entries()) {
        if (index !== 1) {
            const marker = new Element('span');
            marker.className = 'project';
            marker.id = `group-${index}`;
            markers.push(marker);
            section.append(marker);
        }
        const card = new Element();
        card.id = id;
        card.className = hidden.includes(id) ? 'card hide' : 'card';
        card.rect = { left: index * 110, top: 100, width: 100, height: 100 };
        const title = new Element();
        title.className = 'card-title';
        title.textContent = `Card ${id}`;
        card.append(title);
        cards.set(id, card);
        section.append(card);
    }
    runInNewContext(`${source}\ninitCardOrder();`, {
        document: {
            body,
            querySelector: () => section,
            createElement: tag => new Element(tag),
            elementFromPoint: () => hit,
            addEventListener: (name, listener) => documentEvents.set(name, listener)
        },
        dashboardBoards: {
            getOrder: () => JSON.parse(storage.get('cardOrder') ?? '[]'),
            setOrder(value) {
                if (failWrites) throw new Error('Storage full');
                storage.set('cardOrder', JSON.stringify(value));
            }
        },
        dashboardPremiumAccess: {
            isActive: () => premium,
            subscribe(listener) { premiumListener = listener; listener({ premiumActive: premium }); }
        },
        console: { error() {} },
        setTimeout: () => 1, clearTimeout() {},
        requestAnimationFrame(callback) { const id = ++frameId; frames.set(id, callback); return id; },
        cancelAnimationFrame: id => frames.delete(id),
        window: { innerHeight: 900, scrollBy: (_x, y) => scrolls.push(y) }
    });
    return {
        storage, markers, section, card: id => cards.get(id),
        handle: id => cards.get(id).querySelector('.card-reorder-handle'),
        order: () => section.children.filter(child => child.classList.contains('card')).map(child => child.id),
        status: body.children[0],
        hit: id => { hit = cards.get(id); },
        escape: () => documentEvents.get('keydown')({ key: 'Escape', preventDefault() {} }),
        switchBoard: order => {
            storage.set('cardOrder', JSON.stringify(order));
            documentEvents.get('dashboard-board-changed')();
        },
        focused: () => focused,
        setPremium: value => { premium = value; premiumListener({ premiumActive: value }); },
        expire: () => { premium = false; },
        frames, scrolls,
        frame() {
            const [id, callback] = frames.entries().next().value;
            frames.delete(id);
            callback();
        }
    };
}

test('keyboard moves across groups persist after refresh without changing visibility settings or replacing cards', () => {
    const settings = JSON.stringify({ cards: [{ cardId: 'b', visible: false }], darkmode: true });
    const storage = new Map([['settings', settings]]);
    const ui = fixture(storage);
    const card = ui.card('a');
    ui.handle('a').fire('keydown', { key: 'End' });
    assert.deepEqual(ui.order(), ['b', 'c', 'a']);
    assert.equal(ui.card('a'), card);
    assert.equal(ui.focused(), ui.handle('a'));
    assert.equal(storage.get('settings'), settings);
    assert.deepEqual(JSON.parse(storage.get('cardOrder')), ['b', 'c', 'a']);
    assert.deepEqual(fixture(storage).order(), ['b', 'c', 'a']);
});

test('hidden cards retain their stored order while keyboard movement skips them', () => {
    const ui = fixture(new Map(), { hidden: ['b'] });
    ui.handle('a').fire('keydown', { key: 'ArrowRight' });
    assert.deepEqual(ui.order(), ['b', 'c', 'a']);
    assert.equal(ui.card('b').classList.contains('hide'), true);
    ui.handle('a').fire('keydown', { key: 'Home' });
    assert.deepEqual(ui.order(), ['b', 'a', 'c']);
});

test('new cards follow saved cards and temporarily absent card IDs survive subsequent moves', () => {
    const storage = new Map([['cardOrder', JSON.stringify(['offline-card', 'b'])]]);
    const ui = fixture(storage);
    assert.deepEqual(ui.order(), ['b', 'a', 'c']);
    ui.handle('b').fire('keydown', { key: 'End' });
    assert.deepEqual(JSON.parse(storage.get('cardOrder')), ['offline-card', 'a', 'c', 'b']);
    assert.deepEqual(fixture(storage).order(), ['a', 'c', 'b']);
});

test('switching boards cancels dragging and restores the selected order or the original default order', () => {
    const ui = fixture();
    ui.handle('a').fire('keydown', { key: 'End' });
    ui.handle('b').fire('pointerdown');
    ui.hit('c');
    ui.handle('b').fire('pointermove', { clientX: 305 });
    ui.switchBoard([]);
    assert.deepEqual(ui.order(), ['a', 'b', 'c']);
    assert.equal(ui.handle('b').hasPointerCapture(1), false);
    ui.switchBoard(['c', 'b', 'a']);
    assert.deepEqual(ui.order(), ['c', 'b', 'a']);
});

test('dragging previews a destination and commits only on release', () => {
    const ui = fixture();
    const handle = ui.handle('a');
    handle.fire('pointerdown', { pointerType: 'touch' });
    ui.hit('b');
    handle.fire('pointermove', { clientX: 195, pointerType: 'touch' });
    assert.deepEqual(ui.order(), ['a', 'b', 'c']);
    assert.equal(ui.card('b').classList.contains('card-drop-after'), true);
    handle.fire('pointerup');
    assert.deepEqual(ui.order(), ['b', 'a', 'c']);
    assert.deepEqual(JSON.parse(ui.storage.get('cardOrder')), ['b', 'a', 'c']);
    assert.equal(ui.card('b').classList.contains('card-drop-after'), false);
});

test('Escape and cancelled pointers discard previews without saving a move', () => {
    for (const cancel of [ui => ui.escape(), ui => ui.handle('c').fire('pointercancel')]) {
        const ui = fixture();
        ui.handle('c').fire('pointerdown', { clientX: 230 });
        ui.hit('a');
        ui.handle('c').fire('pointermove', { clientX: 20 });
        cancel(ui);
        assert.deepEqual(ui.order(), ['a', 'b', 'c']);
        assert.equal(ui.storage.has('cardOrder'), false);
        assert.equal(ui.card('a').classList.contains('card-drop-before'), false);
        assert.equal(ui.handle('c').hasPointerCapture(1), false);
    }
});

test('dragging at viewport edges scrolls and cancellation stops the animation loop', () => {
    for (const [y, amount] of [[885, 20], [5, -20]]) {
        const ui = fixture();
        ui.handle('a').fire('pointerdown');
        ui.hit('b');
        ui.handle('a').fire('pointermove', { clientX: 195, clientY: y });
        ui.frame();
        assert.deepEqual(ui.scrolls, [amount]);
        assert.equal(ui.frames.size, 1);
        ui.handle('a').fire('pointercancel');
        assert.equal(ui.frames.size, 0);
        assert.equal(ui.storage.has('cardOrder'), false);
    }
});

test('corrupt saved orders and storage failures are explicit without disabling card controls', () => {
    for (const value of ['invalid JSON', '{"a":1}', '["a","a"]']) {
        const ui = fixture(new Map([['cardOrder', value]]));
        assert.deepEqual(ui.order(), ['a', 'b', 'c']);
        assert.match(ui.status.textContent, /could not be loaded/);
        ui.handle('a').fire('keydown', { key: 'End' });
        assert.deepEqual(ui.order(), ['b', 'c', 'a']);
    }
    const ui = fixture(new Map(), { failWrites: true });
    ui.handle('a').fire('keydown', { key: 'End' });
    assert.deepEqual(ui.order(), ['b', 'c', 'a']);
    assert.match(ui.status.textContent, /could not be saved/);
    assert.doesNotMatch(ui.status.textContent, /Order saved/);
});

test('non-premium ordering is hidden and blocked without applying or overwriting the saved order', () => {
    const storage = new Map([['cardOrder', '["c","b","a"]']]);
    const ui = fixture(storage, { premium: false });
    assert.deepEqual(ui.order(), ['a', 'b', 'c']);
    assert.equal(ui.handle('a').hidden, true);
    assert.equal(ui.handle('a').disabled, true);
    ui.handle('a').fire('keydown', { key: 'End' });
    ui.handle('a').fire('pointerdown');
    assert.deepEqual(ui.order(), ['a', 'b', 'c']);
    assert.equal(ui.handle('a').hasPointerCapture(1), false);
    assert.equal(storage.get('cardOrder'), '["c","b","a"]');
});

test('lost access cancels dragging and restores default order, with saved order returning on renewed access', () => {
    const ui = fixture();
    ui.handle('a').fire('keydown', { key: 'End' });
    const saved = ui.storage.get('cardOrder');
    ui.handle('b').fire('pointerdown');
    ui.hit('c');
    ui.handle('b').fire('pointermove', { clientX: 305 });
    ui.setPremium(false);
    assert.deepEqual(ui.order(), ['a', 'b', 'c']);
    assert.equal(ui.handle('b').hasPointerCapture(1), false);
    assert.equal(ui.frames.size, 0);
    assert.equal(ui.storage.get('cardOrder'), saved);
    ui.setPremium(true);
    assert.deepEqual(ui.order(), ['b', 'c', 'a']);
    assert.equal(ui.handle('a').hidden, false);
});

test('a drag cannot commit after expiry even before the access-change notification runs', () => {
    const ui = fixture();
    ui.handle('a').fire('pointerdown');
    ui.hit('c');
    ui.handle('a').fire('pointermove', { clientX: 305 });
    ui.expire();
    ui.handle('a').fire('pointerup');
    assert.deepEqual(ui.order(), ['a', 'b', 'c']);
    assert.equal(ui.storage.has('cardOrder'), false);
    assert.match(ui.status.textContent, /active premium/);
});
