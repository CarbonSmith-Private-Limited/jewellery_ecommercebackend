const prisma = require('../../config/prisma');
const { updateCashbookOnEventPrisma } = require('./cashbook.service');

const resolveStoreId = async (db, shopOrUuid) => {
    const isUUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(String(shopOrUuid || ''));
    if (isUUID) return shopOrUuid;
    const store = await db.store.findUnique({ where: { shop_id: shopOrUuid } });
    if (!store) throw new Error(`Store not found for shop_id: ${shopOrUuid}`);
    return store.id;
};

/**
 * Create a new business expense and update cashbook (only for cash expenses)
 */
const createExpense = async (expenseData, userId) => {
    return await prisma.$transaction(async (tx) => {
        const expenseDate = expenseData.date ? new Date(expenseData.date) : new Date();
        const storeId = await resolveStoreId(tx, expenseData.shop_id || expenseData.storeId);
        const paymentMethod = String(expenseData.paymentMethod || 'cash').toLowerCase();

        const expense = await tx.expense.create({
            data: {
                storeId,
                category: expenseData.category || 'misc',
                amount: Number(expenseData.amount),
                paymentMethod,
                referenceNo: expenseData.referenceNo || null,
                date: expenseDate,
                notes: expenseData.notes || expenseData.description || null,
                performedById: userId
            }
        });

        // Only physical cash expenses deduct from Cashbook / In-Hand Cash
        if (paymentMethod === 'cash' && updateCashbookOnEventPrisma) {
            await updateCashbookOnEventPrisma(
                storeId,
                expenseData.amount,
                'cash',
                'expense',
                tx
            );
        }

        return expense;
    });
};

/**
 * Get expense summary by category (for analytics)
 */
const getExpenseAnalytics = async (shop_id, startDate, endDate) => {
    const storeId = shop_id ? await resolveStoreId(prisma, shop_id) : undefined;
    const expenses = await prisma.expense.groupBy({
        by: ['category'],
        where: {
            ...(storeId ? { storeId } : {}),
            date: {
                gte: new Date(startDate),
                lte: new Date(endDate)
            }
        },
        _sum: {
            amount: true
        },
        _count: {
            id: true
        }
    });

    return expenses.map(e => ({
        _id: e.category,
        total: e._sum.amount,
        count: e._count.id
    }));
};

module.exports = {
    createExpense,
    getExpenseAnalytics
};
