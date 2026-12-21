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

const resolveReportDateRange = ({ mode = 'range', date, month, startDate, endDate }) => {
    const m = String(mode || 'range').toLowerCase();
    if (m === 'daily') {
        const s = (date || startDate || getISTDateStr()).slice(0, 10);
        return { mode: 'daily', startDate: s, endDate: s, label: s };
    }
    if (m === 'monthly') {
        const ym = String(month || (date || startDate || getISTDateStr()).slice(0, 7)).trim();
        if (!/^\d{4}-\d{2}$/.test(ym)) {
            throw ApiError.badRequest('Invalid month format. Expected YYYY-MM.');
        }
        const [y, mo] = ym.split('-').map(Number);
        if (mo < 1 || mo > 12) {
            throw ApiError.badRequest('Invalid month format. Expected YYYY-MM.');
        }
        const lastDay = new Date(Date.UTC(y, mo, 0)).getUTCDate();
        const s = `${ym}-01`;
        const e = `${ym}-${String(lastDay).padStart(2, '0')}`;
        return { mode: 'monthly', startDate: s, endDate: e, month: ym, label: ym };
    }
    const s = (startDate || date || getISTDateStr()).slice(0, 10);
    const e = (endDate || s).slice(0, 10);
    if (s > e) {
        throw ApiError.badRequest('startDate cannot be after endDate.');
    }
    return { mode: 'range', startDate: s, endDate: e, label: s === e ? s : `${s}_to_${e}` };
};

const enumerateDateStrings = (startStr, endStr) => {
    const startMs = new Date(`${startStr}T00:00:00.000Z`).getTime();
    const endMs = new Date(`${endStr}T00:00:00.000Z`).getTime();
    const days = Math.round((endMs - startMs) / 86400000);
    if (days > 366) {
        throw ApiError.badRequest('Report range cannot exceed 366 days.');
    }
    const out = [];
    for (let i = 0; i <= days; i++) {
        out.push(new Date(startMs + i * 86400000).toISOString().slice(0, 10));
    }
    return out;
};

/**
 * Compute live Cash In-Hand, Opening/Closing Register, Expenses & Channel Settlements
 */
const getCashFlowSummary = async ({ storeId, allStores = false, date, startDate, endDate, includeDailyBreakdown = false }) => {
    const bounds = getISTDateBounds(startDate || date, endDate || date);
    const isSingleDay = bounds.startStr === bounds.endStr;

    let store = null;
    if (!allStores && storeId) {
        store = await resolveStore(prisma, storeId);
        if (!store) throw ApiError.notFound('Store not found');
    }

    const storeFilter = store ? { storeId: store.id } : {};
    const shopIdFilter = store ? { shopId: { in: [store.shop_id, store.id] } } : {};

    // 1. Opening / Closing Register Status (single-day store register + carry-forward opening cash for both single-day & multi-day ranges)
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
    } else if (store && !isSingleDay) {
        const startReg = await prisma.dailyCashRegister.findUnique({
            where: { storeId_businessDate: { storeId: store.id, businessDate: bounds.dbDateStart } }
        });
        if (startReg) {
            suggestedOpeningCash = Number(startReg.openingCash || 0);
        } else {
            const prevClosed = await prisma.dailyCashRegister.findFirst({
                where: { storeId: store.id, businessDate: { lt: bounds.dbDateStart }, status: 'CLOSED' },
                orderBy: { businessDate: 'desc' }
            });
            suggestedOpeningCash = Number(prevClosed?.closingCash || 0);
        }
    } else if (!store && prisma.dailyCashRegister?.findMany) {
        const startRegs = await prisma.dailyCashRegister.findMany({
            where: { businessDate: bounds.dbDateStart }
        });
        suggestedOpeningCash = round2(startRegs.reduce((s, r) => s + Number(r.openingCash || 0), 0));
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

    // 4. Expenses, Manual Cashbook Entries, Settlements & Bank Cash Drops
    const [expenses, cashbooks, settlements, bankDrops] = await Promise.all([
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
        }),
        prisma.bankCashDrop?.findMany
            ? prisma.bankCashDrop.findMany({
                where: {
                    ...storeFilter,
                    dropDate: { gte: bounds.dbDateStart, lte: bounds.dbDateEnd }
                },
                include: {
                    bankAccount: { select: { id: true, bankName: true, accountNumber: true, accountHolder: true, ifscCode: true } },
                    store: { select: { id: true, name: true, shop_id: true } },
                    performedBy: { select: { id: true, name: true, role: true } }
                },
                orderBy: { createdAt: 'desc' }
            })
            : Promise.resolve([])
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

    // Manual Cashbook inflows/outflows (excluding expense_cash, sale_, and bank_drop which is summed from BankCashDrop directly)
    let manualCashIn = 0;
    let manualCashOut = 0;
    for (const cb of cashbooks) {
        if (String(cb.source || '').startsWith('expense_')) continue;
        if (String(cb.source || '').startsWith('sale_')) continue;
        if (cb.source === 'bank_drop') continue;
        if (cb.type === 'cash_in') manualCashIn += Number(cb.amount || 0);
        if (cb.type === 'cash_out') manualCashOut += Number(cb.amount || 0);
    }

    const bankDropsTotal = round2(bankDrops.reduce((s, d) => s + Number(d.amount || 0), 0));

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
    const totalCashOutflows = round2(cashExpenses + manualCashOut + bankDropsTotal);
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

    let dailyBreakdown;
    if (includeDailyBreakdown) {
        const dateKeys = enumerateDateStrings(bounds.startStr, bounds.endStr);
        const registersInRange = prisma.dailyCashRegister?.findMany
            ? await prisma.dailyCashRegister.findMany({
                where: {
                    ...storeFilter,
                    businessDate: { gte: bounds.dbDateStart, lte: bounds.dbDateEnd }
                },
                orderBy: { businessDate: 'asc' }
            })
            : [];

        const dayMap = {};
        for (const dk of dateKeys) {
            dayMap[dk] = {
                date: dk,
                registerStatus: 'NOT_OPENED',
                openingCash: 0,
                cashSales: 0,
                otherCashInflows: 0,
                totalCashInflows: 0,
                cashExpenses: 0,
                nonCashExpenses: 0,
                totalExpenses: 0,
                manualCashIn: 0,
                manualCashOut: 0,
                bankDropsTotal: 0,
                expectedCashInHand: 0,
                actualCashCounted: null,
                cashDroppedToSafe: 0,
                closingCash: null,
                cashVariance: null,
                cardGross: 0,
                upiGross: 0,
                amexGross: 0,
                oldGoldGross: 0,
                oldGoldWeightGrams: 0,
                oldGoldCount: 0,
                settledCard: 0,
                settledUpi: 0,
                settledAmex: 0,
                settledOldGold: 0
            };
        }

        const dbDateStr = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);

        for (const r of registersInRange) {
            const dk = dbDateStr(r.businessDate);
            const row = dayMap[dk];
            if (!row) continue;
            row.openingCash = round2(row.openingCash + Number(r.openingCash || 0));
            row.cashDroppedToSafe = round2(row.cashDroppedToSafe + Number(r.cashDroppedToSafe || 0));
            if (r.actualCashCounted !== null && r.actualCashCounted !== undefined) {
                row.actualCashCounted = round2((row.actualCashCounted || 0) + Number(r.actualCashCounted));
            }
            if (r.closingCash !== null && r.closingCash !== undefined) {
                row.closingCash = round2((row.closingCash || 0) + Number(r.closingCash));
            }
            if (r.cashVariance !== null && r.cashVariance !== undefined) {
                row.cashVariance = round2((row.cashVariance || 0) + Number(r.cashVariance));
            }
            if (row.registerStatus === 'NOT_OPENED' || r.status === 'OPEN') {
                row.registerStatus = r.status;
            }
        }

        for (const o of posOrders) {
            const row = dayMap[getISTDateStr(o.createdAt)];
            if (!row) continue;
            row.cashSales += Number(o.cashPaid || 0);
            row.cardGross += Number(o.cardPaid || 0);
            row.amexGross += Number(o.amexPaid || 0);
            row.upiGross += Number(o.upiPaid || 0);
        }

        const bucketMisc = (rows, amountKey, modeKey, dateGetter) => {
            for (const r of rows) {
                const row = dayMap[dateGetter(r)];
                if (!row) continue;
                const amt = Number(r[amountKey] || 0);
                const m = String(r[modeKey] || '').toLowerCase();
                if (m === 'cash') row.otherCashInflows += amt;
                else if (m === 'amex') row.amexGross += amt;
                else if (m === 'card') row.cardGross += amt;
                else if (['upi', 'neft', 'rtgs', 'bank_transfer', 'neft_rtgs', 'razorpay', 'online'].includes(m)) row.upiGross += amt;
            }
        };

        if (!store) {
            bucketMisc(imitationSales, 'grandTotal', 'paymentMode', r => getISTDateStr(r.createdAt));
            bucketMisc(goldBarSales, 'grandTotal', 'paymentMode', r => getISTDateStr(r.createdAt));
            bucketMisc(udharPayments, 'amount', 'paymentMethod', r => getISTDateStr(r.createdAt));
            bucketMisc(onlineOrders, 'grandTotal', 'paymentMethod', r => getISTDateStr(r.createdAt));
        }
        bucketMisc(schemeInstallments, 'amount', 'method', r => getISTDateStr(r.date));

        for (const m of creditMemos) {
            const row = dayMap[getISTDateStr(m.createdAt)];
            if (!row) continue;
            const amt = Number(m.originalAmount || 0);
            const pm = String(m.paymentMethod || '').toLowerCase();
            if (pm === 'cash') row.otherCashInflows += amt;
            else if (pm === 'amex') row.amexGross += amt;
            else if (pm === 'card') row.cardGross += amt;
            else if (['upi', 'neft', 'rtgs', 'bank_transfer', 'neft_rtgs'].includes(pm)) row.upiGross += amt;
            else if (pm === 'gold_exchange') {
                row.oldGoldCount += 1;
                const exWt = Number(m.exchangeWeight || 0);
                const rate = Number(m.lockedGoldRate || 0);
                row.oldGoldWeightGrams += exWt;
                row.oldGoldGross += exWt > 0 && rate > 0 ? round2(exWt * rate) : amt;
            }
        }

        for (const cb of cashbooks) {
            if (String(cb.source || '').startsWith('expense_')) continue;
            if (String(cb.source || '').startsWith('sale_')) continue;
            if (cb.source === 'bank_drop') continue;
            const row = dayMap[dbDateStr(cb.date)];
            if (!row) continue;
            if (cb.type === 'cash_in') {
                row.manualCashIn += Number(cb.amount || 0);
                row.otherCashInflows += Number(cb.amount || 0);
            }
            if (cb.type === 'cash_out') row.manualCashOut += Number(cb.amount || 0);
        }

        for (const bd of bankDrops) {
            const row = dayMap[dbDateStr(bd.dropDate)];
            if (!row) continue;
            row.bankDropsTotal += Number(bd.amount || 0);
        }

        for (const ex of expenses) {
            const row = dayMap[dbDateStr(ex.date)];
            if (!row) continue;
            const amt = Number(ex.amount || 0);
            row.totalExpenses += amt;
            if (String(ex.paymentMethod || 'cash').toLowerCase() === 'cash') row.cashExpenses += amt;
            else row.nonCashExpenses += amt;
        }

        for (const st of settlements) {
            if (st.status !== 'SETTLED') continue;
            const row = dayMap[dbDateStr(st.settlementDate)];
            if (!row) continue;
            const amt = Number(st.grossAmount || 0);
            if (st.channel === 'CARD') row.settledCard += amt;
            else if (st.channel === 'UPI') row.settledUpi += amt;
            else if (st.channel === 'AMEX') row.settledAmex += amt;
            else if (st.channel === 'OLD_GOLD') row.settledOldGold += amt;
        }

        dailyBreakdown = dateKeys.map(dk => {
            const r = dayMap[dk];
            r.cashSales = round2(r.cashSales);
            r.otherCashInflows = round2(r.otherCashInflows);
            r.totalCashInflows = round2(r.cashSales + r.otherCashInflows);
            r.cashExpenses = round2(r.cashExpenses);
            r.nonCashExpenses = round2(r.nonCashExpenses);
            r.totalExpenses = round2(r.totalExpenses);
            r.manualCashIn = round2(r.manualCashIn);
            r.manualCashOut = round2(r.manualCashOut);
            r.bankDropsTotal = round2(r.bankDropsTotal);
            r.expectedCashInHand = round2(r.openingCash + r.totalCashInflows - r.cashExpenses - r.manualCashOut - r.bankDropsTotal);
            r.cardGross = round2(r.cardGross);
            r.upiGross = round2(r.upiGross);
            r.amexGross = round2(r.amexGross);
            r.oldGoldGross = round2(r.oldGoldGross);
            r.oldGoldWeightGrams = round3(r.oldGoldWeightGrams);
            r.settledCard = round2(r.settledCard);
            r.settledUpi = round2(r.settledUpi);
            r.settledAmex = round2(r.settledAmex);
            r.settledOldGold = round2(r.settledOldGold);
            return r;
        });
    }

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
            bankDropsTotal: round2(bankDropsTotal),
            totalCashOutflows,
            expectedCashInHand
        },
        bankDrops: {
            totalDropped: round2(bankDropsTotal),
            count: bankDrops.length,
            items: bankDrops.map(d => ({
                ...d,
                amount: Number(d.amount || 0),
                cashBeforeDrop: Number(d.cashBeforeDrop || 0),
                remainingCashInStore: Number(d.remainingCashInStore || 0)
            }))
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
        cashMovements: cashbooks,
        ...(dailyBreakdown ? { dailyBreakdown } : {})
    };
};

/**
 * Downloadable Cash Flow Report (Daily-wise, Month-wise, or Date-Range-wise)
 */
const getCashFlowReport = async ({ storeId, allStores = false, mode = 'range', date, month, startDate, endDate }) => {
    const range = resolveReportDateRange({ mode, date, month, startDate, endDate });
    const summary = await getCashFlowSummary({
        storeId,
        allStores,
        startDate: range.startDate,
        endDate: range.endDate,
        includeDailyBreakdown: true
    });
    return {
        reportMeta: {
            mode: range.mode,
            label: range.label,
            month: range.month || null,
            startDate: range.startDate,
            endDate: range.endDate,
            generatedAt: new Date().toISOString()
        },
        ...summary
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

const updateDailyExpense = async (expenseId, payload, user) => {
    const existing = await prisma.expense.findUnique({ where: { id: expenseId } });
    if (!existing) throw ApiError.notFound('Expense not found');

    const reg = await prisma.dailyCashRegister.findUnique({
        where: { storeId_businessDate: { storeId: existing.storeId, businessDate: existing.date } }
    });
    if (reg && reg.status === 'CLOSED') {
        throw ApiError.badRequest('Cannot edit expense for a CLOSED business date. Reopen the register first.');
    }

    const newCategory = payload.category !== undefined ? payload.category : existing.category;
    const newAmount = payload.amount !== undefined ? round2(payload.amount) : round2(existing.amount);
    const newPaymentMethod = payload.paymentMethod !== undefined
        ? String(payload.paymentMethod).toLowerCase()
        : String(existing.paymentMethod || 'cash').toLowerCase();
    const newReferenceNo = payload.referenceNo !== undefined ? (payload.referenceNo || null) : existing.referenceNo;
    const newNotes = payload.notes !== undefined ? (payload.notes || null) : existing.notes;

    return await prisma.$transaction(async (tx) => {
        const updated = await tx.expense.update({
            where: { id: expenseId },
            data: {
                category: newCategory,
                amount: newAmount,
                paymentMethod: newPaymentMethod,
                referenceNo: newReferenceNo,
                notes: newNotes
            },
            include: { performedBy: { select: { id: true, name: true } } }
        });

        // Keep Cashbook perfectly in sync with edited expense
        await tx.cashbook.deleteMany({ where: { referenceId: expenseId, source: 'expense_cash' } });
        if (newPaymentMethod === 'cash') {
            await tx.cashbook.create({
                data: {
                    storeId: existing.storeId,
                    date: existing.date,
                    type: 'cash_out',
                    amount: newAmount,
                    source: 'expense_cash',
                    referenceId: expenseId,
                    notes: `${newCategory}: ${newNotes || 'Daily expense'}`,
                    performedById: user.id
                }
            });
        }

        await tx.audit.create({
            data: {
                entityType: 'Expense',
                entityId: expenseId,
                action: 'UPDATE',
                changes: {
                    storeId: existing.storeId,
                    before: {
                        category: existing.category,
                        amount: Number(existing.amount),
                        paymentMethod: existing.paymentMethod,
                        referenceNo: existing.referenceNo,
                        notes: existing.notes
                    },
                    after: {
                        category: newCategory,
                        amount: newAmount,
                        paymentMethod: newPaymentMethod,
                        referenceNo: newReferenceNo,
                        notes: newNotes
                    }
                },
                performedById: user.id
            }
        });

        return updated;
    });
};

const getCashFlowAuditLogs = async ({ storeId = null, startDate = null, endDate = null, entityType = null, limit = 200 } = {}, user) => {
    const isSuperAdmin = user && String(user.role || '').toUpperCase() === 'SUPER_ADMIN';
    const effectiveStoreId = isSuperAdmin ? (storeId || null) : (user?.storeId || storeId || null);

    const cashFlowEntities = ['DailyCashRegister', 'Expense', 'Cashbook', 'BankAccount', 'BankCashDrop', 'SettlementBatch'];
    const where = {
        entityType: entityType && cashFlowEntities.includes(entityType)
            ? entityType
            : { in: cashFlowEntities }
    };

    if (startDate || endDate) {
        const bounds = getISTDateBounds(startDate || endDate, endDate || startDate);
        where.createdAt = { gte: bounds.startUtc, lte: bounds.endUtc };
    }

    const logs = await prisma.audit.findMany({
        where,
        include: { performedBy: { select: { id: true, name: true, role: true, email: true, storeId: true } } },
        orderBy: { createdAt: 'desc' },
        take: Math.min(500, Math.max(1, Number(limit) || 200))
    });

    const filtered = effectiveStoreId
        ? logs.filter(l => {
            const c = l.changes || {};
            const logStoreId = c.storeId || c.after?.storeId || c.before?.storeId || l.performedBy?.storeId || null;
            return logStoreId === effectiveStoreId;
        })
        : logs;

    return filtered;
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

/**
 * Bank Account Master (Admin / SuperAdmin)
 */
const listBankAccounts = async ({ storeId, includeInactive = false } = {}) => {
    let store = null;
    if (storeId) {
        store = await resolveStore(prisma, storeId);
        if (!store) throw ApiError.notFound('Store not found');
    }
    return await prisma.bankAccount.findMany({
        where: {
            ...(includeInactive ? {} : { isActive: true }),
            ...(store ? { OR: [{ storeId: store.id }, { storeId: null }] } : {})
        },
        include: {
            store: { select: { id: true, name: true, shop_id: true } },
            createdBy: { select: { id: true, name: true } }
        },
        orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }]
    });
};

const createBankAccount = async (payload, user) => {
    let store = null;
    if (payload.storeId) {
        store = await requireStore(prisma, payload.storeId);
    }
    return await prisma.$transaction(async (tx) => {
        const bank = await tx.bankAccount.create({
            data: {
                bankName: payload.bankName.trim(),
                accountHolder: payload.accountHolder.trim(),
                accountNumber: payload.accountNumber.trim(),
                ifscCode: payload.ifscCode ? payload.ifscCode.trim().toUpperCase() : null,
                branchName: payload.branchName ? payload.branchName.trim() : null,
                storeId: store ? store.id : null,
                isActive: payload.isActive !== false,
                createdById: user.id
            },
            include: {
                store: { select: { id: true, name: true, shop_id: true } },
                createdBy: { select: { id: true, name: true } }
            }
        });

        await tx.audit.create({
            data: {
                entityType: 'BankAccount',
                entityId: bank.id,
                action: 'CREATE_BANK_ACCOUNT',
                changes: {
                    bankName: bank.bankName,
                    accountHolder: bank.accountHolder,
                    accountNumber: bank.accountNumber,
                    ifscCode: bank.ifscCode,
                    storeId: bank.storeId,
                    createdByName: user.name || null,
                    createdByRole: user.role || null
                },
                performedById: user.id
            }
        });

        return bank;
    });
};

const updateBankAccount = async (id, payload, user) => {
    const existing = await prisma.bankAccount.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Bank account not found');

    let storeId = existing.storeId;
    if (payload.storeId !== undefined) {
        if (!payload.storeId) {
            storeId = null;
        } else {
            const store = await requireStore(prisma, payload.storeId);
            storeId = store.id;
        }
    }

    return await prisma.$transaction(async (tx) => {
        const updated = await tx.bankAccount.update({
            where: { id },
            data: {
                ...(payload.bankName !== undefined ? { bankName: payload.bankName.trim() } : {}),
                ...(payload.accountHolder !== undefined ? { accountHolder: payload.accountHolder.trim() } : {}),
                ...(payload.accountNumber !== undefined ? { accountNumber: payload.accountNumber.trim() } : {}),
                ...(payload.ifscCode !== undefined ? { ifscCode: payload.ifscCode ? payload.ifscCode.trim().toUpperCase() : null } : {}),
                ...(payload.branchName !== undefined ? { branchName: payload.branchName ? payload.branchName.trim() : null } : {}),
                ...(payload.storeId !== undefined ? { storeId } : {}),
                ...(payload.isActive !== undefined ? { isActive: Boolean(payload.isActive) } : {})
            },
            include: {
                store: { select: { id: true, name: true, shop_id: true } },
                createdBy: { select: { id: true, name: true } }
            }
        });

        await tx.audit.create({
            data: {
                entityType: 'BankAccount',
                entityId: updated.id,
                action: 'UPDATE_BANK_ACCOUNT',
                changes: { before: existing, after: updated },
                performedById: user.id
            }
        });

        return updated;
    });
};

const deleteBankAccount = async (id, user) => {
    const existing = await prisma.bankAccount.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Bank account not found');

    const dropCount = prisma.bankCashDrop?.count
        ? await prisma.bankCashDrop.count({ where: { bankAccountId: id } })
        : 0;

    return await prisma.$transaction(async (tx) => {
        if (dropCount > 0) {
            const deactivated = await tx.bankAccount.update({
                where: { id },
                data: { isActive: false }
            });
            await tx.audit.create({
                data: {
                    entityType: 'BankAccount',
                    entityId: id,
                    action: 'DEACTIVATE_BANK_ACCOUNT',
                    changes: { reason: 'Has existing bank cash drop history', dropCount, bankName: existing.bankName, accountNumber: existing.accountNumber },
                    performedById: user.id
                }
            });
            return { ...deactivated, softDeactivated: true };
        }

        await tx.bankAccount.delete({ where: { id } });
        await tx.audit.create({
            data: {
                entityType: 'BankAccount',
                entityId: id,
                action: 'DELETE_BANK_ACCOUNT',
                changes: { bankName: existing.bankName, accountHolder: existing.accountHolder, accountNumber: existing.accountNumber },
                performedById: user.id
            }
        });
        return { id, deleted: true, softDeactivated: false };
    });
};

/**
 * Cash-to-Bank Drop (Employee / Manager / Admin / SuperAdmin)
 * Auto-fetches live in-hand cash, validates drop <= available, deducts from store cash, and logs full audit.
 */
const createBankCashDrop = async (payload, user, headerShopId) => {
    const store = await requireStore(prisma, payload.storeId || headerShopId);
    const bounds = getISTDateBounds(payload.date);

    const reg = await prisma.dailyCashRegister.findUnique({
        where: { storeId_businessDate: { storeId: store.id, businessDate: bounds.dbDateStart } }
    });
    if (reg?.status === 'CLOSED') {
        throw ApiError.badRequest(`Cash register for ${bounds.startStr} is CLOSED. Reopen before recording a bank drop.`);
    }

    const bank = await prisma.bankAccount.findUnique({ where: { id: payload.bankAccountId } });
    if (!bank) throw ApiError.notFound('Selected bank account not found.');
    if (!bank.isActive) throw ApiError.badRequest('Selected bank account is inactive.');
    if (bank.storeId && bank.storeId !== store.id) {
        throw ApiError.badRequest('Selected bank account belongs to another branch.');
    }

    const liveSummary = await getCashFlowSummary({ storeId: store.id, date: bounds.startStr });
    const cashBeforeDrop = round2(liveSummary.inHandCash.expectedCashInHand);
    const dropAmount = round2(payload.amount);
    if (dropAmount <= 0) {
        throw ApiError.badRequest('Bank drop amount must be greater than 0.');
    }
    if (dropAmount > cashBeforeDrop) {
        throw ApiError.badRequest(`Bank drop (₹${dropAmount}) cannot exceed available in-hand store cash (₹${cashBeforeDrop}).`);
    }
    const remainingCashInStore = round2(cashBeforeDrop - dropAmount);

    return await prisma.$transaction(async (tx) => {
        const drop = await tx.bankCashDrop.create({
            data: {
                storeId: store.id,
                bankAccountId: bank.id,
                dropDate: bounds.dbDateStart,
                amount: dropAmount,
                cashBeforeDrop,
                remainingCashInStore,
                referenceNo: payload.referenceNo || null,
                notes: payload.notes || null,
                performedById: user.id
            },
            include: {
                bankAccount: { select: { id: true, bankName: true, accountNumber: true, accountHolder: true, ifscCode: true } },
                store: { select: { id: true, name: true, shop_id: true } },
                performedBy: { select: { id: true, name: true, role: true } }
            }
        });

        await tx.cashbook.create({
            data: {
                storeId: store.id,
                date: bounds.dbDateStart,
                type: 'cash_out',
                amount: dropAmount,
                source: 'bank_drop',
                referenceId: drop.id,
                notes: `Bank Drop to ${bank.bankName} (${bank.accountNumber})${payload.notes ? ` - ${payload.notes}` : ''}`,
                performedById: user.id
            }
        });

        await tx.audit.create({
            data: {
                entityType: 'BankCashDrop',
                entityId: drop.id,
                action: 'CASH_BANK_DROP',
                changes: {
                    storeId: store.id,
                    storeName: store.name,
                    businessDate: bounds.startStr,
                    bankAccountId: bank.id,
                    bankName: bank.bankName,
                    accountNumber: bank.accountNumber,
                    cashBeforeDrop,
                    dropAmount,
                    remainingCashInStore,
                    referenceNo: payload.referenceNo || null,
                    notes: payload.notes || null,
                    performedById: user.id,
                    performedByName: user.name || null,
                    performedByRole: user.role || null
                },
                performedById: user.id
            }
        });

        return {
            ...drop,
            amount: Number(drop.amount),
            cashBeforeDrop: Number(drop.cashBeforeDrop),
            remainingCashInStore: Number(drop.remainingCashInStore)
        };
    });
};

module.exports = {
    getCashFlowSummary,
    getCashFlowReport,
    openCashRegister,
    closeCashRegister,
    reopenCashRegister,
    createDailyExpense,
    updateDailyExpense,
    deleteDailyExpense,
    getCashFlowAuditLogs,
    recordCashMovement,
    getSettlementReport,
    recordSettlement,
    listBankAccounts,
    createBankAccount,
    updateBankAccount,
    deleteBankAccount,
    createBankCashDrop
};
