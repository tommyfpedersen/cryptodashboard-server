import test from 'node:test';
import assert from 'node:assert/strict';
import { getLatestBlocks, getLatestBlockActivity } from './blockUtils.js';

test('initial activity fetch reports timestamp-based progress and avoids logging normal refreshes', async (t) => {
    const messages = [];
    t.mock.method(console, 'log', (message) => messages.push(message));
    t.mock.method(globalThis, 'fetch', async (url) => {
        const height = Number(url.split('/').pop());
        return Response.json({ result: {
            height, hash: `hash-${height}`, previousblockhash: `hash-${height - 1}`,
            time: 1_000_000 + height * 30, tx: []
        } });
    });

    await getLatestBlockActivity('http://localhost:9009/', 'progress-test', 1440);
    assert.match(messages[0], /progress-test started: 0\/1441 blocks; timestamp span unavailable/);
    assert.match(messages[1], /progress-test in progress: 1440\/1441 blocks; timestamp span 0\.50 days/);
    assert.match(messages[2], /progress-test complete: 1441\/1441 blocks; timestamp span 0\.50 days/);
    messages.length = 0;
    await getLatestBlockActivity('http://localhost:9009/', 'progress-test', 1441);
    assert.deepEqual(messages, []);
});

test('initial activity progress reports unavailable timestamps without guessing a day count', async (t) => {
    const messages = [];
    t.mock.method(console, 'log', (message) => messages.push(message));
    t.mock.method(globalThis, 'fetch', async (url) => {
        const height = Number(url.split('/').pop());
        return Response.json({ result: { height, time: height === 1 ? 1_000_000 : undefined, tx: [] } });
    });
    await getLatestBlockActivity('http://localhost:9009/', 'progress-no-time', 1);
    assert.match(messages.at(-1), /progress-no-time complete: 2\/2 blocks; timestamp span unavailable/);
});

test('block totals combine reward and normal transaction outputs', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ result: {
        height: 123,
        time: 1_796_809_600,
        tx: [
            { vin: [{ coinbase: 'reward' }], vout: [{ value: 2.85 }, { value: 0.15 }, { value: 0 }] },
            { vout: [{ value: 7.25 }, { value: 0.5 }] }
        ]
    } }));
    const [block] = await getLatestBlocks('http://localhost:9009/', 'vrsc', 123, 1);
    assert.equal(block.totalValueSent, '10.75000000');
});

test('reward-only blocks retain their reward value in the total', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ result: {
        height: 123,
        time: 1_796_809_600,
        tx: [{ vin: [{ coinbase: 'reward' }], vout: [{ value: 2.85028654 }, { value: 0.15001509 }] }]
    } }));
    const [block] = await getLatestBlocks('http://localhost:9009/', 'vrsc', 123, 1);
    assert.equal(block.totalValueSent, '3.00030163');
});

test('only the winning stake transaction is tagged as staking and excluded from block totals', async (t) => {
    let validationtype = 'stake';
    t.mock.method(globalThis, 'fetch', async () => Response.json({ result: {
        height: 0, time: 1_796_809_600, validationtype,
        tx: [
            { txid: 'reward', vin: [{ coinbase: 'reward' }], vout: [{ value: 3 }] },
            { txid: 'self-transfer', vin: [{ address: 'staker' }],
                vout: [{ value: 17, scriptPubKey: { addresses: ['staker'] } }] },
            { txid: 'stake-principal', vin: [{ address: 'staker' }],
                vout: [{ value: 10_000, scriptPubKey: { addresses: ['staker'] } }, { value: 0 }] }
        ]
    } }));
    for (const type of ['stake', 'work', undefined]) {
        validationtype = type;
        const { latestBlocks, latestTransactions } = await getLatestBlockActivity('http://localhost:9009/', 'vrsc', 0);
        assert.equal(latestBlocks[0].totalValueSent, type === 'stake' ? '20.00000000' : '10020.00000000');
        assert.equal(latestBlocks[0].txCount, 3);
        assert.equal(latestTransactions.find((tx) => tx.hash === 'stake-principal').value, '10000.00000000');
        assert.equal(latestTransactions.find((tx) => tx.hash === 'stake-principal').block, 0);
        assert.equal(latestTransactions.find((tx) => tx.hash === 'stake-principal').isStaking, type === 'stake');
        assert.equal(latestTransactions.find((tx) => tx.hash === 'self-transfer').isStaking, false);
        assert.equal(latestTransactions.find((tx) => tx.hash === 'reward').isStaking, false);
        assert.equal(latestTransactions.find((tx) => tx.hash === 'self-transfer').value, '17.00000000');
    }
});

test('activity returns all transactions from up to 300 blocks without duplicate requests', async (t) => {
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
        requests.push(url);
        const height = Number(url.split('/').pop());
        return Response.json({ result: {
            height, time: 1_796_809_600,
            tx: Array.from({ length: 3 }, (_, index) => ({
                txid: `${height}-${index}`, vin: [{ address: 'sender' }],
                vout: [{ value: 1, scriptPubKey: { addresses: ['recipient'] } }]
            }))
        } });
    });
    const activity = await getLatestBlockActivity('http://localhost:9009/', 'all-transactions', 350);
    assert.equal(requests.length, 300);
    assert.equal(new Set(requests).size, 300);
    assert.equal(activity.latestBlocks.length, 300);
    assert.equal(activity.latestTransactions.length, 900);
    assert.deepEqual(activity.latestTransactions.slice(0, 3).map((tx) => tx.hash), ['350-2', '350-1', '350-0']);
    assert.equal(activity.latestTransactions.at(-1).hash, '51-0');
});

test('activity reuses linked cached blocks and refreshes a reorganized chain', async (t) => {
    const requests = [];
    let reorganized = false;
    t.mock.method(globalThis, 'fetch', async (url) => {
        const height = Number(url.split('/').pop());
        requests.push(height);
        const hash = (blockHeight) => reorganized && blockHeight >= 300 ? `new-${blockHeight}` : `old-${blockHeight}`;
        return Response.json({ result: {
            height, hash: hash(height), previousblockhash: hash(height - 1), time: 1_796_809_600,
            tx: [{ txid: `tx-${height}`, vin: [], vout: [] }]
        } });
    });
    const initial = await getLatestBlockActivity('http://localhost:9009/', 'reorg-test', 300);
    assert.equal(requests.length, 300);
    assert.equal(initial.latestBlocks.length, 300);
    requests.length = 0;
    const next = await getLatestBlockActivity('http://localhost:9009/', 'reorg-test', 301);
    assert.deepEqual(requests, [301]);
    assert.equal(next.latestBlocks.length, 300);
    assert.equal(next.latestBlocks.at(-1).height, 2);
    requests.length = 0;
    reorganized = true;
    const reorg = await getLatestBlockActivity('http://localhost:9009/', 'reorg-test', 301);
    assert.deepEqual(requests, [301, 300]);
    assert.deepEqual(reorg.latestBlocks.slice(0, 3).map((block) => block.hash), ['new-301', 'new-300', 'old-299']);
});

test('activity stops at genesis or 300 blocks when fewer transactions exist', async (t) => {
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
        const height = Number(url.split('/').pop());
        requests.push(height);
        return Response.json({ result: { height, time: 1_796_809_600, tx: [] } });
    });
    for (const [height, expected] of [[4, 5], [350, 300]]) {
        requests.length = 0;
        const activity = await getLatestBlockActivity('http://localhost:9009/', 'vrsc', height);
        assert.equal(requests.length, expected);
        assert.equal(activity.latestTransactions.length, 0);
    }
});

test('activity rejects a missing block instead of caching an incomplete history', async (t) => {
    t.mock.method(globalThis, 'fetch', async (url) => {
        const height = Number(url.split('/').pop());
        if (height === 1) return new Response('unavailable', { status: 503 });
        return Response.json({ result: { height, time: 1_796_809_600, tx: [] } });
    });
    await assert.rejects(getLatestBlockActivity('http://localhost:9009/', 'missing-block', 2), /Block 1 unavailable/);
});

test('transaction summaries use the requested block height when RPC data omits it', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ result: {
        time: 1_796_809_600,
        tx: [{ txid: 'transaction', vin: [{ address: 'sender' }], vout: [{ value: 1 }] }]
    } }));
    const { latestBlocks, latestTransactions } = await getLatestBlockActivity('http://localhost:9009/', 'vrsc', 0);
    assert.equal(latestBlocks[0].height, 0);
    assert.equal(latestTransactions[0].block, 0);
});

test('transaction summaries include rewards, change, multiple addresses and unavailable senders', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ result: {
        height: 0, time: 1_796_809_600,
        tx: [
            { txid: 'reward', vin: [{ coinbase: 'reward' }], vout: [{ value: 3, scriptPubKey: { addresses: ['miner'] } }] },
            { txid: 'normal', vin: [
                { address: 'senderA' }, { address: 'senderA' },
                { prevout: { scriptPubKey: { addresses: ['senderB'] } } }, { txid: 'unknown', vout: 0 }
            ], vout: [
                { value: 5, scriptPubKey: { addresses: ['recipientA', 'recipientB'] } },
                { value: 2, scriptPubKey: { addresses: ['senderA'] } },
                { value: 1, scriptPubKey: { addresses: ['recipientA'] } }
            ] },
            { txid: 'shielded', vin: [], vout: [] }
        ]
    } }));
    const { latestTransactions: txs } = await getLatestBlockActivity('http://localhost:9009/', 'vrsc', 0);
    assert.equal(txs.length, 3);
    assert.deepEqual(txs[0].fromAddresses, ['Address unavailable']);
    assert.deepEqual(txs[0].toAddresses, ['Address unavailable']);
    assert.equal(txs[1].value, '8.00000000');
    assert.deepEqual(txs[1].fromAddresses, ['senderA', 'senderB', 'Address unavailable']);
    assert.deepEqual(txs[1].toAddresses, ['recipientA', 'recipientB', 'senderA']);
    assert.deepEqual(txs[2].fromAddresses, ['Block reward']);
    assert.equal(txs[2].value, '3.00000000');
});

test('transaction summaries aggregate values by recipient address', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ result: {
        height: 0, time: 1_796_809_600,
        tx: [{ txid: 'payment', vin: [{ address: 'sender' }], vout: [
            { value: 5, scriptPubKey: { addresses: ['recipientA'] } },
            { value: 2, scriptPubKey: { addresses: ['recipientB'] } },
            { value: 3, scriptPubKey: { addresses: ['recipientA'] } }
        ] }]
    } }));
    const { latestTransactions: [transaction] } = await getLatestBlockActivity('http://localhost:9009/', 'vrsc', 0);
    assert.deepEqual(transaction.toRecipients, [
        { address: 'recipientA', value: '8.00000000' },
        { address: 'recipientB', value: '2.00000000' }
    ]);
});

test('transaction summaries aggregate known inputs per sender without guessing partial values', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ result: {
        height: 0, time: 1_796_809_600,
        tx: [{ txid: 'payment', vin: [
            { address: 'senderA', value: 3.00036436 },
            { address: 'senderA', value: 0.25 },
            { prevout: { value: 2, scriptPubKey: { addresses: ['senderB'] } } },
            { address: 'senderC', value: 1 },
            { address: 'senderC' },
            { addresses: ['senderD', 'senderE'], value: 4 },
            { txid: 'unknown', vout: 0 }
        ], vout: [] }]
    } }));
    const { latestTransactions: [transaction] } = await getLatestBlockActivity('http://localhost:9009/', 'vrsc', 0);
    assert.deepEqual(transaction.fromSenders, [
        { address: 'senderA', value: '3.25036436' },
        { address: 'senderB', value: '2.00000000' },
        { address: 'senderC', value: null },
        { address: 'senderD', value: null },
        { address: 'senderE', value: null },
        { address: 'Address unavailable', value: null }
    ]);
});

test('transaction totals include net shielded inflows but not outflows or private transfers', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ result: {
        height: 0, time: 1_796_809_600,
        tx: [
            { txid: 'shield', vin: [{ address: 'sender' }], vout: [], valueBalance: -3.00026436 },
            { txid: 'mixed', vin: [], vout: [{ value: 1 }], valueBalance: -2 },
            { txid: 'unshield', vin: [], vout: [{ value: 2 }], valueBalance: 2 },
            { txid: 'private', vin: [], vout: [], valueBalance: 0 }
        ]
    } }));
    const { latestTransactions } = await getLatestBlockActivity('http://localhost:9009/', 'vrsc', 0);
    const byHash = Object.fromEntries(latestTransactions.map((transaction) => [transaction.hash, transaction]));
    assert.equal(byHash.shield.value, '3.00026436');
    assert.equal(byHash.shield.hasShieldedInflow, true);
    assert.deepEqual(byHash.shield.toAddresses, ['Address unavailable']);
    assert.equal(byHash.mixed.value, '3.00000000');
    assert.equal(byHash.unshield.value, '2.00000000');
    assert.equal(byHash.unshield.hasShieldedInflow, false);
    assert.equal(byHash.private.value, '0.00000000');
    assert.equal(byHash.private.hasShieldedInflow, false);
});

test('transaction summaries prefer the explicit recipient for outputs with multiple listed addresses', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ result: {
        height: 0, time: 1_796_809_600,
        tx: [{ txid: 'mining-reward', vin: [{ coinbase: 'reward' }], vout: [
            {
                value: 3.00030518,
                scriptPubKey: {
                    address: 'RDX-recipient',
                    addresses: ['RDX-recipient', 'RCG-alias']
                }
            },
            { value: 0, scriptPubKey: { address: 'Fee Pool', addresses: ['Fee Pool'] } }
        ] }]
    } }));
    const { latestTransactions: [transaction] } = await getLatestBlockActivity('http://localhost:9009/', 'vrsc', 0);
    assert.deepEqual(transaction.toAddresses, ['RDX-recipient', 'Fee Pool']);
    assert.deepEqual(transaction.toRecipients, [
        { address: 'RDX-recipient', value: '3.00030518' },
        { address: 'Fee Pool', value: null }
    ]);
});

test('mining rewards show spendable recipients and non-zero Fee Pool currency values', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ result: {
        height: 0, time: 1_796_809_600,
        tx: [{ txid: 'mining-reward', vin: [{ coinbase: 'reward' }], vout: [
            {
                value: 3.00027152,
                scriptPubKey: {
                    type: 'cryptocondition',
                    spendableoutput: true,
                    addresses: ['RDX-recipient', 'RCG-stakeguard']
                }
            },
            {
                value: 0,
                scriptPubKey: {
                    type: 'cryptocondition',
                    spendableoutput: false,
                    addresses: ['Fee Pool'],
                    feepool: {
                        version: 1,
                        currencyvalues: { i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV: 0.0268807 }
                    }
                }
            }
        ] }]
    } }));
    const { latestTransactions: [transaction] } = await getLatestBlockActivity('http://localhost:9009/', 'vrsc', 0);
    assert.deepEqual(transaction.toAddresses, ['RDX-recipient', 'Fee Pool']);
    assert.deepEqual(transaction.toRecipients, [
        { address: 'RDX-recipient', value: '3.00027152' },
        {
            address: 'Fee Pool',
            value: null,
            currencyValues: [{ value: '0.02688070', currency: 'VRSC' }]
        }
    ]);
});

test('activity rejects unexpanded transactions rather than displaying zero-value transfers', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ result: {
        height: 0, time: 1_796_809_600, tx: ['transaction-hash']
    } }));
    await assert.rejects(getLatestBlockActivity('http://localhost:9009/', 'vrsc', 0), /Transaction details unavailable/);
});
