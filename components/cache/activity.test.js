import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import hbs from 'hbs';
import { createActivityRouter, prepareDashboardActivity, prepareOnchainTransactions } from './activity.js';

test('onchain chart counts full cached history in rolling hourly buckets at the network check time', () => {
    const end = 2_000_000;
    const start = end - 24 * 3600;
    const blocks = [
        { height: 15, timestamp: end, txCount: 2 },
        { height: 14, timestamp: end - 3599, txCount: 3 },
        { height: 13, timestamp: end - 7200, txCount: 4 },
        { height: 12, timestamp: end + 1, txCount: 99 },
        ...Array.from({ length: 10 }, (_, i) => ({ height: 11 - i, timestamp: end - 7201, txCount: 1 })),
        { height: 1, timestamp: start, txCount: 7 },
        { height: 0, timestamp: start - 1, txCount: 99 }
    ];
    const data = { cacheTimestampMs: (end + 10000) * 1000, pbaasList: [{
        activityAsOfMs: end * 1000, latestBlocks: blocks
    }] };
    const network = prepareDashboardActivity(data).pbaasList[0];
    const chart = network.onchainTransactions.periods[0];
    assert.equal(network.latestBlocks.length, 10);
    assert.equal(chart.total, 26);
    assert.equal(chart.incomplete, false);
    assert.equal(chart.buckets.length, 24);
    assert.equal(chart.buckets[0].count, 7);
    assert.equal(chart.buckets[22].count, 4);
    assert.equal(chart.buckets[23].count, 5);
    assert.equal(chart.buckets[1].count, 0);
    assert.equal(chart.buckets[1].available, true);
});

test('seven- and thirty-day charts count daily buckets with independent coverage', () => {
    const day = 86400;
    const end = 10_000_000;
    const blocks = [
        { height: 5, timestamp: end, txCount: 1 },
        { height: 4, timestamp: end - day, txCount: 2 },
        { height: 3, timestamp: end - 7 * day, txCount: 3 },
        { height: 2, timestamp: end - 30 * day, txCount: 4 },
        { height: 1, timestamp: end - 31 * day, txCount: 100 }
    ];
    const [hourly, weekly, monthly] = prepareDashboardActivity({
        cacheTimestampMs: end * 1000, pbaasList: [{ latestBlocks: blocks }]
    }).pbaasList[0].onchainTransactions.periods;
    assert.equal(hourly.total, 3);
    assert.equal(weekly.total, 6);
    assert.equal(monthly.total, 10);
    assert.equal(weekly.buckets.length, 7);
    assert.equal(monthly.buckets.length, 30);
    assert.equal(weekly.buckets[0].count, 3);
    assert.equal(weekly.buckets[6].count, 3);
    assert.equal(monthly.buckets[0].count, 4);
    assert.equal(monthly.buckets[0].label, '30d');
    assert.equal(monthly.incomplete, false);

    const limitedBlocks = blocks.slice(0, 3);
    const weeklyPartial = prepareOnchainTransactions(limitedBlocks, end * 1000, 7);
    const monthlyPartial = prepareOnchainTransactions(limitedBlocks, end * 1000, 30);
    assert.equal(weeklyPartial.incomplete, false);
    assert.equal(monthlyPartial.incomplete, true);
    assert.equal(monthlyPartial.buckets[0].available, false);
    assert.equal(monthlyPartial.buckets[29].count, 3);
});

test('onchain chart distinguishes missing history from zero counts and handles invalid or absent data', () => {
    const end = 2_000_000;
    const blocks = [
        { height: 10, timestamp: end - 60, txCount: 3 },
        { height: 9, timestamp: end - 2 * 3600 - 20, txCount: 2 }
    ];
    const result = prepareOnchainTransactions(blocks, end * 1000);
    assert.equal(result.incomplete, true);
    assert.equal(result.total, 5);
    assert.equal(result.buckets[0].available, false);
    assert.equal(result.buckets[21].count, 2);
    assert.equal(result.buckets[22].available, true);
    assert.equal(result.buckets[22].count, 0);
    assert.equal(prepareOnchainTransactions([], end * 1000).available, false);
    assert.equal(prepareOnchainTransactions([{ timestamp: end, txCount: null }], end * 1000).available, false);
    const malformed = prepareOnchainTransactions([...blocks, { height: 8 }], end * 1000);
    assert.equal(malformed.incomplete, true);
    assert.equal(malformed.buckets[22].available, false);
    assert.equal(prepareOnchainTransactions([{ height: 0, timestamp: end - 100, txCount: 1 }], end * 1000).incomplete, false);
});

test('onchain chart partial renders unavailable buckets and initializes transaction labels', async () => {
    const end = 2_000_000;
    const onchainTransactions = prepareDashboardActivity({
        cacheTimestampMs: end * 1000,
        pbaasList: [{ latestBlocks: [{ height: 10, timestamp: end - 60, txCount: 3 }] }]
    }).pbaasList[0].onchainTransactions;
    const render = hbs.handlebars.compile(await readFile(new URL('../../views/partials/onchainTransactionsCard.hbs', import.meta.url), 'utf8'));
    const html = render({ blockchain: 'VRSC', onchainTransactions });
    assert.match(html, /Incomplete history/);
    assert.match(html, />24H<\/button>/);
    assert.match(html, />7D<\/button>/);
    assert.match(html, />30D<\/button>/);
    const counts = html.match(/data-counts="([^"]+)"/)[1];
    const labels = html.match(/data-labels="([^"]+)"/)[1];
    let chart;
    const canvas = { dataset: { counts, labels }, getContext: () => ({}) };
    const source = await readFile(new URL('../../public/main-004.js', import.meta.url), 'utf8');
    runInNewContext(`${source}\ninitOnchainTransactionCharts();`, {
        document: { querySelectorAll: () => [canvas] },
        Chart: class { constructor(context, config) { chart = config; } }
    });
    assert.equal(chart.data.datasets[0].label, 'Transactions');
    assert.equal(chart.data.datasets[0].data[0], null);
    assert.equal(chart.data.datasets[0].data[23], 3);
    assert.match(render({ blockchain: 'VRSC', onchainTransactions: { available: false } }), /Transaction history unavailable/);
});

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
