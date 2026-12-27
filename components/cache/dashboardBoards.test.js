import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../../public/dashboard-boards.js', import.meta.url), 'utf8');
const settings = { cards: [{ cardId: 'b', visible: false }], darkmode: true };

function fixture(storage = new Map(), { ids = ['a', 'b', 'c'], failWrites = false, premium = true } = {}) {
    const elements = new Map();
    let focused;
    let nextId = 0;
    let premiumListener;
    class Element {
        constructor() {
            this.children = [];
            this.events = new Map();
            this.attributes = new Map();
            this.classes = new Set();
            this.hidden = true;
            this.classList = {
                contains: value => this.classes.has(value),
                toggle: (value, enabled) => enabled ? this.classes.add(value) : this.classes.delete(value)
            };
        }
        set id(value) { this.identifier = value; elements.set(value, this); }
        get id() { return this.identifier; }
        set className(value) { this.classes = new Set(value.split(' ')); }
        append(...nodes) { this.children.push(...nodes); nodes.forEach(node => { node.parentElement = this; }); }
        replaceChildren() { this.children = []; }
        setAttribute(name, value) { this.attributes.set(name, value); }
        removeAttribute(name) { this.attributes.delete(name); }
        querySelector(selector) { return this.children.find(child => child.classList.contains(selector.slice(1))); }
        addEventListener(name, listener) { this.events.set(name, listener); }
        fire(name, data = {}) { this.events.get(name)?.({ preventDefault() {}, ...data }); }
        focus() { focused = this; }
        click() { this.clicks = (this.clicks ?? 0) + 1; this.fire('click'); }
        select() {}
        getBoundingClientRect() { return { left: 0, right: 100 }; }
        showModal() { this.open = true; }
        close() { this.open = false; this.fire('close'); }
    }
    for (const id of ['dashboard-board-tabs', 'dashboard-board-panel', 'dashboard-board-status',
        'dashboard-board-empty', 'dashboard-board-title-dialog', 'dashboard-board-title-form',
        'dashboard-board-title', 'dashboard-board-title-error', 'dashboard-board-add', 'dashboard-board-title-cancel',
        'dashboard-board-delete-dialog', 'dashboard-board-delete-message', 'dashboard-board-delete-error',
        'dashboard-board-delete-confirm', 'dashboard-board-delete-cancel', 'dashboard-board-controls',
        'dashboard-layout-access-status', 'verus-login-button']) {
        new Element().id = id;
    }
    for (const id of ids) {
        const card = new Element();
        card.id = id;
        card.className = 'card';
        elements.get('dashboard-board-panel').append(card);
        const menu = new Element();
        menu.id = `menu-${id}`;
        const icon = new Element();
        icon.className = 'side-menu-item-icon';
        menu.append(icon);
    }
    const events = [];
    const errors = [];
    const context = {
        document: {
            getElementById: id => elements.get(id),
            createElement: () => new Element(),
            dispatchEvent: event => events.push(event.type)
        },
        Event,
        crypto: { randomUUID: () => `new-${++nextId}` },
        initialSettings: settings,
        dashboardPremiumAccess: {
            isActive: () => premium,
            subscribe(listener) { premiumListener = listener; listener({ premiumActive: premium, message: 'Premium required.' }); }
        },
        localStorage: {
            getItem: key => storage.get(key) ?? null,
            setItem(key, value) {
                if (failWrites) throw new Error('Storage full');
                storage.set(key, value);
            }
        },
        console: { error: (...args) => errors.push(args) }
    };
    runInNewContext(`${source}\ninitDashboardBoards(initialSettings);\nglobalThis.manager = dashboardBoards;`, context);
    return {
        manager: context.manager, storage, errors, events,
        element: id => elements.get(id),
        add: () => elements.get('dashboard-board-add').fire('click'),
        select: id => elements.get(`board-tab-${id}`).fire('click'),
        rename: id => elements.get(`board-edit-${id}`).fire('click'),
        remove: id => elements.get(`board-delete-${id}`).fire('click'),
        confirmRemoval: () => elements.get('dashboard-board-delete-confirm').fire('click'),
        setFailWrites: value => { failWrites = value; },
        setPremium: (value, message = 'Premium required.') => { premium = value; premiumListener({ premiumActive: value, message }); },
        visible: () => ids.filter(id => !elements.get(id).classList.contains('hide')),
        state: () => JSON.parse(storage.get('dashboardBoards')),
        focused: () => focused,
        status: elements.get('dashboard-board-status')
    };
}

test('initial board migrates visibility and order without changing legacy or global dark-mode settings', () => {
    const legacy = JSON.stringify(settings);
    const storage = new Map([['settings', legacy], ['cardOrder', '["c","a","b"]']]);
    const ui = fixture(storage);
    assert.deepEqual(ui.visible(), ['a', 'c']);
    assert.deepEqual(Array.from(ui.manager.getOrder()), ['c', 'a', 'b']);
    assert.equal(ui.state().boards[0].title, 'board');
    assert.equal(ui.state().activeId, 'board');
    assert.equal(storage.get('settings'), legacy);
    assert.equal(storage.get('cardOrder'), '["c","a","b"]');
    assert.equal(ui.element('menu-b').children[0].classList.contains('side-menu-item-selected'), false);
});

test('empty boards retain independent visibility and ordering, selected board and future-card defaults after reload', () => {
    const storage = new Map([['cardOrder', '["a","c","b"]']]);
    const ui = fixture(storage);
    ui.add();
    assert.deepEqual(ui.visible(), []);
    assert.equal(ui.element('dashboard-board-empty').hidden, false);
    ui.manager.setCards([{ cardId: 'c', visible: true }, { cardId: 'offline', visible: true }]);
    ui.manager.setOrder(['offline', 'c', 'b', 'a']);
    ui.select('board');
    assert.deepEqual(ui.visible(), ['a', 'c']);
    assert.deepEqual(Array.from(ui.manager.getOrder()), ['a', 'c', 'b']);
    ui.manager.setCards([{ cardId: 'a', visible: true }], false);
    ui.select('new-1');
    assert.deepEqual(ui.visible(), ['c']);
    assert.equal(ui.element('menu-c').children[0].classList.contains('side-menu-item-selected'), true);
    const restored = fixture(storage, { ids: ['a', 'b', 'c', 'd'] });
    assert.equal(restored.state().activeId, 'new-1');
    assert.deepEqual(restored.visible(), ['c']);
    assert.deepEqual(Array.from(restored.manager.getOrder()), ['offline', 'c', 'b', 'a']);
    assert.ok(restored.manager.getCards().some(card => card.cardId === 'offline' && card.visible));
    restored.select('board');
    assert.deepEqual(restored.visible(), ['a']);
});

test('show/hide all updates only the active board and controls visibility of newly available cards', () => {
    const ui = fixture();
    ui.add();
    ui.manager.setCards([], true);
    assert.deepEqual(ui.visible(), ['a', 'b', 'c']);
    ui.select('board');
    ui.manager.setCards([], false);
    assert.deepEqual(ui.visible(), []);
    ui.select('new-1');
    const restored = fixture(ui.storage, { ids: ['a', 'b', 'c', 'new-card'] });
    assert.deepEqual(restored.visible(), ['a', 'b', 'c', 'new-card']);
    restored.select('board');
    assert.deepEqual(restored.visible(), []);
});

test('renaming renders titles as text, cancel preserves names and blank titles are rejected', () => {
    const ui = fixture();
    ui.add();
    ui.rename('board');
    ui.element('dashboard-board-title').value = '  Stats <b>&</b>  ';
    ui.element('dashboard-board-title-form').fire('submit');
    assert.equal(ui.element('board-tab-board').textContent, 'Stats <b>&</b>');
    assert.equal(ui.state().boards[0].title, 'Stats <b>&</b>');
    assert.equal(ui.state().activeId, 'new-1');
    assert.equal(ui.focused(), ui.element('board-edit-board'));
    ui.rename('board');
    ui.element('dashboard-board-title').value = 'discard';
    ui.element('dashboard-board-title-cancel').fire('click');
    assert.equal(ui.state().boards[0].title, 'Stats <b>&</b>');
    ui.rename('board');
    ui.element('dashboard-board-title').value = '   ';
    ui.element('dashboard-board-title-form').fire('submit');
    assert.equal(ui.element('dashboard-board-title-error').textContent, 'Enter a board title.');
    assert.equal(ui.element('dashboard-board-title-dialog').open, true);
});

test('keyboard tab navigation changes selected tab, panel label and persisted board', () => {
    const ui = fixture();
    ui.add();
    ui.add();
    ui.element('board-tab-new-2').fire('keydown', { key: 'Home' });
    assert.equal(ui.state().activeId, 'board');
    ui.element('board-tab-board').fire('keydown', { key: 'ArrowLeft' });
    assert.equal(ui.state().activeId, 'new-2');
    ui.element('board-tab-new-2').fire('keydown', { key: 'ArrowRight' });
    assert.equal(ui.state().activeId, 'board');
    ui.element('board-tab-board').fire('keydown', { key: 'End' });
    assert.equal(ui.element('dashboard-board-panel').attributes.get('aria-labelledby'), 'board-tab-new-2');
    assert.equal(ui.element('board-tab-new-2').attributes.get('aria-selected'), 'true');
    assert.equal(ui.focused(), ui.element('board-tab-new-2'));
});

test('corrupt layouts are reported and remain untouched until an explicit user change', () => {
    for (const raw of ['not-json', '{}', JSON.stringify({ activeId: 'missing', boards: [] }),
        JSON.stringify({ activeId: 'board', boards: [{
            id: 'board', title: 'board', cards: [{ cardId: 'a', visible: 'yes' }], order: [], defaultVisible: true
        }] })]) {
        const storage = new Map([['dashboardBoards', raw]]);
        const ui = fixture(storage);
        assert.deepEqual(ui.visible(), ['a', 'c']);
        assert.equal(ui.status.hidden, false);
        assert.match(ui.status.textContent, /could not be loaded/);
        assert.equal(storage.get('dashboardBoards'), raw);
        assert.equal(ui.errors.length, 1);
    }
});

test('storage failures leave usable live boards but explicitly warn that changes are not saved', () => {
    const ui = fixture(new Map(), { failWrites: true });
    ui.add();
    ui.manager.setCards([{ cardId: 'b', visible: true }]);
    assert.deepEqual(ui.visible(), ['b']);
    assert.equal(ui.status.hidden, false);
    assert.match(ui.status.textContent, /could not be saved/);
    assert.equal(ui.storage.has('dashboardBoards'), false);
    assert.throws(() => ui.manager.setOrder(['b', 'a', 'c']), /Storage full/);
});

test('the first board remains protected after renaming', () => {
    const ui = fixture();
    ui.rename('board');
    ui.element('dashboard-board-title').value = 'Home';
    ui.element('dashboard-board-title-form').fire('submit');
    ui.add();
    assert.equal(ui.element('board-delete-board'), undefined);
    ui.confirmRemoval();
    assert.equal(ui.state().boards.length, 2);
    assert.match(ui.element('dashboard-board-delete-error').textContent, /first board cannot be deleted/);
});

test('cancelling deletion preserves the selected board and all saved layouts', () => {
    const ui = fixture();
    ui.add();
    ui.manager.setCards([{ cardId: 'c', visible: true }]);
    const saved = ui.storage.get('dashboardBoards');
    ui.remove('new-1');
    assert.equal(ui.element('dashboard-board-delete-dialog').open, true);
    assert.equal(ui.focused(), ui.element('dashboard-board-delete-cancel'));
    ui.element('dashboard-board-delete-cancel').fire('click');
    assert.equal(ui.storage.get('dashboardBoards'), saved);
    assert.deepEqual(ui.visible(), ['c']);
});

test('deleting the selected board restores the first layout and stays deleted after reload', () => {
    const ui = fixture(new Map([['cardOrder', '["c","a","b"]']]));
    const first = ui.state().boards[0];
    ui.add();
    ui.manager.setCards([{ cardId: 'b', visible: true }]);
    ui.remove('new-1');
    const events = ui.events.length;
    ui.confirmRemoval();
    assert.deepEqual(ui.state().boards, [first]);
    assert.equal(ui.state().activeId, 'board');
    assert.deepEqual(ui.visible(), ['a', 'c']);
    assert.deepEqual(Array.from(ui.manager.getOrder()), ['c', 'a', 'b']);
    assert.equal(ui.events.length, events + 1);
    assert.equal(ui.focused(), ui.element('board-tab-board'));
    assert.equal(ui.element('dashboard-board-delete-dialog').open, false);
    const restored = fixture(ui.storage);
    assert.equal(restored.state().boards.length, 1);
    assert.deepEqual(restored.visible(), ['a', 'c']);
});

test('deleting an inactive board does not change the selected layout or trigger an order restore', () => {
    const ui = fixture();
    ui.add();
    ui.add();
    ui.manager.setCards([{ cardId: 'b', visible: true }]);
    ui.manager.setOrder(['b', 'c', 'a']);
    const selected = ui.state().boards[2];
    const events = ui.events.length;
    ui.remove('new-1');
    ui.confirmRemoval();
    assert.equal(ui.state().activeId, 'new-2');
    assert.deepEqual(ui.state().boards, [ui.state().boards[0], selected]);
    assert.deepEqual(ui.visible(), ['b']);
    assert.deepEqual(Array.from(ui.manager.getOrder()), ['b', 'c', 'a']);
    assert.equal(ui.events.length, events);
});

test('failed deletion keeps both the live and saved board and allows retry', () => {
    const ui = fixture();
    ui.add();
    ui.manager.setCards([{ cardId: 'b', visible: true }]);
    const saved = ui.storage.get('dashboardBoards');
    ui.remove('new-1');
    ui.setFailWrites(true);
    ui.confirmRemoval();
    assert.equal(ui.storage.get('dashboardBoards'), saved);
    assert.deepEqual(ui.visible(), ['b']);
    assert.equal(ui.element('dashboard-board-delete-dialog').open, true);
    assert.match(ui.element('dashboard-board-delete-error').textContent, /could not be deleted/);
    assert.equal(ui.errors.length, 1);
    ui.setFailWrites(false);
    ui.confirmRemoval();
    assert.equal(ui.state().boards.length, 1);
    assert.equal(ui.state().activeId, 'board');
});

test('inactive premium uses normal visibility, blocks board operations and preserves saved layouts', () => {
    const storage = new Map([['settings', JSON.stringify(settings)]]);
    const paid = fixture(storage);
    paid.add();
    paid.manager.setCards([{ cardId: 'b', visible: true }]);
    paid.manager.setOrder(['b', 'c', 'a']);
    const saved = storage.get('dashboardBoards');
    const ui = fixture(storage, { premium: false });
    assert.deepEqual(ui.visible(), ['a', 'c']);
    assert.deepEqual(Array.from(ui.manager.getOrder()), []);
    assert.equal(ui.element('dashboard-board-controls').hidden, false);
    assert.equal(ui.element('dashboard-board-tabs').children.length, 1);
    assert.equal(ui.element('board-tab-board').attributes.get('aria-selected'), 'true');
    assert.equal(ui.element('dashboard-board-panel').attributes.get('aria-labelledby'), 'board-tab-board');
    assert.equal(ui.element('board-edit-board'), undefined);
    ui.select('board');
    ui.element('board-tab-board').fire('keydown', { key: 'End' });
    assert.equal(storage.get('dashboardBoards'), saved);
    ui.add();
    assert.equal(ui.element('verus-login-button').clicks, 1);
    ui.confirmRemoval();
    ui.element('dashboard-board-title-form').fire('submit');
    assert.throws(() => ui.manager.setOrder(['c', 'b', 'a']), /active premium/);
    assert.equal(storage.get('dashboardBoards'), saved);
    ui.manager.setCards([], false);
    assert.deepEqual(ui.visible(), []);
    ui.manager.setCards(ui.manager.getCards().map(card => ({ ...card, visible: card.cardId === 'c' })));
    assert.deepEqual(ui.visible(), ['c']);
    assert.equal(JSON.parse(storage.get('settings')).darkmode, true);
    assert.equal(storage.get('dashboardBoards'), saved);
    ui.setPremium(true);
    assert.equal(ui.status.hidden, true);
    const restored = fixture(storage, { premium: true });
    assert.deepEqual(restored.visible(), ['b']);
    assert.deepEqual(Array.from(restored.manager.getOrder()), ['b', 'c', 'a']);
});

test('losing and regaining premium restores the normal and saved layouts without overwriting either', () => {
    const ui = fixture(new Map([['settings', JSON.stringify(settings)]]));
    ui.add();
    ui.manager.setCards([{ cardId: 'b', visible: true }]);
    const saved = ui.storage.get('dashboardBoards');
    ui.setPremium(false);
    assert.deepEqual(ui.visible(), ['a', 'c']);
    assert.equal(ui.element('dashboard-board-tabs').children.length, 1);
    assert.equal(ui.element('board-tab-board').attributes.get('aria-selected'), 'true');
    ui.manager.setCards([], true);
    ui.setPremium(true);
    assert.deepEqual(ui.visible(), ['b']);
    assert.equal(ui.element('dashboard-board-tabs').children.length, 2);
    assert.equal(ui.element('board-tab-new-1').attributes.get('aria-selected'), 'true');
    assert.equal(ui.storage.get('dashboardBoards'), saved);
    ui.setPremium(false);
    assert.deepEqual(ui.visible(), ['a', 'b', 'c']);
});

test('access loss closes pending edit and delete dialogs and prevents their changes', () => {
    const ui = fixture();
    ui.add();
    ui.rename('new-1');
    const saved = ui.storage.get('dashboardBoards');
    ui.setPremium(false);
    assert.equal(ui.element('dashboard-board-title-dialog').open, false);
    ui.element('dashboard-board-title-form').fire('submit');
    assert.equal(ui.storage.get('dashboardBoards'), saved);
    ui.setPremium(true);
    ui.remove('new-1');
    ui.setPremium(false);
    assert.equal(ui.element('dashboard-board-delete-dialog').open, false);
    ui.confirmRemoval();
    assert.equal(ui.storage.get('dashboardBoards'), saved);
});

test('first migration waits for premium and includes free visibility changes made while locked', () => {
    const ui = fixture(new Map([['settings', JSON.stringify(settings)], ['cardOrder', '["c","b","a"]']]), { premium: false });
    assert.equal(ui.storage.has('dashboardBoards'), false);
    ui.manager.setCards([{ cardId: 'a', visible: false }]);
    ui.setPremium(true);
    assert.deepEqual(ui.visible(), ['b', 'c']);
    assert.deepEqual(ui.state().boards[0].order, ['c', 'b', 'a']);
});

test('plus opens the account without creating a board while access is inactive or checking', () => {
    const ui = fixture(new Map(), { premium: false });
    assert.equal(ui.element('board-tab-board').textContent, 'board');
    ui.element('verus-login-button').disabled = true;
    ui.add();
    assert.match(ui.status.textContent, /Checking your login/);
    assert.equal(ui.element('verus-login-button').clicks, undefined);
    ui.element('verus-login-button').disabled = false;
    ui.add();
    assert.equal(ui.status.hidden, true);
    ui.add();
    assert.equal(ui.element('verus-login-button').clicks, 2);
    assert.equal(ui.storage.has('dashboardBoards'), false);
    ui.setPremium(true);
    ui.add();
    assert.equal(ui.element('verus-login-button').clicks, 2);
    assert.equal(ui.state().boards.length, 2);
    assert.deepEqual(ui.visible(), []);
});

test('the redundant login prompt is omitted while premium verification errors remain visible', () => {
    const ui = fixture(new Map(), { premium: false });
    ui.setPremium(false, 'Log in with your VerusID to use premium features.');
    assert.equal(ui.element('dashboard-layout-access-status').textContent, '');
    assert.equal(ui.element('dashboard-layout-access-status').hidden, true);
    ui.add();
    assert.equal(ui.element('verus-login-button').clicks, 1);
    ui.setPremium(false, 'Premium access check timed out. Open your account to retry.');
    assert.equal(ui.element('dashboard-layout-access-status').hidden, false);
    assert.match(ui.element('dashboard-layout-access-status').textContent, /timed out/);
});
