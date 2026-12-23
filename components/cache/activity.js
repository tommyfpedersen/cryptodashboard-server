import { Router } from 'express';

const pageSize = 10;
const activityTypes = {
    blocks: { field: 'latestBlocks', template: 'partials/latestBlocksCard' },
    transactions: { field: 'latestTransactions', template: 'partials/latestTransactionsCard' }
};

function transactionPage(transactions, start) {
    return transactions.slice(start, start + pageSize).map((transaction, offset) => {
        const previous = transactions[start + offset - 1];
        return {
            ...transaction,
            hideTime: transaction.block != null && previous?.block != null && transaction.block === previous.block
        };
    });
}

export function prepareOnchainTransactions(blocks, snapshotTimeMs = Date.now(), days = 1) {
    const hour = 3600;
    const bucketCount = days === 1 ? 24 : days;
    const bucketSeconds = days === 1 ? hour : 24 * hour;
    const unit = days === 1 ? 'h' : 'd';
    const end = snapshotTimeMs / 1000;
    const start = end - bucketCount * bucketSeconds;
    const validBlocks = blocks.filter((block) =>
        Number.isFinite(block.timestamp) && Number.isInteger(block.txCount) && block.txCount >= 0);
    if (!validBlocks.length) return { available: false };

    const oldest = blocks[blocks.length - 1];
    const oldestTime = Number.isFinite(oldest?.timestamp) ? oldest.timestamp : null;
    const incomplete = validBlocks.length !== blocks.length ||
        (oldest?.height !== 0 && (oldestTime === null || oldestTime > start));
    const buckets = Array.from({ length: bucketCount }, (_, index) => ({
        label: `${bucketCount - index}${unit}`,
        count: 0,
        hasBlock: false
    }));

    for (const block of validBlocks) {
        if (block.timestamp < start || block.timestamp > end) continue;
        const index = Math.min(bucketCount - 1, Math.floor((block.timestamp - start) / bucketSeconds));
        buckets[index].count += block.txCount;
        buckets[index].hasBlock = true;
    }

    const total = buckets.reduce((sum, bucket) => sum + bucket.count, 0);
    buckets.forEach((bucket, index) => {
        bucket.available = bucket.hasBlock || (!(
            validBlocks.length !== blocks.length ||
            (oldest?.height !== 0 && (oldestTime === null || start + (index + 1) * bucketSeconds <= oldestTime))
        ));
    });
    return { available: true, incomplete, total, buckets };
}

export function prepareDashboardActivity(data) {
    return {
        ...data,
        pbaasList: (data.pbaasList || []).map((network) => {
            const blocks = network.latestBlocks || [];
            const snapshotTimeMs = network.activityAsOfMs ?? data.cacheTimestampMs;
            const periods = [
                { days: 1, title: 'Last 24 hours', button: '24H', interval: 'hour', initial: true },
                { days: 7, title: 'Last 7 days', button: '7D', interval: 'day' },
                { days: 30, title: 'Last 30 days', button: '30D', interval: 'day' }
            ].map((period) => ({
                ...period,
                ...prepareOnchainTransactions(blocks, snapshotTimeMs, period.days)
            }));
            return {
                ...network,
                onchainTransactions: { available: periods[0].available, periods },
                latestBlocksCount: blocks.length,
                latestTransactionsCount: (network.latestTransactions || []).length,
                latestBlocks: blocks.slice(0, pageSize),
                latestTransactions: transactionPage(network.latestTransactions || [], 0)
            };
        })
    };
}

export function createActivityRouter(readFromCache) {
    const router = Router();
    router.get('/:network/:type', async (req, res) => {
        const type = Object.hasOwn(activityTypes, req.params.type) ? activityTypes[req.params.type] : undefined;
        const after = req.query.after;
        if (!type || typeof after !== 'string' || !after) {
            return res.status(400).json({ error: 'Invalid activity request.' });
        }

        try {
            const data = await readFromCache('cache.json');
            if (data.error || data.cachetimestamp === 'N/A') {
                return res.status(503).json({ error: 'Activity cache is unavailable.' });
            }
            const network = data.pbaasList?.find((item) => item.blockchain === req.params.network);
            if (!network || !Array.isArray(network[type.field])) {
                return res.status(404).json({ error: 'Activity is unavailable for this network.' });
            }
            const items = network[type.field];
            const index = items.findIndex((item) => item.hash === after);
            if (index < 0) {
                return res.status(409).json({ error: 'Activity has changed. Reload the page to continue.' });
            }
            const start = index + 1;
            const page = req.params.type === 'transactions'
                ? transactionPage(items, start)
                : items.slice(start, start + pageSize);
            res.render(type.template, {
                blockchain: network.blockchain,
                [type.field]: page
            }, (error, html) => {
                if (error) {
                    console.error('Failed to render activity page:', error);
                    return res.status(500).json({ error: 'Unable to display activity.' });
                }
                return res.json({ html, remaining: items.length - start - page.length });
            });
        } catch (error) {
            console.error('Failed to load activity page:', error);
            return res.status(500).json({ error: 'Unable to load activity.' });
        }
    });
    return router;
}
