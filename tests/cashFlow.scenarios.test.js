const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

function createCashFlowMemoryDB() {
    const db = {
        seq: 0,
        stores: [
            { id: 'store-1', shop_id: 'CS-PUNE', name: 'Pune Flagship' },
            { id: 'store-2', shop_id: 'CS-MUM', name: 'Mumbai Bandra' }
        ],
        users: [{ id: 'u-1', name: 'Cashier', role: 'sales_staff' }, { id: 'u-admin', name: 'Admin', role: 'admin' }],
        registers: [],
        posOrders: [],
        imitationSales: [],
        goldBarSales: [],
        schemeInstallments: [],
        creditMemos: [],
        customerLedgers: [],
        orders: [],
        expenses: [],
        cashbooks: [],
        settlements: [],
        bankAccounts: [],
        bankCashDrops: [],
        audits: []
    };

    const matchWhere = (row, where = {}) => {
        if (!where) return true;
        for (const [k, v] of Object.entries(where)) {
            if (v === undefined) continue;
            if (k === 'OR') {
                if (!v.some(sub => matchWhere(row, sub))) return false;
                continue;
            }
            if (k === 'scheme') {
                const sShop = row.schemeShopId || 'CS-PUNE';
                if (v.shopId && !matchWhere({ shopId: sShop }, { shopId: v.shopId })) return false;
                continue;
            }
            if (k === 'storeId_businessDate') {
                if (row.storeId !== v.storeId || new Date(row.businessDate).getTime() !== new Date(v.businessDate).getTime()) return false;
                continue;
            }
            if (v && typeof v === 'object' && !(v instanceof Date)) {
                if ('in' in v && !v.in.includes(row[k])) return false;
                if ('not' in v && row[k] === v.not) return false;
                if ('notIn' in v && v.notIn.includes(row[k])) return false;
                if ('gt' in v && !(Number(row[k] || 0) > Number(v.gt))) return false;
                if ('lt' in v && !(new Date(row[k]) < new Date(v.lt))) return false;
                if ('gte' in v && !(new Date(row[k]) >= new Date(v.gte))) return false;
                if ('lte' in v && !(new Date(row[k]) <= new Date(v.lte))) return false;
                continue;
            }
            if (row[k] instanceof Date || v instanceof Date) {
                if (new Date(row[k]).getTime() !== new Date(v).getTime()) return false;
            } else if (row[k] !== v) {
                return false;
            }
        }
        return true;
    };

    const prismaMock = {
        $transaction: async (fn) => fn(prismaMock),
        store: {
            findFirst: async ({ where }) => db.stores.find(s => matchWhere(s, where)) || null,
            findUnique: async ({ where }) => db.stores.find(s => matchWhere(s, where)) || null
        },
        user: {
            findFirst: async ({ where } = {}) => db.users.find(u => matchWhere(u, where)) || null
        },
        dailyCashRegister: {
            findUnique: async ({ where }) => db.registers.find(r => matchWhere(r, where)) || null,
            findFirst: async ({ where, orderBy }) => {
                const list = db.registers.filter(r => matchWhere(r, where));
                if (orderBy?.businessDate === 'desc') list.sort((a, b) => new Date(b.businessDate) - new Date(a.businessDate));
                return list[0] || null;
            },
            findMany: async ({ where } = {}) => db.registers.filter(r => matchWhere(r, where)),
            create: async ({ data }) => {
                const row = { id: `reg-${++db.seq}`, createdAt: new Date(), updatedAt: new Date(), ...data };
                db.registers.push(row);
                return row;
            },
            update: async ({ where, data }) => {
                const r = db.registers.find(x => matchWhere(x, where));
                if (r) Object.assign(r, data, { updatedAt: new Date() });
                return r;
            },
            upsert: async ({ where, create, update }) => {
                const r = db.registers.find(x => matchWhere(x, where));
                if (r) { Object.assign(r, update, { updatedAt: new Date() }); return r; }
                const row = { id: `reg-${++db.seq}`, createdAt: new Date(), updatedAt: new Date(), ...create };
                db.registers.push(row);
                return row;
            }
        },
        pOSOrder: {
            findMany: async ({ where } = {}) => db.posOrders.filter(o => matchWhere(o, where))
        },
        imitationSale: {
            findMany: async ({ where } = {}) => db.imitationSales.filter(o => matchWhere(o, where))
        },
        goldBarSale: {
            findMany: async ({ where } = {}) => db.goldBarSales.filter(o => matchWhere(o, where))
        },
        schemeInstallment: {
            findMany: async ({ where } = {}) => db.schemeInstallments.filter(o => matchWhere(o, where))
        },
        creditMemo: {
            findMany: async ({ where } = {}) => db.creditMemos.filter(m => matchWhere(m, where))
        },
        customerLedger: {
            findMany: async ({ where } = {}) => db.customerLedgers.filter(l => matchWhere(l, where))
        },
        order: {
            findMany: async ({ where } = {}) => db.orders.filter(o => matchWhere(o, where))
        },
        expense: {
            findMany: async ({ where } = {}) => db.expenses.filter(e => matchWhere(e, where)),
            findUnique: async ({ where }) => db.expenses.find(e => matchWhere(e, where)) || null,
            create: async ({ data }) => {
                const row = { id: `exp-${++db.seq}`, createdAt: new Date(), ...data };
                db.expenses.push(row);
                return row;
            },
            delete: async ({ where }) => {
                const idx = db.expenses.findIndex(e => matchWhere(e, where));
                if (idx >= 0) db.expenses.splice(idx, 1);
            }
        },
        cashbook: {
            findMany: async ({ where } = {}) => db.cashbooks.filter(c => matchWhere(c, where)),
            create: async ({ data }) => {
                const row = { id: `cb-${++db.seq}`, createdAt: new Date(), ...data };
                db.cashbooks.push(row);
                return row;
            },
            deleteMany: async ({ where }) => {
                db.cashbooks = db.cashbooks.filter(c => !matchWhere(c, where));
            }
        },
        settlementRecord: {
            findMany: async ({ where } = {}) => db.settlements.filter(s => matchWhere(s, where)),
            create: async ({ data }) => {
                const row = { id: `set-${++db.seq}`, createdAt: new Date(), ...data };
                db.settlements.push(row);
                return row;
            }
        },
        audit: {
            create: async ({ data }) => {
                const row = { id: `aud-${++db.seq}`, createdAt: new Date(), ...data };
                db.audits.push(row);
                return row;
            }
        },
        bankAccount: {
            findMany: async ({ where } = {}) => db.bankAccounts.filter(b => matchWhere(b, where)).map(b => ({
                ...b,
                store: b.storeId ? db.stores.find(s => s.id === b.storeId) || null : null,
                createdBy: db.users.find(u => u.id === b.createdById) || null
            })),
            findUnique: async ({ where }) => db.bankAccounts.find(b => matchWhere(b, where)) || null,
            create: async ({ data }) => {
                const row = { id: `bank-${++db.seq}`, createdAt: new Date(), updatedAt: new Date(), ...data };
                db.bankAccounts.push(row);
                return {
                    ...row,
                    store: row.storeId ? db.stores.find(s => s.id === row.storeId) || null : null,
                    createdBy: db.users.find(u => u.id === row.createdById) || null
                };
            },
            update: async ({ where, data }) => {
                const b = db.bankAccounts.find(x => matchWhere(x, where));
                if (b) Object.assign(b, data, { updatedAt: new Date() });
                return b ? {
                    ...b,
                    store: b.storeId ? db.stores.find(s => s.id === b.storeId) || null : null,
                    createdBy: db.users.find(u => u.id === b.createdById) || null
                } : null;
            }
        },
        bankCashDrop: {
            findMany: async ({ where } = {}) => db.bankCashDrops.filter(d => matchWhere(d, where)).map(d => ({
                ...d,
                bankAccount: db.bankAccounts.find(b => b.id === d.bankAccountId) || null,
                store: db.stores.find(s => s.id === d.storeId) || null,
                performedBy: db.users.find(u => u.id === d.performedById) || null
            })),
            create: async ({ data }) => {
                const row = { id: `drop-${++db.seq}`, createdAt: new Date(), ...data };
                db.bankCashDrops.push(row);
                return {
                    ...row,
                    bankAccount: db.bankAccounts.find(b => b.id === row.bankAccountId) || null,
                    store: db.stores.find(s => s.id === row.storeId) || null,
                    performedBy: db.users.find(u => u.id === row.performedById) || null
                };
            }
        }
    };

    return { db, prismaMock };
}

const { db, prismaMock } = createCashFlowMemoryDB();
const origLoad = Module._load;
Module._load = function (request) {
    if (request.endsWith('/config/prisma') || request === '../../config/prisma') {
        return prismaMock;
    }
    if (request === 'winston') {
        const noop = () => {};
        return {
            createLogger: () => ({ info: noop, warn: noop, error: noop, debug: noop, add: noop }),
            format: { combine: noop, timestamp: noop, printf: noop, colorize: noop, json: noop, errors: noop },
            transports: { Console: function () {}, File: function () {} }
        };
    }
    if (request === 'winston-daily-rotate-file') {
        return function () {};
    }
    return origLoad.apply(this, arguments);
};

const cashFlowService = require('../modules/cash-flow/cashFlow.service');
const staffUser = { id: 'u-1', name: 'Cashier', role: 'sales_staff' };

test('Cash Flow Full Lifecycle: Opening -> Expenses -> Card/UPI/Amex/Old Gold -> In-Hand Cash -> Closing -> Carry-Forward', async () => {
    // Seed yesterday closed register (closingCash = 10,000)
    db.registers.push({
        id: 'reg-prev',
        storeId: 'store-1',
        businessDate: new Date('2026-12-14T00:00:00.000Z'),
        openingCash: 5000,
        closingCash: 10000,
        status: 'CLOSED'
    });

    // 1. Today summary before opening auto-suggests yesterday's ₹10,000 closing cash
    const preSummary = await cashFlowService.getCashFlowSummary({ storeId: 'CS-PUNE', date: '2026-12-15' });
    assert.equal(preSummary.register.status, 'NOT_OPENED');
    assert.equal(preSummary.register.suggestedOpeningCash, 10000);

    // 2. Cash Opening (auto carry-forward ₹10,000)
    const opened = await cashFlowService.openCashRegister({ date: '2026-12-15', openingNotes: 'Morning float' }, staffUser, 'CS-PUNE');
    assert.equal(opened.openingCash, 10000);
    assert.equal(opened.status, 'OPEN');

    // Duplicate open rejected
    await assert.rejects(() => cashFlowService.openCashRegister({ date: '2026-12-15' }, staffUser, 'CS-PUNE'), /already OPEN/);

    // 3. Seed Sales across Cash, Card, Amex, UPI, and Old Gold Exchange on 2026-12-15 IST
    const istNoonUtc = new Date('2026-12-15T06:30:00.000Z');
    db.posOrders.push(
        { id: 'po-1', orderNumber: 'CS-INV-101', storeId: 'store-1', status: 'completed', cashPaid: 25000, cardPaid: 40000, amexPaid: 0, upiPaid: 15000, grandTotal: 80000, createdAt: istNoonUtc },
        { id: 'po-2', orderNumber: 'CS-INV-102', storeId: 'store-1', status: 'completed', cashPaid: 0, cardPaid: 0, amexPaid: 30000, upiPaid: 10000, grandTotal: 40000, createdAt: istNoonUtc }
    );
    db.creditMemos.push(
        { id: 'cm-og', memoId: 'CS-CM-OG-1', shopId: 'CS-PUNE', memoCategory: 'GOLD_EXCHANGE', paymentMethod: 'gold_exchange', status: 'active', exchangePurity: '22K', exchangeWeight: 10, lockedPureGrams: 9.1667, lockedGoldRate: 7000, originalAmount: 70000, createdAt: istNoonUtc },
        { id: 'cm-cash', memoId: 'CS-CM-ADV-1', shopId: 'CS-PUNE', memoCategory: 'ADVANCE', paymentMethod: 'cash', status: 'active', originalAmount: 5000, createdAt: istNoonUtc }
    );

    // 4. Daily Expenses: ₹1,200 Cash (reduces In-Hand Cash) + ₹3,000 UPI (does NOT reduce In-Hand Cash)
    const expCash = await cashFlowService.createDailyExpense({ category: 'tea_snacks', amount: 1200, paymentMethod: 'cash', date: '2026-12-15', notes: 'Staff tea' }, staffUser, 'CS-PUNE');
    await cashFlowService.createDailyExpense({ category: 'utility', amount: 3000, paymentMethod: 'upi', date: '2026-12-15', notes: 'Electricity bill' }, staffUser, 'CS-PUNE');

    // Manual safe drop ₹5,000
    await cashFlowService.recordCashMovement({ type: 'cash_out', amount: 5000, source: 'safe_drop', date: '2026-12-15', notes: 'Mid-day drop' }, staffUser, 'CS-PUNE');

    // 5. Check In-Hand Cash: 10,000 (open) + 25,000 (POS cash) + 5,000 (Cash Advance) - 1,200 (Cash Expense) - 5,000 (Drop) = 33,800
    const midSummary = await cashFlowService.getCashFlowSummary({ storeId: 'CS-PUNE', date: '2026-12-15' });
    assert.equal(midSummary.inHandCash.expectedCashInHand, 33800);
    assert.equal(midSummary.expensesSummary.totalExpenses, 4200);
    assert.equal(midSummary.expensesSummary.cashExpenses, 1200);
    assert.equal(midSummary.expensesSummary.nonCashExpenses, 3000);
    assert.equal(midSummary.settlements.card.grossAmount, 40000);
    assert.equal(midSummary.settlements.upi.grossAmount, 25000);
    assert.equal(midSummary.settlements.amex.grossAmount, 30000);
    assert.equal(midSummary.settlements.oldGold.grossValue, 70000);
    assert.equal(midSummary.settlements.oldGold.totalWeightGrams, 10);

    // 6. Settlement Reports & Batch Recording (Amex with ₹600 MDR -> ₹29,400 net settled)
    const amexRep = await cashFlowService.getSettlementReport('AMEX', { storeId: 'CS-PUNE', startDate: '2026-12-15', endDate: '2026-12-15' });
    assert.equal(amexRep.summary.grossAmount, 30000);
    assert.equal(amexRep.summary.pendingAmount, 30000);
    await cashFlowService.recordSettlement({ channel: 'AMEX', grossAmount: 30000, mdrFee: 600, referenceNo: 'AMEX-BATCH-01', settlementDate: '2026-12-15' }, staffUser, 'CS-PUNE');
    const amexAfter = await cashFlowService.getSettlementReport('AMEX', { storeId: 'CS-PUNE', startDate: '2026-12-15', endDate: '2026-12-15' });
    assert.equal(amexAfter.summary.settledGross, 30000);
    assert.equal(amexAfter.summary.netSettled, 29400);
    assert.equal(amexAfter.summary.pendingAmount, 0);

    const ogRep = await cashFlowService.getSettlementReport('OLD_GOLD', { storeId: 'CS-PUNE', startDate: '2026-12-15', endDate: '2026-12-15' });
    assert.equal(ogRep.summary.totalWeightGrams, 10);
    assert.equal(ogRep.summary.totalPureWeightGrams, 9.1667);

    // 7. Cash Closing (actual counted ₹33,700 -> variance -₹100, drop ₹20,000 to safe -> closing float ₹13,700)
    const closed = await cashFlowService.closeCashRegister({
        date: '2026-12-15',
        actualCashCounted: 33700,
        cashDroppedToSafe: 20000,
        denominations: { 500: 67, 200: 1 },
        closingNotes: '₹100 shortage noted'
    }, staffUser, 'CS-PUNE');
    assert.equal(closed.status, 'CLOSED');
    assert.equal(closed.expectedCashInHand, 33800);
    assert.equal(closed.cashVariance, -100);
    assert.equal(closed.closingCash, 13700);

    // Adding or deleting expense on CLOSED date is blocked
    await assert.rejects(() => cashFlowService.createDailyExpense({ category: 'misc', amount: 100, date: '2026-12-15' }, staffUser, 'CS-PUNE'), /already CLOSED/);
    await assert.rejects(() => cashFlowService.deleteDailyExpense(expCash.id, staffUser), /CLOSED/);

    // Next day (2026-12-16) automatically suggests ₹13,700 opening cash
    const nextDay = await cashFlowService.getCashFlowSummary({ storeId: 'CS-PUNE', date: '2026-12-16' });
    assert.equal(nextDay.register.suggestedOpeningCash, 13700);

    // Reopen closed day works with reason & audit, AND removes prior closing_safe_drop
    const reopened = await cashFlowService.reopenCashRegister({ date: '2026-12-15', reason: 'Forgot courier bill' }, staffUser, 'CS-PUNE');
    assert.equal(reopened.status, 'OPEN');
    assert.equal(db.cashbooks.some(c => c.source === 'closing_safe_drop' && c.referenceId === reopened.id), false);
});

test('Cash Opening & Closing Edge Cases: Missing Store, First-Ever Day, Close Without Open, Safe Drop > Counted, Double Close, Re-Close After Reopen', async () => {
    await assert.rejects(() => cashFlowService.openCashRegister({ date: '2026-12-20' }, staffUser, null), /store context/i);
    await assert.rejects(() => cashFlowService.openCashRegister({ date: '2026-12-20' }, staffUser, 'INVALID-SHOP'), /store context/i);

    // Store-2 first-ever day -> suggested opening = 0
    const s2First = await cashFlowService.getCashFlowSummary({ storeId: 'CS-MUM', date: '2026-12-10' });
    assert.equal(s2First.register.suggestedOpeningCash, 0);

    // Cashier forgot to open register in morning, bills ₹12,000 cash, closes directly at night with ₹12,200 counted (excess +₹200)
    db.posOrders.push({
        id: 'po-m1', orderNumber: 'MUM-INV-1', storeId: 'store-2', status: 'completed',
        cashPaid: 12000, cardPaid: 0, amexPaid: 0, upiPaid: 0, grandTotal: 12000,
        createdAt: new Date('2026-12-10T10:00:00.000Z')
    });

    // Safe drop > actual counted must reject
    await assert.rejects(
        () => cashFlowService.closeCashRegister({ date: '2026-12-10', actualCashCounted: 12200, cashDroppedToSafe: 15000 }, staffUser, 'CS-MUM'),
        /cannot exceed Actual Cash Counted/
    );

    const directClose = await cashFlowService.closeCashRegister({
        date: '2026-12-10', actualCashCounted: 12200, cashDroppedToSafe: 10000, closingNotes: 'Direct close'
    }, staffUser, 'CS-MUM');
    assert.equal(directClose.status, 'CLOSED');
    assert.equal(directClose.expectedCashInHand, 12000);
    assert.equal(directClose.cashVariance, 200);
    assert.equal(directClose.closingCash, 2200);

    // Double close must reject
    await assert.rejects(
        () => cashFlowService.closeCashRegister({ date: '2026-12-10', actualCashCounted: 12200 }, staffUser, 'CS-MUM'),
        /already CLOSED/
    );

    // Reopen -> add missed ₹500 cash expense -> re-close -> expected cash drops from 12,000 to 11,500 accurately!
    await cashFlowService.reopenCashRegister({ date: '2026-12-10', reason: 'Add missed expense' }, staffUser, 'CS-MUM');
    await cashFlowService.createDailyExpense({ category: 'courier', amount: 500, paymentMethod: 'cash', date: '2026-12-10' }, staffUser, 'CS-MUM');
    const reClosed = await cashFlowService.closeCashRegister({
        date: '2026-12-10', actualCashCounted: 11500, cashDroppedToSafe: 9000, closingNotes: 'Re-closed matched'
    }, staffUser, 'CS-MUM');
    assert.equal(reClosed.expectedCashInHand, 11500);
    assert.equal(reClosed.cashVariance, 0);
    assert.equal(reClosed.closingCash, 2500);

    // Holiday gap: 2026-12-13 (3 days later) still carries forward ₹2,500 from 2026-12-10!
    const afterGap = await cashFlowService.getCashFlowSummary({ storeId: 'CS-MUM', date: '2026-12-13' });
    assert.equal(afterGap.register.suggestedOpeningCash, 2500);
});

test('Daily Expense & Cash Movement Edge Cases: Zero/Negative Blocked, Delete Restores Cash, Non-Cash Neutral, Invalid Movement Blocked', async () => {
    await assert.rejects(() => cashFlowService.createDailyExpense({ category: 'misc', amount: 0, date: '2026-12-21' }, staffUser, 'CS-MUM'), /greater than 0/);
    await assert.rejects(() => cashFlowService.createDailyExpense({ category: 'misc', amount: -50, date: '2026-12-21' }, staffUser, 'CS-MUM'), /greater than 0/);
    await assert.rejects(() => cashFlowService.recordCashMovement({ type: 'cash_in', amount: 0, date: '2026-12-21' }, staffUser, 'CS-MUM'), /greater than 0/);
    await assert.rejects(() => cashFlowService.recordCashMovement({ type: 'invalid', amount: 100, date: '2026-12-21' }, staffUser, 'CS-MUM'), /cash_in or cash_out/);

    await cashFlowService.openCashRegister({ date: '2026-12-21', openingCash: 5000 }, staffUser, 'CS-MUM');
    const e1 = await cashFlowService.createDailyExpense({ category: 'packaging', amount: 800, paymentMethod: 'cash', date: '2026-12-21' }, staffUser, 'CS-MUM');
    await cashFlowService.createDailyExpense({ category: 'rent', amount: 25000, paymentMethod: 'bank', date: '2026-12-21' }, staffUser, 'CS-MUM');
    await cashFlowService.recordCashMovement({ type: 'cash_in', amount: 2000, source: 'ho_petty_topup', date: '2026-12-21' }, staffUser, 'CS-MUM');

    let sum = await cashFlowService.getCashFlowSummary({ storeId: 'CS-MUM', date: '2026-12-21' });
    // 5000 + 2000 - 800 = 6200 (25,000 bank rent does not reduce physical cash)
    assert.equal(sum.inHandCash.expectedCashInHand, 6200);
    assert.equal(sum.expensesSummary.totalExpenses, 25800);

    // Deleting cash expense restores ₹800 back to 7,000
    await cashFlowService.deleteDailyExpense(e1.id, staffUser);
    sum = await cashFlowService.getCashFlowSummary({ storeId: 'CS-MUM', date: '2026-12-21' });
    assert.equal(sum.inHandCash.expectedCashInHand, 7000);
    assert.equal(sum.expensesSummary.totalExpenses, 25000);

    await assert.rejects(() => cashFlowService.deleteDailyExpense('non-existent-exp', staffUser), /not found/i);
});

test('Split-Tender Orders, Cancelled Orders Exclusion, Amex vs Card Isolation, & Multi-Batch Partial Settlements', async () => {
    const dt = new Date('2026-12-22T07:00:00.000Z'); // 12:30 PM IST on 2026-12-22
    db.posOrders.push(
        // Single bill split across Cash + Card + Amex + UPI + Credit Memo
        { id: 'po-split', orderNumber: 'CS-SPLIT-1', storeId: 'store-1', status: 'completed', cashPaid: 10000, cardPaid: 20000, amexPaid: 15000, upiPaid: 5000, creditUsed: 10000, grandTotal: 60000, createdAt: dt },
        // Cancelled bill must be completely ignored!
        { id: 'po-canc', orderNumber: 'CS-CANC-1', storeId: 'store-1', status: 'cancelled', cashPaid: 99999, cardPaid: 99999, amexPaid: 99999, upiPaid: 99999, grandTotal: 400000, createdAt: dt }
    );
    db.creditMemos.push(
        { id: 'cm-canc-og', memoId: 'CS-CM-OG-CANC', shopId: 'CS-PUNE', memoCategory: 'GOLD_EXCHANGE', paymentMethod: 'gold_exchange', status: 'cancelled', exchangePurity: '22K', exchangeWeight: 50, lockedGoldRate: 7000, originalAmount: 350000, createdAt: dt },
        { id: 'cm-amex-adv', memoId: 'CS-CM-AMEX-1', shopId: 'CS-PUNE', memoCategory: 'ADVANCE', paymentMethod: 'amex', status: 'active', originalAmount: 12000, createdAt: dt }
    );

    const sum = await cashFlowService.getCashFlowSummary({ storeId: 'CS-PUNE', date: '2026-12-22' });
    assert.equal(sum.inHandCash.cashSales, 10000);
    assert.equal(sum.settlements.card.grossAmount, 20000);
    assert.equal(sum.settlements.amex.grossAmount, 27000); // 15,000 POS + 12,000 Amex Advance
    assert.equal(sum.settlements.upi.grossAmount, 5000);
    assert.equal(sum.settlements.oldGold.grossValue, 0);

    // Partial settlements + PENDING batch handling
    await cashFlowService.recordSettlement({ channel: 'AMEX', grossAmount: 15000, mdrFee: 300, referenceNo: 'AMX-B1', status: 'SETTLED', settlementDate: '2026-12-22' }, staffUser, 'CS-PUNE');
    await cashFlowService.recordSettlement({ channel: 'AMEX', grossAmount: 12000, mdrFee: 240, referenceNo: 'AMX-B2-PENDING', status: 'PENDING', settlementDate: '2026-12-22' }, staffUser, 'CS-PUNE');

    const amexRep = await cashFlowService.getSettlementReport('AMEX', { storeId: 'CS-PUNE', startDate: '2026-12-22', endDate: '2026-12-22' });
    assert.equal(amexRep.summary.grossAmount, 27000);
    assert.equal(amexRep.summary.settledGross, 15000);
    assert.equal(amexRep.summary.pendingAmount, 12000);
    assert.equal(amexRep.summary.netSettled, 14700);

    await assert.rejects(() => cashFlowService.getSettlementReport('INVALID', { storeId: 'CS-PUNE' }), /must be one of CARD, UPI, AMEX, OLD_GOLD/);
});

test('IST Midnight Boundary & All-Stores Admin Rollup (Including Imitation, Gold Bar & Schemes)', async () => {
    // 2026-12-25 23:59:00 IST = 2026-12-25T18:29:00.000Z
    // 2026-12-26 00:01:00 IST = 2026-12-25T18:31:00.000Z
    db.posOrders.push(
        { id: 'po-ist1', orderNumber: 'IST-1', storeId: 'store-1', status: 'completed', cashPaid: 4000, cardPaid: 0, amexPaid: 0, upiPaid: 0, grandTotal: 4000, createdAt: new Date('2026-12-25T18:29:00.000Z') },
        { id: 'po-ist2', orderNumber: 'IST-2', storeId: 'store-1', status: 'completed', cashPaid: 9000, cardPaid: 0, amexPaid: 0, upiPaid: 0, grandTotal: 9000, createdAt: new Date('2026-12-25T18:31:00.000Z') }
    );
    const dec25 = await cashFlowService.getCashFlowSummary({ storeId: 'CS-PUNE', date: '2026-12-25' });
    const dec26 = await cashFlowService.getCashFlowSummary({ storeId: 'CS-PUNE', date: '2026-12-26' });
    assert.equal(dec25.inHandCash.cashSales, 4000);
    assert.equal(dec26.inHandCash.cashSales, 9000);

    // All-stores Admin rollup includes ImitationSale + GoldBarSale + SchemeInstallment
    const dtRoll = new Date('2026-12-27T08:00:00.000Z');
    db.posOrders.push({ id: 'po-r1', orderNumber: 'R1', storeId: 'store-1', status: 'completed', cashPaid: 1000, cardPaid: 2000, amexPaid: 3000, upiPaid: 4000, grandTotal: 10000, createdAt: dtRoll });
    db.imitationSales.push({ id: 'im-1', orderNumber: 'IM-1', status: 'completed', paymentMode: 'amex', grandTotal: 1500, createdAt: dtRoll });
    db.goldBarSales.push({ id: 'gb-1', orderNumber: 'GB-1', status: 'completed', paymentMode: 'upi', grandTotal: 50000, createdAt: dtRoll });
    db.schemeInstallments.push({ id: 'sc-1', method: 'cash', amount: 5000, date: dtRoll });

    const allRollup = await cashFlowService.getCashFlowSummary({ allStores: true, date: '2026-12-27' });
    assert.equal(allRollup.inHandCash.cashSales, 1000);
    assert.equal(allRollup.inHandCash.otherCashInflows, 5000); // scheme installment cash
    assert.equal(allRollup.settlements.amex.grossAmount, 4500); // 3000 POS + 1500 Imitation
    assert.equal(allRollup.settlements.upi.grossAmount, 54000); // 4000 POS + 50000 Gold Bar
});

test('Legacy Accounting Compatibility: cashbookService.closeDay & expenseService.createExpense', async () => {
    const cashbookService = require('../modules/accounting/cashbook.service');
    const expenseService = require('../modules/accounting/expense.service');

    // Non-cash expense via legacy expenseService resolves shop_id and does NOT insert Cashbook cash_out
    const cbCountBefore = db.cashbooks.length;
    await expenseService.createExpense({ shop_id: 'CS-PUNE', category: 'utility', amount: 1500, paymentMethod: 'upi', date: '2026-12-28', notes: 'Net bill' }, 'u-1');
    assert.equal(db.cashbooks.length, cbCountBefore);

    // Cash expense via legacy expenseService DOES insert Cashbook cash_out
    await expenseService.createExpense({ shop_id: 'CS-PUNE', category: 'misc', amount: 400, paymentMethod: 'cash', date: '2026-12-28', notes: 'Cash expense' }, 'u-1');
    assert.equal(db.cashbooks.length, cbCountBefore + 1);

    // cashbookService.closeDay no longer throws missing function and closes cleanly
    const legacyClosed = await cashbookService.closeDay('CS-PUNE', '2026-12-28', 'u-1', { actualCashCounted: 5000 });
    assert.equal(legacyClosed.status, 'CLOSED');
    assert.equal(legacyClosed.closingCash, 5000);
});

test('All-Stores Settlement Drilldown (POS + Imitation + GoldBar + Scheme), Multi-Day Range & Old Gold Multi-Purity', async () => {
    // 1. All-stores AMEX & UPI settlement reports include POS + Imitation + GoldBar transactions in transactions[]
    const amexAll = await cashFlowService.getSettlementReport('AMEX', { allStores: true, startDate: '2026-12-27', endDate: '2026-12-27' });
    assert.equal(amexAll.summary.grossAmount, 4500);
    assert.equal(amexAll.summary.transactionCount, 2); // POS R1 (3000) + Imitation IM-1 (1500)
    assert.ok(amexAll.transactions.some(t => t.source === 'IMITATION_SALE' && t.amount === 1500));

    const upiAll = await cashFlowService.getSettlementReport('UPI', { allStores: true, startDate: '2026-12-27', endDate: '2026-12-27' });
    assert.equal(upiAll.summary.grossAmount, 54000);
    assert.equal(upiAll.summary.transactionCount, 2); // POS R1 (4000) + Gold Bar GB-1 (50000)
    assert.ok(upiAll.transactions.some(t => t.source === 'GOLD_BAR_SALE' && t.amount === 50000));

    // 2. Old Gold Multi-Purity (18K 10g + 22K 5g) across multi-day range
    const d1 = new Date('2026-12-29T08:00:00.000Z');
    const d2 = new Date('2026-12-30T08:00:00.000Z');
    db.creditMemos.push(
        { id: 'cm-og-18', memoId: 'CS-CM-OG-18', shopId: 'CS-PUNE', memoCategory: 'GOLD_EXCHANGE', paymentMethod: 'gold_exchange', status: 'active', exchangePurity: '18K', exchangeWeight: 10, lockedPureGrams: 7.5, lockedGoldRate: 5800, originalAmount: 58000, createdAt: d1 },
        { id: 'cm-og-22', memoId: 'CS-CM-OG-22', shopId: 'CS-PUNE', memoCategory: 'GOLD_EXCHANGE', paymentMethod: 'gold_exchange', status: 'active', exchangePurity: '22K', exchangeWeight: 5, lockedPureGrams: 4.5833, lockedGoldRate: 7000, originalAmount: 35000, createdAt: d2 }
    );
    const ogRange = await cashFlowService.getSettlementReport('OLD_GOLD', { storeId: 'CS-PUNE', startDate: '2026-12-29', endDate: '2026-12-30' });
    assert.equal(ogRange.summary.transactionCount, 2);
    assert.equal(ogRange.summary.totalWeightGrams, 15);
    assert.equal(ogRange.summary.totalPureWeightGrams, 12.0833);
    assert.equal(ogRange.summary.grossAmount, 93000);
});

test('Controller Dispatch & Validation Contracts: HTTP Layer & Amex CreditMemo Schema', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const controller = require('../modules/cash-flow/cashFlow.controller');

    const runCtrl = (fn, { query = {}, body = {}, params = {}, headers = { 'x-shop-id': 'CS-PUNE' }, user = staffUser } = {}) =>
        new Promise((resolve, reject) => {
            const res = {
                statusCode: 200,
                status(c) { this.statusCode = c; return this; },
                json(payload) { resolve({ statusCode: this.statusCode, payload }); }
            };
            fn({ query, body, params, headers, user }, res, reject);
        });

    // 1. GET /summary controller
    const sumRes = await runCtrl(controller.getSummary, { query: { date: '2026-12-15' } });
    assert.equal(sumRes.statusCode, 200);
    assert.equal(sumRes.payload.success, true);
    assert.equal(sumRes.payload.data.store.shop_id, 'CS-PUNE');

    // 2. GET /settlements/amex controller
    const amexRes = await runCtrl(controller.getSettlement, { params: { channel: 'amex' }, query: { startDate: '2026-12-27', endDate: '2026-12-27', allStores: 'true' } });
    assert.equal(amexRes.statusCode, 200);
    assert.equal(amexRes.payload.data.channel, 'AMEX');
    assert.equal(amexRes.payload.data.summary.grossAmount, 4500);

    // 3. Verify creditMemo.validation.js includes 'amex' & cashFlow.validation.js defines all 6 schemas
    const cmValSrc = fs.readFileSync(path.join(__dirname, '../validations/creditMemo.validation.js'), 'utf8');
    assert.match(cmValSrc, /'amex'/);
    const cfValSrc = fs.readFileSync(path.join(__dirname, '../modules/cash-flow/cashFlow.validation.js'), 'utf8');
    for (const key of ['openCashRegister', 'closeCashRegister', 'reopenCashRegister', 'createExpense', 'cashMovement', 'recordSettlement']) {
        assert.ok(cfValSrc.includes(key), `Missing schema: ${key}`);
    }
});

test('Auto-Fetch Completeness: Per-Store Scheme Installments, Customer Udhar Payments & Paid Online Orders', async () => {
    const dt = new Date('2026-12-31T08:00:00.000Z');
    db.schemeInstallments.push(
        { id: 'sc-pune-1', schemeShopId: 'CS-PUNE', method: 'cash', amount: 3000, date: dt },
        { id: 'sc-pune-2', schemeShopId: 'CS-PUNE', method: 'upi', amount: 7000, date: dt },
        { id: 'sc-mum-1', schemeShopId: 'CS-MUM', method: 'cash', amount: 9000, date: dt }
    );
    db.customerLedgers.push(
        { id: 'cl-1', type: 'credit', transactionType: 'payment', paymentMethod: 'cash', amount: 4500, createdAt: dt },
        { id: 'cl-2', type: 'credit', transactionType: 'payment', paymentMethod: 'card', amount: 8500, createdAt: dt }
    );
    db.orders.push(
        { id: 'ord-rzp-1', orderNumber: 'ORD-WEB-1', orderStatus: 'delivered', paymentStatus: 'COMPLETED', paymentMethod: 'RAZORPAY', grandTotal: 55000, createdAt: dt },
        { id: 'ord-canc-1', orderNumber: 'ORD-WEB-2', orderStatus: 'cancelled', paymentStatus: 'COMPLETED', paymentMethod: 'RAZORPAY', grandTotal: 99999, createdAt: dt }
    );

    // 1. Single-store POS summary (CS-PUNE) automatically includes Pune's scheme installments (3k cash, 7k upi) & excludes Mumbai's!
    const puneSum = await cashFlowService.getCashFlowSummary({ storeId: 'CS-PUNE', date: '2026-12-31' });
    assert.equal(puneSum.inHandCash.otherCashInflows, 3000);
    assert.equal(puneSum.settlements.upi.grossAmount, 7000);

    // 2. All-Stores Admin summary automatically includes Schemes (12k cash + 7k upi) + Udhar (4.5k cash + 8.5k card) + Paid Online Razorpay (55k upi)!
    const allSum = await cashFlowService.getCashFlowSummary({ allStores: true, date: '2026-12-31' });
    assert.equal(allSum.inHandCash.otherCashInflows, 16500); // 3000 + 9000 + 4500
    assert.equal(allSum.settlements.card.grossAmount, 8500);
    assert.equal(allSum.settlements.upi.grossAmount, 62000); // 7000 + 55000

    const upiDrill = await cashFlowService.getSettlementReport('UPI', { allStores: true, startDate: '2026-12-31', endDate: '2026-12-31' });
    assert.ok(upiDrill.transactions.some(t => t.source === 'ONLINE_ORDER' && t.refNumber === 'ORD-WEB-1' && t.amount === 55000));
});

test('Cash Flow Report Generation: Daily-wise, Month-wise & Date-Range-wise with Day-by-Day Breakdown', async () => {
    // 1. Daily-wise report for CS-PUNE on 2026-12-15
    const daily = await cashFlowService.getCashFlowReport({ storeId: 'CS-PUNE', mode: 'daily', date: '2026-12-15' });
    assert.equal(daily.reportMeta.mode, 'daily');
    assert.equal(daily.reportMeta.startDate, '2026-12-15');
    assert.equal(daily.reportMeta.endDate, '2026-12-15');
    assert.equal(daily.dailyBreakdown.length, 1);
    assert.equal(daily.dailyBreakdown[0].date, '2026-12-15');
    assert.equal(daily.dailyBreakdown[0].cashSales, daily.inHandCash.cashSales);
    assert.equal(daily.dailyBreakdown[0].cardGross, daily.settlements.card.grossAmount);
    assert.equal(daily.dailyBreakdown[0].amexGross, daily.settlements.amex.grossAmount);

    // 2. Month-wise report for 2026-12 (31 days, dec 15 + dec 31 bucketed on their exact dates)
    const monthly = await cashFlowService.getCashFlowReport({ allStores: true, mode: 'monthly', month: '2026-12' });
    assert.equal(monthly.reportMeta.mode, 'monthly');
    assert.equal(monthly.reportMeta.startDate, '2026-12-01');
    assert.equal(monthly.reportMeta.endDate, '2026-12-31');
    assert.equal(monthly.dailyBreakdown.length, 31);
    const dec31 = monthly.dailyBreakdown.find(d => d.date === '2026-12-31');
    assert.equal(dec31.otherCashInflows, 16500);
    assert.equal(dec31.upiGross, 62000);
    const sumDailyCard = Number(monthly.dailyBreakdown.reduce((s, d) => s + d.cardGross, 0).toFixed(2));
    assert.equal(sumDailyCard, monthly.settlements.card.grossAmount);

    // 3. Date-Range-wise report (2026-12-10 to 2026-12-16 -> 7 days)
    const range = await cashFlowService.getCashFlowReport({ allStores: true, mode: 'range', startDate: '2026-12-10', endDate: '2026-12-16' });
    assert.equal(range.reportMeta.mode, 'range');
    assert.equal(range.dailyBreakdown.length, 7);

    // 4. Leap-year vs non-leap February month lengths
    const feb2024 = await cashFlowService.getCashFlowReport({ allStores: true, mode: 'monthly', month: '2024-02' });
    assert.equal(feb2024.reportMeta.endDate, '2024-02-29');
    assert.equal(feb2024.dailyBreakdown.length, 29);

    const feb2026 = await cashFlowService.getCashFlowReport({ allStores: true, mode: 'monthly', month: '2026-02' });
    assert.equal(feb2026.reportMeta.endDate, '2026-02-28');
    assert.equal(feb2026.dailyBreakdown.length, 28);

    // 5. Multi-day openingCash accuracy for single store & all-stores
    const rangeWithOpen = await cashFlowService.getCashFlowReport({ storeId: 'CS-PUNE', mode: 'range', startDate: '2026-12-15', endDate: '2026-12-16' });
    assert.equal(rangeWithOpen.inHandCash.openingCash, 10000);
    assert.equal(rangeWithOpen.dailyBreakdown[0].openingCash, 10000);

    // 6. Validation guards: startDate > endDate, invalid month format, and >366 days range
    await assert.rejects(() => cashFlowService.getCashFlowReport({ mode: 'range', startDate: '2026-12-20', endDate: '2026-12-10' }), /cannot be after/);
    await assert.rejects(() => cashFlowService.getCashFlowReport({ mode: 'monthly', month: '2026-13-01' }), /Invalid month format/);
    await assert.rejects(() => cashFlowService.getCashFlowReport({ mode: 'range', startDate: '2025-01-01', endDate: '2026-12-31' }), /cannot exceed 366 days/);
});

test('Bank Master & Cash-to-Bank Drop: Auto-Fetch Cash, Remaining Store Cash, Audit Trail & Guards', async () => {
    const adminUser = { id: 'u-admin', name: 'Admin', role: 'admin' };
    const empUser = { id: 'u-1', name: 'Cashier', role: 'sales_staff' };

    // 1. Admin creates a global HDFC bank & a Mumbai-only ICICI bank
    const hdfc = await cashFlowService.createBankAccount({
        bankName: 'HDFC Bank',
        accountHolder: 'Carbon Smith Pvt Ltd',
        accountNumber: '50200012345678',
        ifscCode: 'HDFC0000123',
        branchName: 'MG Road'
    }, adminUser);
    assert.equal(hdfc.bankName, 'HDFC Bank');
    assert.ok(db.audits.some(a => a.entityType === 'BankAccount' && a.entityId === hdfc.id && a.action === 'CREATE_BANK_ACCOUNT'));

    const mumBank = await cashFlowService.createBankAccount({
        bankName: 'ICICI Bank',
        accountHolder: 'Carbon Smith Mumbai',
        accountNumber: '000405001122',
        storeId: 'CS-MUM'
    }, adminUser);

    // CS-PUNE should only see HDFC (global), NOT ICICI (CS-MUM only)
    const puneBanks = await cashFlowService.listBankAccounts({ storeId: 'CS-PUNE' });
    assert.equal(puneBanks.some(b => b.id === hdfc.id), true);
    assert.equal(puneBanks.some(b => b.id === mumBank.id), false);

    // 2. Check live available store cash on 2026-12-15 for CS-PUNE
    const beforeSum = await cashFlowService.getCashFlowSummary({ storeId: 'CS-PUNE', date: '2026-12-15' });
    const availBefore = beforeSum.inHandCash.expectedCashInHand;
    assert.ok(availBefore > 20000);

    // Over-drop (> available cash) must reject
    await assert.rejects(
        () => cashFlowService.createBankCashDrop({ bankAccountId: hdfc.id, amount: availBefore + 500, date: '2026-12-15' }, empUser, 'CS-PUNE'),
        /cannot exceed available in-hand store cash/
    );

    // Other-branch bank must reject
    await assert.rejects(
        () => cashFlowService.createBankCashDrop({ bankAccountId: mumBank.id, amount: 1000, date: '2026-12-15' }, empUser, 'CS-PUNE'),
        /belongs to another branch/
    );

    // 3. Employee records a ₹20,000 Cash-to-Bank Drop to HDFC
    const drop = await cashFlowService.createBankCashDrop({
        bankAccountId: hdfc.id,
        amount: 20000,
        date: '2026-12-15',
        referenceNo: 'SLIP-9988',
        notes: 'Evening bank deposit'
    }, empUser, 'CS-PUNE');

    assert.equal(drop.cashBeforeDrop, availBefore);
    assert.equal(drop.amount, 20000);
    assert.equal(drop.remainingCashInStore, Number((availBefore - 20000).toFixed(2)));

    // Verify Audit log recorded who, role, bank, before, drop, remaining
    const dropAudit = db.audits.find(a => a.entityType === 'BankCashDrop' && a.entityId === drop.id && a.action === 'CASH_BANK_DROP');
    assert.ok(dropAudit);
    assert.equal(dropAudit.performedById, 'u-1');
    assert.equal(dropAudit.changes.performedByRole, 'sales_staff');
    assert.equal(dropAudit.changes.bankName, 'HDFC Bank');
    assert.equal(dropAudit.changes.remainingCashInStore, drop.remainingCashInStore);

    // 4. Summary & Report reflect exact remaining store cash (no double-counting!)
    const afterSum = await cashFlowService.getCashFlowSummary({ storeId: 'CS-PUNE', date: '2026-12-15' });
    assert.equal(afterSum.inHandCash.bankDropsTotal, 20000);
    assert.equal(afterSum.inHandCash.expectedCashInHand, drop.remainingCashInStore);
    assert.equal(afterSum.bankDrops.totalDropped, 20000);
    assert.equal(afterSum.bankDrops.count, 1);

    const dailyRep = await cashFlowService.getCashFlowReport({ storeId: 'CS-PUNE', mode: 'daily', date: '2026-12-15' });
    assert.equal(dailyRep.dailyBreakdown[0].bankDropsTotal, 20000);
    assert.equal(dailyRep.dailyBreakdown[0].expectedCashInHand, drop.remainingCashInStore);

    // 5. Deactivating bank blocks future drops; CLOSED register blocks drops
    await cashFlowService.updateBankAccount(hdfc.id, { isActive: false }, adminUser);
    await assert.rejects(
        () => cashFlowService.createBankCashDrop({ bankAccountId: hdfc.id, amount: 100, date: '2026-12-15' }, empUser, 'CS-PUNE'),
        /inactive/
    );
    await assert.rejects(
        () => cashFlowService.createBankCashDrop({ bankAccountId: mumBank.id, amount: 100, date: '2026-12-10' }, empUser, 'CS-MUM'),
        /CLOSED/
    );
});

test('Bank Cash Drops Exhaustive Edge Cases: Multiple Sequential Drops to Zero, Re-Activate, Reopen-Then-Drop, All-Stores Rollup & Controller Dispatch', async () => {
    const adminUser = { id: 'u-admin', name: 'Admin', role: 'admin' };
    const empUser = { id: 'u-1', name: 'Cashier', role: 'sales_staff' };

    // 1. Re-activate HDFC bank & verify UPDATE_BANK_ACCOUNT audit log
    const hdfc = db.bankAccounts.find(b => b.bankName === 'HDFC Bank');
    const mumBank = db.bankAccounts.find(b => b.bankName === 'ICICI Bank');
    const reactivated = await cashFlowService.updateBankAccount(hdfc.id, { isActive: true, branchName: 'FC Road' }, adminUser);
    assert.equal(reactivated.isActive, true);
    assert.equal(reactivated.branchName, 'FC Road');
    assert.ok(db.audits.some(a => a.entityType === 'BankAccount' && a.entityId === hdfc.id && a.action === 'UPDATE_BANK_ACCOUNT'));

    // 2. Guards: 0 / negative / non-existent bank / missing store
    await assert.rejects(() => cashFlowService.createBankCashDrop({ bankAccountId: hdfc.id, amount: 0, date: '2026-12-15' }, empUser, 'CS-PUNE'), /greater than 0/);
    await assert.rejects(() => cashFlowService.createBankCashDrop({ bankAccountId: hdfc.id, amount: -50, date: '2026-12-15' }, empUser, 'CS-PUNE'), /greater than 0/);
    await assert.rejects(() => cashFlowService.createBankCashDrop({ bankAccountId: 'no-such-bank', amount: 100, date: '2026-12-15' }, empUser, 'CS-PUNE'), /not found/);
    await assert.rejects(() => cashFlowService.createBankCashDrop({ bankAccountId: hdfc.id, amount: 100, date: '2026-12-15' }, empUser, null), /store context/i);

    // 3. Multiple sequential drops on CS-PUNE (2026-12-15) down to exact ₹0.00 remaining
    const s1 = await cashFlowService.getCashFlowSummary({ storeId: 'CS-PUNE', date: '2026-12-15' });
    const rem1 = s1.inHandCash.expectedCashInHand; // 13,800
    assert.ok(rem1 > 5000);

    const drop2 = await cashFlowService.createBankCashDrop({ bankAccountId: hdfc.id, amount: 5000, date: '2026-12-15', referenceNo: 'SLIP-2' }, adminUser, 'CS-PUNE');
    assert.equal(drop2.cashBeforeDrop, rem1);
    assert.equal(drop2.remainingCashInStore, Number((rem1 - 5000).toFixed(2)));

    // Drop exact remaining balance -> ₹0.00 left in store
    const drop3 = await cashFlowService.createBankCashDrop({ bankAccountId: hdfc.id, amount: drop2.remainingCashInStore, date: '2026-12-15', referenceNo: 'SLIP-3' }, empUser, 'CS-PUNE');
    assert.equal(drop3.remainingCashInStore, 0);

    // Next ₹1 drop must fail
    await assert.rejects(
        () => cashFlowService.createBankCashDrop({ bankAccountId: hdfc.id, amount: 1, date: '2026-12-15' }, empUser, 'CS-PUNE'),
        /cannot exceed available in-hand store cash/
    );

    // 4. Reopen closed CS-MUM day (2026-12-10) -> Bank drop succeeds and reduces store cash accurately
    await cashFlowService.reopenCashRegister({ date: '2026-12-10', reason: 'Need to drop cash to ICICI' }, adminUser, 'CS-MUM');
    const mumBefore = await cashFlowService.getCashFlowSummary({ storeId: 'CS-MUM', date: '2026-12-10' });
    const mumDrop = await cashFlowService.createBankCashDrop({ bankAccountId: mumBank.id, amount: 4000, date: '2026-12-10', referenceNo: 'MUM-SLIP-1' }, empUser, 'CS-MUM');
    assert.equal(mumDrop.remainingCashInStore, Number((mumBefore.inHandCash.expectedCashInHand - 4000).toFixed(2)));

    // 5. All-Stores rollup across 2026-12-10..2026-12-15 sums both CS-PUNE and CS-MUM bank drops
    const allRange = await cashFlowService.getCashFlowSummary({ allStores: true, startDate: '2026-12-10', endDate: '2026-12-15' });
    assert.equal(allRange.inHandCash.bankDropsTotal, Number((20000 + 5000 + drop2.remainingCashInStore + 4000).toFixed(2)));
    assert.equal(allRange.bankDrops.count, 4);

    // 6. Controller & validation contracts for Bank Master & Bank Drops
    const fs = require('node:fs');
    const path = require('node:path');
    const cfController = require('../modules/cash-flow/cashFlow.controller');
    const cfValSrc = fs.readFileSync(path.join(__dirname, '../modules/cash-flow/cashFlow.validation.js'), 'utf8');
    for (const fn of ['listBanks', 'createBank', 'updateBank', 'createBankDrop']) {
        assert.equal(typeof cfController[fn], 'function', `Missing controller: ${fn}`);
    }
    for (const key of ['createBankAccount', 'updateBankAccount', 'createBankCashDrop']) {
        assert.ok(cfValSrc.includes(key), `Missing validation: ${key}`);
    }
});
