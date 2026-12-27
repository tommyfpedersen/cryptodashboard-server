import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../../public/premium-access.js', import.meta.url), 'utf8');
const response = expiresAt => Response.json({ success: true, data: {
    premiumActive: true, checkoutAvailable: true, expiresAt
} });

function fixture(initial = () => response(220000)) {
    let now = 100000;
    let provider = initial;
    let timerId = 0;
    const timers = new Map();
    const events = new Map();
    const requests = [];
    const errors = [];
    class Clock extends Date { static now() { return now; } }
    const context = {
        AbortController, Date: Clock,
        document: {
            visibilityState: 'visible',
            addEventListener: (name, handler) => events.set(name, handler)
        },
        fetch: (url, options) => {
            requests.push({ url, options });
            return provider(options);
        },
        setTimeout: (callback, delay) => {
            const id = ++timerId;
            timers.set(id, { callback, delay });
            return id;
        },
        clearTimeout: id => timers.delete(id),
        console: { error: (...args) => errors.push(args) }
    };
    runInNewContext(`${source}\ninitDashboardPremiumAccess();\nglobalThis.watcher = dashboardPremiumAccess;`, context);
    return {
        watcher: context.watcher, timers, requests, errors,
        ready: () => new Promise(resolve => setImmediate(resolve)),
        setProvider: value => { provider = value; },
        setNow: value => { now = value; },
        event: name => events.get(name)(),
        fireTimer(delay) {
            const [id, timer] = [...timers.entries()].find(([, timer]) => timer.delay === delay);
            timers.delete(id);
            return timer.callback();
        }
    };
}

test('multiple premium consumers share one authenticated check and its bounded polling', async () => {
    const ui = fixture();
    const boards = [];
    const balance = [];
    ui.watcher.subscribe(value => boards.push(value.premiumActive));
    ui.watcher.subscribe(value => balance.push(value.premiumActive));
    assert.equal(ui.watcher.isActive(), false);
    await ui.ready();
    assert.deepEqual(boards, [false, true]);
    assert.deepEqual(balance, [false, true]);
    assert.equal(ui.requests.length, 1);
    assert.equal(ui.requests[0].url, '/auth/premium-access');
    assert.equal(ui.requests[0].options.credentials, 'same-origin');
    assert.equal(ui.requests[0].options.cache, 'no-store');
    ui.setProvider(() => Response.json({ success: true, data: {
        premiumActive: false, checkoutAvailable: true, expiresAt: null
    } }));
    await ui.fireTimer(60000);
    assert.equal(ui.watcher.isActive(), false);
    assert.equal(boards.at(-1), false);
    assert.equal(balance.at(-1), false);
    assert.equal(ui.timers.size, 0);
});

test('a session change locks every consumer immediately and ignores the previous account response', async () => {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const ui = fixture(() => pending);
    const states = [];
    ui.watcher.subscribe(value => states.push(value.premiumActive));
    ui.setProvider(() => Response.json({ success: false, error: 'Not logged in.' }, { status: 401 }));
    await ui.event('verus-session-changed');
    assert.equal(ui.requests[0].options.signal.aborted, true);
    finish(response(220000));
    await ui.ready();
    assert.equal(ui.watcher.isActive(), false);
    assert.ok(states.every(value => value === false));
});

test('stalled checks lock all consumers at ten seconds and cannot unlock with late responses', async () => {
    const ui = fixture();
    await ui.ready();
    let finish;
    ui.setProvider(() => new Promise(resolve => { finish = resolve; }));
    const check = ui.event('verus-premium-changed');
    assert.equal(ui.watcher.isActive(), true);
    ui.fireTimer(10000);
    assert.equal(ui.requests.at(-1).options.signal.aborted, true);
    assert.equal(ui.watcher.isActive(), false);
    assert.equal(ui.errors.length, 1);
    finish(response(220000));
    await check;
    assert.equal(ui.watcher.isActive(), false);
});

test('expiry is enforced even before timers run and shortens the recheck deadline', async () => {
    const ui = fixture(() => response(101000));
    const states = [];
    ui.watcher.subscribe(value => states.push(value));
    await ui.ready();
    assert.ok([...ui.timers.values()].some(timer => timer.delay === 1000));
    ui.setNow(100500);
    let finish;
    ui.setProvider(() => new Promise(resolve => { finish = resolve; }));
    const check = ui.event('visibilitychange');
    assert.ok([...ui.timers.values()].some(timer => timer.delay === 500));
    ui.setNow(101000);
    assert.equal(ui.watcher.isActive(), false);
    ui.fireTimer(500);
    assert.equal(states.at(-1).premiumActive, false);
    assert.match(states.at(-1).message, /expired/);
    finish(response(220000));
    await check;
    assert.equal(ui.watcher.isActive(), false);
});

test('malformed, unavailable and disabled access never unlock premium consumers', async () => {
    for (const provider of [
        () => Response.json({ success: false, error: 'Verification unavailable.' }, { status: 503 }),
        () => Response.json({ success: true, data: { premiumActive: true, checkoutAvailable: true, expiresAt: null } }),
        () => Response.json({ success: true, data: { premiumActive: true, checkoutAvailable: false, expiresAt: 220000 } }),
        () => Promise.reject(new Error('Network unavailable.'))
    ]) {
        const ui = fixture(provider);
        const states = [];
        ui.watcher.subscribe(value => states.push(value));
        await ui.ready();
        assert.equal(ui.watcher.isActive(), false);
        assert.ok(states.every(value => !value.premiumActive));
        assert.notEqual(states.at(-1).message, 'Checking premium access...');
        assert.equal(ui.timers.size, 0);
    }
});
