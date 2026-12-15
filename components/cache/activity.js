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

export function prepareDashboardActivity(data) {
    return {
        ...data,
        pbaasList: (data.pbaasList || []).map((network) => ({
            ...network,
            latestBlocksCount: (network.latestBlocks || []).length,
            latestTransactionsCount: (network.latestTransactions || []).length,
            latestBlocks: (network.latestBlocks || []).slice(0, pageSize),
            latestTransactions: transactionPage(network.latestTransactions || [], 0)
        }))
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
