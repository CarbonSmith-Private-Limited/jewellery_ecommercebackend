const prisma = require('../../config/prisma');
const ApiError = require('../../utils/ApiError');
const { toPureGoldGrams } = require('../../utils/purityHelper');

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const getISTDateStr = (d = new Date()) => {
    const dt = new Date(new Date(d).getTime() + IST_OFFSET_MS);
    return dt.toISOString().slice(0, 10);
};

const getISTDateBounds = (startStr, endStr) => {
    const s = (startStr || getISTDateStr()).slice(0, 10);
    const e = (endStr || s).slice(0, 10);
    const startUtc = new Date(new Date(`${s}T00:00:00.000Z`).getTime() - IST_OFFSET_MS);
    const endUtc = new Date(new Date(`${e}T23:59:59.999Z`).getTime() - IST_OFFSET_MS);
    return {
        startStr: s,
        endStr: e,
        startUtc,
        endUtc,
        dbDateStart: new Date(`${s}T00:00:00.000Z`),
        dbDateEnd: new Date(`${e}T00:00:00.000Z`)
    };
};

const round2 = (n) => Number((Number(n || 0)).toFixed(2));
const round3 = (n) => Number((Number(n || 0)).toFixed(3));
const round4 = (n) => Number((Number(n || 0)).toFixed(4));

const resolveStore = async (db, shopOrUuid) => {
    if (!shopOrUuid) return null;
    return await db.store.findFirst({
        where: {
            OR: [{ id: shopOrUuid }, { shop_id: shopOrUuid }]
        }
    });
};

const requireStore = async (db, shopOrUuid) => {
    const store = await resolveStore(db, shopOrUuid);
    if (!store) throw ApiError.badRequest('Valid store context (storeId / x-shop-id) is required.');
    return store;
};

/**
 * Compute live Cash In-Hand, Opening/Closing Register, Expenses & Channel Settlements
 */
const getCashFlowSummary = async ({ storeId, allStores = false, date, startDate, endDate }) => {
    const bounds = getISTDateBounds(startDate || date, endDate || date);
    const isSingleDay = bounds.startStr === bounds.endStr;

    let store = null;
    if (!allStores && storeId) {
        store = await resolveStore(prisma, storeId);
        if (!store) throw ApiError.notFound('Store not found');
    }

    const storeFilter = store ? { storeId: store.id } : {};
    const shopIdFilter = store ? { shopId: { in: [store.shop_id, store.id] } } : {};

    // 1. Opening / Closing Register Status (single-day store register + previous closing carry-forward)
    let register = null;
    let suggestedOpeningCash = 0;
    if (store && isSingleDay) {
        register = await prisma.dailyCashRegister.findUnique({
            where: { storeId_businessDate: { storeId: store.id, businessDate: bounds.dbDateStart } },
            include: {
                openedBy: { select: { id: true, name: true } },
                closedBy: { select: { id: true, name: true } }
            }
        });
        if (!register) {
            const prevClosed = await prisma.dailyCashRegister.findFirst({
                where: {
                    storeId: store.id,
                    businessDate: { lt: bounds.dbDateStart },
                    status: 'CLOSED'
                },
                orderBy: { businessDate: 'desc' }
            });
            suggestedOpeningCash = Number(prevClosed?.closingCash || 0);
        }
    }

    // 2. Fetch completed POS Orders
    const posOrders = await prisma.pOSOrder.findMany({
        where: {
            ...storeFilter,
            status: { notIn: ['cancelled'] },
            createdAt: { gte: bounds.startUtc, lte: bounds.endUtc }
        },
        select: {
            id: true,
            orderNumber: true,
            cashPaid: true,
            cardPaid: true,
            amexPaid: true,
            upiPaid: true,
            creditUsed: true,
            grandTotal: true,
            notes: true,
            createdAt: true,
            customer: { select: { name: true, phone: true } }
        },
        orderBy: { createdAt: 'desc' }
    });

    // 3. Imitation Sales, Gold Bar Sales, Scheme Installments (per-store via scheme.shopId!), Credit Memos, Udhar Payments & Online Paid Orders
    const [imitationSales, goldBarSales, schemeInstallments, creditMemos, udharPayments, onlineOrders] = await Promise.all([
        prisma.imitationSale.findMany({
            where: { status: { not: 'cancelled' }, createdAt: { gte: bounds.startUtc, lte: bounds.endUtc } },
            select: { id: true, orderNumber: true, grandTotal: true, paymentMode: true, createdAt: true }
        }),
        prisma.goldBarSale.findMany({
            where: { status: { not: 'cancelled' }, createdAt: { gte: bounds.startUtc, lte: bounds.endUtc } },
            select: { id: true, orderNumber: true, grandTotal: true, paymentMode: true, createdAt: true }
        }),
        prisma.schemeInstallment.findMany({
            where: {
                ...(store ? { scheme: { shopId: { in: [store.shop_id, store.id] } } } : {}),
                date: { gte: bounds.startUtc, lte: bounds.endUtc }
            },
            select: { id: true, amount: true, method: true, date: true }
        }),
        prisma.creditMemo.findMany({
            where: {
                ...shopIdFilter,
                status: { not: 'cancelled' },
                memoCategory: { in: ['ADVANCE', 'GOLD_EXCHANGE'] },
                createdAt: { gte: bounds.startUtc, lte: bounds.endUtc }
            },
            include: { customer: { select: { name: true, phone: true } } },
            orderBy: { createdAt: 'desc' }
        }),
        !store && prisma.customerLedger
            ? prisma.customerLedger.findMany({
                where: { type: 'credit', transactionType: 'payment', createdAt: { gte: bounds.startUtc, lte: bounds.endUtc } },
                select: { id: true, amount: true, paymentMethod: true, createdAt: true }
            })
            : Promise.resolve([]),
        !store && prisma.order
            ? prisma.order.findMany({
                where: {
                    orderStatus: { not: 'cancelled' },
                    paymentStatus: { in: ['completed', 'paid', 'COMPLETED', 'PAID'] },
                    createdAt: { gte: bounds.startUtc, lte: bounds.endUtc }
                },
                select: { id: true, orderNumber: true, grandTotal: true, paymentMethod: true, createdAt: true }
            })
            : Promise.resolve([])
    ]);

    // 4. Expenses & Manual Cashbook Entries
    const [expenses, cashbooks, settlements] = await Promise.all([
        prisma.expense.findMany({
            where: {
                ...storeFilter,
                date: { gte: bounds.dbDateStart, lte: bounds.dbDateEnd }
            },
            include: {
                performedBy: { select: { id: true, name: true } },
                store: { select: { id: true, name: true, shop_id: true } }
            },
            orderBy: { createdAt: 'desc' }
        }),
        prisma.cashbook.findMany({
            where: {
                ...storeFilter,
                date: { gte: bounds.dbDateStart, lte: bounds.dbDateEnd }
            },
            include: { performedBy: { select: { id: true, name: true } } },
            orderBy: { createdAt: 'desc' }
        }),
        prisma.settlementRecord.findMany({
            where: {
                ...storeFilter,
                settlementDate: { gte: bounds.dbDateStart, lte: bounds.dbDateEnd }
            },
            include: { settledBy: { select: { id: true, name: true } } },
            orderBy: { createdAt: 'desc' }
        })
    ]);

    // Aggregate Payment Channels
    let posCash = 0, posCard = 0, posAmex = 0, posUpi = 0;
    for (const o of posOrders) {
        posCash += Number(o.cashPaid || 0);
        posCard += Number(o.cardPaid || 0);
        posAmex += Number(o.amexPaid || 0);
        posUpi += Number(o.upiPaid || 0);
    }

    const addMiscMode = (rows, amountKey, modeKey) => {
        let cash = 0, card = 0, amex = 0, upi = 0;
        for (const r of rows) {
            const amt = Number(r[amountKey] || 0);
            const m = String(r[modeKey] || '').toLowerCase();
            if (m === 'cash') cash += amt;
            else if (m === 'amex') amex += amt;
            else if (m === 'card') card += amt;
            else if (['upi', 'neft', 'rtgs', 'bank_transfer', 'neft_rtgs', 'razorpay', 'online'].includes(m)) upi += amt;
        }
        return { cash, card, amex, upi };
    };

    const imi = store ? { cash: 0, card: 0, amex: 0, upi: 0 } : addMiscMode(imitationSales, 'grandTotal', 'paymentMode');
    const gbar = store ? { cash: 0, card: 0, amex: 0, upi: 0 } : addMiscMode(goldBarSales, 'grandTotal', 'paymentMode');
    const sch = addMiscMode(schemeInstallments, 'amount', 'method');
    const udhar = store ? { cash: 0, card: 0, amex: 0, upi: 0 } : addMiscMode(udharPayments, 'amount', 'paymentMethod');
    const online = store ? { cash: 0, card: 0, amex: 0, upi: 0 } : addMiscMode(onlineOrders, 'grandTotal', 'paymentMethod');

    let memoCash = 0, memoCard = 0, memoAmex = 0, memoUpi = 0;
    let oldGoldWeight = 0, oldGoldPureWeight = 0, oldGoldValue = 0, oldGoldCount = 0;
    for (const m of creditMemos) {
        const amt = Number(m.originalAmount || 0);
        const pm = String(m.paymentMethod || '').toLowerCase();
        if (pm === 'cash') memoCash += amt;
        else if (pm === 'amex') memoAmex += amt;
        else if (pm === 'card') memoCard += amt;
        else if (['upi', 'neft', 'rtgs', 'bank_transfer', 'neft_rtgs'].includes(pm)) memoUpi += amt;
        else if (pm === 'gold_exchange') {
            oldGoldCount += 1;
            const exWt = Number(m.exchangeWeight || 0);
            const exPurity = m.exchangePurity || m.referencePurity || '22K';
            const rate = Number(m.lockedGoldRate || 0);
            oldGoldWeight += exWt;
            oldGoldPureWeight += m.lockedPureGrams ? Number(m.lockedPureGrams) : toPureGoldGrams(exWt, exPurity);
            oldGoldValue += exWt > 0 && rate > 0 ? round2(exWt * rate) : amt;
        }
    }

    // Manual Cashbook inflows/outflows (excluding expense_cash which is summed from Expense table directly)
    let manualCashIn = 0;
    let manualCashOut = 0;
    for (const cb of cashbooks) {
        if (String(cb.source || '').startsWith('expense_')) continue;
        if (String(cb.source || '').startsWith('sale_')) continue;
        if (cb.type === 'cash_in') manualCashIn += Number(cb.amount || 0);
        if (cb.type === 'cash_out') manualCashOut += Number(cb.amount || 0);
    }

    let totalExpenses = 0;
    let cashExpenses = 0;
    let nonCashExpenses = 0;
    for (const ex of expenses) {
        const amt = Number(ex.amount || 0);
        totalExpenses += amt;
        if (String(ex.paymentMethod || 'cash').toLowerCase() === 'cash') cashExpenses += amt;
        else nonCashExpenses += amt;
    }

    const totalCashInflows = round2(posCash + imi.cash + gbar.cash + sch.cash + memoCash + udhar.cash + online.cash + manualCashIn);
    const totalCashOutflows = round2(cashExpenses + manualCashOut);
    const openingCash = Number(register?.openingCash ?? suggestedOpeningCash ?? 0);
    const expectedCashInHand = round2(openingCash + totalCashInflows - totalCashOutflows);

    const cardGross = round2(posCard + imi.card + gbar.card + sch.card + memoCard + udhar.card + online.card);
    const upiGross = round2(posUpi + imi.upi + gbar.upi + sch.upi + memoUpi + udhar.upi + online.upi);
    const amexGross = round2(posAmex + imi.amex + gbar.amex + sch.amex + memoAmex + udhar.amex + online.amex);
    const oldGoldGross = round2(oldGoldValue);

    const sumSettled = (ch) => {
        const rows = settlements.filter(s => s.channel === ch);
        const settledGross = rows.filter(r => r.status === 'SETTLED').reduce((s, r) => s + Number(r.grossAmount || 0), 0);
        const mdr = rows.reduce((s, r) => s + Number(r.mdrFee || 0), 0);
        const net = rows.filter(r => r.status === 'SETTLED').reduce((s, r) => s + Number(r.netSettledAmount || 0), 0);
        return { settledGross: round2(settledGross), mdrFee: round2(mdr), netSettled: round2(net), records: rows };
    };

    const cardSet = sumSettled('CARD');
    const upiSet = sumSettled('UPI');
    const amexSet = sumSettled('AMEX');
    const oldGoldSet = sumSettled('OLD_GOLD');

    return {
        dateRange: { startDate: bounds.startStr, endDate: bounds.endStr, isSingleDay },
        store: store ? { id: store.id, name: store.name, shop_id: store.shop_id } : null,
        register: register ? {
            ...register,
            openingCash: Number(register.openingCash),
            expectedCashInHand: expectedCashInHand,
            actualCashCounted: register.actualCashCounted !== null ? Number(register.actualCashCounted) : null,
            cashDroppedToSafe: Number(register.cashDroppedToSafe || 0),
            cashVariance: register.cashVariance !== null ? Number(register.cashVariance) : null,
            closingCash: register.closingCash !== null ? Number(register.closingCash) : null
        } : {
            status: 'NOT_OPENED',
            businessDate: bounds.startStr,
            openingCash: suggestedOpeningCash,
            suggestedOpeningCash,
            expectedCashInHand
        },
        inHandCash: {
            openingCash: round2(openingCash),
            cashSales: round2(posCash),
            otherCashInflows: round2(imi.cash + gbar.cash + sch.cash + memoCash + udhar.cash + online.cash + manualCashIn),
            totalCashInflows,
            cashExpenses: round2(cashExpenses),
            manualCashOut: round2(manualCashOut),
            totalCashOutflows,
            expectedCashInHand
        },
        expensesSummary: {
            totalExpenses: round2(totalExpenses),
            cashExpenses: round2(cashExpenses),
            nonCashExpenses: round2(nonCashExpenses),
            count: expenses.length,
            items: expenses
        },
        settlements: {
            card: {
                grossAmount: cardGross,
                settledGross: cardSet.settledGross,
                pendingAmount: round2(Math.max(0, cardGross - cardSet.settledGross)),
                mdrFee: cardSet.mdrFee,
                netSettled: cardSet.netSettled,
                records: cardSet.records
            },
            upi: {
                grossAmount: upiGross,
                settledGross: upiSet.settledGross,
                pendingAmount: round2(Math.max(0, upiGross - upiSet.settledGross)),
                mdrFee: upiSet.mdrFee,
                netSettled: upiSet.netSettled,
                records: upiSet.records
            },
            amex: {
                grossAmount: amexGross,
                settledGross: amexSet.settledGross,
                pendingAmount: round2(Math.max(0, amexGross - amexSet.settledGross)),
                mdrFee: amexSet.mdrFee,
                netSettled: amexSet.netSettled,
                records: amexSet.records
            },
            oldGold: {
                count: oldGoldCount,
                totalWeightGrams: round3(oldGoldWeight),
                totalPureWeightGrams: round4(oldGoldPureWeight),
                grossValue: oldGoldGross,
                settledGross: oldGoldSet.settledGross,
                pendingValue: round2(Math.max(0, oldGoldGross - oldGoldSet.settledGross)),
                refiningFee: oldGoldSet.mdrFee,
                netSettled: oldGoldSet.netSettled,
                records: oldGoldSet.records
            }
        },
        cashMovements: cashbooks
    };
};

/**
 * Cash Opening (#8)
 */
const openCashRegister = async (payload, user, headerShopId) => {
    const store = await requireStore(prisma, payload.storeId || headerShopId);
    const bounds = getISTDateBounds(payload.date);

    const existing = await prisma.dailyCashRegister.findUnique({
        where: { storeId_businessDate: { storeId: store.id, businessDate: bounds.dbDateStart } }
    });
    if (existing) {
        throw ApiError.badRequest(`Cash register for ${bounds.startStr} is already ${existing.status}.`);
    }

    let openingCash = payload.openingCash;
    if (openingCash === undefined || openingCash === null) {
        const prevClosed = await prisma.dailyCashRegister.findFirst({
            where: { storeId: store.id, businessDate: { lt: bounds.dbDateStart }, status: 'CLOSED' },
            orderBy: { businessDate: 'desc' }
        });
        openingCash = Number(prevClosed?.closingCash || 0);
    }

    return await prisma.$transaction(async (tx) => {
        const reg = await tx.dailyCashRegister.create({
            data: {
                storeId: store.id,
                businessDate: bounds.dbDateStart,
                openingCash: round2(openingCash),
                openingNotes: payload.openingNotes || null,
                openedById: user.id,
                status: 'OPEN'
            },
            include: { openedBy: { select: { id: true, name: true } } }
        });

        await tx.audit.create({
            data: {
                entityType: 'DailyCashRegister',
                entityId: reg.id,
                action: 'OPEN_DAY',
                changes: { storeId: store.id, businessDate: bounds.startStr, openingCash: round2(openingCash), notes: payload.openingNotes },
                performedById: user.id
            }
        });

        return reg;
    });
};

/**
 * Cash Closing (#7)
 */
const closeCashRegister = async (payload, user, headerShopId) => {
    const store = await requireStore(prisma, payload.storeId || headerShopId);
    const bounds = getISTDateBounds(payload.date);

    const summary = await getCashFlowSummary({ storeId: store.id, date: bounds.startStr });
    const expectedCash = Number(summary.inHandCash.expectedCashInHand || 0);
    const actualCounted = round2(payload.actualCashCounted);
    const cashDropped = round2(payload.cashDroppedToSafe || 0);
    if (cashDropped > actualCounted) {
        throw ApiError.badRequest('Cash dropped to safe cannot exceed Actual Cash Counted.');
    }

    const closingCash = round2(actualCounted - cashDropped);
    const variance = round2(actualCounted - expectedCash);

    return await prisma.$transaction(async (tx) => {
        const existing = await tx.dailyCashRegister.findUnique({
            where: { storeId_businessDate: { storeId: store.id, businessDate: bounds.dbDateStart } }
        });
        if (existing && existing.status === 'CLOSED') {
            throw ApiError.badRequest(`Cash register for ${bounds.startStr} is already CLOSED.`);
        }

        const reg = existing
            ? await tx.dailyCashRegister.update({
                where: { id: existing.id },
                data: {
                    expectedCashInHand: expectedCash,
                    actualCashCounted: actualCounted,
                    cashDroppedToSafe: cashDropped,
                    cashVariance: variance,
                    closingCash,
                    closingNotes: payload.closingNotes || null,
                    denominations: payload.denominations || null,
                    status: 'CLOSED',
                    closedById: user.id,
                    closedAt: new Date()
                },
                include: { openedBy: { select: { id: true, name: true } }, closedBy: { select: { id: true, name: true } } }
            })
            : await tx.dailyCashRegister.create({
                data: {
                    storeId: store.id,
                    businessDate: bounds.dbDateStart,
                    openingCash: Number(summary.inHandCash.openingCash || 0),
                    openedById: user.id,
                    expectedCashInHand: expectedCash,
                    actualCashCounted: actualCounted,
                    cashDroppedToSafe: cashDropped,
                    cashVariance: variance,
                    closingCash,
                    closingNotes: payload.closingNotes || null,
                    denominations: payload.denominations || null,
                    status: 'CLOSED',
                    closedById: user.id,
                    closedAt: new Date()
                },
                include: { openedBy: { select: { id: true, name: true } }, closedBy: { select: { id: true, name: true } } }
            });

        if (cashDropped > 0) {
            await tx.cashbook.create({
                data: {
                    storeId: store.id,
                    date: bounds.dbDateStart,
                    type: 'cash_out',
                    amount: cashDropped,
                    source: 'closing_safe_drop',
                    referenceId: reg.id,
                    notes: payload.closingNotes || `Safe/Bank drop at closing (${bounds.startStr})`,
                    performedById: user.id
                }
            });
        }

        await tx.audit.create({
            data: {
                entityType: 'DailyCashRegister',
                entityId: reg.id,
                action: 'CLOSE_DAY',
                changes: { storeId: store.id, businessDate: bounds.startStr, expectedCash, actualCounted, cashDropped, closingCash, variance },
                performedById: user.id
            }
        });

        return reg;
    });
};

const reopenCashRegister = async (payload, user, headerShopId) => {
    const store = await requireStore(prisma, payload.storeId || headerShopId);
    const bounds = getISTDateBounds(payload.date);

    const reg = await prisma.dailyCashRegister.findUnique({
        where: { storeId_businessDate: { storeId: store.id, businessDate: bounds.dbDateStart } }
    });
    if (!reg) throw ApiError.notFound(`No register found for ${bounds.startStr}`);
    if (reg.status !== 'CLOSED') throw ApiError.badRequest('Register is already OPEN.');

    return await prisma.$transaction(async (tx) => {
        await tx.cashbook.deleteMany({ where: { referenceId: reg.id, source: 'closing_safe_drop' } });
        const updated = await tx.dailyCashRegister.update({
            where: { id: reg.id },
            data: { status: 'OPEN', closedById: null, closedAt: null }
        });
        await tx.audit.create({
            data: {
                entityType: 'DailyCashRegister',
                entityId: reg.id,
                action: 'REOPEN_DAY',
                changes: { businessDate: bounds.startStr, reason: payload.reason },
                performedById: user.id
            }
        });
        return updated;
    });
};

/**
 * Daily Expenses (#1)
 */
const createDailyExpense = async (payload, user, headerShopId) => {
    if (!payload.amount || Number(payload.amount) <= 0) {
        throw ApiError.badRequest('Expense amount must be greater than 0.');
    }
    const store = await requireStore(prisma, payload.storeId || headerShopId);
    const bounds = getISTDateBounds(payload.date);

    const reg = await prisma.dailyCashRegister.findUnique({
        where: { storeId_businessDate: { storeId: store.id, businessDate: bounds.dbDateStart } }
    });
    if (reg && reg.status === 'CLOSED') {
        throw ApiError.badRequest(`Cannot add expense: Cash register for ${bounds.startStr} is already CLOSED.`);
    }

    const paymentMethod = String(payload.paymentMethod || 'cash').toLowerCase();
    return await prisma.$transaction(async (tx) => {
        const expense = await tx.expense.create({
            data: {
                storeId: store.id,
                category: payload.category,
                amount: round2(payload.amount),
                paymentMethod,
                referenceNo: payload.referenceNo || null,
                date: bounds.dbDateStart,
                notes: payload.notes || null,
                performedById: user.id
            },
            include: { performedBy: { select: { id: true, name: true } } }
        });

        if (paymentMethod === 'cash') {
            await tx.cashbook.create({
                data: {
                    storeId: store.id,
                    date: bounds.dbDateStart,
                    type: 'cash_out',
                    amount: round2(payload.amount),
                    source: 'expense_cash',
                    referenceId: expense.id,
                    notes: `${payload.category}: ${payload.notes || 'Daily expense'}`,
                    performedById: user.id
                }
            });
        }

        return expense;
    });
};

const deleteDailyExpense = async (expenseId, user) => {
    const expense = await prisma.expense.findUnique({ where: { id: expenseId } });
    if (!expense) throw ApiError.notFound('Expense not found');

    const reg = await prisma.dailyCashRegister.findUnique({
        where: { storeId_businessDate: { storeId: expense.storeId, businessDate: expense.date } }
    });
    if (reg && reg.status === 'CLOSED') {
        throw ApiError.badRequest('Cannot delete expense for a CLOSED business date.');
    }

    return await prisma.$transaction(async (tx) => {
        await tx.cashbook.deleteMany({ where: { referenceId: expense.id, source: 'expense_cash' } });
        await tx.expense.delete({ where: { id: expenseId } });
        await tx.audit.create({
            data: {
                entityType: 'Expense',
                entityId: expenseId,
                action: 'DELETE',
                changes: { amount: Number(expense.amount), category: expense.category, paymentMethod: expense.paymentMethod },
                performedById: user.id
            }
        });
        return { deleted: true };
    });
};

const recordCashMovement = async (payload, user, headerShopId) => {
    if (!payload.amount || Number(payload.amount) <= 0) {
        throw ApiError.badRequest('Cash movement amount must be greater than 0.');
    }
    if (!['cash_in', 'cash_out'].includes(payload.type)) {
        throw ApiError.badRequest('Movement type must be cash_in or cash_out.');
    }
    const store = await requireStore(prisma, payload.storeId || headerShopId);
    const bounds = getISTDateBounds(payload.date);

    const reg = await prisma.dailyCashRegister.findUnique({
        where: { storeId_businessDate: { storeId: store.id, businessDate: bounds.dbDateStart } }
    });
    if (reg && reg.status === 'CLOSED') {
        throw ApiError.badRequest(`Cannot record cash movement: Cash register for ${bounds.startStr} is CLOSED.`);
    }

    return await prisma.cashbook.create({
        data: {
            storeId: store.id,
            date: bounds.dbDateStart,
            type: payload.type,
            amount: round2(payload.amount),
            source: payload.source || 'manual_adjustment',
            notes: payload.notes || null,
            performedById: user.id
        },
        include: { performedBy: { select: { id: true, name: true } } }
    });
};

/**
 * Detailed Settlement Reports (#2 Card, #3 UPI, #4 Amex, #5 Old Gold)
 */
const getSettlementReport = async (channel, { storeId, allStores = false, startDate, endDate }) => {
    const ch = String(channel || '').toUpperCase();
    if (!['CARD', 'UPI', 'AMEX', 'OLD_GOLD'].includes(ch)) {
        throw ApiError.badRequest('Channel must be one of CARD, UPI, AMEX, OLD_GOLD.');
    }

    const bounds = getISTDateBounds(startDate, endDate);
    const store = (!allStores && storeId) ? await resolveStore(prisma, storeId) : null;
    const storeFilter = store ? { storeId: store.id } : {};
    const shopIdFilter = store ? { shopId: { in: [store.shop_id, store.id] } } : {};

    const transactions = [];

    if (ch === 'OLD_GOLD') {
        const memos = await prisma.creditMemo.findMany({
            where: {
                ...shopIdFilter,
                paymentMethod: 'gold_exchange',
                status: { not: 'cancelled' },
                createdAt: { gte: bounds.startUtc, lte: bounds.endUtc }
            },
            include: { customer: { select: { name: true, phone: true } } },
            orderBy: { createdAt: 'desc' }
        });
        for (const m of memos) {
            const wt = Number(m.exchangeWeight || 0);
            const purity = m.exchangePurity || m.referencePurity || '22K';
            const rate = Number(m.lockedGoldRate || 0);
            const pureWt = m.lockedPureGrams ? Number(m.lockedPureGrams) : toPureGoldGrams(wt, purity);
            const goldVal = wt > 0 && rate > 0 ? round2(wt * rate) : Number(m.originalAmount || 0);
            transactions.push({
                id: m.id,
                refNumber: m.memoId,
                source: 'OLD_GOLD_EXCHANGE',
                customerName: m.customer?.name || 'Customer',
                customerPhone: m.customer?.phone || '-',
                purity,
                exchangeWeight: round3(wt),
                pureWeightGrams: round4(pureWt),
                ratePerGram: round2(rate),
                amount: goldVal,
                memoTotal: round2(m.originalAmount),
                createdAt: m.createdAt
            });
        }
    } else {
        const orders = await prisma.pOSOrder.findMany({
            where: {
                ...storeFilter,
                status: { notIn: ['cancelled'] },
                createdAt: { gte: bounds.startUtc, lte: bounds.endUtc },
                ...(ch === 'CARD' ? { cardPaid: { gt: 0 } } : ch === 'AMEX' ? { amexPaid: { gt: 0 } } : { upiPaid: { gt: 0 } })
            },
            include: { customer: { select: { name: true, phone: true } } },
            orderBy: { createdAt: 'desc' }
        });
        for (const o of orders) {
            const amt = ch === 'CARD' ? Number(o.cardPaid) : ch === 'AMEX' ? Number(o.amexPaid) : Number(o.upiPaid);
            transactions.push({
                id: o.id,
                refNumber: o.orderNumber,
                source: 'POS_ORDER',
                customerName: o.customer?.name || 'Walk-in',
                customerPhone: o.customer?.phone || '-',
                amount: round2(amt),
                grandTotal: round2(o.grandTotal),
                notes: o.notes,
                createdAt: o.createdAt
            });
        }

        const memoMethods = ch === 'CARD' ? ['card'] : ch === 'AMEX' ? ['amex'] : ['upi', 'neft', 'rtgs', 'bank_transfer', 'neft_rtgs'];
        const memos = await prisma.creditMemo.findMany({
            where: {
                ...shopIdFilter,
                paymentMethod: { in: memoMethods },
                status: { not: 'cancelled' },
                createdAt: { gte: bounds.startUtc, lte: bounds.endUtc }
            },
            include: { customer: { select: { name: true, phone: true } } },
            orderBy: { createdAt: 'desc' }
        });
        for (const m of memos) {
            transactions.push({
                id: m.id,
                refNumber: m.memoId,
                source: 'CREDIT_MEMO_ADVANCE',
                customerName: m.customer?.name || 'Customer',
                customerPhone: m.customer?.phone || '-',
                amount: round2(m.originalAmount),
                grandTotal: round2(m.originalAmount),
                notes: m.notes,
                createdAt: m.createdAt
            });
        }

        const miscModes = ch === 'CARD' ? ['card'] : ch === 'AMEX' ? ['amex'] : ['upi', 'neft', 'rtgs', 'bank_transfer', 'neft_rtgs', 'razorpay', 'online'];
        const schRows = await prisma.schemeInstallment.findMany({
            where: {
                ...(store ? { scheme: { shopId: { in: [store.shop_id, store.id] } } } : {}),
                method: { in: miscModes },
                date: { gte: bounds.startUtc, lte: bounds.endUtc }
            },
            orderBy: { date: 'desc' }
        });
        schRows.forEach(r => transactions.push({ id: r.id, refNumber: r.id.slice(0, 8).toUpperCase(), source: 'SCHEME_INSTALLMENT', customerName: 'Scheme', customerPhone: '-', amount: round2(r.amount), grandTotal: round2(r.amount), createdAt: r.date || r.createdAt }));

        if (!store) {
            const onlineMethodFilter = ch === 'CARD' ? ['card', 'CARD'] : ch === 'AMEX' ? ['amex', 'AMEX'] : ['upi', 'neft', 'rtgs', 'bank_transfer', 'neft_rtgs', 'razorpay', 'online', 'RAZORPAY', 'ONLINE', 'UPI'];
            const [imiRows, gbarRows, udharRows, onlineRows] = await Promise.all([
                prisma.imitationSale.findMany({
                    where: { status: { not: 'cancelled' }, paymentMode: { in: miscModes }, createdAt: { gte: bounds.startUtc, lte: bounds.endUtc } },
                    orderBy: { createdAt: 'desc' }
                }),
                prisma.goldBarSale.findMany({
                    where: { status: { not: 'cancelled' }, paymentMode: { in: miscModes }, createdAt: { gte: bounds.startUtc, lte: bounds.endUtc } },
                    orderBy: { createdAt: 'desc' }
                }),
                prisma.customerLedger
                    ? prisma.customerLedger.findMany({
                        where: { type: 'credit', transactionType: 'payment', paymentMethod: { in: miscModes }, createdAt: { gte: bounds.startUtc, lte: bounds.endUtc } },
                        include: { customer: { select: { name: true, phone: true } } },
                        orderBy: { createdAt: 'desc' }
                    })
                    : Promise.resolve([]),
                prisma.order
                    ? prisma.order.findMany({
                        where: {
                            orderStatus: { not: 'cancelled' },
                            paymentStatus: { in: ['completed', 'paid', 'COMPLETED', 'PAID'] },
                            paymentMethod: { in: onlineMethodFilter },
                            createdAt: { gte: bounds.startUtc, lte: bounds.endUtc }
                        },
                        include: { user: { select: { name: true, phone: true } } },
                        orderBy: { createdAt: 'desc' }
                    })
                    : Promise.resolve([])
            ]);
            imiRows.forEach(r => transactions.push({ id: r.id, refNumber: r.orderNumber, source: 'IMITATION_SALE', customerName: 'Store Sale', customerPhone: '-', amount: round2(r.grandTotal), grandTotal: round2(r.grandTotal), createdAt: r.createdAt }));
            gbarRows.forEach(r => transactions.push({ id: r.id, refNumber: r.orderNumber, source: 'GOLD_BAR_SALE', customerName: 'Bullion Sale', customerPhone: '-', amount: round2(r.grandTotal), grandTotal: round2(r.grandTotal), createdAt: r.createdAt }));
            udharRows.forEach(r => transactions.push({ id: r.id, refNumber: r.id.slice(0, 8).toUpperCase(), source: 'UDHAR_PAYMENT', customerName: r.customer?.name || 'Customer', customerPhone: r.customer?.phone || '-', amount: round2(r.amount), grandTotal: round2(r.amount), createdAt: r.createdAt }));
            onlineRows.forEach(r => transactions.push({ id: r.id, refNumber: r.orderNumber, source: 'ONLINE_ORDER', customerName: r.user?.name || 'Online Customer', customerPhone: r.user?.phone || '-', amount: round2(r.grandTotal), grandTotal: round2(r.grandTotal), createdAt: r.createdAt }));
        }
    }

    const records = await prisma.settlementRecord.findMany({
        where: {
            ...storeFilter,
            channel: ch,
            settlementDate: { gte: bounds.dbDateStart, lte: bounds.dbDateEnd }
        },
        include: { settledBy: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'desc' }
    });

    const grossAmount = round2(transactions.reduce((s, t) => s + Number(t.amount || 0), 0));
    const settledGross = round2(records.filter(r => r.status === 'SETTLED').reduce((s, r) => s + Number(r.grossAmount || 0), 0));
    const mdrFee = round2(records.reduce((s, r) => s + Number(r.mdrFee || 0), 0));
    const netSettled = round2(records.filter(r => r.status === 'SETTLED').reduce((s, r) => s + Number(r.netSettledAmount || 0), 0));

    return {
        channel: ch,
        dateRange: { startDate: bounds.startStr, endDate: bounds.endStr },
        summary: {
            transactionCount: transactions.length,
            grossAmount,
            settledGross,
            pendingAmount: round2(Math.max(0, grossAmount - settledGross)),
            mdrFee,
            netSettled,
            ...(ch === 'OLD_GOLD' ? {
                totalWeightGrams: round3(transactions.reduce((s, t) => s + Number(t.exchangeWeight || 0), 0)),
                totalPureWeightGrams: round4(transactions.reduce((s, t) => s + Number(t.pureWeightGrams || 0), 0))
            } : {})
        },
        transactions,
        settlementRecords: records
    };
};

const recordSettlement = async (payload, user, headerShopId) => {
    const store = await requireStore(prisma, payload.storeId || headerShopId);
    const bounds = getISTDateBounds(payload.settlementDate);
    const gross = round2(payload.grossAmount);
    const fee = round2(payload.mdrFee || 0);
    const net = payload.netSettledAmount !== undefined ? round2(payload.netSettledAmount) : round2(Math.max(0, gross - fee));

    return await prisma.$transaction(async (tx) => {
        const rec = await tx.settlementRecord.create({
            data: {
                storeId: store.id,
                settlementDate: bounds.dbDateStart,
                channel: payload.channel,
                grossAmount: gross,
                mdrFee: fee,
                netSettledAmount: net,
                referenceNo: payload.referenceNo || null,
                status: payload.status || 'SETTLED',
                notes: payload.notes || null,
                settledById: user.id
            },
            include: { settledBy: { select: { id: true, name: true } } }
        });

        await tx.audit.create({
            data: {
                entityType: 'SettlementRecord',
                entityId: rec.id,
                action: 'RECORD_SETTLEMENT',
                changes: { channel: payload.channel, grossAmount: gross, mdrFee: fee, netSettledAmount: net, referenceNo: payload.referenceNo },
                performedById: user.id
            }
        });

        return rec;
    });
};

module.exports = {
    getCashFlowSummary,
    openCashRegister,
    closeCashRegister,
    reopenCashRegister,
    createDailyExpense,
    deleteDailyExpense,
    recordCashMovement,
    getSettlementReport,
    recordSettlement
};
