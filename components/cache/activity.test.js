import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createActivityRouter, prepareDashboardActivity } from './activity.js';

test('dashboard renders only the first ten rows without altering cached history', () => {
    const blocks = Array.from({ length: 15 }, (_, i) => ({ hash: `block-${i}` }));
    const transactions = Array.from({ length: 25 }, (_, i) => ({ hash: `tx-${i}` }));
    const data = { pbaasList: [{ blockchain: 'VRSC', latestBlocks: blocks, latestTransactions: transactions }] };
    const [network] = prepareDashboardActivity(data).pbaasList;
    assert.equal(network.latestBlocks.length, 10);
    assert.equal(network.latestBlocksCount, 15);
    assert.equal(network.latestTransactions.length, 10);
    assert.equal(network.latestTransactionsCount, 25);
    assert.equal(data.pbaasList[0].latestTransactions.length, 25);
});

test('only consecutive transactions with a known matching block hide their time', () => {
    const transactions = [
        { block: 1 }, { block: 1 }, { block: 0 }, { block: 0 }, {}, {}, { block: 2 }
    ];
    const data = { pbaasList: [{ latestTransactions: transactions }] };
    const rows = prepareDashboardActivity(data).pbaasList[0].latestTransactions;
    assert.deepEqual(rows.map((item) => item.hideTime), [false, true, false, true, false, false, false]);
    assert.equal(transactions[1].hideTime, undefined);
});

test('activity endpoint pages cached rows after a stable hash and reports missing cursors', async (t) => {
    const blocks = Array.from({ length: 15 }, (_, i) => ({ hash: `block-${i}` }));
    let transactions = Array.from({ length: 25 }, (_, i) => ({
        hash: `tx-${i}`,
        block: i <= 10 ? 100 : i <= 12 ? 99 : undefined
    }));
    let cacheAvailable = true;
    const app = express();
    app.set('views', new URL('../../views', import.meta.url).pathname);
    app.set('view engine', 'hbs');
    app.engine('hbs', (file, options, callback) => callback(null, JSON.stringify({
        items: options.latestBlocks || options.latestTransactions
    })));
    app.use('/activity', createActivityRouter(async () => cacheAvailable
        ? { pbaasList: [{ blockchain: 'VRSC', latestBlocks: blocks, latestTransactions: transactions }] }
        : { cachetimestamp: 'N/A' }));
    const server = await new Promise((resolve) => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
    const base = `http://127.0.0.1:${server.address().port}/activity`;

    transactions = [{ hash: 'new-tx' }, ...transactions];
    let response = await fetch(`${base}/VRSC/transactions?after=tx-9`);
    let result = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(result.html).items.map((item) => item.hash),
        Array.from({ length: 10 }, (_, i) => `tx-${i + 10}`));
    assert.deepEqual(JSON.parse(result.html).items.slice(0, 4).map((item) => item.hideTime),
        [true, false, true, false]);
    assert.equal(result.remaining, 5);

    response = await fetch(`${base}/VRSC/blocks?after=block-9`);
    result = await response.json();
    assert.equal(JSON.parse(result.html).items.length, 5);
    assert.equal(result.remaining, 0);
    assert.equal((await fetch(`${base}/VRSC/transactions?after=evicted`)).status, 409);
    assert.equal((await fetch(`${base}/VRSC/invalid?after=tx-9`)).status, 400);
    assert.equal((await fetch(`${base}/missing/blocks?after=block-9`)).status, 404);
    cacheAvailable = false;
    assert.equal((await fetch(`${base}/VRSC/blocks?after=block-9`)).status, 503);
});
